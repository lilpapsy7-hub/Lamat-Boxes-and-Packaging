# Lamat Boxes and Decor – website

Plain static site, no build step. Cloudflare Workers serves this folder
(lamat-boxes-and-packaging.lamatboxes.workers.dev); `netlify.toml` is kept for the older Netlify copy.

- `/` – customer shop (opens offline once visited: `sw.js` keeps the pages, `app.js` the last price list; ordering needs internet)
- `/staff/` – staff phone app
- `/market/` – Lamat Market, on hold and not published
