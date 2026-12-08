// L2 tribe style (STYLES/*.DAT, FORM type L2VG).
import { parseForm, Reader } from './form.js';
import { decodeLayers, linearTile } from './sprite.js';

export const STYLE_NAMES = ['classic', 'beach', 'caveman', 'circus', 'egyptian', 'highland',
  'medieval', 'outdoor', 'polar', 'shadow', 'space', 'sports'];

// Background colours used for each tribe (from the DOS palette, approx).
export const STYLE_BG = {
  classic: [0, 0, 0], beach: [16, 0, 97], caveman: [0, 0, 32], circus: [0, 0, 0],
  egyptian: [0, 32, 48], highland: [32, 32, 48], medieval: [44, 0, 44], outdoor: [16, 48, 81],
  polar: [0, 0, 81], shadow: [0, 48, 97], space: [0, 16, 32], sports: [65, 0, 178],
};

export const OBJECT_TYPES = ['ChainSwing', 'Cannon', 'Entrance', 'Exit', 'Trampoline', 'Steel', 'Water',
  'Catapult', 'Ice', 'TriggeredTrap', 'ConstantTrap', 'ConstantTrap2', 'Launcher', 'Switch', 'Teleporter', 'Tube'];

export const INTERACTION_TYPES = ['General', 'CannonPart1', 'CannonPart2', 'CatapultPart1', 'CatapultPart2',
  'CatapultPart3', 'KillAndPlayAnim', 'KeepAndPlayAnim', 'KillAnim', 'Launch', 'Switch', 'Trampoline',
  'Teleport', 'Tube', 'Chain'];

export function parsePalette(chunk) {
  const r = new Reader(chunk.bytes);
  r.u16();
  const pal = [];
  for (let i = 0; i < 128; i++) {
    const R = r.u8() & 63, G = r.u8() & 63, B = r.u8() & 63;
    pal.push([(R << 2) | (R >> 4), (G << 2) | (G >> 4), (B << 2) | (B >> 4)]);
  }
  return pal;
}

// L2SS: list of planar sprites. Returns [{w,h,pix,off}] where off is the record
// offset (relative to the chunk start) used by L2SF references.
export function parseSprites(chunk) {
  const b = chunk.bytes;
  const r = new Reader(b);
  const count = r.u16();
  const sprites = [];
  let base = 4; // l2ssStartOffset: chunk + 4, advancing by 2 per sprite
  for (let i = 0; i < count; i++) {
    const recStart = r.p;
    const size = r.u16();
    const off = r.p;
    const w = r.u16(), h = r.u16();
    const lo = [r.u16(), r.u16(), r.u16(), r.u16()];
    const pix = decodeLayers(b, w, h, lo.map(x => base + x));
    sprites.push({ w, h, pix, rec: recStart, off });
    r.p = off + size;
    base += 2;
  }
  return sprites;
}

// Map an offset reference onto the index of the record with that offset; we
// try a couple of plausible bases and pick the one where all references resolve.
function resolver(recordOffsets, refs, label) {
  for (const delta of [0]) {
    const m = new Map(recordOffsets.map((o, i) => [o + delta, i]));
    if (refs.every(x => m.has(x))) return x => m.get(x);
  }
  // fallback: rank among sorted unique refs (what L2Player did)
  const uniq = [...new Set(refs)].sort((a, b) => a - b);
  const m = new Map(uniq.map((o, i) => [o, i]));
  console.warn(`style: ${label} offsets resolved by rank`);
  return x => m.get(x);
}

export function parseStyle(bytes, name = '') {
  const f = parseForm(bytes);
  if (f.type !== 'L2VG') throw new Error('not a style file');
  const style = { name, palette: parsePalette(f.get('L2CL')) };

  // --- sprite frames
  const sprites = parseSprites(f.get('L2SS'));
  // L2SF: frame info {offX, offY, l2ssOffset}
  let r = new Reader(f.get('L2SF').bytes);
  const nInfo = r.u16();
  const frameInfo = [];
  for (let i = 0; i < nInfo; i++) frameInfo.push({ rec: r.p, ox: r.i16(), oy: r.i16(), ss: r.u16() });
  const ssIdx = resolver(sprites.map((s, i) => s.rec - 2 - 2 * i), frameInfo.map(fi => fi.ss), 'L2SS');
  for (const fi of frameInfo) fi.sprite = ssIdx(fi.ss);
  // L2SA: animations: list of frame-info offsets
  r = new Reader(f.get('L2SA').bytes);
  const nAnim = r.u16();
  const animRaw = [];
  for (let i = 0; i < nAnim; i++) {
    const n = r.u16(); const offs = [];
    for (let k = 0; k < n; k++) offs.push(r.u16());
    animRaw.push(offs);
  }
  const sfIdx = resolver(frameInfo.map(fi => fi.rec - 2), animRaw.flat(), 'L2SF');
  style.sprites = sprites;
  style.frames = frameInfo.map(fi => ({ ox: fi.ox, oy: fi.oy, sprite: fi.sprite }));
  style.spriteAnims = animRaw.map(a => a.map(sfIdx));
  // L2SI: anim pointers (index list)
  r = new Reader(f.get('L2SI').bytes);
  const nSI = r.u16(); style.animPointer = [];
  for (let i = 0; i < nSI; i++) style.animPointer.push(r.u16());

  // --- tiles
  const bl = f.get('L2BL');
  r = new Reader(bl.bytes);
  const nTiles = r.u16();
  style.tileCount = nTiles;
  style.tiles = new Uint8Array(nTiles * 128);
  for (let t = 0; t < nTiles; t++) style.tiles.set(linearTile(bl.bytes, 2 + t * 128), t * 128);

  // L2BE: editor presets
  r = new Reader(f.get('L2BE').bytes);
  const nPre = r.u16(); style.presets = [];
  for (let i = 0; i < nPre; i++) {
    const u1 = r.u8(), u2 = r.u8(), w = r.u8(), h = r.u8(); r.u16();
    const tiles = []; for (let k = 0; k < w * h; k++) tiles.push(r.u16());
    style.presets.push({ w, h, tiles, u1, u2 });
  }

  // L2BF: tile-animation frames (tile id grids)
  r = new Reader(f.get('L2BF').bytes);
  const nBF = r.u16(); const bf = [];
  for (let i = 0; i < nBF; i++) {
    const rec = r.p; const size = r.u16(); const ids = [];
    for (let k = 0; k < size / 2; k++) ids.push(r.u16());
    bf.push({ rec, ids });
  }
  // L2BA: tile animations {frames, w, h, l2bfOffsets}
  r = new Reader(f.get('L2BA').bytes);
  const nBA = r.u16(); const ba = [];
  for (let i = 0; i < nBA; i++) {
    const n = r.u16(), w = r.u16(), h = r.u16(); const offs = [];
    for (let k = 0; k < n; k++) offs.push(r.u16());
    ba.push({ w, h, offs });
  }
  const bfIdx = resolver(bf.map((x, i) => x.rec - 2 - 2 * i), ba.flatMap(a => a.offs), 'L2BF');
  style.tileAnims = ba.map(a => ({ w: a.w, h: a.h, frames: a.offs.map(o => bf[bfIdx(o)].ids) }));
  r = new Reader(f.get('L2BI').bytes);
  const nBI = r.u16(); style.tileAnimPointer = [];
  for (let i = 0; i < nBI; i++) style.tileAnimPointer.push(r.u16());

  // L2OB: objects
  r = new Reader(f.get('L2OB').bytes);
  const nObj = r.u16(); style.objects = [];
  for (let i = 0; i < nObj; i++) {
    const nSub = r.u16(), type = r.u16();
    const data = r.bytes(14);
    const dv = new DataView(data.buffer, data.byteOffset, 14);
    const sound = r.u16();
    const comps = [];
    for (let k = 0; k < nSub; k++) {
      const interaction = r.u8(), render = r.u8(), ox = r.i16(), oy = r.i16(), something = r.u8();
      const trig = r.u16(), layer = r.u8(), gfx = r.u8(), misc = r.u8();
      comps.push({
        interaction, render, ox, oy, something, trig, layer, gfx, misc,
        steam: !!(render & 4), interactive: !!(render & 8), repeatY: !!(render & 16), repeatX: !!(render & 32),
        relY: !!(render & 64), relX: !!(render & 128),
        triggerType: (trig >> 3) & 3, trigX: (trig >> 5) & 15, trigY: (trig >> 9) & 7,
        trigArea: (trig >> 12) & 3, surface: (trig >> 14) & 3,
        loop: !!(misc & 16), isSprite: !!(misc & 32), chain: !!(misc & 64), hidden: !!(misc & 128),
      });
    }
    const words = []; for (let k = 0; k < 7; k++) words.push(dv.getInt16(k * 2, true));
    style.objects.push({ id: i, type, typeName: OBJECT_TYPES[type] || `T${type}`, data: words, flags: data[6], sound, comps });
  }

  // L2BS: 2-pixel minimap colours per tile
  const bs = f.get('L2BS');
  if (bs) {
    r = new Reader(bs.bytes); const n = r.u16(); style.preview = new Uint8Array(n * 2);
    for (let i = 0; i < n * 2; i++) style.preview[i] = r.u8();
  }
  return style;
}

// Trigger rectangle for a component, relative to the component origin.
export function triggerRect(c) {
  switch (c.trigArea) {
    case 0: return { x: c.trigX, y: c.trigY, w: 16, h: 8 };
    case 1: return { x: c.trigX, y: c.trigY, w: 1, h: 1 };
    case 2: return { x: c.trigX - 2, y: c.trigY - 2, w: 5, h: 5 };
    default: return { x: c.trigX - 4, y: c.trigY - 4, w: 9, h: 9 };
  }
}
