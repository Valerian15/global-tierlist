# Tasks: Global Tierlist

## Foundation
- [x] T001 Project scaffold, `package.json`, `.gitignore`, vendored QR library and font
- [x] T002 `lib/config.js`: load and validate `config/items.json`, derive item ids, config version
- [x] T003 `lib/aggregate.js`: submission validation, scoring, averaging, tier mapping
- [x] T004 `lib/store.js`: append-only vote file, idempotent add, replay on start, reset with archive, CSV

## Story 1: fill out my tier list
- [x] T010 `POST /api/submissions` with validation, version check, flood guard
- [x] T011 `public/hlasovat.html` + `js/vote.js`: tap item then tier, auto-advance through the pool, move and unplace, mouse drag
- [x] T012 Send with retry-safe id, error states, confirmation with link to the main page
- [x] T013 Fresh form on every load, including back/forward cache

## Story 2: watch the global tier list
- [x] T020 `GET /api/results` and `GET /api/stream` (SSE with ping)
- [x] T021 `public/index.html` + `js/global.js`: ladder, count, live status, moving items animate
- [x] T022 Polling fallback, silent-stream watchdog, out-of-order protection
- [x] T023 QR code to the fill-out page, `PUBLIC_URL` override, localhost warning

## Story 3: run the event
- [x] T030 Admin token (env or generated), reset and CSV export endpoints
- [x] T031 `public/admin.html` + `js/admin.js`

## Quality and delivery
- [x] T040 `node --test` suites for logic and end-to-end server behaviour
- [x] T041 Browser check of both pages at phone and projector sizes
- [x] T042 README
- [x] T043 Cloudflare backend: `worker/index.js` (Worker + Durable Object), `wrangler.jsonc`, WebSocket live channel in `js/global.js`, tests against `wrangler dev`
- [x] T044 GitHub Pages workflow that points the pages at the Worker
- [x] T050 Replace the placeholder items with the real list (first version from the organiser, 2026-12-03)
- [x] T056 Projector page shrinks item text and row height so long labels still fit one screen
- [x] T051 Deploy to Cloudflare and publish the pages on GitHub Pages
- [x] T052 European flag theme and the optional `host` line (FR-010)
- [x] T053 Add the faculty emblem as `host.logo` (white PNG from flaw.uniba.sk)
- [x] T054 Manual item selection: no item is selected automatically, before or after a placement
- [ ] T055 Confirm the exact institute name and, if possible, get a larger emblem file (waiting for the organiser)
