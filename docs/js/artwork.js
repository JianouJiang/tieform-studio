// Shared by the preview, the physical artwork export, and the order service.
export const tieLength = 1450;
export function outline(width) {
  const mid = width / 2,
    n = (v) => Number(v.toFixed(3));
  return `M ${n(mid)} 0 L ${n(mid + 16)} 17 Q ${n(mid + 13)} 215 ${n(mid + 10)} 490 Q ${n(mid + 9)} 620 ${n(mid + 12)} 765 C ${n(mid + 17)} 995 ${n(width - 3)} 1270 ${width} ${tieLength - 39} L ${n(mid)} ${tieLength} L 0 ${tieLength - 39} C 3 1270 ${n(mid - 17)} 995 ${n(mid - 12)} 765 Q ${n(mid - 9)} 620 ${n(mid - 10)} 490 Q ${n(mid - 13)} 215 ${n(mid - 16)} 17 Z`;
}

export function designSpec(pattern, options) {
  const angle = (options.angle * Math.PI) / 180;
  const scale = (options.mmPerPixel * options.scale) / 100;
  const transform = ([x, y]) =>
    [
      (x * Math.cos(angle) - y * Math.sin(angle)) * scale,
      (x * Math.sin(angle) + y * Math.cos(angle)) * scale,
    ].map((n) => Number(n.toFixed(5)));
  return {
    version: 1,
    lengthMm: tieLength,
    bladeWidthMm: options.width,
    repeatA: transform(pattern.a),
    repeatB: transform(pattern.b),
    tileWidthPx: pattern.tile.width,
    tileHeightPx: pattern.tile.height,
  };
}

export function validSpec(s) {
  if (!s || s.version !== 1 || s.lengthMm !== tieLength || ![70, 80, 90].includes(s.bladeWidthMm))
    return false;
  if (![s.tileWidthPx, s.tileHeightPx].every((n) => Number.isInteger(n) && n >= 1 && n <= 512))
    return false;
  if (
    ![s.repeatA, s.repeatB].every(
      (v) =>
        Array.isArray(v) &&
        v.length === 2 &&
        v.every(Number.isFinite) &&
        Math.hypot(...v) > 0.005 &&
        Math.hypot(...v) < 5000,
    )
  )
    return false;
  return s.repeatA[0] * s.repeatB[1] - s.repeatA[1] * s.repeatB[0] > 0.00001;
}

export function patternMatrix(s) {
  return [
    s.repeatA[0] / s.tileWidthPx,
    s.repeatA[1] / s.tileWidthPx,
    s.repeatB[0] / s.tileHeightPx,
    s.repeatB[1] / s.tileHeightPx,
    0,
    0,
  ];
}

export function fullArtwork(s, tileDataURL) {
  const matrix = patternMatrix(s)
    .map((n) => Number(n.toFixed(8)))
    .join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${s.bladeWidthMm}mm" height="${s.lengthMm}mm" viewBox="0 0 ${s.bladeWidthMm} ${s.lengthMm}">
<title>Tieform full-length face artwork</title>
<defs><pattern id="fabric" patternUnits="userSpaceOnUse" width="${s.tileWidthPx}" height="${s.tileHeightPx}" patternTransform="matrix(${matrix})"><image width="${s.tileWidthPx}" height="${s.tileHeightPx}" xlink:href="${tileDataURL}"/></pattern></defs>
<path d="${outline(s.bladeWidthMm)}" fill="url(#fabric)"/></svg>`;
}

export function makerNotes(spec) {
  return `Tieform • Maker proof
Finished length: ${spec.lengthMm} mm
Blade width: ${spec.bladeWidthMm} mm
Artwork colour space: sRGB
Full-tie.svg carries the finished face outline and physical repeat in millimetres.
Repeat-tile.png is one rectangular image cell. The two vectors in maker-brief.json give its placement in millimetres, from the top left, x right and y down. Angled repeats can have oblique axes.
Use the face artwork as a design reference. The maker supplies their own cut pattern, grain direction, seam allowances, backing and construction. Confirm repeat scale, material and colour on a fabric proof before production.
`;
}
