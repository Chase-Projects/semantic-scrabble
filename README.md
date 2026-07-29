# Semantic Scrabble

A Scrabble variant where tiles have no letter values and points come from
**meaning**: a word scores for how strongly it associates with every word it
touches. CAT beside DOG is worth a great deal; CAT beside PYLON is worth
almost nothing.

Association is measured with smoothed PPMI — how much more often two words
occur together than chance would predict — over a Wikipedia corpus, blended
with human free-association norms. That combination rewards idioms and
apt-but-unusual pairs (cold+turkey, thunder+lightning) and automatically
neutralises function words, so "the" scores nothing with anything and works as
a pure glue tile.

The game runs entirely in the browser. `web/` is a self-contained static site.

## Play

Open `web/index.html` through any static server:

```bash
python3 -m http.server 8643 --directory web
```

Two-player hotseat or solo against your own best score. Click a cell, type
letters, press Enter. Click the anchor cell again to switch across/down.

## Rules

- 15×15 board, standard Scrabble tile distribution, no blanks, no letter values
- **Scoring**: 1 per tile placed, plus association points for every play the
  new word touches, plus half that for the plays *those* touch
- **Placement follows Scrabble**: every string your tiles form, across and
  down, must be a real word. Playing alongside an existing word is allowed and
  scores — but only when the sideways strings are words, which is what stops
  packing words together from being free
- **One exception — end to end**: words meeting in the same line just abut.
  Play MAN straight after ISLE and ISLEMAN need not be a word; the two become
  neighbours instead
- A word touching nothing at all may be played **anywhere** on the board
- Sideways words of 3+ letters join the scoring graph as plays in their own
  right; two-letter incidentals (OD, TO) are legal but silent
- Morphologically related pairs (cold/colder, dog/dogs) score 0
- Swap tiles or pass, costing the turn

Because sideways strings must be words, the two-letter list becomes the
currency of tight play — so the page just shows it. The game is meant to
reward association, not memorisation.

## Dictionary

ENABLE (public domain, 172k words), plus `data/supplement.txt`. ENABLE dates
from 1997 and turns out to be a clean subset of the modern tournament
two-letter list — it has 96 of the 107 and none that are not on it — so the
supplement adds the missing eleven (QI, ZA, OK, EW, …). The proprietary
tournament lists (NASPA's NWL, Collins' CSW) cannot be redistributed; add
words to the supplement to track a newer list.

## Scoring data

The shipped table lives in `web/data/` and is built from the corpus pipeline:

```bash
python3 scoring/clean_wiki.py data/enwik9 data/fil9      # 124M tokens
python3 scoring/build_ppmi.py --corpus data/fil9 --min-word-count 30 \
    --min-pair-weight 3 --max-vocab 60000
python3 scoring/build_web_bundle.py                       # -> web/data/
```

`build_ppmi.py` uses a symmetric ±4 window with 1/distance weighting,
context-distribution smoothing α=0.75, PMI averaged over both directions so
score(a,b) == score(b,a), and a count/(count+3) damper that suppresses one-off
co-occurrence noise.

The **USF Free Association Norms** (63k pairs from "first word that comes to
mind" experiments) are blended in at 6.5·√(forward strength), taking the
elementwise max with the corpus signal. Corpus PMI measures surprise, so on its
own it undervalues common-with-common pairs a human finds obvious — boy+girl,
dog+bark — which is exactly the region the norms cover.

`build_web_bundle.py` packs the result for the browser: playable vocabulary
only (41.6k words), pairs worth 8+ points, quantised to a byte, column indices
delta-encoded as varints, gzipped to **2.5 MB**. Trimming the vocabulary
instead was measured and barely helps — 41k words down to 15k cuts only 20% of
pairs, because the mass is in common-with-common pairs — so coverage stays
full. The client inflates it with `DecompressionStream` and rebuilds a
symmetric CSR in typed arrays.

Reference points at 12 points/PPMI: the+boy 8, green+ideas 12 (faint),
cold+turkey 34, father+son 33 (link), dog+bark 59, cat+dog 64 (strong),
boy+girl 67, salt+pepper 65, thunder+lightning 70 (brilliant).

The **scorer explorer** in the sidebar queries the table directly — top
associations for any word, and any pair's score. It hides words longer than a
rack by default, since Wikipedia's strongest partners for an ordinary word are
often long and unplayable.

## Tests

```bash
node scoring/test_rules.mjs                               # placement rules
python3 scoring/test_parity.py && node scoring/test_parity.mjs   # scorer parity
```

`test_parity` checks the browser scorer against `server.py`, the original
reference implementation, which still runs the same table under Python.

## Deploying

`.github/workflows/pages.yml` publishes `web/` on every push to main. Set
Settings → Pages → Source to "GitHub Actions" once.
