# Papsy's Market Place

Open classifieds for Ghana, separate from the Lamat shop. Anyone signs up with a phone number and 6-digit PIN,
posts ads with up to 8 photos, and buyers tap **Show contact** to call or WhatsApp the seller. No payments go through the site.

- `index.html`, `app.js`, `style.css`, `sw.js`: the website (no build step, works as plain static files).
- `sql/01_papsys_market.sql`: Supabase tables and `pm_*` functions. Not applied anywhere yet.
- `functions/pm-photo`: Supabase edge function for photo uploads (needs a public `market-photos` bucket). Not deployed yet.
- `demo/`: sample photos (Unsplash) used by the preview.

Until `API` and `KEY` at the top of `app.js` are filled in, the site runs as a preview on sample ads stored in the browser.

Pages: `#/` home, `#/browse` search with filters, `#/ad/<id>`, `#/seller/<id>`, `#/post`, `#/me` (my ads), `#/saved`, `#/admin`, `#/safety`.
To become admin: insert a one-time code (see the end of the SQL file) and enter it at `#/admin`.
