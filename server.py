#!/usr/bin/env python3
"""Scoring server for the semantic scrabble prototype.

Serves the static web UI plus a small JSON API over the PPMI table:
  GET  /api/valid?w=WORD          -> {valid, scorable}
  GET  /api/pair?a=W1&b=W2        -> {ppmi, points, tier}
  POST /api/pairs  [[a,b],...]    -> [{a, b, ppmi, points, tier}, ...]
  GET  /api/neighbors?w=WORD&k=15 -> {word, neighbors: [[word, points], ...]}
"""
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import numpy as np
from scipy import sparse

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
WEB = ROOT / "web"
PORT = 8642

POINTS_PER_PPMI = 12

print("loading PPMI table...")
PPMI = sparse.load_npz(DATA / "ppmi.npz")
VOCAB_COUNTS = json.loads((DATA / "vocab.json").read_text())
VOCAB = [w for w, _ in VOCAB_COUNTS]
WORD_ID = {w: i for i, w in enumerate(VOCAB)}

# Blend in USF free-association norms: corpus PMI measures *surprise*, so it
# undervalues common-with-common pairs a human finds obvious (boy+girl,
# dog+bark). The norms measure "first word that comes to mind" — exactly that
# region. Map forward strength onto the PPMI scale and take the elementwise
# max of the two signals.
ASSOC_SCALE = 6.5  # ppmi-equivalent = ASSOC_SCALE * sqrt(forward strength)
assoc_path = DATA / "assoc_pairs.json"
if assoc_path.exists():
    rows, cols, vals = [], [], []
    for a, b, fsg in json.loads(assoc_path.read_text()):
        ia, ib = WORD_ID.get(a), WORD_ID.get(b)
        if ia is None or ib is None:
            continue
        v = ASSOC_SCALE * fsg ** 0.5
        rows += [ia, ib]
        cols += [ib, ia]
        vals += [v, v]
    A = sparse.csr_matrix(
        (np.array(vals, dtype=np.float32), (rows, cols)), shape=PPMI.shape
    )
    PPMI = PPMI.maximum(A)
    print(f"blended {len(vals)//2:,} association-norm pairs")

DICT = set()
for path in ["/usr/share/dict/words", DATA / "enable1.txt"]:
    with open(path) as f:
        for line in f:
            w = line.strip().lower()
            if len(w) >= 2 or w in ("a", "i"):
                DICT.add(w)
print(f"vocab {len(VOCAB):,}, dictionary {len(DICT):,}, nnz {PPMI.nnz:,}")


def morphological_kin(a, b):
    """cold/colder, dog/dogs: prefix-related words score nothing."""
    if a == b:
        return True
    short, long_ = (a, b) if len(a) <= len(b) else (b, a)
    return len(short) >= 3 and long_.startswith(short)


def pair_ppmi(a, b):
    if morphological_kin(a, b):
        return 0.0
    ia, ib = WORD_ID.get(a), WORD_ID.get(b)
    if ia is None or ib is None:
        return 0.0
    return float(PPMI[ia, ib])


def tier(points):
    if points <= 0:
        return "no link"
    if points < 15:
        return "faint"
    if points < 35:
        return "link"
    if points < 65:
        return "strong"
    return "brilliant"


def score_pair(a, b):
    a, b = a.lower().strip(), b.lower().strip()
    ppmi = pair_ppmi(a, b)
    points = int(round(ppmi * POINTS_PER_PPMI))
    return {"a": a, "b": b, "ppmi": round(ppmi, 3), "points": points, "tier": tier(points)}


def top_neighbors(w, k):
    i = WORD_ID.get(w)
    if i is None:
        return []
    row = PPMI.getrow(i)
    if row.nnz == 0:
        return []
    order = np.argsort(row.data)[::-1]
    out = []
    for j in order:
        other = VOCAB[row.indices[j]]
        if morphological_kin(w, other):
            continue
        if any(morphological_kin(other, kept) for kept, _ in out):
            continue
        out.append([other, int(round(float(row.data[j]) * POINTS_PER_PPMI))])
        if len(out) >= k:
            break
    return out


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def send_json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urlparse(self.path)
        q = parse_qs(url.query)
        if url.path == "/api/valid":
            w = q.get("w", [""])[0].lower().strip()
            self.send_json({"valid": w in DICT, "scorable": w in WORD_ID})
        elif url.path == "/api/pair":
            a = q.get("a", [""])[0]
            b = q.get("b", [""])[0]
            self.send_json(score_pair(a, b))
        elif url.path == "/api/neighbors":
            w = q.get("w", [""])[0].lower().strip()
            k = int(q.get("k", ["15"])[0])
            self.send_json({"word": w, "neighbors": top_neighbors(w, k)})
        elif url.path.startswith("/api/"):
            self.send_json({"error": "unknown endpoint"}, 404)
        else:
            super().do_GET()

    def do_POST(self):
        if self.path != "/api/pairs":
            self.send_json({"error": "unknown endpoint"}, 404)
            return
        length = int(self.headers.get("Content-Length", 0))
        pairs = json.loads(self.rfile.read(length))
        self.send_json([score_pair(a, b) for a, b in pairs])


if __name__ == "__main__":
    handler = partial(Handler, directory=str(WEB))
    print(f"serving on http://localhost:{PORT}")
    ThreadingHTTPServer(("127.0.0.1", PORT), handler).serve_forever()
