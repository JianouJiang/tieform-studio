import { clamp, canvas } from './pattern.js';
import { isolatedRepeat } from './detail.js';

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
  return selectFabric(source, hit.boundingBox);
}

export function selectFabric(source, box) {
  const sw = source.width,
    sh = source.height;
  const bx = clamp(box.originX, 0, sw - 1),
    by = clamp(box.originY, 0, sh - 1);
  const bw = clamp(box.originX + box.width - bx, 1, sw - bx),
    bh = clamp(box.originY + box.height - by, 1, sh - by);
  if (Math.min(bw, bh) < 8) return null;
  // Keep the probe isotropic: stretching a very narrow tie into a square masks
  // the distinction between a woven motif and a broad fold in the shirt.
  const shrink = Math.min(1, 230 / bh, 165 / bw),
    probe = canvas(Math.max(8, bw * shrink), Math.max(8, bh * shrink));
  const pw = probe.width,
    ph = probe.height,
    ctx = probe.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, bx, by, bw, bh, 0, 0, pw, ph);
  const pixels = ctx.getImageData(0, 0, pw, ph).data,
    pitch = pw + 1;
  const integral = Array.from({ length: 4 }, () => new Float64Array(pitch * (ph + 1))),
    contrast = new Float32Array(pw * ph);
  for (let y = 0; y < ph; y++) {
    const side = [0, pw - 3].map((x) =>
      [0, 1, 2].map(
        (c) =>
          (pixels[(y * pw + x) * 4 + c] +
            pixels[(y * pw + x + 1) * 4 + c] +
            pixels[(y * pw + x + 2) * 4 + c]) /
          3,
      ),
    );
    for (let x = 0; x < pw; x++) {
      const k = y * pw + x,
        p = 4 * k,
        i = (y + 1) * pitch + x + 1;
      const neigh = [
        4 * (y * pw + Math.max(0, x - 1)),
        4 * (y * pw + Math.min(pw - 1, x + 1)),
        4 * (Math.max(0, y - 1) * pw + x),
        4 * (Math.min(ph - 1, y + 1) * pw + x),
      ];
      let detail = 0;
      for (let c = 0; c < 3; c++) {
        const value = pixels[p + c];
        integral[c][i] = value + integral[c][i - 1] + integral[c][i - pitch] - integral[c][i - pitch - 1];
        const lap =
          value -
          (pixels[neigh[0] + c] + pixels[neigh[1] + c] + pixels[neigh[2] + c] + pixels[neigh[3] + c]) / 4;
        detail += lap * lap;
      }
      integral[3][i] =
        Math.min(55, Math.sqrt(detail / 3)) +
        integral[3][i - 1] +
        integral[3][i - pitch] -
        integral[3][i - pitch - 1];
      contrast[k] = Math.min(
        80,
        ...side.map((col) => Math.hypot(...col.map((v, c) => v - pixels[p + c]))),
      );
    }
  }
  const mean = (ch, x0, y0, x1, y1) => {
    const m = integral[ch],
      L = clamp(Math.floor(x0), 0, pw - 1),
      T = clamp(Math.floor(y0), 0, ph - 1);
    const R = clamp(Math.ceil(x1), L + 1, pw),
      B = clamp(Math.ceil(y1), T + 1, ph);
    return (
      (m[B * pitch + R] - m[T * pitch + R] - m[B * pitch + L] + m[T * pitch + L]) / ((R - L) * (B - T))
    );
  };
  const candidates = [];
  for (const cy of [0.32, 0.45, 0.57, 0.69, 0.8])
    for (const cx of [0.18, 0.29, 0.4, 0.5, 0.6, 0.71, 0.82]) {
      for (const fraction of [0.58, 0.46, 0.34, 0.24, 0.16])
        for (const aspect of [1.05, 2.15]) {
          const w = Math.max(6, Math.min(bw * fraction, bh * 0.37)),
            h = Math.min(bh * 0.46, w * aspect);
          const left = (cx - w / (2 * bw)) * pw,
            top = (cy - h / (2 * bh)) * ph,
            rw = (w * pw) / bw,
            rh = (h * ph) / bh;
          if (left < 0 || top < 0 || left + rw > pw || top + rh > ph) continue;
          const parts = [],
            texture = [],
            outside = [];
          for (let j = 0; j < 3; j++)
            for (let i = 0; i < 3; i++) {
              const x = left + (i * rw) / 3,
                y = top + (j * rh) / 3,
                r = x + rw / 3,
                b = y + rh / 3;
              parts.push([0, 1, 2].map((c) => mean(c, x, y, r, b)));
              texture.push(mean(3, x, y, r, b));
              for (const dx of [0.15, 0.85])
                for (const dy of [0.15, 0.85])
                  outside.push(
                    contrast[Math.floor(y + (dy * rh) / 3) * pw + Math.floor(x + (dx * rw) / 3)],
                  );
            }
          const median = [0, 1, 2].map((c) => parts.map((v) => v[c]).sort((a, b) => a - b)[4]);
          const spread = parts
            .map((col) => Math.hypot(...col.map((v, c) => v - median[c])))
            .sort((a, b) => a - b);
          texture.sort((a, b) => a - b);
          outside.sort((a, b) => a - b);
          const score =
            0.33 * outside[4] +
            0.16 * outside[17] +
            2 * texture[2] +
            1.4 * texture[4] +
            0.6 * texture[7] -
            0.64 * Math.max(0, spread[7] - 13) -
            0.33 * Math.max(0, spread[8] - 30) +
            20 * fraction +
            (17 * h) / bh +
            5 * Math.log2((w * h) / (bw * bh * 0.1)) -
            1.4 * Math.max(0, 19 - w) -
            0.35 * Math.max(0, 28 - h) -
            7 * Math.abs(cx - 0.5) -
            5 * Math.abs(cy - 0.6);
          candidates.push({ score, x: left, y: top, w: rw, h: rh });
        }
    }
  candidates.sort((a, b) => b.score - a.score);
  const finalists = [];
  for (const r of candidates) {
    const overlaps = finalists.some((v) => {
      const iw = Math.max(0, Math.min(r.x + r.w, v.x + v.w) - Math.max(r.x, v.x));
      const ih = Math.max(0, Math.min(r.y + r.h, v.y + v.h) - Math.max(r.y, v.y));
      return (iw * ih) / (r.w * r.h + v.w * v.h - iw * ih) > 0.66;
    });
    if (overlaps) continue;
    finalists.push(r);
    if (finalists.length >= 15) break;
  }
  let bestScore = -Infinity,
    best;
  for (const r of finalists) {
    const patch = ctx.getImageData(
      Math.floor(r.x),
      Math.floor(r.y),
      Math.max(1, Math.floor(r.w)),
      Math.max(1, Math.floor(r.h)),
    );
    // In a sparse print two complete badges are better evidence than an equally
    // contrasting patch that just contains the border of one.
    const motif = isolatedRepeat(patch);
    const score = r.score + (motif ? 22 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  if (!best) return null;
  const r = {
    x: bx + (best.x * bw) / pw,
    y: by + (best.y * bh) / ph,
    w: (best.w * bw) / pw,
    h: (best.h * bh) / ph,
  };
  // A tilted blade can occupy only a fraction of its detector bounding box.
  // Estimate its transverse width from the run of pixels near the patch colour.
  const mx = clamp(Math.round(best.x + best.w * 0.5), 0, pw - 1),
    my = best.y + best.h * 0.5;
  const runs = [];
  for (const dy of [-0.18, 0, 0.18]) {
    const y = clamp(Math.round(my + dy * best.h), 0, ph - 1),
      rad = Math.max(1, Math.round(best.w * 0.11));
    const base = [0, 1, 2].map((c) => mean(c, mx - rad, y - rad, mx + rad + 1, y + rad + 1));
    let xmin = mx,
      xmax = mx;
    for (const dir of [-1, 1]) {
      let failures = 0;
      for (let x = mx + dir; x >= 0 && x < pw; x += dir) {
        const colour = [0, 1, 2].map((c) => mean(c, x - rad, y - rad, x + rad + 1, y + rad + 1));
        if (Math.hypot(...colour.map((v, c) => v - base[c])) > 53) {
          if (++failures >= 2) break;
        } else {
          failures = 0;
          if (dir < 0) xmin = x;
          else xmax = x;
        }
      }
    }
    runs.push(((xmax - xmin + 1) * bw) / pw);
  }
  runs.sort((a, b) => a - b);
  return {
    rect: r,
    referenceWidth: clamp(runs[1], r.w * 1.05, Math.max(r.w * 1.05, Math.min(bw, bh * 0.62))),
  };
}
