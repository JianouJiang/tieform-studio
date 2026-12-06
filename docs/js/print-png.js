// Encode a physically sized PNG in bands. A 145 cm tie at 300 ppi is taller
// than the canvas limit on some phones; no full-length canvas is allocated.
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let b = 0; b < 8; b++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function chunk(name, bytes) {
  const out = new Uint8Array(bytes.length + 12),
    dv = new DataView(out.buffer);
  dv.setUint32(0, bytes.length);
  for (let i = 0; i < 4; i++) out[4 + i] = name.charCodeAt(i);
  out.set(bytes, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < out.length - 4; i++) crc = crcTable[(crc ^ out[i]) & 255] ^ (crc >>> 8);
  dv.setUint32(out.length - 4, (crc ^ 0xffffffff) >>> 0);
  return out;
}
export const printPpi = 300;
export const printBandHeight = 160;
export async function printPng(width, height, drawBand) {
  const { Zlib } = await import('../vendor/fflate.mjs');
  const hdr = new Uint8Array(13),
    header = new DataView(hdr.buffer);
  header.setUint32(0, width);
  header.setUint32(4, height);
  hdr[8] = 8;
  hdr[9] = 6;
  const phys = new Uint8Array(9),
    density = new DataView(phys.buffer);
  density.setUint32(0, Math.round(printPpi / 0.0254));
  density.setUint32(4, Math.round(printPpi / 0.0254));
  phys[8] = 1;
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', hdr),
    chunk('pHYs', phys),
  ];
  const compressor = new Zlib({ level: 3 }, (data) => {
    if (data.length) parts.push(chunk('IDAT', data));
  });
  const rowBytes = width * 4;
  let yieldAt = performance.now() + 42;
  for (let top = 0; top < height; top += printBandHeight) {
    const rows = Math.min(printBandHeight, height - top),
      pixels = drawBand(top, rows);
    const scanlines = new Uint8Array((rowBytes + 1) * rows);
    for (let j = 0; j < rows; j++) {
      const offset = j * (rowBytes + 1),
        p = j * rowBytes;
      scanlines[offset] = 1; // PNG Sub filter; transparent margins compress to zero.
      scanlines.set(pixels.subarray(p, p + 4), offset + 1);
      for (let k = 4; k < rowBytes; k++) scanlines[offset + 1 + k] = pixels[p + k] - pixels[p + k - 4];
    }
    compressor.push(scanlines, top + rows === height);
    if (performance.now() > yieldAt) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      yieldAt = performance.now() + 42;
    }
  }
  parts.push(chunk('IEND', new Uint8Array()));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}
