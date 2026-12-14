(() => {
'use strict';
const COLORS = ['#ff2424','#2f5bff','#14b81c','#f2e600','#ff8a00','#00eeff','#ff22d0','#a8322d','#9a2bb6','#ffffff','#a4a4c8','#93ff2a'];
const FIRST = '2026-10-07';
const $ = id => document.getElementById(id);
const cv = $('cv'), ctx = cv.getContext('2d');
const fx = $('fx'), fctx = fx.getContext('2d');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};

// ---------- dates ----------
function londonToday() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const g = t => parts.find(p => p.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
function addDays(s, n) { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function fmtDate(s) {
  const d = new Date(s + 'T12:00:00Z');
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
function dayNo(s) { return Math.round((new Date(s + 'T12:00:00Z') - new Date(FIRST + 'T12:00:00Z')) / 864e5) + 1; }

// ---------- audio ----------
let actx = null, soundOn = LS.get('conduit:sound', true);
function unlockAudio() {
  if (!actx) {
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; actx = new AC();
    actx.onstatechange = flushPending;
  }
  if (actx.state !== 'running' && actx.state !== 'closed') {
    const r = actx.resume(); if (r && r.then) r.then(flushPending, () => {});
    // play a silent buffer on each attempt until running (some iOS versions need it inside touchend)
    const b = actx.createBuffer(1, 1, 22050), s = actx.createBufferSource(); s.buffer = b; s.connect(actx.destination); s.start(0);
  }
}
// iOS Safari only unlocks audio on a completed tap, so also unlock on touchend/click, and on return to the page
['touchend', 'click'].forEach(ev => document.addEventListener(ev, unlockAudio, { capture: true, passive: true }));
document.addEventListener('visibilitychange', () => { if (!document.hidden && actx) unlockAudio(); });
// sounds asked for while audio is still starting are held briefly and played once it is running
let pending = [];
function flushPending() {
  if (!actx || actx.state !== 'running') return;
  const now = performance.now(), q = pending, limit = flushPending.started ? 500 : 2000; pending = []; flushPending.started = true;
  q.forEach(([t, fn]) => { if (now - t < limit && soundOn && !document.hidden) fn(); });
}
function deferred(fn) {
  if (!soundOn || !actx || document.hidden) return true;
  if (actx.state === 'running') return false;
  pending.push([performance.now(), fn]); return true;
}
function tone(freq, t, dur, vol, type) {
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(master()); o.start(t); o.stop(t + dur + 0.05);
}
let _master = null;
function master() { if (!_master) { _master = actx.createGain(); _master.gain.value = 0.5; _master.connect(actx.destination); } return _master; }
const SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26, 28];
function sndConnect(i) {
  if (deferred(() => sndConnect(i))) return;
  const t = actx.currentTime + 0.005, f = 523.25 * Math.pow(2, SCALE[Math.min(i, SCALE.length - 1)] / 12);
  // soft "pop": quick pitch-dropping sine + bell partial
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = 'sine'; o.frequency.setValueAtTime(f * 1.9, t); o.frequency.exponentialRampToValueAtTime(f, t + 0.05);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.22, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
  o.connect(g); g.connect(master()); o.start(t); o.stop(t + 0.3);
  tone(f * 2, t + 0.02, 0.35, 0.06, 'triangle');
}
function sndSolved() {
  if (deferred(sndSolved)) return;
  const t = actx.currentTime + 0.05;
  [0, 4, 7, 12, 16, 19, 24].forEach((s, i) => {
    const f = 392 * Math.pow(2, s / 12);
    tone(f, t + i * 0.075, 0.9 - i * 0.04, 0.12, 'sine');
    tone(f * 2, t + i * 0.075, 0.5, 0.03, 'triangle');
  });
  [0, 4, 7].forEach(s => tone(392 * Math.pow(2, (s + 12) / 12), t + 0.6, 1.4, 0.06, 'sine'));
}
function sndTick() { if (!deferred(sndTick)) tone(880, actx.currentTime + 0.003, 0.05, 0.02, 'sine'); }

// ---------- state ----------
let P = null;            // puzzle {no,date,size,dots,sol}
let n = 13, N = 169, K = 0;
let dotColour = null, ends = [];
let paths = [], moves = 0, hints = 0, lastColour = -1, elapsed = 0, solved = false, history = [];
let startedAt = 0;       // performance.now() when timer running, 0 if paused
let available = [], today = FIRST, cur = FIRST;
let solution = null;

function decodeSol(p) {
  const kb = new TextEncoder().encode('conduit' + p.date);
  const raw = atob(p.sol); let s = '';
  for (let i = 0; i < raw.length; i++) s += String.fromCharCode(raw.charCodeAt(i) ^ kb[i % kb.length]);
  return JSON.parse(s);
}

const key = d => 'conduit:v1:' + d;
function save() {
  if (!P) return;
  LS.set(key(P.date), { paths, moves, hints, lastColour, elapsed: curElapsed(), solved });
}
function curElapsed() { return elapsed + (startedAt ? (performance.now() - startedAt) / 1000 : 0); }
function startTimer() { if (!startedAt && !solved) startedAt = performance.now(); }
function pauseTimer() { if (startedAt) { elapsed = curElapsed(); startedAt = 0; } }

async function loadIndex() {
  const r = await fetch('puzzles/index.json', { cache: 'no-cache' });
  const idx = await r.json();
  today = londonToday();
  let last = today < idx.last ? today : idx.last;
  if (last < idx.first) last = idx.first;
  available = [];
  for (let d = idx.first; d <= last; d = addDays(d, 1)) available.push(d);
}

async function loadPuzzle(date) {
  if (!available.includes(date)) date = available[available.length - 1];
  if (P) { pauseTimer(); save(); }
  const r = await fetch(`puzzles/${date}.json`);
  P = await r.json();
  cur = date;
  n = P.size; N = n * n; K = P.dots.length;
  dotColour = new Int8Array(N).fill(-1);
  ends = P.dots.map((d, i) => { const a = d[0] * n + d[1], b = d[2] * n + d[3]; dotColour[a] = i; dotColour[b] = i; return [a, b]; });
  solution = decodeSol(P);
  const st = LS.get(key(date), null);
  paths = Array.from({ length: K }, () => []);
  moves = 0; hints = 0; lastColour = -1; elapsed = 0; solved = false; history = []; startedAt = 0;
  if (st && Array.isArray(st.paths) && st.paths.length === K && validPaths(st.paths)) {
    paths = st.paths; moves = st.moves | 0; hints = st.hints | 0; lastColour = st.lastColour ?? -1; elapsed = +st.elapsed || 0; solved = !!st.solved;
  }
  const url = new URL(location.href);
  if (date === available[available.length - 1]) url.searchParams.delete('d'); else url.searchParams.set('d', date);
  history_replace(url);
  $('title').textContent = `Conduit No. ${P.no}`;
  $('size').textContent = `${n}x${n}`;
  $('date').textContent = fmtDate(date) + (date === today ? ' · today' : '');
  document.title = `Conduit No. ${P.no}`;
  $('result').hidden = true;
  layout();
  update();
  $('viewResult').hidden = !solved;
}
function history_replace(url) { try { window.history.replaceState(null, '', url); } catch (e) {} }

function validPaths(ps) {
  const seen = new Set();
  for (let c = 0; c < ps.length; c++) {
    const p = ps[c];
    if (!Array.isArray(p)) return false;
    if (p.length && dotColour[p[0]] !== c) return false;
    for (let i = 0; i < p.length; i++) {
      const x = p[i];
      if (!(x >= 0 && x < N) || seen.has(x)) return false;
      seen.add(x);
      if (i && !adjacent(p[i - 1], x)) return false;
      if (dotColour[x] >= 0 && dotColour[x] !== c) return false;
    }
  }
  return true;
}
const adjacent = (a, b) => { const ar = (a / n) | 0, br = (b / n) | 0; return (ar === br && Math.abs(a - b) === 1) || (a % n === b % n && Math.abs(ar - br) === 1); };
const isConnected = c => { const p = paths[c]; return p.length > 1 && dotColour[p[p.length - 1]] === c && p[p.length - 1] !== p[0]; };

function stats() {
  let flows = 0, filled = 0;
  const own = new Int8Array(N).fill(-1);
  for (let c = 0; c < K; c++) { if (isConnected(c)) flows++; if (paths[c].length > 1) for (const x of paths[c]) own[x] = c; }
  let free = 0;
  for (let i = 0; i < N; i++) if (dotColour[i] < 0) { free++; if (own[i] >= 0) filled++; }
  return { flows, pipe: Math.floor(100 * filled / free + 1e-9), full: filled === free };
}

// ---------- layout & drawing ----------
let cell = 30, size = 390, dpr = 1, gridLayer = null;
function layout() {
  const vw = window.innerWidth, vh = window.innerHeight;
  size = Math.min(vw, Math.max(260, vh - 290), 640);
  cell = size / n;
  dpr = Math.min(window.devicePixelRatio || 1, 3);
  cv.width = Math.round(size * dpr); cv.height = Math.round(size * dpr);
  cv.style.width = size + 'px'; cv.style.height = size + 'px';
  $('status').style.maxWidth = size + 'px';
  fx.width = vw * dpr; fx.height = vh * dpr;
  gridLayer = document.createElement('canvas');
  gridLayer.width = cv.width; gridLayer.height = cv.height;
  const g = gridLayer.getContext('2d');
  g.scale(dpr, dpr);
  g.strokeStyle = 'rgba(176,170,62,.62)'; g.lineWidth = 1;
  g.beginPath();
  for (let i = 0; i <= n; i++) {
    const p = Math.min(size - 0.5, Math.max(0.5, Math.round(i * cell * dpr) / dpr + 0.5 / dpr));
    g.moveTo(p, 0); g.lineTo(p, size); g.moveTo(0, p); g.lineTo(size, p);
  }
  g.stroke();
  draw();
}

let drawQueued = false;
function requestDraw() { if (!drawQueued) { drawQueued = true; requestAnimationFrame(() => { drawQueued = false; draw(); }); } }
const cx = i => (i % n + 0.5) * cell, cy = i => (((i / n) | 0) + 0.5) * cell;
function hexA(h, a) { const v = parseInt(h.slice(1), 16); return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${a})`; }

function draw() {
  if (!P) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);
  // tints
  for (let c = 0; c < K; c++) {
    const p = paths[c]; if (p.length < 2) continue;
    ctx.fillStyle = hexA(COLORS[c], isConnected(c) ? 0.24 : 0.17);
    for (const x of p) ctx.fillRect((x % n) * cell, ((x / n) | 0) * cell, cell, cell);
  }
  ctx.drawImage(gridLayer, 0, 0, size, size);
  // pipes
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.lineWidth = cell * 0.36;
  for (let c = 0; c < K; c++) {
    const p = paths[c]; if (p.length < 2) continue;
    ctx.beginPath(); ctx.moveTo(cx(p[0]), cy(p[0]));
    for (let i = 1; i < p.length; i++) ctx.lineTo(cx(p[i]), cy(p[i]));
    ctx.strokeStyle = COLORS[c];
    ctx.shadowColor = hexA(COLORS[c], 0.9); ctx.shadowBlur = cell * 0.45 * dpr;
    ctx.stroke();
  }
  ctx.shadowBlur = 0;
  // dots
  for (let c = 0; c < K; c++) {
    for (const x of ends[c]) {
      ctx.beginPath(); ctx.arc(cx(x), cy(x), cell * 0.36, 0, 6.2832);
      ctx.fillStyle = COLORS[c];
      ctx.shadowColor = hexA(COLORS[c], 0.7); ctx.shadowBlur = cell * 0.25 * dpr;
      ctx.fill();
    }
  }
  ctx.shadowBlur = 0;
  // finger highlight
  if (drag && drag.px != null) {
    ctx.beginPath(); ctx.arc(drag.px, drag.py, cell * 1.05, 0, 6.2832);
    ctx.fillStyle = hexA(COLORS[drag.c], 0.28); ctx.fill();
    const h = paths[drag.c][paths[drag.c].length - 1];
    ctx.beginPath(); ctx.arc(cx(h), cy(h), cell * 0.22, 0, 6.2832);
    ctx.fillStyle = COLORS[drag.c]; ctx.fill();
  }
}

function update() {
  const s = stats();
  $('stFlows').textContent = `flows: ${s.flows}/${K}`;
  $('stMoves').textContent = `moves: ${moves}`;
  const best = LS.get('conduit:best:' + cur, null);
  $('stBest').textContent = `best: ${best ? best.moves : '-'}`;
  $('stPipe').textContent = `pipe: ${s.pipe}%`;
  $('hintBadge').hidden = !hints; $('hintBadge').textContent = hints;
  $('btnUndo').disabled = solved || !history.length;
  $('btnHint').disabled = solved;
  $('note').textContent = (!solved && s.flows === K && !s.full) ? 'Every flow is joined, now fill every square.' : '';
  requestDraw();
  return s;
}

// ---------- input ----------
let drag = null;
function cellAt(px, py, forgiving) {
  let c = Math.floor(px / cell), r = Math.floor(py / cell);
  if (forgiving) { // pointer may be slightly outside the grid
    if (px < -cell * 0.5 || py < -cell * 0.5 || px > size + cell * 0.5 || py > size + cell * 0.5) return -1;
    c = Math.max(0, Math.min(n - 1, c)); r = Math.max(0, Math.min(n - 1, r));
  } else if (c < 0 || r < 0 || c >= n || r >= n) {
    c = Math.max(0, Math.min(n - 1, c)); r = Math.max(0, Math.min(n - 1, r));
  }
  return r * n + c;
}
function localXY(e) { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }
const clonePaths = ps => ps.map(p => p.slice());

cv.addEventListener('pointerdown', e => {
  unlockAudio();
  if (!P || solved || drag) return;
  e.preventDefault();
  const [px, py] = localXY(e);
  let i = cellAt(px, py, true);
  if (i < 0) return;
  // forgiving: if the touch is near a dot in a neighbouring cell, prefer the dot
  if (dotColour[i] < 0 && ownerOf(i) < 0) {
    let best = -1, bd = (cell * 0.75) ** 2;
    for (let k = 0; k < N; k++) if (dotColour[k] >= 0 || ownerOf(k) >= 0) {
      const d = (cx(k) - px) ** 2 + (cy(k) - py) ** 2; if (d < bd) { bd = d; best = k; }
    }
    if (best < 0) return; i = best;
  }
  const before = clonePaths(paths);
  let c;
  if (dotColour[i] >= 0) { c = dotColour[i]; paths[c] = [i]; }
  else { c = ownerOf(i); const p = paths[c]; p.length = p.indexOf(i) + 1; }
  drag = { c, before, base: clonePaths(before), id: e.pointerId, px, py, wasConn: before.map((_, k) => isConnectedIn(before, k)) };
  try { cv.setPointerCapture(e.pointerId); } catch (_) {}
  startTimer();
  update();
}, { passive: false });

function ownerOf(i) { for (let c = 0; c < K; c++) if (paths[c].length > 1 && paths[c].includes(i)) return c; return -1; }
function isConnectedIn(ps, c) { const p = ps[c]; return p.length > 1 && dotColour[p[p.length - 1]] === c && p[p.length - 1] !== p[0]; }

function onMove(e) {
  if (!drag || e.pointerId !== drag.id) return;
  e.preventDefault();
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  for (const ev of (evs.length ? evs : [e])) {
    const [px, py] = localXY(ev);
    drag.px = px; drag.py = py;
    stepTowards(px, py);
  }
  requestDraw();
}
cv.addEventListener('pointermove', onMove, { passive: false });

function stepTowards(px, py) {
  const c = drag.c, p = paths[c], h = p[p.length - 1];
  // hysteresis: stay on head until pointer leaves its cell by a margin
  const m = cell * 0.12, hx = (h % n) * cell, hy = ((h / n) | 0) * cell;
  if (px > hx - m && px < hx + cell + m && py > hy - m && py < hy + cell + m) return;
  const t = cellAt(px, py, false);
  let r = (h / n) | 0, q = h % n; const tr = (t / n) | 0, tq = t % n;
  let guard = 60;
  while ((r !== tr || q !== tq) && guard--) {
    const dr = tr - r, dq = tq - q;
    let nr = r, nq = q;
    if (Math.abs(dr) > Math.abs(dq)) nr += Math.sign(dr);
    else if (Math.abs(dq) > Math.abs(dr)) nq += Math.sign(dq);
    else { // diagonal: go along the axis the finger is further along
      const fx2 = Math.abs(px - (q + 0.5) * cell), fy2 = Math.abs(py - (r + 0.5) * cell);
      if (fx2 >= fy2) nq += Math.sign(dq); else nr += Math.sign(dr);
    }
    if (!tryStep(nr * n + nq)) break;
    const hh = paths[c][paths[c].length - 1]; r = (hh / n) | 0; q = hh % n;
  }
}

function tryStep(s) {
  const c = drag.c, p = paths[c];
  const i = p.indexOf(s);
  if (i >= 0) { p.length = i + 1; recut(); return true; }
  const head = p[p.length - 1];
  if (p.length > 1 && dotColour[head] === c) return false;   // already joined
  if (dotColour[s] >= 0 && dotColour[s] !== c) return false; // other colour's dot
  p.push(s);
  recut();
  if (dotColour[s] === c) {
    let k = 0; for (let x = 0; x < K; x++) if (isConnected(x)) k++;
    sndConnect(k - 1);
    if (navigator.vibrate) try { navigator.vibrate(8); } catch (_) {}
  }
  return true;
}
function recut() {
  const c = drag.c, set = new Set(paths[c]);
  for (let d = 0; d < K; d++) {
    if (d === c) continue;
    const b = drag.base[d];
    let j = -1; for (let k = 0; k < b.length; k++) if (set.has(b[k])) { j = k; break; }
    paths[d] = j < 0 ? b.slice() : b.slice(0, j);
  }
  update();
}

function endDrag(e) {
  if (!drag || (e && e.pointerId !== drag.id)) return;
  const c = drag.c;
  if (paths[c].length <= 1) paths[c] = [];
  for (let d = 0; d < K; d++) if (paths[d].length === 1) paths[d] = [];
  const changed = JSON.stringify(paths) !== JSON.stringify(drag.before);
  if (changed) {
    history.push({ paths: drag.before, lastColour });
    if (history.length > 300) history.shift();
    if (c !== lastColour) { moves++; lastColour = c; }
  }
  drag = null;
  const s = update();
  if (s.flows === K && s.full) onSolved(); else save();
}
cv.addEventListener('pointerup', endDrag);
cv.addEventListener('pointercancel', endDrag);
cv.addEventListener('lostpointercapture', endDrag);
// stop page scroll/bounce/zoom on iOS
document.addEventListener('touchmove', e => { if (!e.target.closest('.days')) e.preventDefault(); }, { passive: false });
document.addEventListener('gesturestart', e => e.preventDefault());
document.addEventListener('dblclick', e => e.preventDefault());

// ---------- buttons ----------
$('btnUndo').onclick = () => {
  unlockAudio();
  if (solved || !history.length) return;
  const h = history.pop(); paths = h.paths; lastColour = h.lastColour;
  sndTick(); update(); save();
};
$('btnRestart').onclick = () => {
  unlockAudio();
  if (!paths.some(p => p.length) && !solved) return;
  if (!solved) history.push({ paths: clonePaths(paths), lastColour });
  paths = Array.from({ length: K }, () => []); moves = 0; lastColour = -1; solved = false;
  if (!history.length) history = [];
  $('viewResult').hidden = true;
  sndTick(); update(); save();
};
$('btnHint').onclick = () => {
  unlockAudio();
  if (solved || !P) return;
  const sol = solution.map(p => p.map(x => { const r = (x / P.size) | 0, q = x % P.size; return r * n + q; }));
  const correct = c => { const p = paths[c], s = sol[c]; return p.length === s.length && (p.every((x, i) => x === s[i]) || p.every((x, i) => x === s[s.length - 1 - i])); };
  const todo = []; for (let c = 0; c < K; c++) if (!correct(c)) todo.push(c);
  if (!todo.length) return;
  // prefer a colour the player hasn't touched, then the longest
  todo.sort((a, b) => (paths[a].length > 1) - (paths[b].length > 1) || sol[b].length - sol[a].length);
  const c = todo[0];
  history.push({ paths: clonePaths(paths), lastColour });
  const set = new Set(sol[c]);
  for (let d = 0; d < K; d++) {
    if (d === c) continue;
    const p = paths[d]; const j = p.findIndex(x => set.has(x));
    if (j >= 0) paths[d] = j > 1 ? p.slice(0, j) : [];
  }
  paths[c] = sol[c].slice();
  hints++;
  startTimer();
  let k = 0; for (let x = 0; x < K; x++) if (isConnected(x)) k++;
  sndConnect(k - 1);
  const s = update();
  if (s.flows === K && s.full) onSolved(); else save();
};

function fmtTime(t) { t = Math.round(t); const m = Math.floor(t / 60), s = t % 60; return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`; }
function onSolved() {
  pauseTimer();
  solved = true;
  const best = LS.get('conduit:best:' + cur, null);
  const perfect = moves === K && hints === 0;
  if (!best || moves < best.moves || (moves === best.moves && hints < best.hints)) LS.set('conduit:best:' + cur, { moves, hints, perfect, time: Math.round(elapsed) });
  save(); update();
  sndSolved();
  burst();
  setTimeout(() => showResult(), reduceMotion ? 50 : 650);
}
function showResult() {
  const perfect = moves === K && hints === 0;
  $('resTitle').textContent = perfect ? 'Perfect!' : 'Solved';
  $('resSub').textContent = `Conduit No. ${P.no} · ${fmtDate(cur)}`;
  $('resMoves').textContent = moves; $('resHints').textContent = hints; $('resTime').textContent = fmtTime(elapsed);
  $('result').hidden = false; $('viewResult').hidden = true;
}
$('btnResClose').onclick = () => { $('result').hidden = true; $('viewResult').hidden = !solved; };
$('viewResult').onclick = showResult;
$('btnShare').onclick = async () => {
  const perfect = moves === K && hints === 0;
  let text = `Conduit No. ${P.no} • ${perfect ? 'Perfect' : 'Solved'} • ${moves} moves`;
  if (hints) text += ` • ${hints} hint${hints > 1 ? 's' : ''}`;
  text += ` • ${fmtTime(elapsed)}`;
  const url = location.origin + location.pathname;
  try {
    if (navigator.share) { await navigator.share({ text, url }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(text + '\n' + url); toast('Copied to clipboard'); } catch (e) { toast(text); }
};
let toastT = 0;
function toast(t) { const el = $('toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('on'), 1800); }

// ---------- particles ----------
function burst() {
  if (reduceMotion) return;
  const b = cv.getBoundingClientRect();
  const parts = [];
  for (let i = 0; i < 110; i++) {
    const a = Math.random() * 6.283, v = 2 + Math.random() * 7;
    parts.push({ x: b.left + b.width / 2 + (Math.random() - .5) * b.width * .5, y: b.top + b.height / 2 + (Math.random() - .5) * b.height * .5,
      vx: Math.cos(a) * v, vy: Math.sin(a) * v - 2, r: 1.5 + Math.random() * 3, col: COLORS[i % K], life: 1 });
  }
  const t0 = performance.now();
  (function frame(now) {
    const k = (now - t0) / 1400;
    fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fctx.clearRect(0, 0, fx.width, fx.height);
    if (k >= 1) return;
    fctx.globalCompositeOperation = 'lighter';
    for (const p of parts) {
      p.x += p.vx; p.y += p.vy; p.vx *= 0.97; p.vy = p.vy * 0.97 + 0.12;
      fctx.globalAlpha = Math.max(0, 1 - k);
      fctx.beginPath(); fctx.arc(p.x, p.y, p.r * 2.6, 0, 6.283); fctx.fillStyle = hexA(p.col, 0.18); fctx.fill();
      fctx.beginPath(); fctx.arc(p.x, p.y, p.r, 0, 6.283); fctx.fillStyle = p.col; fctx.fill();
    }
    fctx.globalAlpha = 1; fctx.globalCompositeOperation = 'source-over';
    requestAnimationFrame(frame);
  })(t0);
}

// ---------- sheets ----------
function openSheet(id) { $(id).hidden = false; }
document.querySelectorAll('.sheet').forEach(s => {
  s.addEventListener('click', e => { if (e.target === s || e.target.classList.contains('close')) s.hidden = true; });
});
$('btnSettings').onclick = () => { unlockAudio(); openSheet('sheetSettings'); };
$('btnBack').onclick = () => { unlockAudio(); renderDays(); openSheet('sheetArchive'); };
$('openArchive').onclick = () => { $('sheetSettings').hidden = true; renderDays(); openSheet('sheetArchive'); };
$('optSound').checked = soundOn;
$('optSound').onchange = e => { soundOn = e.target.checked; LS.set('conduit:sound', soundOn); if (soundOn) { unlockAudio(); sndConnect(2); } };
function renderDays() {
  const ul = $('days'); ul.innerHTML = '';
  for (const d of available.slice().reverse()) {
    const st = LS.get(key(d), null), best = LS.get('conduit:best:' + d, null);
    let label = '', cls = '';
    if (best && best.perfect) { label = 'Perfect'; cls = 'perfect'; }
    else if (best) { label = 'Solved'; cls = 'solved'; }
    else if (st && st.paths && st.paths.some(p => p.length)) label = 'In progress';
    const li = document.createElement('li'); if (d === cur) li.className = 'cur';
    const b = document.createElement('button');
    b.innerHTML = `<span>No. ${dayNo(d)} · ${fmtDate(d)}${d === today ? ' (today)' : ''}</span><span class="st ${cls}">${label}</span>`;
    b.onclick = () => { $('sheetArchive').hidden = true; loadPuzzle(d); };
    li.appendChild(b); ul.appendChild(li);
  }
}

// ---------- lifecycle ----------
document.addEventListener('visibilitychange', () => { if (document.hidden) { pauseTimer(); save(); } });
window.addEventListener('pagehide', () => { pauseTimer(); save(); });
let rz = 0;
window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(layout, 60); });

(async function init() {
  try {
    await loadIndex();
    const q = new URLSearchParams(location.search).get('d');
    const want = q && available.includes(q) ? q : available[available.length - 1];
    await loadPuzzle(want);
    // roll over to the new day if the app is left open past midnight
    setInterval(async () => { const t = londonToday(); if (t !== today) { const wasToday = cur === today; await loadIndex(); if (wasToday) loadPuzzle(available[available.length - 1]); } }, 60000);
  } catch (e) {
    $('note').textContent = 'Could not load today\'s puzzle. Check your connection.';
    console.error(e);
  }
})();
window.__conduit = { get state() { return { paths, moves, hints, solved, K, n, cur, dots: P && P.dots, sol: solution }; }, cell: () => cell };
})();
