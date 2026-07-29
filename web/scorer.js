// Client-side port of server.py's scoring API. Same numbers, no server:
// the packed table from scoring/build_web_bundle.py is inflated here and
// queried directly, so the game runs on a static host.

const POINTS_PER_PPMI = 12;

let words = [];          // scorable vocabulary, matrix id order
let wordId = new Map();
let rowStart = null;     // Int32Array(n+1) into the symmetric CSR
let colIdx = null;       // Int32Array(2*nnz), ascending within each row
let colScore = null;     // Uint8Array(2*nnz), quantized ppmi
let scoreScale = 20;
let dictByLen = [];      // length -> concatenated sorted words, binary searched

export function isReady() { return rowStart !== null; }

async function inflate(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const stream = res.body.pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function load(base = 'data/') {
  const [scoreBytes, dictBytes] = await Promise.all([
    inflate(base + 'scores.bin.gz'),
    inflate(base + 'words.txt.gz'),
  ]);
  init(scoreBytes, new TextDecoder().decode(dictBytes));
}

/** Load from already-inflated bytes (used by the parity test under node). */
export function init(scoreBytes, dictText) {
  parseScores(scoreBytes);
  parseDictionary(dictText);
}

// ---------- bundle parsing ----------

function parseScores(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (String.fromCharCode(...buf.subarray(0, 4)) !== 'SSB1')
    throw new Error('scores.bin: bad magic');
  const n = dv.getUint32(4, true), nnz = dv.getUint32(8, true);
  scoreScale = buf[12];

  let p = 16;
  const readVarints = (count, out) => {
    for (let k = 0; k < count; k++) {
      let v = 0, shift = 0, b;
      do { b = buf[p++]; v |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80);
      out[k] = v;
    }
  };
  const rowCount = new Int32Array(n);
  readVarints(n, rowCount);
  const deltas = new Int32Array(nnz);
  readVarints(nnz, deltas);
  const scores = buf.subarray(p, p + nnz);
  p += nnz;

  const wordBytes = dv.getUint32(p, true);
  p += 4;
  words = new TextDecoder().decode(buf.subarray(p, p + wordBytes)).split('\n');
  wordId = new Map(words.map((w, i) => [w, i]));

  // The file stores each pair once (i<j). Lookups and the explorer both want
  // to walk either endpoint's row, so mirror it into a symmetric CSR: count
  // degrees, prefix-sum, then scatter each pair into both rows.
  const degree = new Int32Array(n);
  {
    let e = 0;
    for (let i = 0; i < n; i++) {
      let j = i;
      for (let k = 0; k < rowCount[i]; k++, e++) {
        j += deltas[e] + 1;
        degree[i]++; degree[j]++;
      }
    }
  }
  rowStart = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) rowStart[i + 1] = rowStart[i] + degree[i];
  const cursor = rowStart.slice(0, n);
  colIdx = new Int32Array(2 * nnz);
  colScore = new Uint8Array(2 * nnz);
  {
    let e = 0;
    for (let i = 0; i < n; i++) {
      let j = i;
      for (let k = 0; k < rowCount[i]; k++, e++) {
        j += deltas[e] + 1;
        const s = scores[e];
        colIdx[cursor[i]] = j; colScore[cursor[i]++] = s;
        colIdx[cursor[j]] = i; colScore[cursor[j]++] = s;
      }
    }
  }
  // Row i received its j>i entries in ascending order, but the mirrored j<i
  // entries landed interleaved, so each row needs one sort for binary search.
  for (let i = 0; i < n; i++) sortRow(rowStart[i], rowStart[i + 1]);
}

function sortRow(lo, hi) {
  // Insertion sort on (colIdx, colScore) together. Rows arrive nearly sorted
  // (one ascending run of mirrored entries followed by one of native ones),
  // which is the case this handles in close to linear time.
  for (let a = lo + 1; a < hi; a++) {
    const c = colIdx[a], s = colScore[a];
    let b = a - 1;
    while (b >= lo && colIdx[b] > c) { colIdx[b + 1] = colIdx[b]; colScore[b + 1] = colScore[b]; b--; }
    colIdx[b + 1] = c; colScore[b + 1] = s;
  }
}

function parseDictionary(text) {
  dictByLen = [];
  for (const w of text.split('\n')) {
    if (!w) continue;
    (dictByLen[w.length] ||= []).push(w);
  }
  // Kept as one fixed-width string per length instead of a 170k-entry Set:
  // same lookups, a fraction of the memory.
  dictByLen = dictByLen.map(list => (list ? list.join('') : null));
}

export function isWord(w) {
  const blob = dictByLen[w.length];
  if (!blob) return false;
  const len = w.length;
  let lo = 0, hi = blob.length / len - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cur = blob.substr(mid * len, len);
    if (cur === w) return true;
    if (cur < w) lo = mid + 1; else hi = mid - 1;
  }
  return false;
}

export function isScorable(w) { return wordId.has(w); }

/**
 * Every legal two-letter word. Enforcing sideways words makes these the
 * currency of tight play, and the game is meant to reward association rather
 * than a memorised list, so the page just shows them.
 */
export function twoLetterWords() {
  const blob = dictByLen[2] || '';
  return Array.from({ length: blob.length / 2 }, (_, i) => blob.substr(i * 2, 2));
}

// ---------- scoring (mirrors server.py) ----------

function morphologicalKin(a, b) {
  if (a === b) return true;
  const [short, long_] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 3 && long_.startsWith(short);
}

function rawScore(ia, ib) {
  const lo = Math.min(ia, ib), hi = Math.max(ia, ib);
  let a = rowStart[lo], b = rowStart[lo + 1] - 1;
  while (a <= b) {
    const mid = (a + b) >> 1;
    if (colIdx[mid] === hi) return colScore[mid];
    if (colIdx[mid] < hi) a = mid + 1; else b = mid - 1;
  }
  return 0;
}

function ppmi(a, b) {
  if (morphologicalKin(a, b)) return 0;
  const ia = wordId.get(a), ib = wordId.get(b);
  if (ia === undefined || ib === undefined) return 0;
  return rawScore(ia, ib) / scoreScale;
}

export function tier(points) {
  if (points <= 0) return 'no link';
  if (points < 15) return 'faint';
  if (points < 35) return 'link';
  if (points < 65) return 'strong';
  return 'brilliant';
}

export function scorePair(a, b) {
  a = a.toLowerCase().trim();
  b = b.toLowerCase().trim();
  const p = ppmi(a, b);
  const points = Math.round(p * POINTS_PER_PPMI);
  return { a, b, ppmi: Math.round(p * 1000) / 1000, points, tier: tier(points) };
}

/**
 * Top associations for a word. `maxLen` exists because the corpus is
 * Wikipedia: the strongest partners for an ordinary word are often long and
 * unplayable — the Latin binomial of an animal, say — which is interesting but
 * useless when you are holding seven tiles.
 */
export function topNeighbors(w, k = 15, maxLen = Infinity) {
  const i = wordId.get(w);
  if (i === undefined) return [];
  const lo = rowStart[i], hi = rowStart[i + 1];
  const order = [];
  for (let e = lo; e < hi; e++) order.push(e);
  order.sort((x, y) => colScore[y] - colScore[x]);
  const out = [];
  for (const e of order) {
    const other = words[colIdx[e]];
    if (other.length > maxLen) continue;
    if (morphologicalKin(w, other)) continue;
    if (out.some(([kept]) => morphologicalKin(other, kept))) continue;
    out.push([other, Math.round((colScore[e] / scoreScale) * POINTS_PER_PPMI)]);
    if (out.length >= k) break;
  }
  return out;
}
