// GUI graphics: frontend IFF palettes (L2PD) and raw planar sprite banks
// such as ICONS.DAT (skill icons).
import { parseForm, Reader } from './form.js';
import { decodeLayers } from './sprite.js';

// L2PD: u16 count, then count x {u16 sizeInBytes, rgb6[size/3]}
export function parseIFFPalettes(bytes) {
  const f = parseForm(bytes);
  const pd = f.get('L2PD'); if (!pd) return [];
  const r = new Reader(pd.bytes);
  const n = r.u16(); const pals = [];
  for (let i = 0; i < n; i++) {
    const size = r.u16(); const pal = [];
    for (let k = 0; k < size / 3; k++) {
      const R = r.u8() & 63, G = r.u8() & 63, B = r.u8() & 63;
      pal.push([(R << 2) | (R >> 4), (G << 2) | (G >> 4), (B << 2) | (B >> 4)]);
    }
    pals.push(pal);
  }
  return pals;
}

// Raw sprite bank: at byte 4 a table of u16 offsets (relative to byte 4); each
// record holds 4 u16 layer offsets (also relative to byte 4). Sizes are not
// stored, so callers pass them (slices: [{w,h,count}]).
export function parseRawBank(bytes, slices, count) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = [];
  let si = 0, left = slices[0].count;
  for (let i = 0; i < count; i++) {
    const off = dv.getUint16(4 + i * 2, true);
    const rec = 4 + off;
    const lo = [0, 1, 2, 3].map(k => 4 + dv.getUint16(rec + k * 2, true));
    const { w, h } = slices[si];
    out.push({ w, h, pix: decodeLayers(bytes, w, h, lo) });
    if (--left === 0 && si + 1 < slices.length) { si++; left = slices[si].count; }
  }
  return out;
}

export function parseIcons(bytes) {
  return parseRawBank(bytes, [{ w: 32, h: 24, count: 51 }, { w: 32, h: 8, count: 3 }], 54);
}
