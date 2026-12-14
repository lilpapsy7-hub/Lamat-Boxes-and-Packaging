-- Papsy's Market Place, part 4: new accounts are made with Google only.
-- Phone + PIN sign-in stays for shop staff (set up by their shop owner in the seller app).
revoke execute on function public.pm_signup(text,text,text,text,text,text) from public, anon, authenticated;
