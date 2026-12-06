import { combineRepeats, enlargeCell, isolatedRepeat, refineVector, tileDimensions } from './detail.js';
import { stripeDetail } from './stripe-detail.js';

// All vectors are measured in pixels of the original, upright reference image.
export const clamp = (v, low, high) => Math.max(low, Math.min(high, v));
export function canvas(width, height) {
  const result = document.createElement('canvas');
  result.width = Math.max(1, Math.round(width));
  result.height = Math.max(1, Math.round(height));
  return result;
}

function raster(source, rect, maxEdge) {
  const ratio = Math.min(1, maxEdge / Math.max(rect.w, rect.h));
  const out = canvas(rect.w * ratio, rect.h * ratio);
  const ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, out.width, out.height);
  return ctx.getImageData(0, 0, out.width, out.height);
}

function colourVariance({ data, width, height }) {
  const sum = [0, 0, 0];
  let squares = 0;
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      sum[c] += data[i + c];
      squares += data[i + c] ** 2;
    }
  }
  const n = width * height;
  return Math.max(1, squares / n - sum.reduce((s, x) => s + (x / n) ** 2, 0));
}

// Find the shortest convincing local minimum. This avoids selecting a second
// or third multiple of a repeat when its pixel alignment happens to be better.
function fundamental(scores, low, high, limit) {
  const minima = [];
  for (let i = low; i <= high; i++) {
    if (scores[i] <= scores[i - 1] && scores[i] <= scores[i + 1]) minima.push(i);
  }
  if (!minima.length) return 0;
  const best = Math.min(...minima.map((i) => scores[i]));
  return minima.find((i) => scores[i] <= Math.min(limit, best * 1.6 + 0.075)) || 0;
}

function findStripes(img, native, rect, variance) {
  const { data, width: w, height: h } = img;
  if (variance < 65 || Math.min(w, h) < 8) return null;
  // A true stripe concentrates the colour variation along one normal. Scoring
  // the projected profiles avoids confusing a strong diagonal twill with the
  // much wider printed stripe, or biasing steep lines towards 45 degrees.
  const projectedSignal = (degrees) => {
    const theta = (degrees * Math.PI) / 180,
      dx = Math.cos(theta),
      dy = Math.sin(theta);
    const offset = Math.min(0, dx * (w - 1)) + Math.min(0, dy * (h - 1));
    const stride = Math.max(w, h) < 110 ? 1 : 2;
    const bins = Math.ceil((Math.abs(dx) * w + Math.abs(dy) * h) / stride) + 2;
    const hist = new Float64Array(bins * 4),
      total = [0, 0, 0];
    let n = 0;
    for (let y = 0; y < h; y += stride)
      for (let x = 0; x < w; x += stride) {
        const k = 4 * Math.round((x * dx + y * dy - offset) / stride),
          p = 4 * (y * w + x);
        hist[k + 3]++;
        n++;
        for (let c = 0; c < 3; c++) {
          hist[k + c] += data[p + c];
          total[c] += data[p + c];
        }
      }
    let signal = 0;
    for (let k = 0; k < hist.length; k += 4)
      if (hist[k + 3]) {
        for (let c = 0; c < 3; c++) signal += hist[k + c] ** 2 / hist[k + 3];
      }
    return (signal / n - total.reduce((v, q) => v + (q / n) ** 2, 0)) / variance;
  };
  let best = -Infinity,
    direction = 0;
  const consider = (deg) => {
    const signal = projectedSignal(deg);
    if (signal > best) {
      best = signal;
      direction = deg;
    }
  };
  for (let deg = 0; deg < 180; deg += 6) consider(deg);
  const rough = direction;
  for (let deg = rough - 5; deg <= rough + 5; deg += 0.4) consider(deg);
  if (best < 0.43) return null;
  const angle = (direction * Math.PI) / 180;
  let nx = Math.cos(angle),
    ny = Math.sin(angle);
  if (Math.abs(nx) < 0.025) nx = 0;
  if (Math.abs(ny) < 0.025) ny = 0;
  const minimum = Math.min(0, nx * (w - 1)) + Math.min(0, ny * (h - 1));
  const size = Math.ceil(Math.abs(nx) * (w - 1) + Math.abs(ny) * (h - 1)) + 2;
  const profile = new Float64Array(size * 3),
    counts = new Uint32Array(size);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = Math.round(x * nx + y * ny - minimum),
        p = (y * w + x) * 4;
      counts[k]++;
      for (let c = 0; c < 3; c++) profile[3 * k + c] += data[p + c];
    }
  const threshold = Math.max(2, Math.max(...counts) * 0.15);
  let first = counts.findIndex((n) => n >= threshold),
    last = size - 1;
  while (last > first && counts[last] < threshold) last--;
  if (first < 0 || last - first < 12) return null;
  for (let i = first; i <= last; i++) {
    for (let c = 0; c < 3; c++) profile[3 * i + c] /= Math.max(1, counts[i]);
  }
  const high = Math.floor((last - first) * 0.62);
  const scores = [Infinity];
  for (let lag = 1; lag <= high + 1; lag++) {
    let diff = 0;
    for (let i = first; i <= last - lag; i++)
      for (let c = 0; c < 3; c++) {
        diff += (profile[3 * i + c] - profile[3 * (i + lag) + c]) ** 2;
      }
    scores.push(diff / ((last - first - lag + 1) * variance * 2));
  }
  const period = fundamental(scores, Math.min(w, h) < 70 ? 3 : 5, high, 0.32);
  if (!period) return null;
  // A flat projection can also come from weave running across a printed motif.
  let signal = 0;
  for (let i = first; i < last - period / 2; i++)
    for (let c = 0; c < 3; c++) {
      signal += (profile[3 * i + c] - profile[3 * (i + Math.floor(period / 2)) + c]) ** 2;
    }
  if (signal / ((last - first - period / 2) * variance) < 0.65) return null;
  return stripeDetail(img, native, rect, angle, period, variance);
}

function offsetError(img, dx, dy, step, variance) {
  const { width: w, height: h, data } = img;
  let error = 0,
    count = 0;
  // Keep overlap and normalization comparable for translations of different sizes.
  for (let y = Math.max(0, -dy); y < h - Math.max(0, dy); y += step) {
    for (let x = Math.max(0, -dx); x < w - Math.max(0, dx); x += step) {
      const p = (y * w + x) * 4,
        q = p + (dy * w + dx) * 4;
      const r = data[p] - data[q],
        g = data[p + 1] - data[q + 1],
        b = data[p + 2] - data[q + 2];
      error += r * r + g * g + b * b;
      count++;
    }
  }
  return error / Math.max(1, 2 * count * variance);
}

function findBasis(img, fine, rect) {
  const { width: w, height: h } = img,
    variance = colourVariance(img);
  if (variance < 32 || Math.min(w, h) < 12) return null;
  const maxX = Math.floor(w * 0.48),
    maxY = Math.floor(h * 0.48);
  const small = Math.min(rect.w, rect.h) < 85;
  const minShift = small ? 2.7 : 5;
  const score = (x, y) => offsetError(img, x, y, small ? 1 : 2, variance);
  const chooseAxis = (max, vertical) => {
    const scores = [Infinity];
    for (let i = 1; i <= max + 1; i++) scores.push(vertical ? score(0, i) : score(i, 0));
    return fundamental(scores, Math.max(small ? 3 : 4, Math.floor(max * 0.07)), max, 0.32);
  };
  const px = chooseAxis(maxX, false),
    py = chooseAxis(maxY, true);
  let vectors;
  if (px && py) {
    vectors = [
      [px, 0],
      [0, py],
    ];
  } else {
    // Search oblique translations for staggered or rotated repeats.
    const stride = maxX * 2 + 1,
      field = new Float32Array(stride * (maxY + 1)).fill(Infinity);
    const at = (x, y) => y * stride + x + maxX;
    for (let y = 0; y <= maxY; y++)
      for (let x = -maxX; x <= maxX; x++) {
        if (Math.hypot(x, y) >= minShift) field[at(x, y)] = score(x, y);
      }
    const candidates = [];
    for (let y = 0; y < maxY; y++)
      for (let x = -maxX + 1; x < maxX; x++) {
        if (!y && x <= 0) continue;
        const cost = field[at(x, y)];
        if (cost > (small ? 0.52 : 0.26)) continue;
        if (cost > 0.26) {
          // Demanding an independent recurrence rejects smooth gradients that
          // happen to resemble themselves at a single short offset.
          const twice = Math.abs(2 * x) < w * 0.72 && 2 * y < h * 0.72;
          if (!twice || score(2 * x, 2 * y) > 0.69) continue;
          const half = score(Math.round(x * 0.5), Math.round(y * 0.5));
          if (half < cost + 0.14) continue;
        }
        let local = true;
        for (let j = Math.max(0, y - 1); j <= y + 1 && local; j++)
          for (let i = x - 1; i <= x + 1; i++) {
            if (field[at(i, j)] < cost) {
              local = false;
              break;
            }
          }
        if (local) candidates.push({ x, y, cost, size: Math.hypot(x, y) });
      }
    candidates.sort((a, b) => a.size * (1 + a.cost) - b.size * (1 + b.cost));
    // A half-repeat may resemble its neighbour while erasing an alternating
    // accent. Exhaust the well-supported 2D translations before relaxing the fit.
    for (const limit of small ? [0.26, 0.39, 0.52] : [0.26]) {
      const eligible = candidates.filter((v) => v.cost <= limit),
        a = eligible[0];
      if (!a) continue;
      const b = eligible.find((v) => Math.abs(a.x * v.y - a.y * v.x) > 0.42 * a.size * v.size);
      if (b) {
        vectors = [
          [a.x, a.y],
          [b.x, b.y],
        ];
        break;
      }
    }
    if (!vectors) return null;
  }
  const fineVar = colourVariance(fine);
  const rx = fine.width / w,
    ry = fine.height / h;
  const refined = vectors.map(([x, y]) => {
    const ox = Math.round(x * rx),
      oy = Math.round(y * ry);
    let best = Infinity,
      result = [ox, oy];
    const dx = Math.ceil(rx),
      dy = Math.ceil(ry);
    for (let j = oy - dy; j <= oy + dy; j++)
      for (let i = ox - dx; i <= ox + dx; i++) {
        if (Math.hypot(i, j) < Math.max(2.5, Math.hypot(ox, oy) * 0.7)) continue;
        const cost = offsetError(fine, i, j, small ? 1 : 2, fineVar);
        if (cost < best) {
          best = cost;
          result = [i, j];
        }
      }
    // A coarse image can align only on the second multiple of a small motif.
    // Check its integer submultiples at higher resolution before keeping it.
    const whole = result;
    for (const divisor of [3, 2]) {
      const hx = Math.round(whole[0] / divisor),
        hy = Math.round(whole[1] / divisor);
      if (Math.hypot(hx, hy) < minShift * Math.min(rx, ry)) continue;
      let candidate = [hx, hy],
        cost = Infinity;
      for (let j = hy - 1; j <= hy + 1; j++)
        for (let i = hx - 1; i <= hx + 1; i++) {
          const e = offsetError(fine, i, j, 2, fineVar);
          if (e < cost) {
            cost = e;
            candidate = [i, j];
          }
        }
      if (cost < Math.min(0.22, best * 1.7 + 0.075)) {
        result = candidate;
        break;
      }
    }
    return result.map((v, i) => v * (i ? rect.h / fine.height : rect.w / fine.width));
  });
  const determinant = refined[0][0] * refined[1][1] - refined[0][1] * refined[1][0];
  if (
    Math.abs(determinant) < 0.28 * Math.hypot(...refined[0]) * Math.hypot(...refined[1]) ||
    !determinant
  )
    return null;
  if (determinant < 0) refined.reverse();
  return refined;
}

// Sample a lattice cell in its own basis. Near an edge, blend the equivalent
// cell next door when available so periodic boundaries meet without a hard seam.
function cellTile(pixels, rect, a, b, feather) {
  const tile = canvas(clamp(Math.hypot(...a), 3, 512), clamp(Math.hypot(...b), 3, 512));
  const ctx = tile.getContext('2d'),
    out = ctx.createImageData(tile.width, tile.height);
  const { width: w, height: h, data } = pixels,
    sx = w / rect.w,
    sy = h / rect.h;
  const edge = (t) => (feather ? Math.max(0, 1 - Math.min(t, 1 - t) / 0.085) * 0.5 : 0);
  for (let y = 0; y < tile.height; y++)
    for (let x = 0; x < tile.width; x++) {
      const u = (x + 0.5) / tile.width,
        v = (y + 0.5) / tile.height,
        ex = edge(u),
        ey = edge(v);
      const colour = [0, 0, 0];
      let total = 0;
      for (let j = 0; j <= (ey > 0 ? 1 : 0); j++)
        for (let i = 0; i <= (ex > 0 ? 1 : 0); i++) {
          const s = u - 0.5 + i * (u < 0.5 ? 1 : -1),
            t = v - 0.5 + j * (v < 0.5 ? 1 : -1);
          let ix = (w - 1) / 2 + (a[0] * s + b[0] * t) * sx,
            iy = (h - 1) / 2 + (a[1] * s + b[1] * t) * sy;
          if ((i || j) && (ix < 0 || ix > w - 1 || iy < 0 || iy > h - 1)) continue;
          ix = clamp(ix, 0, w - 1);
          iy = clamp(iy, 0, h - 1);
          const x0 = Math.floor(ix),
            y0 = Math.floor(iy),
            x1 = Math.min(x0 + 1, w - 1),
            y1 = Math.min(y0 + 1, h - 1);
          const fx = ix - x0,
            fy = iy - y0,
            weight = (i ? ex : 1 - ex) * (j ? ey : 1 - ey);
          total += weight;
          for (let c = 0; c < 3; c++) {
            const top = data[(y0 * w + x0) * 4 + c] * (1 - fx) + data[(y0 * w + x1) * 4 + c] * fx;
            const bottom = data[(y1 * w + x0) * 4 + c] * (1 - fx) + data[(y1 * w + x1) * 4 + c] * fx;
            colour[c] += ((1 - fy) * top + fy * bottom) * weight;
          }
        }
      const p = (y * tile.width + x) * 4;
      for (let c = 0; c < 3; c++) out.data[p + c] = colour[c] / total;
      out.data[p + 3] = 255;
    }
  ctx.putImageData(out, 0, 0);
  return tile;
}

function reconstructCrop(source, rect, mode) {
  const pixels = raster(source, rect, 780),
    sx = rect.w / pixels.width,
    sy = rect.h / pixels.height;
  const original = ([x, y]) => [x * sx, y * sy];
  const local = ([x, y]) => [x / sx, y / sy];
  const nativeCell = (
    vectors,
    anchor,
    background,
    estimated = false,
    observations = pixels,
    marks = null,
  ) => {
    let [a, b] = vectors;
    const determinant = a[0] * b[1] - a[1] * b[0];
    if (Math.abs(determinant) < Math.max(1, 0.25 * Math.hypot(...a) * Math.hypot(...b))) return null;
    if (determinant < 0) [a, b] = [b, a];
    const combined = combineRepeats(observations, a, b, anchor, background, marks);
    const centre = anchor ? [anchor[0] + 0.5, anchor[1] + 0.5] : [pixels.width / 2, pixels.height / 2];
    const origin = original([centre[0] - (a[0] + b[0]) / 2, centre[1] - (a[1] + b[1]) / 2]);
    return {
      ...combined,
      a: original(a),
      b: original(b),
      origin,
      note: estimated
        ? 'Motif retained · spacing estimated'
        : combined.copies > 1
          ? 'Fabric repeat recovered · ' + combined.copies + ' copies aligned'
          : 'Fabric repeat recovered',
    };
  };
  if (mode !== 'tile') {
    const fine = raster(source, rect, 210),
      coarse = raster(source, rect, 88);
    const striped = findStripes(fine, pixels, rect, colourVariance(fine));
    if (striped && !striped.complex && mode === 'auto') {
      const { tile, a, b, origin, note } = striped;
      return { tile, a, b, origin, note };
    }
    let basis;
    if (striped?.complex) {
      const rc = canvas(fine.width, fine.height);
      rc.getContext('2d').putImageData(striped.residual, 0, 0);
      const small = raster(rc, { x: 0, y: 0, w: fine.width, h: fine.height }, 88);
      basis = findBasis(small, striped.residual, rect);
      // The secondary detail and the stripe must share both translations.
      if (
        basis &&
        basis.some(
          ([x, y]) =>
            offsetError(
              fine,
              Math.round((x * fine.width) / rect.w),
              Math.round((y * fine.height) / rect.h),
              1,
              colourVariance(fine),
            ) > 0.37,
        )
      )
        basis = null;
    } else if (!striped) basis = findBasis(coarse, fine, rect);
    if (basis) {
      const basisPx = basis.map((v) => refineVector(pixels, local(v)));
      const result = nativeCell(basisPx);
      if (result) return result;
    }
    const isolated = isolatedRepeat(pixels);
    if (isolated) {
      const result = nativeCell(
        [isolated.a, isolated.b],
        isolated.anchor,
        isolated.background,
        isolated.estimated,
        isolated.pixels,
        isolated.marks,
      );
      if (result) return result;
    }
  }
  const fallback = mode === 'auto',
    f = fallback ? 0.96 : 1;
  const a = [rect.w * f, 0],
    b = [0, rect.h * f];
  const raw = cellTile(pixels, rect, a, b, fallback);
  const data = raw.getContext('2d').getImageData(0, 0, raw.width, raw.height);
  const [tw, th] = tileDimensions(local(a), local(b));
  return {
    tile: enlargeCell(
      data,
      Math.max(raw.width, tw),
      Math.max(raw.height, th),
      mode === 'tile' ? 0.12 : 0.48,
    ),
    a,
    b,
    origin: [(rect.w - a[0]) / 2, (rect.h - b[1]) / 2],
    note: fallback
      ? 'Repeat uncertain · sample retained'
      : mode === 'motif'
        ? 'Motif retained · selection tiled'
        : 'Selection tiled',
  };
}
export function reconstruct(source, selection, mode = 'auto') {
  // Read whole native pixels once. A fractional canvas crop would low-pass
  // the screenshot before any registered observations could be recovered.
  if (mode === 'tile') return reconstructCrop(source, selection, mode);
  const w = source.naturalWidth || source.width,
    h = source.naturalHeight || source.height;
  const x = clamp(Math.floor(selection.x), 0, w - 1),
    y = clamp(Math.floor(selection.y), 0, h - 1);
  const rect = {
    x,
    y,
    w: clamp(Math.ceil(selection.x + selection.w) - x, 1, w - x),
    h: clamp(Math.ceil(selection.y + selection.h) - y, 1, h - y),
  };
  const result = reconstructCrop(source, rect, mode);
  result.origin[0] += x - selection.x;
  result.origin[1] += y - selection.y;
  return result;
}
