-- A device whose clock runs fast reports pomodoros finished "in the future".
-- Refusing them failed that device's whole upload, every time, so its history
-- never synced again. Cap the times at the server's clock instead.
alter table public.pomodoros drop constraint not_in_the_future;

create function public.pomodoros_cap_times() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.completed_at := least(new.completed_at, now());
  new.started_at := least(new.started_at, new.completed_at);
  return new;
end;
$$;

create trigger pomodoros_cap_times
  before insert on public.pomodoros
  for each row execute function public.pomodoros_cap_times();
