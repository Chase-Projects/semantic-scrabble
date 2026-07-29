// Placement rules, checked against the cases that define them.
//   node scoring/test_rules.mjs
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { SIZE, resolve, linked } from '../web/rules.js';
import { init, isWord } from '../web/scorer.js';

const root = fileURLToPath(new URL('..', import.meta.url));
init(
  new Uint8Array(gunzipSync(readFileSync(root + 'web/data/scores.bin.gz'))),
  gunzipSync(readFileSync(root + 'web/data/words.txt.gz')).toString(),
);

const at = (r, c) => r * SIZE + c;

/** Board from a picture: rows of letters, '.' for empty. */
function board(rows, originR = 0, originC = 0) {
  const b = new Map();
  rows.forEach((line, r) =>
    [...line].forEach((ch, c) => {
      if (ch !== '.') b.set(at(originR + r, originC + c), ch.toLowerCase());
    }));
  return b;
}

let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log(`${ok ? '  ok  ' : 'FAIL  '}${name}${ok ? '' : `\n        got:  ${got}\n        want: ${want}`}`);
}

/**
 * Type `letters` from (r,c) going `dir`, exactly as the board input does:
 * each letter lands on the next empty cell, skipping over tiles already there,
 * which is how a play crosses an existing word.
 */
function play(existing, letters, r, c, dir) {
  const merged = new Map(existing);
  const stride = dir === 'H' ? 1 : SIZE;
  const placed = [];
  let idx = dir === 'H' ? at(r, c) : at(r, c);
  for (const ch of letters) {
    while (merged.has(idx)) idx += stride;
    merged.set(idx, ch.toLowerCase());
    placed.push(idx);
    idx += stride;
  }
  const letterAt = i => merged.get(i) ?? null;
  const res = resolve(letterAt, placed, dir, isWord);
  return res.err ? `ERR ${res.err}` :
    `${res.word.toUpperCase()}${res.crosses.length ? ' + ' + res.crosses.map(x => x.word.toUpperCase()).join(',') : ''}`;
}

console.log('\nsideways words must be real');
// HOT across the top, DOG offset one right beneath it: the columns read OD and
// TO, both words, so this stands. This is the case that keeps side-by-side
// play possible while making it cost something.
check('HOT / .DOG offset — OD and TO are words',
  play(board(['HOT.']), 'dog', 1, 1, 'H'), 'DOG + OD,TO');

// Flush underneath instead: the columns read HD, OO, TG. Not words.
check('HOT / DOG flush beneath — rejected',
  play(board(['HOT']), 'dog', 1, 0, 'H'), 'ERR HD is not a word');

check('single tile touching sideways must still form a word',
  play(board(['CAT']), 'be', 1, 0, 'H'), 'ERR CB is not a word');

console.log('\nend to end is the exception');
// ISLEMAN is not a word and never has to be: the two plays just abut.
check('ISLE then MAN in line',
  play(board(['ISLE']), 'man', 0, 4, 'H'), 'MAN');
check('end to end still checks the word itself',
  play(board(['ISLE']), 'mxn', 0, 4, 'H'), 'ERR ISLEMXN is not a word');

console.log('\ncrossing and open board');
// CAT down column 1; typing O then T across row 1 puts them either side of the
// existing A, so the play reads OAT and borrows a tile instead of placing one.
check('word crossing an existing column',
  play(board(['.C', '.A', '.T']), 'ot', 1, 0, 'H'), 'OAT');
check('crossing that spells nothing is rejected',
  play(board(['.C', '.A', '.T']), 'xz', 1, 0, 'H'), 'ERR XAZ is not a word');
check('isolated word anywhere',
  play(new Map(), 'quiet', 7, 3, 'H'), 'QUIET');
check('word running into an existing one merges',
  play(board(['CAR']), 'go', 0, 3, 'H'), 'CARGO');

console.log('\nlinking');
const A = { cells: [at(5, 5), at(5, 6), at(5, 7)] };
check('side by side still links', linked(A, { cells: [at(6, 5), at(6, 6)] }), true);
check('end to end links', linked(A, { cells: [at(5, 8), at(5, 9)] }), true);
check('diagonal does not link', linked(A, { cells: [at(6, 8), at(6, 9)] }), false);
check('distant does not link', linked(A, { cells: [at(9, 9)] }), false);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
