# page-reader

A small headless-browser service used by the TrooCRO page audit. It opens a product page on a phone-sized
screen, opens collapsed sections, types a public postcode, measures a few layout facts (contrast, tap
targets, add-to-cart position) and returns the page text and screenshots.

- `GET /` health check
- `POST /audit { url, postcode }` with header `x-troo-key` (set `TROO_KEY` on the host)
- `LOW_MEM=1` runs one page at a time (for 512 MB hosts such as Render free)
