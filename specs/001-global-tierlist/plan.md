# Implementation Plan: Global Tierlist

**Feature**: `001-global-tierlist` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md)

## Approach

A small backend holds the votes, computes the averages and pushes them to open main pages. The pages are plain static files with no build step, so the same `public/` folder also works on GitHub Pages when pointed at the backend.

The backend exists twice, sharing the pure logic in `lib/`:

- **Cloudflare Worker + Durable Object** (`worker/index.js`), the public setup the organiser chose on 2026-12-03. Free, always on, nothing to run at home. Votes sit in the object's SQLite storage. Live updates use WebSockets with hibernation so idle connections cost nothing.
- **Node server** (`server.js`), for local use or a home server. Votes sit in an append-only file. Live updates use Server-Sent Events.

The main page asks `/api/config` which live channel the backend speaks.

Considered and dropped:

- **GitHub Pages plus a hosted realtime database** (Firebase, Supabase). Puts vote validation in the browser where anyone can bypass it.
- **GitHub Pages alone.** It only serves files and cannot store votes.
- **Server-Sent Events on Cloudflare.** An open stream keeps a Durable Object awake and billed. Hibernating WebSockets do not.
- **SQLite** for storage. Built-in SQLite needs Node 22+, and the data is an append-only list that fits a text file.

## Technical context

- **Runtime**: Cloudflare Workers, or Node 20+ with the standard library only
- **Storage**: Durable Object SQLite (Cloudflare), or `data/votes.jsonl`, append-only, replayed on start (Node)
- **Live updates**: WebSocket at `/api/live` (Cloudflare) or Server-Sent Events at `/api/stream` (Node), polling `/api/results` as fallback
- **Frontend**: static HTML, one CSS file, ES modules, no framework
- **Vendored**: `qrcode-generator` (MIT) for the QR code, Bricolage Grotesque (OFL) for type
- **Tests**: `node --test` (pure logic, end-to-end against the Node server, end-to-end against the Worker in `wrangler dev`)
- **Deploy**: `wrangler deploy` for the Worker and its pages, GitHub Actions for GitHub Pages

## Structure

```
worker/index.js        Cloudflare Worker and the TierlistRoom Durable Object
wrangler.jsonc         Cloudflare configuration
server.js              Node server: API, live stream, static files
lib/config.js          validates config/items.json
lib/csv.js             CSV export
lib/aggregate.js       validation of one submission, averaging, tier mapping
lib/store.js           append-only vote file, idempotent add, reset, CSV
config/items.json      title, tiers, items
public/index.html      main page (global tier list, QR code)
public/hlasovat.html   fill-out page
public/admin.html      organiser tools
public/js/*.js         page logic; config.js holds the API address
public/css/style.css   all styling
test/                  node:test suites
.github/workflows/     publishes public/ to GitHub Pages
```

## API

| Method and path | Purpose |
|---|---|
| `GET /api/config` | title, tiers, items, requireAll, version, voteUrl |
| `POST /api/submissions` | body `{ id, version, placements: { itemId: tier } }`. 201 new, 200 repeat of a known id, 400 invalid, 409 list changed, 429 flood guard |
| `GET /api/results` | `{ total, tiers, items: [{ id, label, count, average, tier }], title, updatedAt }` |
| `GET /api/stream` | Node only. SSE: `results` event on connect and on every change, `ping` every 20 s |
| `GET /api/live` | Cloudflare only. WebSocket: the results as JSON on connect and on every change, `ping` is answered with `pong` |
| `POST /api/admin/reset` | Bearer token. Archives the votes file and starts from zero |
| `GET /api/admin/export.csv` | Bearer token. One row per submission |

## Constitution check

- Phone first: tap item then tap tier, 44px targets, drag is an extra for mouse users. Pass.
- Counted exactly once: write to disk before answering, client-generated id, server dedupes. Pass.
- Zero runtime dependencies: nothing loaded from other sites, the Node server needs no install. `wrangler` is a development tool only. Pass.
- Content is configuration: `config/items.json`. Pass.
- Slovak for people: all UI copy in Slovak. Pass.
