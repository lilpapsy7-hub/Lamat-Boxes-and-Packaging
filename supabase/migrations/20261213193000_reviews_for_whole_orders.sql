-- Customer reviews can now cover a whole order (5 quick questions on the website): one review record lists every
-- product in the order in data.product_uids. shop_catalog() shows such a review under each of those products, so
-- the website's star ratings work as before. Older one-item reviews (data.product_uid only) are unchanged.
-- Only the reviews part of shop_catalog() changes; the rest of the function is kept exactly as it is.
do $mig$
declare
  d text := pg_get_functiondef('public.shop_catalog()'::regprocedure);
  old_obj text := $o$jsonb_build_object('product_uid', data->>'product_uid',$o$;
  new_obj text := $n$jsonb_build_object('product_uid', pu.uid,$n$;
  old_from text := $o$from records
        where kind = 'review'$o$;
  new_from text := $n$from records
        cross join lateral jsonb_array_elements_text(case when jsonb_typeof(data->'product_uids') = 'array' and jsonb_array_length(data->'product_uids') > 0
                                                          then data->'product_uids' else jsonb_build_array(coalesce(data->>'product_uid', '')) end) as pu(uid)
        where kind = 'review'$n$;
begin
  if position(new_obj in d) > 0 then return; end if; -- already applied
  if position(old_obj in d) = 0 or position(old_from in d) = 0 then
    raise exception 'shop_catalog() reviews part is not as expected; not changed';
  end if;
  execute replace(replace(d, old_obj, new_obj), old_from, new_from);
end
$mig$;
