-- Papsy's Market Place, part 5: sellers give their Ghana Card number when they open a store.
-- Only the number is kept (never a photo or scan of the card: Ghana's 2026 rules forbid keeping copies).
-- The "Verified" badge (pm_users.verified) is set once the number has passed a check: by an ID-check provider later, by an admin for now.

alter table public.pm_users add column if not exists ghana_card text check (ghana_card is null or ghana_card ~ '^GHA-\d{9}-\d$');
alter table public.pm_users add column if not exists id_submitted_at timestamptz;
create unique index if not exists pm_users_ghana_card on public.pm_users (ghana_card) where ghana_card is not null;

create or replace function public.pm_card(p text) returns text
language sql immutable set search_path = public as $$
  select case when d ~ '^\d{10}$' then 'GHA-' || left(d, 9) || '-' || right(d, 1) end
  from (select regexp_replace(upper(coalesce(p, '')), '[^0-9]', '', 'g') d) z
$$;

create or replace function public.pm_become_seller(p_token text, p jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare me public.pm_users := public.pm_owner(p_token); ph text := public.pm_phone(p->>'phone'); card text := public.pm_card(p->>'ghana_card');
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
    slug = coalesce(slug, public.pm_slug(p->>'name', id)),
    ghana_card = coalesce(ghana_card, card), id_submitted_at = coalesce(id_submitted_at, now())
   where id = me.id;
end $$;

-- The seller sees only the last digits of their card.
create or replace function public.pm_me(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_user(p_token); f public.pm_staff := public.pm_staff_of(p_token);
begin
  return jsonb_build_object('id', u.id, 'name', u.name, 'phone', u.phone, 'email', u.email, 'region', u.region, 'city', u.city,
    'role', u.role, 'slug', u.slug, 'bio', u.bio, 'logo_url', u.logo_url,
    'whatsapp', u.whatsapp, 'verified', u.verified, 'is_admin', u.is_admin and f.id is null, 'since', u.created_at,
    'ghana_card', case when u.ghana_card is null or f.id is not null then null else 'GHA-•••••' || right(u.ghana_card, 6) end,
    'staff', case when f.id is null then null else jsonb_build_object('id', f.id, 'name', f.name) end,
    'ads', coalesce((select jsonb_agg(to_jsonb(a) - 'user_id' order by a.created_at desc)
                       from public.pm_ads a where a.user_id = u.id and a.status <> 'removed'), '[]'::jsonb));
end $$;

-- Admins see the full number and whether it's waiting for a check; waiting stores come first.
create or replace function public.pm_admin_overview(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public.pm_admin(p_token);
  return jsonb_build_object(
    'reports', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'reason', r.reason, 'created_at', r.created_at,
        'ad', jsonb_build_object('id', a.id, 'title', a.title, 'status', a.status, 'photo', a.photos[1], 'seller', u.name, 'seller_id', u.id))
        order by r.created_at desc)
      from public.pm_reports r join public.pm_ads a on a.id = r.ad_id join public.pm_users u on u.id = a.user_id), '[]'::jsonb),
    'users', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name, 'phone', coalesce(u.phone, u.email, ''), 'region', u.region,
        'role', u.role, 'status', u.status, 'verified', u.verified, 'since', u.created_at, 'ghana_card', u.ghana_card,
        'waiting', u.ghana_card is not null and not u.verified,
        'ads', (select count(*) from public.pm_ads where user_id = u.id and status = 'active'))
        order by (u.ghana_card is not null and not u.verified) desc, u.created_at desc)
      from (select * from public.pm_users order by created_at desc limit 300) u), '[]'::jsonb),
    'totals', jsonb_build_object('ads', (select count(*) from public.pm_ads where status = 'active'),
        'users', (select count(*) from public.pm_users), 'contacts', (select coalesce(sum(contacts), 0) from public.pm_ads),
        'waiting', (select count(*) from public.pm_users where ghana_card is not null and not verified)));
end $$;

revoke execute on function public.pm_card(text) from public, anon, authenticated;
