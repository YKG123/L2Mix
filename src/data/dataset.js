// Loads the original Lemmings 2 data from a file source.
// `source.read(path)` -> Promise<Uint8Array|null>; paths are case-insensitive,
// '/'-separated and relative to the Lemmings 2 install folder.
import { decompress } from './gscm.js';
import { parseStyle, STYLE_NAMES } from './style.js';
import { parseLevel } from './level.js';
import { parseVlemms } from './vlemms.js';
import { parseIcons, parseIFFPalettes } from './gfx.js';

export const TRIBES = STYLE_NAMES.map((s, i) => ({
  id: i, style: s,
  name: s[0].toUpperCase() + s.slice(1),
  levels: Array.from({ length: 10 }, (_, k) => i * 10 + k),
}));
export const PRACTICE_LEVELS = [904, 906, 908, 910];
export const levelFile = n => `LEVELS/LEVEL${String(n).padStart(3, '0')}.DAT`;

export class DataSet {
  constructor(source) {
    this.source = source;
    this.styles = new Map();
    this.levels = new Map();
  }
  async raw(path) {
    const b = await this.source.read(path);
    if (!b) throw new Error(`Missing file: ${path}`);
    return decompress(b);
  }
  async init() {
    this.vlemms = parseVlemms(await this.raw('VLEMMS.DAT'));
    try {
      this.icons = parseIcons(await this.raw('ICONS.DAT'));
      this.guiPalettes = parseIFFPalettes(await this.raw('FRONTEND/GFXIFFS/PREFS.IFF'));
    } catch (e) { console.warn('GUI graphics unavailable', e); this.icons = null; }
    // Index all levels (names + skills) for the level browser.
    this.levelIndex = [];
    for (const t of TRIBES) for (const n of t.levels) this.levelIndex.push({ n, tribe: t.id });
    for (const n of PRACTICE_LEVELS) this.levelIndex.push({ n, tribe: -1 });
    await Promise.all(this.levelIndex.map(async e => {
      try { const l = await this.level(e.n); e.name = l.name; e.style = l.mapStyle; }
      catch { e.missing = true; }
    }));
    this.levelIndex = this.levelIndex.filter(e => !e.missing);
    return this;
  }
  async level(n) {
    if (!this.levels.has(n)) this.levels.set(n, parseLevel(await this.raw(levelFile(n)), levelFile(n)));
    return this.levels.get(n);
  }
  async style(id) {
    if (!this.styles.has(id)) {
      const name = STYLE_NAMES[id];
      this.styles.set(id, parseStyle(await this.raw(`STYLES/${name.toUpperCase()}.DAT`), name));
    }
    return this.styles.get(id);
  }
}

// --- sources -------------------------------------------------------------
// From a list of browser File objects (e.g. <input webkitdirectory>).
export function filesSource(fileList) {
  const map = new Map(), byName = new Map();
  for (const f of fileList) {
    const rel = (f.webkitRelativePath || f.relPath || f.name).replace(/\\/g, '/');
    // index every suffix of the path, so it doesn't matter which folder level was picked
    const parts = rel.split('/');
    for (let i = 0; i < parts.length; i++) map.set(parts.slice(i).join('/').toUpperCase(), f);
    // fall back to bare file names (all the files L2Mix needs have unique names)
    byName.set(f.name.toUpperCase(), f);
  }
  const get = p => map.get(p.toUpperCase()) || byName.get(p.split('/').pop().toUpperCase());
  return {
    count: fileList.length,
    has: p => !!get(p),
    async read(p) {
      const f = get(p);
      return f ? new Uint8Array(await f.arrayBuffer()) : null;
    },
  };
}

// From an in-memory map {PATH: Uint8Array} (IndexedDB cache).
export function memorySource(obj) {
  return { has: p => p.toUpperCase() in obj, read: async p => obj[p.toUpperCase()] || null };
}

// The set of original files the player needs (cached in the browser):
// the game's own code modules and data, plus the level/style files.
export const NEEDED_FILES = [
  'AUTORUN.RKO', 'VGA.RKO', 'TEXT.RKO', 'LOAD.RKO', 'PROCESS.RKO', 'L2.RKO', 'BOBS256.RKO', 'GAL.RKO',
  'L2.INI', 'MASKS.DAT', 'INTERN.DAT', 'POINTER.DAT', 'PANEL.DAT',
  'VLEMMS.DAT', 'ICONS.DAT', 'FRONTEND/GFXIFFS/PREFS.IFF',
  ...STYLE_NAMES.map(s => `STYLES/${s.toUpperCase()}.DAT`),
  ...TRIBES.flatMap(t => t.levels).concat(PRACTICE_LEVELS).map(levelFile),
];

// Optional: the game's AdLib music and Sound Blaster effects drivers and samples.
export const SOUND_FILES = ['MUSIC/ADLIB.BIN', 'MUSIC/SBLAST.BIN', 'MUSIC/SBLAST.VOC'];
