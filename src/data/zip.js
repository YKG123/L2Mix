// Minimal .zip reader: lists the archive's files and unpacks stored or
// deflated ones (what every zip tool writes). Deflate goes through the
// browser's DecompressionStream; pass `inflateRaw` to use something else.
//   const files = await readZip(bytes);   // [{ name, size, read: async () => Uint8Array }]

export async function readZip(bytes, inflateRaw = browserInflateRaw) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // end of central directory record: the last "PK\5\6" (a comment of up to 64 KB may follow it)
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip file');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = [];
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('damaged zip file');
    const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true), size = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const raw = bytes.subarray(p + 46, p + 46 + nlen);
    const name = (flags & 0x800 ? new TextDecoder() : new TextDecoder('latin1')).decode(raw);
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;                           // a folder
    out.push({
      name, size,
      async read() {
        if (flags & 1) throw new Error(`${name} is encrypted`);
        const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
        const data = bytes.subarray(start, start + csize);
        if (method === 0) return data.slice();
        if (method === 8) return inflateRaw(data);
        throw new Error(`${name}: unsupported zip compression (method ${method})`);
      },
    });
  }
  return out;
}

async function browserInflateRaw(data) {
  const s = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
