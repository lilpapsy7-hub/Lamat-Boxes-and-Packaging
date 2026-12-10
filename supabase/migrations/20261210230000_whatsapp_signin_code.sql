-- Third sign-in factor: a one-time code sent on WhatsApp (through CallMeBot) after the device key and PIN.
-- For now every code goes to ONE shop WhatsApp number that the owner links in the staff app.
-- Nothing changes for anyone until the owner links and checks that number, then turns the code on.
-- Only the shop-auth edge function (service role) reads or writes these tables.
--
-- Emergency switch-off (for example if the WhatsApp bot stops working), in the Supabase SQL editor:
--   update shop_security set wa_code_on = false where id = 1;

alter table shop_security add column if not exists wa_code_on boolean not null default false;
alter table shop_security add column if not exists wa_code_changed_at timestamptz;

-- The one shop number that gets every sign-in code. Kept on the server only; the app sees a masked number.
create table if not exists signin_whatsapp (
  id          integer primary key default 1 check (id = 1),
  phone       text not null,
  apikey      text not null,
  verified_at timestamptz not null,
  updated_at  timestamptz not null default now()
);

-- One row per code sent. The code itself is never stored, only a hash tied to its challenge.
-- purpose 'signin': step two of a sign-in (device + PIN already checked).
-- purpose 'link':   proves a new shop number works before it replaces the old one (phone/apikey held here
--                   until the owner types the code back).
create table if not exists signin_codes (
  token_hash text primary key,
  purpose    text not null check (purpose in ('signin', 'link')),
  device_id  uuid not null references devices(id) on delete cascade,
  staff_uid  text not null default '',
  code_hash  text not null,
  tries      integer not null default 0,
  phone      text,
  apikey     text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at    timestamptz
);
create index if not exists signin_codes_staff_created on signin_codes (staff_uid, created_at);
create index if not exists signin_codes_device_created on signin_codes (device_id, created_at);

alter table signin_whatsapp enable row level security;
alter table signin_codes enable row level security;
revoke all on signin_whatsapp, signin_codes from anon, authenticated;

comment on table signin_whatsapp is 'The shop WhatsApp number (CallMeBot key) that gets staff sign-in codes. Only shop-auth reads this.';
comment on table signin_codes is 'One-time WhatsApp sign-in codes (hashed), 5-minute expiry. Only shop-auth reads this.';
