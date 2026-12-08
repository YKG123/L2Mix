// IFF-style FORM container used by L2 data files. Sizes are big-endian;
// chunk payloads are little-endian.
export function fourcc(bytes, p) {
  return String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]);
}

export function parseForm(bytes) {
  if (fourcc(bytes, 0) !== 'FORM') throw new Error('not a FORM file');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = fourcc(bytes, 8);
  const chunks = [];
  let p = 12;
  while (p + 8 <= bytes.length) {
    const id = fourcc(bytes, p);
    const size = dv.getUint32(p + 4, false);
    chunks.push({ id, offset: p + 8, size, bytes: bytes.subarray(p + 8, p + 8 + size) });
    p += 8 + size;
  }
  const map = new Map(chunks.map(c => [c.id, c]));
  return { type, chunks, get: id => map.get(id) };
}

// Little-endian cursor over a Uint8Array.
export class Reader {
  constructor(bytes, pos = 0) {
    this.b = bytes; this.p = pos;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  u8() { return this.b[this.p++]; }
  i8() { return this.dv.getInt8(this.p++); }
  u16() { const v = this.dv.getUint16(this.p, true); this.p += 2; return v; }
  i16() { const v = this.dv.getInt16(this.p, true); this.p += 2; return v; }
  u16be() { const v = this.dv.getUint16(this.p, false); this.p += 2; return v; }
  u32() { const v = this.dv.getUint32(this.p, true); this.p += 4; return v; }
  bytes(n) { const v = this.b.subarray(this.p, this.p + n); this.p += n; return v; }
  str(n) { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(this.b[this.p + i]); this.p += n; return s; }
}
