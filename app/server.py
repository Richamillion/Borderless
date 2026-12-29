#!/usr/bin/env python3
# Borderless - Copyright (C) 2026 Richamillion (https://github.com/Richamillion)
# Licensed under the GNU General Public License v3.0. Keep this notice when you share or change this file.
"""Borderless: card collection server. Python standard library only (no pip packages), so
updates of the base image are unlikely to break it. Data lives in DATA_DIR."""
import base64, csv, gzip, hmac, io, json, logging, os, re, sqlite3, threading, time, unicodedata
import urllib.error, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlparse

DATA = os.environ.get("DATA_DIR", "/data")
PORT = int(os.environ.get("PORT", "8080"))
DB_PATH = os.path.join(DATA, "collection.db")
IMG_DIR = os.path.join(DATA, "images")
IMPORT_FILE = os.environ.get("IMPORT_FILE", os.path.join(DATA, "import", "collection.csv"))
SCRY_API = os.environ.get("SCRYFALL_API", "https://api.scryfall.com").rstrip("/")
IMG_HOSTS = tuple(h.strip() for h in os.environ.get("IMAGE_HOSTS", "https://cards.scryfall.io/").split(",") if h.strip())
UA = os.environ.get("SCRYFALL_USER_AGENT", "Borderless/1.0")
REFRESH_HOURS = float(os.environ.get("PRICE_REFRESH_HOURS", "24") or 0)
AUTH_USER = os.environ.get("AUTH_USER", "")
AUTH_PASS = os.environ.get("AUTH_PASSWORD", "")
# Extra origins allowed to change data, e.g. "https://cards.example.com" behind a reverse proxy that rewrites Host.
ALLOWED_ORIGINS = {o.strip().rstrip("/").lower() for o in os.environ.get("ALLOWED_ORIGINS", "").split(",") if o.strip()}
STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
SCHEMA_VERSION = 2

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("borderless")

# API name -> SQL column
COLS = {"loc": "loc", "name": "name", "set": "set_code", "num": "num", "fin": "finish", "qty": "qty",
        "sell": "sell", "sid": "sid", "col": "colors", "cmc": "cmc", "type": "type", "rar": "rarity",
        "tl": "tcg_listing", "tc": "tcg_cond", "tp": "tcg_price"}
INTS = {"qty", "sell"}
NUMS = {"cmc", "tp"}
SYNC_FIELDS = ["qty", "sell", "tp", "tc", "tl", "name", "type", "rar", "col", "cmc", "set", "num"]
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

write_lock = threading.RLock()
_local = threading.local()


def db():
    c = getattr(_local, "c", None)
    if c is None:
        c = sqlite3.connect(DB_PATH, timeout=30)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("PRAGMA foreign_keys=ON")
        _local.c = c
    return c


def migrate():
    os.makedirs(DATA, exist_ok=True)
    os.makedirs(IMG_DIR, exist_ok=True)
    c = db()
    v = c.execute("PRAGMA user_version").fetchone()[0]
    if v < 1:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS cards(
          id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT, src TEXT DEFAULT 'site',
          loc TEXT DEFAULT '', name TEXT NOT NULL, set_code TEXT DEFAULT '', num TEXT DEFAULT '',
          finish TEXT DEFAULT 'normal', qty INTEGER DEFAULT 0, sell INTEGER DEFAULT 0, sid TEXT DEFAULT '',
          colors TEXT DEFAULT '', cmc REAL, type TEXT DEFAULT '', rarity TEXT DEFAULT '',
          tcg_listing TEXT DEFAULT '', tcg_cond TEXT DEFAULT '', tcg_price REAL,
          extra TEXT DEFAULT '{}', created_at REAL, updated_at REAL);
        CREATE INDEX IF NOT EXISTS cards_key ON cards(key);
        CREATE INDEX IF NOT EXISTS cards_sid ON cards(sid);
        CREATE TABLE IF NOT EXISTS fields(key TEXT PRIMARY KEY, label TEXT NOT NULL, type TEXT NOT NULL, pos INTEGER);
        CREATE TABLE IF NOT EXISTS log(
          id INTEGER PRIMARY KEY AUTOINCREMENT, t REAL NOT NULL, card_id INTEGER, card_name TEXT, loc TEXT,
          kind TEXT NOT NULL, field TEXT, old TEXT, new TEXT, source TEXT DEFAULT 'page', msg TEXT);
        CREATE INDEX IF NOT EXISTS log_t ON log(t);
        CREATE TABLE IF NOT EXISTS scry(
          sid TEXT PRIMARY KEY, name TEXT, set_code TEXT, num TEXT, usd REAL, usd_foil REAL, usd_etched REAL,
          img_small TEXT, img_normal TEXT, uri TEXT, updated_at REAL);
        CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);
        """)
        c.execute("PRAGMA user_version=1")
        c.commit()
    if v < 2:
        # Saved locations: lets a location exist before any card is in it.
        # queue: copies waiting to be listed on TCGplayer.
        c.executescript("""
        CREATE TABLE IF NOT EXISTS locations(name TEXT PRIMARY KEY, created_at REAL);
        CREATE TABLE IF NOT EXISTS queue(
          id INTEGER PRIMARY KEY AUTOINCREMENT, card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
          qty INTEGER NOT NULL, price REAL, cond TEXT DEFAULT '', note TEXT DEFAULT '', created_at REAL);
        CREATE INDEX IF NOT EXISTS queue_card ON queue(card_id);
        """)
        c.execute("PRAGMA user_version=2")
        c.commit()
    # future migrations: if v < 3: ... ; PRAGMA user_version=3


def setting(k, default=None):
    r = db().execute("SELECT v FROM settings WHERE k=?", (k,)).fetchone()
    return r[0] if r else default


def set_setting(k, v):
    db().execute("INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (k, str(v)))


def add_log(kind, card=None, field=None, old=None, new=None, source="page", msg=None, name=None, loc=None):
    db().execute("INSERT INTO log(t,card_id,card_name,loc,kind,field,old,new,source,msg) VALUES(?,?,?,?,?,?,?,?,?,?)",
                 (time.time(), card["id"] if card else None, (card["name"] if card else name),
                  (card["loc"] if card else loc), kind, field,
                  None if old is None else str(old), None if new is None else str(new), source, msg))


def row_out(r):
    o = {k: r[c] for k, c in COLS.items()}
    o["id"] = r["id"]
    o["src"] = r["src"]
    try:
        o["x"] = json.loads(r["extra"] or "{}")
    except ValueError:
        o["x"] = {}
    for k in ("usd", "usd_foil", "usd_etched"):
        if k in r.keys():
            o[{"usd": "u", "usd_foil": "f", "usd_etched": "e"}[k]] = r[k]
    return o


CARD_SQL = ("SELECT c.*, s.usd, s.usd_foil, s.usd_etched FROM cards c LEFT JOIN scry s ON s.sid=c.sid ")


def get_card(cid):
    return db().execute(CARD_SQL + "WHERE c.id=?", (cid,)).fetchone()


def coerce(k, v):
    if k in INTS:
        try:
            return max(0, int(float(v or 0)))
        except (TypeError, ValueError):
            return 0
    if k in NUMS:
        if v in (None, ""):
            return None
        try:
            return float(v)
        except (TypeError, ValueError):
            return None
    v = "" if v is None else str(v).strip()
    if k == "set":
        v = v.lower()
    if k == "fin" and v not in ("normal", "foil", "etched"):
        v = "normal"
    return v


def fields():
    return [dict(r) for r in db().execute("SELECT key,label,type FROM fields ORDER BY pos,key")]


def coerce_x(ftype, v):
    if ftype == "bool":
        return bool(v) and v not in ("0", "false", "False", "no")
    if ftype == "num":
        try:
            return None if v in (None, "") else float(v)
        except (TypeError, ValueError):
            return None
    return "" if v is None else str(v)


# ---------------------------------------------------------------- CSV import
HEADER_ALIASES = {
    "Location": "loc", "Name": "name", "Set code": "set", "Collector number": "num", "Finish": "fin",
    "Quantity": "qty", "Scryfall ID": "sid", "Colors": "col", "CMC": "cmc", "Type": "type", "Rarity": "rar",
    "Listed on TCGplayer (qty)": "sell", "Selling (qty)": "sell", "Selling": "sell",
    "TCGplayer listing": "tl", "TCGplayer condition": "tc", "TCGplayer price": "tp",
}


def parse_csv(text):
    text = text.lstrip("\ufeff")
    rd = csv.reader(io.StringIO(text))
    try:
        head = [h.strip() for h in next(rd)]
    except StopIteration:
        raise ValueError("The file is empty.")
    idx = {}
    for i, h in enumerate(head):
        if h in HEADER_ALIASES and HEADER_ALIASES[h] not in idx:
            idx[HEADER_ALIASES[h]] = i
    for need in ("name", "qty"):
        if need not in idx:
            raise ValueError('The file has no "%s" column.' % {"name": "Name", "qty": "Quantity"}[need])
    flds = {f["label"]: f for f in fields()}
    custom = {i: flds[h] for i, h in enumerate(head) if h in flds}
    out, seen = [], {}
    for cells in rd:
        if not any(c.strip() for c in cells):
            continue
        g = lambda k: cells[idx[k]].strip() if k in idx and idx[k] < len(cells) else ""
        o = {k: coerce(k, g(k)) for k in COLS}
        o["x"] = {f["key"]: coerce_x(f["type"], cells[i]) for i, f in custom.items() if i < len(cells) and cells[i] != ""}
        if not o["name"]:
            continue
        base = "%s|%s|%s" % (o["sid"] or "%s|%s|%s" % (o["name"], o["set"], o["num"]), o["fin"], o["loc"])
        seen[base] = seen.get(base, 0) + 1
        o["key"] = base if seen[base] == 1 else "%s#%d" % (base, seen[base])
        out.append(o)
    return out


def insert_card(o, src):
    now = time.time()
    cols = ["key", "src", "extra", "created_at", "updated_at"] + [COLS[k] for k in COLS]
    vals = [o.get("key"), src, json.dumps(o.get("x") or {}), now, now] + [o.get(k) for k in COLS]
    cur = db().execute("INSERT INTO cards(%s) VALUES(%s)" % (",".join(cols), ",".join("?" * len(cols))), vals)
    return cur.lastrowid


def import_rows(rows, apply=False, remove_gone=False, source="import"):
    c = db()
    with write_lock:
        existing = {r["key"]: r for r in c.execute("SELECT * FROM cards") if r["key"]}
        empty = c.execute("SELECT COUNT(*) FROM cards").fetchone()[0] == 0
        upd, add, keys = [], [], set()
        for o in rows:
            keys.add(o["key"])
            r = existing.get(o["key"])
            if r is None:
                add.append(o)
                continue
            ch = [k for k in SYNC_FIELDS if str(r[COLS[k]] if r[COLS[k]] is not None else "") != str(o[k] if o[k] is not None else "")]
            if ch:
                upd.append((r, o, ch))
        gone = [r for k, r in existing.items() if r["src"] == "file" and k not in keys]
        summary = {"first_import": empty, "rows_in_file": len(rows), "changed": len(upd), "new": len(add), "gone": len(gone),
                   "changed_sample": [r["name"] + " (" + (r["loc"] or "") + ")" for r, _, _ in upd[:8]],
                   "new_sample": [o["name"] + " (" + (o["loc"] or "") + ")" for o in add[:8]],
                   "gone_sample": [r["name"] + " (" + (r["loc"] or "") + ")" for r in gone[:8]]}
        if not apply:
            return summary
        try:
            if empty:
                for o in rows:
                    insert_card(o, "file")
                add_log("sync", name="Whole collection", source=source,
                        msg="Imported %d rows from the collection file" % len(rows))
            else:
                now = time.time()
                for r, o, ch in upd:
                    for k in ch:
                        add_log("field", r, k, r[COLS[k]], o[k], source=source)
                    c.execute("UPDATE cards SET %s, updated_at=? WHERE id=?" % ",".join(COLS[k] + "=?" for k in ch),
                              [o[k] for k in ch] + [now, r["id"]])
                for o in add:
                    nid = insert_card(o, "file")
                    add_log("add", {"id": nid, "name": o["name"], "loc": o["loc"]}, new="qty %s" % o["qty"], source=source)
                if remove_gone:
                    for r in gone:
                        add_log("del", r, old="qty %s" % r["qty"], source=source)
                        c.execute("DELETE FROM cards WHERE id=?", (r["id"],))
                add_log("sync", name="Whole collection", source=source,
                        msg="Synced from the file: %d changed, %d new%s" % (len(upd), len(add), ", %d removed" % len(gone) if remove_gone else ""))
            set_setting("synced_at", time.time())
            c.commit()
        except Exception:
            c.rollback()
            raise
        summary["applied"] = True
        return summary


def import_json(data, source="import"):
    """Restore a JSON export (replaces everything)."""
    c = db()
    with write_lock:
        try:
            c.execute("DELETE FROM cards")
            c.execute("DELETE FROM fields")
            for i, f in enumerate(data.get("fields") or []):
                if f.get("key") and f.get("label"):
                    c.execute("INSERT INTO fields(key,label,type,pos) VALUES(?,?,?,?)",
                              (str(f["key"]), str(f["label"]), f.get("type") if f.get("type") in ("text", "num", "bool") else "text", i))
            n = 0
            for o in data.get("cards") or []:
                if not o.get("name"):
                    continue
                r = {k: coerce(k, o.get(k)) for k in COLS}
                r["x"] = o.get("x") if isinstance(o.get("x"), dict) else {}
                r["key"] = o.get("key") or None
                insert_card(r, o.get("src") if o.get("src") in ("file", "site") else "site")
                n += 1
            add_log("sync", name="Whole collection", source=source, msg="Restored %d rows from a JSON export" % n)
            c.commit()
            return {"applied": True, "rows": n}
        except Exception:
            c.rollback()
            raise


# ---------------------------------------------------------------- locations and moves
def clean_loc(v):
    return re.sub(r"\s+", " ", str(v or "")).strip()[:120]


def saved_locations():
    return [r[0] for r in db().execute("SELECT name FROM locations ORDER BY name COLLATE NOCASE")]


def location_list():
    """Every location: ones holding cards plus saved empty ones, with counts."""
    out = {}
    for r in db().execute(
            "SELECT c.loc, COUNT(*) n, SUM(c.qty) q, SUM(MIN(c.sell, c.qty)) s, "
            "SUM(c.qty * COALESCE(CASE c.finish WHEN 'foil' THEN COALESCE(s.usd_foil, s.usd) "
            "WHEN 'etched' THEN COALESCE(s.usd_etched, s.usd_foil, s.usd) ELSE COALESCE(s.usd, s.usd_foil) END, 0)) v "
            "FROM cards c LEFT JOIN scry s ON s.sid=c.sid GROUP BY c.loc"):
        out[r["loc"] or ""] = {"name": r["loc"] or "", "rows": r["n"], "copies": r["q"] or 0, "selling": r["s"] or 0,
                               "value": round(r["v"] or 0, 2), "saved": False}
    for name in saved_locations():
        out.setdefault(name, {"name": name, "rows": 0, "copies": 0, "selling": 0, "value": 0, "saved": True})["saved"] = True
    return sorted(out.values(), key=lambda o: (o["name"] == "", o["name"].lower()))


def create_location(name):
    name = clean_loc(name)
    if not name:
        raise ValueError("A location needs a name.")
    with write_lock:
        c = db()
        if c.execute("SELECT 1 FROM locations WHERE name=?", (name,)).fetchone() or \
                c.execute("SELECT 1 FROM cards WHERE loc=? LIMIT 1", (name,)).fetchone():
            raise ValueError('There is already a location named "%s".' % name)
        c.execute("INSERT INTO locations(name, created_at) VALUES(?,?)", (name, time.time()))
        add_log("bulk", name="Locations", loc=name, field="loc", new=name, msg='Created location "%s"' % name)
        c.commit()
    return name


def delete_location(name):
    with write_lock:
        c = db()
        n = c.execute("SELECT COUNT(*) FROM cards WHERE loc=?", (name,)).fetchone()[0]
        if n:
            raise ValueError('"%s" still holds %d rows. Move or merge them first.' % (name, n))
        if c.execute("DELETE FROM locations WHERE name=?", (name,)).rowcount:
            add_log("bulk", name="Locations", loc=name, field="loc", old=name, msg='Removed empty location "%s"' % name)
        c.commit()


def rename_location(old, new, source="page"):
    """Rename a location. If the new name is already in use, the two merge."""
    new = clean_loc(new)
    if not old:
        raise ValueError("Pick a location to rename.")
    if not new:
        raise ValueError("The new name can't be empty.")
    if new == old:
        return {"rows": 0, "merged": False}
    with write_lock:
        c = db()
        try:
            merged = bool(c.execute("SELECT 1 FROM cards WHERE loc=? LIMIT 1", (new,)).fetchone() or
                          c.execute("SELECT 1 FROM locations WHERE name=?", (new,)).fetchone())
            rows = c.execute("SELECT * FROM cards WHERE loc=?", (old,)).fetchall()
            was_saved = c.execute("SELECT 1 FROM locations WHERE name=?", (old,)).fetchone()
            if not rows and not was_saved:
                raise ValueError('There is no location named "%s".' % old)
            note = ('merged into "%s"' if merged else 'renamed to "%s"') % new
            now = time.time()
            for r in rows:
                add_log("field", r, "loc", old, new, source=source, msg="Location " + note)
            c.execute("UPDATE cards SET loc=?, updated_at=? WHERE loc=?", (new, now, old))
            c.execute("DELETE FROM locations WHERE name=?", (old,))
            if was_saved:
                c.execute("INSERT OR IGNORE INTO locations(name, created_at) VALUES(?,?)", (new, now))
            add_log("bulk", name="Locations", loc=new, field="loc", old=old, new=new, source=source,
                    msg='"%s" %s (%d rows, %d cards)' % (old, note, len(rows), sum(r["qty"] or 0 for r in rows)))
            c.commit()
        except Exception:
            c.rollback()
            raise
    return {"rows": len(rows), "merged": merged}


def move_copies(moves, to, source="page", note=None):
    """Move copies to a location. moves: [{"id": row id, "qty": copies}]. Moving part of a row splits it:
    the moved copies get a new row. Copies not listed for sale move first, so the selling count stays
    with the copies left behind unless more are moved than are unlisted."""
    to = clean_loc(to)
    if not to:
        raise ValueError("Pick a location to move to.")
    want = {}
    for m in moves or []:
        try:
            cid, n = int(m.get("id")), int(m.get("qty") if m.get("qty") is not None else -1)
        except (TypeError, ValueError, AttributeError):
            raise ValueError("Each move needs a row id and a number of copies.")
        want[cid] = want.get(cid, 0) + n if n >= 0 else -1  # -1 means the whole row
    moved_rows = moved_copies = split = selling_moved = 0
    with write_lock:
        c = db()
        try:
            now = time.time()
            for cid, n in want.items():
                r = get_card(cid)
                if not r:
                    raise ValueError("A card in this move is gone. Refresh and try again.")
                qty, sell = r["qty"] or 0, min(r["sell"] or 0, r["qty"] or 0)
                if n < 0:
                    n = qty
                if n == 0 or r["loc"] == to:
                    continue
                if n > qty:
                    raise ValueError("%s in %s has only %d copies now, not %d. Refresh and try again." %
                                     (r["name"], r["loc"] or "no location", qty, n))
                ms = max(0, n - (qty - sell))  # listed copies that have to move too
                if n == qty:
                    add_log("field", r, "loc", r["loc"], to, source=source, msg=note)
                    c.execute("UPDATE cards SET loc=?, updated_at=? WHERE id=?", (to, now, cid))
                else:
                    o = row_out(r)
                    o.update(loc=to, qty=n, sell=ms, key=None)
                    if not ms:
                        o.update(tl="", tc="", tp=None)
                    nid = insert_card(o, "site")
                    c.execute("UPDATE cards SET key=? WHERE id=?", ("site-%d" % nid, nid))
                    add_log("field", {"id": nid, "name": r["name"], "loc": to}, "loc", r["loc"], to, source=source,
                            msg="%d of %d copies split off%s" % (n, qty, "; " + note if note else ""))
                    add_log("field", r, "qty", qty, qty - n, source=source, msg="%d moved to %s" % (n, to))
                    if ms:
                        add_log("field", r, "sell", sell, sell - ms, source=source, msg="%d listed copies moved to %s" % (ms, to))
                    c.execute("UPDATE cards SET qty=?, sell=?, updated_at=? WHERE id=?", (qty - n, sell - ms, now, cid))
                    trim_queue(cid)
                    split += 1
                moved_rows += 1
                moved_copies += n
                selling_moved += ms
            if moved_rows:
                add_log("bulk", name="Whole collection", loc=to, field="loc", new=to, source=source,
                        msg='Moved %d cards from %d rows to "%s"%s' % (moved_copies, moved_rows, to, " (%s)" % note if note else ""))
            c.commit()
        except Exception:
            c.rollback()
            raise
    return {"rows": moved_rows, "copies": moved_copies, "split": split, "selling_moved": selling_moved, "to": to}


# ---------------------------------------------------------------- decklists
SECTION_WORDS = {"commander", "commanders", "command zone", "deck", "main", "mainboard", "main board", "maindeck",
                 "main deck", "sideboard", "side board", "side", "companion", "companions", "maybeboard", "maybe board",
                 "maybe", "considering", "token", "tokens", "about", "attractions", "stickers", "outside the game"}
SKIP_SECTIONS = {"maybeboard", "maybe board", "maybe", "considering", "token", "tokens", "about"}


def norm_name(s):
    s = unicodedata.normalize("NFKD", str(s or ""))
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = s.replace("\u2019", "'").replace("\u2018", "'").replace("\u201c", '"').replace("\u201d", '"')
    s = re.sub(r"\s*/{1,2}\s*", " // ", s)
    return re.sub(r"\s+", " ", s).strip().lower()


def parse_decklist(text):
    """Read a pasted decklist. Accepts "1 Name", "1x Name", "Name", with optional "(SET) 123" and *F* / *E*
    markers (Moxfield, Archidekt, MTG Arena and plain text). Section headers are skipped; cards under
    Maybeboard, Considering and Tokens are listed as skipped."""
    lines, section = [], ""
    for i, raw in enumerate(str(text or "").splitlines(), 1):
        line = raw.strip()
        if not line:
            continue
        head = re.sub(r"^(?://+|#+)\s*", "", line) if re.match(r"^(//|#)", line) else None
        cand = (head if head is not None else line).rstrip(":").strip()
        cand_h = re.sub(r"\s*\(\d+\)$", "", cand).strip().lower()
        if head is not None or cand_h in SECTION_WORDS or (line.endswith(":") and not re.match(r"^\d", line)) or \
                re.match(r"^[A-Za-z][A-Za-z ]*\(\d+\)\s*:?$", line):
            section = cand_h
            continue
        if section == "about" and re.match(r"^name\s", line, re.I):
            continue
        m = re.match(r"^(?:SB:\s*)?(\d+)\s*[xX]?\s+(.+)$", line)
        qty, rest = (int(m.group(1)), m.group(2)) if m else (1, re.sub(r"^SB:\s*", "", line))
        fin = ""
        for tok in re.findall(r"\*([^*]*)\*", rest):
            t = tok.strip().lower()
            if t in ("f", "foil"):
                fin = "foil"
            elif t in ("e", "etched"):
                fin = "etched"
        rest = re.sub(r"\*[^*]*\*", " ", rest)      # *F*, *CMDR* markers
        rest = re.sub(r"\^[^^]*\^", " ", rest)      # Archidekt ^tags^
        rest = re.sub(r"\[[^\]]*\]", " ", rest)     # Archidekt [Categories]
        rest = re.sub(r"\s#\S.*$", " ", " " + rest)  # #tags
        rest = re.sub(r"\s+", " ", rest).strip()
        set_code = num = ""
        m = re.search(r"\s\(([A-Za-z0-9]{2,6})\)(?:\s+([^\s()]+))?$", " " + rest)
        if m:
            set_code, num = m.group(1).lower(), (m.group(2) or "")
            rest = (" " + rest)[:m.start()].strip()
        if not rest or qty <= 0:
            continue
        lines.append({"line": i, "text": line[:200], "qty": qty, "name": rest, "set": set_code, "num": num, "fin": fin,
                      "section": section, "skipped": section in SKIP_SECTIONS})
    return lines


def decklist_preview(text, to):
    """For each decklist line, which rows the copies would come from (default picks), how many are already in
    the target location, and what's missing. Nothing is saved."""
    to = clean_loc(to)
    lines = parse_decklist(text)
    rows = [row_out(r) for r in db().execute(CARD_SQL + "WHERE c.qty>0")]
    by_full, by_front = {}, {}
    for r in rows:
        n = norm_name(r["name"])
        by_full.setdefault(n, []).append(r)
        by_front.setdefault(n.split(" // ")[0], []).append(r)
    used = {}      # row id -> copies already given to an earlier line
    out = []
    for ln in lines:
        n = norm_name(ln["name"])
        match = by_full.get(n) or by_front.get(n) or by_front.get(n.split(" // ")[0]) or []
        o = dict(ln, already=0, take=0, status="", cands=[])
        if ln["skipped"]:
            o["status"] = "skipped"
            out.append(o)
            continue
        if match:
            o["name"] = match[0]["name"]
        here = [r for r in match if r["loc"] == to and to]
        for r in here:
            k = min(ln["qty"] - o["already"], r["qty"] - used.get(r["id"], 0))
            if k > 0:
                o["already"] += k
                used[r["id"]] = used.get(r["id"], 0) + k
        need = ln["qty"] - o["already"]

        def pref(r):
            printing = 2 if ln["set"] and r["set"] == ln["set"] and (not ln["num"] or r["num"] == ln["num"]) else \
                1 if ln["set"] and r["set"] == ln["set"] else 0
            unl = max(0, r["qty"] - min(r["sell"] or 0, r["qty"]) - used.get(r["id"], 0))
            return (-printing, -(1 if ln["fin"] and r["fin"] == ln["fin"] else 0), -(1 if unl else 0), -unl, -r["qty"])
        cands = sorted([r for r in match if r["loc"] != to or not to], key=pref)
        picks = {}
        for listed_ok in (False, True):  # copies not listed for sale first
            for r in cands:
                if need <= 0:
                    break
                left = r["qty"] - used.get(r["id"], 0)
                if not listed_ok:
                    left = min(left, max(0, r["qty"] - min(r["sell"] or 0, r["qty"]) - used.get(r["id"], 0)))
                k = min(need, left)
                if k > 0:
                    picks[r["id"]] = picks.get(r["id"], 0) + k
                    used[r["id"]] = used.get(r["id"], 0) + k
                    need -= k
        o["take"] = sum(picks.values())
        o["cands"] = [{"id": r["id"], "loc": r["loc"], "set": r["set"], "num": r["num"], "fin": r["fin"], "qty": r["qty"],
                       "sell": min(r["sell"] or 0, r["qty"]), "sid": r["sid"], "take": picks.get(r["id"], 0)} for r in cands]
        o["status"] = "missing" if not match else "ok" if o["already"] + o["take"] >= ln["qty"] else "short"
        out.append(o)
    known = {l["name"] for l in location_list()}
    return {"to": to, "to_exists": to in known, "lines": out}


# ---------------------------------------------------------------- sales and the listing queue
def mark_sold(cid, n=1, source="page"):
    """A copy sold: quantity and selling both drop by n (selling never below 0)."""
    n = max(1, int(n or 1))
    with write_lock:
        c = db()
        r = get_card(cid)
        if not r:
            raise LookupError("That card is gone.")
        qty, sell = r["qty"] or 0, min(r["sell"] or 0, r["qty"] or 0)
        if n > qty:
            raise ValueError("Only %d copies of %s are in %s." % (qty, r["name"], r["loc"] or "no location"))
        ns = max(0, sell - n)
        add_log("sale", r, "qty", qty, qty - n, source=source,
                msg="Sold %d%s" % (n, ", selling %d to %d" % (sell, ns) if sell != ns else ""))
        c.execute("UPDATE cards SET qty=?, sell=?, updated_at=? WHERE id=?", (qty - n, ns, time.time(), cid))
        trim_queue(cid)
        c.commit()
    return row_out(get_card(cid))


def trim_queue(cid):
    """Keep queued copies within a row's unlisted copies: newest entries shrink first."""
    c = db()
    r = c.execute("SELECT qty, sell FROM cards WHERE id=?", (cid,)).fetchone()
    if not r:
        return
    room = max(0, (r["qty"] or 0) - min(r["sell"] or 0, r["qty"] or 0))
    for q in c.execute("SELECT id, qty FROM queue WHERE card_id=? ORDER BY created_at, id", (cid,)).fetchall():
        k = min(q["qty"], room)
        room -= k
        if k <= 0:
            c.execute("DELETE FROM queue WHERE id=?", (q["id"],))
        elif k != q["qty"]:
            c.execute("UPDATE queue SET qty=? WHERE id=?", (k, q["id"]))


QUEUE_SQL = ("SELECT q.id, q.card_id, q.qty, q.price, q.cond, q.note, q.created_at, c.name, c.loc, c.set_code, c.num, "
             "c.finish, c.qty AS have, c.sell, c.sid, s.usd, s.usd_foil, s.usd_etched "
             "FROM queue q JOIN cards c ON c.id=q.card_id LEFT JOIN scry s ON s.sid=c.sid ")


def queue_out(r):
    return {"id": r["id"], "card": r["card_id"], "qty": r["qty"], "price": r["price"], "cond": r["cond"] or "",
            "note": r["note"] or "", "t": r["created_at"], "name": r["name"], "loc": r["loc"], "set": r["set_code"],
            "num": r["num"], "fin": r["finish"], "have": r["have"], "sell": r["sell"], "sid": r["sid"],
            "u": r["usd"], "f": r["usd_foil"], "e": r["usd_etched"]}


def queue_list():
    return [queue_out(r) for r in db().execute(QUEUE_SQL + "ORDER BY q.created_at, q.id")]


def _unlisted_free(cid, skip_qid=None):
    """Copies of a row that are neither listed nor already waiting in the queue."""
    r = db().execute("SELECT qty, sell FROM cards WHERE id=?", (cid,)).fetchone()
    if not r:
        raise LookupError("That card is gone.")
    queued = db().execute("SELECT COALESCE(SUM(qty),0) FROM queue WHERE card_id=? AND id IS NOT ?",
                          (cid, skip_qid)).fetchone()[0]
    return max(0, (r["qty"] or 0) - min(r["sell"] or 0, r["qty"] or 0) - queued)


def queue_fields(o):
    price = fnum(o.get("price"))
    return {"price": None if price is None or price < 0 else round(price, 2),
            "cond": str(o.get("cond") or "").strip()[:40], "note": str(o.get("note") or "").strip()[:200]}


def queue_add(o, source="page"):
    try:
        cid, n = int(o.get("card")), int(o.get("qty") or 1)
    except (TypeError, ValueError):
        raise ValueError("Pick a card and how many copies to list.")
    with write_lock:
        c = db()
        r = get_card(cid)
        if not r:
            raise LookupError("That card is gone.")
        free = _unlisted_free(cid)
        if n < 1 or n > free:
            raise ValueError("%s in %s has %d copies that aren't listed or queued yet." %
                             (r["name"], r["loc"] or "no location", free))
        f = queue_fields(o)
        qid = c.execute("INSERT INTO queue(card_id, qty, price, cond, note, created_at) VALUES(?,?,?,?,?,?)",
                        (cid, n, f["price"], f["cond"], f["note"], time.time())).lastrowid
        add_log("queue", r, source=source, msg="Queued %d to list on TCGplayer%s" % (n, " at $%.2f" % f["price"] if f["price"] is not None else ""))
        c.commit()
    return queue_out(c.execute(QUEUE_SQL + "WHERE q.id=?", (qid,)).fetchone())


def market_price(r):
    """Scryfall price for a row's finish (needs CARD_SQL's usd columns)."""
    u, f, e = r["usd"], r["usd_foil"], r["usd_etched"]
    p = (f if f is not None else u) if r["finish"] == "foil" else \
        (e if e is not None else f if f is not None else u) if r["finish"] == "etched" else (u if u is not None else f)
    return None if p is None else round(p, 2)


def queue_bulk(o, source="page"):
    """Queue many rows at once: ids, or every row in a location. qty "all" queues every copy that isn't listed
    or queued yet, otherwise 1 copy of each. price "market" uses the Scryfall price; "none" leaves it blank."""
    ids = o.get("cards")
    loc = o.get("loc")
    one = str(o.get("qty", "all")) == "1"
    use_market = o.get("price", "market") == "market"
    cond = str(o.get("cond") or "").strip()[:40]
    with write_lock:
        c = db()
        try:
            if loc is not None:
                rows = c.execute(CARD_SQL + "WHERE c.loc=? ORDER BY c.id", (str(loc),)).fetchall()
            else:
                try:
                    want = [int(i) for i in ids or []]
                except (TypeError, ValueError):
                    raise ValueError("Pick the cards to queue.")
                rows = [r for r in (get_card(i) for i in want) if r]
            added = copies = skipped = 0
            now = time.time()
            for r in rows:
                free = _unlisted_free(r["id"])
                n = min(1, free) if one else free
                if n <= 0:
                    skipped += 1
                    continue
                price = market_price(r) if use_market else None
                c.execute("INSERT INTO queue(card_id, qty, price, cond, note, created_at) VALUES(?,?,?,?,?,?)",
                          (r["id"], n, price, cond, "", now))
                add_log("queue", r, source=source, msg="Queued %d to list on TCGplayer%s" % (n, " at $%.2f" % price if price is not None else ""))
                added += 1
                copies += n
            if added:
                add_log("bulk", name="Whole collection", loc=loc, source=source,
                        msg="Queued %d cards from %d rows to list on TCGplayer%s" % (copies, added, ' from "%s"' % loc if loc else ""))
            c.commit()
        except Exception:
            c.rollback()
            raise
    return {"rows": added, "copies": copies, "skipped": skipped}


def queue_finish_all(o, listed, source="page"):
    """Mark every queue entry (or the given ids) listed, or take them off the queue."""
    ids = o.get("ids")
    with write_lock:
        qids = [r[0] for r in db().execute("SELECT id FROM queue ORDER BY created_at, id")]
    if ids is not None:
        keep = {int(i) for i in ids}
        qids = [q for q in qids if q in keep]
    done = 0
    for qid in qids:
        try:
            queue_remove(qid, listed=listed, source=source)
            done += 1
        except LookupError:
            pass
    if done:
        with write_lock:
            add_log("bulk", name="Whole collection", source=source,
                    msg=("Marked %d queued listings as listed" if listed else "Took %d entries off the listing queue") % done)
            db().commit()
    return {"done": done}


def queue_update(qid, o):
    with write_lock:
        c = db()
        q = c.execute("SELECT * FROM queue WHERE id=?", (qid,)).fetchone()
        if not q:
            raise LookupError("That queue entry is gone.")
        f = {k: q[k] for k in ("qty", "price", "cond", "note")}
        f.update({k: v for k, v in queue_fields({**dict(q), **o}).items()})
        if "qty" in o:
            n = int(o.get("qty") or 0)
            free = _unlisted_free(q["card_id"], skip_qid=qid)
            if n < 1 or n > free:
                raise ValueError("Pick 1 to %d copies." % free if free else "No unlisted copies are left for this card.")
            f["qty"] = n
        c.execute("UPDATE queue SET qty=?, price=?, cond=?, note=? WHERE id=?", (f["qty"], f["price"], f["cond"], f["note"], qid))
        c.commit()
    return queue_out(c.execute(QUEUE_SQL + "WHERE q.id=?", (qid,)).fetchone())


def queue_remove(qid, listed=False, source="page"):
    """Take an entry off the queue. With listed=True it was put up on TCGplayer: selling goes up by its
    copies (capped at quantity), and its price and condition fill the TCGplayer fields when given."""
    with write_lock:
        c = db()
        q = c.execute("SELECT * FROM queue WHERE id=?", (qid,)).fetchone()
        if not q:
            raise LookupError("That queue entry is gone.")
        r = get_card(q["card_id"])
        if listed:
            qty, sell = r["qty"] or 0, min(r["sell"] or 0, r["qty"] or 0)
            ns = min(qty, sell + q["qty"])
            sets, vals = ["sell=?"], [ns]
            add_log("field", r, "sell", r["sell"] or 0, ns, source=source, msg="Listed on TCGplayer from the queue")
            if q["price"] is not None and q["price"] != r["tcg_price"]:
                sets.append("tcg_price=?"); vals.append(q["price"])
                add_log("field", r, "tp", r["tcg_price"] if r["tcg_price"] is not None else "", q["price"], source=source)
            if q["cond"] and q["cond"] != (r["tcg_cond"] or ""):
                sets.append("tcg_cond=?"); vals.append(q["cond"])
                add_log("field", r, "tc", r["tcg_cond"] or "", q["cond"], source=source)
            c.execute("UPDATE cards SET %s, updated_at=? WHERE id=?" % ",".join(sets), vals + [time.time(), r["id"]])
        else:
            add_log("queue", r, source=source, msg="Took %d off the listing queue" % q["qty"])
        c.execute("DELETE FROM queue WHERE id=?", (qid,))
        c.commit()
    return row_out(get_card(r["id"]))


# ---------------------------------------------------------------- Scryfall
api_lock = threading.Lock()
_last_api = [0.0]
img_lock = threading.Lock()
job = {"running": False, "done": 0, "total": 0, "not_found": 0, "error": None, "started": None, "finished": None}


def http(url, data=None, accept="application/json"):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, "Accept": accept,
                                                          **({"Content-Type": "application/json"} if data else {})})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read()


def scry_call(path, body=None):
    # Scryfall asks for 50-100 ms between requests; we wait at least 120 ms.
    with api_lock:
        wait = 0.12 - (time.time() - _last_api[0])
        if wait > 0:
            time.sleep(wait)
        try:
            for attempt in range(3):
                try:
                    raw = http(SCRY_API + path, json.dumps(body).encode() if body is not None else None)
                    return json.loads(raw)
                except urllib.error.HTTPError as e:
                    if e.code == 429 and attempt < 2:
                        time.sleep(2 + attempt * 3)
                        continue
                    if e.code == 404:
                        return None
                    raise
        finally:
            _last_api[0] = time.time()


def fnum(v):
    try:
        return None if v in (None, "") else float(v)
    except (TypeError, ValueError):
        return None


def save_scry(card):
    iu = card.get("image_uris") or ((card.get("card_faces") or [{}])[0].get("image_uris") or {})
    p = card.get("prices") or {}
    db().execute("""INSERT INTO scry(sid,name,set_code,num,usd,usd_foil,usd_etched,img_small,img_normal,uri,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(sid) DO UPDATE SET name=excluded.name,set_code=excluded.set_code,
        num=excluded.num,usd=excluded.usd,usd_foil=excluded.usd_foil,usd_etched=excluded.usd_etched,
        img_small=excluded.img_small,img_normal=excluded.img_normal,uri=excluded.uri,updated_at=excluded.updated_at""",
                 (card["id"], card.get("name"), card.get("set"), card.get("collector_number"), fnum(p.get("usd")),
                  fnum(p.get("usd_foil")), fnum(p.get("usd_etched")), iu.get("small"), iu.get("normal"),
                  card.get("scryfall_uri"), time.time()))


def refresh_prices():
    if job["running"]:
        return False
    job.update(running=True, done=0, total=0, not_found=0, error=None, started=time.time(), finished=None)
    threading.Thread(target=_refresh, daemon=True).start()
    return True


def _refresh():
    c = db()
    try:
        sids = [r[0] for r in c.execute("SELECT DISTINCT sid FROM cards WHERE sid<>''") if UUID_RE.match(r[0] or "")]
        nosid = [dict(r) for r in c.execute("SELECT id,name,set_code,num FROM cards WHERE sid IS NULL OR sid=''")]
        job["total"] = len(sids) + len(nosid)
        missing = []
        for i in range(0, len(sids), 75):
            batch = sids[i:i + 75]
            res = scry_call("/cards/collection", {"identifiers": [{"id": s} for s in batch]}) or {}
            with write_lock:
                for card in res.get("data") or []:
                    save_scry(card)
                c.commit()
            missing += [nf.get("id") for nf in res.get("not_found") or []]
            job["done"] += len(batch)
        # rows with no Scryfall ID: match by set + collector number, else by name
        for i in range(0, len(nosid), 75):
            batch = nosid[i:i + 75]
            idents = [{"set": r["set_code"], "collector_number": r["num"]} if r["set_code"] and r["num"] else {"name": r["name"]} for r in batch]
            res = scry_call("/cards/collection", {"identifiers": idents}) or {}
            by_sn = {((d.get("set") or "").lower(), str(d.get("collector_number"))): d for d in res.get("data") or []}
            by_nm = {(d.get("name") or "").lower(): d for d in res.get("data") or []}
            with write_lock:
                for r in batch:
                    d = by_sn.get(((r["set_code"] or "").lower(), str(r["num"]))) if r["set_code"] and r["num"] else None
                    d = d or by_nm.get((r["name"] or "").lower())
                    if d:
                        save_scry(d)
                        c.execute("UPDATE cards SET sid=? WHERE id=?", (d["id"], r["id"]))
                    else:
                        missing.append("%s (%s #%s)" % (r["name"], r["set_code"], r["num"]))
                c.commit()
            job["done"] += len(batch)
        job["not_found"] = len(missing)
        with write_lock:
            set_setting("prices_updated", time.time())
            set_setting("not_found", json.dumps(missing[:500]))
            c.commit()
        log.info("price refresh done: %d cards, %d not found", job["total"], len(missing))
    except Exception as e:  # network down, Scryfall error...
        job["error"] = str(e)
        log.warning("price refresh failed: %s", e)
    finally:
        job["running"] = False
        job["finished"] = time.time()


def scheduler():
    while True:
        try:
            last = float(setting("prices_updated", "0") or 0)
            has = db().execute("SELECT COUNT(*) FROM cards").fetchone()[0]
            if REFRESH_HOURS > 0 and has and time.time() - last > REFRESH_HOURS * 3600 and not job["running"]:
                refresh_prices()
        except Exception as e:
            log.warning("scheduler: %s", e)
        time.sleep(600)


# ---------------------------------------------------------------- card name suggestions (Add card)
_ac_cache, _ac_lock = {}, threading.Lock()
AC_TTL = 7 * 24 * 3600


def _cached(key, fn):
    now = time.time()
    with _ac_lock:
        hit = _ac_cache.get(key)
        if hit and now - hit[0] < AC_TTL:
            return hit[1]
    val = fn()
    with _ac_lock:
        if len(_ac_cache) > 2000:
            _ac_cache.clear()
        _ac_cache[key] = (now, val)
    return val


def scry_autocomplete(q):
    q = re.sub(r"\s+", " ", str(q or "")).strip()[:80]
    if len(q) < 2:
        return []
    # names in the collection first, then Scryfall's suggestions
    like = q.replace("%", "").replace("_", "")
    mine = [r[0] for r in db().execute("SELECT DISTINCT name FROM cards WHERE name LIKE ? OR name LIKE ? "
                                       "ORDER BY name COLLATE NOCASE LIMIT 8", (like + "%", "% " + like + "%"))]
    try:
        theirs = _cached("ac:" + q.lower(), lambda: (scry_call("/cards/autocomplete?q=" + quote(q)) or {}).get("data") or [])
    except Exception as e:  # offline: still offer names already in the collection
        log.info("autocomplete: %s", e)
        theirs = []
    seen, out = set(), []
    for n in mine + theirs:
        if n.lower() not in seen:
            seen.add(n.lower())
            out.append(n)
    return out[:20]


def scry_prints(name):
    name = str(name or "").strip()[:150]
    if not name:
        return []

    def fetch():
        res = scry_call("/cards/search?unique=prints&order=released&dir=desc&include_extras=true&q=" +
                        quote('!"%s"' % name.replace('"', ""))) or {}
        cards = res.get("data") or []
        with write_lock:
            for card in cards:
                save_scry(card)
            db().commit()
        out = []
        for d in cards:
            iu = d.get("image_uris") or ((d.get("card_faces") or [{}])[0].get("image_uris") or {})
            out.append({"sid": d.get("id"), "name": d.get("name"), "set": (d.get("set") or "").lower(),
                        "set_name": d.get("set_name") or "", "num": str(d.get("collector_number") or ""),
                        "rar": d.get("rarity") or "", "type": d.get("type_line") or "",
                        "col": ",".join(d.get("colors") or (d.get("card_faces") or [{}])[0].get("colors") or []),
                        "cmc": d.get("cmc"), "finishes": d.get("finishes") or ["nonfoil"],
                        "released": d.get("released_at") or "", "img": bool(iu.get("small"))})
        return out
    return _cached("pr:" + name.lower(), fetch)


def image_path(sid, size):
    return os.path.join(IMG_DIR, size, sid + ".jpg")


def get_image(sid, size):
    p = image_path(sid, size)
    if os.path.exists(p):
        return p
    r = db().execute("SELECT img_small,img_normal FROM scry WHERE sid=?", (sid,)).fetchone()
    if not r or not r[0]:
        card = scry_call("/cards/" + sid)
        if not card:
            return None
        with write_lock:
            save_scry(card)
            db().commit()
        r = db().execute("SELECT img_small,img_normal FROM scry WHERE sid=?", (sid,)).fetchone()
    url = r["img_small" if size == "small" else "img_normal"] if r else None
    if not url or not url.startswith(IMG_HOSTS):
        return None
    with img_lock:
        if os.path.exists(p):
            return p
        data = http(url, accept="image/*")
        os.makedirs(os.path.dirname(p), exist_ok=True)
        tmp = p + ".tmp"
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, p)
        time.sleep(0.05)
    return p


# ---------------------------------------------------------------- HTTP
class H(BaseHTTPRequestHandler):
    server_version = "Borderless/1"

    def log_message(self, fmt, *a):
        if os.environ.get("ACCESS_LOG"):
            log.info("%s %s", self.address_string(), fmt % a)

    def authed(self):
        if not (AUTH_USER and AUTH_PASS) or self.path == "/healthz":
            return True
        h = self.headers.get("Authorization", "")
        if h.startswith("Basic "):
            try:
                u, _, pw = base64.b64decode(h[6:]).decode().partition(":")
                if hmac.compare_digest(u, AUTH_USER) and hmac.compare_digest(pw, AUTH_PASS):
                    return True
            except Exception:
                pass
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="Borderless"')
        self.send_header("Content-Length", "0")
        self.end_headers()
        return False

    def send(self, code, body=b"", ctype="application/json", headers=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        elif isinstance(body, str):
            body = body.encode()
        if len(body) > 2048 and "gzip" in self.headers.get("Accept-Encoding", "") and not ctype.startswith("image/"):
            body = gzip.compress(body, 5)
            headers = {**(headers or {}), "Content-Encoding": "gzip"}
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def err(self, code, msg):
        self.send(code, {"error": msg})

    # Requests that change data must come from this site, not from another page in the browser,
    # and must carry a body type a plain HTML form can't send (JSON or CSV).
    BODY_TYPES = ("application/json", "text/csv")

    def same_site(self):
        fetch_site = self.headers.get("Sec-Fetch-Site", "")
        if fetch_site and fetch_site not in ("same-origin", "none"):
            return False
        origin = self.headers.get("Origin")
        if origin is not None:
            same_host = urlparse(origin).netloc.lower() == (self.headers.get("Host") or "").lower()
            if origin == "null" or not (same_host or origin.rstrip("/").lower() in ALLOWED_ORIGINS):
                return False
        if int(self.headers.get("Content-Length") or 0) > 0:
            ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            if ctype not in self.BODY_TYPES:
                return False
        return True

    def allowed(self):
        if not self.authed():
            return False
        if not self.same_site():
            self.err(403, "Changes must come from this site's own page, as JSON or CSV.")
            return False
        return True

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 50 * 1024 * 1024:
            raise ValueError("Upload too large")
        return self.rfile.read(n) if n else b""

    def jbody(self):
        b = self.body()
        return json.loads(b) if b else {}

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self.authed():
            return
        u = urlparse(self.path)
        q = {k: v[-1] for k, v in parse_qs(u.query).items()}
        p = u.path
        try:
            if p == "/healthz":
                db().execute("SELECT 1").fetchone()
                return self.send(200, {"ok": True})
            if p in ("/", "/index.html"):
                return self.static("index.html")
            if p.startswith("/static/"):
                return self.static(p[len("/static/"):])
            if p == "/api/cards":
                rows = [row_out(r) for r in db().execute(CARD_SQL + "ORDER BY c.name COLLATE NOCASE, c.id")]
                return self.send(200, {"rows": rows, "fields": fields(), "locations": saved_locations(),
                                       "queue": queue_list(), **self.meta()})
            if p == "/api/locations":
                return self.send(200, {"locations": location_list()})
            if p == "/api/queue":
                return self.send(200, {"queue": queue_list()})
            if p == "/api/scry/autocomplete":
                return self.send(200, {"names": scry_autocomplete(q.get("q"))})
            if p == "/api/scry/prints":
                try:
                    return self.send(200, {"prints": scry_prints(q.get("name"))})
                except Exception as e:
                    log.info("prints: %s", e)
                    return self.err(502, "Scryfall couldn't be reached, so printings can't be listed right now.")
            if p == "/api/meta":
                return self.send(200, {"fields": fields(), **self.meta()})
            if p == "/api/log":
                return self.send(200, self.logq(q))
            if p == "/api/prices/status":
                return self.send(200, {**job, **self.meta(), "not_found_list": json.loads(setting("not_found", "[]"))})
            if p.startswith("/img/"):
                sid = p[5:]
                if not UUID_RE.match(sid):
                    return self.err(404, "bad id")
                size = "normal" if q.get("s") == "normal" else "small"
                try:
                    path = get_image(sid, size)
                except Exception as e:
                    log.info("image %s: %s", sid, e)
                    path = None
                if not path:
                    return self.send(404, b"", "text/plain")
                with open(path, "rb") as f:
                    return self.send(200, f.read(), "image/jpeg", {"Cache-Control": "public, max-age=2592000"})
            if p == "/api/export/cards.csv":
                return self.send(200, self.export_csv(), "text/csv; charset=utf-8",
                                 {"Content-Disposition": 'attachment; filename="collection-%s.csv"' % time.strftime("%Y-%m-%d")})
            if p == "/api/export/cards.json":
                data = {"exported_at": time.strftime("%Y-%m-%dT%H:%M:%S"), "fields": fields(),
                        "cards": [{**row_out(r), "key": r["key"]} for r in db().execute("SELECT * FROM cards ORDER BY id")]}
                return self.send(200, json.dumps(data, indent=1), "application/json",
                                 {"Content-Disposition": 'attachment; filename="collection-%s.json"' % time.strftime("%Y-%m-%d")})
            if p == "/api/export/log.csv":
                return self.send(200, self.export_log(), "text/csv; charset=utf-8",
                                 {"Content-Disposition": 'attachment; filename="change-log-%s.csv"' % time.strftime("%Y-%m-%d")})
            if p == "/api/backup":
                path = os.path.join(DATA, "backup-tmp.db")
                if os.path.exists(path):
                    os.remove(path)
                dst = sqlite3.connect(path)
                db().backup(dst)
                dst.close()
                with open(path, "rb") as f:
                    data = f.read()
                os.remove(path)
                return self.send(200, data, "application/octet-stream",
                                 {"Content-Disposition": 'attachment; filename="collection-%s.db"' % time.strftime("%Y-%m-%d")})
            return self.err(404, "not found")
        except Exception as e:
            log.exception("GET %s", p)
            return self.err(500, str(e))

    def static(self, name):
        path = os.path.normpath(os.path.join(STATIC, name))
        if not path.startswith(STATIC + os.sep) or not os.path.isfile(path):
            return self.err(404, "not found")
        ctype = {".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
                 ".svg": "image/svg+xml", ".png": "image/png"}.get(os.path.splitext(path)[1], "application/octet-stream")
        with open(path, "rb") as f:
            self.send(200, f.read(), ctype, {"Cache-Control": "no-cache"})

    def meta(self):
        def ts(k):
            v = setting(k)
            return float(v) if v else None
        return {"prices_updated": ts("prices_updated"), "synced_at": ts("synced_at"), "prices_running": job["running"]}

    def logq(self, q):
        where, args = [], []
        if q.get("kind"):
            where.append("kind=?")
            args.append(q["kind"])
        if q.get("field"):
            where.append("field=?")
            args.append(q["field"])
        if q.get("card"):
            where.append("card_id=?")
            args.append(q["card"])
        if q.get("q"):
            where.append("(card_name LIKE ? OR loc LIKE ? OR old LIKE ? OR new LIKE ? OR msg LIKE ? OR field LIKE ?)")
            args += ["%" + q["q"] + "%"] * 6
        w = (" WHERE " + " AND ".join(where)) if where else ""
        limit = min(int(q.get("limit", 200)), 2000)
        offset = int(q.get("offset", 0))
        total = db().execute("SELECT COUNT(*) FROM log" + w, args).fetchone()[0]
        rows = [dict(r) for r in db().execute("SELECT * FROM log" + w + " ORDER BY t DESC, id DESC LIMIT ? OFFSET ?", args + [limit, offset])]
        return {"total": total, "rows": rows}

    def export_csv(self):
        fl = fields()
        out = io.StringIO()
        w = csv.writer(out)
        w.writerow(["Location", "Name", "Set code", "Collector number", "Finish", "Quantity", "Selling (qty)", "Scryfall ID",
                    "Colors", "CMC", "Type", "Rarity", "TCGplayer listing", "TCGplayer condition", "TCGplayer price",
                    "Market price each"] + [f["label"] for f in fl])
        for r in db().execute(CARD_SQL + "ORDER BY c.name COLLATE NOCASE"):
            o = row_out(r)
            price = o["f"] if o["fin"] == "foil" else o["e"] if o["fin"] == "etched" else o["u"]
            if price is None:
                price = o["u"] if o["u"] is not None else o["f"]
            w.writerow([o["loc"], o["name"], o["set"], o["num"], o["fin"], o["qty"], o["sell"], o["sid"], o["col"],
                        ("%g" % o["cmc"]) if o["cmc"] is not None else "", o["type"], o["rar"], o["tl"], o["tc"],
                        ("%g" % o["tp"]) if o["tp"] is not None else "", ("%.2f" % price) if price is not None else ""] +
                       [o["x"].get(f["key"], "") for f in fl])
        return "\ufeff" + out.getvalue()

    def export_log(self):
        out = io.StringIO()
        w = csv.writer(out)
        w.writerow(["When", "Card", "Location", "Change", "Field", "From", "To", "Source", "Note"])
        for r in db().execute("SELECT * FROM log ORDER BY t, id"):
            w.writerow([time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(r["t"])), r["card_name"], r["loc"], r["kind"],
                        r["field"], r["old"], r["new"], r["source"], r["msg"]])
        return "\ufeff" + out.getvalue()

    def do_POST(self):
        if not self.allowed():
            return
        u = urlparse(self.path)
        q = {k: v[-1] for k, v in parse_qs(u.query).items()}
        p = u.path
        try:
            if p == "/api/cards":
                o = self.jbody()
                r = {k: coerce(k, o.get(k)) for k in COLS}
                if not r["name"]:
                    return self.err(400, "A card needs a name.")
                r["sell"] = min(r["sell"], r["qty"])  # selling can't be more than you own
                fl = {f["key"]: f for f in fields()}
                r["x"] = {k: coerce_x(fl[k]["type"], v) for k, v in (o.get("x") or {}).items() if k in fl}
                with write_lock:
                    nid = insert_card(r, "site")
                    db().execute("UPDATE cards SET key=? WHERE id=?", ("site-%d" % nid, nid))
                    add_log("add", {"id": nid, "name": r["name"], "loc": r["loc"]}, new="qty %s" % r["qty"])
                    db().commit()
                return self.send(200, row_out(get_card(nid)))
            if p == "/api/fields":
                o = self.jbody()
                label = str(o.get("label") or "").strip()[:60]
                ftype = o.get("type") if o.get("type") in ("text", "num", "bool") else "text"
                if not label:
                    return self.err(400, "A field needs a name.")
                if label in {f["label"] for f in fields()} or label in HEADER_ALIASES:
                    return self.err(400, "There is already a field with that name.")
                key = "f%x" % int(time.time() * 1000)
                with write_lock:
                    pos = db().execute("SELECT COALESCE(MAX(pos),0)+1 FROM fields").fetchone()[0]
                    db().execute("INSERT INTO fields(key,label,type,pos) VALUES(?,?,?,?)", (key, label, ftype, pos))
                    add_log("schema", name="Whole collection", field="Fields", new='added "%s"' % label)
                    db().commit()
                return self.send(200, {"fields": fields()})
            if p == "/api/import":
                raw = self.body()
                ctype = self.headers.get("Content-Type", "")
                text = raw.decode("utf-8-sig", errors="replace")
                apply = q.get("apply") == "1"
                if "json" in ctype or text.lstrip().startswith("{"):
                    data = json.loads(text)
                    if not apply:
                        return self.send(200, {"json": True, "rows": len(data.get("cards") or []), "fields": len(data.get("fields") or [])})
                    return self.send(200, import_json(data))
                rows = parse_csv(text)
                return self.send(200, import_rows(rows, apply=apply, remove_gone=q.get("remove_gone") == "1"))
            if p == "/api/prices/refresh":
                started = refresh_prices()
                return self.send(200, {"started": started, **job})
            if p == "/api/locations":
                name = create_location(self.jbody().get("name"))
                return self.send(200, {"name": name, "locations": location_list()})
            if p == "/api/locations/rename":
                o = self.jbody()
                res = rename_location(o.get("from") or "", o.get("to"))
                return self.send(200, {**res, "locations": location_list()})
            if p == "/api/locations/delete":
                delete_location(self.jbody().get("name") or "")
                return self.send(200, {"locations": location_list()})
            if p == "/api/move":
                o = self.jbody()
                src = o.get("source") if o.get("source") in ("page", "decklist", "bulk move", "api") else "page"
                return self.send(200, move_copies(o.get("moves"), o.get("to"), source=src,
                                                  note=str(o.get("note") or "")[:200] or None))
            if p == "/api/decklist/preview":
                o = self.jbody()
                return self.send(200, decklist_preview(o.get("text") or "", o.get("to")))
            m = re.match(r"^/api/cards/(\d+)/sold$", p)
            if m:
                return self.send(200, mark_sold(int(m.group(1)), (self.jbody() or {}).get("qty") or 1))
            if p == "/api/queue":
                return self.send(200, queue_add(self.jbody()))
            if p == "/api/queue/bulk":
                return self.send(200, queue_bulk(self.jbody()))
            if p == "/api/queue/listed-all":
                return self.send(200, queue_finish_all(self.jbody(), listed=True))
            if p == "/api/queue/clear":
                return self.send(200, queue_finish_all(self.jbody(), listed=False))
            m = re.match(r"^/api/queue/(\d+)/listed$", p)
            if m:
                return self.send(200, {"card": queue_remove(int(m.group(1)), listed=True)})
            return self.err(404, "not found")
        except LookupError as e:
            return self.err(404, str(e))
        except ValueError as e:
            return self.err(400, str(e))
        except Exception as e:
            log.exception("POST %s", p)
            return self.err(500, str(e))

    def do_PATCH(self):
        if not self.allowed():
            return
        p = urlparse(self.path).path
        mq = re.match(r"^/api/queue/(\d+)$", p)
        if mq:
            try:
                return self.send(200, queue_update(int(mq.group(1)), self.jbody()))
            except LookupError as e:
                return self.err(404, str(e))
            except ValueError as e:
                return self.err(400, str(e))
        m = re.match(r"^/api/cards/(\d+)$", p)
        if not m:
            return self.err(404, "not found")
        try:
            o = self.jbody()
            with write_lock:
                r = get_card(int(m.group(1)))
                if not r:
                    return self.err(404, "That card is gone.")
                if "qty" in o or "sell" in o:  # selling can't be more than you own
                    fq = coerce("qty", o["qty"]) if "qty" in o else (r["qty"] or 0)
                    fs = coerce("sell", o["sell"]) if "sell" in o else (r["sell"] or 0)
                    if fs > fq:
                        o["sell"] = fq
                sets, vals = [], []
                for k, v in o.items():
                    if k in COLS:
                        nv = coerce(k, v)
                        ov = r[COLS[k]]
                        if str(ov if ov is not None else "") != str(nv if nv is not None else ""):
                            sets.append(COLS[k] + "=?")
                            vals.append(nv)
                            add_log("field", r, k, ov if ov is not None else "", nv if nv is not None else "")
                if isinstance(o.get("x"), dict):
                    fl = {f["key"]: f for f in fields()}
                    x = json.loads(r["extra"] or "{}")
                    for k, v in o["x"].items():
                        if k in fl:
                            nv = coerce_x(fl[k]["type"], v)
                            if x.get(k) != nv and not (x.get(k) in (None, "") and nv in (None, "", False)):
                                add_log("field", r, "x:" + fl[k]["label"], x.get(k, ""), nv)
                            x[k] = nv
                    sets.append("extra=?")
                    vals.append(json.dumps(x))
                if sets:
                    db().execute("UPDATE cards SET %s, updated_at=? WHERE id=?" % ",".join(sets), vals + [time.time(), r["id"]])
                    trim_queue(r["id"])
                    db().commit()
            return self.send(200, row_out(get_card(r["id"])))
        except Exception as e:
            log.exception("PATCH %s", p)
            return self.err(500, str(e))

    def do_DELETE(self):
        if not self.allowed():
            return
        p = urlparse(self.path).path
        try:
            m = re.match(r"^/api/cards/(\d+)$", p)
            if m:
                with write_lock:
                    r = get_card(int(m.group(1)))
                    if not r:
                        return self.err(404, "That card is gone.")
                    add_log("del", r, old="qty %s" % r["qty"])
                    db().execute("DELETE FROM cards WHERE id=?", (r["id"],))
                    db().commit()
                return self.send(200, {"ok": True})
            m = re.match(r"^/api/queue/(\d+)$", p)
            if m:
                try:
                    return self.send(200, {"card": queue_remove(int(m.group(1)))})
                except LookupError as e:
                    return self.err(404, str(e))
            m = re.match(r"^/api/fields/([A-Za-z0-9_]+)$", p)
            if m:
                with write_lock:
                    f = db().execute("SELECT * FROM fields WHERE key=?", (m.group(1),)).fetchone()
                    if f:
                        db().execute("DELETE FROM fields WHERE key=?", (f["key"],))
                        add_log("schema", name="Whole collection", field="Fields", old='"%s"' % f["label"], new="removed")
                        db().commit()
                return self.send(200, {"fields": fields()})
            return self.err(404, "not found")
        except Exception as e:
            log.exception("DELETE %s", p)
            return self.err(500, str(e))


def main():
    migrate()
    c = db()
    if c.execute("SELECT COUNT(*) FROM cards").fetchone()[0] == 0 and os.path.isfile(IMPORT_FILE):
        try:
            with open(IMPORT_FILE, encoding="utf-8-sig") as f:
                res = import_rows(parse_csv(f.read()), apply=True, source="startup import")
            log.info("imported %s rows from %s", res["rows_in_file"], IMPORT_FILE)
        except Exception as e:
            log.warning("startup import failed: %s", e)
    threading.Thread(target=scheduler, daemon=True).start()
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), H)
    srv.daemon_threads = True
    log.info("listening on port %d, data in %s", PORT, DATA)
    srv.serve_forever()


if __name__ == "__main__":
    main()
