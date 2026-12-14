-- Papsy's Market Place: open classifieds for Ghana. Anyone can post an ad; buyers call or WhatsApp the seller.
-- Accounts are phone + 6-digit PIN. The website only calls the pm_* functions below; tables are never written directly.
-- Phone numbers are not in any public table: pm_contact() hands one out per ad and counts it.
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.pm_users (
  id uuid primary key default gen_random_uuid(),
  phone text not null unique,
  pin_hash text not null,
  name text not null check (char_length(name) between 2 and 50),
  region text not null default '',
  city text not null default '',
  whatsapp boolean not null default true,
  is_admin boolean not null default false,
  status text not null default 'active' check (status in ('active','blocked')),
  verified boolean not null default false,
  failures int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.pm_sessions (
  token_hash text primary key,
  user_id uuid not null references public.pm_users(id) on delete cascade,
  expires_at timestamptz not null default now() + interval '90 days'
);

create table if not exists public.pm_ads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.pm_users(id) on delete cascade,
  category text not null,
  title text not null check (char_length(title) between 3 and 80),
  description text not null default '' check (char_length(description) <= 3000),
  price numeric(14,2) check (price is null or price >= 0),          -- null = "Contact for price"
  negotiable boolean not null default false,
  condition text not null default '' check (condition in ('', 'new', 'used')),
  region text not null,
  city text not null default '',
  photos text[] not null default '{}',
  status text not null default 'active' check (status in ('active','sold','closed','removed')),
  views int not null default 0,
  contacts int not null default 0,
  boosted_until timestamptz,                                         -- for paid "boost" later
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists pm_ads_feed on public.pm_ads (status, created_at desc);
create index if not exists pm_ads_cat on public.pm_ads (status, category, created_at desc);
create index if not exists pm_ads_user on public.pm_ads (user_id);

create table if not exists public.pm_reports (
  id bigint generated always as identity primary key,
  ad_id uuid not null references public.pm_ads(id) on delete cascade,
  reason text not null check (char_length(reason) between 2 and 300),
  created_at timestamptz not null default now()
);

create table if not exists public.pm_admin_codes (code_hash text primary key, used_at timestamptz);

alter table public.pm_users enable row level security;
alter table public.pm_sessions enable row level security;
alter table public.pm_ads enable row level security;
alter table public.pm_reports enable row level security;
alter table public.pm_admin_codes enable row level security;
revoke all on public.pm_users, public.pm_sessions, public.pm_ads, public.pm_reports, public.pm_admin_codes from anon, authenticated;

-- ---------- helpers ----------
create or replace function public.pm_phone(p text) returns text language sql immutable as $$
  select case when d ~ '^0\d{9}$' then '233' || substr(d, 2) when d ~ '^\d{9}$' then '233' || d else d end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
$$;

create or replace function public.pm_user(p_token text) returns public.pm_users
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users;
begin
  select us.* into u from public.pm_sessions s join public.pm_users us on us.id = s.user_id
   where s.token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex') and s.expires_at > now();
  if u.id is null then raise exception 'Please sign in again' using errcode = '28000'; end if;
  if u.status = 'blocked' then raise exception 'This account has been blocked'; end if;
  return u;
end $$;

create or replace function public.pm_new_session(p_user uuid) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare t text := encode(gen_random_bytes(32), 'hex');
begin
  delete from public.pm_sessions where expires_at < now();
  insert into public.pm_sessions(token_hash, user_id) values (encode(digest(t, 'sha256'), 'hex'), p_user);
  return t;
end $$;

-- An ad as the public sees it (no phone number).
create or replace function public.pm_ad_json(a public.pm_ads, u public.pm_users) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', a.id, 'category', a.category, 'title', a.title, 'description', a.description,
    'price', a.price, 'negotiable', a.negotiable, 'condition', a.condition, 'region', a.region, 'city', a.city,
    'photos', to_jsonb(a.photos), 'status', a.status, 'views', a.views, 'created_at', a.created_at,
    'boosted', coalesce(a.boosted_until > now(), false),
    'seller', jsonb_build_object('id', u.id, 'name', u.name, 'verified', u.verified, 'since', u.created_at, 'whatsapp', u.whatsapp))
$$;

-- ---------- browsing (anyone) ----------
create or replace function public.pm_search(p jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare q text := nullif(trim(coalesce(p->>'q', '')), '');
        lim int := least(greatest(coalesce((p->>'limit')::int, 40), 1), 60);
        off int := greatest(coalesce((p->>'offset')::int, 0), 0);
        srt text := coalesce(p->>'sort', 'new');
begin
  return coalesce((select jsonb_agg(public.pm_ad_json(a, u) order by
      case when srt = 'new' then coalesce(a.boosted_until > now(), false) end desc nulls last,
      case when srt = 'cheap' then a.price end asc nulls last,
      case when srt = 'dear' then a.price end desc nulls last,
      a.created_at desc)
    from (select a.* from public.pm_ads a join public.pm_users u on u.id = a.user_id
           where a.status = 'active' and u.status = 'active'
             and (p->>'category' is null or a.category = p->>'category')
             and (p->>'region' is null or a.region = p->>'region')
             and (p->>'condition' is null or a.condition = p->>'condition')
             and (p->>'min' is null or a.price >= (p->>'min')::numeric)
             and (p->>'max' is null or a.price <= (p->>'max')::numeric)
             and (p->>'seller' is null or a.user_id = (p->>'seller')::uuid)
             and (q is null or a.title ilike '%' || q || '%' or a.description ilike '%' || q || '%' or a.category ilike '%' || q || '%' or a.city ilike '%' || q || '%')
           order by case when srt = 'new' then coalesce(a.boosted_until > now(), false) end desc nulls last,
             case when srt = 'cheap' then a.price end asc nulls last,
             case when srt = 'dear' then a.price end desc nulls last, a.created_at desc
           limit lim offset off) a
    join public.pm_users u on u.id = a.user_id), '[]'::jsonb);
end $$;

create or replace function public.pm_counts() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(category, n), '{}'::jsonb)
  from (select a.category, count(*) n from public.pm_ads a join public.pm_users u on u.id = a.user_id
         where a.status = 'active' and u.status = 'active' group by a.category) x
$$;

-- One ad, counted as a view, with the seller's ad count.
create or replace function public.pm_ad(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a public.pm_ads; u public.pm_users;
begin
  update public.pm_ads set views = views + 1 where id = p_id and status in ('active','sold') returning * into a;
  if a.id is null then return null; end if;
  select * into u from public.pm_users where id = a.user_id;
  if u.status <> 'active' then return null; end if;
  return public.pm_ad_json(a, u) || jsonb_build_object('seller', public.pm_ad_json(a, u)->'seller'
    || jsonb_build_object('ads', (select count(*) from public.pm_ads where user_id = u.id and status = 'active')));
end $$;

-- The seller's number, given out when a buyer taps Call or WhatsApp.
create or replace function public.pm_contact(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare ph text;
begin
  update public.pm_ads a set contacts = contacts + 1 from public.pm_users u
   where a.id = p_id and u.id = a.user_id and a.status = 'active' and u.status = 'active' returning u.phone into ph;
  return ph;
end $$;

create or replace function public.pm_report(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.pm_reports where ad_id = p_id and created_at > now() - interval '1 hour') >= 5 then return; end if;
  insert into public.pm_reports(ad_id, reason) values (p_id, left(trim(coalesce(p_reason, '')), 300));
end $$;

-- ---------- accounts ----------
create or replace function public.pm_signup(p_phone text, p_pin text, p_name text, p_region text, p_city text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare ph text := public.pm_phone(p_phone); uid uuid;
begin
  if ph !~ '^\d{11,15}$' then raise exception 'Enter a valid phone number'; end if;
  if coalesce(p_pin, '') !~ '^\d{6}$' then raise exception 'Your PIN must be 6 digits'; end if;
  if char_length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Enter your name or shop name'; end if;
  if exists (select 1 from public.pm_users where phone = ph) then raise exception 'This number already has an account. Sign in instead.'; end if;
  insert into public.pm_users(phone, pin_hash, name, region, city)
    values (ph, crypt(p_pin, gen_salt('bf')), left(trim(p_name), 50), coalesce(p_region, ''), left(trim(coalesce(p_city, '')), 60))
    returning id into uid;
  return public.pm_new_session(uid);
end $$;

create or replace function public.pm_login(p_phone text, p_pin text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users;
begin
  select * into u from public.pm_users where phone = public.pm_phone(p_phone);
  if u.id is null then return null; end if;
  if u.locked_until is not null and u.locked_until > now() then raise exception 'Too many tries. Wait 15 minutes and try again.'; end if;
  if u.pin_hash <> crypt(coalesce(p_pin, ''), u.pin_hash) then
    update public.pm_users set
      locked_until = case when failures + 1 >= 5 then now() + interval '15 minutes' else null end,
      failures = case when failures + 1 >= 5 then 0 else failures + 1 end
     where id = u.id;
    return null;
  end if;
  update public.pm_users set failures = 0, locked_until = null where id = u.id;
  return public.pm_new_session(u.id);
end $$;

create or replace function public.pm_logout(p_token text) returns void
language sql security definer set search_path = public, extensions as $$
  delete from public.pm_sessions where token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex')
$$;

create or replace function public.pm_me(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_user(p_token);
begin
  return jsonb_build_object('id', u.id, 'name', u.name, 'phone', u.phone, 'region', u.region, 'city', u.city,
    'whatsapp', u.whatsapp, 'verified', u.verified, 'is_admin', u.is_admin, 'since', u.created_at,
    'ads', coalesce((select jsonb_agg(to_jsonb(a) - 'user_id' order by a.created_at desc)
                       from public.pm_ads a where a.user_id = u.id and a.status <> 'removed'), '[]'::jsonb));
end $$;

create or replace function public.pm_save_profile(p_token text, p jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_user(p_token);
begin
  if char_length(trim(coalesce(p->>'name', ''))) < 2 then raise exception 'Enter your name or shop name'; end if;
  update public.pm_users set name = left(trim(p->>'name'), 50), region = coalesce(p->>'region', region),
    city = left(trim(coalesce(p->>'city', city)), 60), whatsapp = coalesce((p->>'whatsapp')::boolean, whatsapp)
   where id = u.id;
end $$;

create or replace function public.pm_save_ad(p_token text, p jsonb) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_user(p_token); aid uuid := nullif(p->>'id', '')::uuid; owner uuid;
        cats text[] := array['Vehicles','Property','Phones & tablets','Electronics','Computers','Home & furniture','Fashion',
          'Beauty & health','Babies & kids','Food & agriculture','Animals & pets','Services','Jobs','Repair & construction','Sports & hobbies','Other'];
        photos text[];
begin
  if not (p->>'category' = any(cats)) then raise exception 'Choose a category'; end if;
  if char_length(trim(coalesce(p->>'title', ''))) < 3 then raise exception 'Give your ad a title'; end if;
  if coalesce(p->>'region', '') = '' then raise exception 'Choose the region'; end if;
  select coalesce(array_agg(v), '{}') into photos
    from (select jsonb_array_elements_text(coalesce(p->'photos', '[]'::jsonb)) v limit 8) z
   where v like 'https://vbvkwahmdckypmoczuhz.supabase.co/storage/v1/object/public/market-photos/pm/' || u.id || '/%';
  if aid is not null then
    select user_id into owner from public.pm_ads where id = aid;
    if owner is not null and owner <> u.id then raise exception 'That ad is not yours'; end if;
  end if;
  if owner is null and (select count(*) from public.pm_ads where user_id = u.id and created_at > now() - interval '1 day') >= 30 then
    raise exception 'You can post up to 30 ads a day';
  end if;
  insert into public.pm_ads as a (id, user_id, category, title, description, price, negotiable, condition, region, city, photos, status)
  values (coalesce(aid, gen_random_uuid()), u.id, p->>'category', left(trim(p->>'title'), 80), left(coalesce(p->>'description', ''), 3000),
          nullif(p->>'price', '')::numeric, coalesce((p->>'negotiable')::boolean, false), coalesce(p->>'condition', ''),
          p->>'region', left(trim(coalesce(p->>'city', '')), 60), photos, 'active')
  on conflict (id) do update set category = excluded.category, title = excluded.title, description = excluded.description,
     price = excluded.price, negotiable = excluded.negotiable, condition = excluded.condition, region = excluded.region,
     city = excluded.city, photos = excluded.photos, updated_at = now()
   where a.status <> 'removed'
  returning a.id into aid;
  return aid;
end $$;

-- Seller marks an ad sold, closes it, puts it back up, or deletes it.
create or replace function public.pm_set_ad(p_token text, p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_user(p_token);
begin
  if p_status = 'delete' then delete from public.pm_ads where id = p_id and user_id = u.id; return; end if;
  if p_status not in ('active','sold','closed') then raise exception 'Unknown status'; end if;
  update public.pm_ads set status = p_status, updated_at = now() where id = p_id and user_id = u.id and status <> 'removed';
end $$;

-- ---------- admin ----------
create or replace function public.pm_admin(p_token text) returns public.pm_users
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_user(p_token);
begin
  if not u.is_admin then raise exception 'Admins only'; end if;
  return u;
end $$;

create or replace function public.pm_claim_admin(p_token text, p_code text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_user(p_token);
begin
  update public.pm_admin_codes set used_at = now()
   where code_hash = encode(digest(trim(coalesce(p_code, '')), 'sha256'), 'hex') and used_at is null;
  if not found then raise exception 'That admin code is not valid'; end if;
  update public.pm_users set is_admin = true, verified = true where id = u.id;
  return true;
end $$;

create or replace function public.pm_admin_overview(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public.pm_admin(p_token);
  return jsonb_build_object(
    'reports', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'reason', r.reason, 'created_at', r.created_at,
        'ad', jsonb_build_object('id', a.id, 'title', a.title, 'status', a.status, 'photo', a.photos[1], 'seller', u.name, 'seller_id', u.id))
        order by r.created_at desc)
      from public.pm_reports r join public.pm_ads a on a.id = r.ad_id join public.pm_users u on u.id = a.user_id), '[]'::jsonb),
    'users', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name, 'phone', u.phone, 'region', u.region,
        'status', u.status, 'verified', u.verified, 'since', u.created_at,
        'ads', (select count(*) from public.pm_ads where user_id = u.id and status = 'active')) order by u.created_at desc)
      from (select * from public.pm_users order by created_at desc limit 300) u), '[]'::jsonb),
    'totals', jsonb_build_object('ads', (select count(*) from public.pm_ads where status = 'active'),
        'users', (select count(*) from public.pm_users), 'contacts', (select coalesce(sum(contacts), 0) from public.pm_ads)));
end $$;

create or replace function public.pm_admin_set_ad(p_token text, p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public.pm_admin(p_token);
  if p_status not in ('active','removed') then raise exception 'Unknown status'; end if;
  update public.pm_ads set status = p_status, updated_at = now() where id = p_id;
  if p_status = 'removed' then delete from public.pm_reports where ad_id = p_id; end if;
end $$;

create or replace function public.pm_admin_set_user(p_token text, p_id uuid, p_status text, p_verified boolean) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare me public.pm_users := public.pm_admin(p_token);
begin
  if p_id = me.id then raise exception 'You cannot change your own account here'; end if;
  if p_status not in ('active','blocked') then raise exception 'Unknown status'; end if;
  update public.pm_users set status = p_status, verified = p_verified where id = p_id;
  if p_status = 'blocked' then delete from public.pm_sessions where user_id = p_id; end if;
end $$;

create or replace function public.pm_admin_clear_report(p_token text, p_report bigint) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public.pm_admin(p_token);
  delete from public.pm_reports where id = p_report;
end $$;

-- Only the public entry points can be called from the website.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'pm\_%' loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;
grant execute on function public.pm_search(jsonb), public.pm_counts(), public.pm_ad(uuid), public.pm_contact(uuid), public.pm_report(uuid,text),
  public.pm_signup(text,text,text,text,text), public.pm_login(text,text), public.pm_logout(text), public.pm_me(text),
  public.pm_save_profile(text,jsonb), public.pm_save_ad(text,jsonb), public.pm_set_ad(text,uuid,text),
  public.pm_claim_admin(text,text), public.pm_admin_overview(text), public.pm_admin_set_ad(text,uuid,text),
  public.pm_admin_set_user(text,uuid,text,boolean), public.pm_admin_clear_report(text,bigint) to anon, authenticated;
-- the photo upload function runs as service_role and needs pm_me
grant execute on function public.pm_me(text) to service_role;

-- To make yourself admin: insert a one-time code, then enter it at #/admin while signed in.
--   insert into public.pm_admin_codes(code_hash) values (encode(extensions.digest('<your secret code>', 'sha256'), 'hex'));

-- Public bucket for ad photos (uploads only through the pm-photo function).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('market-photos', 'market-photos', true, 2097152, array['image/webp','image/jpeg','image/png'])
on conflict (id) do nothing;
