import { canvas } from './pattern.js';
import { printPng, printPpi, printBandHeight } from './print-png.js';
import { outline, patternMatrix, fullArtwork, makerNotes } from './artwork.js';

function fabric(ctx, tile, spec) {
  const pattern = ctx.createPattern(tile, 'repeat');
  pattern.setTransform(new DOMMatrix(patternMatrix(spec)));
  return pattern;
}

function part(ctx, path, fill, shadow, shading) {
  ctx.save();
  if (shadow) {
    ctx.shadowColor = 'rgba(38,26,18,.25)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetX = 2;
    ctx.shadowOffsetY = 4;
  }
  ctx.fillStyle = fill;
  ctx.fill(path);
  ctx.restore();
  if (shading) {
    ctx.fillStyle = shading;
    ctx.fill(path);
  }
}

function knot(ctx, tile, spec) {
  const width = spec.bladeWidthMm,
    half = width / 2;
  const blade = new Path2D(`M -10 38 Q -14 138 ${-half} 418 L 0 455 L ${half} 418 Q 15 152 10 38 Z`);
  const tail = new Path2D('M -7 35 Q -10 160 -18 327 L 2 350 L 17 326 Q 8 158 8 35 Z');
  const knotPath = new Path2D(
    'M -22 6 Q -17 -2 0 0 Q 15 -2 23 6 L 13 31 Q 9 43 4 45 L -7 44 Q -17 34 -22 6 Z',
  );
  const fill = fabric(ctx, tile, spec);
  part(ctx, tail, fill, true);
  const fold = ctx.createLinearGradient(-half, 0, half, 0);
  fold.addColorStop(0, '#100a092e');
  fold.addColorStop(0.24, '#ffffff0d');
  fold.addColorStop(0.47, '#19100c22');
  fold.addColorStop(0.64, '#ffffff13');
  fold.addColorStop(1, '#100a092e');
  part(ctx, blade, fill, true, fold);
  const knotFill = fabric(ctx, tile, spec);
  knotFill.setTransform(
    new DOMMatrix()
      .rotate(31)
      .scale(0.84)
      .multiply(new DOMMatrix(patternMatrix(spec))),
  );
  const knotLight = ctx.createLinearGradient(-22, 0, 23, 0);
  knotLight.addColorStop(0, '#0005');
  knotLight.addColorStop(0.43, '#ffffff13');
  knotLight.addColorStop(1, '#0006');
  part(ctx, knotPath, knotFill, true, knotLight);
}

export function paintPreview(element, tile, spec, view) {
  const r = element.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2),
    w = r.width,
    h = r.height;
  element.width = Math.round(w * dpr);
  element.height = Math.round(h * dpr);
  const ctx = element.getContext('2d');
  ctx.scale(dpr, dpr);
  if (view === 'fabric') {
    const scale = w / 112;
    ctx.scale(scale, scale);
    ctx.fillStyle = fabric(ctx, tile, spec);
    ctx.fillRect(0, 0, 112, h / scale);
  } else if (view === 'full') {
    // Place the two pointed ends on one diagonal so the whole length fits the frame.
    const lw = spec.bladeWidthMm,
      lh = spec.lengthMm;
    const angle = Math.atan2((w - 64) * 0.68, h - 54);
    const bw = Math.abs(lw * Math.cos(angle)) + lh * Math.sin(angle),
      bh = lh * Math.cos(angle) + lw * Math.sin(angle);
    const s = Math.min((w - 42) / bw, (h - 38) / bh);
    ctx.translate(w / 2, h / 2);
    ctx.scale(s, s);
    ctx.rotate(angle);
    ctx.translate(-lw / 2, -lh / 2);
    part(ctx, new Path2D(outline(lw)), fabric(ctx, tile, spec), true);
  } else {
    const s = Math.min((h - 43) / 455, (w - 42) / spec.bladeWidthMm);
    ctx.translate(w * 0.5, (h - 455 * s) / 2);
    ctx.scale(s, s);
    knot(ctx, tile, spec);
  }
}

export function fullProof(tile, spec) {
  const width = Math.round((spec.bladeWidthMm * printPpi) / 25.4),
    height = Math.round((spec.lengthMm * printPpi) / 25.4);
  const band = canvas(width, printBandHeight),
    ctx = band.getContext('2d', { willReadFrequently: true }),
    path = new Path2D(outline(spec.bladeWidthMm));
  const pattern = fabric(ctx, tile, spec);
  return printPng(width, height, (top, rows) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, band.height);
    ctx.setTransform(width / spec.bladeWidthMm, 0, 0, height / spec.lengthMm, 0, -top);
    ctx.fillStyle = pattern;
    ctx.fill(path);
    return ctx.getImageData(0, 0, width, rows).data;
  });
}

export function compareCrop(original, rect, pattern, before, after) {
  for (const element of [before, after]) {
    const view = element.getBoundingClientRect();
    if (!view.width || !view.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    element.width = Math.max(1, Math.round(view.width * dpr));
    element.height = Math.max(1, Math.round(view.height * dpr));
    const ctx = element.getContext('2d'),
      s = Math.min(element.width / rect.w, element.height / rect.h);
    ctx.translate((element.width - rect.w * s) / 2, (element.height - rect.h * s) / 2);
    ctx.scale(s, s);
    if (element === before) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(original, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
    } else {
      const fill = ctx.createPattern(pattern.tile, 'repeat');
      fill.setTransform(
        new DOMMatrix([
          pattern.a[0] / pattern.tile.width,
          pattern.a[1] / pattern.tile.width,
          pattern.b[0] / pattern.tile.height,
          pattern.b[1] / pattern.tile.height,
          ...pattern.origin,
        ]),
      );
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, rect.w, rect.h);
    }
  }
}

const pngBytes = async (c) => {
  const blob = await new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed.'))), 'image/png'),
  );
  return new Uint8Array(await blob.arrayBuffer());
};

export async function makerPack(tile, spec) {
  const { zipSync, strToU8 } = await import('../vendor/fflate.mjs');
  const files = {
    'full-tie.svg': strToU8(fullArtwork(spec, tile.toDataURL('image/png'))),
    'full-tie.png': await fullProof(tile, spec),
    'repeat-tile.png': await pngBytes(tile),
    'maker-brief.json': strToU8(JSON.stringify(spec, null, 2)),
    'maker-notes.txt': strToU8(
      makerNotes(spec) +
        'The full-tie PNG is a transparent 300 ppi proof with physical density metadata. The SVG carries the exact face dimensions in millimetres.\n',
    ),
  };
  return new Blob([zipSync(files, { level: 0 })], { type: 'application/zip' });
}
