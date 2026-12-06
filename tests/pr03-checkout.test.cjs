const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const src = path.resolve(__dirname, '../src');
const attemptId = 'commande-fictive';
const classic = { id: '00000000-0000-4000-8000-000000000001', name_fr: 'Article', price: 4.60 };
const second = { id: '00000000-0000-4000-8000-000000000002', name_fr: 'Article B', price: 12.20 };
const defaultItems = [{ id: classic.id, quantity: 1 }, { id: second.id, quantity: 2 }];
const accepted = {
  currency: 'EUR', mode: 'mondial_relay', pays: 'FR',
  subtotalMinor: 2900, discountMinor: 0, portBaseMinor: 0,
  supplementFraisMinor: 0, shippingMinor: 0, totalMinor: 2900,
};
const requestBody = { items: defaultItems, delivery_mode: 'mondial_relay', relay_point_id: 'fixture', relay_point_pays: 'FR' };

function fixture({ products = [classic, second], promo = null, mismatch = false, tentatives = false } = {}) {
  const traces = { sessions: [], orders: [], coupons: [], expired: [], updates: [], reprises: [] };
  const registre = new Map();
  let sessionCreee;

  class Stripe {
    coupons = { create: async (coupon) => {
      traces.coupons.push(coupon);
      return { id: 'coupon-fixture' };
    } };
    checkout = { sessions: {
      create: async (payload, options) => {
        traces.sessions.push({ ...payload, options });
        const subtotal = payload.line_items.reduce((sum, line) => sum + line.quantity * line.price_data.unit_amount, 0);
        const shipping = payload.shipping_options[0].shipping_rate_data.fixed_amount.amount;
        const discount = traces.coupons[0]?.amount_off || 0;
        sessionCreee = {
          id: 'session-fixture', status: 'open', url: 'https://stripe.example.invalid/session',
          currency: payload.line_items[0].price_data.currency,
          amount_subtotal: subtotal, amount_total: subtotal - discount + shipping + Number(mismatch),
          total_details: { amount_discount: discount, amount_shipping: shipping, amount_tax: 0 },
        };
        return sessionCreee;
      },
      retrieve: async (id) => {
        traces.reprises.push(id);
        return sessionCreee;
      },
      expire: async (id) => { traces.expired.push(id); },
    } };
  }
  const modules = {
    'next/server': { NextResponse: Response },
    stripe: Stripe,
    crypto: require('node:crypto'),
    'node:crypto': require('node:crypto'),
    '@/lib/secret-interne': {},
    '@/lib/boutique': { BOUTIQUE_DEFAUT: 'sc', boutiqueDeRequete: () => 'sc', configBoutique: async () => ({}) },
    '@/lib/seuil-ue': {},
    '@/lib/urls-instance': { urlVitrine: async () => 'https://boutique.example.invalid' },
    '@/lib/reserve': { quantitesReservees: async () => ({}) },
    '@/lib/lots': { chargerLots: async () => ({}) },
    '@/lib/panier-dispo': { verifierPanier: async () => [] },
    '@/lib/supabase': { supabaseAdmin: {
      from(table) {
        if (table === 'conversion_checkout_attempts') {
          return {
            insert: (row) => ({
              select: () => ({
                single: async () => {
                  const active = [...registre.values()].some((tentative) =>
                    tentative.cart_id === row.cart_id && tentative.boutique_id === row.boutique_id &&
                    tentative.is_test === row.is_test &&
                    ['creating', 'open', 'pending', 'reconciliation'].includes(tentative.status));
                  if (active || registre.has(row.id)) return { error: { code: '23505' } };
                  const tentative = { ...row, status: 'creating', stripe_session_id: null };
                  registre.set(row.id, tentative);
                  return { data: tentative };
                },
              }),
            }),
            select: () => ({
              eq: (_key, id) => ({ maybeSingle: async () => ({ data: registre.get(id) ?? null }) }),
            }),
            update: (values) => ({
              eq: (_key, id) => ({
                in: (_column, statuses) => ({
                  select: async () => {
                    const initial = registre.get(id);
                    if (!initial || !statuses.includes(initial.status)) return { data: [] };
                    registre.set(id, { ...initial, ...values });
                    return { data: [{ id }] };
                  },
                }),
              }),
            }),
          };
        }
        if (table === 'orders') {
          return {
            select: (_fields, options) => options?.head ? { count: traces.orders.length } : {
              eq: (_key, id) => ({
                maybeSingle: async () => ({
                  data: traces.orders.some((row) => row.conversion_attempt_id === id)
                    ? { id: attemptId, order_number: 'SD-TEST' } : null,
                }),
              }),
            },
            insert: (row) => {
              traces.orders.push(row);
              return { select: () => ({ single: async () => ({ data: { id: attemptId, order_number: 'SD-TEST' } }) }) };
            },
            update: (row) => {
              traces.updates.push(row);
              return { eq: () => ({ eq: async () => ({ error: null }) }) };
            },
          };
        }
        let row = null;
        const query = {
          select: () => query,
          eq(key, value) {
            if (table === 'products' && key === 'id') row = products.find((p) => p.id === value);
            if (table === 'promo_codes' && key === 'code') row = promo;
            return query;
          },
          maybeSingle: async () => ({ data: row }),
        };
        return query;
      },
    } },
  };
  const loaded = new Map();
  function load(filename) {
    if (loaded.has(filename)) return loaded.get(filename);
    const exports = {};
    loaded.set(filename, exports);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    vm.runInNewContext(code, {
      exports, URL,
      process: { env: { STRIPE_SECRET_KEY: 'stripe-fixture', CONVERSION_CHECKOUT_ATTEMPTS: tentatives ? '1' : '0' } },
      console: { log() {}, warn() {}, error() {} },
      require(name) {
        if (Object.hasOwn(modules, name)) return modules[name];
        if (name.startsWith('@/')) return load(path.join(src, name.slice(2) + '.ts'));
        if (name.startsWith('.')) return load(path.resolve(path.dirname(filename), name + '.ts'));
        throw new Error('Dépendance non simulée : ' + name);
      },
    }, { filename });
    return exports;
  }
  const { POST } = load(path.join(src, 'app/api/checkout/route.ts'));
  return {
    traces,
    commander: (payload) => POST(new Request('http://127.0.0.1/api/checkout', {
      method: 'POST', body: JSON.stringify(payload),
    })),
  };
}

test('PR03 : un panier de 29 € atteint le franco au centime près jusque dans Stripe', async () => {
  const { commander, traces } = fixture();
  const response = await commander({ ...requestBody, devis_accepte: accepted });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).order_id, attemptId);
  assert.equal(traces.orders[0].subtotal, 29);
  assert.equal(traces.orders[0].shipping, 0);
  assert.equal(traces.sessions[0].shipping_options[0].shipping_rate_data.fixed_amount.amount, 0);
  assert.equal(traces.sessions[0].adaptive_pricing.enabled, false);
});

test('PR03 : la remise pourcentage est figée en montant sans rendre le port frais gratuit', async () => {
  const frais = { ...classic, frais: true, price: 7.11 };
  const { commander, traces } = fixture({
    products: [frais], promo: { id: 'promo-fixture', type: 'percent', is_active: true, value: 10 },
  });
  const devis = {
    currency: 'EUR', mode: 'domicile_frais', pays: 'FR', subtotalMinor: 711, discountMinor: 71,
    portBaseMinor: 490, supplementFraisMinor: 699, shippingMinor: 1189, totalMinor: 1829,
  };
  const response = await commander({
    items: [{ id: frais.id, quantity: 1 }], delivery_mode: 'domicile_frais', promo_code: 'DEMO', devis_accepte: devis,
  });
  assert.equal(response.status, 200);
  assert.equal(traces.coupons[0].amount_off, 71);
  assert.equal(traces.coupons[0].percent_off, undefined);
  assert.equal(traces.orders[0].total, 18.29);
  assert.equal(traces.sessions[0].shipping_options[0].shipping_rate_data.fixed_amount.amount, 1189);
});

test('PR03 : un changement de montant demande une nouvelle confirmation avant brouillon et Stripe', async () => {
  const { commander, traces } = fixture({ products: [{ ...classic, price: 4.59 }, second] });
  const response = await commander({ ...requestBody, devis_accepte: accepted });
  assert.equal(response.status, 409);
  const result = await response.json();
  assert.equal(result.code, 'QUOTE_CHANGED');
  assert.equal(result.devis.subtotalMinor, 2899);
  assert.equal(result.devis.totalMinor, 3389);
  assert.deepEqual(result.lines, [
    { product_id: classic.id, quantity: 1, variant: null, unitMinor: 459, totalMinor: 459 },
    { product_id: second.id, quantity: 2, variant: null, unitMinor: 1220, totalMinor: 2440 },
  ]);
  assert.equal(traces.sessions.length, 0);
  assert.equal(traces.orders.length, 0);
});

test('PR03 : un montant Stripe différent ne donne pas de lien et fait expirer la session', async () => {
  const { commander, traces } = fixture({ mismatch: true });
  const response = await commander({ ...requestBody, devis_accepte: accepted });
  assert.equal(response.status, 502);
  const result = await response.json();
  assert.equal(result.code, 'STRIPE_DEVIS_MISMATCH');
  assert.equal(result.url, undefined);
  assert.deepEqual(traces.expired, ['session-fixture']);
  assert.ok(traces.updates[0].recovery_skip_reason);
});

test('PR03 : les anciens clients peuvent continuer à obtenir une session sans champ de confirmation', async () => {
  const { commander, traces } = fixture();
  const response = await commander(requestBody);
  assert.equal(response.status, 200);
  assert.equal(traces.orders[0].total, 29);
  assert.equal(traces.sessions.length, 1);
});

const identite = {
  id: 'b6f587f2-ca90-415a-88bb-093b706c91c5',
  cartId: '51a0c7fe-1732-4c93-b9e3-1d3cb2f8bdc2',
  revision: 'version-fixture',
};
const tentativeBody = { ...requestBody, devis_accepte: accepted, checkout_attempt: identite };

test('PR04 : relancer une même tentative rouvre sa session sans autre création Stripe', async () => {
  const { commander, traces } = fixture({ tentatives: true });
  const first = await commander(tentativeBody);
  assert.equal(first.status, 200);
  const retry = await commander(tentativeBody);
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), await first.json());
  assert.equal(traces.orders.length, 1);
  assert.equal(traces.orders[0].conversion_attempt_id, identite.id);
  assert.equal(traces.sessions.length, 1);
  assert.equal(traces.sessions[0].options.idempotencyKey, 'conversion:' + identite.id + ':session');
  assert.deepEqual(traces.reprises, ['session-fixture']);
});

test('PR04 : deux révisions du même panier ne produisent pas chacune une session payable', async () => {
  const { commander, traces } = fixture({ tentatives: true });
  assert.equal((await commander(tentativeBody)).status, 200);
  const response = await commander({
    ...tentativeBody,
    checkout_attempt: { ...identite, id: '169a72a3-4f11-4aa3-93ea-f31d98d51c1e', revision: 'autre-revision' },
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'CHECKOUT_ACTIVE');
  assert.equal(traces.sessions.length, 1);
  assert.equal(traces.orders.length, 1);
});

test('PR04 : désactivé par défaut, le nouveau flux ne crée ni commande ni session', async () => {
  const { commander, traces } = fixture();
  const response = await commander(tentativeBody);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'CHECKOUT_ATTEMPTS_UNAVAILABLE');
  assert.equal(traces.sessions.length, 0);
  assert.equal(traces.orders.length, 0);
});
