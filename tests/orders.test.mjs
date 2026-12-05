import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import Stripe from 'stripe';
import { openOrders, createCheckout, applyEvent, sendNext } from '../orders/service.mjs';
import { designSpec, validSpec, fullArtwork, patternMatrix } from '../docs/js/artwork.js';

const settings = {
  priceId: 'price_test',
  countries: ['GB'],
  origin: 'https://studio.example',
  makerURL: 'https://maker.example/orders',
  makerToken: 'fixture-only',
};
function artwork() {
  const png = new PNG({ width: 2, height: 2 });
  png.data.fill(240);
  return {
    requestId: randomUUID(),
    tile: 'data:image/png;base64,' + PNG.sync.write(png).toString('base64'),
    spec: {
      version: 1,
      lengthMm: 1450,
      bladeWidthMm: 80,
      tileWidthPx: 2,
      tileHeightPx: 2,
      repeatA: [8, 0],
      repeatB: [0, 12],
    },
  };
}
function fakeStripe() {
  const state = { created: 0 };
  const sessions = {
    create: async (params, options) => {
      state.created++;
      state.params = params;
      state.key = options.idempotencyKey;
      state.session = {
        id: 'cs_test_123456789000',
        url: 'https://checkout.stripe.example/fixture',
        ...params,
      };
      return state.session;
    },
    retrieve: async () => ({
      ...state.session,
      payment_status: 'paid',
      line_items: { data: [{ price: { id: settings.priceId }, quantity: 1 }] },
      collected_information: {
        shipping_details: { name: 'Test buyer', address: { line1: 'Example road', country: 'GB' } },
      },
    }),
  };
  return { checkout: { sessions }, state };
}

test('physical SVG and preview use the same repeat transformation', () => {
  const s = designSpec(
    { tile: { width: 10, height: 20 }, a: [20, 0], b: [4, 30] },
    { mmPerPixel: 0.5, scale: 100, angle: 90, width: 80 },
  );
  assert.ok(validSpec(s));
  assert.deepEqual(
    patternMatrix(s).map((n) => n || 0),
    [0, 1, -0.75, 0.1, 0, 0],
  );
  const svg = fullArtwork(s, 'data:image/png;base64,AA==');
  assert.match(svg, /width="80mm" height="1450mm"/);
  assert.match(svg, /patternTransform="matrix\(0 1 -0.75 0.1 0 0\)"/);
  assert.equal(validSpec({ ...s, repeatB: s.repeatA }), false);
});

test('only a verified paid session reaches the maker, with retry-safe artwork and no reference photo', async (t) => {
  const db = openOrders(':memory:');
  t.after(() => db.close());
  const stripe = fakeStripe(),
    input = artwork();
  const a = await createCheckout(db, stripe, settings, input);
  assert.deepEqual(await createCheckout(db, stripe, settings, input), a);
  assert.equal(stripe.state.created, 1);
  assert.equal(stripe.state.params.line_items[0].price, settings.priceId);
  await assert.rejects(
    createCheckout(db, stripe, settings, { ...input, spec: { ...input.spec, bladeWidthMm: 90 } }),
    { status: 409 },
  );
  const event = {
    type: 'checkout.session.completed',
    data: { object: { ...stripe.state.session, payment_status: 'unpaid' } },
  };
  await applyEvent(db, stripe, event);
  const calls = [];
  const maker = async (url, req) => {
    calls.push({ url, ...req });
    return { ok: calls.length > 1, status: calls.length > 1 ? 202 : 503 };
  };
  assert.equal(await sendNext(db, settings, maker), false);
  event.data.object.payment_status = 'paid';
  await applyEvent(db, stripe, event);
  await applyEvent(db, stripe, event);
  const now = Date.now();
  await sendNext(db, settings, maker, now);
  assert.equal(await sendNext(db, settings, maker, now + 1), false);
  await sendNext(db, settings, maker, now + 30001);
  await applyEvent(db, stripe, event);
  assert.equal(await sendNext(db, settings, maker, now + 60000), false);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers['Idempotency-Key'], calls[1].headers['Idempotency-Key']);
  const body = JSON.parse(calls[1].body);
  assert.equal(body.shipping.address.country, 'GB');
  assert.match(body.fullTieSvg, /height="1450mm"/);
  assert.equal(body.spec.bladeWidthMm, 80);
  assert.equal(body.quantity, 1);
  assert.equal(Object.keys(body).includes('reference'), false);
  const row = db.prepare('SELECT * FROM orders').get();
  assert.equal(row.state, 'sent');
  assert.equal(row.shipping, null);
  assert.equal(row.tile, null);
});

test('expired or malformed designs cannot be ordered using the original request', async (t) => {
  const db = openOrders(':memory:');
  t.after(() => db.close());
  const stripe = fakeStripe(),
    input = artwork();
  await assert.rejects(
    createCheckout(db, stripe, settings, { ...input, tile: 'data:image/png;base64,AA==' }),
    { status: 400 },
  );
  await assert.rejects(
    createCheckout(db, stripe, settings, { ...input, spec: { ...input.spec, tileWidthPx: 1000 } }),
    { status: 400 },
  );
  assert.equal(stripe.state.created, 0);
  await createCheckout(db, stripe, settings, input);
  await applyEvent(db, stripe, {
    type: 'checkout.session.expired',
    data: { object: stripe.state.session },
  });
  await assert.rejects(createCheckout(db, stripe, settings, input), { status: 409 });
  assert.equal(db.prepare('SELECT tile FROM orders').get().tile, null);
});

test('HTTP webhook rejects an unsigned body and accepts an authentic unrelated event without dispatch', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tieform-order-test-'));
  const secret = 'whsec_unit_fixture';
  const proc = spawn(process.execPath, ['orders/server.mjs'], {
    env: {
      ...process.env,
      PORT: '0',
      HOST: '127.0.0.1',
      PUBLIC_ORIGIN: 'https://studio.example',
      MAKER_URL: settings.makerURL,
      MAKER_TOKEN: settings.makerToken,
      STRIPE_PRICE_ID: settings.priceId,
      STRIPE_SECRET_KEY: 'sk_test_fixture',
      STRIPE_WEBHOOK_SECRET: secret,
      SHIPPING_COUNTRIES: 'GB',
      ORDER_DATA_DIR: dir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    const exit = once(proc, 'exit');
    proc.kill();
    await exit;
    await rm(dir, { recursive: true, force: true });
  });
  const [ready] = await once(proc.stdout, 'data');
  const port = String(ready).match(/127\.0\.0\.1:(\d+)/)[1],
    base = 'http://127.0.0.1:' + port;
  const raw = JSON.stringify({
    type: 'checkout.session.completed',
    data: { object: { metadata: { studio: 'elsewhere' } } },
  });
  const deliver = (sig) =>
    fetch(base + '/api/stripe/webhook', {
      method: 'POST',
      headers: { 'stripe-signature': sig },
      body: raw,
    });
  assert.equal((await deliver('invalid')).status, 400);
  const stripe = new Stripe('sk_test_fixture');
  const signature = stripe.webhooks.generateTestHeaderString({ payload: raw, secret });
  assert.equal((await deliver(signature)).status, 200);
  assert.equal((await fetch(base + '/api/checkout', { method: 'POST', body: '{}' })).status, 403);
});
