-- Staff PIN lock-outs: one WhatsApp alert to the shop number when a lock starts, and an owner unlock.
-- Only the shop-auth edge function (service role) reads or writes this table.
--
-- kind 'locked'         : 5 wrong PINs in 15 minutes (checked on the server)
--      'locked_day'     : 15 wrong PINs in a day
--      'locked_offline' : a phone with no internet locked someone out with its own 15-minute lock, reported later
--      'unlocked'       : the owner let that person sign in again; wrong PINs before this stop counting
--                         (they stay in auth_failures as history)
-- alert_error is empty when the WhatsApp alert went out, otherwise why it didn't (no number linked, bot error, cap).
create table if not exists lock_events (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  kind        text not null check (kind in ('locked', 'locked_day', 'locked_offline', 'unlocked')),
  staff_uid   text not null,
  device_id   uuid references devices(id) on delete set null,
  by_uid      text not null default '',
  happened_at timestamptz,
  alert_error text not null default ''
);
create index if not exists lock_events_staff_kind_at on lock_events (staff_uid, kind, at);
create index if not exists lock_events_kind_at on lock_events (kind, at);
create index if not exists lock_events_device_kind_at on lock_events (device_id, kind, at);

alter table lock_events enable row level security;
revoke all on lock_events from anon, authenticated;
revoke all on sequence lock_events_id_seq from anon, authenticated;

comment on table lock_events is 'Staff PIN lock-outs, their WhatsApp alerts, and owner unlocks. Only shop-auth reads this.';
