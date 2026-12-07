-- Lamat Market: many sellers, one feed. Sellers sign in with phone + 6-digit PIN.
-- Shoppers only read approved shops and active listings. Every write goes through
-- the mk_* functions below, which check the seller's session token.

create table if not exists public.mk_sellers (
  id uuid primary key default gen_random_uuid(),
  phone text not null unique,
  pin_hash text not null,
  is_admin boolean not null default false,
  failures int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.mk_sessions (
  token_hash text primary key,
  seller_id uuid not null references public.mk_sellers(id) on delete cascade,
  expires_at timestamptz not null default now() + interval '90 days'
);

create table if not exists public.mk_shops (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null unique references public.mk_sellers(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 60),
  slug text not null unique,
  whatsapp text not null,
  region text not null default '',
  city text not null default '',
  bio text not null default '' check (char_length(bio) <= 400),
  logo_url text not null default '',
  status text not null default 'pending' check (status in ('pending','approved','suspended')),
  verified boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.mk_listings (
  id uuid primary key,
  shop_id uuid not null references public.mk_shops(id) on delete cascade,
  kind text not null check (kind in ('product','setup')),
  setup_type text check (setup_type in ('decor','picnic')),
  title text not null check (char_length(title) between 2 and 80),
  description text not null default '' check (char_length(description) <= 1500),
  category text not null default 'Other',
  price numeric(12,2) not null default 0 check (price >= 0),
  tiers jsonb not null default '[]'::jsonb,
  photos text[] not null default '{}',
  status text not null default 'active' check (status in ('active','hidden','removed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists mk_listings_feed on public.mk_listings (status, created_at desc);
create index if not exists mk_listings_shop on public.mk_listings (shop_id);

create table if not exists public.mk_reports (
  id bigint generated always as identity primary key,
  listing_id uuid not null references public.mk_listings(id) on delete cascade,
  reason text not null check (char_length(reason) between 2 and 300),
  created_at timestamptz not null default now()
);

create table if not exists public.mk_admin_codes (
  code_hash text primary key,
  used_at timestamptz
);

alter table public.mk_sellers enable row level security;
alter table public.mk_sessions enable row level security;
alter table public.mk_shops enable row level security;
alter table public.mk_listings enable row level security;
alter table public.mk_reports enable row level security;
alter table public.mk_admin_codes enable row level security;

drop policy if exists "public reads approved shops" on public.mk_shops;
create policy "public reads approved shops" on public.mk_shops for select to anon, authenticated
  using (status = 'approved');
drop policy if exists "public reads active listings" on public.mk_listings;
create policy "public reads active listings" on public.mk_listings for select to anon, authenticated
  using (status = 'active' and exists (select 1 from public.mk_shops s where s.id = shop_id and s.status = 'approved'));

revoke all on public.mk_sellers, public.mk_sessions, public.mk_reports, public.mk_admin_codes from anon, authenticated;
revoke insert, update, delete on public.mk_shops, public.mk_listings from anon, authenticated;
grant select on public.mk_shops, public.mk_listings to anon, authenticated;

-- ---------- helpers ----------
create or replace function public.mk_phone(p text) returns text language sql immutable as $$
  select case
    when d ~ '^0\d{9}$' then '233' || substr(d, 2)
    when d ~ '^\d{9}$' then '233' || d
    else d end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
$$;

create or replace function public.mk_seller(p_token text) returns public.mk_sellers
language plpgsql security definer set search_path = public, extensions as $$
declare s public.mk_sellers;
begin
  select se.* into s from public.mk_sessions ss join public.mk_sellers se on se.id = ss.seller_id
   where ss.token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex') and ss.expires_at > now();
  if s.id is null then raise exception 'Please sign in again' using errcode = '28000'; end if;
  return s;
end $$;

create or replace function public.mk_new_session(p_seller uuid) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare t text := encode(gen_random_bytes(32), 'hex');
begin
  delete from public.mk_sessions where expires_at < now();
  insert into public.mk_sessions(token_hash, seller_id) values (encode(digest(t, 'sha256'), 'hex'), p_seller);
  return t;
end $$;

create or replace function public.mk_slug(p_name text) returns text
language plpgsql security definer set search_path = public as $$
declare base text := trim(both '-' from regexp_replace(lower(coalesce(p_name, '')), '[^a-z0-9]+', '-', 'g'));
        s text; n int := 1;
begin
  if base = '' then base := 'shop'; end if;
  base := left(base, 40); s := base;
  while exists (select 1 from public.mk_shops where slug = s) loop n := n + 1; s := base || '-' || n; end loop;
  return s;
end $$;

-- ---------- seller account ----------
create or replace function public.mk_signup(p_phone text, p_pin text, p_shop text, p_region text, p_city text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare ph text := public.mk_phone(p_phone); sid uuid;
begin
  if ph !~ '^\d{11,15}$' then raise exception 'Enter a valid phone number'; end if;
  if coalesce(p_pin, '') !~ '^\d{6}$' then raise exception 'Your PIN must be 6 digits'; end if;
  if char_length(trim(coalesce(p_shop, ''))) < 2 then raise exception 'Enter your shop name'; end if;
  if exists (select 1 from public.mk_sellers where phone = ph) then raise exception 'This number already has a shop. Sign in instead.'; end if;
  insert into public.mk_sellers(phone, pin_hash) values (ph, crypt(p_pin, gen_salt('bf'))) returning id into sid;
  insert into public.mk_shops(seller_id, name, slug, whatsapp, region, city)
    values (sid, left(trim(p_shop), 60), public.mk_slug(p_shop), ph, coalesce(p_region, ''), left(coalesce(p_city, ''), 60));
  return public.mk_new_session(sid);
end $$;

create or replace function public.mk_login(p_phone text, p_pin text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare s public.mk_sellers;
begin
  select * into s from public.mk_sellers where phone = public.mk_phone(p_phone);
  if s.id is null then return null; end if;
  if s.locked_until is not null and s.locked_until > now() then raise exception 'Too many tries. Wait 15 minutes and try again.'; end if;
  if s.pin_hash <> crypt(coalesce(p_pin, ''), s.pin_hash) then
    update public.mk_sellers set
      locked_until = case when failures + 1 >= 5 then now() + interval '15 minutes' else null end,
      failures = case when failures + 1 >= 5 then 0 else failures + 1 end
     where id = s.id;
    return null; -- wrong PIN: no error, so the failure count above is kept

  end if;
  update public.mk_sellers set failures = 0, locked_until = null where id = s.id;
  return public.mk_new_session(s.id);
end $$;

create or replace function public.mk_logout(p_token text) returns void
language sql security definer set search_path = public, extensions as $$
  delete from public.mk_sessions where token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex');
$$;

create or replace function public.mk_me(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare s public.mk_sellers := public.mk_seller(p_token); sh public.mk_shops;
begin
  select * into sh from public.mk_shops where seller_id = s.id;
  return jsonb_build_object('phone', s.phone, 'is_admin', s.is_admin, 'shop', to_jsonb(sh),
    'listings', coalesce((select jsonb_agg(to_jsonb(l) order by l.created_at desc) from public.mk_listings l where l.shop_id = sh.id), '[]'::jsonb));
end $$;

create or replace function public.mk_save_shop(p_token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare s public.mk_sellers := public.mk_seller(p_token); wa text := public.mk_phone(p->>'whatsapp'); sh public.mk_shops;
begin
  if wa !~ '^\d{11,15}$' then raise exception 'Enter a valid WhatsApp number'; end if;
  update public.mk_shops set
    name = left(trim(coalesce(p->>'name', name)), 60), whatsapp = wa,
    region = coalesce(p->>'region', region), city = left(coalesce(p->>'city', city), 60),
    bio = left(coalesce(p->>'bio', bio), 400), logo_url = coalesce(p->>'logo_url', logo_url)
   where seller_id = s.id returning * into sh;
  return to_jsonb(sh);
end $$;

create or replace function public.mk_save_listing(p_token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare s public.mk_sellers := public.mk_seller(p_token); v_shop uuid; l public.mk_listings;
        k text := p->>'kind'; t jsonb := '[]'::jsonb; pr numeric; st text := coalesce(p->>'status', 'active');
begin
  select id into v_shop from public.mk_shops where seller_id = s.id;
  if k not in ('product', 'setup') then raise exception 'Pick product or setup'; end if;
  if st not in ('active', 'hidden') then st := 'active'; end if;
  if k = 'setup' then
    select coalesce(jsonb_agg(jsonb_build_object('name', left(x->>'name', 40), 'price', round((x->>'price')::numeric, 2), 'includes', left(coalesce(x->>'includes', ''), 300))), '[]'::jsonb)
      into t from jsonb_array_elements(coalesce(p->'tiers', '[]'::jsonb)) x
     where coalesce(trim(x->>'name'), '') <> '' and (x->>'price') ~ '^\d+(\.\d+)?$';
    if jsonb_array_length(t) = 0 then raise exception 'Add at least one setup type with a price'; end if;
    select min((x->>'price')::numeric) into pr from jsonb_array_elements(t) x;
  else
    if coalesce(p->>'price', '') !~ '^\d+(\.\d+)?$' then raise exception 'Enter a price'; end if;
    pr := round((p->>'price')::numeric, 2);
  end if;
  select * into l from public.mk_listings where id = (p->>'id')::uuid;
  if l.id is not null and l.shop_id <> v_shop then raise exception 'Not your listing'; end if;
  if l.id is not null and l.status = 'removed' then raise exception 'This listing was removed by Lamat Market'; end if;
  insert into public.mk_listings as m (id, shop_id, kind, setup_type, title, description, category, price, tiers, photos, status, updated_at)
  values ((p->>'id')::uuid, v_shop, k, case when k = 'setup' then coalesce(p->>'setup_type', 'decor') end,
          left(trim(p->>'title'), 80), left(coalesce(p->>'description', ''), 1500), left(coalesce(p->>'category', 'Other'), 40), pr, t,
          coalesce((select array_agg(v) from (select jsonb_array_elements_text(coalesce(p->'photos', '[]'::jsonb)) v limit 6) z), '{}'), st, now())
  on conflict (id) do update set kind = excluded.kind, setup_type = excluded.setup_type, title = excluded.title,
     description = excluded.description, category = excluded.category, price = excluded.price, tiers = excluded.tiers,
     photos = excluded.photos, status = excluded.status, updated_at = now()
  returning * into l;
  return to_jsonb(l);
end $$;

create or replace function public.mk_delete_listing(p_token text, p_id uuid) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare s public.mk_sellers := public.mk_seller(p_token);
begin
  delete from public.mk_listings l using public.mk_shops sh
   where l.id = p_id and l.shop_id = sh.id and sh.seller_id = s.id and l.status <> 'removed';
end $$;

-- ---------- shoppers ----------
create or replace function public.mk_report(p_listing uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.mk_reports where listing_id = p_listing and created_at > now() - interval '1 hour') >= 5 then return; end if;
  if not exists (select 1 from public.mk_listings where id = p_listing) then return; end if;
  insert into public.mk_reports(listing_id, reason) values (p_listing, left(trim(coalesce(p_reason, '')), 300));
end $$;

-- ---------- admin ----------
create or replace function public.mk_admin(p_token text) returns public.mk_sellers
language plpgsql security definer set search_path = public, extensions as $$
declare s public.mk_sellers := public.mk_seller(p_token);
begin
  if not s.is_admin then raise exception 'Only the Lamat Market admin can do this'; end if;
  return s;
end $$;

create or replace function public.mk_claim_admin(p_token text, p_code text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
declare s public.mk_sellers := public.mk_seller(p_token); h text := encode(digest(trim(coalesce(p_code, '')), 'sha256'), 'hex');
begin
  update public.mk_admin_codes set used_at = now() where code_hash = h and used_at is null;
  if not found then raise exception 'That admin code is not valid'; end if;
  update public.mk_sellers set is_admin = true where id = s.id;
  update public.mk_shops set status = 'approved', verified = true where seller_id = s.id;
  return true;
end $$;

create or replace function public.mk_admin_overview(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public.mk_admin(p_token);
  return jsonb_build_object(
    'shops', coalesce((select jsonb_agg(to_jsonb(sh) || jsonb_build_object('phone', se.phone,
        'listing_count', (select count(*) from public.mk_listings l where l.shop_id = sh.id))
        order by (sh.status = 'pending') desc, sh.created_at desc)
      from public.mk_shops sh join public.mk_sellers se on se.id = sh.seller_id), '[]'::jsonb),
    'reports', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'reason', r.reason, 'created_at', r.created_at,
        'listing', jsonb_build_object('id', l.id, 'title', l.title, 'status', l.status, 'photo', l.photos[1], 'shop', sh.name))
        order by r.created_at desc)
      from public.mk_reports r join public.mk_listings l on l.id = r.listing_id join public.mk_shops sh on sh.id = l.shop_id), '[]'::jsonb),
    'listings', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title, 'status', l.status, 'price', l.price, 'kind', l.kind,
        'photo', l.photos[1], 'shop', sh.name, 'created_at', l.created_at) order by l.created_at desc)
      from (select * from public.mk_listings order by created_at desc limit 300) l join public.mk_shops sh on sh.id = l.shop_id), '[]'::jsonb));
end $$;

create or replace function public.mk_admin_set_shop(p_token text, p_shop uuid, p_status text, p_verified boolean) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public.mk_admin(p_token);
  if p_status not in ('pending', 'approved', 'suspended') then raise exception 'Bad status'; end if;
  update public.mk_shops set status = p_status, verified = coalesce(p_verified, verified) where id = p_shop;
end $$;

create or replace function public.mk_admin_set_listing(p_token text, p_listing uuid, p_status text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public.mk_admin(p_token);
  if p_status not in ('active', 'hidden', 'removed') then raise exception 'Bad status'; end if;
  update public.mk_listings set status = p_status, updated_at = now() where id = p_listing;
end $$;

create or replace function public.mk_admin_clear_report(p_token text, p_report bigint) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public.mk_admin(p_token);
  delete from public.mk_reports where id = p_report;
end $$;

-- Only the public entry points can be called from the website.
do $$ declare f text; begin
  foreach f in array array['mk_phone','mk_seller','mk_new_session','mk_slug','mk_admin','mk_signup','mk_login','mk_logout','mk_me','mk_save_shop',
    'mk_save_listing','mk_delete_listing','mk_report','mk_claim_admin','mk_admin_overview','mk_admin_set_shop','mk_admin_set_listing','mk_admin_clear_report'] loop
    execute format('revoke execute on function public.%I from public, anon, authenticated', f);
  end loop;
end $$;
grant execute on function public.mk_signup(text,text,text,text,text), public.mk_login(text,text), public.mk_logout(text), public.mk_me(text),
  public.mk_save_shop(text,jsonb), public.mk_save_listing(text,jsonb), public.mk_delete_listing(text,uuid), public.mk_report(uuid,text),
  public.mk_claim_admin(text,text), public.mk_admin_overview(text), public.mk_admin_set_shop(text,uuid,text,boolean),
  public.mk_admin_set_listing(text,uuid,text), public.mk_admin_clear_report(text,bigint) to anon, authenticated;
