-- A pomodoro the length checks would refuse failed its whole batch, and the
-- device retried that batch for ever. Trim it to fit instead: at most a day,
-- overtime no longer than the whole. (The app caps overtime well below that.)
create or replace function public.push_pomodoros(rows jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.lock_sync();
begin
  insert into public.pomodoros (user_id, id, started_at, completed_at, duration_ms, overtime_ms, task_id, task_name)
  select me, id, started_at, completed_at, duration_ms, least(overtime_ms, duration_ms), task_id, task_name
  from (
    select r ->> 'id' as id, (r ->> 'started_at')::timestamptz as started_at,
      (r ->> 'completed_at')::timestamptz as completed_at,
      least(greatest((r ->> 'duration_ms')::bigint, 1), 24 * 60 * 60 * 1000) as duration_ms,
      greatest(coalesce((r ->> 'overtime_ms')::bigint, 0), 0) as overtime_ms,
      (r ->> 'task_id')::bigint as task_id, r ->> 'task_name' as task_name
    from jsonb_array_elements(rows) r
  ) p
  on conflict (user_id, id) do nothing;
end $$;
