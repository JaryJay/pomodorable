-- Pomodorable accounts: everything a signed-in user syncs between devices.
-- Every table is private to its user through row-level security.

-- Profiles: public-facing name and picture, ready for friends later.
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  display_name text,
  avatar_url text,
  created_at timestamptz not null default now()
);

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name, avatar_url)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    new.raw_user_meta_data ->> 'avatar_url'
  );
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Keeps updated_at as the server's time of the last change (newest change wins).
create function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- Tasks. `id` is made by the device that created it; deleted tasks stay as
-- markers (deleted_at) so the deletion reaches other devices.
create table public.tasks (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  id bigint not null,
  name text not null,
  description text not null default '',
  estimated_pomodoros integer,
  completed_pomodoros integer not null default 0,
  done boolean not null default false,
  position double precision not null default 0,
  calendar_event_id text,
  calendar_event_name text,
  calendar_event_url text,
  deleted_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
create trigger tasks_touch before insert or update on public.tasks
  for each row execute function public.touch_updated_at();

-- Finished pomodoros: where XP comes from. Added, never changed, and keyed by
-- the id the timer gave it, so one pomodoro counts once however many devices
-- report it.
create table public.pomodoros (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  id text not null,
  started_at timestamptz,
  completed_at timestamptz not null,
  duration_ms bigint not null,
  overtime_ms bigint not null default 0,
  task_id bigint,
  task_name text,
  primary key (user_id, id),
  constraint sensible_length check (duration_ms > 0 and duration_ms <= 24 * 60 * 60 * 1000),
  constraint sensible_overtime check (overtime_ms >= 0 and overtime_ms <= duration_ms),
  constraint not_in_the_future check (completed_at <= now() + interval '10 minutes')
);

-- Settings shared by all of a user's devices (one JSON object).
create table public.settings (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  data jsonb not null default '{}',
  updated_at timestamptz not null default now()
);
create trigger settings_touch before insert or update on public.settings
  for each row execute function public.touch_updated_at();

-- The live timer, so every device shows the same one.
create table public.timer_state (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  data jsonb not null,
  device_id text not null,
  updated_at timestamptz not null default now()
);
create trigger timer_state_touch before insert or update on public.timer_state
  for each row execute function public.touch_updated_at();

-- The shop. Prices live here so the server decides what things cost.
create table public.shop_items (
  id text primary key,
  price integer not null check (price >= 0)
);
insert into public.shop_items (id, price) values
  ('theme:indigo', 0), ('theme:rose', 150), ('theme:emerald', 150), ('theme:amber', 150),
  ('theme:sky', 150), ('theme:fuchsia', 150), ('theme:teal', 150), ('theme:slate', 150),
  ('background:photo', 0), ('background:dusk', 250), ('background:aurora', 250),
  ('background:ocean', 250), ('background:forest', 250), ('background:sakura', 250),
  ('background:midnight', 250),
  ('sound:marimba', 0), ('sound:kalimba', 200), ('sound:woodblock', 200),
  ('sound:chime', 200), ('sound:bowl', 200);

create table public.purchases (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  item_id text not null references public.shop_items,
  price integer not null,
  purchased_at timestamptz not null default now(),
  primary key (user_id, item_id)
);

-- XP, level and coins, worked out from pomodoros and purchases (mirrors
-- src-tauri/src/rewards.rs: 1 XP per whole focused minute, at most 180 each).
create view public.wallet with (security_invoker = true) as
select
  xp,
  xp - spent as coins
from (
  select
    coalesce((select sum(least(duration_ms / 60000, 180)) from public.pomodoros), 0)::bigint as xp,
    coalesce((select sum(price) from public.purchases), 0)::bigint as spent
) totals;
-- (Row-level security limits both sums to the signed-in user's rows.)

-- Buys an item for the signed-in user if they have the coins. Returns the coins left.
create function public.buy_item(item text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  cost integer;
  earned bigint;
  spent bigint;
begin
  if me is null then
    raise exception 'Sign in to buy things.';
  end if;
  -- One purchase at a time per user, so two devices can't overspend.
  perform pg_advisory_xact_lock(hashtext(me::text));

  select price into cost from public.shop_items where id = item;
  if cost is null then
    raise exception 'No such item: %', item;
  end if;
  if exists (select 1 from public.purchases where user_id = me and item_id = item) then
    raise exception 'You already own this.';
  end if;

  select coalesce(sum(least(duration_ms / 60000, 180)), 0) into earned
    from public.pomodoros where user_id = me;
  select coalesce(sum(price), 0) into spent from public.purchases where user_id = me;
  if earned - spent < cost then
    raise exception 'Not enough coins: % more needed.', cost - (earned - spent);
  end if;

  insert into public.purchases (user_id, item_id, price) values (me, item, cost);
  return earned - spent - cost;
end $$;

revoke execute on function public.buy_item(text) from public, anon;
grant execute on function public.buy_item(text) to authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- Row-level security: each user sees and changes only their own rows.
alter table public.profiles enable row level security;
alter table public.tasks enable row level security;
alter table public.pomodoros enable row level security;
alter table public.settings enable row level security;
alter table public.timer_state enable row level security;
alter table public.shop_items enable row level security;
alter table public.purchases enable row level security;

create policy "Read own profile" on public.profiles for select to authenticated
  using ((select auth.uid()) = id);
create policy "Update own profile" on public.profiles for update to authenticated
  using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

create policy "Own tasks" on public.tasks for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Pomodoros can be added and read, never changed or removed.
create policy "Read own pomodoros" on public.pomodoros for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "Add own pomodoros" on public.pomodoros for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Own settings" on public.settings for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "Own timer" on public.timer_state for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "Anyone can see the shop" on public.shop_items for select to anon, authenticated
  using (true);

-- Purchases are only made by buy_item.
create policy "Read own purchases" on public.purchases for select to authenticated
  using ((select auth.uid()) = user_id);

-- Live updates to other devices.
alter publication supabase_realtime add table public.tasks, public.timer_state, public.settings,
  public.purchases, public.pomodoros;
