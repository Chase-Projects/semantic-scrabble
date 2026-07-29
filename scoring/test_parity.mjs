// Parity check: the browser scorer must reproduce server.py's numbers.
// Reads the sample emitted by test_parity.py and re-scores it in JS.
//
//   python3 scoring/test_parity.py && node scoring/test_parity.mjs
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { init, scorePair, isWord, isScorable, topNeighbors } from '../web/scorer.js';

const root = fileURLToPath(new URL('..', import.meta.url));
init(
  new Uint8Array(gunzipSync(readFileSync(root + 'web/data/scores.bin.gz'))),
  gunzipSync(readFileSync(root + 'web/data/words.txt.gz')).toString(),
);

const sample = JSON.parse(readFileSync(root + 'scoring/parity_sample.json', 'utf8'));
const playable = new Set(sample.playable);
const MIN_POINTS = 8;
let fails = 0, worst = 0, pruned = 0, unplayable = 0, checked = 0;

for (const [a, b, expected] of sample.pairs) {
  const got = scorePair(a, b).points;
  // Two differences from the server are deliberate, not drift:
  //   - pairs under MIN_POINTS are pruned from the bundle to halve its size
  //   - words absent from ENABLE (habeas, proper nouns) are unplayable, so
  //     they are not in the shipped vocabulary at all
  if (!playable.has(a) || !playable.has(b)) { unplayable++; continue; }
  if (expected < MIN_POINTS) {
    if (got !== 0 && got !== expected) fails++;
    pruned++;
    continue;
  }
  checked++;
  // ppmi is quantized to 1/20, so a point may drift by <=1 by design.
  const drift = Math.abs(got - expected);
  worst = Math.max(worst, drift);
  if (drift > 1) {
    if (fails++ < 10) console.log(`  MISMATCH ${a}+${b}: server ${expected}, js ${got}`);
  }
}
console.log(`pairs: ${checked - fails}/${checked} match (worst drift ${worst}); ` +
            `${pruned} below the ${MIN_POINTS}-point cutoff, ${unplayable} unplayable — both skipped`);

let dictFails = 0;
for (const [w, expected] of sample.words) {
  if (isWord(w) !== expected) {
    if (dictFails++ < 10) console.log(`  DICT ${w}: expected ${expected}, got ${!expected}`);
  }
}
console.log(`dictionary: ${sample.words.length - dictFails}/${sample.words.length} agree`);

let vocabFails = 0;
for (const [w, expected] of sample.scorable) {
  if (isScorable(w) !== expected) vocabFails++;
}
console.log(`scorable flags: ${sample.scorable.length - vocabFails}/${sample.scorable.length} agree`);

for (const [w, expected] of Object.entries(sample.neighbors)) {
  const got = topNeighbors(w, 8).map(([n]) => n);
  const overlap = got.filter(n => expected.includes(n)).length;
  console.log(`  ${w}: ${overlap}/${expected.length} of server's top neighbours — js ${got.join(' ')}`);
}

const total = fails + dictFails + vocabFails;
console.log(total ? `FAIL (${total} disagreements)` : 'PASS');
process.exit(total ? 1 : 0);
