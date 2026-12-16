-- When each pomodoro reached the server, so devices can fetch only the ones
-- added since they last looked. (completed_at can't do that: a device that was
-- offline uploads pomodoros finished long ago.)
alter table public.pomodoros add column synced_at timestamptz not null default now();
create index pomodoros_user_synced_at on public.pomodoros (user_id, synced_at);
