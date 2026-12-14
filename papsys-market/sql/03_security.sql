-- Papsy's Market Place, part 3: security tightening.
-- 1. Staff can never act as an admin, even when their shop owner is one.
-- 2. Limits per internet address: sign-ups, wrong PINs and staff sign-ins, so nobody can mass-create accounts or guess PINs across many numbers.

create table if not exists public.pm_hits (
  kind text not null,
  ip text not null,
  at timestamptz not null default now()
);
create index if not exists pm_hits_lookup on public.pm_hits (kind, ip, at desc);
alter table public.pm_hits enable row level security;
revoke all on public.pm_hits from anon, authenticated;

-- The caller's address, as passed on by Supabase's API gateway.
create or replace function public.pm_ip() returns text
language sql stable set search_path = public as $$
  select coalesce(nullif(split_part(coalesce(current_setting('request.headers', true)::jsonb->>'x-forwarded-for', ''), ',', 1), ''), 'unknown')
$$;

-- Raises once an address has used up its allowance for this kind of action.
create or replace function public.pm_limit(p_kind text, p_max int, p_window interval) returns void
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.pm_hits where kind = p_kind and ip = public.pm_ip() and at > now() - p_window) >= p_max then
    raise exception 'Too many tries from this connection. Wait a while and try again.';
  end if;
end $$;

create or replace function public.pm_hit(p_kind text) returns void
language sql security definer set search_path = public as $$
  insert into public.pm_hits(kind, ip) values (p_kind, public.pm_ip());
  delete from public.pm_hits where at < now() - interval '2 days' and random() < 0.01;
$$;

create or replace function public.pm_admin(p_token text) returns public.pm_users
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_user(p_token);
begin
  if not u.is_admin or (public.pm_staff_of(p_token)).id is not null then raise exception 'Admins only'; end if;
  return u;
end $$;

create or replace function public.pm_claim_admin(p_token text, p_code text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_owner(p_token);
begin
  update public.pm_admin_codes set used_at = now()
   where code_hash = encode(digest(trim(coalesce(p_code, '')), 'sha256'), 'hex') and used_at is null;
  if not found then raise exception 'That admin code is not valid'; end if;
  update public.pm_users set is_admin = true, verified = true where id = u.id;
  return true;
end $$;

-- Sign-up: at most 5 new accounts an hour from one address.
create or replace function public.pm_signup(p_phone text, p_pin text, p_name text, p_region text, p_city text, p_role text default 'seller')
returns text language plpgsql security definer set search_path = public, extensions as $$
declare ph text := public.pm_phone(p_phone); uid uuid; r text := case when p_role = 'buyer' then 'buyer' else 'seller' end;
begin
  perform public.pm_limit('signup', 5, interval '1 hour');
  if ph !~ '^\d{11,15}$' then raise exception 'Enter a valid phone number'; end if;
  if coalesce(p_pin, '') !~ '^\d{6}$' then raise exception 'Your PIN must be 6 digits'; end if;
  if p_pin ~ '^(\d)\1{5}$' or p_pin in ('123456', '654321', '012345', '123123') then raise exception 'That PIN is too easy to guess. Choose another.'; end if;
  if char_length(trim(coalesce(p_name, ''))) < 2 then raise exception '%', case when r = 'seller' then 'Enter your shop name' else 'Enter your name' end; end if;
  if exists (select 1 from public.pm_users where phone = ph) or exists (select 1 from public.pm_staff where phone = ph) then
    raise exception 'This number already has an account. Sign in instead.'; end if;
  insert into public.pm_users(phone, pin_hash, name, region, city, role)
    values (ph, crypt(p_pin, gen_salt('bf')), left(trim(p_name), 50), coalesce(p_region, ''), left(trim(coalesce(p_city, '')), 60), r)
    returning id into uid;
  if r = 'seller' then update public.pm_users set slug = public.pm_slug(name, id) where id = uid; end if;
  perform public.pm_hit('signup');
  return public.pm_new_session(uid);
end $$;

-- Sign-in: besides the 5-tries lock per number, one address gets at most 20 wrong tries an hour across all numbers.
create or replace function public.pm_login(p_phone text, p_pin text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare ph text := public.pm_phone(p_phone); u public.pm_users; f public.pm_staff; t text;
begin
  perform public.pm_limit('pin', 20, interval '1 hour');
  select * into u from public.pm_users where phone = ph;
  if u.id is null then
    select * into f from public.pm_staff where phone = ph and active;
    if f.id is null then perform public.pm_hit('pin'); return null; end if;
    if f.locked_until is not null and f.locked_until > now() then raise exception 'Too many tries. Wait 15 minutes and try again.'; end if;
    if f.pin_hash <> crypt(coalesce(p_pin, ''), f.pin_hash) then
      update public.pm_staff set locked_until = case when failures + 1 >= 5 then now() + interval '15 minutes' end,
        failures = case when failures + 1 >= 5 then 0 else failures + 1 end where id = f.id;
      perform public.pm_hit('pin');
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
    perform public.pm_hit('pin');
    return null;
  end if;
  update public.pm_users set failures = 0, locked_until = null where id = u.id;
  return public.pm_new_session(u.id);
end $$;

-- Staff: no easy PINs either.
create or replace function public.pm_staff_save(p_token text, p jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare u public.pm_users := public.pm_seller(p_token); ph text := public.pm_phone(p->>'phone'); sid uuid := nullif(p->>'id', '')::uuid;
        pin text := coalesce(p->>'pin', '');
begin
  perform public.pm_owner(p_token);
  if pin ~ '^(\d)\1{5}$' or pin in ('123456', '654321', '012345', '123123') then raise exception 'That PIN is too easy to guess. Choose another.'; end if;
  if sid is null then
    if char_length(trim(coalesce(p->>'name', ''))) < 2 then raise exception 'Enter the staff member''s name'; end if;
    if ph !~ '^\d{11,15}$' then raise exception 'Enter a valid phone number'; end if;
    if pin !~ '^\d{6}$' then raise exception 'The PIN must be 6 digits'; end if;
    if exists (select 1 from public.pm_users where phone = ph) or exists (select 1 from public.pm_staff where phone = ph) then
      raise exception 'That number already has an account'; end if;
    if (select count(*) from public.pm_staff where owner_id = u.id) >= 20 then raise exception 'A shop can have up to 20 staff'; end if;
    insert into public.pm_staff(owner_id, name, phone, pin_hash) values (u.id, left(trim(p->>'name'), 50), ph, crypt(pin, gen_salt('bf')));
  else
    if pin <> '' and pin !~ '^\d{6}$' then raise exception 'The PIN must be 6 digits'; end if;
    update public.pm_staff set active = coalesce((p->>'active')::boolean, active),
      pin_hash = case when pin ~ '^\d{6}$' then crypt(pin, gen_salt('bf')) else pin_hash end
     where id = sid and owner_id = u.id;
    if coalesce((p->>'active')::boolean, true) = false or pin <> '' then delete from public.pm_sessions where staff_id = sid; end if;
  end if;
end $$;

-- Helpers stay private; re-grant only the public entry points that were replaced.
revoke execute on function public.pm_ip(), public.pm_limit(text,int,interval), public.pm_hit(text), public.pm_admin(text) from public, anon, authenticated;
revoke execute on function public.pm_signup(text,text,text,text,text,text), public.pm_login(text,text), public.pm_claim_admin(text,text),
  public.pm_staff_save(text,jsonb) from public;
grant execute on function public.pm_signup(text,text,text,text,text,text), public.pm_login(text,text), public.pm_claim_admin(text,text),
  public.pm_staff_save(text,jsonb) to anon, authenticated;
