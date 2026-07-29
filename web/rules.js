// Board geometry and placement rules, kept free of the DOM so they can be
// tested directly (see scoring/test_rules.mjs).
//
// Every function that needs to know what is on the board takes a `letterAt`
// accessor: index -> letter string, or null for an empty cell.

export const SIZE = 15;
export const row = i => Math.floor(i / SIZE);
export const col = i => i % SIZE;

const strideOf = dir => (dir === 'H' ? 1 : SIZE);
const sameLine = (dir, a, b) => (dir === 'H' ? row(a) === row(b) : col(a) === col(b));

/**
 * The run the played tiles sit in, read along `dir`.
 *
 * `cells` is the whole contiguous string including any existing tiles the play
 * runs into. `trimmed` is just the span from the first new tile to the last,
 * which is what makes a flush placement work: play MAN straight after ISLE and
 * ISLEMAN need not be a word — MAN stands as its own play and the two become
 * neighbours. Returns null if the new tiles do not form one unbroken line.
 */
export function mainRun(letterAt, placed, dir) {
  if (!placed.length) return null;
  const stride = strideOf(dir);
  const filled = i => i >= 0 && i < SIZE * SIZE && letterAt(i) != null;

  let a = placed[0];
  while (a - stride >= 0 && sameLine(dir, a, a - stride) && filled(a - stride)) a -= stride;

  const cells = [];
  for (let i = a; i < SIZE * SIZE && sameLine(dir, a, i) && filled(i); i += stride) cells.push(i);

  if (!placed.every(p => cells.includes(p))) return null;   // gap between tiles
  const first = cells.indexOf(placed[0]);
  const last = cells.indexOf(placed[placed.length - 1]);
  return { cells, trimmed: cells.slice(first, last + 1) };
}

/**
 * Every contiguous string a newly placed tile forms across the grain.
 *
 * These are the words you answer for when you play alongside something. HOT
 * with DOG offset one to the right beneath it forms OD and TO down the
 * columns; both are words, so the placement stands.
 */
export function crossRuns(letterAt, placed, dir) {
  const stride = strideOf(dir === 'H' ? 'V' : 'H');
  const cross = dir === 'H' ? 'V' : 'H';
  const filled = i => i >= 0 && i < SIZE * SIZE && letterAt(i) != null;
  const seen = new Set(), runs = [];

  for (const idx of placed) {
    let a = idx;
    while (a - stride >= 0 && sameLine(cross, a, a - stride) && filled(a - stride)) a -= stride;
    if (seen.has(a)) continue;
    seen.add(a);
    const cells = [];
    for (let i = a; i < SIZE * SIZE && sameLine(cross, a, i) && filled(i); i += stride) cells.push(i);
    if (cells.length >= 2) runs.push({ cells, word: cells.map(letterAt).join('') });
  }
  return runs;
}

/**
 * Two plays are linked if they touch at all — crossing, end to end, or side by
 * side. Side contact stays a link because the association between neighbouring
 * words is the whole game; what keeps it from being free is that a placement
 * has to form real words in both directions.
 */
export function linked(a, b) {
  const bs = new Set(b.cells);
  for (const c of a.cells) {
    if (bs.has(c)) return true;
    if (col(c) > 0 && bs.has(c - 1)) return true;
    if (col(c) < SIZE - 1 && bs.has(c + 1)) return true;
    if (bs.has(c - SIZE) || bs.has(c + SIZE)) return true;
  }
  return false;
}

/**
 * Resolve a set of placed tiles into the play they declare, or an error.
 * `isWord` is the dictionary check.
 */
export function resolve(letterAt, placed, dir, isWord) {
  if (!placed.length) return { err: 'type some letters first' };
  const r = mainRun(letterAt, placed, dir);
  if (!r) return { err: 'letters must form one line' };
  if (r.cells.length < 2) return { err: 'words need at least 2 letters' };

  let main = null;
  const full = r.cells.map(letterAt).join('');
  if (isWord(full)) {
    main = { cells: r.cells, word: full, flush: false };
  } else if (r.trimmed.length < r.cells.length && r.trimmed.length >= 2) {
    const w2 = r.trimmed.map(letterAt).join('');
    if (isWord(w2)) main = { cells: r.trimmed, word: w2, flush: true };
  }
  if (!main) return { err: `${full.toUpperCase()} is not a word` };

  const crosses = crossRuns(letterAt, placed, dir);
  const bad = crosses.find(c => !isWord(c.word));
  if (bad) return { err: `${bad.word.toUpperCase()} is not a word`, crosses };

  return { ...main, crosses };
}
