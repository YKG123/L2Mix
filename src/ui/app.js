// L2Mix browser front end: level browser + NeoLemmix-style controls around
// the original Lemmings 2 game code running in L2Mix's built-in emulator.
import { DataSet, TRIBES, PRACTICE_LEVELS, NEEDED_FILES, SOUND_FILES, filesSource, memorySource, levelFile } from '../data/dataset.js';
import { packsFrom, indexPack, replaceLevels } from '../data/packs.js';
import { parseLevel } from '../data/level.js';
import { decompress } from '../data/gscm.js';
import { STYLE_BG } from '../data/style.js';
import { L2Game, FRAME_MS, SCREEN_W, SCREEN_H } from '../emu/game.js';
import { EmuSession } from '../emu/session.js';
import { ShadowSim, drawShadow } from '../emu/shadow.js';
import { saveFiles, loadFiles, clearFiles, savePacks, loadPacks } from './cache.js';
import { Panel, PANEL_W, PANEL_H, FONT } from './panel.js';
import { AudioOut } from './audio.js';
import { ACTIONS, comboOf, mouseBinding, actionFor, isHeld, releases, bindingsOf, addBinding, removeBinding, resetBindings, bindingName, keysLabel, onBindingsChange } from './keys.js';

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
// base game: by level number; packs: 'packid/n'. { saved, total }
const progress = JSON.parse(localStorage.getItem('l2mix-progress') || '{}');
let pristine = null;      // the game files as read, for the replay checker's own copy of the game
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
  pristine = { ...files };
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
  listenPlaytest();
  if (q.has('file')) await openLevelSource(urlLevelSource(q.get('file')));   // tools/playtest.mjs
  else if (q.has('level')) {
    await playLevel(+q.get('level'));
    // debug: ?advance=N runs N frames
    for (let i = 0; i < +(q.get('advance') || 0); i++) G.session.step(null);
    if (q.get('paused')) G.paused = true;
  }
}

$('#pick-folder').addEventListener('change', e => { useFiles([...e.target.files]); e.target.value = ''; });
$('#pick-files').addEventListener('change', e => { useFiles([...e.target.files]); e.target.value = ''; });
document.addEventListener('dragover', e => e.preventDefault());
// Everything about a drop has to be taken from the event before the first await.
document.addEventListener('drop', e => {
  e.preventDefault();
  const dt = e.dataTransfer;
  const onLoad = !$('#screen-load').classList.contains('hidden'), onMenu = !$('#screen-menu').classList.contains('hidden');
  // one level file dropped on the level list or the game: play it
  const one = !onLoad && droppedLevelFile(dt);
  if (one) { one.then(src => openLevelSource(src)); return; }
  const items = [...(dt.items || [])].filter(i => i.kind === 'file');
  const entries = items.map(i => i.webkitGetAsEntry?.()).filter(Boolean);
  // file system handles (Chrome, Edge) let a dropped pack be read again later
  const handles = onMenu && items.length && items.every(i => i.getAsFileSystemHandle) ? items.map(i => i.getAsFileSystemHandle()) : null;
  (async () => {
    if (onLoad) { const files = await filesFromEntries(entries); if (files.length) useFiles(files); return; }
    if (!onMenu) return;
    // level packs (zips, folders, folders of packs) dropped onto the level list
    let picked = null;
    if (handles) try { picked = await filesFromHandles((await Promise.all(handles)).filter(Boolean)); } catch (err) { console.warn(err); }
    if (!picked) picked = (await filesFromEntries(entries)).map(f => ({ path: f.relPath, read: async () => new Uint8Array(await f.arrayBuffer()) }));
    if (picked.length) addPacks(picked);
  })();
});
async function filesFromEntries(entries) {
  const out = [];
  const walk = (entry, path) => new Promise(res => {
    if (entry.isFile) entry.file(f => { f.relPath = path + f.name; out.push(f); res(); }, () => res());
    else if (entry.isDirectory) {
      const rd = entry.createReader(); const all = [];
      const next = () => rd.readEntries(async ents => {
        if (!ents.length) { for (const en of all) await walk(en, path + entry.name + '/'); res(); }
        else { all.push(...ents); next(); }
      }, () => res());
      next();
    } else res();
  });
  for (const en of entries) await walk(en, '');
  return out;
}
// Level files and zips among file system handles (files and folders, looked into
// a few levels deep), for packsFrom(): each with its handle and its folder's handle.
async function filesFromHandles(handles, wanted = /\.(zip|dat)$/i) {
  const out = [];
  const walk = async (h, path, dir, depth) => {
    if (h.kind === 'file') {
      if (wanted.test(h.name)) out.push({ path: path + h.name, handle: h, dir, read: async () => new Uint8Array(await (await h.getFile()).arrayBuffer()) });
    } else if (depth < 6) for await (const c of h.values()) await walk(c, path + h.name + '/', h, depth + 1);
  };
  for (const h of handles) await walk(h, '', null, 0);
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

// Packs are loaded from a folder (which may hold several packs, as subfolders or zips),
// from zips or level files (several at once), or by dropping any of those on the level
// list. Loading a pack with the name of one that's already a tab (its folder or zip again,
// after changing it) puts the new levels in that tab, so its results stay.
let packMsg = null;           // { text, pack } shown above the level list
function setPackMsg(text, pack = currentPack()) { packMsg = text ? { text, pack } : null; buildPackBar(); }

async function addPacks(files) {
  let found;
  try { found = await packsFrom(files); }
  catch (e) { alert(`Couldn't load that level pack: ${e.message}`); return; }
  let last = null;
  const msgs = [];
  for (const p of found) {
    const same = packs.find(x => x.id === p.id) || packs.find(x => x.name === p.name);
    if (same) { msgs.push(describeChanges(replaceLevels(same, p.levels), same)); last = same; }
    else { packs.push(p); last = p; }
  }
  try { await savePacks(packs); } catch (e) { console.warn('could not keep the level pack', e); }
  setTab(last.id);
  if (found.length > 1) setPackMsg(`Loaded ${found.length} packs.${msgs.length ? ` ${msgs.length} of them were already here and were updated.` : ''}`, last);
  else if (msgs.length) setPackMsg(msgs[0], last);
}
function describeChanges(d, pack) {
  const name = n => `“${pack.index.find(e => e.n === n)?.name || 'level ' + n}”`;
  const list = ns => ns.length <= 3 ? ': ' + ns.map(name).join(', ') : '';
  const parts = [];
  if (d.changed.length) parts.push(`${d.changed.length} changed${list(d.changed)}`);
  if (d.added.length) parts.push(`${d.added.length} new`);
  if (d.removed.length) parts.push(`${d.removed.length} gone`);
  return `Updated “${pack.name}”: ${parts.length ? parts.join(', ') : 'no changes'}.`;
}
async function pickPackFolder() {
  if (window.showDirectoryPicker) {
    // id: the browser opens the picker where it was last time
    let h; try { h = await window.showDirectoryPicker({ id: 'l2mix-packs', mode: 'read' }); }
    catch (e) { if (e.name !== 'AbortError') console.warn(e); return; }
    addPacks(await filesFromHandles([h]));
  } else $('#pack-pick-dir').click();
}
async function pickPackFiles() {
  if (window.showOpenFilePicker) {
    let hs; try {
      hs = await window.showOpenFilePicker({ id: 'l2mix-packs', multiple: true,
        types: [{ description: 'Level packs (.zip) or level files', accept: { 'application/zip': ['.zip'], 'application/octet-stream': ['.dat'] } }] });
    } catch (e) { if (e.name !== 'AbortError') console.warn(e); return; }
    addPacks(await filesFromHandles(hs));
  } else $('#pack-pick').click();
}
const pickedFiles = list => [...list].map(f => ({ path: (f.webkitRelativePath || f.name).replace(/\\/g, '/'), read: async () => new Uint8Array(await f.arrayBuffer()) }));
for (const id of ['#pack-pick', '#pack-pick-dir']) {
  $(id).addEventListener('change', e => { if (e.target.files.length) addPacks(pickedFiles(e.target.files)); e.target.value = ''; });
}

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
  // one button; a browser's file picker shows either folders or files, never both, so it asks which
  const more = add('Load pack +', 'add', e => { e.stopPropagation(); toggleLoadMenu(more); }, 'Load level packs (you can also drop folders or zips here)');
}
function toggleLoadMenu(anchor) {
  popupMenu(anchor, [
    ['Folder…', 'a pack’s folder, or a folder of packs (one tab each)', () => pickPackFolder()],
    ['Zips or level files…', 'one or more .zip files (one tab each), or LEVELnnn.DAT files', () => pickPackFiles()],
  ]);
}
// a small menu under a button: items [label, explanation, fn]
function popupMenu(anchor, items) {
  const old = $('#load-menu'); if (old) { old.remove(); if (old.anchor === anchor) return; }
  const menu = document.createElement('div'); menu.id = 'load-menu'; menu.anchor = anchor;
  for (const [label, sub, fn] of items) {
    const b = document.createElement('button'); b.innerHTML = `<b></b><span></span>`;
    b.querySelector('b').textContent = label; b.querySelector('span').textContent = sub;
    b.addEventListener('click', () => { menu.remove(); fn(); }); menu.appendChild(b);
  }
  const r = anchor.getBoundingClientRect(), host = $('#screen-menu');
  menu.style.left = r.left - host.getBoundingClientRect().left + host.scrollLeft + 'px';
  menu.style.top = r.bottom - host.getBoundingClientRect().top + host.scrollTop + 4 + 'px';
  host.appendChild(menu);
}
document.addEventListener('click', e => { const m = $('#load-menu'); if (m && !m.contains(e.target)) m.remove(); });

// The line above the level list: re-reading packs, checking replays, messages.
function buildPackBar() {
  const bar = $('#pack-bar'); bar.innerHTML = '';
  if (!data) return;
  const pack = currentPack();
  const btn = (label, title, fn, cls = 'btn subtle') => {
    const b = document.createElement('button'); b.className = cls; b.textContent = label; b.title = title;
    b.addEventListener('click', fn); bar.appendChild(b); return b;
  };
  const text = t => { const s = document.createElement('span'); s.className = 'msg'; s.textContent = t; bar.appendChild(s); return s; };
  if (checking) {
    const c = checking.clock;     // the game's clock, "mss"
    text(`Playing replay ${checking.done + 1} of ${checking.total}, “${checking.name}”${c ? `: time left ${clockText(c)}` : ''}…`);
    btn('Skip', 'Stop this replay here and go on with the next one (its result is what it has saved so far)', () => { checking.skip = true; });
    btn('Stop', 'Stop playing replays', () => { checking.stop = true; });
    return;
  }
  const rc = btn('✓ Recheck replays…', 'Play replay files on the levels of this tab as they are now, to see which still save lemmings', e => {
    e.stopPropagation();
    popupMenu(rc, [
      ['Replay files…', 'one or more .l2rp files', () => pickReplays(false)],
      ['Folder of replays…', 'every .l2rp file in a folder (and its subfolders)', () => pickReplays(true)],
    ]);
  });
  if (packMsg && packMsg.pack === pack) {
    text(packMsg.text);
    btn('×', 'Hide this message', () => setPackMsg(null));
  }
}

// ---- rechecking replays: replay files picked by the player are played on the levels of the open
// tab as they are now (a pack read again from disk first), each on the level with its number, in a
// second copy of the game, so the level you left stays as it is. Results go in a list; the level
// list's own results aren't touched.
let checking = null;          // { stop, done, total, name }
let checker = null;           // that second copy of the game
let checkList = null;         // { pack, rows: [{ file, n, levelName, replay, note, res }] } shown under the bar
async function pickReplays(folder) {
  let files;
  const asFiles = list => [...list].filter(f => /\.(l2rp|json)$/i.test(f.name)).map(f => ({ path: f.webkitRelativePath || f.name, text: () => f.text() }));
  const fromHandles = async hs => (await filesFromHandles(hs, /\.(l2rp|json)$/i)).map(f => ({ path: f.path, text: async () => new TextDecoder().decode(await f.read()) }));
  try {
    if (folder && window.showDirectoryPicker) files = await fromHandles([await window.showDirectoryPicker({ id: 'l2mix-replays', mode: 'read' })]);
    else if (!folder && window.showOpenFilePicker) files = await fromHandles(await window.showOpenFilePicker({ id: 'l2mix-replays', multiple: true, types: [{ description: 'L2Mix replays', accept: { 'application/json': ['.l2rp', '.json'] } }] }));
    else {
      const inp = $(folder ? '#replay-pick-dir' : '#replay-pick');
      files = await new Promise(res => { inp.onchange = () => { res(asFiles(inp.files)); inp.value = ''; }; inp.oncancel = () => res(null); inp.click(); });
    }
  } catch (e) { if (e.name !== 'AbortError') console.warn(e); return; }
  if (!files) return;
  if (!files.length) { setPackMsg('No replay files (.l2rp) there.'); return; }
  checkReplayFiles(files);
}
async function checkReplayFiles(files) {
  if (checking) return;
  const pack = currentPack();
  // a pack that can be read from disk: check against the levels as they are there now
  const index = pack ? pack.index : data.levelIndex;
  const rows = [];
  for (const f of files) {
    const row = { file: f.path.split('/').pop(), n: null };
    let r = null; try { r = JSON.parse(await f.text()); } catch { }
    if (r?.format !== 'L2Mix-emu-replay') row.note = 'not an L2Mix replay';
    else {
      row.replay = r; row.n = r.level;
      const e = index.find(x => x.n === r.level);
      if (!e) row.note = `made on LEVEL${String(r.level).padStart(3, "0")}.DAT (“${r.levelName}”), which this tab doesn’t have`;
      else { row.levelName = e.name; if (normName(e.name) !== normName(r.levelName)) row.note = `made on “${r.levelName}”`; }
    }
    rows.push(row);
  }
  rows.sort((a, b) => (a.n ?? 1e9) - (b.n ?? 1e9) || a.file.localeCompare(b.file));
  checkList = { pack, rows };
  const todo = rows.filter(r => r.levelName);
  const job = checking = { stop: false, done: 0, total: todo.length, name: '' };
  setPackMsg(null); buildMenu();
  await new Promise(r => setTimeout(r, 20));
  try {
    checker ||= new L2Game({ ...pristine }, { log: () => {} }).boot();
    for (const row of todo) {
      if (job.stop) break;
      job.name = row.levelName; job.clock = ''; job.skip = false; buildPackBar();
      const res = await runReplay(checker, row.n, pack, row.replay, job);
      if (!res) break;      // stopped
      row.res = res; job.done++;
      buildCheckList();
    }
  } finally { checking = null; }
  buildPackBar(); buildCheckList();
}
const clockText = c => `${c[0]}:${c.slice(1)}`;     // the game's clock digits "mss"
// all saved: ✓; none: ✗; some: yellow, for the player to judge
const resClass = r => r.saved >= r.total ? 'all' : r.saved ? 'some' : 'none';
const resMark = r => ({ all: '✓', some: '•', none: '✗' })[resClass(r)];
function buildCheckList() {
  const el = $('#check-results'); el.innerHTML = '';
  const cl = checkList;
  if (!cl || cl.pack !== currentPack()) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  const done = cl.rows.filter(r => r.res), playable = cl.rows.filter(r => r.levelName).length;
  const head = document.createElement('div'); head.className = 'check-head';
  head.innerHTML = `<b>Replay check</b> <span></span> <button class="btn subtle" title="Close">×</button>`;
  head.querySelector('span').textContent = checking ? `${done.length} of ${playable} played…`
    : done.length === playable ? 'All replays finished.' : `Stopped after ${done.length} of ${playable}.`;
  head.querySelector('button').addEventListener('click', () => { if (checking) checking.stop = true; checkList = null; buildCheckList(); });
  el.appendChild(head);
  const table = document.createElement('table');
  for (const r of cl.rows) {
    const tr = document.createElement('tr');
    const cells = [r.levelName || '', r.file,
      r.res ? `${resMark(r.res)} saved ${r.res.saved}/${r.res.total}` : r.levelName ? (checking ? '…' : 'not played') : '',
      [r.res?.note, r.note].filter(Boolean).join('; ')];
    for (const c of cells) { const td = document.createElement('td'); td.textContent = c; tr.appendChild(td); }
    tr.className = r.res ? resClass(r.res) : 'skip';
    if (r.levelName && !checking) { tr.classList.add('play'); tr.title = 'Watch this replay on this level'; tr.addEventListener('click', () => playLevel(r.n, r.replay, cl.pack)); }
    table.appendChild(tr);
  }
  el.appendChild(table);
}

// Run a replay to the end of the level (in slices, so the page stays responsive).
// { saved, total }, or null if stopped.
async function runReplay(g, n, pack, r, job) {
  const key = levelFile(n).toUpperCase();
  const bytes = pack ? pack.levels[n] : pristine[key];
  if (!bytes) return { saved: 0, total: 0 };
  g.m.setFile(key, bytes);
  g.start(n, r.lemmings || 60);
  const inputs = r.inputs || [], last = inputs.length ? inputs[inputs.length - 1].f : 0;
  let i = 0, cur = { x: 160, y: 80, b: 0, k: 0, h: 0, d: 0 };
  // to the end of the level as the game decides it (everyone saved or gone, or the time is up),
  // however long after the replay's last click that is
  let lastShown = 0;
  try {
    while (!g.finished && g.frame < last + 20000) {     // only a safety net: the clock ends it before
      const t = performance.now();
      while (!g.finished && performance.now() - t < 25) {
        while (i < inputs.length && inputs[i].f <= g.frame) cur = inputs[i++];
        g.step({ x: cur.x, y: cur.y, buttons: cur.b, scroll: cur.k | 0, hold: cur.h | 0, dir: cur.d | 0 });
      }
      if (performance.now() - lastShown > 250) { job.clock = g.stats.timeLeft; buildPackBar(); lastShown = performance.now(); }
      await new Promise(res => setTimeout(res, 0));
      if (job.stop) return null;
      if (job.skip) { const st = g.stats; return { saved: st.saved, total: st.total, note: `skipped with ${clockText(st.timeLeft)} left` }; }
    }
  } catch (e) { console.warn(`replay check of level ${n}: the game halted`, e); return { saved: g.stats.saved, total: g.stats.total, note: 'the game halted' }; }
  const st = g.stats;
  return { saved: st.saved, total: st.total, note: st.timeLeft === '000' && st.saved < st.total ? 'time ran out' : '' };
}

function buildMenu() {
  buildTabs();
  buildPackBar();
  buildCheckList();
  showReplayPick();
  buildResume();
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
      li.dataset.n = n;
      li.innerHTML = `<span class="num">${k + 1}</span><span class="name"></span><span class="res"></span>`;
      li.querySelector('.name').textContent = e.name;
      li.title = `LEVEL${String(n).padStart(3, '0')}.DAT`;
      showResultIn(li, progKey(n, pack));
      li.addEventListener('click', () => playFromMenu(n, pack));
      ol.appendChild(li);
    });
    root.appendChild(div);
  }
}
function showResultIn(li, key) {
  const pr = progress[key], el = li.querySelector('.res');
  el.className = 'res ' + (pr ? medalFor(pr.saved, pr.total) : '');
  el.textContent = pr ? `${pr.saved}/${pr.total}` : '';
}
async function playFromMenu(n, pack) {
  const r = pendingReplay; pendingReplay = null; showReplayPick();
  playLevel(n, r, pack);
}
// Replays and levels are matched the NeoLemmix way: a replay plays on whatever
// level you load it on, and you decide whether that's the right one. (A pack's
// files change when someone fixes one level, so nothing ties a replay to an
// exact copy of a pack.) From the level list, a replay opens the level it was
// made on if one with the same number and name is loaded; otherwise you pick it.
let pendingReplay = null;   // loaded from the level list, waiting for a level to be picked
const normName = s => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();
const replayFrom = r => `“${r.levelName || 'level ' + r.level}”${r.pack ? ` (${r.pack.name})` : ''}`;
async function readReplay(file) {
  let r;
  try { r = JSON.parse(await file.text()); } catch { alert('That file isn’t an L2Mix replay.'); return null; }
  if (r?.format !== 'L2Mix-emu-replay') { alert('That replay was made by an older L2Mix version and can’t be played by the original-game engine.'); return null; }
  return r;
}
// The loaded level the replay names: { pack } (null: the game's own levels), or undefined.
// Its own pack first, then a pack of the same name, the open tab, the game, any pack.
function findReplayLevel(r) {
  const byId = r.pack ? packs.filter(p => p.id === r.pack.id) : [];
  const byName = r.pack ? packs.filter(p => p.name === r.pack.name) : [];
  for (const p of new Set([...byId, ...byName, currentPack(), null, ...packs])) {
    const e = (p ? p.index : data.levelIndex).find(x => x.n === r.level);
    if (e && normName(e.name) === normName(r.levelName)) return { pack: p };
  }
}
$('#menu-load-replay').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const r = await readReplay(f); if (!r) return;
  const hit = findReplayLevel(r);
  if (hit) { pendingReplay = null; await playLevel(r.level, r, hit.pack); }
  else { pendingReplay = r; buildMenu(); }
});
function showReplayPick() {
  const el = $('#replay-pick');
  el.classList.toggle('hidden', !pendingReplay);
  if (!pendingReplay) return;
  el.textContent = `Couldn’t find ${replayFrom(pendingReplay)} among your levels. Click the level to play this replay on. `;
  const b = document.createElement('button'); b.className = 'btn subtle'; b.textContent = 'Cancel';
  b.addEventListener('click', () => { pendingReplay = null; showReplayPick(); });
  el.appendChild(b);
}

// ---- a single level file, for playtesting a level that's being made: opened
// with "Open level file…", dropped onto the page, or given as ?file=URL by
// tools/playtest.mjs. It's played in place of the game's level in its tribe's
// first slot (or its own slot, for a LEVELnnn.DAT). Restart (R) reads the file
// again: if it changed, the level starts over in its new form, keeping the replay.
// src: { name, read: async () => Uint8Array }
function levelInfo(bytes, name) {
  try {
    const l = parseLevel(decompress(bytes), name);
    const m = /LEVEL(\d{3})\.DAT$/i.exec(name);
    return { n: m && +m[1] < TRIBES.length * 10 ? +m[1] : l.styleId < TRIBES.length ? l.styleId * 10 : 0, name: l.name };
  } catch (e) { alert(`${name} isn’t a Lemmings 2 level file (${e.message}).`); return null; }
}
const singlePack = (src, bytes, info) => ({ id: 'file', name: src.name, single: src, bytes, levels: { [info.n]: bytes }, index: [{ n: info.n, name: info.name }] });
async function openLevelSource(src, replay = null) {
  let bytes;
  try { bytes = await src.read(); } catch (e) { alert(`Couldn’t read ${src.name}: ${e.message}`); return false; }
  const info = levelInfo(bytes, src.name); if (!info) return false;
  pendingReplay = null; showReplayPick();
  await playLevel(info.n, replay, singlePack(src, bytes, info));
  return true;
}
const handleSource = h => ({ name: h.name, read: async () => new Uint8Array(await (await h.getFile()).arrayBuffer()) });
const fileSource = f => ({ name: f.name, read: async () => new Uint8Array(await f.arrayBuffer()) });
function urlLevelSource(url) {
  return { url, name: decodeURIComponent(url.split(/[/\\]/).pop() || url), read: async () => {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    return new Uint8Array(await r.arrayBuffer());
  } };
}
// A drop of exactly one .dat file: a promise of its source (a file handle where the
// browser gives one, so it can be read again later), else null. Must run before any await.
function droppedLevelFile(dt) {
  const items = [...(dt.items || [])].filter(i => i.kind === 'file');
  if (items.length !== 1) return null;
  const f = items[0].getAsFile();
  if (!f || !/\.dat$/i.test(f.name) || items[0].webkitGetAsEntry?.()?.isDirectory) return null;
  const h = items[0].getAsFileSystemHandle?.();
  return h ? h.then(x => x?.kind === 'file' ? handleSource(x) : fileSource(f), () => fileSource(f)) : Promise.resolve(fileSource(f));
}
$('#btn-open-level').addEventListener('click', async () => {
  if (window.showOpenFilePicker) {
    // a file handle can be read again after the file changes (Chrome, Edge)
    let h;
    try { [h] = await window.showOpenFilePicker({ id: 'l2mix-level', types: [{ description: 'Lemmings 2 level', accept: { 'application/octet-stream': ['.dat'] } }] }); }
    catch (e) { if (e.name !== 'AbortError') console.warn(e); return; }
    openLevelSource(handleSource(h));
  } else $('#open-level').click();
});
$('#open-level').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) openLevelSource(fileSource(f)); });
async function reloadSingle() {
  const p = G.pack, s = G.session;
  let bytes = null;
  try { bytes = await p.single.read(); } catch (e) { console.warn('could not read the level file again', e); }
  const same = bytes && bytes.length === p.bytes.length && bytes.every((v, i) => v === p.bytes[i]);
  if (!bytes || same) {
    show('game'); layout();
    s.seek(0); hideOverlay();
    note(bytes ? 'LEVEL UNCHANGED' : 'FILE UNREADABLE');
    return;
  }
  const info = levelInfo(bytes, p.single.name); if (!info) return;
  await playLevel(info.n, s.toReplay(), singlePack(p.single, bytes, info));
  note('RELOADED FROM DISK');
}
// tools/playtest.mjs: running it again while this page is open sends the new level here
// (no new tab). The same file again is reloaded like R: the level starts over, keeping the replay.
async function listenPlaytest() {
  if (!window.EventSource || !/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) return;
  try { if (!(await fetch('/__l2mix-playtest')).ok) return; } catch { return; }    // not the playtest server
  const es = new EventSource('/__l2mix-events');
  es.onmessage = async ev => {
    let file; try { file = JSON.parse(ev.data).file; } catch { return; }
    if (typeof file !== 'string' || !file.startsWith('/level/')) return;
    history.replaceState(null, '', '?file=' + encodeURIComponent(file));
    $('#help').classList.add('hidden');
    if (G.session && G.pack?.single?.url === file) await reloadSingle();
    else await openLevelSource(urlLevelSource(file));
  };
}
// a message on the control strip for a couple of seconds
function note(text) { G.note = { text, until: performance.now() + 2500 }; }

// ---------------------------------------------------------------- game
const G = {
  session: null, levelNum: 0, paused: false, speed: 1, scale: 3, acc: 0, last: 0,
  mouse: { x: 160, y: 80, inside: false, b: 0 }, pendingClick: 0, rewinding: false, keys: new Set(), panelKey: null,
  ctx: null, img: null, buf: null, off: null, offCtx: null, resultShown: false, takeover: false,
  panel: new Panel(), uiCtx: null, uiImg: null,
  physics: localStorage.getItem('l2mix-physics') === '1',   // clear-physics view [C]
  shadows: localStorage.getItem('l2mix-shadows') !== '0',   // skill shadows [S]
  shadow: null,
  states: null,      // save states of the level being played, see newStates()
  statesOpen: localStorage.getItem('l2mix-states') === '1',
};
// Direction select (NeoLemmix): hold Z to only pick left-facing lemmings, X for right-facing.
const held = id => isHeld(id, G.keys);
const dirSelect = () => held('dirLeft') && !held('dirRight') ? -1 : held('dirRight') && !held('dirLeft') ? 1 : 0;
// Skill slots on the game's own panel (8 buttons, 32 px wide, along the bottom)
const SKILL_SLOT = i => ({ x: 16 + 32 * i, y: 184 });
const FAN_BUTTON = { x: 272, y: 188 };     // bottom left of the four buttons right of the skills (selects 10)

// Back to the level list. The level stays as it is: Resume (or Esc) goes back to it.
function leaveGame() {
  hideOverlay(); G.paused = true; G.rewinding = false;
  buildMenu(); show('menu');
}
function buildResume() {
  const b = $('#btn-resume'), ok = canResume();
  b.classList.toggle('hidden', !ok);
  if (ok) {
    b.textContent = `▶ Resume “${game.levelName}”`;
    b.title = `Back to the level you left, at frame ${G.session.frame}, paused [${keysLabel('menu')}]`;
  }
}
// only a level that's still going: a finished one would just show its result again
const canResume = () => !!G.session && !G.session.finished;
function resumeGame() {
  if (!canResume()) return;
  show('game'); layout();
  G.paused = true; G.acc = 0;
}
$('#btn-resume').addEventListener('click', resumeGame);

async function playLevel(n, replay = null, pack = null) {
  const lemmings = replay?.lemmings || Math.max(1, Math.min(60, +$('#opt-lems').value || 60));
  if (checking) checking.stop = true;      // the replay check would slow the game down
  show('game');
  $('#overlay').innerHTML = '<div class="box">Loading level…</div>';
  $('#overlay').classList.remove('hidden');
  await new Promise(r => setTimeout(r, 20));
  useLevelFile(n, pack);
  G.pack = pack;
  game.start(n, lemmings);
  G.session = new EmuSession(game);
  G.states = newStates();          // save states only live as long as this level's session
  buildStates();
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
  return (held('scrollLeft') ? 1 : 0) | (held('scrollRight') ? 2 : 0) | (held('scrollUp') ? 4 : 0) | (held('scrollDown') ? 8 : 0);
}
function liveInput() {
  const k = scrollBits();
  // keys 1-8: one frame of clicking the matching skill button on the game's panel
  const d = dirSelect();
  if (G.panelKey) { const p = G.panelKey; G.panelKey = null; return { x: p.x, y: p.y, b: 1, k, h: 0, d }; }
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
    // A roper or archer that's aiming reads the button (which the game takes in at the
    // end of the frame it's pressed in) only in a frame where the lemmings move, so then
    // the second frame of the click is a normal one: the shot goes off, and the level
    // moves on by that one frame. One still getting ready ignores clicks, so first the
    // level runs on until it aims (what its shadow showed).
    const fire = bit === 1 && y < game.view.viewH && game.aimingLemmings(true).length > 0 &&
      game.readyAim(x, y, inp => s.step({ x, y, b: 0, k: 0, h: 0, d }));
    s.step({ x, y, b: bit, k: 0, h: 1, d });
    s.step({ x, y, b: 0, k: 0, h: fire ? 0 : 1, d });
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
  if (G.physics) { game.renderPhysics(G.buf); drawTeleporterLabels(G.buf); } else game.render(G.buf);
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
      x <= 0 || y <= 0 || x >= SCREEN_W || y >= game.view.viewH) { sh.cancel(); return; }
  // a roper or archer waiting for its second click (or getting ready for it): show where a click
  // right here would send the hook or the arrow (anywhere on the level, not just over a lemming)
  if (game.aimingLemmings(true).length) sh.request(`aim:${x},${y},${d}`, s.frame, { x, y, dir: d, aim: true });
  else if (skill >= 0 && game.lemmingAt(x, y, d)) sh.request(`${x},${y},${skill},${d}`, s.frame, { x, y, dir: d });
  else { sh.cancel(); return; }
  sh.work(G.paused ? 12 : 5);
}
// small arrow under the cursor while direction select is held
function drawDirMark() {
  const c = G.ctx, k = G.scale, d = dirSelect(), x = (G.mouse.x + .5) * k, y = (G.mouse.y + 9) * k;
  c.fillStyle = '#ffe060';
  c.beginPath(); c.moveTo(x + d * 4 * k, y); c.lineTo(x - d * 2 * k, y - 3 * k); c.lineTo(x - d * 2 * k, y + 3 * k); c.closePath(); c.fill();
}

// Clear physics view: each teleporter gets a badge with its pair's number, so a
// lemming entering one comes out of the other with the same number (both ways).
// "?" marks one that goes nowhere (unpaired, or past the game's limit of 10).
const PAIR_COLORS = [[255, 228, 64], [80, 228, 255], [255, 136, 224], [160, 255, 112], [255, 168, 72]];
function drawTeleporterLabels(buf) {
  const objs = game.physicsObjs; if (!objs) return;
  const v = game.view, rgb = (r, g, b) => 0xff000000 | (b << 16) | (g << 8) | r;
  const put = (x, y, c) => { if (x >= 0 && y >= 0 && x < SCREEN_W && y < v.viewH) buf[y * SCREEN_W + x] = c; };
  for (const t of objs.teleporters) {
    const ch = t.pair ? String(t.pair) : '?';
    const col = t.pair ? rgb(...PAIR_COLORS[(t.pair - 1) % PAIR_COLORS.length]) : rgb(160, 160, 160);
    const cx = t.x + 8 - v.dx, top = t.y + 2 - v.dy, x0 = cx - 4;
    for (let y = -1; y < 10; y++) for (let x = -1; x < 8; x++)
      put(x0 + x, top + y, y < 0 || y > 8 || x < 0 || x > 6 ? rgb(0, 0, 0) : col);
    const g = FONT[ch];
    for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) if (g[r] & (16 >> c)) put(x0 + 1 + c, top + 1 + r, rgb(0, 0, 0));
  }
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
  if (G.statesOpen) on.add('states');
  let status = '', statusColor = 'yellow';
  if (G.rewinding) status = 'REWIND';
  else if (G.halted != null && s.frame >= G.halted - 1) { status = 'GAME HALTED - REWIND'; statusColor = 'red'; }
  else if (s.finished) status = 'LEVEL OVER';
  else if (G.paused) status = 'PAUSED';
  else if (G.speed > 1) status = 'FAST X4';
  if (G.note && performance.now() < G.note.until && !G.rewinding) status = G.note.text;
  const d = dirSelect();
  if (d && !G.rewinding) status = (status ? status + '  ' : '') + (d < 0 ? '< LEFT ONLY' : 'RIGHT ONLY >');
  const replay = s.inReplay && !G.takeover;
  G.panel.draw({
    left: `FRAME ${s.frame}  ${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}`,
    status, statusColor,
    right: replay ? 'REPLAY' : `OUT ${st.released} IN ${st.saved}/${st.total}`, rightColor: replay ? 'yellow' : 'text', on,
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
  if (!G.pack?.single && (!prev || st.saved > prev.saved)) { progress[key] = { saved: st.saved, total: st.total }; saveProgress(); }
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
    case 'restart': if (G.pack?.single) reloadSingle(); else { s.seek(0); hideOverlay(); } break;
    case 'save': saveReplay(); break;
    case 'load': $('#game-load-replay').click(); break;
    case 'help': $('#help').classList.toggle('hidden'); break;
    case 'sound': audio.setMuted(!audio.muted); break;
    case 'phys': G.physics = !G.physics; localStorage.setItem('l2mix-physics', G.physics ? '1' : ''); break;
    case 'shadow': G.shadows = !G.shadows; localStorage.setItem('l2mix-shadows', G.shadows ? '1' : '0'); break;
    case 'menu': G.paused = true; leaveGame(); break;
    case 'saveState': saveState(); break;
    case 'loadState': loadState(lastState()); break;
    case 'states': toggleStates(); break;
  }
}
function hideOverlayIfRewound() { if (!G.session.finished) hideOverlay(), G.paused = true; }

// ---- save states: a few snapshots of the level being played (the whole machine plus the
// replay as it was), to go back to. They belong to the level's session: leaving with Esc and
// resuming keeps them, starting a level (or this one again from the level list) drops them.
const STATE_SLOTS = 5;
const newStates = () => ({ slots: Array(STATE_SLOTS).fill(null), last: -1, undo: null, seq: 0 });
function captureState() {
  const s = G.session, st = s.saveState(), stats = game.stats;
  // a thumbnail of the game screen (without shadows or the physics view)
  const cv = document.createElement('canvas'); cv.width = SCREEN_W; cv.height = SCREEN_H;
  const cx = cv.getContext('2d'), img = cx.createImageData(SCREEN_W, SCREEN_H);
  game.render(new Uint32Array(img.data.buffer)); cx.putImageData(img, 0, 0);
  return { ...st, thumb: cv, saved: stats.saved, out: stats.released, total: stats.total, seq: ++G.states.seq };
}
// into slot `i`, or the first free slot, or over the oldest
function saveState(i = null) {
  const S = G.states; if (!S) return;
  if (i == null) {
    i = S.slots.findIndex(x => !x);
    if (i < 0) i = S.slots.reduce((o, x, j) => x.seq < S.slots[o].seq ? j : o, 0);
  }
  S.slots[i] = captureState(); S.last = i;
  note(`STATE ${i + 1} SAVED`);
  buildStates();
}
// the highlighted state (last saved or loaded), or else the newest
function lastState() {
  const S = G.states;
  return S.last >= 0 && S.slots[S.last] ? S.last : S.slots.reduce((o, x, j) => x && (o < 0 || x.seq > S.slots[o].seq) ? j : o, -1);
}
// i: a slot, or 'undo' for where the last load came from
function loadState(i) {
  const S = G.states, st = i === 'undo' ? S?.undo : S?.slots[i];
  if (!st) { note(S?.slots.some(Boolean) ? 'EMPTY SLOT' : 'NO STATE SAVED YET'); return; }
  const s = G.session;
  try {
    // where we were goes to the undo entry (loading by mistake loses nothing), unless that's
    // a slot's state, untouched since it was loaded: then the undo entry keeps the better place
    const L = S.loadedAt;
    const inSlot = L && L.frame === s.frame && L.inputs === s.inputs && S.slots.includes(L.st);
    const here = inSlot && i !== 'undo' ? S.undo : captureState();
    s.loadState(st);
    S.undo = here;
    S.loadedAt = { frame: s.frame, inputs: s.inputs, st };
  } catch (e) { gameHalted(e); return; }
  if (i !== 'undo') S.last = i;
  G.shadow.cancel(); G.takeover = false; G.rewinding = false; G.acc = 0; G.halted = null;
  if (G.resultShown) { hideOverlay(); G.paused = true; }
  note(i === 'undo' ? 'LOAD UNDONE' : `STATE ${i + 1} LOADED`);
  buildStates();
}
function deleteState(i) { const S = G.states; S.slots[i] = null; if (S.last === i) S.last = -1; buildStates(); }
function toggleStates(open = !G.statesOpen) {
  G.statesOpen = open; localStorage.setItem('l2mix-states', open ? '1' : '');
  buildStates();
}
function buildStates() {
  const box = $('#states'), S = G.states;
  box.classList.toggle('hidden', !G.statesOpen || !S);
  if (!S || !G.statesOpen) return;
  const k = id => keysLabel(id) || 'no key';
  $('#states-hint').textContent = `Click one to go back to it. ${k('saveState')}: save, ${k('loadState')}: load the highlighted one. They last until you play another level.`;
  const ol = $('#states-list'); ol.innerHTML = '';
  const clock = f => { const t = f / FRAMES_PER_SEC; return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`; };
  const row = (st, label, cls, onLoad, acts) => {
    const li = document.createElement('li'); li.className = cls;
    const num = document.createElement('span'); num.className = 'num'; num.textContent = label;
    li.appendChild(num);
    if (st) li.appendChild(st.thumb);
    const info = document.createElement('span'); info.className = 'info';
    info.innerHTML = st ? `frame ${st.frame} · ${clock(st.frame)}<br>${st.finished ? 'level over' : 'out ' + st.out} · in ${st.saved}/${st.total}` : 'empty: click to save here';
    li.appendChild(info);
    const a = document.createElement('span'); a.className = 'acts';
    for (const [text, title, f] of acts) {
      const b = document.createElement('button'); b.textContent = text; b.title = title;
      b.addEventListener('click', e => { e.stopPropagation(); f(); });
      a.appendChild(b);
    }
    li.appendChild(a);
    li.addEventListener('click', onLoad);
    ol.appendChild(li);
  };
  S.slots.forEach((st, i) => row(st, i + 1, (st ? '' : 'empty') + (i === S.last && st ? ' last' : ''),
    st ? () => loadState(i) : () => saveState(i),
    st ? [['⤓', 'Save the current moment here instead', () => saveState(i)], ['×', 'Delete this state', () => deleteState(i)]] : []));
  if (S.undo) row(S.undo, '↶', 'undo', () => loadState('undo'), [['×', 'Forget it', () => { S.undo = null; buildStates(); }]]);
  if (S.undo) ol.lastChild.title = 'Where you were before the last load';
}
// clicking the list shouldn't take the keyboard focus (Space would press the button again)
$('#states').addEventListener('mousedown', e => e.preventDefault());
$('#states-close').addEventListener('click', () => toggleStates(false));
onBindingsChange(buildStates);
// the control strip under the game
const uiCv = $('#ui');
const uiPos = e => { const r = uiCv.getBoundingClientRect(); return [Math.floor((e.clientX - r.left) / G.scale), Math.floor((e.clientY - r.top) / G.scale)]; };
uiCv.addEventListener('mousemove', e => {
  const b = G.panel.hit(...uiPos(e));
  G.panel.hover = b?.act || null; uiCv.title = b ? `${b.tip}${keysLabel(b.act) ? `  [${keysLabel(b.act)}]` : ''}` : '';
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
  if (G.pack && !G.pack.single) r.pack = { id: G.pack.id, name: G.pack.name };
  const blob = new Blob([JSON.stringify(r)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${G.pack && !G.pack.single ? G.pack.name.replace(/[^\w\- ]+/g, '') + ' ' : ''}${String(G.levelNum).padStart(3, '0')} ${game.levelName.replace(/[^\w\- ]+/g, '')}.l2rp`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$('#game-load-replay').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const r = await readReplay(f); if (!r) return;
  // it plays on this level; ask only when it names a different one
  if (normName(r.levelName) !== normName(game.levelName) &&
      !confirm(`This replay was made on ${replayFrom(r)}. Play it on this level (“${game.levelName}”) anyway?`)) return;
  // the lemming count is part of the level's start, so a different one needs a restart
  if ((r.lemmings || 60) !== game.lemmings) await playLevel(G.levelNum, r, G.pack);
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

// ---- keys and extra mouse buttons (rebindable, see keys.js). G.keys holds what's
// pressed: key codes and "Mouse3".."Mouse5", for the held actions.
function press(id, e) {
  const s = G.session;
  // a button on the game's own panel: one frame of clicking it
  const btn = /^skill[1-8]$/.test(id) ? SKILL_SLOT(+id.slice(-1) - 1) : id === 'fan' ? FAN_BUTTON : null;
  if (btn) {
    if (e?.repeat) return;
    G.panelKey = btn;
    if (s?.inReplay) G.takeover = true;
    // paused: select it right away (without the level moving) so the selection shows
    if (G.paused && !s.finished) { G.panelKey = null; pausedClick(btn.x, btn.y, 1); }
    return;
  }
  if (id.startsWith('scroll')) { if (s?.inReplay && !G.takeover) G.takeover = true; return; }
  if (id === 'dirLeft' || id === 'dirRight') return;      // held: read each frame
  if (id === 'rewind') { G.rewinding = true; return; }
  if (id === 'help') { $('#help').classList.toggle('hidden'); return; }
  if (id === 'menu' && !$('#help').classList.contains('hidden')) { $('#help').classList.add('hidden'); return; }
  if (e?.repeat && !['back1', 'fwd1', 'back10', 'fwd10'].includes(id)) return;
  act(id);
}
function release(code) {
  G.keys.delete(code);
  if (G.rewinding && releases('rewind', code) && !held('rewind')) { G.rewinding = false; if (G.session) hideOverlayIfRewound(); }
}
const inGame = () => !$('#screen-game').classList.contains('hidden') && G.session;
window.addEventListener('keydown', e => {
  if (G.capture) {
    // a modifier alone binds when it's let go; with another key it's part of the combination
    e.preventDefault();
    if (/^(Control|Alt|Shift|Meta|OS)(Left|Right)$/.test(e.code)) G.captureMod = e.code;
    else captureBinding(e.code === 'Escape' ? null : comboOf(e));
    return;
  }
  if (e.target.tagName === 'INPUT') return;
  const id = actionFor(comboOf(e));
  if (!inGame()) {
    if (id === 'help' || e.code === 'Escape' && !$('#help').classList.contains('hidden')) { e.preventDefault(); press(id === 'help' ? 'help' : 'menu'); }
    // the level select key on the level list: back to the level that was left
    else if (id === 'menu' && canResume() && !$('#screen-menu').classList.contains('hidden')) { e.preventDefault(); resumeGame(); }
    return;
  }
  G.keys.add(e.code);
  if (!id) return;
  e.preventDefault();
  press(id, e);
});
window.addEventListener('keyup', e => {
  if (G.capture && G.captureMod === e.code) captureBinding(e.code);
  release(e.code);
});
window.addEventListener('blur', () => { G.rewinding = false; G.mouse.b = 0; G.keys.clear(); });
// middle / back / forward buttons, when bound (left and right go to the game)
window.addEventListener('mousedown', e => {
  const b = mouseBinding(e.button); if (!b) return;
  if (G.capture) { e.preventDefault(); captureBinding(b); return; }
  const id = actionFor(b);
  if (!id || !inGame()) return;
  e.preventDefault();
  G.keys.add(b); press(id);
}, true);
window.addEventListener('mouseup', e => {
  const b = mouseBinding(e.button); if (!b) return;
  if (actionFor(b) && inGame()) e.preventDefault();      // the back / forward buttons would leave the page
  release(b);
}, true);
window.addEventListener('auxclick', e => { if (mouseBinding(e.button) && actionFor(mouseBinding(e.button))) e.preventDefault(); });

// ---- the controls window: what each key does, and rebinding them
function buildHelp() {
  const tb = $('#help-keys'); tb.innerHTML = '';
  for (const a of ACTIONS) {
    const tr = document.createElement('tr');
    const keys = document.createElement('td'), what = document.createElement('td');
    what.textContent = a.label;
    for (const b of bindingsOf(a.id)) {
      const chip = document.createElement('span'); chip.className = 'key';
      chip.textContent = bindingName(b);
      const x = document.createElement('button'); x.textContent = '×'; x.title = 'Remove this key';
      x.addEventListener('click', () => removeBinding(a.id, b));
      chip.appendChild(x); keys.appendChild(chip);
    }
    const add = document.createElement('button'); add.className = 'key-add';
    const capturing = G.capture === a.id;
    add.textContent = capturing ? 'press a key…' : '+';
    add.title = capturing ? 'Press a key or the middle / back / forward mouse button. Esc cancels.' : 'Add a key';
    add.classList.toggle('capturing', capturing);
    add.addEventListener('click', e => { e.stopPropagation(); G.capture = capturing ? null : a.id; G.captureMod = null; buildHelp(); });
    keys.appendChild(add);
    tr.append(keys, what); tb.appendChild(tr);
  }
}
function captureBinding(b) {
  const id = G.capture; G.capture = null; G.captureMod = null;
  if (b) addBinding(id, b); else buildHelp();
}
onBindingsChange(buildHelp);
$('#help-reset').addEventListener('click', () => { if (confirm('Put all keys back to the defaults?')) resetBindings(); });
$('#help-close').addEventListener('click', () => { G.capture = null; $('#help').classList.add('hidden'); });
$('#btn-controls').addEventListener('click', () => $('#help').classList.toggle('hidden'));
buildHelp();

// browsers only start audio after a click or key press
for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, () => { if (game && hasSound) audio.ensure(game.m); }, true);

boot().catch(e => { console.error(e); show('load'); $('#load-status').textContent = 'Error: ' + e.message; });
