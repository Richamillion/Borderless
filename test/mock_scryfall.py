# Stand-in for api.scryfall.com and cards.scryfall.io, for testing only.
import json, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
PORT = int(sys.argv[1])
JPEG = bytes.fromhex("ffd8ffe000104a46494600010100000100010000ffd9")
def card(i, name="Card", s="mkm", n="1"):
    return {"id": i, "name": name, "set": s, "collector_number": n, "prices": {"usd": "1.50", "usd_foil": "4.00", "usd_etched": None},
            "image_uris": {"small": "http://127.0.0.1:%d/img/s/%s.jpg" % (PORT, i), "normal": "http://127.0.0.1:%d/img/n/%s.jpg" % (PORT, i)},
            "scryfall_uri": "https://scryfall.com/card/x/1"}
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        b = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        data, nf = [], []
        for ident in b["identifiers"]:
            if "id" in ident: data.append(card(ident["id"]))
            elif ident.get("set") == "zzz": nf.append(ident)
            else: nf.append(ident)
        out = json.dumps({"data": data, "not_found": nf}).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(out))); self.end_headers(); self.wfile.write(out)
    def do_GET(self):
        if self.path.startswith("/img/"):
            self.send_response(200); self.send_header("Content-Length", str(len(JPEG))); self.end_headers(); self.wfile.write(JPEG); return
        i = self.path.rsplit("/", 1)[-1]
        out = json.dumps(card(i)).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(out))); self.end_headers(); self.wfile.write(out)
ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
