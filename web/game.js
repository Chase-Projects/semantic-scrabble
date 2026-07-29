// Semantic Scrabble — game logic. Scoring lives in scorer.js and runs
// entirely in the browser, so this page needs no server.
import * as scorer from './scorer.js';
import { SIZE, row, col, linked, resolve, mainRun } from './rules.js';

const RACK = 7, CENTER = 112;
const DIST = { A:9,B:2,C:2,D:4,E:12,F:2,G:3,H:2,I:9,J:1,K:1,L:4,M:2,N:6,O:8,P:2,Q:1,R:6,S:4,T:6,U:4,V:2,W:2,X:1,Y:2,Z:1 };
const D2_WEIGHT = 0.5;
// Sideways words this long or longer join the scoring graph as plays in their
// own right; shorter ones are legal but silent. Set to 2 to score everything.
const MIN_CROSS_WORD = 3;
const STORE = 'semscrab-v2';   // v1 held games under the old placement rules
const BEST = 'semscrab-best';

let S = null;              // persisted game state
let anchor = -1, dir = 'H';
let pending = [];          // [{idx, letter}]
let selected = new Set();  // rack indices selected for swap
let swapMode = false;      // rack taps select for swapping instead of placing
let lastCells = [], linkedCells = [], previewCells = [];

// ---------- state ----------

function freshState(mode = 'hotseat') {
  const bag = [];
  for (const [l, n] of Object.entries(DIST)) for (let i = 0; i < n; i++) bag.push(l.toLowerCase());
  for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; }
  const players = mode === 'solo'
    ? [{ name: 'You', score: 0, rack: [] }]
    : [{ name: 'Player 1', score: 0, rack: [] }, { name: 'Player 2', score: 0, rack: [] }];
  const s = { mode, board: Array(SIZE * SIZE).fill(null), plays: [], bag, players,
              turn: 0, log: [], over: false, passes: 0 };
  for (const p of s.players) refill(s, p);
  return s;
}
function refill(s, p) { while (p.rack.length < RACK && s.bag.length) p.rack.push(s.bag.pop()); }
function save() { localStorage.setItem(STORE, JSON.stringify(S)); }
function load() {
  const raw = localStorage.getItem(STORE);
  S = raw ? JSON.parse(raw) : freshState('hotseat');
}
const bestScore = () => +(localStorage.getItem(BEST) || 0);

let confirmResetAt = 0;
function newGame(mode) {
  mode = mode || S.mode;
  // embedded browsers may block confirm(), so use an inline two-click confirm
  if (S.plays.length && !S.over && Date.now() - confirmResetAt > 12000) {
    confirmResetAt = Date.now();
    setStatus('this clears the board — click again to confirm', 'no');
    return;
  }
  S = freshState(mode);
  anchor = -1; pending = []; selected.clear();
  lastCells = []; linkedCells = []; previewCells = [];
  document.getElementById('breakdown').innerHTML =
    '<span class="help">No plays yet. The first word can go anywhere.</span>';
  save(); render(); setStatus('');
}

// ---------- geometry ----------

const step = () => dir === 'H' ? 1 : SIZE;
function inLine(from, to) { return dir === 'H' ? row(from) === row(to) : col(from) === col(to); }
const pendingAt = i => pending.find(p => p.idx === i);
const filled = i => S.board[i] || pendingAt(i);
const letterAt = i => S.board[i] ? S.board[i].l : (pendingAt(i) ? pendingAt(i).letter : null);

function nextEmpty(from) {
  let i = from;
  while (i >= 0 && i < SIZE * SIZE && inLine(from, i)) {
    if (!filled(i)) return i;
    i += step();
  }
  return -1;
}

function resolvePlay() {
  const r = resolve(letterAt, pending.map(p => p.idx), dir, scorer.isWord);
  return r.err ? r : { ...r, scorable: scorer.isScorable(r.word) };
}

// ---------- input ----------

document.getElementById('board').addEventListener('click', e => {
  if (S.over || !scorer.isReady()) return;
  const idx = +e.target.dataset.i;
  if (isNaN(idx)) return;
  if (idx === anchor) { dir = dir === 'H' ? 'V' : 'H'; pending = []; }
  else { pending = []; anchor = idx; }
  render(); updateStatus();
});

document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  if (S.over || !scorer.isReady()) return;
  if (e.key === 'Escape') { clearPending(); return; }
  if (e.key === 'Enter') { commitPlay(); return; }
  if (e.key === 'Backspace') { pending.pop(); render(); updateStatus(); e.preventDefault(); return; }
  if (!/^[a-z]$/i.test(e.key)) return;
  placeLetter(e.key.toLowerCase());
});

/**
 * Add one letter to the play being built. Reached by typing, and by tapping a
 * rack tile — a phone has no keyboard, and the page should still be playable.
 */
function placeLetter(letter) {
  if (anchor < 0) { setStatus('tap a square on the board first', 'no'); return; }
  const used = {}; pending.forEach(p => used[p.letter] = (used[p.letter] || 0) + 1);
  const rack = S.players[S.turn].rack.slice();
  for (const [l, n] of Object.entries(used)) for (let k = 0; k < n; k++) rack.splice(rack.indexOf(l), 1);
  if (!rack.includes(letter)) { setStatus(`no <b>${letter.toUpperCase()}</b> left in the rack`, 'no'); return; }
  const cur = pending.length ? pending[pending.length - 1].idx + step() : anchor;
  const cell = nextEmpty(cur);
  if (cell < 0) { setStatus('no room in that direction', 'no'); return; }
  pending.push({ idx: cell, letter });
  render(); updateStatus();
}

function clearPending() {
  pending = []; anchor = -1; previewCells = [];
  swapMode = false; selected.clear();
  render(); setStatus('');
}

/**
 * Shows what the play connects to, never what it is worth: seeing the points
 * before committing turns the board into something to scan for a maximum
 * rather than a place to follow an association.
 */
function updateStatus() {
  previewCells = [];
  if (!pending.length) { render(); return; }
  const run = mainRun(letterAt, pending.map(p => p.idx), dir);
  if (!run) { setStatus('letters must form one line', 'no'); render(); return; }
  const shown = run.cells.map(letterAt).join('');
  if (run.cells.length < 2) { setStatus(`<span class="word">${shown}</span>`); render(); return; }
  const p = resolvePlay();
  if (p.err) {
    // Naming the offending string matters most for the sideways ones: the
    // whole point of showing them is that you should not have to have the
    // two-letter word list memorised to play tight.
    setStatus(`<span class="word">${shown}</span> <span class="no">✗ ${p.err}</span>`);
    render(); return;
  }

  const play = { word: p.word, cells: p.cells };
  const links = S.plays.filter(x => linked(play, x));
  links.forEach(x => previewCells.push(...x.cells));
  let msg = `<span class="word">${p.word}</span> <span class="ok">✓</span>`;
  const crosses = p.crosses.filter(c => c.word !== p.word);
  if (crosses.length)
    msg += ` <span class="tier">+ ${crosses.map(c => c.word.toUpperCase()).join(', ')} sideways</span>`;
  if (links.length) msg += ` <span class="tier">· links to ${links.map(x => x.word.toUpperCase()).join(', ')}</span>`;
  else if (S.plays.length) msg += ' <span class="tier">· stands clear of the board</span>';
  if (!p.scorable) msg += ' <span class="no">(unknown to the scorer — links will be 0)</span>';
  setStatus(msg);
  render();
}

function setStatus(html, cls) {
  document.getElementById('status').innerHTML = cls === 'no' ? `<span class="no">${html}</span>` : html;
}

// ---------- committing a play ----------

function commitPlay() {
  const resolved = resolvePlay();
  if (resolved.err) { setStatus(resolved.err, 'no'); return; }

  // The declared word, plus any real word formed sideways that is long enough
  // to have been a choice rather than an accident. Two-letter incidentals (OD,
  // TO) stay off the graph: they are the price of playing tight, not a play,
  // and PMI scores them near zero against everything anyway.
  const play = { word: resolved.word, cells: resolved.cells.slice(), player: S.turn };
  const extras = resolved.crosses
    .filter(c => c.word !== play.word && c.cells.length >= MIN_CROSS_WORD)
    .map(c => ({ word: c.word, cells: c.cells.slice(), player: S.turn }));
  const fresh = [play, ...extras];

  const universe = [...S.plays, ...fresh];
  const edges = new Map();   // "i:j" -> {a, b, weight}
  const key = (a, b) => {
    const i = universe.indexOf(a), j = universe.indexOf(b);
    return i < j ? `${i}:${j}` : `${j}:${i}`;
  };
  const addEdge = (a, b, weight) => {
    const k = key(a, b);
    if (!edges.has(k)) edges.set(k, { a, b, weight });
  };
  // Direct links first so a pair that is also reachable at two hops keeps its
  // full weight rather than being scored as a second-ring link.
  for (const np of fresh)
    for (const other of universe)
      if (other !== np && linked(np, other)) addEdge(np, other, 1);
  for (const np of fresh)
    for (const n of universe) {
      if (n === np || !linked(np, n)) continue;
      for (const m of universe)
        if (m !== np && m !== n && !linked(np, m) && linked(n, m)) addEdge(np, m, D2_WEIGHT);
    }

  const base = pending.length;
  let linkPts = 0;
  const rows = [];
  linkedCells = [];
  for (const { a, b, weight } of edges.values()) {
    const r = scorer.scorePair(a.word, b.word);
    const pts = Math.floor(r.points * weight);
    linkPts += pts;
    const from = fresh.includes(a) ? a : b, to = from === a ? b : a;
    rows.push({ from: from.word, other: to.word, pts, tier: r.tier, d2: weight !== 1 });
    if (pts > 0) linkedCells.push(...to.cells);
  }
  rows.sort((x, y) => y.pts - x.pts);
  const total = base + linkPts;

  const me = S.players[S.turn];
  for (const p of pending) { S.board[p.idx] = { l: p.letter, o: S.turn }; me.rack.splice(me.rack.indexOf(p.letter), 1); }
  S.plays.push(...fresh);
  me.score += total;
  refill(S, me);
  S.log.unshift({ player: S.turn, word: play.word, base, rows, total,
                 extras: extras.map(e => e.word) });
  lastCells = play.cells.slice();
  pending = []; anchor = -1; selected.clear(); previewCells = [];
  S.passes = 0;
  if (!S.bag.length && !me.rack.length) endGame();
  else S.turn = (S.turn + 1) % S.players.length;
  save(); render(); renderBreakdown(S.log[0]); setStatus('');
}

function endGame() {
  S.over = true;
  if (S.mode === 'solo' && S.players[0].score > bestScore())
    localStorage.setItem(BEST, String(S.players[0].score));
}

function renderBreakdown(e) {
  const bd = document.getElementById('breakdown');
  const title = [e.word, ...(e.extras || [])].map(w => w.toUpperCase()).join(' + ');
  let html = `<div class="row"><span class="word" style="font-weight:700">${title}</span><span>${S.players[e.player].name}</span></div>`;
  html += `<div class="row"><span>tiles placed</span><span class="pts">+${e.base}</span></div>`;
  if (!e.rows.length) html += '<div class="row"><span class="help">no links</span><span class="pts">+0</span></div>';
  const multi = (e.extras || []).length > 0;
  for (const r of e.rows) {
    const tcls = 't-' + r.tier.replace(' ', '');
    // With sideways words on the graph a turn can score several words' links,
    // so each row names which of them earned it.
    const label = multi && r.from ? `${r.from.toUpperCase()} ↔ ${r.other.toUpperCase()}` : `↔ ${r.other.toUpperCase()}`;
    html += `<div class="row"><span>${label}${r.d2 ? ' <span class="tier">(2nd ring)</span>' : ''}<span class="tier ${tcls}">${r.tier}</span></span><span class="pts">+${r.pts}</span></div>`;
  }
  html += `<div class="row total"><span>total</span><span class="pts">+${e.total}</span></div>`;
  bd.innerHTML = html;
}

// ---------- swap / pass ----------

/**
 * Swapping is a mode because rack taps otherwise place tiles: press once to
 * start picking, press again to trade the picked tiles in.
 */
function swapSelected() {
  if (S.over) return;
  if (!swapMode) {
    if (!S.bag.length) { setStatus('the bag is empty — nothing to swap with', 'no'); return; }
    swapMode = true; selected.clear(); pending = [];
    setStatus('pick the tiles to trade in, then press Swap again');
    render(); return;
  }
  swapMode = false;
  if (!selected.size) { setStatus(''); render(); return; }
  if (!S.bag.length) { setStatus('the bag is empty — nothing to swap with', 'no'); return; }
  const me = S.players[S.turn];
  const out = [...selected].map(i => me.rack[i]);
  selected.clear();
  for (const l of out) { me.rack.splice(me.rack.indexOf(l), 1); S.bag.unshift(l); }
  refill(S, me);
  S.log.unshift({ player: S.turn, word: `(swapped ${out.length})`, base: 0, rows: [], total: 0 });
  S.turn = (S.turn + 1) % S.players.length;
  pending = []; anchor = -1;
  save(); render(); setStatus('');
}

function passTurn() {
  if (S.over) return;
  S.log.unshift({ player: S.turn, word: '(passed)', base: 0, rows: [], total: 0 });
  S.passes++;
  // Two passes all round (one in solo) means nobody can move: stop there
  // rather than leaving the game running with no way to end it.
  if (S.passes >= (S.mode === 'solo' ? 1 : S.players.length * 2)) endGame();
  else S.turn = (S.turn + 1) % S.players.length;
  pending = []; anchor = -1;
  save(); render(); setStatus('');
}

// ---------- explorer ----------

function explore() {
  const w = document.getElementById('exword').value.trim().toLowerCase();
  if (!w) return;
  // Default to words that fit a rack. Wikipedia's strongest partners for an
  // ordinary word are often long and unplayable, so the long ones are opt-in.
  const maxLen = document.getElementById('exlong').checked ? Infinity : RACK;
  const n = scorer.topNeighbors(w, 18, maxLen);
  document.getElementById('exout').innerHTML = n.length
    ? n.map(([word, p]) => `<span class="chip">${word} <b>${p}</b></span>`).join('')
    : `<span class="help">the scorer has no associations for "${w}"</span>`;
}

function testPair() {
  const a = document.getElementById('pa').value.trim(), b = document.getElementById('pb').value.trim();
  if (!a || !b) return;
  const r = scorer.scorePair(a, b);
  document.getElementById('pairout').innerHTML =
    `<span class="chip">${r.a} + ${r.b} → <b>${r.points}</b><span class="tier t-${r.tier.replace(' ', '')}">${r.tier}</span></span>`;
}

// ---------- rendering ----------

function render() {
  const b = document.getElementById('board');
  if (!b.childElementCount) {
    for (let i = 0; i < SIZE * SIZE; i++) {
      const d = document.createElement('div');
      d.className = 'cell'; d.dataset.i = i;
      b.appendChild(d);
    }
  }
  for (let i = 0; i < SIZE * SIZE; i++) {
    const d = b.children[i], t = S.board[i], p = pendingAt(i);
    d.textContent = t ? t.l : (p ? p.letter : (i === CENTER && !t ? '·' : ''));
    d.className = 'cell'
      + (t ? ` tile p${t.o + 1}` : '') + (p ? ' pending' : '')
      + (i === anchor ? ' anchor' : '') + (lastCells.includes(i) && !p ? ' lastplay' : '')
      + (linkedCells.includes(i) && !p ? ' linked' : '')
      + (previewCells.includes(i) && !p ? ' preview' : '');
    if (i === anchor) d.dataset.arrow = dir === 'H' ? '→' : '↓';
  }

  const sc = document.getElementById('scores');
  sc.innerHTML = S.players.map((p, i) =>
    `<span class="pname n${i} ${i === S.turn && !S.over ? 'active' : ''}">${p.name}</span> <span class="score">${p.score}</span>`
  ).join('<span style="width:10px"></span>')
    + (S.mode === 'solo' ? `<span id="bag">best ${bestScore()} · ${S.bag.length} in bag</span>`
                         : `<span id="bag">${S.bag.length} in bag</span>`);

  document.getElementById('turnname').textContent = S.over ? 'game over' : S.players[S.turn].name;
  document.getElementById('gameover').style.display = S.over ? '' : 'none';
  if (S.over) {
    const best = Math.max(...S.players.map(p => p.score));
    const winners = S.players.filter(p => p.score === best);
    document.getElementById('gameover').innerHTML = S.mode === 'solo'
      ? `Final score <b>${S.players[0].score}</b> · best ${bestScore()}`
      : `${winners.length > 1 ? 'Tie' : winners[0].name + ' wins'} — <b>${best}</b>`;
  }

  const rk = document.getElementById('rack');
  const usedCount = {};
  pending.forEach(p => usedCount[p.letter] = (usedCount[p.letter] || 0) + 1);
  const seen = {};
  rk.innerHTML = '';
  S.players[S.turn].rack.forEach((l, i) => {
    const d = document.createElement('div');
    seen[l] = (seen[l] || 0) + 1;
    const used = seen[l] <= (usedCount[l] || 0);
    d.className = 'rtile' + (used ? ' used' : '') + (selected.has(i) ? ' sel' : '');
    d.textContent = l;
    d.onclick = () => {
      if (S.over) return;
      if (swapMode) { selected.has(i) ? selected.delete(i) : selected.add(i); render(); }
      else placeLetter(l);
    };
    rk.appendChild(d);
  });
  document.getElementById('swap').classList.toggle('primary', swapMode);
  document.getElementById('swap').textContent = swapMode ? 'Swap these' : 'Swap…';

  document.getElementById('log').innerHTML = S.log.map(e =>
    `<div class="entry"><span class="pname n${e.player}">${S.players[e.player].name}</span> — <b>${e.word.toUpperCase()}</b> ${e.total ? `+${e.total}` : ''}</div>`
  ).join('');

  for (const el of document.querySelectorAll('#modes button'))
    el.classList.toggle('on', el.dataset.mode === S.mode);
}

// ---------- boot ----------

document.getElementById('play').onclick = commitPlay;
document.getElementById('clear').onclick = clearPending;
document.getElementById('swap').onclick = swapSelected;
document.getElementById('pass').onclick = passTurn;
document.getElementById('new').onclick = () => newGame();
document.getElementById('exgo').onclick = explore;
document.getElementById('pairgo').onclick = testPair;
document.getElementById('exword').onkeydown = e => { if (e.key === 'Enter') explore(); };
document.getElementById('exlong').onchange = explore;
for (const el of ['pa', 'pb'])
  document.getElementById(el).onkeydown = e => { if (e.key === 'Enter') testPair(); };
for (const el of document.querySelectorAll('#modes button'))
  el.onclick = () => { if (el.dataset.mode !== S.mode) newGame(el.dataset.mode); };

load();
render();
setStatus('loading the association table…');
scorer.load().then(() => {
  document.body.classList.remove('loading');
  document.getElementById('twoletter').textContent = scorer.twoLetterWords().join(' ');
  setStatus('Tap a square, then type or tap letters from your rack. Tap the square again to turn it.');
  render();
}).catch(err => {
  setStatus(`could not load the scoring data (${err.message})`, 'no');
});
