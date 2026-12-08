// Custom level packs: fan-made sets of LEVELnnn.DAT files that replace the
// game's own LEVELS folder (usually all 120, LEVEL000..LEVEL119, in the same
// tribe order). A pack file carries no name, so it's named after its zip or
// folder, and can be renamed.
//   pack = { id, name, levels: { n: Uint8Array }, index: [{ n, name, style }] }
import { readZip } from './zip.js';
import { decompress } from './gscm.js';
import { parseLevel } from './level.js';

const LEVEL_RE = /(?:^|\/)LEVEL(\d{3})\.DAT$/i;
const SMALL = new Set(['a', 'an', 'and', 'at', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);

// "lemmings 2 tribes of steel.zip" -> "Lemmings 2 Tribes of Steel"
export function packNameFrom(fileName) {
  const base = fileName.replace(/\\/g, '/').split('/').pop().replace(/\.zip$/i, '').replace(/[_]+/g, ' ').trim();
  return base.split(/\s+/).map((w, i) => i && SMALL.has(w.toLowerCase()) ? w.toLowerCase()
    : w[0].toUpperCase() + w.slice(1)).join(' ') || 'Level pack';
}

// files: [{ name (path inside the zip or folder), read: async () => Uint8Array }]
export async function makePack(files, name, opts = {}) {
  const levels = {};
  for (const f of files) {
    const m = LEVEL_RE.exec(f.name);
    if (m) levels[+m[1]] = await f.read();
  }
  const pack = { id: packId(levels), name, levels };
  indexPack(pack);
  if (!pack.index.length) throw new Error(opts.empty || 'No Lemmings 2 levels (LEVELnnn.DAT files) found in it.');
  return pack;
}

// From what the player picked: one .zip, or level files (e.g. a folder).
export async function packFromPicked(fileList, inflateRaw) {
  const list = [...fileList];
  const zip = list.find(f => /\.zip$/i.test(f.name));
  if (zip) {
    const entries = await readZip(new Uint8Array(await zip.arrayBuffer()), inflateRaw);
    return makePack(entries, packNameFrom(zip.name));
  }
  const rel = f => (f.webkitRelativePath || f.name).replace(/\\/g, '/');
  const folder = rel(list[0] || { name: '' }).split('/');
  const name = folder.length > 1 ? packNameFrom(folder[folder.length - 2]) : 'Level pack';
  return makePack(list.map(f => ({ name: rel(f), read: async () => new Uint8Array(await f.arrayBuffer()) })), name);
}

// The level list of a pack (names, styles); levels that don't parse are left out.
export function indexPack(pack) {
  pack.index = [];
  for (const k of Object.keys(pack.levels).map(Number).sort((a, b) => a - b)) {
    try { const l = parseLevel(decompress(pack.levels[k]), `LEVEL${k}`); pack.index.push({ n: k, name: l.name, style: l.mapStyle }); }
    catch { delete pack.levels[k]; }
  }
  return pack;
}

// The same levels give the same id, so loading a pack again finds it (and its progress).
function packId(levels) {
  let h = 0x811c9dc5;
  for (const k of Object.keys(levels).map(Number).sort((a, b) => a - b)) {
    h = Math.imul(h ^ k, 0x01000193);
    for (const b of levels[k]) h = Math.imul(h ^ b, 0x01000193);
  }
  return 'p' + (h >>> 0).toString(36);
}
