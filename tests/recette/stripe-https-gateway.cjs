const { createServer } = require('node:http');
const { once } = require('node:events');
const Stripe = require('stripe');

const route = '/api/webhook/stripe';
const maxBytes = 192 * 1024;
const loopback = '127.0.0.1';

function endpointLocal(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || url.hostname !== loopback || !url.port || url.origin !== value) {
    throw new Error('Une origine backend HTTP sur 127.0.0.1 avec port explicite est requise');
  }
  return value + route;
}

function replies(res, status, body = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
  res.end(JSON.stringify(body));
}

async function bodyBounded(req) {
  if (Number(req.headers['content-length']) > maxBytes) return null;
  let length = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

async function startStripeHttpsGateway({ orderId, attemptId, amountMinor, observe = () => {} }) {
  let configured;
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 30_000, maxHeaderSize: 8192 }, async (req, res) => {
    if (req.url !== route) return replies(res, 404);
    if (req.method !== 'POST') return replies(res, 405);
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return replies(res, 415);
    if (typeof req.headers['stripe-signature'] !== 'string' || req.headers['stripe-signature'].length > 512) {
      return replies(res, 400);
    }
    const signature = req.headers['stripe-signature'];
    const conf = configured;
    if (!conf) return replies(res, 503);

    let body;
    try {
      body = await bodyBounded(req);
    } catch {
      return replies(res, 400);
    }
    if (body === null) return replies(res, 413);

    let event;
    try {
      event = conf.stripe.webhooks.constructEvent(body, signature, conf.secret);
    } catch {
      return replies(res, 400);
    }
    const session = event.data?.object;
    if (event.livemode !== false || event.type !== 'checkout.session.completed' ||
        session?.object !== 'checkout.session' || session.livemode !== false ||
        session.status !== 'complete' || session.payment_status !== 'paid' ||
        session.currency !== 'eur' || session.amount_total !== amountMinor ||
        session.metadata?.order_id !== orderId || session.metadata?.conversion_attempt_id !== attemptId) {
      return replies(res, 403);
    }
    try {
      const result = await fetch(conf.backend, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25_000), body,
        headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature },
      });
      const json = await result.json();
      const confirmation = {
        accepted: result.status === 200 && json.received === true,
        queued: json.payment_work === 'queued',
      };
      observe({ eventId: event.id, sessionId: session.id, status: result.status, ...confirmation });
      return replies(res, result.status, { received: confirmation.accepted, ...(confirmation.queued ? { payment_work: 'queued' } : {}) });
    } catch {
      return replies(res, 502);
    }
  });
  server.listen(0, loopback);
  await once(server, 'listening');
  return {
    origin: 'http://' + loopback + ':' + server.address().port,
    configure({ apiKey, secret, backendOrigin }) {
      if (!/^(?:rkcs|rk|sk)_test_[A-Za-z0-9_]+$/.test(apiKey) || !/^whsec_[A-Za-z0-9_]+$/.test(secret)) {
        throw new Error('Clé Stripe et secret de webhook de recette requis');
      }
      configured = { stripe: new Stripe(apiKey), secret, backend: endpointLocal(backendOrigin) };
    },
    close() {
      return new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      });
    },
  };
}

module.exports = { startStripeHttpsGateway, route, maxBytes };
