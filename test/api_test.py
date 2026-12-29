# End-to-end API checks against a server started on test/sample.csv with test/mock_scryfall.py (see README).
import json, urllib.request, sys
import os
B = os.environ.get("BORDERLESS_URL", "http://127.0.0.1:18080")
op = urllib.request.build_opener(urllib.request.ProxyHandler({}))
def call(m, path, body=None):
    req = urllib.request.Request(B + path, method=m, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json"})
    try:
        with op.open(req) as r: return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b"{}")
def cards(): return call("GET", "/api/cards")[1]["rows"]
def find(name, loc=None): return [r for r in cards() if r["name"] == name and (loc is None or r["loc"] == loc)]
ok = lambda c, m: print(("PASS " if c else "FAIL ") + m) or (c or sys.exit(1))

st, d = call("GET", "/api/locations"); ok(st == 200 and {l["name"] for l in d["locations"]} == {"Binder A", "Box 1", "Box 2", "Unsorted"}, "list locations")
st, d = call("POST", "/api/locations", {"name": "Deck: Test"}); ok(st == 200 and any(l["name"] == "Deck: Test" and l["saved"] for l in d["locations"]), "create empty location")
st, d = call("POST", "/api/locations", {"name": "Box 1"}); ok(st == 400, "create duplicate refused")
st, d = call("POST", "/api/locations", {"name": "box 1"}); ok(st == 200, "case variant is its own location")
st, d = call("POST", "/api/locations/rename", {"from": "box 1", "to": "Box 1"}); ok(st == 200 and d["merged"] and "box 1" not in [l["name"] for l in d["locations"]], "merge empty case variant into Box 1")
# rename with cards
st, d = call("POST", "/api/locations/rename", {"from": "Box 1", "to": "Box One"}); ok(st == 200 and d["rows"] == 2 and not d["merged"], "rename Box 1")
ok(len(find("Counterspell", "Box One")) == 1, "card followed rename")
st, d = call("POST", "/api/locations/rename", {"from": "Box One", "to": "Binder A"}); ok(d["merged"] and len(find("Counterspell", "Binder A")) == 1, "merge Box One into Binder A")
st, d = call("POST", "/api/locations/delete", {"name": "Binder A"}); ok(st == 400, "delete non-empty refused")
# bulk move whole rows
bolt = find("Lightning Bolt", "Binder A")
st, d = call("POST", "/api/move", {"to": "Box 2", "moves": [{"id": r["id"]} for r in bolt], "source": "bulk move"})
ok(st == 200 and d["rows"] == 2 and d["copies"] == 3, "bulk move whole rows")
# split: Sol Ring row qty4 sell2 -> move 3: 2 unlisted + 1 listed
sol = [r for r in find("Sol Ring", "Box 2") if r["qty"] == 4][0]
st, d = call("POST", "/api/move", {"to": "Deck: Test", "moves": [{"id": sol["id"], "qty": 3}]})
ok(d["split"] == 1 and d["selling_moved"] == 1, "split move counts")
left = [r for r in cards() if r["id"] == sol["id"]][0]; new = find("Sol Ring", "Deck: Test")[0]
ok(left["qty"] == 1 and left["sell"] == 1 and new["qty"] == 3 and new["sell"] == 1 and new["tl"], "split keeps listed copies behind first")
st, d = call("POST", "/api/move", {"to": "Deck: Test", "moves": [{"id": sol["id"], "qty": 5}]}); ok(st == 400, "moving more than owned refused")
# decklist
deck = """Commander
1 Sol Ring (C21) 263
1x Counterspell
2 Lightning Bolt (M10) 146 *F*
1 Fire // Ice
1 Black Lotus
Maybeboard
1 Lightning Bolt
"""
st, d = call("POST", "/api/decklist/preview", {"text": deck, "to": "Deck: Test"})
L = {l["text"]: l for l in d["lines"]}
ok(d["to_exists"], "target exists")
ok(L["1 Sol Ring (C21) 263"]["already"] == 1 and L["1 Sol Ring (C21) 263"]["status"] == "ok", "sol ring already there")
ok(L["1x Counterspell"]["take"] == 1, "counterspell picked")
bl = L["2 Lightning Bolt (M10) 146 *F*"]; ok(bl["fin"] == "foil" and bl["cands"][0]["fin"] == "foil" and bl["take"] == 2, "foil preferred, 2 taken")
ok(L["1 Fire // Ice"]["status"] == "ok", "split card name")
ok(L["1 Black Lotus"]["status"] == "missing", "missing card")
ok(L["1 Lightning Bolt"]["status"] == "skipped", "maybeboard skipped")
ok("Commander" not in L, "header ignored")
moves = [{"id": c["id"], "qty": c["take"]} for l in d["lines"] for c in l["cands"] if c["take"]]
st, d2 = call("POST", "/api/move", {"to": "Deck: Test", "moves": moves, "source": "decklist", "note": "decklist"})
ok(st == 200 and d2["copies"] == 4, "decklist moved 4")
# sold + cap
sol_left = [r for r in cards() if r["id"] == sol["id"]][0]
st, d = call("PATCH", "/api/cards/%d" % sol["id"], {"sell": 9}); ok(d["sell"] == 1, "selling capped at quantity")
st, d = call("POST", "/api/cards/%d/sold" % sol["id"]); ok(d["qty"] == 0 and d["sell"] == 0, "sold drops both")
st, d = call("POST", "/api/cards/%d/sold" % sol["id"]); ok(st == 400, "can't sell from 0")
# queue
cs = find("Counterspell")[0]
st, d = call("POST", "/api/queue", {"card": cs["id"], "qty": 5}); ok(st == 400, "queue more than unlisted refused")
other = find("Sol Ring", "Box 2"); other = [r for r in other if r["qty"] == 1][0]
st, q = call("POST", "/api/queue", {"card": other["id"], "qty": 1, "price": "2.25", "cond": "Near Mint"}); ok(st == 200 and q["price"] == 2.25, "queue add")
st, d = call("POST", "/api/queue", {"card": other["id"], "qty": 1}); ok(st == 400, "can't queue same copy twice")
st, d = call("PATCH", "/api/queue/%d" % q["id"], {"note": "check corners"}); ok(d["note"] == "check corners", "queue edit")
st, d = call("POST", "/api/queue/%d/listed" % q["id"]); ok(d["card"]["sell"] == 1 and d["card"]["tp"] == 2.25 and d["card"]["tc"] == "Near Mint", "mark listed bumps selling and price")
ok(call("GET", "/api/queue")[1]["queue"] == [], "queue empty after listing")
# queue trimmed on sale
bolt_n = [r for r in find("Lightning Bolt") if r["qty"] - r["sell"] > 0][0]
st, q2 = call("POST", "/api/queue", {"card": bolt_n["id"], "qty": 1}); ok(st == 200, "queue bolt")
call("POST", "/api/cards/%d/sold" % bolt_n["id"])
ok(call("GET", "/api/queue")[1]["queue"] == [], "queue entry dropped after the only unlisted copy sold")
# autocomplete + prints
st, d = call("GET", "/api/scry/autocomplete?q=tho"); ok(st == 200 and "Thoughtseize" in d["names"], "autocomplete")
st, d = call("GET", "/api/scry/autocomplete?q=sol"); ok(d["names"][0] == "Sol Ring", "collection names first")
st, d = call("GET", "/api/scry/prints?name=Thoughtseize"); ok(st == 200 and len(d["prints"]) == 2 and d["prints"][1]["finishes"] == ["foil"], "prints")
# log
st, d = call("GET", "/api/log?limit=500"); kinds = {r["kind"] for r in d["rows"]}
ok({"bulk", "sale", "queue", "field"} <= kinds, "log has bulk/sale/queue entries: %s" % kinds)
st, d = call("GET", "/api/log?kind=field&field=loc"); ok(d["total"] >= 8, "location log entries %d" % d["total"])
# bulk queue
import time
call("POST", "/api/prices/refresh")
for _ in range(50):
    if not call("GET", "/api/prices/status")[1]["running"]: break
    time.sleep(0.1)
call("POST", "/api/queue/clear", {})
ok(call("GET", "/api/queue")[1]["queue"] == [], "queue cleared")
loc_rows = [r for r in cards() if r["loc"] == "Binder A"]
free = sum(r["qty"] - min(r["sell"], r["qty"]) for r in loc_rows)
st, d = call("POST", "/api/queue/bulk", {"loc": "Binder A", "qty": "all", "price": "market", "cond": "Near Mint"})
ok(st == 200 and d["copies"] == free, "bulk queue whole location: %s of %d" % (d, free))
q = call("GET", "/api/queue")[1]["queue"]
ok(all(x["cond"] == "Near Mint" for x in q) and any(x["price"] is not None for x in q), "market price + condition set")
st, d = call("POST", "/api/queue/bulk", {"loc": "Binder A"}); ok(d["copies"] == 0 and d["skipped"] == len(loc_rows), "nothing queued twice")
ids = [r["id"] for r in cards() if r["loc"] != "Binder A" and r["qty"] - min(r["sell"], r["qty"]) > 0][:2]
st, d = call("POST", "/api/queue/bulk", {"cards": ids, "qty": "1", "price": "none"}); ok(len(ids) == 2 and d["rows"] == 2 and d["copies"] == 2, "bulk queue selection, 1 each: %s" % d)
before = {r["id"]: r["sell"] for r in cards()}
n = sum(x["qty"] for x in call("GET", "/api/queue")[1]["queue"])
st, d = call("POST", "/api/queue/listed-all", {}); ok(d["done"] >= 2 and call("GET", "/api/queue")[1]["queue"] == [], "mark all listed")
ok(sum(r["sell"] for r in cards()) - sum(before.values()) == n, "selling rose by the queued copies (%d)" % n)
ok(all(r["sell"] <= r["qty"] for r in cards()), "selling never above quantity")
print("ALL PASS")
