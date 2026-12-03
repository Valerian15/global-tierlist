# Feature Specification: Global Tierlist

**Feature**: `001-global-tierlist` | **Created**: 2026-12-03 | **Status**: Implemented

## Summary

A Slovak web app where a group builds one shared tier list. Each person scans a QR code, sorts a fixed list of items into tiers S to F on their phone, and sends it. The main page shows the global tier list, computed from the average placement of every item, and updates live as submissions arrive.

## User Scenarios

### Story 1: Fill out my tier list (P1)
A person scans the QR code and lands on a fresh fill-out page listing all items. They place every item into a tier and send it.

**Acceptance**
1. Given a fresh scan, when the page loads, then all items are unplaced and no earlier answers are shown.
2. Given the form is open, then the first unplaced item is already selected, and tapping a tier places it and selects the next one. Any item can be tapped to move it or return it to the unplaced pool.
3. Given unplaced items remain, then the send button is disabled and says how many are left.
4. Given everything is placed, when the person sends it, then they see a confirmation and a link to the main page.
5. Given sending fails (no signal), then the tier list stays on screen with a retry button, and a retry never counts twice.
6. Given the person scans again later, then they get a new empty form and their new submission counts as an additional entry.

### Story 2: Watch the global tier list (P1)
Anyone opens the main page (typically on a projector) and sees the global tier list.

**Acceptance**
1. Given submissions exist, then each item sits in the tier that matches its average placement, ordered best first inside the tier.
2. Given a new submission arrives, then the page updates within about a second without a reload, and moved items animate to their new place.
3. Given no submissions yet, then the page says so and points to the QR code.
4. The page shows the number of submissions and a QR code that opens the fill-out page.
5. Given the live connection drops, then the page says it is reconnecting and catches up on its own.

### Story 3: Run the event (P2)
The organiser can wipe all votes before the real event and download the raw votes afterwards.

**Acceptance**
1. Given the admin token, when reset is confirmed, then all votes are archived to a file and the global list is empty for everyone, live.
2. Given the admin token, the organiser can download all submissions as CSV.
3. Without the token both actions are refused.

## Requirements

- **FR-001** Tiers and items come from `config/items.json`. Default tiers: S, A, B, C, D, E, F.
- **FR-002** Scoring: with `n` tiers, the top tier scores `n-1` and the bottom tier scores `0`. An item's average is the mean score over all submissions that placed it. Its global tier is the tier whose score equals the rounded average (halves round toward the better tier).
- **FR-003** A submission must place every item when `requireAll` is true (default). When false, at least one item must be placed and unplaced items do not affect averages.
- **FR-004** Each page load generates a random submission id. The server stores a given id once.
- **FR-005** The item order in the unplaced pool is shuffled per page load so no item benefits from always being first.
- **FR-006** Live updates use a push channel (WebSocket on Cloudflare, Server-Sent Events on the Node server) with automatic fallback to polling.
- **FR-007** All visitor-facing text is Slovak.
- **FR-008** The pages work when served by the app server (same origin) and when hosted as static files elsewhere (for example GitHub Pages) with the API address set in `public/js/config.js`.
- **FR-009** The server rejects malformed submissions, oversized bodies and floods from a single address.
- **FR-010** The pages carry the organiser's identity: an optional `host` block in `config/items.json` (name, organisation, logo file inside `public/`) is shown above the title, and the visual theme is the European flag (blue page, ring of twelve gold stars behind the tier ladder). The logo path must stay inside `public/`. The faculty emblem was added at the organiser's request (2026-12-03).

## Out of scope

- Accounts, login, one-vote-per-person enforcement (the organiser wants every scan to count).
- Multiple simultaneous tier lists.
- Images for items (text only).

## Decisions made without the organiser (open to change)

- Seven tiers including E. Remove one line in the config to get S, A, B, C, D, F.
- Every item must be placed before sending (`requireAll: true`).
- Placement is tap the item, then tap its tier. Nothing is selected automatically: after each placement the person picks the next item by hand (organiser's decision, 2026-12-03). Tapping a placed item moves it. Mouse users can also drag.
- A half-filled form survives the back button. A sent one always starts fresh.
- Placeholder items ship in the config until the real list arrives.
