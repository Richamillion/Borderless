# Borderless

<p align="center"><img src="docs/logo/borderless-logo.png" alt="Borderless logo: a hand holding up a glowing card" width="220"></p>

A small self-hosted website for a Magic: The Gathering collection.

- Search and filter by name, set, location, finish, rarity and whether a card is selling
- Edit location, quantity and **Selling** (copies listed on TCGplayer) right in the table; open a card for every field
- Add cards, remove cards, and add your own fields (text, number or yes/no) from the page. **Add card** suggests card names as you type and fills in the set, number, type, rarity and Scryfall ID from the printing you pick
- **Locations** tab: every location with its rows, cards, selling count and value; add empty locations, rename them, or merge one into another
- **Bulk move**: tick rows in the card table and move them to any location, new or existing
- **Decklist move**: paste a decklist (Moxfield, Archidekt, MTG Arena or plain text) and move the matching cards into a deck location, after a preview of where each copy comes from
- **Sold** button on each card (quantity and selling both drop by one), and Selling can't go above Quantity
- **To list** queue: mark copies to list on TCGplayer, then mark them listed once they're up
- Card pictures and market prices from Scryfall (TCGplayer-based USD), cached on disk and refreshed daily
- A change log of every edit, added or removed card, selling change and import, searchable and per card
- Import the collection CSV (first import, then sync later files), export cards as CSV or JSON, the change log as CSV, or the whole database

It is one container, built by GitHub Actions and pulled by the server: Python standard library only (no pip packages), SQLite for data, a pinned base image.
Everything it stores sits in one folder, so backing up or moving it is copying that folder.

## Install on Unraid

GitHub builds the image on every change to `main` and keeps it as a private package at
`ghcr.io/<your-github-user>/borderless`. The server only pulls it; nothing is built there.
`latest` is always the last version that passed a test on the server (see [Updating](#updating)).

Folders used:

| What | Path on the server |
|---|---|
| Compose file and `.env` | `/mnt/user/appdata/borderless/app` |
| Your data (database, picture cache) | `/mnt/user/appdata/borderless/data` |

1. **One-time sign-in to GitHub's registry** (the package is private):
   - On GitHub: Settings > Developer settings > Personal access tokens > Tokens (classic) > Generate new token.
     Give it only the `read:packages` scope and a long expiry. Copy the token.
   - On the server's terminal:
     ```sh
     docker login ghcr.io -u <your-github-user>
     ```
     Paste the token as the password. Docker remembers it.
2. Get the compose file onto the server, either way:
   ```sh
   git clone https://github.com/<your-github-user>/Borderless.git /mnt/user/appdata/borderless/app
   ```
   (cloning a private repo asks for your GitHub user and a token with `repo` read access), or copy
   `docker-compose.yml` and `.env.example` into `/mnt/user/appdata/borderless/app` over the `appdata` share.
3. Optional: put your collection CSV at `/mnt/user/appdata/borderless/data/import/collection.csv`. The first start imports it automatically. You can also import it from the page instead.
4. Start it, either way:

   **Terminal** (Unraid 6.12+/7 ship Docker Compose; if `docker compose` is missing, install the Compose Manager plugin):
   ```sh
   cd /mnt/user/appdata/borderless/app
   cp .env.example .env      # set IMAGE to your ghcr.io image; change the port or add a password if you like
   docker compose pull && docker compose up -d
   ```

   **Compose Manager plugin** (Docker tab, Compose section): Add New Stack, name it `borderless`, then Edit Stack > Compose File and paste `docker-compose.yml`, and in Edit Stack > ENV File paste `.env.example` with `IMAGE` filled in. Save, then Compose Up.
5. Open `http://<server-name-or-IP>:8088`.

The container runs as `99:100` (nobody:users), the usual owner of Unraid appdata files.

To build on the server instead of pulling (for example while trying a change before pushing it), comment out the `image:` line in `docker-compose.yml`, uncomment the `build:` lines, and run `docker compose up -d --build` from a clone of the repo.

## First run

- If you didn't drop a CSV in `data/import`, use **Choose a file** on the empty page and pick it. You see a summary before anything saves.
- After the first import, prices start updating by themselves. About 5,000 different cards take a minute or two (Scryfall asks for a short pause between requests, which the app keeps). Pictures load the first time each card is shown, then come from the cache.
- Cards Scryfall couldn't match are listed in `GET /api/prices/status` under `not_found_list`.

## Everyday use

- **Selling** is how many copies are listed on TCGplayer. Filter with "Selling on TCGplayer" to see only listed cards. The header shows copies selling and number of listings.
- **Import or sync CSV** compares a new CSV with what's saved: it updates quantity, selling and TCGplayer details, adds new rows, and (only if you tick the box) removes rows that are no longer in the file. Custom fields, location moves and cards you added on the site are kept.
- **Locations** tab: **Rename or merge** changes a location's name on every card in it. Type the name of another location to merge the two (for example a lowercase duplicate into the right one). **Add location** makes an empty one ahead of time; an empty location can be removed.
- **Bulk move**: tick the box on each row (the box in the header ticks every row that matches the filters), type or pick a location in the bar that appears, and press **Move**. Whole rows move.
- **Move cards from a decklist** (Locations tab): paste a list and pick the deck's location. Lines like `1 Sol Ring`, `1x Sol Ring`, `1 Sol Ring (C21) 263 *F*` all work. Section headers are skipped, and so are cards under Maybeboard, Considering and Tokens. The preview shows, for each line, which rows the copies come from (you can change how many to take from each), copies already in that location, lines you're short on or don't own, and copies that are listed on TCGplayer. It prefers the printing and finish in the list and copies that aren't listed for sale. Taking part of a row splits it, and the listed copies stay behind unless you take more than the unlisted ones. Nothing changes until you press **Move**.
- **Sold**: press it, then press again to confirm. Quantity and selling drop by one and the sale goes in the change log.
- **List** adds copies of a card to the **To list** tab with a price, condition and note. Nothing posts to TCGplayer from here: list them in the seller portal, then press **Mark listed**, which raises Selling (and fills in the TCGplayer price and condition). **Copy as text** gives you the queue as a list to work from. To queue many at once, tick rows and press **Queue to list** in the selection bar, or press **Queue to list** on a location in the Locations tab. Pick all unlisted copies or 1 of each, the Scryfall market price or no price, and a condition. Copies already listed or queued are skipped. **Mark all listed** on the To list tab marks the whole queue listed once you've put it up, and **Clear queue** empties it.
- **Change log** tab: filter by Selling, Location, Quantity, Added, Removed, Sales, moves and renames, the listing queue, other fields, imports. Each card's details also have **Show history**.
- **Export**: cards CSV (re-importable), cards JSON (full restore: importing it replaces everything), change log CSV, and the SQLite database file.

## Settings (`.env`)

| Setting | Default | Meaning |
|---|---|---|
| `IMAGE` | none, required | Your image, e.g. `ghcr.io/<your-github-user>/borderless:latest` (the last tested version); use a version tag to test a new build or hold at one |
| `APPDATA` | `/mnt/user/appdata/borderless/data` | Where the data lives |
| `HOST_PORT` | `8088` | Port on the server |
| `TZ` | `Etc/UTC` | Time zone for the change log export |
| `PUID` / `PGID` | `99` / `100` | User the container runs as |
| `PRICE_REFRESH_HOURS` | `24` | Hours between automatic price updates, `0` for off |
| `AUTH_USER` / `AUTH_PASSWORD` | empty | Set both to require a sign-in |
| `ALLOWED_ORIGINS` | empty | Extra page addresses allowed to make changes, comma-separated, e.g. `https://cards.example.com` behind a reverse proxy that rewrites the Host header |

Keep it on your home network. Don't forward its port to the internet; use your VPN to reach it from outside.

## Updating

Releases go through a test on the server before anyone else gets them:

1. **Build:** every push to `main` builds a new image on GitHub (Actions tab shows progress) and gives it a version, for example `2026.12.29.14` (year, month, day, then the build number). It goes to `ghcr.io/<your-github-user>/borderless:<version>` only. `latest` doesn't move, and nothing goes to Docker Hub yet.
2. **Test:** on the server, set `IMAGE=ghcr.io/<your-github-user>/borderless:<version>` in `.env`, then:
   ```sh
   cd /mnt/user/appdata/borderless/app
   docker compose pull && docker compose up -d
   ```
3. **Promote:** if it works, run **Actions > Promote image > Run workflow** with that version. It points `latest` at that same image on GHCR and copies it to Docker Hub as the version and as `latest`. Nothing is rebuilt, so what ships is exactly what you tested. Then set `IMAGE` back to `:latest`.

If the new version doesn't work, set `IMAGE` back to `:latest` and `docker compose up -d`: `latest` is still the last version that passed.

The database upgrades itself on start, and your data is never inside the image.

A git tag such as `v1.0.0` builds version `1.0.0` the same way, and it still needs promoting.

## Backups

- The CA Appdata Backup plugin covers `/mnt/user/appdata/borderless` (it stops the container while it copies).
- Or use Export > Whole database from the page, which makes a consistent copy while it runs.

## API (for scripts or Claude)

| Call | What it does |
|---|---|
| `GET /api/cards` | All cards with prices and custom fields |
| `PATCH /api/cards/{id}` | Change fields, e.g. `{"sell": 2, "loc": "Binder 1"}` or `{"x": {"<fieldKey>": "PSA 9"}}` |
| `POST /api/cards` / `DELETE /api/cards/{id}` | Add or remove a card |
| `POST /api/import` (`?apply=1`, `&remove_gone=1`) | Preview or apply a CSV or JSON import |
| `GET /api/log?q=&kind=&field=&card=` | Change log |
| `GET /api/locations`, `POST /api/locations` `{"name"}` | List locations with counts, or add an empty one |
| `POST /api/locations/rename` `{"from","to"}` | Rename a location (merges if `to` exists) |
| `POST /api/locations/delete` `{"name"}` | Remove an empty location |
| `POST /api/move` `{"to","moves":[{"id","qty"}]}` | Move copies (leave out `qty` for the whole row; part of a row splits it) |
| `POST /api/decklist/preview` `{"text","to"}` | Read a decklist and suggest which rows to take, without saving |
| `POST /api/cards/{id}/sold` `{"qty":1}` | Record a sale |
| `GET/POST /api/queue`, `PATCH/DELETE /api/queue/{id}`, `POST /api/queue/{id}/listed` | The TCGplayer listing queue |
| `POST /api/queue/bulk` `{"cards":[ids]}` or `{"loc"}`, with `"qty":"all"` or `"1"`, `"price":"market"` or `"none"`, `"cond"` | Queue many rows at once |
| `POST /api/queue/listed-all`, `POST /api/queue/clear` (optional `{"ids":[...]}`) | Mark the whole queue listed, or empty it |
| `GET /api/scry/autocomplete?q=`, `GET /api/scry/prints?name=` | Card name suggestions and printings (cached) |
| `POST /api/prices/refresh`, `GET /api/prices/status` | Prices |
| `GET /api/export/cards.csv`, `/cards.json`, `/log.csv`, `GET /api/backup` | Exports |
| `GET /healthz` | Health check |

Every change through the API lands in the change log like a change on the page.

Changes (POST, PATCH, DELETE) must send JSON (`application/json`) or, for imports, `text/csv`, and are refused with 403 when a browser says they came from another site. Scripts that send no `Origin` header work as before.

## Files

- `app/server.py`: the server (Python 3.13 standard library)
- `app/static/`: the page
- `Dockerfile`, `docker-compose.yml`, `.env.example`
- `.github/workflows/image.yml`: builds and publishes the image to ghcr.io
- `test/`: a small sample CSV and a fake Scryfall for testing without internet. To run the API checks: start `python3 test/mock_scryfall.py 18081`, then the server with `DATA_DIR` set to an empty folder holding `import/collection.csv` (a copy of `test/sample.csv`), `PORT=18080`, `SCRYFALL_API=http://127.0.0.1:18081` and `PRICE_REFRESH_HOURS=0`, and run `python3 test/api_test.py`
