-- Lock-out alert details, and an alert for wrong join codes (the codes that connect a new phone to the shop).
--
-- 1. Wrong PINs and lock-outs keep the IP address, country and browser details of the device that tried, so the
--    WhatsApp alert and the owner's "Locked out staff" list can say where the tries came from. They are kept 30 days
--    for security, then cleared (shop-auth and device_join clear them as they run).
-- 2. Wrong join codes come from phones that aren't part of the shop yet, so they may be outsiders. 5 wrong codes in
--    15 minutes, and again when 20 in 10 minutes pause joining, send one WhatsApp message to the shop number with the
--    last try's device type, IP and country. The phone name a joining phone sends is its own text, so it never goes in
--    the message. The message is sent through pg_net (Supabase's built-in web request extension).
-- The hourly cap of 10 alerts is shared with the PIN lock-out alerts.

alter table auth_failures add column if not exists ip text, add column if not exists country text, add column if not exists user_agent text;
alter table lock_events add column if not exists ip text, add column if not exists country text, add column if not exists user_agent text,
  add column if not exists tries int;
alter table lock_events drop constraint if exists lock_events_kind_check;
alter table lock_events add constraint lock_events_kind_check
  check (kind in ('locked', 'locked_day', 'locked_offline', 'unlocked', 'join_wrong'));
create index if not exists auth_failures_what_at on auth_failures (what, at);

create extension if not exists pg_net with schema extensions;
do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'net') then
    execute 'revoke all on schema net from anon, authenticated';
  end if;
end $$;

-- The caller's IP, country and browser, from the web request that reached the database API (empty outside one).
create or replace function _req_info() returns jsonb
language plpgsql stable set search_path = public as $$
declare
  h jsonb := '{}';
  ip text; c text;
begin
  begin h := coalesce(nullif(current_setting('request.headers', true), '')::jsonb, '{}'); exception when others then h := '{}'; end;
  ip := trim(coalesce(nullif(h->>'cf-connecting-ip', ''), nullif(h->>'x-real-ip', ''), split_part(coalesce(h->>'x-forwarded-for', ''), ',', 1)));
  c := upper(trim(coalesce(h->>'cf-ipcountry', '')));
  if ip !~ '^[0-9a-fA-F:.]{3,45}$' then ip := ''; end if;
  if c !~ '^[A-Z]{2}$' or c in ('XX', 'T1') then c := ''; end if;
  return jsonb_build_object('ip', ip, 'country', c, 'ua', left(coalesce(h->>'user-agent', ''), 300));
end $$;

-- "Safari on an iPhone". Fixed words only (same rules as deviceType in shop-auth): the user agent is the sender's own text.
create or replace function _device_type(ua text) returns text
language plpgsql immutable set search_path = public as $$
declare os text := ''; br text := '';
begin
  if coalesce(ua, '') = '' then return ''; end if;
  if ua ~* '(headless|bot|crawl|spider|curl|wget|python|okhttp|go-http|postman|insomnia)' then return 'a script or automated browser'; end if;
  os := case when ua ~ 'iPhone' then 'an iPhone' when ua ~ 'iPad' then 'an iPad'
    when ua ~ 'Android' then case when ua ~ 'Mobile' then 'an Android phone' else 'an Android tablet' end
    when ua ~ 'CrOS' then 'a Chromebook' when ua ~ 'Windows' then 'a Windows computer'
    when ua ~ '(Macintosh|Mac OS X)' then 'a Mac (or an iPad)' when ua ~ 'Linux' then 'a Linux computer' else '' end;
  br := case when ua ~ 'Edg/' then 'Edge' when ua ~ '(OPR/|Opera)' then 'Opera' when ua ~ 'SamsungBrowser' then 'Samsung Internet'
    when ua ~ '(Firefox/|FxiOS)' then 'Firefox' when ua ~ '(CriOS|Chrome/)' then 'Chrome' when ua ~ 'Safari/' then 'Safari' else '' end;
  if br <> '' and os <> '' then return br || ' on ' || os; end if;
  return coalesce(nullif(os, ''), case when br <> '' then br || ' browser' else 'an unknown browser' end);
end $$;

create or replace function _country_name(c text) returns text
language sql immutable set search_path = public as $$
  select case coalesce(c, '')
    when '' then '' when 'GH' then 'Ghana' when 'NG' then 'Nigeria' when 'TG' then 'Togo' when 'CI' then 'Côte d’Ivoire'
    when 'BF' then 'Burkina Faso' when 'BJ' then 'Benin' when 'SN' then 'Senegal' when 'KE' then 'Kenya' when 'ZA' then 'South Africa'
    when 'US' then 'United States' when 'GB' then 'United Kingdom' when 'CA' then 'Canada' when 'IE' then 'Ireland'
    when 'DE' then 'Germany' when 'FR' then 'France' when 'NL' then 'Netherlands' when 'IN' then 'India' when 'CN' then 'China'
    when 'RU' then 'Russia' when 'SG' then 'Singapore' when 'AE' then 'United Arab Emirates' when 'BR' then 'Brazil'
    else 'country code ' || c end
$$;

-- One WhatsApp message about wrong join codes. Never fails the join itself.
create or replace function _join_alert(p_tries int, p_info jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  num signin_whatsapp;
  n int;
  err text := '';
  src text := concat_ws(', ', nullif(_device_type(p_info->>'ua'), ''), 'IP ' || nullif(p_info->>'ip', ''), nullif(_country_name(p_info->>'country'), ''));
  t text := to_char(now() at time zone 'Africa/Accra', 'HH24:MI');
  msg text;
begin
  src := case when src = '' then 'The last try''s device details weren''t available.' else 'The last try was from ' || src || ' at ' || t || '.' end;
  msg := case when p_tries >= 20
    then 'Shop Sales: 20 wrong join codes were typed in the staff app in 10 minutes, so joining new phones is paused for 10 minutes. ' || src ||
         ' A join code connects a new phone to your shop, and every wrong code is refused. If nobody at the shop was adding a phone, someone may be guessing.'
    else 'Shop Sales: 5 wrong join codes were typed in the staff app in the last 15 minutes. ' || src ||
         ' A join code connects a new phone to your shop, and every wrong code is refused. If nobody at the shop was adding a phone, someone may be guessing.' end;
  select * into num from signin_whatsapp where id = 1;
  select count(*) into n from lock_events where kind <> 'unlocked' and at > now() - interval '60 minutes';
  if num.phone is null then err := 'No shop WhatsApp number is linked.';
  elsif n >= 10 then err := 'More than 10 lock-out alerts this hour; not sent.';
  else
    begin
      perform net.http_get(url := 'https://api.callmebot.com/whatsapp.php',
                           params := jsonb_build_object('phone', num.phone, 'apikey', num.apikey, 'text', msg),
                           timeout_milliseconds := 15000);
    exception when others then err := 'Could not reach the WhatsApp bot.';
    end;
  end if;
  insert into lock_events(kind, staff_uid, tries, happened_at, alert_error, ip, country, user_agent)
  values ('join_wrong', '', p_tries, now(), err, nullif(p_info->>'ip', ''), nullif(p_info->>'country', ''), nullif(p_info->>'ua', ''));
  update lock_events set ip = null, country = null, user_agent = null where at < now() - interval '30 days' and ip is not null;
  update auth_failures set ip = null, country = null, user_agent = null where at < now() - interval '30 days' and ip is not null;
exception when others then
  raise warning 'join alert failed: %', sqlerrm;
end $$;

-- Same as before, plus: wrong codes keep where they came from, and 5 (or 20) wrong codes tell the owner.
create or replace function device_join(p_join_code text, p_name text, p_kind text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  code text := upper(regexp_replace(coalesce(p_join_code, ''), '[^A-Za-z0-9]', '', 'g'));
  j join_codes;
  k text;
  info jsonb := _req_info();
  n15 int; n10 int;
begin
  if (select count(*) from auth_failures where what = 'join' and at > now() - interval '10 minutes') >= 20 then
    return jsonb_build_object('error', 'Too many wrong codes. Wait 10 minutes and try again.');
  end if;
  select * into j from join_codes
  where code_hash = _sha(code) and used_at is null and expires_at > now() for update;
  if not found then
    insert into auth_failures(what, who, ip, country, user_agent)
    values ('join', left(coalesce(p_name, ''), 60), nullif(info->>'ip', ''), nullif(info->>'country', ''), nullif(info->>'ua', ''));
    select count(*) filter (where at > now() - interval '15 minutes'), count(*) filter (where at > now() - interval '10 minutes')
      into n15, n10 from auth_failures where what = 'join' and at > now() - interval '15 minutes';
    if n10 = 20 then perform _join_alert(20, info);
    elsif n15 = 5 then perform _join_alert(5, info);
    end if;
    return jsonb_build_object('error', 'That code is wrong or has run out. Ask the owner for a new one.');
  end if;
  k := _new_key();
  insert into devices(key_hash, name, kind, how)
  values (_sha(k), left(coalesce(p_name, ''), 60), left(coalesce(p_kind, ''), 10), 'join code')
  returning id into j.used_by;
  update join_codes set used_at = now(), used_by = j.used_by where code_hash = j.code_hash;
  return jsonb_build_object('key', k);
end $$;

revoke all on function _req_info(), _device_type(text), _country_name(text), _join_alert(int, jsonb) from public, anon, authenticated;
