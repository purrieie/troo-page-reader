# page-reader

A small headless-browser service used by the TrooCRO page audit. It opens a product page on a phone-sized
screen, opens collapsed sections, types a public postcode, measures a few layout facts (contrast, tap
targets, add-to-cart position) and returns the page text and screenshots.

- `GET /` health check
- `POST /audit { url, postcode }` with header `x-troo-key` (set `TROO_KEY` on the host)
- `LOW_MEM=1` runs one page at a time (for 512 MB hosts such as Render free)

## Hosting on Render (free)

1. Push this folder to a public GitHub repo.
2. On render.com: New > Blueprint, pick the repo. `render.yaml` sets a free Docker web service with `LOW_MEM=1`.
   When asked, paste the page-reader key as `TROO_KEY` (the `BROWSER_KEY` value in troocro-v2/.secrets.env).
3. Copy the service address (https://troo-page-reader-….onrender.com) into troocro-v2/.secrets.env as `BROWSER_URL=`.

Free services sleep after 15 minutes idle; the first read after that waits about a minute while it wakes.
The audit pings it as soon as a link is pasted (`wakeBrowser`), so it is usually awake by the time the read starts.
