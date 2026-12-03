# Global Tierlist

A shared, live tier list in Slovak. People scan a QR code, sort a fixed list of items into tiers S to F on their phone, and send it. The main page shows the average of everyone's tier lists and updates live.

- `index.html` is the main page with the global tier list and the QR code.
- `hlasovat.html` is the fill-out page the QR code opens. Every load is a fresh, empty form, and every sent form counts as a new entry.
- `admin.html` lets the organiser download the votes as CSV or wipe them.

It runs in two ways from the same code:

- **Cloudflare** (the public setup): a Worker answers the API and a Durable Object stores the votes. The pages are also published on GitHub Pages.
- **Node** (local or home server): `node server.js`, no dependencies, votes in a file.

## Run it locally

```bash
node server.js          # Node server, http://localhost:8787
npx wrangler dev        # Cloudflare version in the local simulator, http://localhost:8787
npm test                # all tests (the Worker tests need `npm install` once)
```

## Change the items

Edit `config/items.json`, then publish again (`npx wrangler deploy`, or restart the Node server).

```json
{
  "title": "Rebríček slovenských jedál",
  "host": {
    "name": "Ústav európskeho práva",
    "organisation": "Právnická fakulta Univerzity Komenského v Bratislave",
    "logo": "img/prafuk-logo.png"
  },
  "tiers": ["S", "A", "B", "C", "D", "E", "F"],
  "requireAll": true,
  "items": ["Bryndzové halušky", "Kapustnica"]
}
```

- `host` is the line above the title that says who runs the tier list. Every part is optional; leave the block out to hide the line.
- `host.logo` shows an emblem next to that line. Put the image file into `public/img/` and write its path, for example `"img/logo.svg"` (svg, png, webp or jpg). The page is blue, so a white or light version of the emblem works best. `public/img/prafuk-logo.png` is the white faculty emblem as published on flaw.uniba.sk (95 × 95 px, the largest public version); a larger official file from the faculty would look sharper on the projector.

- `tiers` are listed best first. Remove `"E"` for the classic S, A, B, C, D, F.
- `requireAll: true` means a person must place every item before sending. With `false`, unplaced items are skipped and do not affect the average.
- An item can also be written as `{ "id": "halusky", "label": "Bryndzové halušky" }`. Votes are stored by id, so an explicit id lets you fix a typo in the label without losing votes.
- After changing the list, wipe the old votes on the admin page. Votes for removed items are ignored.

The look follows the European flag: a blue page (`#003399`) with the ring of twelve gold stars behind the tier ladder. The colours are the `--eu-blue` and `--eu-gold` variables at the top of `public/css/style.css`, the stars are `public/img/eu-stars.svg`.

## How the average works

With 7 tiers, S is worth 6 points and F is worth 0. An item's score is the mean of the points it got from everyone who placed it. The item lands in the tier matching the rounded score, and an exact half rounds toward the better tier. Example: one S (6) and one B (4) average to 5, which is A.

## Publish on Cloudflare and GitHub

```bash
npx wrangler login                        # once
npx wrangler deploy                       # publishes the Worker and the pages
npx wrangler secret put ADMIN_TOKEN       # once: the password for admin.html
```

The app is then live at the `workers.dev` address wrangler prints. Votes are kept in the Durable Object's storage and survive deploys.

GitHub Pages publishes the same pages on every push to `main` (`.github/workflows/pages.yml`). It needs the repository variable `TIERLIST_API_URL` set to the Worker address, so the pages know where to send votes.

To make the QR code point to a specific address (for example the GitHub Pages one when the main page is shown from somewhere else), set `PUBLIC_URL` in `wrangler.jsonc`.

Free plan limits that matter: 100,000 Worker requests and 100,000 stored rows per day. One visitor uses about four requests, so a few thousand people a day fit comfortably.

## Settings for the Node server

Environment variables, all optional:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | Port to listen on |
| `HOST` | `0.0.0.0` | Address to listen on |
| `PUBLIC_URL` | empty | Public address of the app, for example `https://tierlist.example.org`. The QR code points to `PUBLIC_URL/hlasovat.html`. When empty, the QR code uses the address the main page was opened with. |
| `ADMIN_TOKEN` | generated | Password for the admin page. When unset, one is generated on first start, saved in `data/admin-token.txt` and printed in the log. |
| `TRUST_PROXY` | `0` | Set to `1` behind a tunnel or reverse proxy so the flood guard sees real visitor addresses. |
| `SUBMISSIONS_PER_MINUTE` | `600` | Flood guard per address |
| `DATA_DIR` | `./data` | Where votes are kept |

Votes live in `data/votes.jsonl`, one line per submission. No names, addresses or cookies are stored.

## Running the Node server for other people (alternative)

Phones must be able to reach the machine that runs `node server.js`:

- On the same Wi-Fi, open the main page through the machine's network address (not `localhost`) and the QR code will work for phones on that Wi-Fi.
- From the internet, put it behind a tunnel or reverse proxy with HTTPS, then set `PUBLIC_URL` to the public address and `TRUST_PROXY=1`.
