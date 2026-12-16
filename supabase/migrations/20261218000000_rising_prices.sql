-- Each paid item bought makes every other one cost 1.2 times more, so the
-- whole shop takes months to unlock, not days. The base prices in shop_items
-- are what things cost before anything's been bought. Mirrors priceAfter in
-- src/lib/rewards.svelte.ts.
create or replace function public.buy_item(item text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  base integer;
  bought integer;
  cost integer;
  earned bigint;
  spent bigint;
begin
  if me is null then
    raise exception 'Sign in to buy things.';
  end if;
  -- One purchase at a time per user, so two devices can't overspend.
  perform pg_advisory_xact_lock(hashtext(me::text));

  select price into base from public.shop_items where id = item;
  if base is null then
    raise exception 'No such item: %', item;
  end if;
  if exists (select 1 from public.purchases where user_id = me and item_id = item) then
    raise exception 'You already own this.';
  end if;

  select count(*) into bought
    from public.purchases p join public.shop_items s on s.id = p.item_id
    where p.user_id = me and s.price > 0;
  cost := case when base = 0 then 0 else (round(base * power(1.2::numeric, bought) / 10) * 10)::integer end;

  select coalesce(sum(least(duration_ms / 60000, 180)), 0) into earned
    from public.pomodoros where user_id = me;
  select coalesce(sum(price), 0) into spent from public.purchases where user_id = me;
  if earned - spent < cost then
    raise exception 'Not enough coins: % more needed.', cost - (earned - spent);
  end if;

  insert into public.purchases (user_id, item_id, price) values (me, item, cost);
  return earned - spent - cost;
end $$;
