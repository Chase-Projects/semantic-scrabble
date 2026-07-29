#!/usr/bin/env python3
"""Emit a sample of server.py's scoring decisions for the JS port to match.

Writes scoring/parity_sample.json; run scoring/test_parity.mjs to check it.
"""
import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import server  # noqa: E402  (loads the real table and blend)

random.seed(7)
OUT = ROOT / "scoring" / "parity_sample.json"

# Landmarks from the README, so a regression in calibration is obvious.
landmarks = [
    ("the", "boy"), ("green", "ideas"), ("cold", "turkey"), ("father", "son"),
    ("dog", "bark"), ("cat", "dog"), ("boy", "girl"), ("salt", "pepper"),
    ("thunder", "lightning"), ("habeas", "corpus"), ("man", "son"),
    ("cold", "colder"), ("dog", "dogs"), ("quartz", "banana"),
]

# The shipped build uses ENABLE alone as its dictionary. server.py also unions
# in /usr/share/dict/words, which is macOS-specific and full of proper nouns,
# so it cannot be the dictionary of record for a page anyone can load.
ENABLE = {w.strip().lower() for w in (ROOT / "data" / "enable1.txt").read_text().split()}
playable = [w for w in server.VOCAB if w in ENABLE]
pairs = [[a, b, server.score_pair(a, b)["points"]] for a, b in landmarks]

# Random pairs weighted toward the head of the vocabulary, where play happens.
for _ in range(2000):
    a = random.choice(playable[:8000])
    b = random.choice(playable[:8000])
    pairs.append([a, b, server.score_pair(a, b)["points"]])
# ...and some from the tail, to exercise sparse rows.
for _ in range(2000):
    a = random.choice(playable)
    b = random.choice(playable)
    pairs.append([a, b, server.score_pair(a, b)["points"]])

# Random pairs are almost all near-zero, which would test nothing, so draw the
# bulk of the sample from pairs that actually scored: walk real rows of the
# matrix and keep the entries above the shipping cutoff.
playable_set = set(playable)
for w in random.sample(playable[:20000], 1500):
    row = server.PPMI.getrow(server.WORD_ID[w])
    if row.nnz == 0:
        continue
    for j in random.sample(range(row.nnz), min(4, row.nnz)):
        other = server.VOCAB[row.indices[j]]
        if other in playable_set:
            pairs.append([w, other, server.score_pair(w, other)["points"]])

words = [[w, True] for w in random.sample(sorted(ENABLE), 500) if 2 <= len(w) <= 15]
words += [[w, False] for w in ["zzxq", "qqqq", "asdfgh", "notaword", "xyzzyx"]]

scorable = [[w, w in server.WORD_ID] for w in random.sample(playable, 300)]
scorable += [[w, False] for w in ["zzxq", "notaword"]]

# Restricted to playable words: the browser build drops proper nouns like
# "perun" and "farouk" from the explorer because you could never play them.
neighbors = {w: [n for n, _ in server.top_neighbors(w, 30) if n in ENABLE][:8]
             for w in ["cold", "dog", "thunder", "king", "coffee"]}

OUT.write_text(json.dumps(
    {"pairs": pairs, "words": words, "scorable": scorable, "neighbors": neighbors,
     "playable": sorted({w for p in pairs for w in p[:2]} & set(playable))}))
print(f"wrote {OUT.name}: {len(pairs)} pairs, {len(words)} dictionary probes")
