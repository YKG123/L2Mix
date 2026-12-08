// GSCM decompression (Lemmings 2: The Tribes, DOS).
// Layout: "GSCM" u32le unpackedSize, then chunks:
//   u8 lastFlag, u16le n, u8 list[n], u8 a[n], u8 b[n], u16le dataSize, u8 data[dataSize]
// Each chunk starts with a 256-entry dictionary (entry i = byte i); for each x,
// sym[list[x]] = sym[a[x]] ++ sym[b[x]]. Data bytes are symbol indexes.
// Files without the "GSCM" magic are stored uncompressed.

export function isGSCM(bytes) {
  return bytes.length >= 8 && bytes[0] === 0x47 && bytes[1] === 0x53 && bytes[2] === 0x43 && bytes[3] === 0x4d;
}

export function decompress(bytes) {
  if (!isGSCM(bytes)) return bytes;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = dv.getUint32(4, true);
  const out = new Uint8Array(size);
  let o = 0, p = 8;
  for (;;) {
    const last = bytes[p++];
    const n = dv.getUint16(p, true); p += 2;
    const list = p, a = p + n, b = p + 2 * n; p += 3 * n;
    const ds = dv.getUint16(p, true); p += 2;
    // dictionary as arrays of byte arrays (symbols can be multi-byte)
    const sym = new Array(256);
    for (let i = 0; i < 256; i++) sym[i] = [i];
    for (let x = 0; x < n; x++) sym[bytes[list + x]] = sym[bytes[a + x]].concat(sym[bytes[b + x]]);
    for (let i = 0; i < ds; i++) {
      const s = sym[bytes[p + i]];
      for (let k = 0; k < s.length; k++) out[o++] = s[k];
    }
    p += ds;
    if (last) break;
  }
  if (o !== size) throw new Error(`GSCM size mismatch ${o} != ${size}`);
  return out;
}
