# Lamat Market

Multi-seller marketplace served at `/market/` by the same Cloudflare worker as the shop.

- `index.html`, `app.js`, `style.css`, `sw.js`: the app (no build step). Add `?demo` to try it with sample data.
- `sql/01_market.sql`: Supabase tables and `mk_*` functions (already applied).
- `functions/market-photo`: Supabase edge function for seller photo uploads (already deployed).

Sellers sign in with phone + 6-digit PIN. New shops wait for admin approval at `#/admin`.
Orders and bookings go to the seller on WhatsApp; setups carry price tiers (e.g. Basic / Premium / Luxury).
