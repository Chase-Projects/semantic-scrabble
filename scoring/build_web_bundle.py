#!/usr/bin/env python3
"""Precompute the client-side scoring bundle for the static web build.

server.py holds a 27MB scipy matrix in memory and answers /api/* calls. A page
on a static host has no server, so the same table has to ship to the browser.
This writes a pruned, packed version of exactly what the server computes
(PPMI blended with the USF norms) into two files under web/data/:

  scores.bin.gz   packed upper-triangular pair table (see FORMAT below)
  words.txt.gz    ENABLE word list, sorted, for placement validity

Run after build_ppmi.py:

    python3 scoring/build_web_bundle.py

FORMAT (scores.bin, little-endian):
    magic   "SSB1"
    u32     n_words            number of scorable words
    u32     nnz                number of stored pairs (i<j only)
    u8      score_scale        stored_score = round(ppmi * scale)
    u8[3]   padding
    varint  row_count[n_words] pairs stored per row i
    varint  col_delta[nnz]     j deltas: first in row is j-i-1, then j-prev-1
    u8      score[nnz]         quantized ppmi, clipped to 255

The word list itself is a newline-joined string appended last, preceded by a
u32 byte length, in the same id order the matrix uses.
"""
import gzip
import json
import struct
import sys
from pathlib import Path

import numpy as np
from scipy import sparse

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT = ROOT / "web" / "data"

# Must match server.py, which these files replace.
POINTS_PER_PPMI = 12
ASSOC_SCALE = 6.5

# Pairs below this many points are worth less than a placed tile and are the
# bulk of the table, so dropping them is the only lever that meaningfully
# shrinks the download. (Trimming the vocabulary instead was measured and
# barely helps: 41k words -> 15k cuts only 20% of pairs, because the mass is
# in common-with-common pairs, not rare ones. So coverage stays full.)
MIN_POINTS = 8
SCORE_SCALE = 20  # ppmi resolution 0.05 -> 0.6 points; max representable 12.75


def varint(vals):
    """Pack a sequence of non-negative ints LEB128-style."""
    out = bytearray()
    for v in vals:
        while v >= 0x80:
            out.append((v & 0x7F) | 0x80)
            v >>= 7
        out.append(v)
    return bytes(out)


def main():
    print("loading PPMI table...")
    ppmi = sparse.load_npz(DATA / "ppmi.npz")
    vocab_counts = json.loads((DATA / "vocab.json").read_text())
    vocab = [w for w, _ in vocab_counts]
    word_id = {w: i for i, w in enumerate(vocab)}

    # Same USF blend the server does at startup, baked in here instead.
    assoc_path = DATA / "assoc_pairs.json"
    if assoc_path.exists():
        rows, cols, vals = [], [], []
        for a, b, fsg in json.loads(assoc_path.read_text()):
            ia, ib = word_id.get(a), word_id.get(b)
            if ia is None or ib is None:
                continue
            v = ASSOC_SCALE * fsg ** 0.5
            rows += [ia, ib]
            cols += [ib, ia]
            vals += [v, v]
        blend = sparse.csr_matrix(
            (np.array(vals, dtype=np.float32), (rows, cols)), shape=ppmi.shape
        )
        ppmi = ppmi.maximum(blend)
        print(f"blended {len(vals) // 2:,} association-norm pairs")

    # Only words that can actually be played need to be scorable.
    enable = {w.strip().lower() for w in (DATA / "enable1.txt").read_text().split()}
    supp = DATA / "supplement.txt"
    if supp.exists():
        extra = {ln.strip().lower() for ln in supp.read_text().splitlines()
                 if ln.strip() and not ln.startswith("#")}
        print(f"supplement: +{len(extra - enable)} words ENABLE lacks")
        enable |= extra
    keep_ids = [i for i, w in enumerate(vocab) if w in enable]
    words = [vocab[i] for i in keep_ids]
    print(f"scorable vocab {len(words):,} of {len(vocab):,} (playable words only)")

    m = ppmi.tocsr()[keep_ids, :][:, keep_ids].tocoo()

    # Upper triangle only; the table is symmetric and lookup sorts its inputs.
    # Threshold on the rounded point value the player actually sees, not on raw
    # ppmi, so the cutoff lands exactly between "scores 7" and "scores 8"
    # instead of splitting pairs that both display as 8.
    mask = (m.row < m.col) & (np.round(m.data * POINTS_PER_PPMI) >= MIN_POINTS)
    r, c, d = m.row[mask], m.col[mask], m.data[mask]
    order = np.lexsort((c, r))
    r, c, d = r[order], c[order], d[order]
    n, nnz = len(words), len(r)
    print(f"kept {nnz:,} pairs at >={MIN_POINTS} points")

    row_counts = np.bincount(r, minlength=n)

    # Column deltas, per row. Gaps are stored minus one since within a row the
    # columns strictly increase and the first is always > i.
    deltas = np.empty(nnz, dtype=np.int64)
    starts = np.concatenate(([0], np.cumsum(row_counts)))
    for i in range(n):
        a, b = starts[i], starts[i + 1]
        if a == b:
            continue
        deltas[a] = c[a] - i - 1
        if b - a > 1:
            deltas[a + 1:b] = np.diff(c[a:b]) - 1
    if (deltas < 0).any():
        sys.exit("internal error: negative column delta")

    scores = np.clip(np.round(d * SCORE_SCALE), 1, 255).astype(np.uint8)
    clipped = int((np.round(d * SCORE_SCALE) > 255).sum())
    if clipped:
        print(f"note: {clipped} pair(s) clipped at the u8 ceiling")

    wordblob = "\n".join(words).encode()
    blob = b"".join([
        b"SSB1",
        struct.pack("<IIB3x", n, nnz, SCORE_SCALE),
        varint(row_counts.tolist()),
        varint(deltas.tolist()),
        scores.tobytes(),
        struct.pack("<I", len(wordblob)),
        wordblob,
    ])

    # Compressed here rather than left to the host: a static host may well
    # serve a .bin as octet-stream with no compression at all, and that is the
    # difference between a 2MB download and a 4MB one. The client inflates it
    # with DecompressionStream.
    dictionary = "\n".join(sorted(w for w in enable if 2 <= len(w) <= 15))
    OUT.mkdir(parents=True, exist_ok=True)
    for name, raw in (("scores.bin.gz", blob), ("words.txt.gz", dictionary.encode())):
        packed = gzip.compress(raw, 9)
        (OUT / name).write_bytes(packed)
        print(f"{name}: {len(raw) / 1e6:.2f} MB raw -> {len(packed) / 1e6:.2f} MB shipped")


if __name__ == "__main__":
    main()
