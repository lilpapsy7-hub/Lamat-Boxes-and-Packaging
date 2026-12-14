-- Papsy's Market Place, part 2: buyer or seller accounts, Google sign-in, shops, the seller app (stock, sales) and staff.
-- Shop details live on the seller's own pm_users row. Staff sign in with their own phone + PIN and act for their shop.

alter table public.pm_users alter column phone drop not null;
alter table public.pm_users alter column pin_hash drop not null;
alter table public.pm_users add column if not exists role text not null default 'seller' check (role in ('buyer','seller'));
alter table public.pm_users add column if not exists email text;
alter table public.pm_users add column if not exists auth_id uuid unique;
alter table public.pm_users add column if not exists slug text unique;
alter table public.pm_users add column if not exists bio text not null default '' check (char_length(bio) <= 600);
alter table public.pm_users add column if not exists logo_url text not null default '';

alter table public.pm_ads add column if not exists stock int check (stock is null or stock >= 0);   -- null = not counted
alter table public.pm_ads add column if not exists event_at timestamptz;                             -- events only
alter table public.pm_ads add column if not exists venue text not null default '' check (char_length(venue) <= 120);
create index if not exists pm_ads_events on public.pm_ads (event_at) where event_at is not null;

create table if not exists public.pm_staff (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.pm_users(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 50),
  phone text not null unique,
  pin_hash text not null,
  active boolean not null default true,
  failures int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists pm_staff_owner on public.pm_staff (owner_id);

alter table public.pm_sessions add column if not exists staff_id uuid references public.pm_staff(id) on delete cascade;

create table if not exists public.pm_sales (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.pm_users(id) on delete cascade,
  ad_id uuid references public.pm_ads(id) on delete set null,
  item text not null check (char_length(item) between 1 and 120),
  qty int not null default 1 check (qty between 1 and 100000),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  total numeric(14,2) not null,
  method text not null default 'cash' check (method in ('cash','momo','bank','other')),
  buyer_name text not null default '',
  buyer_phone text not null default '',
  note text not null default '' check (char_length(note) <= 300),
  staff_id uuid references public.pm_staff(id) on delete set null,
  staff_name text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists pm_sales_user on public.pm_sales (user_id, created_at desc);

alter table public.pm_staff enable row level security;
alter table public.pm_sales enable row level security;
revoke all on public.pm_staff, public.pm_sales from anon, authenticated;

-- ---------- who is calling ----------
-- The shop owner's row for any session (owner or staff).
create or replace function public.pm_user(p_token text) returns public.pm_users
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users;
begin
  select us.* into u from public.pm_sessions s join public.pm_users us on us.id = s.user_id
   where s.token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex') and s.expires_at > now();
  if u.id is null then raise exception 'Please sign in again' using errcode = '28000'; end if;
  if u.status = 'blocked' then raise exception 'This account has been blocked'; end if;
  if exists (select 1 from public.pm_sessions s join public.pm_staff f on f.id = s.staff_id
              where s.token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex') and not f.active) then
    raise exception 'Your staff access has been removed' using errcode = '28000';
  end if;
  return u;
end $$;

-- The staff member behind a session, or null for the owner.
create or replace function public.pm_staff_of(p_token text) returns public.pm_staff
language sql stable security definer set search_path = public, extensions as $$
  select f.* from public.pm_sessions s join public.pm_staff f on f.id = s.staff_id
   where s.token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex')
$$;

create or replace function public.pm_owner(p_token text) returns public.pm_users
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_user(p_token);
begin
  if (public.pm_staff_of(p_token)).id is not null then raise exception 'Only the shop owner can do this'; end if;
  return u;
end $$;

create or replace function public.pm_seller(p_token text) returns public.pm_users
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_user(p_token);
begin
  if u.role <> 'seller' then raise exception 'Open your shop first to sell' using errcode = 'P0002'; end if;
  if u.phone is null then raise exception 'Add your phone number so buyers can reach you'; end if;
  return u;
end $$;

create or replace function public.pm_slug(p_name text, p_user uuid) returns text
language plpgsql security definer set search_path = public as $$
declare base text := trim(both '-' from regexp_replace(lower(coalesce(p_name, '')), '[^a-z0-9]+', '-', 'g')); s text; n int := 1;
begin
  if base = '' then base := 'shop'; end if;
  base := left(base, 40); s := base;
  while exists (select 1 from public.pm_users where slug = s and id <> p_user) loop n := n + 1; s := base || '-' || n; end loop;
  return s;
end $$;

-- ---------- accounts ----------
drop function if exists public.pm_signup(text,text,text,text,text);
create or replace function public.pm_signup(p_phone text, p_pin text, p_name text, p_region text, p_city text, p_role text default 'seller')
returns text language plpgsql security definer set search_path = public, extensions as $$
declare ph text := public.pm_phone(p_phone); uid uuid; r text := case when p_role = 'buyer' then 'buyer' else 'seller' end;
begin
  if ph !~ '^\d{11,15}$' then raise exception 'Enter a valid phone number'; end if;
  if coalesce(p_pin, '') !~ '^\d{6}$' then raise exception 'Your PIN must be 6 digits'; end if;
  if char_length(trim(coalesce(p_name, ''))) < 2 then raise exception '%', case when r = 'seller' then 'Enter your shop name' else 'Enter your name' end; end if;
  if exists (select 1 from public.pm_users where phone = ph) or exists (select 1 from public.pm_staff where phone = ph) then
    raise exception 'This number already has an account. Sign in instead.'; end if;
  insert into public.pm_users(phone, pin_hash, name, region, city, role)
    values (ph, crypt(p_pin, gen_salt('bf')), left(trim(p_name), 50), coalesce(p_region, ''), left(trim(coalesce(p_city, '')), 60), r)
    returning id into uid;
  if r = 'seller' then update public.pm_users set slug = public.pm_slug(name, id) where id = uid; end if;
  return public.pm_new_session(uid);
end $$;

-- Phone + PIN sign-in for owners and staff alike.
create or replace function public.pm_login(p_phone text, p_pin text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare ph text := public.pm_phone(p_phone); u public.pm_users; f public.pm_staff; t text;
begin
  select * into u from public.pm_users where phone = ph;
  if u.id is null then
    select * into f from public.pm_staff where phone = ph and active;
    if f.id is null then return null; end if;
    if f.locked_until is not null and f.locked_until > now() then raise exception 'Too many tries. Wait 15 minutes and try again.'; end if;
    if f.pin_hash <> crypt(coalesce(p_pin, ''), f.pin_hash) then
      update public.pm_staff set locked_until = case when failures + 1 >= 5 then now() + interval '15 minutes' end,
        failures = case when failures + 1 >= 5 then 0 else failures + 1 end where id = f.id;
      return null;
    end if;
    update public.pm_staff set failures = 0, locked_until = null where id = f.id;
    t := public.pm_new_session(f.owner_id);
    update public.pm_sessions set staff_id = f.id where token_hash = encode(digest(t, 'sha256'), 'hex');
    return t;
  end if;
  if u.pin_hash is null then raise exception 'This account uses Google. Tap Continue with Google.'; end if;
  if u.locked_until is not null and u.locked_until > now() then raise exception 'Too many tries. Wait 15 minutes and try again.'; end if;
  if u.pin_hash <> crypt(coalesce(p_pin, ''), u.pin_hash) then
    update public.pm_users set locked_until = case when failures + 1 >= 5 then now() + interval '15 minutes' end,
      failures = case when failures + 1 >= 5 then 0 else failures + 1 end where id = u.id;
    return null;
  end if;
  update public.pm_users set failures = 0, locked_until = null where id = u.id;
  return public.pm_new_session(u.id);
end $$;

-- Google sign-in: the website signs in with Supabase Auth, then trades that sign-in for a market session.
create or replace function public.pm_google(p_role text default 'buyer') returns text
language plpgsql security definer set search_path = public, extensions as $$
declare aid uuid := auth.uid(); j jsonb := auth.jwt(); em text; nm text; u public.pm_users;
begin
  if aid is null then raise exception 'Google sign-in did not finish. Try again.'; end if;
  em := lower(j->>'email');
  nm := coalesce(nullif(j->'user_metadata'->>'full_name', ''), nullif(j->'user_metadata'->>'name', ''), split_part(coalesce(em, 'New user'), '@', 1));
  select * into u from public.pm_users where auth_id = aid;
  if u.id is null and em is not null then
    select * into u from public.pm_users where email = em and auth_id is null;
    if u.id is not null then update public.pm_users set auth_id = aid where id = u.id; end if;
  end if;
  if u.id is null then
    insert into public.pm_users(name, email, auth_id, role) values (left(nm, 50), em, aid, case when p_role = 'seller' then 'seller' else 'buyer' end)
      returning * into u;
  end if;
  if u.status = 'blocked' then raise exception 'This account has been blocked'; end if;
  return public.pm_new_session(u.id);
end $$;

-- A buyer opens a shop (also how a Google account adds the phone number buyers will call).
create or replace function public.pm_become_seller(p_token text, p jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare me public.pm_users := public.pm_owner(p_token); ph text := public.pm_phone(p->>'phone');
begin
  if char_length(trim(coalesce(p->>'name', ''))) < 2 then raise exception 'Enter your shop name'; end if;
  if me.phone is null then
    if ph !~ '^\d{11,15}$' then raise exception 'Enter the phone number buyers should call'; end if;
    if exists (select 1 from public.pm_users where phone = ph and id <> me.id) or exists (select 1 from public.pm_staff where phone = ph) then
      raise exception 'That number is already used by another account'; end if;
  end if;
  update public.pm_users set role = 'seller', name = left(trim(p->>'name'), 50), phone = coalesce(phone, ph),
    region = coalesce(nullif(p->>'region', ''), region), city = left(trim(coalesce(p->>'city', city)), 60),
    slug = coalesce(slug, public.pm_slug(p->>'name', id))
   where id = me.id;
end $$;

create or replace function public.pm_me(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_user(p_token); f public.pm_staff := public.pm_staff_of(p_token);
begin
  return jsonb_build_object('id', u.id, 'name', u.name, 'phone', u.phone, 'email', u.email, 'region', u.region, 'city', u.city,
    'role', u.role, 'slug', u.slug, 'bio', u.bio, 'logo_url', u.logo_url,
    'whatsapp', u.whatsapp, 'verified', u.verified, 'is_admin', u.is_admin and f.id is null, 'since', u.created_at,
    'staff', case when f.id is null then null else jsonb_build_object('id', f.id, 'name', f.name) end,
    'ads', coalesce((select jsonb_agg(to_jsonb(a) - 'user_id' order by a.created_at desc)
                       from public.pm_ads a where a.user_id = u.id and a.status <> 'removed'), '[]'::jsonb));
end $$;

create or replace function public.pm_save_profile(p_token text, p jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_owner(p_token); logo text := coalesce(p->>'logo_url', u.logo_url);
begin
  if char_length(trim(coalesce(p->>'name', ''))) < 2 then raise exception 'Enter your name or shop name'; end if;
  if logo <> '' and logo not like 'https://vbvkwahmdckypmoczuhz.supabase.co/storage/v1/object/public/market-photos/pm/' || u.id || '/%' then logo := u.logo_url; end if;
  update public.pm_users set name = left(trim(p->>'name'), 50), region = coalesce(p->>'region', region),
    city = left(trim(coalesce(p->>'city', city)), 60), whatsapp = coalesce((p->>'whatsapp')::boolean, whatsapp),
    bio = left(coalesce(p->>'bio', bio), 600), logo_url = logo
   where id = u.id;
end $$;

create or replace function public.pm_save_ad(p_token text, p jsonb) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_seller(p_token); aid uuid := nullif(p->>'id', '')::uuid; owner uuid;
        cats text[] := array['Vehicles','Property','Phones & tablets','Electronics','Computers','Home & furniture','Fashion',
          'Beauty & health','Babies & kids','Food & agriculture','Animals & pets','Services','Jobs','Repair & construction','Sports & hobbies',
          'Events & tickets','Other'];
        photos text[]; stk int := nullif(p->>'stock', '')::int;
        ev timestamptz := case when p->>'category' = 'Events & tickets' then nullif(p->>'event_at', '')::timestamptz end;
begin
  if not (p->>'category' = any(cats)) then raise exception 'Choose a category'; end if;
  if char_length(trim(coalesce(p->>'title', ''))) < 3 then raise exception 'Give your ad a title'; end if;
  if coalesce(p->>'region', '') = '' then raise exception 'Choose the region'; end if;
  if stk is not null and stk < 0 then raise exception 'Stock cannot be below 0'; end if;
  if p->>'category' = 'Events & tickets' then
    if ev is null then raise exception 'Choose the date and time of the event'; end if;
    if char_length(trim(coalesce(p->>'venue', ''))) < 2 then raise exception 'Enter the venue'; end if;
  end if;
  select coalesce(array_agg(v), '{}') into photos
    from (select jsonb_array_elements_text(coalesce(p->'photos', '[]'::jsonb)) v limit 8) z
   where v like 'https://vbvkwahmdckypmoczuhz.supabase.co/storage/v1/object/public/market-photos/pm/' || u.id || '/%';
  if aid is not null then
    select user_id into owner from public.pm_ads where id = aid;
    if owner is not null and owner <> u.id then raise exception 'That ad is not yours'; end if;
  end if;
  if owner is null and (select count(*) from public.pm_ads where user_id = u.id and created_at > now() - interval '1 day') >= 60 then
    raise exception 'You can post up to 60 ads a day';
  end if;
  insert into public.pm_ads as a (id, user_id, category, title, description, price, negotiable, condition, region, city, photos, stock, event_at, venue, status)
  values (coalesce(aid, gen_random_uuid()), u.id, p->>'category', left(trim(p->>'title'), 80), left(coalesce(p->>'description', ''), 3000),
          nullif(p->>'price', '')::numeric, coalesce((p->>'negotiable')::boolean, false), coalesce(p->>'condition', ''),
          p->>'region', left(trim(coalesce(p->>'city', '')), 60), photos, stk, ev, case when ev is null then '' else left(trim(p->>'venue'), 120) end,
          case when stk = 0 then 'sold' else 'active' end)
  on conflict (id) do update set category = excluded.category, title = excluded.title, description = excluded.description,
     price = excluded.price, negotiable = excluded.negotiable, condition = excluded.condition, region = excluded.region,
     city = excluded.city, photos = excluded.photos, stock = excluded.stock, event_at = excluded.event_at, venue = excluded.venue,
     status = case when excluded.stock = 0 then 'sold' when a.status = 'sold' and coalesce(excluded.stock, 0) > 0 then 'active' else a.status end,
     updated_at = now()
   where a.status <> 'removed'
  returning a.id into aid;
  return aid;
end $$;

create or replace function public.pm_set_ad(p_token text, p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_user(p_token);
begin
  if p_status = 'delete' then
    perform public.pm_owner(p_token);
    delete from public.pm_ads where id = p_id and user_id = u.id; return;
  end if;
  if p_status not in ('active','sold','closed') then raise exception 'Unknown status'; end if;
  update public.pm_ads set status = p_status, stock = case when p_status = 'active' and stock = 0 then null else stock end, updated_at = now()
   where id = p_id and user_id = u.id and status <> 'removed';
end $$;

-- Ads now carry the shop's address and logo.
create or replace function public.pm_ad_json(a public.pm_ads, u public.pm_users) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('id', a.id, 'category', a.category, 'title', a.title, 'description', a.description,
    'price', a.price, 'negotiable', a.negotiable, 'condition', a.condition, 'region', a.region, 'city', a.city,
    'photos', to_jsonb(a.photos), 'status', a.status, 'views', a.views, 'created_at', a.created_at, 'stock', a.stock,
    'event_at', a.event_at, 'venue', a.venue,
    'boosted', coalesce(a.boosted_until > now(), false),
    'seller', jsonb_build_object('id', u.id, 'name', u.name, 'slug', u.slug, 'logo_url', u.logo_url, 'verified', u.verified, 'since', u.created_at, 'whatsapp', u.whatsapp))
$$;

-- Search: past events drop out; with "events": true, only upcoming events, soonest first.
create or replace function public.pm_search(p jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare q text := nullif(trim(coalesce(p->>'q', '')), '');
        lim int := least(greatest(coalesce((p->>'limit')::int, 40), 1), 60);
        off int := greatest(coalesce((p->>'offset')::int, 0), 0);
        srt text := coalesce(p->>'sort', 'new');
        evs boolean := coalesce((p->>'events')::boolean, false) or p->>'category' = 'Events & tickets';
        upto timestamptz := nullif(p->>'before', '')::timestamptz;
begin
  return coalesce((select jsonb_agg(public.pm_ad_json(a, u) order by r.rn)
    from (select a.id, row_number() over (order by
             case when evs and srt = 'new' then a.event_at end asc,
             case when srt = 'new' then coalesce(a.boosted_until > now(), false) end desc nulls last,
             case when srt = 'cheap' then a.price end asc nulls last,
             case when srt = 'dear' then a.price end desc nulls last, a.created_at desc) rn
           from public.pm_ads a join public.pm_users u on u.id = a.user_id
           where a.status = 'active' and u.status = 'active'
             and (a.event_at is null or a.event_at > now() - interval '6 hours')
             and (not evs or a.event_at is not null)
             and (upto is null or a.event_at < upto)
             and (p->>'category' is null or a.category = p->>'category')
             and (p->>'region' is null or a.region = p->>'region')
             and (p->>'condition' is null or a.condition = p->>'condition')
             and (p->>'min' is null or a.price >= (p->>'min')::numeric)
             and (p->>'max' is null or a.price <= (p->>'max')::numeric)
             and (p->>'seller' is null or a.user_id = (p->>'seller')::uuid)
             and (q is null or a.title ilike '%' || q || '%' or a.description ilike '%' || q || '%' or a.category ilike '%' || q || '%'
                  or a.city ilike '%' || q || '%' or a.venue ilike '%' || q || '%')
           order by rn limit lim offset off) r
    join public.pm_ads a on a.id = r.id join public.pm_users u on u.id = a.user_id), '[]'::jsonb);
end $$;

-- ---------- shops (anyone) ----------
create or replace function public.pm_shops(p jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare q text := nullif(trim(coalesce(p->>'q', '')), '');
begin
  return coalesce((select jsonb_agg(x order by (x->>'verified')::boolean desc, (x->>'ads')::int desc, x->>'name') from (
    select jsonb_build_object('id', u.id, 'name', u.name, 'slug', u.slug, 'bio', u.bio, 'logo_url', u.logo_url, 'region', u.region,
      'city', u.city, 'verified', u.verified, 'since', u.created_at, 'ads', n.ads, 'cats', n.cats,
      'photos', n.photos) x
    from public.pm_users u
    join lateral (select count(*) ads, coalesce(jsonb_agg(distinct a.category), '[]') cats,
                    coalesce((select jsonb_agg(ph) from (select a2.photos[1] ph from public.pm_ads a2 where a2.user_id = u.id and a2.status = 'active'
                       and cardinality(a2.photos) > 0 order by a2.created_at desc limit 3) z), '[]') photos
                   from public.pm_ads a where a.user_id = u.id and a.status = 'active') n on true
    where u.role = 'seller' and u.status = 'active' and u.slug is not null and n.ads > 0
      and (p->>'region' is null or u.region = p->>'region')
      and (q is null or u.name ilike '%' || q || '%' or u.bio ilike '%' || q || '%' or u.city ilike '%' || q || '%')
    limit 200) s), '[]'::jsonb);
end $$;

create or replace function public.pm_shop(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', u.id, 'name', u.name, 'slug', u.slug, 'bio', u.bio, 'logo_url', u.logo_url, 'region', u.region,
    'city', u.city, 'verified', u.verified, 'since', u.created_at, 'whatsapp', u.whatsapp,
    'ads', (select count(*) from public.pm_ads where user_id = u.id and status = 'active'),
    'sold', (select count(*) from public.pm_ads where user_id = u.id and status = 'sold'))
  from public.pm_users u where (u.slug = p_slug or u.id::text = p_slug) and u.role = 'seller' and u.status = 'active'
$$;

create or replace function public.pm_contact_shop(p_id uuid) returns text
language sql security definer set search_path = public as $$
  select phone from public.pm_users where id = p_id and role = 'seller' and status = 'active'
$$;

-- ---------- seller app: sales ----------
create or replace function public.pm_record_sale(p_token text, p jsonb) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_seller(p_token); f public.pm_staff := public.pm_staff_of(p_token);
        a public.pm_ads; q int := coalesce(nullif(p->>'qty', '')::int, 1); pr numeric := nullif(p->>'price', '')::numeric;
        it text := trim(coalesce(p->>'item', '')); sid uuid;
begin
  if q < 1 then raise exception 'Quantity must be at least 1'; end if;
  if nullif(p->>'ad_id', '') is not null then
    select * into a from public.pm_ads where id = (p->>'ad_id')::uuid and user_id = u.id for update;
    if a.id is null then raise exception 'That item is not in your shop'; end if;
    if a.stock is not null and a.stock < q then raise exception 'Only % left in stock', a.stock; end if;
    it := coalesce(nullif(it, ''), a.title); pr := coalesce(pr, a.price);
    if a.stock is not null then
      update public.pm_ads set stock = stock - q, status = case when stock - q = 0 then 'sold' else status end, updated_at = now() where id = a.id;
    end if;
  end if;
  if it = '' then raise exception 'What did you sell?'; end if;
  if pr is null or pr < 0 then raise exception 'Enter the price'; end if;
  insert into public.pm_sales(user_id, ad_id, item, qty, unit_price, total, method, buyer_name, buyer_phone, note, staff_id, staff_name)
  values (u.id, a.id, left(it, 120), q, pr, pr * q, coalesce(nullif(p->>'method', ''), 'cash'), left(coalesce(p->>'buyer_name', ''), 60),
          left(coalesce(p->>'buyer_phone', ''), 20), left(coalesce(p->>'note', ''), 300), f.id, coalesce(f.name, ''))
  returning id into sid;
  return sid;
end $$;

-- Undo a sale (owner only): puts the stock back.
create or replace function public.pm_delete_sale(p_token text, p_id uuid) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_owner(p_token); s public.pm_sales;
begin
  delete from public.pm_sales where id = p_id and user_id = u.id returning * into s;
  if s.ad_id is not null then
    update public.pm_ads set stock = stock + s.qty, status = case when status = 'sold' then 'active' else status end
     where id = s.ad_id and stock is not null;
  end if;
end $$;

-- Dashboard and sales list. Staff see only today's sales and the goods; the owner sees everything.
create or replace function public.pm_dash(p_token text, p_days int default 30) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_user(p_token); f public.pm_staff := public.pm_staff_of(p_token);
        d int := least(greatest(coalesce(p_days, 30), 1), 366);
        since timestamptz := case when f.id is null then date_trunc('day', now() at time zone 'Africa/Accra') at time zone 'Africa/Accra' - make_interval(days => d - 1)
                                  else date_trunc('day', now() at time zone 'Africa/Accra') at time zone 'Africa/Accra' end;
        today timestamptz := date_trunc('day', now() at time zone 'Africa/Accra') at time zone 'Africa/Accra';
begin
  return jsonb_build_object(
    'staff', f.id is not null,
    'today', (select jsonb_build_object('total', coalesce(sum(total), 0), 'count', count(*)) from public.pm_sales where user_id = u.id and created_at >= today
                and (f.id is null or staff_id = f.id)),
    'period', case when f.id is null then (select jsonb_build_object('days', d, 'total', coalesce(sum(total), 0), 'count', count(*), 'items', coalesce(sum(qty), 0))
                from public.pm_sales where user_id = u.id and created_at >= since) end,
    'daily', case when f.id is null then (select coalesce(jsonb_agg(jsonb_build_object('day', g.day, 'total', coalesce(t.total, 0)) order by g.day), '[]')
                from generate_series((since at time zone 'Africa/Accra')::date, (now() at time zone 'Africa/Accra')::date, interval '1 day') g(day)
                left join (select (created_at at time zone 'Africa/Accra')::date as d, sum(total) as total from public.pm_sales
                             where user_id = u.id and created_at >= since group by 1) t on t.d = g.day::date) end,
    'top', case when f.id is null then (select coalesce(jsonb_agg(x order by (x->>'total')::numeric desc), '[]') from (
                select jsonb_build_object('item', item, 'qty', sum(qty), 'total', sum(total)) x from public.pm_sales
                 where user_id = u.id and created_at >= since group by item order by sum(total) desc limit 5) z) end,
    'methods', case when f.id is null then (select coalesce(jsonb_object_agg(method, t), '{}') from (select method, sum(total) t from public.pm_sales
                 where user_id = u.id and created_at >= since group by method) z) end,
    'views', (select coalesce(sum(views), 0) from public.pm_ads where user_id = u.id),
    'contacts', (select coalesce(sum(contacts), 0) from public.pm_ads where user_id = u.id),
    'low', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'stock', stock) order by stock), '[]')
              from public.pm_ads where user_id = u.id and stock is not null and stock <= 3 and status <> 'removed'),
    'sales', (select coalesce(jsonb_agg(to_jsonb(s) - 'user_id' order by s.created_at desc), '[]') from (
                select * from public.pm_sales where user_id = u.id and created_at >= since and (f.id is null or staff_id = f.id)
                 order by created_at desc limit 300) s));
end $$;

-- ---------- seller app: staff (owner only) ----------
create or replace function public.pm_staff_list(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_owner(p_token);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'phone', f.phone, 'active', f.active, 'since', f.created_at,
      'today', (select coalesce(sum(total), 0) from public.pm_sales s where s.staff_id = f.id
                 and s.created_at >= date_trunc('day', now() at time zone 'Africa/Accra') at time zone 'Africa/Accra')) order by f.created_at)
    from public.pm_staff f where f.owner_id = u.id), '[]'::jsonb);
end $$;

create or replace function public.pm_staff_save(p_token text, p jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_seller(p_token); ph text := public.pm_phone(p->>'phone'); sid uuid := nullif(p->>'id', '')::uuid;
begin
  perform public.pm_owner(p_token);
  if sid is null then
    if char_length(trim(coalesce(p->>'name', ''))) < 2 then raise exception 'Enter the staff member''s name'; end if;
    if ph !~ '^\d{11,15}$' then raise exception 'Enter a valid phone number'; end if;
    if coalesce(p->>'pin', '') !~ '^\d{6}$' then raise exception 'The PIN must be 6 digits'; end if;
    if exists (select 1 from public.pm_users where phone = ph) or exists (select 1 from public.pm_staff where phone = ph) then
      raise exception 'That number already has an account'; end if;
    if (select count(*) from public.pm_staff where owner_id = u.id) >= 20 then raise exception 'A shop can have up to 20 staff'; end if;
    insert into public.pm_staff(owner_id, name, phone, pin_hash) values (u.id, left(trim(p->>'name'), 50), ph, crypt(p->>'pin', gen_salt('bf')));
  else
    update public.pm_staff set active = coalesce((p->>'active')::boolean, active),
      pin_hash = case when coalesce(p->>'pin', '') ~ '^\d{6}$' then crypt(p->>'pin', gen_salt('bf')) else pin_hash end
     where id = sid and owner_id = u.id;
    if coalesce((p->>'active')::boolean, true) = false then delete from public.pm_sessions where staff_id = sid; end if;
  end if;
end $$;

create or replace function public.pm_staff_remove(p_token text, p_id uuid) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_owner(p_token);
begin
  delete from public.pm_staff where id = p_id and owner_id = u.id;
end $$;

-- Admin list shows buyer or seller.
create or replace function public.pm_admin_overview(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public.pm_admin(p_token);
  if (public.pm_staff_of(p_token)).id is not null then raise exception 'Admins only'; end if;
  return jsonb_build_object(
    'reports', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'reason', r.reason, 'created_at', r.created_at,
        'ad', jsonb_build_object('id', a.id, 'title', a.title, 'status', a.status, 'photo', a.photos[1], 'seller', u.name, 'seller_id', u.id))
        order by r.created_at desc)
      from public.pm_reports r join public.pm_ads a on a.id = r.ad_id join public.pm_users u on u.id = a.user_id), '[]'::jsonb),
    'users', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name, 'phone', coalesce(u.phone, u.email, ''), 'region', u.region,
        'role', u.role, 'status', u.status, 'verified', u.verified, 'since', u.created_at,
        'ads', (select count(*) from public.pm_ads where user_id = u.id and status = 'active')) order by u.created_at desc)
      from (select * from public.pm_users order by created_at desc limit 300) u), '[]'::jsonb),
    'totals', jsonb_build_object('ads', (select count(*) from public.pm_ads where status = 'active'),
        'users', (select count(*) from public.pm_users), 'contacts', (select coalesce(sum(contacts), 0) from public.pm_ads)));
end $$;

-- Only the public entry points can be called from the website.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'pm\_%' loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;
grant execute on function public.pm_search(jsonb), public.pm_counts(), public.pm_ad(uuid), public.pm_contact(uuid), public.pm_report(uuid,text),
  public.pm_signup(text,text,text,text,text,text), public.pm_login(text,text), public.pm_logout(text), public.pm_me(text),
  public.pm_save_profile(text,jsonb), public.pm_save_ad(text,jsonb), public.pm_set_ad(text,uuid,text), public.pm_become_seller(text,jsonb),
  public.pm_shops(jsonb), public.pm_shop(text), public.pm_contact_shop(uuid),
  public.pm_record_sale(text,jsonb), public.pm_delete_sale(text,uuid), public.pm_dash(text,int),
  public.pm_staff_list(text), public.pm_staff_save(text,jsonb), public.pm_staff_remove(text,uuid),
  public.pm_claim_admin(text,text), public.pm_admin_overview(text), public.pm_admin_set_ad(text,uuid,text),
  public.pm_admin_set_user(text,uuid,text,boolean), public.pm_admin_clear_report(text,bigint) to anon, authenticated;
grant execute on function public.pm_google(text) to authenticated;
grant execute on function public.pm_me(text) to service_role;
