// Work in the original pixel grid. A different phase of the same print in the
// photograph is an additional observation, even within a single screenshot.
const bounded = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const wrap = (n, size) => ((n % size) + size) % size;
const length = (v) => Math.hypot(...v);

function colourAt(img, x, y, c) {
  x = bounded(x, 0, img.width - 1);
  y = bounded(y, 0, img.height - 1);
  const ix = Math.floor(x),
    iy = Math.floor(y),
    fx = x - ix,
    fy = y - iy;
  const p = 4 * (iy * img.width + ix) + c,
    right = ix + 1 < img.width ? 4 : 0,
    down = iy + 1 < img.height ? 4 * img.width : 0;
  return (
    (img.data[p] * (1 - fx) + img.data[p + right] * fx) * (1 - fy) +
    (img.data[p + down] * (1 - fx) + img.data[p + down + right] * fx) * fy
  );
}

function canvasFromBytes(data, w, h) {
  const tile = document.createElement('canvas');
  tile.width = w;
  tile.height = h;
  tile.getContext('2d').putImageData(new ImageData(data, w, h), 0, 0);
  return tile;
}

function cubic(a, b, c, d, t) {
  const n = b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * b - 3 * c + d - a)));
  return bounded(n, Math.min(b, c), Math.max(b, c));
}

// A periodic cubic interpolant keeps the opposite sides identical, including
// during a close-up. Existing samples limit overshoot around fine light lines.
export function enlargeCell(img, targetW, targetH, sharp = 0.36) {
  const { width: w, height: h, data } = img;
  const corrected = new Uint8ClampedArray(data);
  if (sharp)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const near = [
          (y * w + wrap(x - 1, w)) * 4,
          (y * w + wrap(x + 1, w)) * 4,
          (wrap(y - 1, h) * w + x) * 4,
          (wrap(y + 1, h) * w + x) * 4,
        ];
        for (let c = 0; c < 3; c++) {
          const v = data[i + c],
            avg = (data[near[0] + c] + data[near[1] + c] + data[near[2] + c] + data[near[3] + c]) / 4;
          corrected[i + c] = v + bounded(sharp * (v - avg), -12, 12);
        }
      }
  targetW = bounded(Math.round(targetW), 3, 512);
  targetH = bounded(Math.round(targetH), 3, 512);
  if (w === targetW && h === targetH) return canvasFromBytes(corrected, w, h);
  const out = new Uint8ClampedArray(targetW * targetH * 4);
  const xs = Array.from({ length: targetW }, (_, x) => {
    const u = ((x + 0.5) * w) / targetW - 0.5,
      j = Math.floor(u);
    return { t: u - j, idx: [-1, 0, 1, 2].map((k) => 4 * wrap(j + k, w)) };
  });
  const rows = new Float32Array(4 * targetW * 3);
  for (let y = 0; y < targetH; y++) {
    const v = ((y + 0.5) * h) / targetH - 0.5,
      iy = Math.floor(v),
      fy = v - iy;
    for (let j = 0; j < 4; j++) {
      const start = wrap(iy + j - 1, h) * w * 4;
      for (let x = 0; x < targetW; x++) {
        const { idx, t } = xs[x],
          dst = (j * targetW + x) * 3;
        for (let c = 0; c < 3; c++)
          rows[dst + c] = cubic(
            corrected[start + idx[0] + c],
            corrected[start + idx[1] + c],
            corrected[start + idx[2] + c],
            corrected[start + idx[3] + c],
            t,
          );
      }
    }
    for (let x = 0; x < targetW; x++) {
      const p = 4 * (y * targetW + x),
        pitch = targetW * 3;
      for (let c = 0; c < 3; c++) {
        const k = 3 * x + c;
        out[p + c] = cubic(rows[k], rows[k + pitch], rows[k + 2 * pitch], rows[k + 3 * pitch], fy);
      }
      out[p + 3] = 255;
    }
  }
  return canvasFromBytes(out, targetW, targetH);
}

export function tileDimensions(a, b) {
  const w = length(a),
    h = length(b);
  // Spend the extra sampling budget on small repeats; keep their aspect ratio.
  const factor = Math.max(1, Math.min(64, Math.max(2, 160 / Math.max(1, Math.min(w, h)))));
  return [bounded(w * factor, 8, 512), bounded(h * factor, 8, 512)];
}

function translationCost(img, dx, dy) {
  const { width: w, height: h, data } = img;
  const x0 = Math.max(0, -dx),
    y0 = Math.max(0, -dy),
    x1 = w - Math.max(0, dx),
    y1 = h - Math.max(0, dy);
  const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 2600)));
  let sum = 0,
    n = 0,
    off = (dy * w + dx) * 4;
  for (let y = y0; y < y1; y += step)
    for (let x = x0; x < x1; x += step) {
      const p = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) sum += (data[p + c] - data[p + off + c]) ** 2;
      n++;
    }
  return n ? sum / n : Infinity;
}
function parabolic(fm, f0, fp) {
  if (![fm, f0, fp].every(Number.isFinite)) return 0;
  const d = fm + fp - 2 * f0;
  return d > 0 ? bounded((0.5 * (fm - fp)) / d, -0.5, 0.5) : 0;
}

export function refineVector(img, vector) {
  // Several cycles make a fractional-pixel error measurable; a quick search
  // near a distant cycle is more accurate than rounding a single displacement.
  const maxN = Math.max(
    1,
    Math.min(
      6,
      Math.floor(0.62 / Math.max(Math.abs(vector[0]) / img.width, Math.abs(vector[1]) / img.height)),
    ),
  );
  let refined = vector;
  for (const n of [...new Set([1, Math.min(maxN, 2), Math.min(maxN, 4), maxN])]) {
    const ox = Math.round(refined[0] * n),
      oy = Math.round(refined[1] * n);
    // A wide search on a four-pixel diamond can jump to the next *different*
    // diagonal. Track the same translation through successively longer lags.
    const r = bounded(Math.floor(length(vector) * 0.15), 1, 3);
    let bx = ox,
      by = oy,
      best = Infinity;
    for (let j = oy - r; j <= oy + r; j++)
      for (let i = ox - r; i <= ox + r; i++) {
        if (
          Math.hypot(i - vector[0] * n, j - vector[1] * n) > Math.max(1.1, length(vector) * 0.14) * n ||
          Math.abs(i) > img.width * 0.78 ||
          Math.abs(j) > img.height * 0.78
        )
          continue;
        const cost = translationCost(img, i, j);
        if (cost < best) {
          best = cost;
          bx = i;
          by = j;
        }
      }
    if (!Number.isFinite(best)) continue;
    const estimate = [
      (bx + parabolic(translationCost(img, bx - 1, by), best, translationCost(img, bx + 1, by))) / n,
      (by + parabolic(translationCost(img, bx, by - 1), best, translationCost(img, bx, by + 1))) / n,
    ];
    if (
      Math.hypot(estimate[0] - refined[0], estimate[1] - refined[1]) <
      Math.max(0.8, length(vector) * 0.12)
    )
      refined = estimate;
  }
  return refined;
}

function matchCell(img, template, cx, cy, radius) {
  let best = Infinity,
    shift = [0, 0];
  const score = (dx, dy) => {
    let error = 0,
      light = 0,
      n = 0;
    for (const sample of template) {
      const x = cx + sample.x + dx,
        y = cy + sample.y + dy;
      if (x < 0 || y < 0 || x >= img.width - 1 || y >= img.height - 1) continue;
      let l = 0;
      for (let c = 0; c < 3; c++) {
        const diff = colourAt(img, x, y, c) - sample.rgb[c];
        error += diff * diff;
        l += diff / 3;
      }
      light += l;
      n++;
    }
    return n < template.length * 0.48 ? Infinity : Math.max(0, error / (n * 3) - 0.82 * (light / n) ** 2);
  };
  for (let y = -radius; y <= radius; y++)
    for (let x = -radius; x <= radius; x++) {
      const cost = score(x, y) + 0.6 * (x * x + y * y);
      if (cost < best) {
        best = cost;
        shift = [x, y];
      }
    }
  if (Number.isFinite(best)) {
    const [x, y] = shift,
      mid = score(x, y);
    shift = [
      x + parabolic(score(x - 1, y), mid, score(x + 1, y)),
      y + parabolic(score(x, y - 1), mid, score(x, y + 1)),
    ];
  }
  return { x: cx + shift[0], y: cy + shift[1], error: best };
}

export function combineRepeats(
  img,
  a,
  b,
  anchor = [(img.width - 1) / 2, (img.height - 1) / 2],
  background = null,
  marks = null,
) {
  const w = img.width,
    h = img.height,
    det = a[0] * b[1] - a[1] * b[0];
  const toUV = (x, y) => [(x * b[1] - y * b[0]) / det, (a[0] * y - a[1] * x) / det];
  const corners = [
    [0, 0],
    [w - 1, 0],
    [w - 1, h - 1],
    [0, h - 1],
  ].map(([x, y]) => toUV(x - anchor[0], y - anchor[1]));
  const candidates = [];
  const xLimit = Math.min(64, Math.ceil(Math.max(...corners.map((p) => Math.abs(p[0])))));
  const yLimit = Math.min(64, Math.ceil(Math.max(...corners.map((p) => Math.abs(p[1])))));
  for (let j = -yLimit; j <= yLimit; j++)
    for (let i = -xLimit; i <= xLimit; i++) {
      const x = anchor[0] + i * a[0] + j * b[0],
        y = anchor[1] + i * a[1] + j * b[1];
      if (x >= 0 && x < w && y >= 0 && y < h) candidates.push({ i, j, x, y, d: i * i + j * j });
    }
  candidates.sort((x, y) => x.d - y.d);
  const neighbours = marks ? marks.centres.slice(0, 25) : candidates.slice(1, 26);
  const template = [];
  for (let j = 0; j < 10; j++)
    for (let i = 0; i < 10; i++) {
      const u = (i + 0.5) / 10 - 0.5,
        v = (j + 0.5) / 10 - 0.5;
      // Register a sparse crest on the crest itself. The flat ground may otherwise
      // outweigh its few coloured pixels when comparing two possible alignments.
      const x = marks ? u * marks.width * 1.3 : u * a[0] + v * b[0],
        y = marks ? v * marks.height * 1.3 : u * a[1] + v * b[1];
      if (anchor[0] + x < 0 || anchor[1] + y < 0 || anchor[0] + x > w - 1 || anchor[1] + y > h - 1)
        continue;
      template.push({ x, y, rgb: [0, 1, 2].map((c) => colourAt(img, anchor[0] + x, anchor[1] + y, c)) });
    }
  const mean = [0, 0, 0];
  let squares = 0;
  for (const p of template)
    for (let c = 0; c < 3; c++) {
      mean[c] += p.rgb[c] / template.length;
      squares += p.rgb[c] ** 2 / (3 * template.length);
    }
  const variance = Math.max(1, squares - mean.reduce((s, x) => s + (x * x) / 3, 0));
  const radius = bounded(Math.round(Math.min(length(a), length(b)) * 0.075), 1, 3);
  const cells = [{ x: anchor[0], y: anchor[1], weight: 1 }];
  for (const c of neighbours) {
    const match = matchCell(img, template, c.x, c.y, radius);
    if (match.error < Math.max(55, variance * 0.42))
      cells.push({ ...match, weight: 1 / (1 + match.error / (variance * 0.3 + 14)) });
  }
  const count = cells.length;
  const density = Math.min(3, Math.sqrt(count));
  const gw = Math.round(bounded(length(a) * density, 3, 384)),
    gh = Math.round(bounded(length(b) * density, 3, 384));
  const weights = new Float32Array(gw * gh),
    total = new Float32Array(gw * gh * 3);
  const radiusX = Math.max(0.85, Math.min(3.6, ((gw * length(b)) / Math.abs(det)) * 1.04));
  const radiusY = Math.max(0.85, Math.min(3.6, ((gh * length(a)) / Math.abs(det)) * 1.04));
  const halfW = (Math.abs(a[0]) + Math.abs(b[0])) / 2,
    halfH = (Math.abs(a[1]) + Math.abs(b[1])) / 2;
  const observations = [];
  const backProject = count > 1 && Math.max(length(a), length(b)) < 95;
  for (const cell of cells) {
    const minX = Math.max(0, Math.floor(cell.x - halfW)),
      maxX = Math.min(w - 1, Math.ceil(cell.x + halfW));
    const minY = Math.max(0, Math.floor(cell.y - halfH)),
      maxY = Math.min(h - 1, Math.ceil(cell.y + halfH));
    for (let y = minY; y <= maxY; y++)
      for (let x = minX; x <= maxX; x++) {
        const [u, v] = toUV(x - cell.x, y - cell.y);
        if (u < -0.5 || u >= 0.5 || v < -0.5 || v >= 0.5) continue;
        const tx = (u + 0.5) * gw - 0.5,
          ty = (v + 0.5) * gh - 0.5,
          p = (y * w + x) * 4;
        if (backProject) observations.push({ tx, ty, p, weight: cell.weight });
        for (let j = Math.ceil(ty - radiusY); j <= ty + radiusY; j++)
          for (let i = Math.ceil(tx - radiusX); i <= tx + radiusX; i++) {
            const wx = 1 - ((i - tx) / radiusX) ** 2,
              wy = 1 - ((j - ty) / radiusY) ** 2,
              k = wrap(j, gh) * gw + wrap(i, gw);
            const weight = wx * wx * wy * wy * cell.weight;
            weights[k] += weight;
            for (let c = 0; c < 3; c++) total[3 * k + c] += weight * img.data[p + c];
          }
      }
  }
  const pixels = new Uint8ClampedArray(gw * gh * 4);
  for (let k = 0; k < weights.length; k++) {
    const u = ((k % gw) + 0.5) / gw - 0.5,
      v = (Math.floor(k / gw) + 0.5) / gh - 0.5;
    const x = anchor[0] + u * a[0] + v * b[0],
      y = anchor[1] + u * a[1] + v * b[1];
    for (let c = 0; c < 3; c++)
      pixels[4 * k + c] =
        weights[k] > 0.001
          ? total[3 * k + c] / weights[k]
          : background && (x < 0 || x > w - 1 || y < 0 || y > h - 1)
            ? background[c]
            : colourAt(img, x, y, c);
    pixels[4 * k + 3] = 255;
  }
  // Predict what each original pixel would see through its finite footprint.
  // Feed only the measured residual back into the registered high-resolution
  // cell. Two bounded passes avoid chasing JPEG noise or registration outliers.
  if (backProject) {
    const change = new Float32Array(gw * gh * 3);
    const indices = new Int32Array(81),
      influence = new Float32Array(81);
    for (let iteration = 0; iteration < 2; iteration++) {
      change.fill(0);
      for (const { tx, ty, p, weight } of observations) {
        const prediction = [0, 0, 0];
        let norm = 0,
          n = 0;
        for (let j = Math.ceil(ty - radiusY); j <= ty + radiusY; j++)
          for (let i = Math.ceil(tx - radiusX); i <= tx + radiusX; i++) {
            const k = wrap(j, gh) * gw + wrap(i, gw),
              wx = 1 - ((i - tx) / radiusX) ** 2,
              wy = 1 - ((j - ty) / radiusY) ** 2;
            const coeff = wx * wx * wy * wy;
            indices[n] = k;
            influence[n++] = coeff;
            norm += coeff;
            for (let c = 0; c < 3; c++) prediction[c] += pixels[4 * k + c] * coeff;
          }
        if (norm < 1e-4) continue;
        for (let c = 0; c < 3; c++) {
          const diff = bounded(img.data[p + c] - prediction[c] / norm, -28, 28) * weight;
          for (let k = 0; k < n; k++) change[3 * indices[k] + c] += influence[k] * diff;
        }
      }
      for (let k = 0; k < weights.length; k++)
        if (weights[k] > 0.001) {
          for (let c = 0; c < 3; c++)
            pixels[4 * k + c] += 0.8 * bounded(change[3 * k + c] / weights[k], -14, 14);
        }
    }
  }
  const [tw, th] = tileDimensions(a, b);
  return { tile: enlargeCell({ data: pixels, width: gw, height: gh }, tw, th, 0.52), copies: count };
}

// Sparse emblems may show a second row while the other lattice direction
// lies wholly outside the tie. Measure the visible offsets and mark estimates.
export function isolatedRepeat(img) {
  const { width: w, height: h, data } = img,
    n = w * h;
  if (Math.min(w, h) < 9 || Math.max(w, h) > 240) return null;
  const colours = [0, 1, 2].map((c) => {
    const values = new Uint8Array(n);
    for (let i = 0; i < n; i++) values[i] = data[4 * i + c];
    values.sort();
    return values[Math.floor(n * 0.5)];
  });
  const distance = new Float32Array(n);
  for (let i = 0; i < n; i++) distance[i] = Math.hypot(...colours.map((v, c) => data[4 * i + c] - v));
  const sorted = distance.slice().sort(),
    q = (f) => sorted[Math.floor(f * (n - 1))];
  if (q(0.97) < 40 || q(0.65) > q(0.97) * 0.48) return null;
  const threshold = Math.max(30, q(0.65) * 1.8, q(0.97) * 0.37);
  const mask = new Uint8Array(n),
    queue = new Int32Array(n);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (distance[y * w + x] > threshold) {
        for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++)
          for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) mask[j * w + i] = 1;
      }
  const parts = [];
  for (let k = 0; k < n; k++) {
    if (!mask[k]) continue;
    let head = 0,
      tail = 1;
    queue[0] = k;
    mask[k] = 0;
    let left = w,
      right = -1,
      top = h,
      bottom = -1,
      area = 0,
      mass = 0,
      xs = 0,
      ys = 0;
    const tint = [0, 0, 0];
    while (head < tail) {
      const m = queue[head++],
        x = m % w,
        y = Math.floor(m / w);
      if (distance[m] > threshold) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
        const z = distance[m];
        xs += x * z;
        ys += y * z;
        mass += z;
        area++;
        for (let c = 0; c < 3; c++) tint[c] += data[4 * m + c];
      }
      for (const next of [
        x > 0 ? m - 1 : -1,
        x < w - 1 ? m + 1 : -1,
        y > 0 ? m - w : -1,
        y < h - 1 ? m + w : -1,
      ]) {
        if (next >= 0 && mask[next]) {
          mask[next] = 0;
          queue[tail++] = next;
        }
      }
    }
    if (area < 5) continue;
    const bw = right - left + 1,
      bh = bottom - top + 1;
    parts.push({
      left,
      right,
      top,
      bottom,
      x: xs / mass,
      y: ys / mass,
      bw,
      bh,
      area,
      colour: tint.map((v) => v / area),
      complete: left > 0 && top > 0 && right < w - 1 && bottom < h - 1,
    });
  }
  const allArea = parts.reduce((s, p) => s + p.area, 0);
  const intact = parts
    .filter((p) => p.complete && p.bw / p.bh > 0.28 && p.bw / p.bh < 3.5)
    .sort((a, b) => b.area - a.area);
  if (!intact.length) return null;
  const anchor = intact[0];
  const peers = parts.filter(
    (p) =>
      p !== anchor &&
      p.area / anchor.area > 0.48 &&
      p.area / anchor.area < 1.65 &&
      p.bw / anchor.bw > 0.62 &&
      p.bh / anchor.bh > 0.66 &&
      Math.hypot(...p.colour.map((v, c) => v - anchor.colour[c])) < 65,
  );
  if (!peers.length || (anchor.area + peers.reduce((s, p) => s + p.area, 0)) / allArea < 0.78)
    return null;
  const intactPeers = peers.filter((p) => p.complete);
  const measured = intactPeers.length ? intactPeers : peers;
  const vectors = measured
    .map((p) => [p.x - anchor.x, p.y - anchor.y])
    .sort((a, b) => length(a) - length(b));
  let a = vectors[0],
    b = vectors.find((v) => Math.abs(a[0] * v[1] - a[1] * v[0]) > 0.46 * length(a) * length(v));
  const estimated = !b || !intactPeers.length;
  if (!b) {
    let [dx, dy] = a;
    if (Math.abs(dy) > anchor.bh * 1.07) {
      if (dy < 0) {
        dx = -dx;
        dy = -dy;
      }
      a = [Math.max(2 * Math.abs(dx), anchor.bw * 2.3), 0];
      b = [dx, dy];
    } else {
      if (Math.abs(dx) < anchor.bw * 1.07) return null;
      a = [Math.abs(dx), Math.sign(dx) * dy];
      b = [0, Math.max(h, anchor.bh * 2.3)];
    }
  }
  if (a[0] * b[1] - a[1] * b[0] < 0) [a, b] = [b, a];
  // A sparse emblem needs a flat ground beyond its visible boundary. Carrying
  // studio light or a crease into every skew cell creates false diagonal seams.
  const clean = new ImageData(w, h);
  for (let k = 0; k < n; k++) {
    for (let c = 0; c < 3; c++) clean.data[4 * k + c] = colours[c];
    clean.data[4 * k + 3] = 255;
  }
  for (const part of [anchor, ...peers]) {
    const pad = bounded(Math.round(Math.min(part.bw, part.bh) * 0.24), 2, 6);
    const left = Math.max(0, part.left - pad),
      right = Math.min(w - 1, part.right + pad);
    const top = Math.max(0, part.top - pad),
      bottom = Math.min(h - 1, part.bottom + pad);
    const ring = [[], [], []];
    for (let y = top; y <= bottom; y++)
      for (let x = left; x <= right; x++) {
        if (x >= part.left && x <= part.right && y >= part.top && y <= part.bottom) continue;
        for (let c = 0; c < 3; c++) ring[c].push(data[4 * (y * w + x) + c]);
      }
    const base = ring.map((values, c) =>
      values.length ? values.sort((a, b) => a - b)[Math.floor(values.length / 2)] : colours[c],
    );
    for (let y = top; y <= bottom; y++)
      for (let x = left; x <= right; x++) {
        const fade =
          1 -
          bounded(
            Math.hypot(
              Math.max(0, part.left - x, x - part.right),
              Math.max(0, part.top - y, y - part.bottom),
            ) / pad,
            0,
            1,
          );
        const k = 4 * (y * w + x);
        for (let c = 0; c < 3; c++) clean.data[k + c] = colours[c] + fade * (data[k + c] - base[c]);
      }
  }
  return {
    a,
    b,
    anchor: [anchor.x, anchor.y],
    background: colours,
    estimated,
    pixels: clean,
    marks: { centres: measured, width: anchor.bw, height: anchor.bh },
  };
}
