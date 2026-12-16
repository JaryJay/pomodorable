-- Sync rebuilt on records whose fields each carry a stamp (see
-- src/lib/sync/replica.ts). The server merges them exactly like the devices:
-- per field, the newer stamp wins. Every write gets a number from one
-- sequence, and each user's writes take turns, so their numbers follow commit
-- order: a device that has read everything up to N can't later miss a write
-- numbered below N.

create sequence public.sync_seq;

-- --- Records: tasks, synced settings, the timer -----------------------------

create table public.records (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  kind text not null check (kind in ('task', 'settings', 'timer')),
  id text not null,
  -- { field: { "v": value, "t": stamp } }
  fields jsonb not null,
  seq bigint not null,
  primary key (user_id, kind, id)
);
create index records_user_seq on public.records (user_id, seq);

-- Per field, the newer stamp wins; on equal stamps the larger value (as JSON
-- text), as in wins() in replica.ts. Stamps compare as plain bytes.
create function public.merge_fields(current jsonb, incoming jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg(
    name,
    case
      when c is null then i
      when i is null then c
      when (i ->> 't') collate "C" > (c ->> 't') collate "C" then i
      when (i ->> 't') = (c ->> 't') and (i -> 'v')::text collate "C" > (c -> 'v')::text collate "C" then i
      else c
    end
  ), '{}'::jsonb)
  from (
    select coalesce(a.key, b.key) as name, a.value as c, b.value as i
    from jsonb_each(current) a full join jsonb_each(incoming) b on a.key = b.key
  ) fields
$$;

-- Each user's writes take turns (the same lock buy_item takes).
create function public.lock_sync() returns uuid
language plpgsql set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'Sign in to sync.';
  end if;
  perform pg_advisory_xact_lock(hashtext(me::text));
  return me;
end $$;

-- Merges records from a device: [{ kind, id, fields }].
create function public.push_records(rows jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.lock_sync();
  r jsonb;
begin
  for r in select value from jsonb_array_elements(rows) loop
    insert into public.records as cur (user_id, kind, id, fields, seq)
    values (me, r ->> 'kind', r ->> 'id', r -> 'fields', nextval('public.sync_seq'))
    on conflict (user_id, kind, id) do update
      set fields = public.merge_fields(cur.fields, excluded.fields), seq = excluded.seq
      where public.merge_fields(cur.fields, excluded.fields) <> cur.fields;
  end loop;
end $$;

-- --- Pomodoros: added, never changed; the first copy of an id stays ---------

alter table public.pomodoros add column seq bigint;
update public.pomodoros p set seq = n.seq
  from (select user_id, id, nextval('public.sync_seq') as seq
        from (select user_id, id from public.pomodoros order by synced_at, id) o) n
  where p.user_id = n.user_id and p.id = n.id;
alter table public.pomodoros alter column seq set not null,
  alter column seq set default nextval('public.sync_seq');
drop index public.pomodoros_user_synced_at;
alter table public.pomodoros drop column synced_at;
create index pomodoros_user_seq on public.pomodoros (user_id, seq);

-- Adds pomodoros from a device; ones the server has already are skipped.
create function public.push_pomodoros(rows jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.lock_sync();
begin
  insert into public.pomodoros (user_id, id, started_at, completed_at, duration_ms, overtime_ms, task_id, task_name)
  select me, r ->> 'id', (r ->> 'started_at')::timestamptz, (r ->> 'completed_at')::timestamptz,
    (r ->> 'duration_ms')::bigint, coalesce((r ->> 'overtime_ms')::bigint, 0),
    (r ->> 'task_id')::bigint, r ->> 'task_name'
  from jsonb_array_elements(rows) r
  on conflict (user_id, id) do nothing;
end $$;

-- Only push_pomodoros adds them now.
drop policy "Add own pomodoros" on public.pomodoros;

-- --- Purchases: numbered too, made only by buy_item (which takes the lock) ---

alter table public.purchases add column seq bigint;
update public.purchases set seq = nextval('public.sync_seq');
alter table public.purchases alter column seq set not null,
  alter column seq set default nextval('public.sync_seq');

-- --- Pulling: everything after a number, in one consistent read -------------

-- Up to `max_rows` of the user's records, pomodoros and purchases numbered
-- after `after`, oldest first, and the number to continue from.
create function public.pull_changes(after bigint, max_rows integer default 1000) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with changes as (
    select seq, 'record' as type, jsonb_build_object('kind', kind, 'id', id, 'fields', fields) as row
      from public.records where user_id = auth.uid() and seq > after
    union all
    select seq, 'pomodoro', to_jsonb(p) - 'user_id' - 'seq'
      from public.pomodoros p where user_id = auth.uid() and seq > after
    union all
    select seq, 'purchase', to_jsonb(b) - 'user_id' - 'seq'
      from public.purchases b where user_id = auth.uid() and seq > after
    order by seq
    limit max_rows
  )
  select jsonb_build_object(
    'records', coalesce(jsonb_agg(row) filter (where type = 'record'), '[]'),
    'pomodoros', coalesce(jsonb_agg(row) filter (where type = 'pomodoro'), '[]'),
    'purchases', coalesce(jsonb_agg(row) filter (where type = 'purchase'), '[]'),
    'cursor', coalesce(max(seq), after),
    'more', count(*) = max_rows
  ) from changes
$$;

-- --- Carry the old tables over, then drop them ------------------------------

-- Stamped just above "before stamps existed", so these beat a device's own
-- unstamped copy of the same data, and lose to any real edit.
create function pg_temp.f(v jsonb) returns jsonb language sql as $$
  select jsonb_build_object('v', v, 't', '000000000000001:000000:server')
$$;

-- Fractional keys in the old order (see fractional-indexing): "a0".."az" for
-- the first 62, then "b00".."bzz".
create function pg_temp.key(n bigint) returns text language sql as $$
  with d(s) as (select '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz')
  select case when n < 62 then 'a' || substr(s, n::int + 1, 1)
    else 'b' || substr(s, ((n - 62) / 62)::int + 1, 1) || substr(s, ((n - 62) % 62)::int + 1, 1) end
  from d
$$;

insert into public.records (user_id, kind, id, fields, seq)
select t.user_id, 'task', t.id::text, jsonb_build_object(
    'name', pg_temp.f(to_jsonb(t.name)),
    'description', pg_temp.f(to_jsonb(t.description)),
    'estimate', pg_temp.f(to_jsonb(t.estimated_pomodoros)),
    'done', pg_temp.f(to_jsonb(t.done)),
    'position', pg_temp.f(to_jsonb(pg_temp.key(row_number() over (partition by t.user_id order by t.position, t.id) - 1))),
    'deleted', pg_temp.f(to_jsonb(t.deleted_at is not null)),
    'calendarEventId', pg_temp.f(to_jsonb(t.calendar_event_id)),
    'calendarEventName', pg_temp.f(to_jsonb(t.calendar_event_name)),
    'calendarEventUrl', pg_temp.f(to_jsonb(t.calendar_event_url)),
    -- Counts are worked out from history now; this keeps what history doesn't explain.
    'pomodoroBase', pg_temp.f(to_jsonb(greatest(0, t.completed_pomodoros - (
      select count(*) from public.pomodoros p where p.user_id = t.user_id and p.task_id = t.id))))
  ), nextval('public.sync_seq')
from public.tasks t;

insert into public.records (user_id, kind, id, fields, seq)
select user_id, 'settings', 'settings',
  coalesce((select jsonb_object_agg(key, pg_temp.f(value)) from jsonb_each(data)), '{}'),
  nextval('public.sync_seq')
from public.settings;

insert into public.records (user_id, kind, id, fields, seq)
select user_id, 'timer', 'timer', jsonb_build_object('state', pg_temp.f(data)), nextval('public.sync_seq')
from public.timer_state;

alter publication supabase_realtime drop table public.tasks, public.timer_state, public.settings;
drop table public.tasks, public.settings, public.timer_state;
alter publication supabase_realtime add table public.records;

-- --- Access -------------------------------------------------------------------

alter table public.records enable row level security;
-- Read directly; written only through push_records, which merges.
create policy "Read own records" on public.records for select to authenticated
  using ((select auth.uid()) = user_id);

revoke execute on function public.push_records(jsonb), public.push_pomodoros(jsonb),
  public.pull_changes(bigint, integer), public.lock_sync() from public, anon;
grant execute on function public.push_records(jsonb), public.push_pomodoros(jsonb),
  public.pull_changes(bigint, integer) to authenticated;
