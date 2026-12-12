-- Security fix: a shop device that nobody has signed in on can only add new sales and debt payments.
-- Before: with only the device's key (no PIN), a phone or PC could also change website orders (for example mark
-- one paid or collected), change bookings and reply to website chats. Those now need a staff or owner sign-in
-- on the server (shop-auth), so a lost phone can't change orders without someone's PIN.
-- Changes that need a sign-in are "held": they stay on the device and are sent after the next online sign-in.
-- Nothing else changes: the owner can still change everything, and staff with a sign-in can do what they could.
CREATE OR REPLACE FUNCTION public.sync_push(p_key text, p_session text, p_records jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  d devices; s sessions; r jsonb; cur records; had boolean; is_owner boolean; signed_in boolean;
  data jsonb; n int := 0; held jsonb := '[]'::jsonb;
begin
  d := _device(p_key);
  s := _session(d.id, p_session);
  signed_in := s.token_hash is not null;
  is_owner := signed_in and s.role is not distinct from 'owner';
  perform set_config('shop.actor',
    coalesce(s.staff_name || ' on ', '') || coalesce(nullif(d.name, ''), 'a device'), true);
  for r in select * from jsonb_array_elements(coalesce(p_records, '[]'::jsonb)) loop
    if coalesce(r->>'kind', '') = '' or coalesce(r->>'uid', '') = '' or jsonb_typeof(r->'data') is distinct from 'object' then
      continue;
    end if;
    select * into cur from records where records.kind = r->>'kind' and records.uid = r->>'uid';
    had := found;
    if had and not ((coalesce(r->>'updated_at', ''), coalesce(r->>'device', '')) > (cur.updated_at, cur.device)) then
      continue; -- we already have this change or a newer one
    end if;
    if r->>'kind' = 'chat' and not had then
      held := held || jsonb_build_array(jsonb_build_object('kind', r->>'kind', 'uid', r->>'uid', 'updated_at', r->>'updated_at'));
      continue; -- chats are only started from the website
    end if;
    if r->>'device' = 'website' then
      continue; -- only the website writes as the website
    end if;
    if not (is_owner
            or (r->>'kind' in ('sale', 'debt_payment') and not had)                -- anyone on a shop device
            or (signed_in and ((r->>'kind' = 'chat_msg' and not had)              -- staff signed in on the server
                               or (r->>'kind' in ('web_order', 'chat') and had)
                               or r->>'kind' = 'booking'))) then
      held := held || jsonb_build_array(jsonb_build_object('kind', r->>'kind', 'uid', r->>'uid', 'updated_at', r->>'updated_at'));
      continue;
    end if;
    data := r->'data';
    if r->>'kind' = 'chat_msg' then
      data := jsonb_build_object('chat', left(coalesce(data->>'chat', ''), 20), 'from', 'staff',
        'staff_name', left(coalesce(s.staff_name, data->>'staff_name', ''), 40), 'text', left(coalesce(data->>'text', ''), 600), 'at', r->>'updated_at');
    end if;
    if r->>'kind' = 'staff' and had and coalesce(data->>'pin_hash', '') = '' and coalesce(cur.data->>'pin_hash', '') <> '' then
      data := data || jsonb_build_object('pin_hash', cur.data->'pin_hash', 'pin_salt', cur.data->'pin_salt');
    end if;
    insert into records(kind, uid, updated_at, device, data)
    values (r->>'kind', r->>'uid', r->>'updated_at', r->>'device', data)
    on conflict (kind, uid) do update
      set updated_at = excluded.updated_at, device = excluded.device, data = excluded.data,
          seq = nextval('public.records_seq');
    n := n + 1;
  end loop;
  return jsonb_build_object('saved', n, 'held', held);
end $function$;
