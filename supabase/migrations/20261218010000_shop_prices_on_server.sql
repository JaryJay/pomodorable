-- Prices live only here: the app asks shop_prices() what things cost, so they
-- can change without an app update. Base prices are in shop_items; how much
-- each paid purchase raises the rest is in shop_config.

create table public.shop_config (
  id boolean primary key default true check (id), -- one row
  price_growth numeric not null check (price_growth >= 1)
);
insert into public.shop_config (price_growth) values (1.2);
alter table public.shop_config enable row level security;
create policy "Anyone can see the shop's settings" on public.shop_config for select to anon, authenticated
  using (true);

-- What each item costs the caller now: its base price, raised by the growth
-- once for each paid item they own, to the nearest 10 coins. Free items stay
-- free. Signed out, nothing's owned: the base prices.
create function public.shop_prices() returns table (item_id text, price integer)
language sql stable set search_path = '' as $$
  with bought as (
    select count(*)::integer as n
    from public.purchases p join public.shop_items s on s.id = p.item_id
    where p.user_id = auth.uid() and s.price > 0
  )
  select s.id,
    case when s.price = 0 then 0
      else (round(s.price * power(c.price_growth, b.n) / 10) * 10)::integer end
  from public.shop_items s, public.shop_config c, bought b
$$;
revoke execute on function public.shop_prices() from public;
grant execute on function public.shop_prices() to anon, authenticated;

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

  select price into cost from public.shop_prices() where item_id = item;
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
