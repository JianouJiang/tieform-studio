// Estimate fractional stripe spacing across all visible repeats. Folding the
// native samples by their subpixel phase keeps narrow bands distinct.
import { tileDimensions } from './detail.js';

export function stripeDetail(img, native, rect, angle, initial, variance) {
  const { width: w, height: h, data } = img;
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 4400)));
  const bins = Math.max(8, Math.min(96, Math.round(initial * 1.8)));
  const hist = new Float64Array(bins * 4);
  const samples = [];
  for (let y = 0; y < h; y += step)
    for (let x = 0; x < w; x += step) samples.push({ x: x + 0.5, y: y + 0.5, p: 4 * (y * w + x) });
  let best = -Infinity,
    period = initial,
    theta = angle;
  const score = (direction, pitch) => {
    if (pitch < 2.5) return;
    hist.fill(0);
    const dx = Math.cos(direction) / pitch,
      dy = Math.sin(direction) / pitch;
    for (const s of samples) {
      const phase = s.x * dx + s.y * dy,
        k = 4 * (Math.floor((phase - Math.floor(phase)) * bins) % bins);
      for (let c = 0; c < 3; c++) hist[k + c] += data[s.p + c];
      hist[k + 3]++;
    }
    let energy = 0;
    for (let k = 0; k < hist.length; k += 4)
      if (hist[k + 3]) for (let c = 0; c < 3; c++) energy += hist[k + c] ** 2 / hist[k + 3];
    if (energy > best) {
      best = energy;
      period = pitch;
      theta = direction;
    }
  };
  for (let j = -3; j <= 3; j++)
    for (let i = -5; i <= 5; i++) score(angle + (j * Math.PI) / 240, initial + i * 0.16);
  const coarsePeriod = period,
    coarseAngle = theta;
  for (let j = -2; j <= 2; j++)
    for (let i = -3; i <= 3; i++) score(coarseAngle + (j * Math.PI) / 900, coarsePeriod + i * 0.042);
  let nx = Math.cos(theta),
    ny = Math.sin(theta);
  if (Math.abs(nx) < 0.016) nx = 0;
  if (Math.abs(ny) < 0.016) ny = 0;
  const px = (nx * w) / native.width / period,
    py = (ny * h) / native.height / period;
  const nativePeriod = 1 / Math.hypot(px, py),
    size = Math.max(32, Math.min(768, Math.round(nativePeriod * 5)));
  const sum = new Float64Array(size * 3),
    mass = new Float64Array(size);
  for (let y = 0; y < native.height; y++)
    for (let x = 0; x < native.width; x++) {
      const t = (x + 0.5) * px + (y + 0.5) * py,
        z = (t - Math.floor(t)) * size - 0.5,
        index = Math.floor(z),
        f = z - index,
        p = 4 * (y * native.width + x);
      for (let j = 0; j <= 1; j++) {
        const k = (index + j + size) % size,
          weight = j ? f : 1 - f;
        mass[k] += weight;
        for (let c = 0; c < 3; c++) sum[3 * k + c] += native.data[p + c] * weight;
      }
    }
  // Smooth weighted measurements on the circle. Sparse horizontal scans can
  // leave unsampled phase bins; interpolate between their nearest observations.
  const profile = new Float64Array(size * 3);
  const sigma = Math.max(0.55, (0.2 * size) / nativePeriod),
    radius = Math.ceil(2 * sigma);
  for (let k = 0; k < size; k++) {
    let denom = 0;
    for (let d = -radius; d <= radius; d++) {
      const s = (size + k + d) % size,
        weight = Math.exp(-0.5 * (d / sigma) ** 2);
      denom += weight * mass[s];
      for (let c = 0; c < 3; c++) profile[k * 3 + c] += sum[s * 3 + c] * weight;
    }
    if (denom > 0.0001) {
      for (let c = 0; c < 3; c++) profile[k * 3 + c] /= denom;
    } else {
      let dl = 1,
        dr = 1;
      while (dl < size && !mass[(k - dl + size) % size]) dl++;
      while (dr < size && !mass[(k + dr) % size]) dr++;
      const l = (k - dl + size) % size,
        r = (k + dr) % size;
      for (let c = 0; c < 3; c++)
        profile[k * 3 + c] =
          ((sum[3 * l + c] / mass[l]) * dr + (sum[3 * r + c] / mass[r]) * dl) / (dl + dr);
    }
  }
  const sharp = profile.slice(),
    off = Math.max(1, Math.round((size / nativePeriod) * 0.65));
  for (let k = 0; k < size; k++)
    for (let c = 0; c < 3; c++) {
      const centre = profile[k * 3 + c],
        low =
          (profile[((k - off + size) % size) * 3 + c] +
            2 * centre +
            profile[((k + off) % size) * 3 + c]) /
          4;
      sharp[k * 3 + c] = Math.max(
        0,
        Math.min(255, centre + Math.max(-17, Math.min(17, 0.95 * (centre - low)))),
      );
    }
  const lookup = (t, c, table) => {
    const z = (t - Math.floor(t)) * size - 0.5,
      idx = Math.floor(z),
      f = z - idx;
    return table[((idx + size) % size) * 3 + c] * (1 - f) + table[((idx + 1 + size) % size) * 3 + c] * f;
  };
  const a = [nx ? Math.abs((period * rect.w) / (w * nx)) : (nativePeriod * rect.w) / native.width, 0];
  const b = [0, ny ? Math.abs((period * rect.h) / (h * ny)) : (nativePeriod * rect.h) / native.height];
  const [tw, th] = tileDimensions(a, b);
  const tile = document.createElement('canvas');
  tile.width = Math.ceil(tw);
  tile.height = Math.ceil(th);
  const ctx = tile.getContext('2d'),
    out = ctx.createImageData(tile.width, tile.height);
  for (let y = 0; y < tile.height; y++)
    for (let x = 0; x < tile.width; x++) {
      const t = (Math.sign(nx) * (x + 0.5)) / tile.width + (Math.sign(ny) * (y + 0.5)) / tile.height,
        p = 4 * (y * tile.width + x);
      for (let c = 0; c < 3; c++) out.data[p + c] = lookup(t, c, sharp);
      out.data[p + 3] = 255;
    }
  ctx.putImageData(out, 0, 0);
  // A stripe plus a crest can explain most of the variance with stripes alone.
  // Test the residual colours and slow-varying interiors before accepting that
  // simplification. Keep the residual as a second way to register the full motif.
  const residual = new ImageData(w, h),
    salient = new Uint8Array(w * h);
  let distinct = 0,
    interior = 0;
  const palette = Array.from({ length: 48 }, (_, i) => [0, 1, 2].map((c) => lookup(i / 48, c, profile)));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        p = i * 4,
        t = ((x + 0.5) * nx + (y + 0.5) * ny) / period;
      const diff = [0, 1, 2].map((c) => data[p + c] - lookup(t, c, profile));
      const light = (diff[0] + diff[1] + diff[2]) / 3;
      for (let c = 0; c < 3; c++) residual.data[p + c] = 128 + 2 * (diff[c] - 0.48 * light);
      residual.data[p + 3] = 255;
      if (diff.reduce((s, d) => s + d * d, 0) < Math.max(700, variance * 0.25)) continue;
      let colourError = Infinity;
      for (const col of palette) {
        const dr = data[p] - col[0],
          dg = data[p + 1] - col[1],
          db = data[p + 2] - col[2],
          l = (dr + dg + db) / 3;
        colourError = Math.min(
          colourError,
          (dr - 0.55 * l) ** 2 + (dg - 0.55 * l) ** 2 + (db - 0.55 * l) ** 2,
        );
      }
      if (colourError > 780) {
        distinct++;
        salient[i] = 1;
      } else {
        let local = Infinity;
        for (const d of [-1, 0, 1]) {
          let err = 0;
          for (let c = 0; c < 3; c++)
            err += (data[p + c] - lookup(t + (d * 0.85) / period, c, profile)) ** 2;
          local = Math.min(local, err);
        }
        if (local > Math.max(2000, variance * 0.5)) {
          interior++;
          salient[i] = 1;
        }
      }
    }
  // A mismatched pinline leaves a long thin residual along the stripe.
  // Compact residuals (a badge, dot or flower) need a second spatial dimension.
  let compactArea = 0;
  const queue = new Int32Array(w * h);
  for (let k = 0; k < salient.length; k++) {
    if (!salient[k]) continue;
    let head = 0,
      tail = 1,
      xsum = 0,
      ysum = 0,
      xx = 0,
      xy = 0,
      yy = 0,
      xmin = w,
      xmax = 0,
      ymin = h,
      ymax = 0;
    queue[0] = k;
    salient[k] = 0;
    while (head < tail) {
      const index = queue[head++],
        x = index % w,
        y = Math.floor(index / w);
      xsum += x;
      ysum += y;
      xx += x * x;
      yy += y * y;
      xy += x * y;
      xmin = Math.min(xmin, x);
      xmax = Math.max(xmax, x);
      ymin = Math.min(ymin, y);
      ymax = Math.max(ymax, y);
      for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++)
        for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) {
          const v = j * w + i;
          if (salient[v]) {
            salient[v] = 0;
            queue[tail++] = v;
          }
        }
    }
    if (tail < 4) continue;
    xx = xx / tail - (xsum / tail) ** 2;
    yy = yy / tail - (ysum / tail) ** 2;
    xy = xy / tail - (xsum * ysum) / tail ** 2;
    const gap = Math.hypot(xx - yy, 2 * xy),
      major = (xx + yy + gap) / 2,
      minor = (xx + yy - gap) / 2;
    if (
      minor > 0.1 * major &&
      tail > 0.26 * (xmax - xmin + 1) * (ymax - ymin + 1) &&
      Math.sqrt(major) < 0.18 * Math.min(w, h)
    )
      compactArea += tail;
  }
  const complex =
    compactArea > Math.max(5, 0.001 * w * h) &&
    (compactArea > 0.34 * (distinct + interior) || compactArea > w * h * 0.016);
  return { tile, a, b, origin: [0, 0], note: 'Stripe repeat recovered', complex, residual };
}
