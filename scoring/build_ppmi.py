#!/usr/bin/env python3
"""Build a smoothed, symmetric PPMI association table from a plain-text corpus.

Usage:
  python3 scoring/build_ppmi.py                      # text8 defaults
  python3 scoring/build_ppmi.py --corpus data/fil9 --min-word-count 30 \
      --min-pair-weight 3 --max-vocab 60000

Outputs (into data/):
  vocab.json  - [[word, corpus_count], ...] index = word id
  ppmi.npz    - scipy CSR matrix (float32), symmetric scores
  meta.json   - build parameters

Design decisions (from the game design discussions):
  - symmetric window, +/-4 words, 1/distance weighting (order-agnostic)
  - context distribution smoothing alpha = 0.75, and the PMI of each pair is
    the mean of both directions so score(a,b) == score(b,a) exactly
  - confidence damper count/(count+k): one-off co-occurrences of two rare
    words no longer produce huge scores (the "matti" problem)
  - minimum weighted pair count (hapax-noise guard)
  - vocabulary = top corpus words intersected with word lists (ENABLE for
    inflected forms + system dict for proper nouns)
"""
import argparse
import json
import time
from collections import Counter
from pathlib import Path

import numpy as np
from scipy import sparse

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"

WINDOW = 4
ALPHA = 0.75
CONF_K = 3.0
DICT_PATHS = ["/usr/share/dict/words", str(DATA / "enable1.txt")]


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def iter_token_blocks(path, chunk_bytes=64 << 20):
    """Stream the corpus as blocks of tokens without holding it all in RAM."""
    leftover = ""
    with open(path) as f:
        while True:
            chunk = f.read(chunk_bytes)
            if not chunk:
                break
            chunk = leftover + chunk
            cut = chunk.rfind(" ")
            if cut < 0:
                leftover = chunk
                continue
            leftover = chunk[cut + 1:]
            yield chunk[:cut].split()
    if leftover:
        yield leftover.split()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", default=str(DATA / "text8"))
    ap.add_argument("--min-word-count", type=int, default=10)
    ap.add_argument("--min-pair-weight", type=float, default=2.0)
    ap.add_argument("--max-vocab", type=int, default=50_000)
    args = ap.parse_args()

    log(f"pass 1: unigram counts over {args.corpus}...")
    counts = Counter()
    total_tokens = 0
    for block in iter_token_blocks(args.corpus):
        counts.update(block)
        total_tokens += len(block)
    log(f"{total_tokens:,} tokens, {len(counts):,} distinct")

    log("loading word lists...")
    dict_words = set()
    for path in DICT_PATHS:
        with open(path) as f:
            for line in f:
                dict_words.add(line.strip().lower())

    keep = [
        (w, c)
        for w, c in counts.most_common()
        if c >= args.min_word_count
        and w in dict_words
        and (len(w) >= 2 or w in ("a", "i"))
    ]
    keep = keep[: args.max_vocab]
    vocab = [w for w, _ in keep]
    vocab_id = {w: i for i, w in enumerate(vocab)}
    V = len(vocab)
    del counts
    log(f"vocab size {V:,}")

    log("pass 2: co-occurrence counts...")
    X = None
    tail = np.empty(0, dtype=np.int64)
    done = 0
    for block in iter_token_blocks(args.corpus):
        ids = np.fromiter(
            (vocab_id.get(w, -1) for w in block), dtype=np.int64, count=len(block)
        )
        ids = np.concatenate([tail, ids])
        key_chunks, weight_chunks = [], []
        for d in range(1, WINDOW + 1):
            a, b = ids[:-d], ids[d:]
            valid = (a >= 0) & (b >= 0)
            keys = a[valid] * V + b[valid]
            uk, cnt = np.unique(keys, return_counts=True)
            key_chunks.append(uk)
            weight_chunks.append(cnt.astype(np.float32) / d)
        all_keys = np.concatenate(key_chunks)
        all_w = np.concatenate(weight_chunks)
        Xb = sparse.csr_matrix(
            (all_w, ((all_keys // V).astype(np.int32), (all_keys % V).astype(np.int32))),
            shape=(V, V),
            dtype=np.float32,
        )
        X = Xb if X is None else X + Xb
        tail = ids[-WINDOW:]
        done += len(block)
        log(f"  {done:,}/{total_tokens:,} tokens, {X.nnz:,} forward pairs")

    X = X + X.T  # symmetrize counts: order-agnostic by design
    log(f"symmetric matrix: {X.nnz:,} nonzeros")

    X.data[X.data < args.min_pair_weight] = 0.0
    X.eliminate_zeros()
    log(f"after min-weight threshold: {X.nnz:,} nonzeros")

    log("computing smoothed symmetric PPMI...")
    row_sums = np.asarray(X.sum(axis=1)).ravel().astype(np.float64)
    ctx = np.asarray(X.sum(axis=0)).ravel().astype(np.float64) ** ALPHA
    ctx /= ctx.sum()
    lr = np.log(np.maximum(row_sums, 1e-12))
    lc = np.log(np.maximum(ctx, 1e-300))

    coo = X.tocoo()
    data = coo.data.astype(np.float64)
    # mean of both smoothed PMI directions -> exactly symmetric
    pmi = np.log(data) - 0.5 * (lr[coo.row] + lr[coo.col] + lc[coo.row] + lc[coo.col])
    conf = data / (data + CONF_K)
    vals = np.maximum(pmi, 0.0) * conf
    P = sparse.csr_matrix(
        (vals.astype(np.float32), (coo.row, coo.col)), shape=(V, V)
    )
    P.eliminate_zeros()
    log(f"PPMI matrix: {P.nnz:,} nonzeros")

    sparse.save_npz(DATA / "ppmi.npz", P)
    (DATA / "vocab.json").write_text(json.dumps(keep))
    (DATA / "meta.json").write_text(
        json.dumps(
            {
                "corpus": args.corpus,
                "tokens": total_tokens,
                "window": WINDOW,
                "alpha": ALPHA,
                "conf_k": CONF_K,
                "min_word_count": args.min_word_count,
                "min_pair_weight": args.min_pair_weight,
                "vocab_size": V,
                "nnz": int(P.nnz),
            }
        )
    )
    log("done")


if __name__ == "__main__":
    main()
