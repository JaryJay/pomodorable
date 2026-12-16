-- Each item has a fixed price again: what the shop shows is what it costs,
-- whatever's been bought. Within each section prices rise in the order shown,
-- each 1.8 times the one before (to the nearest 10 coins), from 150 for themes,
-- 500 for backgrounds and 200 for sounds: about 11 months of 4 pomodoros a
-- day to unlock everything. To change a price, change shop_items.price.

update public.shop_items s
set price = case when s.price = 0 then 0
  else (round(b.base * power(1.8, s.sort - 1) / 10) * 10)::integer end
from (values ('theme', 150), ('background', 500), ('sound', 200)) as b(kind, base)
where s.kind = b.kind;

create or replace function public.shop_catalog()
returns table (item_id text, kind text, name text, look jsonb, price integer, sort integer)
language sql stable set search_path = '' as $$
  select id, kind, name, look, price, sort from public.shop_items
$$;

create or replace function public.buy_item(item text) returns bigint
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

drop function public.shop_prices();
drop table public.shop_config;
