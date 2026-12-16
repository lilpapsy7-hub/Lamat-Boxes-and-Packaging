-- pg_net is only for the database's own functions (the join-code alert). The web API roles don't need it.
-- Note: on Supabase the net functions belong to supabase_admin, so this revoke may change nothing; the net schema
-- is not exposed through the web API, so anon and authenticated can't reach it from outside anyway.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'net' and p.proname in ('http_get', 'http_post', 'http_delete') loop
    begin
      execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
    exception when others then raise notice 'could not revoke on %: %', f.sig, sqlerrm;
    end;
  end loop;
end $$;
