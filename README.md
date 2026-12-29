# Borderless

<p align="center"><img src="docs/logo/borderless-logo.png" alt="Borderless logo: a hand holding up a glowing card" width="220"></p>

A small self-hosted website for your Magic: The Gathering collection. Import your collection CSV, then search and filter it, edit quantities and locations, track which cards you're selling on TCGplayer, move cards into decks, and keep prices and pictures up to date from Scryfall. Every change goes in a change log, and you can export everything as CSV, JSON or the database file.

One small container (Python standard library and SQLite), with all its data in one folder.

## Run it

The image is `richamillion/borderless` on Docker Hub. `latest` is always a tested version; each version also has its own tag, such as `2026.12.29.8`.

### docker run

```sh
mkdir -p data
docker run -d --name borderless \
  --user "$(id -u):$(id -g)" \
  -p 8088:8080 \
  -v "$PWD/data:/data" \
  --restart unless-stopped \
  richamillion/borderless
```

Open `http://<your-server>:8088` and import your collection CSV from the page.

### docker compose

```yaml
services:
  borderless:
    image: richamillion/borderless:latest
    container_name: borderless
    restart: unless-stopped
    user: "1000:1000"          # owner of ./data
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    ports:
      - "8088:8080"
    environment:
      TZ: Etc/UTC
      PRICE_REFRESH_HOURS: 24
      # AUTH_USER: me
      # AUTH_PASSWORD: change-me
    volumes:
      - ./data:/data
```

```sh
mkdir -p data && docker compose up -d
```

To update: `docker compose pull && docker compose up -d`. Your data stays in `./data`, and the database upgrades itself on start.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `TZ` | `Etc/UTC` | Time zone for the change log |
| `PRICE_REFRESH_HOURS` | `24` | Hours between Scryfall price updates, `0` for off |
| `AUTH_USER` / `AUTH_PASSWORD` | empty | Set both to require a sign-in |
| `ALLOWED_ORIGINS` | empty | Extra page addresses allowed to make changes, comma-separated, if a reverse proxy rewrites the Host header |

The data folder has to be writable by the user the container runs as. To import automatically on first start, put your CSV at `data/import/collection.csv`.

Keep it on your home network or behind a VPN; don't expose it to the internet.

## License

Copyright (C) 2026 [Richamillion](https://github.com/Richamillion). Licensed under the [GNU General Public License v3.0](LICENSE): you can use, share and change it, as long as you keep this credit and share your changes under the same license.
