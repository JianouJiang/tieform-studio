import http from 'node:http';
import { createReadStream, mkdirSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import Stripe from 'stripe';
import { RequestError, openOrders, createCheckout, applyEvent, sendNext } from './service.mjs';

const root = fileURLToPath(new URL('../docs/', import.meta.url)),
  env = process.env;
const countries = (env.SHIPPING_COUNTRIES || '')
  .split(',')
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);
const settings = {
  origin: (env.PUBLIC_ORIGIN || '').replace(/\/$/, ''),
  priceId: env.STRIPE_PRICE_ID,
  makerURL: env.MAKER_URL,
  makerToken: env.MAKER_TOKEN,
  countries,
  shippingRate: env.STRIPE_SHIPPING_RATE_ID,
};
const isConfigured = Boolean(
  settings.origin &&
    settings.priceId &&
    env.STRIPE_SECRET_KEY &&
    env.STRIPE_WEBHOOK_SECRET &&
    settings.makerURL &&
    settings.makerToken &&
    countries.length,
);
if (isConfigured) {
  const origin = new URL(settings.origin);
  if (
    origin.origin !== settings.origin ||
    (origin.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(origin.hostname))
  )
    throw new Error('PUBLIC_ORIGIN must be an HTTPS origin or a loopback development origin.');
  if (new URL(settings.makerURL).protocol !== 'https:' || countries.some((c) => !/^[A-Z]{2}$/.test(c)))
    throw new Error('Check the maker HTTPS URL and shipping country codes.');
}
const stripe = isConfigured ? new Stripe(env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2 }) : null;
let db;
if (isConfigured) {
  const dir = resolve(env.ORDER_DATA_DIR || fileURLToPath(new URL('./data/', import.meta.url)));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  db = openOrders(resolve(dir, 'orders.sqlite'));
}
function json(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(data));
}
async function body(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new RequestError(413, 'This design is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
let cachedPrice,
  priceTime = 0;
async function shopInfo() {
  if (!isConfigured) return { available: false };
  if (cachedPrice && Date.now() - priceTime < 60000) return cachedPrice;
  const p = await stripe.prices.retrieve(settings.priceId);
  if (!p.active || p.type !== 'one_time' || !Number.isInteger(p.unit_amount) || p.unit_amount <= 0)
    return { available: false };
  const fmt = new Intl.NumberFormat('en', { style: 'currency', currency: p.currency });
  // Stripe's two special backwards-compatible currencies use two API decimals.
  const decimals = ['isk', 'ugx'].includes(p.currency) ? 2 : fmt.resolvedOptions().maximumFractionDigits;
  cachedPrice = { available: true, priceLabel: fmt.format(p.unit_amount / 10 ** decimals) };
  priceTime = Date.now();
  return cachedPrice;
}
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.tflite': 'application/octet-stream',
  '.txt': 'text/plain',
};
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost'),
      path = decodeURIComponent(url.pathname);
    if (path === '/api/shop' && req.method === 'GET') {
      json(res, 200, await shopInfo());
      return;
    }
    if (path.startsWith('/api/')) {
      if (!isConfigured) throw new RequestError(503, 'Paid orders are not connected.');
      if (path === '/api/checkout' && req.method === 'POST') {
        if (req.headers.origin !== settings.origin)
          throw new RequestError(403, 'Open checkout from the studio.');
        if (!(req.headers['content-type'] || '').startsWith('application/json'))
          throw new RequestError(415, 'Send a JSON design.');
        let input;
        const raw = await body(req, 1_800_000);
        try {
          input = JSON.parse(raw);
        } catch {
          throw new RequestError(400, 'Invalid design data.');
        }
        if (!(await shopInfo()).available) throw new RequestError(503, 'Checkout is not available.');
        json(res, 200, await createCheckout(db, stripe, settings, input));
        return;
      }
      if (path === '/api/stripe/webhook' && req.method === 'POST') {
        const raw = await body(req, 500_000);
        let event;
        try {
          event = stripe.webhooks.constructEvent(
            raw,
            req.headers['stripe-signature'],
            env.STRIPE_WEBHOOK_SECRET,
          );
        } catch {
          throw new RequestError(400, 'Invalid webhook signature.');
        }
        await applyEvent(db, stripe, event);
        json(res, 200, { received: true });
        return;
      }
      if (path === '/api/status' && req.method === 'GET') {
        const id = url.searchParams.get('session_id') || '';
        if (!/^cs_(test_|live_)?[A-Za-z0-9]{10,220}$/.test(id))
          throw new RequestError(400, 'Invalid checkout reference.');
        const row = db.prepare('SELECT state FROM orders WHERE session_id=?').get(id);
        json(res, 200, { paid: ['paid', 'sending', 'sent'].includes(row?.state) });
        return;
      }
      throw new RequestError(404, 'Unknown order endpoint.');
    }
    if (!['GET', 'HEAD'].includes(req.method)) throw new RequestError(405, 'Method unavailable.');
    const file = resolve(root, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(resolve(root) + sep)) throw new RequestError(404, 'File unavailable.');
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new RequestError(404, 'File unavailable.');
    const html = extname(file) === '.html';
    res.writeHead(200, {
      'Content-Type': types[extname(file)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'Cache-Control': html ? 'no-cache' : 'public, max-age=3600',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    if (html && isConfigured) {
      const page = await readFile(file, 'utf8');
      res.end(
        page.replace('name="tieform-order-api" content=""', 'name="tieform-order-api" content="/api/"'),
      );
      return;
    }
    createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res);
  } catch (e) {
    if (!e.status) console.error('Order studio request failed', e.type || e.code || e.name);
    if (!res.headersSent)
      json(res, e.status || 503, {
        error: e.status ? e.message : 'The order service is temporarily unavailable. Please try again.',
      });
    else res.end();
  }
});
if (isConfigured) {
  let working = false;
  const tick = async () => {
    if (working) return;
    working = true;
    try {
      const now = Date.now();
      // Abandoned checkouts have time to receive Stripe's expiry or delayed webhooks.
      db.prepare(
        "UPDATE orders SET state='expired',tile=NULL,checkout_url=NULL WHERE state='pending' AND created<?",
      ).run(now - 30 * 86400000);
      for (let i = 0; i < 8; i++) {
        if (!(await sendNext(db, settings))) break;
      }
    } catch (e) {
      console.error('Order queue unavailable', e.code || e.name);
    } finally {
      working = false;
    }
  };
  setInterval(tick, 15000).unref();
  void tick();
}
const port = Number(env.PORT || 4173),
  host = env.HOST || '127.0.0.1';
server.listen(port, host, () =>
  console.log(
    `Tieform running at http://${host}:${server.address().port} (orders ${isConfigured ? 'configured' : 'offline'})`,
  ),
);
