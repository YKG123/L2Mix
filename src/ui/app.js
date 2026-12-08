// L2Mix browser front end: level browser + NeoLemmix-style controls around
// the original Lemmings 2 game code running in L2Mix's built-in emulator.
import { DataSet, TRIBES, PRACTICE_LEVELS, NEEDED_FILES, SOUND_FILES, filesSource, memorySource, levelFile } from '../data/dataset.js';
import { packFromPicked, indexPack } from '../data/packs.js';
import { STYLE_BG } from '../data/style.js';
import { L2Game, FRAME_MS, SCREEN_W, SCREEN_H } from '../emu/game.js';
import { EmuSession } from '../emu/session.js';
import { ShadowSim, drawShadow } from '../emu/shadow.js';
import { saveFiles, loadFiles, clearFiles, savePacks, loadPacks } from './cache.js';
import { Panel, PANEL_W, PANEL_H } from './panel.js';
import { AudioOut } from './audio.js';

const $ = s => document.querySelector(s);
window.addEventListener('error', e => { const st = document.querySelector('#load-status'); if (st) st.textContent = 'Error: ' + e.message; });
window.addEventListener('unhandledrejection', e => { const st = document.querySelector('#load-status'); if (st) st.textContent = 'Error: ' + (e.reason?.stack || e.reason); });
const screens = ['load', 'menu', 'game'];
function show(name) { for (const s of screens) $('#screen-' + s).classList.toggle('hidden', s !== name); }

let data = null;          // level index for the menu
let game = null;          // the emulated original game (booted once)
let hasSound = false;
const audio = new AudioOut();
window.__l2audio = audio;   // for debugging from the console
const progress = JSON.parse(localStorage.getItem('l2mix-progress') || '{}');   // base game: by level number; packs: 'packid/n'
const saveProgress = () => localStorage.setItem('l2mix-progress', JSON.stringify(progress));
const FRAMES_PER_SEC = 1000 / FRAME_MS;

// ---------------------------------------------------------------- loading
async function boot() {
  window.__l2mixStarted = true;
  const status = $('#load-status');
  // 1) browser cache
  const cached = await Promise.race([loadFiles(), new Promise(r => setTimeout(() => r(null), 1500))]);
  if (cached && NEEDED_FILES.every(f => f in cached)) {
    try { await start(memorySource(cached)); return; } catch (e) { console.error(e); }
  }
  // 2) served next to a Lemm2 folder (developer setup: ../Lemm2)
  for (const base of ['../Lemm2/', './Lemm2/', '../../Lemm2/', './data/']) {
    try {
      const probe = await fetch(base + 'VLEMMS.DAT', { method: 'HEAD' });
      if (probe.ok) { status.textContent = 'Found game data at ' + base; await start(fetchSource(base)); return; }
    } catch { /* file:// or not found */ }
  }
  show('load');
  if (cached) status.textContent = 'This version of L2Mix needs a few more of the original files (the game’s .RKO modules). Please choose your Lemmings 2 folder again.';
}

function fetchSource(base) {
  const variants = p => [p, p.toUpperCase(), p.toLowerCase()];
  return {
    async read(p) {
      for (const v of variants(p)) {
        try { const r = await fetch(base + v); if (r.ok) return new Uint8Array(await r.arrayBuffer()); } catch { }
      }
      return null;
    },
  };
}

async function useFiles(fileList) {
  const status = $('#load-status');
  status.textContent = `Got ${fileList.length} file(s), checking…`;
  try { await useFilesInner(fileList); }
  catch (e) { console.error(e); status.textContent = 'Could not load the game files: ' + (e.message || e); }
}
async function useFilesInner(fileList) {
  const status = $('#load-status');
  if (!fileList.length) { status.textContent = 'No files were selected. Pick the Lemmings 2 folder itself (the one with VLEMMS.DAT).'; return; }
  const src = filesSource(fileList);
  const missing = NEEDED_FILES.filter(f => !src.has(f));
  if (missing.length) {
    status.textContent = `That selection is missing ${missing.length} of ${NEEDED_FILES.length} needed files, e.g. ${missing.slice(0, 3).join(', ')}.\nPick the Lemmings 2 folder that contains L2.RKO, VLEMMS.DAT, STYLES and LEVELS.`;
    return;
  }
  status.textContent = 'Reading files…';
  const obj = {};
  for (const f of NEEDED_FILES) obj[f.toUpperCase()] = await src.read(f);
  for (const f of SOUND_FILES) if (src.has(f)) obj[f.toUpperCase()] = await src.read(f);
  try { await Promise.race([saveFiles(obj), new Promise(r => setTimeout(r, 3000))]); } catch (e) { console.warn('could not cache files', e); }
  await start(memorySource(obj));
}

async function start(source) {
  const status = $('#load-status');
  status.textContent = 'Reading game data…';
  const files = {};
  for (const f of NEEDED_FILES) {
    const b = await source.read(f);
    if (!b) throw new Error('missing ' + f);
    files[f.toUpperCase()] = b;
  }
  for (const f of SOUND_FILES) { const b = await source.read(f).catch(() => null); if (b) files[f.toUpperCase()] = b; }
  hasSound = SOUND_FILES.every(f => files[f.toUpperCase()]);
  data = await new DataSet(memorySource(files)).init();
  status.textContent = 'Starting Lemmings 2…';
  await new Promise(r => setTimeout(r, 0));
  game = new L2Game(files, { log: s => console.log('[L2]', s) }).boot();
  window.__l2game = game;   // for debugging from the console
  G.shadow = new ShadowSim(game, shadowWorker);
  window.__l2shadow = G.shadow;
  packs = (await loadPacks()).map(indexPack);
  if (!currentPack() && tab !== 'base') tab = 'base';
  buildMenu();
  $('#sound-note').classList.toggle('hidden', hasSound);
  show('menu');
  const q = new URLSearchParams(location.search);
  if (q.has('level')) {
    await playLevel(+q.get('level'));
    // debug: ?advance=N runs N frames
    for (let i = 0; i < +(q.get('advance') || 0); i++) G.session.step(null);
    if (q.get('paused')) G.paused = true;
  }
}

$('#pick-folder').addEventListener('change', e => { useFiles([...e.target.files]); e.target.value = ''; });
$('#pick-files').addEventListener('change', e => { useFiles([...e.target.files]); e.target.value = ''; });
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', async e => {
  e.preventDefault();
  if (!$('#screen-load').classList.contains('hidden')) {
    const files = await filesFromDrop(e.dataTransfer);
    if (files.length) useFiles(files);
  } else if (!$('#screen-menu').classList.contains('hidden')) {
    // a level pack (zip or folder) dropped onto the level list
    const files = await filesFromDrop(e.dataTransfer);
    if (files.length) addPack(files);
  }
});
async function filesFromDrop(dt) {
  const out = [];
  const walk = (entry, path) => new Promise(res => {
    if (entry.isFile) entry.file(f => { f.relPath = path + f.name; out.push(f); res(); }, () => res());
    else if (entry.isDirectory) {
      const rd = entry.createReader(); const all = [];
      const next = () => rd.readEntries(async ents => {
        if (!ents.length) { for (const en of all) await walk(en, path + entry.name + '/'); res(); }
        else { all.push(...ents); next(); }
      });
      next();
    } else res();
  });
  for (const it of dt.items) { const en = it.webkitGetAsEntry && it.webkitGetAsEntry(); if (en) await walk(en, ''); }
  return out;
}
$('#btn-forget').addEventListener('click', async () => { await clearFiles(); location.reload(); });

// ---------------------------------------------------------------- menu
function medalFor(saved, total) {
  if (!saved) return '';
  const p = saved / total;
  return p >= 1 ? 'gold' : p >= 0.75 ? 'silver' : 'bronze';
}

// ---- level packs: fan-made LEVELS folders (src/data/packs.js). The tabs above the level
// list switch between the game's own levels and each pack; a pack's levels are swapped into
// the emulated game's LEVELS folder when one is played.
let packs = [];
let tab = localStorage.getItem('l2mix-tab') || 'base';     // 'base' or a pack id
const baseLevels = {};                                       // the game's own level files, to put back
const currentPack = () => packs.find(p => p.id === tab) || null;
const progKey = (n, pack) => pack ? `${pack.id}/${n}` : n;
function setTab(t) { tab = t; localStorage.setItem('l2mix-tab', t); buildMenu(); }

// Put level n of `pack` (or of the game itself) where the game will load it from.
function useLevelFile(n, pack) {
  const key = levelFile(n).toUpperCase();
  if (!(key in baseLevels)) baseLevels[key] = game.m.getFile(key) ?? null;
  const b = pack ? pack.levels[n] : baseLevels[key];
  if (b) game.m.setFile(key, b);
}

async function addPack(fileList) {
  let p;
  try { p = await packFromPicked(fileList); }
  catch (e) { alert(`Couldn't load that level pack: ${e.message}`); return; }
  if (!packs.some(x => x.id === p.id)) {
    packs.push(p);
    try { await savePacks(packs); } catch (e) { console.warn('could not keep the level pack', e); }
  }
  setTab(p.id);
}
$('#pack-pick').addEventListener('change', e => { if (e.target.files.length) addPack([...e.target.files]); e.target.value = ''; });

function buildTabs() {
  const nav = $('#pack-tabs'); nav.innerHTML = '';
  const add = (label, cls, onclick, title = '') => {
    const b = document.createElement('button'); b.className = 'tab ' + cls; b.textContent = label; b.title = title;
    b.addEventListener('click', onclick); nav.appendChild(b); return b;
  };
  add('Base game', tab === 'base' ? 'on' : '', () => setTab('base'));
  for (const p of packs) {
    const b = add(p.name, p.id === tab ? 'on' : '', () => setTab(p.id), `${p.index.length} levels`);
    if (p.id !== tab) continue;
    const small = (label, title, fn) => {
      const s = document.createElement('span'); s.className = 'tab-act'; s.textContent = label; s.title = title;
      s.addEventListener('click', e => { e.stopPropagation(); fn(); }); b.appendChild(s);
    };
    small('✎', 'Rename this pack', async () => {
      const name = prompt('Name of this level pack:', p.name)?.trim(); if (!name) return;
      p.name = name; await savePacks(packs).catch(() => {}); buildMenu();
    });
    small('×', 'Remove this pack', async () => {
      if (!confirm(`Remove the level pack “${p.name}”?\nYour results are kept if you load it again later.`)) return;
      packs = packs.filter(x => x !== p); await savePacks(packs).catch(() => {}); setTab('base');
    });
  }
  add('Load pack +', 'add', () => $('#pack-pick').click(), 'Load a custom level pack: a .zip, or its LEVELnnn.DAT files. You can also drop a zip or folder here.');
}

function buildMenu() {
  buildTabs();
  const pack = currentPack(), index = pack ? pack.index : data.levelIndex;
  const root = $('#tribes'); root.innerHTML = '';
  const groups = TRIBES.map(t => ({ title: t.name, style: t.style, levels: t.levels }));
  if (!pack) groups.push({ title: 'Practice', style: 'classic', levels: PRACTICE_LEVELS });
  else {
    const extra = index.map(e => e.n).filter(n => n >= TRIBES.length * 10);
    if (extra.length) groups.push({ title: 'More levels', style: 'classic', levels: extra });
  }
  for (const g of groups) {
    if (!g.levels.some(n => index.find(x => x.n === n))) continue;
    const div = document.createElement('div'); div.className = 'tribe';
    const bg = STYLE_BG[g.style] || [0, 0, 0];
    div.innerHTML = `<h2><span class="swatch" style="background:rgb(${bg.map(v => Math.min(255, v * 2 + 40)).join(',')})"></span>${g.title}</h2><ol></ol>`;
    const ol = div.querySelector('ol');
    g.levels.forEach((n, k) => {
      const e = index.find(x => x.n === n); if (!e) return;
      const li = document.createElement('li');
      const pr = progress[progKey(n, pack)];
      const medal = pr ? medalFor(pr.saved, pr.total) : '';
      li.innerHTML = `<span class="num">${k + 1}</span><span class="name"></span><span class="res ${medal}">${pr ? `${pr.saved}/${pr.total}` : ''}</span>`;
      li.querySelector('.name').textContent = e.name;
      li.title = `LEVEL${String(n).padStart(3, '0')}.DAT`;
      li.addEventListener('click', () => playLevel(n, null, pack));
      ol.appendChild(li);
    });
    root.appendChild(div);
  }
}
$('#menu-load-replay').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  const r = JSON.parse(await f.text());
  e.target.value = '';
  if (r.format !== 'L2Mix-emu-replay') { alert('That replay was made by an older L2Mix version and can’t be played by the original-game engine.'); return; }
  const pack = replayPack(r); if (pack === undefined) return;
  await playLevel(r.level, r, pack);
});
// The level pack a replay was made in (null: the game's own levels), undefined if it isn't loaded.
function replayPack(r) {
  if (!r.pack) return null;
  const p = packs.find(x => x.id === r.pack.id);
  if (!p) alert(`This replay is for a level in the pack “${r.pack.name}”. Load that pack first (Load pack + above the level list).`);
  return p;
}

// ---------------------------------------------------------------- game
const G = {
  session: null, levelNum: 0, paused: false, speed: 1, scale: 3, acc: 0, last: 0,
  mouse: { x: 160, y: 80, inside: false, b: 0 }, pendingClick: 0, rewinding: false, keys: new Set(), skillKey: 0,
  ctx: null, img: null, buf: null, off: null, offCtx: null, resultShown: false, takeover: false,
  panel: new Panel(), uiCtx: null, uiImg: null,
  physics: localStorage.getItem('l2mix-physics') === '1',   // clear-physics view [C]
  shadows: localStorage.getItem('l2mix-shadows') !== '0',   // skill shadows [S]
  shadow: null,
};
// Direction select (NeoLemmix): hold Z to only pick left-facing lemmings, X for right-facing.
const dirSelect = () => G.keys.has('KeyZ') && !G.keys.has('KeyX') ? -1 : G.keys.has('KeyX') && !G.keys.has('KeyZ') ? 1 : 0;
// Skill slots on the game's own panel (8 buttons, 32 px wide, along the bottom)
const SKILL_SLOT = i => ({ x: 16 + 32 * i, y: 184 });

// Back to the level list.
function leaveGame() {
  hideOverlay(); G.paused = true;
  buildMenu(); show('menu');
}

async function playLevel(n, replay = null, pack = null) {
  const lemmings = replay?.lemmings || Math.max(1, Math.min(60, +$('#opt-lems').value || 60));
  show('game');
  $('#overlay').innerHTML = '<div class="box">Loading level…</div>';
  $('#overlay').classList.remove('hidden');
  await new Promise(r => setTimeout(r, 20));
  useLevelFile(n, pack);
  G.pack = pack;
  game.start(n, lemmings);
  G.session = new EmuSession(game);
  G.shadow.cancel();
  G.levelNum = n; G.paused = false; G.speed = 1; G.acc = 0; G.resultShown = false;
  if (replay) G.session.loadReplay(replay);
  $('#overlay').classList.add('hidden');
  layout();
  document.title = `${game.levelName} — ${pack ? pack.name + ' — ' : ''}L2Mix`;
}

function layout() {
  const wrap = $('#view-wrap');
  const aw = wrap.clientWidth, ah = wrap.clientHeight;
  G.scale = Math.max(1, Math.min(Math.floor(aw / SCREEN_W), Math.floor(ah / (SCREEN_H + PANEL_H))));
  const cv = $('#view');
  cv.width = SCREEN_W * G.scale; cv.height = SCREEN_H * G.scale;
  const ui = $('#ui');
  ui.width = PANEL_W * G.scale; ui.height = PANEL_H * G.scale;
  G.uiCtx = ui.getContext('2d'); G.uiCtx.imageSmoothingEnabled = false;
  G.uiOff = document.createElement('canvas'); G.uiOff.width = PANEL_W; G.uiOff.height = PANEL_H;
  G.uiOffCtx = G.uiOff.getContext('2d');
  G.uiImg = G.uiOffCtx.createImageData(PANEL_W, PANEL_H);
  G.ctx = cv.getContext('2d'); G.ctx.imageSmoothingEnabled = false;
  G.off = document.createElement('canvas'); G.off.width = SCREEN_W; G.off.height = SCREEN_H;
  G.offCtx = G.off.getContext('2d');
  G.img = G.offCtx.createImageData(SCREEN_W, SCREEN_H);
  G.buf = new Uint32Array(G.img.data.buffer);
}
window.addEventListener('resize', () => { if (G.session) layout(); });

// Input the game sees this frame: live mouse, or recorded input during replay.
function scrollBits() {
  const k = G.keys;
  return (k.has('ArrowLeft') ? 1 : 0) | (k.has('ArrowRight') ? 2 : 0) | (k.has('ArrowUp') ? 4 : 0) | (k.has('ArrowDown') ? 8 : 0);
}
function liveInput() {
  const k = scrollBits();
  // keys 1-8: one frame of clicking the matching skill button on the game's panel
  const d = dirSelect();
  if (G.skillKey) { const p = SKILL_SLOT(G.skillKey - 1); G.skillKey = 0; return { x: p.x, y: p.y, b: 1, k, h: 0, d }; }
  const b = G.mouse.b | G.pendingClick;
  G.pendingClick = 0;
  return { x: G.mouse.x, y: G.mouse.y, b, k, h: 0, d };
}
// A click while paused (NeoLemmix-style): the game takes a click over two frames
// (button down, then handled at the start of the next frame), so run two "held"
// frames in which nothing in the level moves. The skill is assigned right on the
// paused frame and the lemmings stay where they are.
function pausedClick(x, y, bit) {
  const s = G.session;
  if (!s || s.finished) return;
  y = Math.min(y, SCREEN_H - 1);
  try {
    const d = dirSelect();
    s.step({ x, y, b: bit, k: 0, h: 1, d });
    s.step({ x, y, b: 0, k: 0, h: 1, d });
  } catch (e) { gameHalted(e); }
  G.takeover = false; G.quiet = true;
}

// The emulated game stopped running (it halts itself on a fatal error, e.g.
// running out of terrain blocks). Go back to the last good frame and pause,
// so the player can rewind and play the part again differently.
function gameHalted(e) {
  console.error(e);
  const s = G.session;
  G.rewinding = false; G.paused = true; G.acc = 0;
  G.halted = s.frame;
  try { s.seek(Math.max(0, s.frame - 1)); } catch (e2) { console.error(e2); }
}
function stepOnce(useLive) {
  const s = G.session;
  if (useLive || !s.inReplay) s.step(liveInput());
  else s.step(null);
}

function frame(now) {
  requestAnimationFrame(frame);
  if (!G.session || $('#screen-game').classList.contains('hidden')) { G.last = now; return; }
  const s = G.session;
  const dt = Math.min(250, now - (G.last || now)); G.last = now;
  try {
    if (G.rewinding) {
      G.acc += dt;
      while (G.acc >= FRAME_MS / 3) { G.acc -= FRAME_MS / 3; s.seek(s.frame - 1); }
    } else if (!G.paused && !s.finished) {
      G.acc += dt * G.speed;
      let n = 0;
      while (G.acc >= FRAME_MS && n++ < 30) {
        G.acc -= FRAME_MS;
        // a click while watching a replay takes over from that frame on
        stepOnce(G.takeover);
        if (G.takeover && !s.inReplay) G.takeover = false;
      }
      if (n >= 30) G.acc = 0;
    } else if (G.paused && !s.finished && scrollBits()) {
      // scrolling while paused: frames with the game held in its own pause (only the view moves)
      G.acc += dt;
      let n = 0;
      while (G.acc >= FRAME_MS && n++ < 4) {
        G.acc -= FRAME_MS;
        s.step({ x: G.mouse.x, y: Math.min(G.mouse.y, SCREEN_H - 1), b: 0, k: scrollBits(), h: 1, d: dirSelect() });
        G.takeover = false;
        G.quiet = true;
      }
    } else G.acc = 0;
  } catch (e) { gameHalted(e); }

  audio.frame(game.m, G.speed === 1 && !G.rewinding && !G.quiet);
  G.quiet = false;
  if (G.physics) game.renderPhysics(G.buf); else game.render(G.buf);
  updateShadow();
  if (G.shadows) drawShadow(G.buf, game, G.shadow.shown, SCREEN_W);
  G.offCtx.putImageData(G.img, 0, 0);
  G.ctx.drawImage(G.off, 0, 0, SCREEN_W * G.scale, SCREEN_H * G.scale);
  if (G.paused && G.mouse.inside) drawPausedCursor();
  if (G.mouse.inside && dirSelect()) drawDirMark();
  drawPanel();
  if (s.finished && !G.resultShown) showResult();
}
requestAnimationFrame(frame);

// ---- skill shadows (NeoLemmix): what the selected skill would do to the lemming under the cursor.
// Worked out by running the original game code ahead in a sandbox (src/emu/shadow.js), in a
// Web Worker: the built L2Mix.html carries its code (tools/build.mjs), dev.html loads the module.
function shadowWorker() {
  const src = document.getElementById('shadow-worker-src')?.textContent;
  if (src) return new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  return new Worker('src/emu/shadow-worker.js', { type: 'module' });
}
function updateShadow() {
  const s = G.session, sh = G.shadow;
  const x = G.mouse.x, y = G.mouse.y, d = dirSelect();
  const skill = game.readySkill;
  if (!G.shadows || s.finished || G.rewinding || !G.mouse.inside || G.halted != null && s.frame >= G.halted - 1 ||
      skill < 0 || x <= 0 || y <= 0 || x >= SCREEN_W || !game.lemmingAt(x, y, d)) { sh.cancel(); return; }
  sh.request(`${x},${y},${skill},${d}`, s.frame, { x, y, dir: d });
  sh.work(G.paused ? 12 : 5);
}
// small arrow under the cursor while direction select is held
function drawDirMark() {
  const c = G.ctx, k = G.scale, d = dirSelect(), x = (G.mouse.x + .5) * k, y = (G.mouse.y + 9) * k;
  c.fillStyle = '#ffe060';
  c.beginPath(); c.moveTo(x + d * 4 * k, y); c.lineTo(x - d * 2 * k, y - 3 * k); c.lineTo(x - d * 2 * k, y + 3 * k); c.closePath(); c.fill();
}

// While paused the game doesn't run, so it can't draw its own cursor: show where clicks will go.
function drawPausedCursor() {
  const c = G.ctx, k = G.scale, x = (G.mouse.x + .5) * k, y = (G.mouse.y + .5) * k;
  c.strokeStyle = '#ffffffcc'; c.lineWidth = Math.max(1, k / 2);
  c.beginPath(); c.moveTo(x - 6 * k, y); c.lineTo(x - 2 * k, y); c.moveTo(x + 2 * k, y); c.lineTo(x + 6 * k, y);
  c.moveTo(x, y - 6 * k); c.lineTo(x, y - 2 * k); c.moveTo(x, y + 2 * k); c.lineTo(x, y + 6 * k); c.stroke();
}

function drawPanel() {
  const s = G.session, st = game.stats;
  const secs = s.frame / FRAMES_PER_SEC;
  const on = new Set();
  if (G.paused) on.add('pause');
  if (G.speed > 1) on.add('ff');
  if (G.rewinding) on.add('back10');
  if (!audio.muted && hasSound) on.add('sound');
  if (G.physics) on.add('phys');
  if (G.shadows) on.add('shadow');
  let status = '', statusColor = 'yellow';
  if (G.rewinding) status = 'REWIND';
  else if (G.halted != null && s.frame >= G.halted - 1) { status = 'GAME HALTED - REWIND'; statusColor = 'red'; }
  else if (s.finished) status = 'LEVEL OVER';
  else if (G.paused) status = 'PAUSED';
  else if (G.speed > 1) status = 'FAST X4';
  const d = dirSelect();
  if (d && !G.rewinding) status = (status ? status + '  ' : '') + (d < 0 ? '< LEFT ONLY' : 'RIGHT ONLY >');
  const replay = s.inReplay && !G.takeover;
  G.panel.draw({
    left: `FRAME ${s.frame}  ${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}`,
    status, statusColor,
    right: replay ? 'REPLAY' : `OUT ${st.released} IN ${st.saved}/${st.total}`, on,
  });
  new Uint32Array(G.uiImg.data.buffer).set(G.panel.buf);
  G.uiOffCtx.putImageData(G.uiImg, 0, 0);
  G.uiCtx.drawImage(G.uiOff, 0, 0, PANEL_W * G.scale, PANEL_H * G.scale);
}

function showResult() {
  G.resultShown = true;
  const st = game.stats;
  const medal = medalFor(st.saved, st.total);
  const key = progKey(G.levelNum, G.pack), prev = progress[key];
  if (!prev || st.saved > prev.saved) { progress[key] = { saved: st.saved, total: st.total }; saveProgress(); }
  const ov = $('#overlay');
  ov.innerHTML = `<div class="box"><h2>${st.saved ? 'Level complete' : 'No lemmings saved'}</h2>
    <div>You saved <b>${st.saved}</b> of ${st.total} lemmings.</div>
    <div class="medal ${medal}">${medal ? medal.toUpperCase() : ''}</div>
    <div class="row"><button data-r="retry">Retry</button><button data-r="replay">Watch replay</button><button data-r="back">Rewind a bit</button><button data-r="save">Save replay</button>
    ${nextLevel() != null ? '<button data-r="next">Next level</button>' : ''}<button data-r="menu">Level select</button></div></div>`;
  ov.classList.remove('hidden');
  ov.onclick = e => {
    const r = e.target.dataset.r; if (!r) return;
    if (r === 'retry') { G.session.inputs = []; G.session.truncate(0); G.session.seek(0); hideOverlay(); }
    if (r === 'replay') { G.session.seek(0); hideOverlay(); }
    if (r === 'back') { G.session.seek(G.session.frame - Math.round(FRAMES_PER_SEC * 3)); hideOverlay(); G.paused = true; }
    if (r === 'save') saveReplay();
    if (r === 'next') playLevel(nextLevel(), null, G.pack);
    if (r === 'menu') leaveGame();
  };
}
function hideOverlay() { $('#overlay').classList.add('hidden'); G.resultShown = false; G.paused = false; }
function nextLevel() {
  const n = G.levelNum, all = (G.pack ? G.pack.index : data.levelIndex).map(e => e.n);
  const i = all.indexOf(n); return i >= 0 && i + 1 < all.length ? all[i + 1] : null;
}

// ---- actions
function act(a) {
  const s = G.session; if (!s) return;
  const sec = Math.round(FRAMES_PER_SEC);
  switch (a) {
    case 'pause': G.paused = !G.paused; break;
    case 'ff': G.speed = G.speed > 1 ? 1 : 4; break;
    case 'back1': G.paused = true; s.seek(s.frame - 1); hideOverlayIfRewound(); break;
    case 'fwd1': G.paused = true; stepOnce(false); break;
    case 'back10': s.seek(s.frame - sec); hideOverlayIfRewound(); break;
    case 'fwd10': for (let i = 0; i < sec; i++) stepOnce(false); break;
    case 'restart': s.seek(0); hideOverlay(); break;
    case 'save': saveReplay(); break;
    case 'load': $('#game-load-replay').click(); break;
    case 'help': $('#help').classList.toggle('hidden'); break;
    case 'sound': audio.setMuted(!audio.muted); break;
    case 'phys': G.physics = !G.physics; localStorage.setItem('l2mix-physics', G.physics ? '1' : ''); break;
    case 'shadow': G.shadows = !G.shadows; localStorage.setItem('l2mix-shadows', G.shadows ? '1' : '0'); break;
    case 'menu': G.paused = true; leaveGame(); break;
  }
}
function hideOverlayIfRewound() { if (!G.session.finished) hideOverlay(), G.paused = true; }
// the control strip under the game
const uiCv = $('#ui');
const uiPos = e => { const r = uiCv.getBoundingClientRect(); return [Math.floor((e.clientX - r.left) / G.scale), Math.floor((e.clientY - r.top) / G.scale)]; };
uiCv.addEventListener('mousemove', e => {
  const b = G.panel.hit(...uiPos(e));
  G.panel.hover = b?.act || null; uiCv.title = b?.tip || '';
});
uiCv.addEventListener('mouseleave', () => { G.panel.hover = null; G.panel.pressed = null; });
uiCv.addEventListener('mousedown', e => {
  e.preventDefault();
  const b = G.panel.hit(...uiPos(e)); if (!b) return;
  G.panel.pressed = b.act;
  if (b.act === 'back10') {
    // click: back exactly 1 second; keep holding: rewind continuously
    clearTimeout(G.holdTimer);
    G.holdTimer = setTimeout(() => { if (G.panel.pressed === 'back10') G.rewinding = true; }, 400);
  }
  act(b.act);
});
window.addEventListener('mouseup', () => { clearTimeout(G.holdTimer); if (G.panel.pressed === 'back10' && G.rewinding) { G.rewinding = false; if (G.session) hideOverlayIfRewound(); } G.panel.pressed = null; });
uiCv.addEventListener('contextmenu', e => e.preventDefault());

function saveReplay() {
  const r = G.session.toReplay();
  if (G.pack) r.pack = { id: G.pack.id, name: G.pack.name };
  const blob = new Blob([JSON.stringify(r)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${G.pack ? G.pack.name.replace(/[^\w\- ]+/g, '') + ' ' : ''}${String(G.levelNum).padStart(3, '0')} ${game.levelName.replace(/[^\w\- ]+/g, '')}.l2rp`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$('#game-load-replay').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  const r = JSON.parse(await f.text());
  e.target.value = '';
  if (r.format !== 'L2Mix-emu-replay') { alert('That replay was made by an older L2Mix version and can’t be played.'); return; }
  const pack = replayPack(r); if (pack === undefined) return;
  if (r.level !== G.levelNum || pack !== G.pack) await playLevel(r.level, r, pack);
  else { G.session.loadReplay(r); hideOverlay(); }
});

// ---- input: the mouse goes straight to the game
const view = $('#view');
// Screen coords for the game. The outermost pixel row/column (and anything
// beyond it) counts as pushing against the edge, which makes the game scroll,
// just like a real mouse that can't leave the screen.
function mousePos(e) {
  const r = view.getBoundingClientRect();
  const x = Math.floor((e.clientX - r.left) / G.scale), y = Math.floor((e.clientY - r.top) / G.scale);
  G.mouse.x = x <= 0 ? 0 : x >= SCREEN_W - 1 ? SCREEN_W : x;
  // L2Mix's control strip sits right under the game, so the bottom edge only
  // counts as "pushed" when the pointer goes below the strip as well.
  const below = e.clientY >= uiCv.getBoundingClientRect().bottom;
  G.mouse.y = y <= 0 ? 0 : below ? SCREEN_H : Math.min(y, SCREEN_H - 1);
}
const BTN = { 0: 1, 2: 2 };
window.addEventListener('mousemove', e => {
  if (!G.session || $('#screen-game').classList.contains('hidden')) return;
  if (e.target === uiCv) { G.mouse.y = Math.min(G.mouse.y, SCREEN_H - 1); return; }   // over L2Mix's buttons: leave the game cursor alone
  mousePos(e);
});
view.addEventListener('mouseenter', () => { G.mouse.inside = true; });
view.addEventListener('mouseleave', () => { G.mouse.inside = false; });
view.addEventListener('contextmenu', e => e.preventDefault());
view.addEventListener('mousedown', e => {
  mousePos(e);
  const bit = BTN[e.button]; if (!bit) return;
  e.preventDefault();
  G.mouse.b |= bit;
  G.pendingClick |= bit;          // a click is never lost, even if shorter than a frame
  if (G.session?.inReplay) G.takeover = true;
  if (G.paused && G.session && !G.session.finished) { G.pendingClick &= ~bit; pausedClick(G.mouse.x, G.mouse.y, bit); }
});
window.addEventListener('mouseup', e => { const bit = BTN[e.button]; if (bit) G.mouse.b &= ~bit; });

window.addEventListener('keydown', e => {
  if ($('#screen-game').classList.contains('hidden')) return;
  if (e.target.tagName === 'INPUT') return;
  const k = e.code;
  if (e.ctrlKey && k === 'KeyS') { e.preventDefault(); act('save'); return; }
  if (e.ctrlKey && k === 'KeyO') { e.preventDefault(); act('load'); return; }
  if (/^(Digit|Numpad)[1-8]$/.test(k)) {
    G.skillKey = +k.slice(-1);
    if (G.session?.inReplay) G.takeover = true;
    // paused: select it right away (without the level moving) so the selection shows
    if (G.paused && !G.session.finished) { const p = SKILL_SLOT(G.skillKey - 1); G.skillKey = 0; pausedClick(p.x, p.y, 1); }
    return;
  }
  if (k.startsWith('Arrow')) {
    e.preventDefault(); G.keys.add(k);
    if (G.session?.inReplay && !G.takeover) G.takeover = true;
    return;
  }
  switch (k) {
    case 'Space': case 'KeyP': e.preventDefault(); act('pause'); break;
    case 'KeyF': act('ff'); break;
    case 'Comma': act('back1'); break;
    case 'Period': act('fwd1'); break;
    case 'Minus': act('back10'); break;
    case 'Equal': act('fwd10'); break;
    case 'Backspace': e.preventDefault(); G.rewinding = true; break;
    case 'KeyR': act('restart'); break;
    case 'KeyM': act('sound'); break;
    case 'KeyC': act('phys'); break;
    case 'KeyS': act('shadow'); break;
    case 'KeyZ': case 'KeyX': G.keys.add(k); break;   // direction select (held)
    case 'KeyH': case 'Slash': $('#help').classList.toggle('hidden'); break;
    case 'Escape': if (!$('#help').classList.contains('hidden')) $('#help').classList.add('hidden'); else act('menu'); break;
  }
});
window.addEventListener('keyup', e => {
  G.keys.delete(e.code);
  if (e.code === 'Backspace') { G.rewinding = false; if (G.session) hideOverlayIfRewound(); }
});
window.addEventListener('blur', () => { G.rewinding = false; G.mouse.b = 0; G.keys.clear(); });

// browsers only start audio after a click or key press
for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, () => { if (game && hasSound) audio.ensure(game.m); }, true);

boot().catch(e => { console.error(e); show('load'); $('#load-status').textContent = 'Error: ' + e.message; });
