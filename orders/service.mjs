// The static GitHub Pages studio never calls this service. A merchant runs
// the same frontend on a separate, configured commerce host to accept orders.
import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { PNG } from 'pngjs';
import { validSpec, fullArtwork, makerNotes } from '../docs/js/artwork.js';

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function openOrders(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL,
      spec TEXT NOT NULL, tile TEXT, price_id TEXT NOT NULL, created INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending', session_id TEXT UNIQUE, checkout_url TEXT,
      shipping TEXT, attempts INTEGER NOT NULL DEFAULT 0, due INTEGER DEFAULT 0, lease TEXT
    );
    CREATE INDEX IF NOT EXISTS orders_queue ON orders(state,due);`);
  return db;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function approvedArt(input) {
  if (!input || !uuid.test(input.requestId) || !validSpec(input.spec))
    throw new RequestError(400, 'The artwork dimensions are invalid.');
  const { version, lengthMm, bladeWidthMm, repeatA, repeatB, tileWidthPx, tileHeightPx } = input.spec;
  const spec = { version, lengthMm, bladeWidthMm, repeatA, repeatB, tileWidthPx, tileHeightPx };
  if (
    typeof input.tile !== 'string' ||
    input.tile.length > 1_700_000 ||
    !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(input.tile)
  )
    throw new RequestError(400, 'A PNG repeat tile is required.');
  const png = Buffer.from(input.tile.slice('data:image/png;base64,'.length), 'base64');
  if (png.length < 33 || png.readUInt32BE(16) !== tileWidthPx || png.readUInt32BE(20) !== tileHeightPx)
    throw new RequestError(400, 'The tile dimensions do not match the proof.');
  try {
    const decoded = PNG.sync.read(png);
    const tile = 'data:image/png;base64,' + PNG.sync.write(decoded).toString('base64');
    return { spec: JSON.stringify(spec), tile };
  } catch {
    throw new RequestError(400, 'The repeat tile could not be decoded.');
  }
}

export async function createCheckout(db, stripe, settings, input) {
  const { spec, tile } = approvedArt(input);
  const fingerprint = createHash('sha256').update(spec).update(tile).digest('hex');
  let row = db.prepare('SELECT * FROM orders WHERE request_id=?').get(input.requestId);
  if (!row) {
    if (db.prepare("SELECT COUNT(*) AS n FROM orders WHERE state='pending'").get().n >= 500)
      throw new RequestError(429, 'The order studio is at capacity. Please try again later.');
    db.prepare(
      `INSERT INTO orders (id,request_id,fingerprint,spec,tile,price_id,created) VALUES (?,?,?,?,?,?,?) ON CONFLICT(request_id) DO NOTHING`,
    ).run(randomUUID(), input.requestId, fingerprint, spec, tile, settings.priceId, Date.now());
    row = db.prepare('SELECT * FROM orders WHERE request_id=?').get(input.requestId);
  }
  if (row.fingerprint !== fingerprint || row.state !== 'pending')
    throw new RequestError(
      409,
      'This checkout has already been used. Start a new checkout for this design.',
    );
  if (row.checkout_url) return { url: row.checkout_url };
  const session = await stripe.checkout.sessions.create(
    {
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: [{ price: row.price_id, quantity: 1 }],
      client_reference_id: row.id,
      metadata: { studio: 'tieform', order_id: row.id },
      shipping_address_collection: { allowed_countries: settings.countries },
      ...(settings.shippingRate ? { shipping_options: [{ shipping_rate: settings.shippingRate }] } : {}),
      success_url: settings.origin + '/?session_id={CHECKOUT_SESSION_ID}',
      cancel_url: settings.origin + '/?checkout=cancelled#studio',
    },
    { idempotencyKey: 'tieform-checkout-' + row.id },
  );
  db.prepare('UPDATE orders SET session_id=?,checkout_url=? WHERE id=?').run(
    session.id,
    session.url,
    row.id,
  );
  return { url: session.url };
}

export async function applyEvent(db, stripe, event) {
  const object = event.data.object;
  if (object.metadata?.studio !== 'tieform') return;
  const row = db.prepare('SELECT * FROM orders WHERE id=?').get(object.metadata.order_id || '');
  if (!row || row.state !== 'pending' || (row.session_id && row.session_id !== object.id)) return;
  if (object.client_reference_id !== row.id || object.mode !== 'payment') return;
  if (event.type === 'checkout.session.expired') {
    db.prepare(
      "UPDATE orders SET state='expired',tile=NULL,checkout_url=NULL WHERE id=? AND state='pending'",
    ).run(row.id);
    return;
  }
  if (
    !['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type) ||
    object.payment_status !== 'paid'
  )
    return;
  // Retrieve the purchase from Stripe before recording it as paid. A browser
  // return URL can only read status and has no role in payment verification.
  const paid = await stripe.checkout.sessions.retrieve(object.id, { expand: ['line_items'] });
  if (
    paid.payment_status !== 'paid' ||
    paid.client_reference_id !== row.id ||
    paid.metadata?.order_id !== row.id
  )
    return;
  const items = paid.line_items?.data || [];
  if (items.length !== 1 || items[0].price?.id !== row.price_id || items[0].quantity !== 1)
    throw new Error('Paid order line item mismatch.');
  const shipping = paid.collected_information?.shipping_details || paid.shipping_details;
  if (!shipping?.name || !shipping.address?.country || !shipping.address?.line1)
    throw new Error('Paid order delivery details missing.');
  db.prepare(
    "UPDATE orders SET state='paid',session_id=?,checkout_url=NULL,shipping=?,due=0 WHERE id=? AND state='pending'",
  ).run(object.id, JSON.stringify({ name: shipping.name, address: shipping.address }), row.id);
}

export async function sendNext(db, settings, send = fetch, now = Date.now()) {
  const lease = randomUUID();
  const row = db
    .prepare(
      `UPDATE orders SET state='sending',due=?,attempts=attempts+1,lease=? WHERE id=(
    SELECT id FROM orders WHERE state IN ('paid','sending') AND due<=? ORDER BY created LIMIT 1
  ) RETURNING *`,
    )
    .get(now + 180_000, lease, now);
  if (!row) return false;
  try {
    const spec = JSON.parse(row.spec);
    const payload = {
      orderId: row.id,
      quantity: 1,
      shipping: JSON.parse(row.shipping),
      spec,
      fullTieSvg: fullArtwork(spec, row.tile),
      repeatTilePng: row.tile,
      notes: makerNotes(spec),
    };
    const response = await send(settings.makerURL, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: 'Bearer ' + settings.makerToken,
        'Content-Type': 'application/json',
        'Idempotency-Key': row.id,
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw new Error('Maker returned HTTP ' + response.status);
    db.prepare(
      "UPDATE orders SET state='sent',tile=NULL,shipping=NULL,lease=NULL WHERE id=? AND lease=?",
    ).run(row.id, lease);
  } catch {
    const delay = Math.min(3600000, 30000 * 2 ** Math.min(row.attempts - 1, 8));
    db.prepare("UPDATE orders SET state='paid',due=?,lease=NULL WHERE id=? AND lease=?").run(
      now + delay,
      row.id,
      lease,
    );
    console.warn('Maker delivery scheduled for retry', row.id);
  }
  return true;
}
