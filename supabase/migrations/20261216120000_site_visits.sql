-- Website visits, counted without personal details: what was looked at, where the visitor came from, the country
-- and phone or computer. "tab" is a random code that lives only while one browser tab is open (sessionStorage),
-- so the same person on another day is a new, unknown visit. No IP address, cookie or name is stored.
-- "link" is set only when the visitor then sends an order, booking or chat themselves (its reference or chat id),
-- so staff can see what that customer looked at. Rows older than 90 days are deleted by shop-orders.
-- Only the shop-orders function (service role) reads and writes this table.
create table if not exists public.site_visits (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  tab text not null,
  ev text not null,
  path text not null default '',
  item text not null default '',
  src text not null default '',
  ctry text not null default '',
  dev text not null default '',
  link text not null default ''
);
create index if not exists site_visits_at on public.site_visits (at);
create index if not exists site_visits_tab on public.site_visits (tab, at);
create index if not exists site_visits_link on public.site_visits (link) where link <> '';
alter table public.site_visits enable row level security;
revoke all on public.site_visits from anon, authenticated;
comment on table public.site_visits is 'Anonymous website visit events (no IP, cookie or name). Written and read only by the shop-orders function; staff see totals in the staff app. Kept 90 days.';
