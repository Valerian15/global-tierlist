# Global Tierlist Constitution

## Core Principles

### I. Works on any phone, first try
The fill-out page is used once, by strangers, on their own phones, right after scanning a QR code. No accounts, no installs, no instructions needed beyond one sentence. Tap targets are at least 44px tall and never narrower than 38px. Nothing depends on drag-and-drop working on touch.

### II. Every submission counts exactly once
A submission is never lost silently and never counted twice. The page keeps the filled tier list on screen until the server confirms it. Retries reuse the same submission id and the server ignores repeats of an id.

### III. Zero runtime dependencies
The backend ships no third-party code: the Node server uses only the standard library and the Cloudflare Worker only the platform. No build step for the pages, no CDN, no third-party requests from visitors' browsers (fonts and the QR library are vendored). Development tools such as wrangler are fine.

### IV. Content is configuration
The title, the tiers and the list of items live in `config/items.json`. Changing them never requires touching code.

### V. Slovak for people, English for code
Everything a visitor sees is in Slovak, informal (ty) register. Code, comments, docs and commit messages are in English.

## Constraints

- Cloudflare Workers, or Node 20 or newer.
- Votes survive deploys and restarts.
- No personal data is stored: no names, no IP addresses, no cookies.
- Generated text never uses em dashes.

## Workflow

- Pure logic (averaging, validation, config loading) is covered by `node --test` tests.
- A change is done when the tests pass and the affected page was exercised in a real browser.

**Version**: 1.0.0 | **Ratified**: 2026-12-03 | **Last Amended**: 2026-12-03
