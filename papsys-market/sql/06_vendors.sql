-- Papsy's Market Place, part 6: any kind of vendor. Stores say what kind they are (shop, food vendor, services, event host, farm, other),
-- buyers can filter shops by kind, and there's a new "Food & drinks" category for ready food, chop bars, caterers and drinks.

alter table public.pm_users add column if not exists store_type text not null default 'shop'
  check (store_type in ('shop','food','services','events','farm','other'));

create or replace function public.pm_become_seller(p_token text, p jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare me public.pm_users := public.pm_owner(p_token); ph text := public.pm_phone(p->>'phone'); card text := public.pm_card(p->>'ghana_card');
        kind text := case when p->>'store_type' in ('shop','food','services','events','farm','other') then p->>'store_type' else 'shop' end;
begin
  if char_length(trim(coalesce(p->>'name', ''))) < 2 then raise exception 'Enter your store name'; end if;
  if me.phone is null then
    if ph !~ '^\d{11,15}$' then raise exception 'Enter the phone number buyers should call'; end if;
    if exists (select 1 from public.pm_users where phone = ph and id <> me.id) or exists (select 1 from public.pm_staff where phone = ph) then
      raise exception 'That number is already used by another account'; end if;
  end if;
  if me.ghana_card is null then
    if card is null then raise exception 'Enter your Ghana Card number, like GHA-123456789-0'; end if;
    if exists (select 1 from public.pm_users where ghana_card = card and id <> me.id) then
      raise exception 'That Ghana Card is already linked to another store'; end if;
  end if;
  update public.pm_users set role = 'seller', name = left(trim(p->>'name'), 50), phone = coalesce(phone, ph),
    region = coalesce(nullif(p->>'region', ''), region), city = left(trim(coalesce(p->>'city', city)), 60),
    slug = coalesce(slug, public.pm_slug(p->>'name', id)), store_type = kind,
    ghana_card = coalesce(ghana_card, card), id_submitted_at = coalesce(id_submitted_at, now())
   where id = me.id;
end $$;

create or replace function public.pm_save_profile(p_token text, p jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_owner(p_token); logo text := coalesce(p->>'logo_url', u.logo_url);
begin
  if char_length(trim(coalesce(p->>'name', ''))) < 2 then raise exception 'Enter your name or shop name'; end if;
  if logo <> '' and logo not like 'https://vbvkwahmdckypmoczuhz.supabase.co/storage/v1/object/public/market-photos/pm/' || u.id || '/%' then logo := u.logo_url; end if;
  update public.pm_users set name = left(trim(p->>'name'), 50), region = coalesce(p->>'region', region),
    city = left(trim(coalesce(p->>'city', city)), 60), whatsapp = coalesce((p->>'whatsapp')::boolean, whatsapp),
    bio = left(coalesce(p->>'bio', bio), 600), logo_url = logo,
    store_type = case when p->>'store_type' in ('shop','food','services','events','farm','other') then p->>'store_type' else store_type end
   where id = u.id;
end $$;

create or replace function public.pm_save_ad(p_token text, p jsonb) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_seller(p_token); aid uuid := nullif(p->>'id', '')::uuid; owner uuid;
        cats text[] := array['Vehicles','Property','Phones & tablets','Electronics','Computers','Home & furniture','Fashion',
          'Beauty & health','Babies & kids','Food & agriculture','Food & drinks','Animals & pets','Services','Jobs','Repair & construction','Sports & hobbies',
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

create or replace function public.pm_shops(p jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare q text := nullif(trim(coalesce(p->>'q', '')), '');
begin
  return coalesce((select jsonb_agg(x order by (x->>'verified')::boolean desc, (x->>'ads')::int desc, x->>'name') from (
    select jsonb_build_object('id', u.id, 'name', u.name, 'slug', u.slug, 'bio', u.bio, 'logo_url', u.logo_url, 'region', u.region,
      'city', u.city, 'verified', u.verified, 'since', u.created_at, 'ads', n.ads, 'cats', n.cats,
      'photos', n.photos, 'store_type', u.store_type) x
    from public.pm_users u
    join lateral (select count(*) ads, coalesce(jsonb_agg(distinct a.category), '[]') cats,
                    coalesce((select jsonb_agg(ph) from (select a2.photos[1] ph from public.pm_ads a2 where a2.user_id = u.id and a2.status = 'active'
                       and cardinality(a2.photos) > 0 order by a2.created_at desc limit 3) z), '[]') photos
                   from public.pm_ads a where a.user_id = u.id and a.status = 'active') n on true
    where u.role = 'seller' and u.status = 'active' and u.slug is not null and n.ads > 0
      and (p->>'region' is null or u.region = p->>'region')
      and (p->>'type' is null or u.store_type = p->>'type')
      and (q is null or u.name ilike '%' || q || '%' or u.bio ilike '%' || q || '%' or u.city ilike '%' || q || '%')
    limit 200) s), '[]'::jsonb);
end $$;

create or replace function public.pm_shop(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', u.id, 'name', u.name, 'slug', u.slug, 'bio', u.bio, 'logo_url', u.logo_url, 'region', u.region,
    'city', u.city, 'verified', u.verified, 'since', u.created_at, 'whatsapp', u.whatsapp, 'store_type', u.store_type,
    'ads', (select count(*) from public.pm_ads where user_id = u.id and status = 'active'),
    'sold', (select count(*) from public.pm_ads where user_id = u.id and status = 'sold'))
  from public.pm_users u where (u.slug = p_slug or u.id::text = p_slug) and u.role = 'seller' and u.status = 'active'
$$;


create or replace function public.pm_me(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_user(p_token); f public.pm_staff := public.pm_staff_of(p_token);
begin
  return jsonb_build_object('id', u.id, 'name', u.name, 'phone', u.phone, 'email', u.email, 'region', u.region, 'city', u.city,
    'role', u.role, 'store_type', u.store_type, 'slug', u.slug, 'bio', u.bio, 'logo_url', u.logo_url,
    'whatsapp', u.whatsapp, 'verified', u.verified, 'is_admin', u.is_admin and f.id is null, 'since', u.created_at,
    'ghana_card', case when u.ghana_card is null or f.id is not null then null else 'GHA-•••••' || right(u.ghana_card, 6) end,
    'staff', case when f.id is null then null else jsonb_build_object('id', f.id, 'name', f.name) end,
    'ads', coalesce((select jsonb_agg(to_jsonb(a) - 'user_id' order by a.created_at desc)
                       from public.pm_ads a where a.user_id = u.id and a.status <> 'removed'), '[]'::jsonb));
end $$;
