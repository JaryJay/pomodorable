-- least() skips nulls, so capping started_at filled in a missing start time
-- with the finish time. Leave a missing start time missing.
create or replace function public.pomodoros_cap_times() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.completed_at := least(new.completed_at, now());
  if new.started_at is not null then
    new.started_at := least(new.started_at, new.completed_at);
  end if;
  return new;
end;
$$;
