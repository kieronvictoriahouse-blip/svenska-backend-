const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createServer } = require('node:http');
const { once } = require('node:events');
const Stripe = require('stripe');
const { startStripeHttpsGateway, route, maxBytes } = require('./recette/stripe-https-gateway.cjs');

const key = 'sk_test_recette_factice';
const secret = 'whsec_recette_factice';
const ids = { orderId: '44f497b7-8fa9-4c7f-86e0-20d6e0e9ce48', attemptId: '14b33fa0-7ba9-4af1-9499-680e16a1cb68' };
const sdk = new Stripe(key);

function event(extra = {}) {
  return JSON.stringify({
    id: 'evt_recette_fictive', object: 'event', livemode: false, type: 'checkout.session.completed',
    data: { object: {
      id: 'cs_test_recette_fictive', object: 'checkout.session', livemode: false, payment_status: 'paid',
      status: 'complete', amount_total: 1220, currency: 'eur', metadata: {
        order_id: ids.orderId, conversion_attempt_id: ids.attemptId,
      }, ...extra,
    } },
  });
}

function signed(body) {
  return sdk.webhooks.generateTestHeaderString({ payload: body, secret });
}

async function setup(t) {
  const traces = [];
  let redirect = false;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    traces.push({ path: req.url, body: Buffer.concat(chunks).toString(), signature: req.headers['stripe-signature'] });
    if (redirect) {
      return res.writeHead(307, { location: 'http://127.0.0.1:' + server.address().port + '/autre' }).end();
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      received: true, payment_work: 'queued', prive: 'détail non exporté',
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const observations = [];
  const gateway = await startStripeHttpsGateway({ ...ids, amountMinor: 1220, observe: item => observations.push(item) });
  t.after(() => gateway.close());
  const backendOrigin = 'http://127.0.0.1:' + server.address().port;
  const configure = () => gateway.configure({ apiKey: key, secret, backendOrigin });
  const post = (body, options = {}) => fetch(gateway.origin + (options.path || route), {
    method: 'POST', headers: { 'Content-Type': options.media || 'application/json',
      ...(options.signature === null ? {} : { 'Stripe-Signature': options.signature ?? signed(body) }) },
    body, redirect: 'error',
  });
  return { gateway, configure, post, traces, observations, enableRedirect: () => { redirect = true; } };
}

test('la passerelle HTTPS de recette n’expose que le POST Stripe autorisé', async t => {
  const r = await setup(t);
  const body = event();
  assert.equal((await fetch(r.gateway.origin + '/api/admin')).status, 404);
  assert.equal((await fetch(r.gateway.origin + route)).status, 405);
  assert.equal((await r.post(body, { path: route + '?autre=1' })).status, 404);
  assert.equal((await r.post(body, { media: 'text/plain' })).status, 415);
  assert.equal((await r.post(body, { signature: null })).status, 400);
  assert.equal((await r.post(body)).status, 503);
  r.configure();
  assert.equal((await r.post(body, { signature: 'invalid' })).status, 400);
  assert.equal((await r.post(' '.repeat(maxBytes + 1), { signature: signed(body) })).status, 413);
  assert.equal((await r.post(event({ livemode: true }))).status, 403);
  assert.equal((await r.post(event({ amount_total: 1230 }))).status, 403);
  assert.equal((await r.post(event({ metadata: { order_id: 'autre-panier' } }))).status, 403);
  assert.equal(r.traces.length, 0);
});

test('la passerelle conserve les octets signés et refuse une redirection de l’origine', async t => {
  const r = await setup(t);
  r.configure();
  const body = event();
  const signature = signed(body);
  const result = await r.post(body, { signature });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { received: true, payment_work: 'queued' });
  assert.deepEqual(r.traces, [{ path: route, body, signature }]);
  assert.deepEqual(r.observations, [{ eventId: 'evt_recette_fictive', sessionId: 'cs_test_recette_fictive',
    status: 200, accepted: true, queued: true }]);

  r.enableRedirect();
  assert.equal((await r.post(body)).status, 502);
  assert.deepEqual(r.traces.map(req => req.path), [route, route]);
});
