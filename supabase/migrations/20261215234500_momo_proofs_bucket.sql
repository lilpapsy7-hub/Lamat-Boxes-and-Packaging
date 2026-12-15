-- Private bucket for customers' MoMo payment screenshots. Only the shop-orders function (service role) reads or
-- writes it; staff open a screenshot through a 10-minute signed link. 5 MB per file, pictures only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('momo-proofs', 'momo-proofs', false, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
