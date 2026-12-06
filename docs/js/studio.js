import { canvas, clamp, reconstruct } from './pattern.js';
import { designSpec } from './artwork.js';
import { paintPreview, makerPack, compareCrop } from './render.js';

const $ = (id) => document.getElementById(id);
const buttons = (query, fn) =>
  document.querySelectorAll(query).forEach((el) => el.addEventListener('click', () => fn(el)));
const samples = {
  photo: {
    file: 'regimental-study',
    name: 'Regimental silk · photographic reference',
    crop: [0.24, 0.465, 0.205, 0.332],
    sourceWidthMm: 213,
    angle: -32,
  },
  regimental: { file: 'regimental-swatch', name: 'Regimental stripe', sourceWidthMm: 140 },
  foulard: { file: 'foulard-swatch', name: 'Floral foulard', sourceWidthMm: 125 },
  pindot: { file: 'pindot-swatch', name: 'Club pindot', sourceWidthMm: 135 },
};
const state = {
  source: null,
  original: null,
  nativePattern: null,
  nativeRect: null,
  rect: null,
  pattern: null,
  view: 'knotted',
  zoom: 1,
  window: null,
  mmPerPixel: 1,
  revision: 0,
  manual: false,
  gesture: null,
};
const reference = $('reference'),
  preview = $('preview');
const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
const orderAPI = document.querySelector('meta[name=tieform-order-api]').content;
let shop = null,
  activeDownload = false,
  noticeTimer,
  dragDepth = 0;

function notify(message) {
  clearTimeout(noticeTimer);
  $('notice').textContent = message;
  $('notice').hidden = false;
  noticeTimer = setTimeout(() => {
    $('notice').hidden = true;
  }, 5500);
}
function closeDialogs() {
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
}
function openDialog(id) {
  closeDialogs();
  $(id).showModal();
}
function currentSpec() {
  return designSpec(state.pattern, {
    mmPerPixel: state.mmPerPixel,
    scale: Number($('scale').value),
    angle: Number($('rotation').value),
    width: Number($('width').value),
  });
}
function renderView() {
  if (!state.pattern || $('editor').hidden) return;
  const spec = currentSpec();
  const comparing = state.view === 'compare';
  preview.hidden = comparing;
  $('comparison').hidden = !comparing;
  if (comparing)
    compareCrop(
      state.original,
      state.nativeRect,
      state.nativePattern,
      $('detail-before'),
      $('detail-after'),
    );
  else {
    paintPreview(preview, state.pattern.tile, spec, state.view);
    preview.setAttribute(
      'aria-label',
      { knotted: 'Knotted tie', full: 'Full-length untied tie', fabric: 'Repeated fabric' }[state.view] +
        ' reconstructed from your selection',
    );
  }
  $('tie-size').textContent = `145 × ${spec.bladeWidthMm / 10} cm`;
  $('pattern-note').textContent = state.pattern.note;
}
function rebuild() {
  const sx = state.original.naturalWidth / state.source.width,
    sy = state.original.naturalHeight / state.source.height,
    r = state.rect;
  const exact = { x: r.x * sx, y: r.y * sy, w: r.w * sx, h: r.h * sy };
  const result = reconstruct(state.original, exact, $('method').value);
  state.nativePattern = result;
  state.nativeRect = exact;
  const displayVector = ([x, y]) => [x / sx, y / sy];
  state.pattern = { ...result, a: displayVector(result.a), b: displayVector(result.b) };
  const small = Math.min(exact.w, exact.h),
    repeatPixels = Math.min(Math.hypot(...result.a), Math.hypot(...result.b));
  let guidance = '';
  if (result.copies > 1 && repeatPixels < 8)
    guidance = ` Each repeat spans about ${Math.round(repeatPixels)} px. Fine markings are uncertain.`;
  else if (small < 18) guidance = ' A closer photo will help resolve fine details.';
  else if (small < 65 && !result.copies) guidance = ' Include a second copy of the motif when possible.';
  $('sample-pixels').textContent =
    `${Math.round(exact.w)} × ${Math.round(exact.h)} source pixels.` + guidance;
  renderView();
}
function route(scroll = true) {
  const hash = location.hash;
  const edit = !!state.source && hash === '#studio';
  $('landing').hidden = edit;
  $('editor').hidden = !edit;
  $('resume').hidden = !state.source;
  $('nav-studio').toggleAttribute('aria-current', hash !== '#library');
  if (hash !== '#library') $('nav-studio').setAttribute('aria-current', 'page');
  if (hash === '#library') $('nav-library').setAttribute('aria-current', 'page');
  else $('nav-library').removeAttribute('aria-current');
  if (edit) {
    drawReference();
    renderView();
  }
  if (scroll) {
    if (hash === '#library') $('library').scrollIntoView();
    else window.scrollTo(0, 0);
  }
}
window.addEventListener('hashchange', () => route());

function setView(view) {
  state.view = view;
  document
    .querySelectorAll('[data-view]')
    .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  renderView();
}
buttons('[data-view]', (b) => setView(b.dataset.view));
function setZoom(value) {
  state.zoom = clamp(value, 1, 8);
  const { source, rect } = state;
  const w = source.width / state.zoom,
    h = source.height / state.zoom;
  state.window = {
    x: clamp(rect.x + rect.w / 2 - w / 2, 0, source.width - w),
    y: clamp(rect.y + rect.h / 2 - h / 2, 0, source.height - h),
    w,
    h,
  };

  $('zoom-out').disabled = state.zoom === 1;
  $('zoom-in').disabled = state.zoom === 8;
  $('zoom-value').textContent = state.zoom + '×';
  drawReference();
}
$('zoom-out').addEventListener('click', () => setZoom(state.zoom / 2));
$('zoom-in').addEventListener('click', () => setZoom(state.zoom * 2));
function drawReference() {
  if (!state.source || !state.window || $('editor').hidden) return;
  const ctx = reference.getContext('2d'),
    v = state.window,
    r = state.rect;
  const well = $('reference-well'),
    css = getComputedStyle(well);
  const fit = Math.min(
    (well.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)) / v.w,
    (well.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)) / v.h,
  );
  if (!(fit > 0)) return;
  const cssW = Math.max(1, v.w * fit),
    cssH = Math.max(1, v.h * fit),
    dpr = Math.min(devicePixelRatio || 1, 2);
  reference.style.width = cssW + 'px';
  reference.style.height = cssH + 'px';
  const pw = Math.round(cssW * dpr),
    ph = Math.round(cssH * dpr);
  if (reference.width !== pw) reference.width = pw;
  if (reference.height !== ph) reference.height = ph;
  const sx = state.original.naturalWidth / state.source.width,
    sy = state.original.naturalHeight / state.source.height;
  ctx.setTransform(reference.width / v.w, 0, 0, reference.height / v.h, 0, 0);
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, v.w, v.h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(state.original, v.x * sx, v.y * sy, v.w * sx, v.h * sy, 0, 0, v.w, v.h);
  ctx.save();
  ctx.translate(-v.x, -v.y);
  ctx.fillStyle = 'rgba(22,18,16,.42)';
  ctx.beginPath();
  ctx.rect(v.x, v.y, v.w, v.h);
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.fill('evenodd');
  const unit = v.w / (reference.getBoundingClientRect().width || v.w);
  ctx.strokeStyle = 'rgba(40,26,16,.8)';
  ctx.lineWidth = 3.5 * unit;
  ctx.strokeRect(r.x, r.y, r.w, r.h);
  ctx.strokeStyle = '#fff9e7';
  ctx.lineWidth = 1.7 * unit;
  ctx.strokeRect(r.x, r.y, r.w, r.h);
  const side = 6 * unit;
  for (const x of [r.x, r.x + r.w])
    for (const y of [r.y, r.y + r.h]) {
      ctx.fillStyle = '#fff8e8';
      ctx.fillRect(x - side / 2, y - side / 2, side, side);
      ctx.strokeStyle = '#552535';
      ctx.lineWidth = 0.9 * unit;
      ctx.strokeRect(x - side / 2, y - side / 2, side, side);
    }
  ctx.restore();
}

function sourceFromImage(img) {
  const w = img.naturalWidth || img.width,
    h = img.naturalHeight || img.height;
  if (Math.min(w, h) < 8) throw new Error('This image is too small. Try a larger crop of the tie.');
  const ratio = Math.min(1, 1800 / Math.max(w, h)),
    source = canvas(w * ratio, h * ratio);
  const ctx = source.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, source.width, source.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, source.width, source.height);
  return source;
}
function imageFromURL(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('This image could not be opened. Try a PNG, JPG, or WebP.'));
    img.src = url;
  });
}
function boundedRect(rect) {
  const w = clamp(rect.w, Math.min(6, state.source.width), state.source.width);
  const h = clamp(rect.h, Math.min(6, state.source.height), state.source.height);
  return {
    x: clamp(rect.x, 0, state.source.width - w),
    y: clamp(rect.y, 0, state.source.height - h),
    w,
    h,
  };
}
async function startImage(url, name, sample, revision) {
  const img = await imageFromURL(url);
  if (revision !== state.revision) return;
  const source = sourceFromImage(img),
    w = source.width,
    h = source.height;
  state.source = source;
  state.original = img;
  state.manual = false;
  state.gesture = null;
  state.pattern = null;
  const small = Math.min(w, h) * 0.27;
  if (sample) {
    const [x, y, sw, sh] = sample.crop || [0.22, 0.16, 0.56, 0.68];
    state.rect = boundedRect({ x: x * w, y: y * h, w: sw * w, h: sh * h });
    state.mmPerPixel = sample.sourceWidthMm / w;
  } else {
    state.rect = boundedRect({ x: w / 2 - small / 2, y: h * 0.55 - small / 2, w: small, h: small });
    state.mmPerPixel = 80 / (state.rect.w * 1.8);
  }
  $('project-name').textContent = name;
  $('detection').textContent = sample ? 'Sample fabric selected.' : 'Looking for the tie in your photo…';
  $('scale').value = '100';
  $('rotation').value = sample?.angle || 0;
  $('width').value = '80';
  $('method').value = 'auto';
  $('scale-value').textContent = '100%';
  $('rotation-value').textContent = $('rotation').value + '°';
  closeDialogs();
  // Keep one studio history entry when another image replaces the reference.
  if (location.hash !== '#studio') location.hash = 'studio';
  route();
  setView('knotted');
  setZoom(1);
  rebuild();
  $('editor-title').focus({ preventScroll: true });
  if (sample) return;
  try {
    const { locateTie } = await import('./detect.js');
    const found = await locateTie(source);
    if (revision !== state.revision || state.manual) return;
    if (found) {
      state.rect = boundedRect(found.rect);
      state.mmPerPixel = 80 / found.referenceWidth;
      $('detection').textContent = 'Tie located. Check the selected fabric.';
      let zoom = 1;
      while (zoom < 4 && (state.rect.w * zoom) / source.width < 0.19) zoom *= 2;
      setZoom(zoom);
      rebuild();
    } else $('detection').textContent = 'Choose the tie fabric on the photo.';
  } catch {
    if (revision === state.revision && !state.manual)
      $('detection').textContent = 'Choose the tie fabric on the photo.';
  }
}
async function loadFile(file) {
  if (!file) return;
  if (!imageTypes.includes(file.type)) return notify('Choose a JPG, PNG, or WebP image.');
  if (file.size > 24 * 1024 * 1024) return notify('Choose an image smaller than 24 MB.');
  const revision = ++state.revision,
    url = URL.createObjectURL(file);
  try {
    await startImage(url, file.name === 'image.png' ? 'Pasted reference' : file.name, null, revision);
  } catch (e) {
    if (revision === state.revision) notify(e.message);
  } finally {
    URL.revokeObjectURL(url);
  }
}
async function loadSample(id) {
  const sample = samples[id],
    revision = ++state.revision;
  try {
    await startImage(
      new URL('../assets/' + sample.file + '.webp', import.meta.url).href,
      sample.name,
      sample,
      revision,
    );
  } catch (e) {
    if (revision === state.revision) notify(e.message);
  }
}
buttons('[data-sample]', (b) => loadSample(b.dataset.sample));
$('sample-photo').addEventListener('click', () => loadSample('photo'));
$('file').addEventListener('change', (e) => {
  loadFile(e.target.files[0]);
  e.target.value = '';
});
buttons('[data-upload]', () => {
  closeDialogs();
  $('file').click();
});
buttons('[data-help]', () => openDialog('help-dialog'));
buttons('[data-close]', (b) => b.closest('dialog').close());
document.querySelectorAll('dialog').forEach((d) =>
  d.addEventListener('click', (e) => {
    const r = d.getBoundingClientRect();
    if (
      e.target === d &&
      (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
    )
      d.close();
  }),
);

if (/mac|iphone|ipad/i.test(navigator.platform))
  document.querySelectorAll('.paste-key').forEach((e) => (e.textContent = '⌘ + V'));
buttons('[data-paste]', async () => {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => imageTypes.includes(t));
      if (type) {
        const blob = await item.getType(type);
        await loadFile(new File([blob], 'image.png', { type }));
        return;
      }
    }
  } catch {
    /* Native paste also works when clipboard-read is denied. */
  }
  $('paste-target').textContent = '';
  openDialog('paste-dialog');
  $('paste-target').focus();
});
document.addEventListener('paste', (e) => {
  const data = e.clipboardData;
  const file =
    Array.from(data?.items || [])
      .find((item) => item.kind === 'file' && item.type.startsWith('image/'))
      ?.getAsFile() || data?.files?.[0];
  if (file) {
    e.preventDefault();
    loadFile(file);
  } else if ($('paste-dialog').open) {
    e.preventDefault();
    notify('Copy the image itself, or choose an image file.');
  }
});
function hasFile(e) {
  return Array.from(e.dataTransfer?.types || []).includes('Files');
}
window.addEventListener('dragenter', (e) => {
  if (hasFile(e)) {
    e.preventDefault();
    dragDepth++;
    $('drop-screen').hidden = false;
  }
});
window.addEventListener('dragleave', (e) => {
  if (hasFile(e)) {
    dragDepth = Math.max(0, dragDepth - 1);
    $('drop-screen').hidden = !dragDepth;
  }
});
window.addEventListener('dragover', (e) => {
  if (hasFile(e)) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }
});
window.addEventListener('drop', (e) => {
  if (hasFile(e)) {
    e.preventDefault();
    dragDepth = 0;
    $('drop-screen').hidden = true;
    loadFile(e.dataTransfer.files[0]);
  }
});

function point(e) {
  const r = reference.getBoundingClientRect(),
    v = state.window;
  return {
    x: clamp(((e.clientX - r.left) * v.w) / r.width + v.x, v.x, v.x + v.w),
    y: clamp(((e.clientY - r.top) * v.h) / r.height + v.y, v.y, v.y + v.h),
  };
}
function manualSelection() {
  state.manual = true;
  $('detection').textContent = 'Your fabric selection.';
}
reference.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || state.gesture) return;
  const p = point(e),
    r = state.rect,
    hit = (11 * state.window.w) / reference.getBoundingClientRect().width;
  const corners = [
    [r.x, r.y],
    [r.x + r.w, r.y],
    [r.x, r.y + r.h],
    [r.x + r.w, r.y + r.h],
  ];
  const nearest = corners
    .map(([x, y], i) => ({ i, d: Math.hypot(p.x - x, p.y - y) }))
    .sort((a, b) => a.d - b.d)[0];
  const inside = p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  const action = nearest.d <= hit ? 'resize' : inside ? 'move' : 'draw';
  let anchor = p;
  if (action === 'resize') {
    const [x, y] = corners[3 - nearest.i];
    anchor = { x, y };
  }
  state.gesture = { id: e.pointerId, action, start: p, anchor, rect: { ...r } };
  manualSelection();
  reference.setPointerCapture(e.pointerId);
});
reference.addEventListener('pointermove', (e) => {
  const g = state.gesture;
  if (!g || e.pointerId !== g.id) return;
  const p = point(e);
  if (g.action === 'move')
    state.rect = boundedRect({ ...g.rect, x: g.rect.x + p.x - g.start.x, y: g.rect.y + p.y - g.start.y });
  else
    state.rect = boundedRect({
      x: Math.min(g.anchor.x, p.x),
      y: Math.min(g.anchor.y, p.y),
      w: Math.abs(p.x - g.anchor.x),
      h: Math.abs(p.y - g.anchor.y),
    });
  drawReference();
});
function endGesture(e) {
  const g = state.gesture;
  if (!g || g.id !== e.pointerId) return;
  if (e.type === 'pointercancel') state.rect = g.rect;
  if (reference.hasPointerCapture(e.pointerId)) reference.releasePointerCapture(e.pointerId);
  state.gesture = null;
  drawReference();
  rebuild();
}
reference.addEventListener('pointerup', endGesture);
reference.addEventListener('pointercancel', endGesture);
reference.addEventListener('keydown', (e) => {
  const delta = ((e.shiftKey ? 8 : 1) * state.window.w) / reference.getBoundingClientRect().width,
    r = { ...state.rect };
  switch (e.key) {
    case 'ArrowLeft':
      r.x -= delta;
      break;
    case 'ArrowRight':
      r.x += delta;
      break;
    case 'ArrowUp':
      r.y -= delta;
      break;
    case 'ArrowDown':
      r.y += delta;
      break;
    case '+':
    case '=':
    case '-': {
      const factor = e.key === '-' ? 0.9 : 1.1;
      const w = r.w * factor,
        h = r.h * factor;
      r.x += (r.w - w) / 2;
      r.y += (r.h - h) / 2;
      r.w = w;
      r.h = h;
      break;
    }
    default:
      return;
  }
  e.preventDefault();
  manualSelection();
  state.rect = boundedRect(r);
  drawReference();
  rebuild();
});
for (const [id, suffix] of [
  ['scale', '%'],
  ['rotation', '°'],
]) {
  $(id).addEventListener('input', () => {
    $(id + '-value').textContent = $(id).value + suffix;
    renderView();
  });
}
$('width').addEventListener('change', renderView);
$('method').addEventListener('change', rebuild);
new ResizeObserver(() => {
  drawReference();
  renderView();
}).observe($('preview-well'));
$('download').addEventListener('click', async () => {
  if (activeDownload || !state.pattern) return;
  activeDownload = true;
  $('download').disabled = true;
  $('download-label').textContent = 'Preparing 300 ppi files…';
  try {
    const blob = await makerPack(state.pattern.tile, currentSpec()),
      url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'tieform-maker-files.zip';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    notify('Your maker files are ready.');
  } catch {
    notify('The files could not be generated. Try a smaller fabric selection.');
  } finally {
    activeDownload = false;
    $('download').disabled = false;
    $('download-label').textContent = 'Download maker files';
  }
});

async function connectOrders() {
  if (!orderAPI) return;
  try {
    const response = await fetch(orderAPI + 'shop');
    if (!response.ok) return;
    shop = await response.json();
    if (!shop.available) return;
    $('order').hidden = false;
    $('order-note').textContent = 'The maker receives your approved artwork after payment.';
    const checkout = new URL(location.href).searchParams.get('session_id');
    if (checkout) {
      const status = await fetch(orderAPI + 'status?session_id=' + encodeURIComponent(checkout)).then(
        (r) => r.json(),
      );
      notify(
        status.paid
          ? 'Payment confirmed. Your design is with the order studio.'
          : 'Checkout returned. Payment confirmation is pending.',
      );
      history.replaceState(null, '', location.pathname + location.hash);
    }
  } catch {
    /* The independent image studio remains available while ordering is offline. */
  }
}
$('order').addEventListener('click', () => {
  if (!shop?.available || !state.pattern) return;
  const spec = currentSpec();
  $('quote').textContent =
    `One ${spec.lengthMm / 10} × ${spec.bladeWidthMm / 10} cm tie · ${shop.priceLabel}. Delivery details and the final total appear at checkout.`;
  openDialog('order-dialog');
});
let orderAttempt;
$('approve').addEventListener('click', async () => {
  const button = $('approve');
  if (button.disabled || !shop?.available) return;
  button.disabled = true;
  try {
    const artwork = { spec: currentSpec(), tile: state.pattern.tile.toDataURL('image/png') };
    const contents = JSON.stringify(artwork);
    if (!orderAttempt || orderAttempt.contents !== contents)
      orderAttempt = { id: crypto.randomUUID(), contents };
    const r = await fetch(orderAPI + 'checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...artwork, requestId: orderAttempt.id }),
    });
    const data = await r.json();
    if (!r.ok) {
      if (r.status === 409) orderAttempt = null;
      throw new Error(data.error || 'Checkout is unavailable. Your design is still here.');
    }
    try {
      const src = state.source,
        r = state.rect;
      sessionStorage.setItem(
        'tieform-checkout-draft',
        JSON.stringify({
          image: src.toDataURL('image/webp', 0.91),
          name: $('project-name').textContent,
          crop: [r.x / src.width, r.y / src.height, r.w / src.width, r.h / src.height],
          sourceWidthMm: state.mmPerPixel * src.width,
          angle: Number($('rotation').value),
          scale: $('scale').value,
          width: $('width').value,
          method: $('method').value,
          view: state.view,
          id: orderAttempt.id,
        }),
      );
    } catch {
      /* Browser storage may be unavailable in private browsing. */
    }
    location.assign(data.url);
  } catch (e) {
    notify(e.message);
  } finally {
    button.disabled = false;
  }
});
async function restoreCheckoutDraft() {
  const params = new URL(location.href).searchParams;
  if (!orderAPI || (!params.has('session_id') && params.get('checkout') !== 'cancelled')) return;
  try {
    const draft = JSON.parse(sessionStorage.getItem('tieform-checkout-draft'));
    if (!draft?.image) return;
    await startImage(draft.image, draft.name, draft, ++state.revision);
    $('scale').value = draft.scale;
    $('scale-value').textContent = draft.scale + '%';
    $('width').value = draft.width;
    $('method').value = draft.method;
    $('detection').textContent = 'Your approved fabric selection.';
    rebuild();
    setView(draft.view);
    sessionStorage.removeItem('tieform-checkout-draft');
    // Restoring a lossy photo can change the reconstructed pixels. A new
    // approval is a new checkout attempt and never rewrites the previous proof.
    if (params.get('checkout') === 'cancelled') {
      history.replaceState(null, '', location.pathname + '#studio');
      notify('Checkout cancelled. Your design is ready to edit.');
    }
  } catch {
    /* The public studio also works without session storage. */
  }
}
route(false);
restoreCheckoutDraft().finally(connectOrders);
