// Custom level packs: fan-made sets of LEVELnnn.DAT files that replace the
// game's own LEVELS folder (usually all 120, LEVEL000..LEVEL119, in the same
// tribe order). A pack file carries no name, so it's named after its zip or
// folder, and can be renamed.
//   pack = { id, name, levels: { n: Uint8Array }, index: [{ n, name, style }],
//            kind: 'zip' | 'dir', source?: where to read it again (see packsFrom) }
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

// Packs from what the player picked or dropped: files and folders, any number.
// files: [{ path (relative, '/'-separated), read: async () => Uint8Array,
//           handle? (its FileSystemFileHandle), dir? (its folder's FileSystemDirectoryHandle) }]
// Every .zip is a pack, and so is every folder that holds LEVELnnn.DAT files
// (so a folder full of packs gives one pack per subfolder or zip). Loose level
// files picked together make one pack. A pack whose files can be read again
// (Chrome, Edge: file system handles) gets a `source` for refresh().
export async function packsFrom(files, inflateRaw) {
  const out = [], byDir = new Map();
  for (const f of files) {
    if (/\.zip$/i.test(f.path)) {
      const entries = await readZip(await f.read(), inflateRaw);
      const p = await makePack(entries, packNameFrom(f.path), { empty: `No Lemmings 2 levels (LEVELnnn.DAT files) in ${f.path}.` }).catch(e => ({ error: e }));
      if (p.error) { out.push(p); continue; }
      p.kind = 'zip';
      if (f.handle) p.source = { kind: 'zip', handle: f.handle };
      out.push(p);
    } else if (LEVEL_RE.test(f.path)) {
      const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
      if (!byDir.has(dir)) byDir.set(dir, []);
      byDir.get(dir).push(f);
    }
  }
  for (const [dir, list] of byDir) {
    const name = dir ? packNameFrom(dir) : 'Level pack';
    const p = await makePack(list.map(f => ({ name: f.path, read: f.read })), name).catch(e => ({ error: e }));
    if (p.error) { out.push(p); continue; }
    p.kind = 'dir';
    if (list.every(f => f.dir) && list.every(f => f.dir === list[0].dir)) p.source = { kind: 'dir', handle: list[0].dir };
    else if (list.every(f => f.handle)) p.source = { kind: 'files', handles: list.map(f => f.handle) };
    out.push(p);
  }
  const ok = out.filter(p => !p.error);
  if (!ok.length) throw out.find(p => p.error)?.error || new Error('No Lemmings 2 levels (LEVELnnn.DAT files) or level pack zips found there.');
  return ok;
}

// The level files of a pack's source, read again from disk: { n: Uint8Array }.
export async function readSource(source, inflateRaw) {
  const levels = {};
  const take = async (name, read) => { const m = LEVEL_RE.exec(name); if (m) levels[+m[1]] = await read(); };
  const bytesOf = async h => new Uint8Array(await (await h.getFile()).arrayBuffer());
  if (source.kind === 'dir') {
    for await (const h of source.handle.values()) if (h.kind === 'file') await take(h.name, () => bytesOf(h));
  } else if (source.kind === 'zip') {
    for (const e of await readZip(await bytesOf(source.handle), inflateRaw)) await take(e.name, e.read);
  } else if (source.kind === 'files') {
    for (const h of source.handles) await take(h.name, () => bytesOf(h));
  }
  return levels;
}

// Put freshly read levels into a pack (keeping its id, so results stay with it).
// Returns the level numbers that changed, appeared or went away.
export function replaceLevels(pack, levels) {
  const old = pack.levels, same = (a, b) => a && b && a.length === b.length && a.every((v, i) => v === b[i]);
  const changed = [], added = [], removed = [];
  for (const k of Object.keys(levels).map(Number)) if (!old[k]) added.push(k); else if (!same(old[k], levels[k])) changed.push(k);
  for (const k of Object.keys(old).map(Number)) if (!levels[k]) removed.push(k);
  pack.levels = levels;
  indexPack(pack);
  for (const k of added) if (!pack.levels[k]) removed.push(k);   // added, but doesn't parse
  return { changed, added: added.filter(k => pack.levels[k]), removed };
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
