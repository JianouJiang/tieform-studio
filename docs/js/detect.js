import { clamp, canvas } from './pattern.js';

let detectorPromise;
async function getDetector() {
  const { FilesetResolver, ObjectDetector } = await import('../vendor/vision/vision_bundle.mjs');
  const root = new URL('../vendor/vision/', import.meta.url);
  const files = await FilesetResolver.forVisionTasks(new URL('wasm', root).href);
  return ObjectDetector.createFromOptions(files, {
    baseOptions: { modelAssetPath: new URL('efficientdet-lite0.tflite', root).href, delegate: 'CPU' },
    runningMode: 'IMAGE',
    categoryAllowlist: ['tie'],
    scoreThreshold: 0.22,
    maxResults: 4,
  });
}

export async function locateTie(source) {
  detectorPromise ||= getDetector().catch((e) => {
    detectorPromise = undefined;
    throw e;
  });
  const detector = await detectorPromise;
  // Some devices cannot create a GPU-backed image input even with CPU inference.
  // The studio keeps its entirely manual crop usable in that case.
  const { detections } = detector.detect(source);
  const hit = detections.sort((a, b) => b.categories[0].score - a.categories[0].score)[0];
  if (!hit) return null;
  const box = hit.boundingBox,
    sw = source.width,
    sh = source.height;
  const bx = clamp(box.originX, 0, sw - 1),
    by = clamp(box.originY, 0, sh - 1);
  const bw = clamp(box.originX + box.width - bx, 1, sw - bx),
    bh = clamp(box.originY + box.height - by, 1, sh - by);
  if (Math.min(bw, bh) < 8) return null;
  // Compare the *whole* candidate patch with the fabrics beside the tie. The
  // lower percentile protects the corners when a lapel crosses a tilted blade.
  const pw = 80,
    ph = 104,
    probe = canvas(pw, ph),
    ctx = probe.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, bx, by, bw, bh, 0, 0, pw, ph);
  const pixels = ctx.getImageData(0, 0, pw, ph).data;
  const rgb = (x, y, c) => pixels[(y * pw + x) * 4 + c];
  const contrast = new Float32Array(pw * ph);
  for (let y = 0; y < ph; y++) {
    const background = [1, pw - 4].map((x) =>
      [0, 1, 2].map((c) => (rgb(x, y, c) + rgb(x + 1, y, c) + rgb(x + 2, y, c)) / 3),
    );
    for (let x = 0; x < pw; x++) {
      const value = background.map((colour) => Math.hypot(...colour.map((v, c) => v - rgb(x, y, c))));
      contrast[y * pw + x] = Math.min(...value, 135);
    }
  }
  let best = -Infinity,
    selected;
  for (const fraction of [0.48, 0.39, 0.3, 0.23]) {
    const w = Math.max(6, Math.min(bw * fraction, bh * 0.34));
    const h = Math.max(6, Math.min(bh * 0.31, w * 1.28));
    for (const cy of [0.35, 0.44, 0.53, 0.62, 0.7])
      for (const cx of [0.26, 0.34, 0.42, 0.5, 0.58, 0.66, 0.74]) {
        const values = [];
        for (let j = 0; j < 7; j++)
          for (let i = 0; i < 7; i++) {
            const x = clamp(Math.round((cx + ((i / 6 - 0.5) * w) / bw) * (pw - 1)), 0, pw - 1);
            const y = clamp(Math.round((cy + ((j / 6 - 0.5) * h) / bh) * (ph - 1)), 0, ph - 1);
            values.push(contrast[y * pw + x]);
          }
        values.sort((a, b) => a - b);
        const score =
          0.52 * values[3] +
          0.29 * values[11] +
          0.19 * values[26] +
          fraction * 37 -
          Math.abs(cx - 0.5) * 16 -
          Math.abs(cy - 0.52) * 20;
        if (score > best) {
          best = score;
          selected = { cx, cy, w, h };
        }
      }
  }
  const { cx, cy, w, h } = selected;
  return {
    rect: { x: clamp(bx + bw * cx - w / 2, 0, sw - w), y: clamp(by + bh * cy - h / 2, 0, sh - h), w, h },
    referenceWidth: Math.max(w * 1.4, Math.min(bw * 0.87, bh * 0.55)),
  };
}
