// L2 planar-RLE sprite decoding (shared by L2SS style sprites, VLEMMS frames,
// INTERN/MASKS). A sprite is stored as 4 layers; layer n holds pixel columns
// n, n+4, n+8 ... Each layer is a stream of nibble commands (high nibble first):
//   bit3 = 0: copy (bits0-2) literal bytes;  bit3 = 1: skip (bits0-2) columns.
// A low nibble of 0 ends the row. A high nibble of 0xF at row start ends the layer.
// Pixel values are palette indexes; values >127 have 128 subtracted; 0 = transparent.

export function decodeLayers(bytes, width, height, layerStarts) {
  const pix = new Uint8Array(width * height);
  for (let layer = 0; layer < 4; layer++) {
    let p = layerStarts[layer];
    let x = 0, y = 0;
    while (p < bytes.length && y < height + 64) {
      const byte = bytes[p++];
      const hi = byte >> 4, lo = byte & 15;
      if (x === 0 && hi === 15) break;
      for (const nib of [hi, lo]) {
        const cnt = nib & 7;
        if (nib & 8) { x += cnt; }
        else {
          for (let k = 0; k < cnt; k++) {
            let v = bytes[p++];
            if (v > 127) v -= 128;
            const px = x * 4 + layer;
            if (px < width && y < height && v) pix[y * width + px] = v;
            x++;
          }
        }
      }
      if (lo === 0) { x = 0; y++; }
    }
  }
  return pix;
}

// Linearise a 16x8 planar tile (128 bytes): out[(b%32)*4 + b/32] = in[b]
export function linearTile(src, off) {
  const out = new Uint8Array(128);
  for (let b = 0; b < 128; b++) out[((b % 32) * 4) + (b >> 5)] = src[off + b] & 127;
  return out;
}
