-- The shop's catalog lives here too, so an item can be added without an app
-- update: what it's called, and for themes and backgrounds what it looks like
-- (look). A theme's look is its 11 colors, a background's its CSS
-- background-image (and size, if any). Items with no look are built into the
-- app: the free defaults, and sounds.

alter table public.shop_items
  add column kind text,
  add column name text,
  add column look jsonb,
  add column sort integer not null default 0;

update public.shop_items s set kind = v.kind, name = v.name, look = v.look, sort = v.sort
from (values
  ('theme:indigo', 'theme', 'Indigo', null, 0),
  ('theme:rose', 'theme', 'Rose', '{"colors": {"50": "oklch(96.9% 0.015 12.422)", "100": "oklch(94.1% 0.03 12.58)", "200": "oklch(89.2% 0.058 10.001)", "300": "oklch(81% 0.117 11.638)", "400": "oklch(71.2% 0.194 13.428)", "500": "oklch(64.5% 0.246 16.439)", "600": "oklch(58.6% 0.253 17.585)", "700": "oklch(51.4% 0.222 16.935)", "800": "oklch(45.5% 0.188 13.697)", "900": "oklch(41% 0.159 10.272)", "950": "oklch(27.1% 0.105 12.094)"}}'::jsonb, 1),
  ('theme:emerald', 'theme', 'Emerald', '{"colors": {"50": "oklch(97.9% 0.021 166.113)", "100": "oklch(95% 0.052 163.051)", "200": "oklch(90.5% 0.093 164.15)", "300": "oklch(84.5% 0.143 164.978)", "400": "oklch(76.5% 0.177 163.223)", "500": "oklch(69.6% 0.17 162.48)", "600": "oklch(59.6% 0.145 163.225)", "700": "oklch(50.8% 0.118 165.612)", "800": "oklch(43.2% 0.095 166.913)", "900": "oklch(37.8% 0.077 168.94)", "950": "oklch(26.2% 0.051 172.552)"}}'::jsonb, 2),
  ('theme:amber', 'theme', 'Amber', '{"colors": {"50": "oklch(98.7% 0.022 95.277)", "100": "oklch(96.2% 0.059 95.617)", "200": "oklch(92.4% 0.12 95.746)", "300": "oklch(87.9% 0.169 91.605)", "400": "oklch(82.8% 0.189 84.429)", "500": "oklch(76.9% 0.188 70.08)", "600": "oklch(66.6% 0.179 58.318)", "700": "oklch(55.5% 0.163 48.998)", "800": "oklch(47.3% 0.137 46.201)", "900": "oklch(41.4% 0.112 45.904)", "950": "oklch(27.9% 0.077 45.635)"}}'::jsonb, 3),
  ('theme:sky', 'theme', 'Sky', '{"colors": {"50": "oklch(97.7% 0.013 236.62)", "100": "oklch(95.1% 0.026 236.824)", "200": "oklch(90.1% 0.058 230.902)", "300": "oklch(82.8% 0.111 230.318)", "400": "oklch(74.6% 0.16 232.661)", "500": "oklch(68.5% 0.169 237.323)", "600": "oklch(58.8% 0.158 241.966)", "700": "oklch(50% 0.134 242.749)", "800": "oklch(44.3% 0.11 240.79)", "900": "oklch(39.1% 0.09 240.876)", "950": "oklch(29.3% 0.066 243.157)"}}'::jsonb, 4),
  ('theme:fuchsia', 'theme', 'Fuchsia', '{"colors": {"50": "oklch(97.7% 0.017 320.058)", "100": "oklch(95.2% 0.037 318.852)", "200": "oklch(90.3% 0.076 319.62)", "300": "oklch(83.3% 0.145 321.434)", "400": "oklch(74% 0.238 322.16)", "500": "oklch(66.7% 0.295 322.15)", "600": "oklch(59.1% 0.293 322.896)", "700": "oklch(51.8% 0.253 323.949)", "800": "oklch(45.2% 0.211 324.591)", "900": "oklch(40.1% 0.17 325.612)", "950": "oklch(29.3% 0.136 325.661)"}}'::jsonb, 5),
  ('theme:teal', 'theme', 'Teal', '{"colors": {"50": "oklch(98.4% 0.014 180.72)", "100": "oklch(95.3% 0.051 180.801)", "200": "oklch(91% 0.096 180.426)", "300": "oklch(85.5% 0.138 181.071)", "400": "oklch(77.7% 0.152 181.912)", "500": "oklch(70.4% 0.14 182.503)", "600": "oklch(60% 0.118 184.704)", "700": "oklch(51.1% 0.096 186.391)", "800": "oklch(43.7% 0.078 188.216)", "900": "oklch(38.6% 0.063 188.416)", "950": "oklch(27.7% 0.046 192.524)"}}'::jsonb, 6),
  ('theme:slate', 'theme', 'Slate', '{"colors": {"50": "oklch(98.4% 0.003 247.858)", "100": "oklch(96.8% 0.007 247.896)", "200": "oklch(92.9% 0.013 255.508)", "300": "oklch(86.9% 0.022 252.894)", "400": "oklch(70.4% 0.04 256.788)", "500": "oklch(55.4% 0.046 257.417)", "600": "oklch(44.6% 0.043 257.281)", "700": "oklch(37.2% 0.044 257.287)", "800": "oklch(27.9% 0.041 260.031)", "900": "oklch(20.8% 0.042 265.755)", "950": "oklch(12.9% 0.042 264.695)"}}'::jsonb, 7),
  ('background:photo', 'background', 'Mountains', null, 0),
  ('background:dusk', 'background', 'Dusk', '{"image": "linear-gradient(160deg, #1e1b4b 0%, #6d28d9 45%, #f97316 100%)"}'::jsonb, 1),
  ('background:aurora', 'background', 'Aurora', '{"image": "radial-gradient(at 20% 15%, rgb(34 211 238 / 0.55), transparent 50%), radial-gradient(at 85% 30%, rgb(167 139 250 / 0.6), transparent 50%), radial-gradient(at 50% 95%, rgb(52 211 153 / 0.5), transparent 55%), linear-gradient(#0f172a, #0f172a)"}'::jsonb, 2),
  ('background:ocean', 'background', 'Ocean', '{"image": "linear-gradient(180deg, #0c4a6e 0%, #0e7490 55%, #164e63 100%)"}'::jsonb, 3),
  ('background:forest', 'background', 'Forest', '{"image": "linear-gradient(170deg, #052e16 0%, #166534 55%, #4d7c0f 100%)"}'::jsonb, 4),
  ('background:sakura', 'background', 'Sakura', '{"image": "radial-gradient(at 25% 15%, rgb(251 207 232 / 0.9), transparent 55%), linear-gradient(160deg, #db2777 0%, #9333ea 100%)"}'::jsonb, 5),
  ('background:midnight', 'background', 'Midnight', '{"image": "radial-gradient(rgb(255 255 255 / 0.14) 1px, transparent 1px), linear-gradient(180deg, #0b1026 0%, #1e293b 100%)", "size": "22px 22px, auto"}'::jsonb, 6),
  ('sound:marimba', 'sound', 'Marimba', null, 0),
  ('sound:kalimba', 'sound', 'Kalimba', null, 1),
  ('sound:woodblock', 'sound', 'Woodblock', null, 2),
  ('sound:chime', 'sound', 'Chime', null, 3),
  ('sound:bowl', 'sound', 'Bowl', null, 4)
) as v(id, kind, name, look, sort)
where s.id = v.id;

alter table public.shop_items
  alter column kind set not null,
  alter column name set not null,
  add constraint shop_items_kind check (kind in ('theme', 'background', 'sound')),
  add constraint shop_items_look check (
    look is null
    or (kind = 'theme' and jsonb_typeof(look -> 'colors') = 'object')
    or (kind = 'background' and jsonb_typeof(look -> 'image') = 'string')
  );

-- Everything in the shop, with what it costs the caller now.
create function public.shop_catalog()
returns table (item_id text, kind text, name text, look jsonb, price integer, sort integer)
language sql stable set search_path = '' as $$
  select s.id, s.kind, s.name, s.look, p.price, s.sort
  from public.shop_items s join public.shop_prices() p on p.item_id = s.id
$$;
revoke execute on function public.shop_catalog() from public;
grant execute on function public.shop_catalog() to anon, authenticated;
