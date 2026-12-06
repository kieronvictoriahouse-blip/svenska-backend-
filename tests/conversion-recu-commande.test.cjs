const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../src');
const id = 'e2010000-0000-4000-8000-000000000075';
const item = 'e1010000-0000-4000-8000-000000000001';
const key = 'cle-fictive-du-recu-de-recette-000000';
const audienceKey = 'cle-fictive-audience-de-recette-0000';
const adsKey = 'cle-fictive-publicite-de-recette-00000';
const linkedPaid = { id, status: 'paid', conversion_attempt_id: 'usage-interne',
  lines: [{ product_id: item, qty: 1, price: 12.20, variant: null }],
};

function fixture(data = linkedPaid, flags = {}) {
  const values = {
    CONVERSION_ORDER_VIEW_SECRET: key,
    CONVERSION_AUDIENCE_PURCHASE_SECRET: audienceKey,
    CONVERSION_ADS_PURCHASE_SECRET: adsKey,
    ...flags,
  };
  const modules = new Map([
    ['next/server', { NextResponse: Response }],
    ['node:crypto', require('node:crypto')],
    ['@/lib/supabase', { supabaseAdmin: { from(table) {
      assert.equal(table, 'orders');
      return { select: () => ({ eq: (field, orderId) => {
        assert.equal(field, 'id');
        return { maybeSingle: async () => ({ data: data?.id === orderId ? data : null }) };
      } }) };
    } } }],
  ]);
  const load = (name, filename) => {
    const exports = {};
    const source = fs.readFileSync(path.join(root, filename), 'utf8');
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(js, {
      exports, URL, URLSearchParams, Buffer, process: { env: values }, require: id => {
        assert.ok(modules.has(id), 'Dépendance non simulée : ' + id);
        return modules.get(id);
      },
    }, { filename });
    modules.set(name, exports);
    return exports;
  };
  const links = load('@/lib/conversion/vue-commande', 'lib/conversion/vue-commande.ts');
  const route = load('route', 'app/api/orders/[id]/public/route.ts');
  return {
    ...links, options: route.OPTIONS,
    fetch: (token, purposes) => {
      const headers = {};
      if (token) headers.Authorization = 'Bearer ' + token;
      if (purposes) headers['X-SD-Purchase-Purposes'] = purposes;
      return route.GET(new Request('http://127.0.0.1/api/orders/' + id + '/public', { headers }), { params: { id } });
    },
  };
}

test('PR07 : lien transactionnel stable, portée propre, expiration à 90 jours et panier éligible', async () => {
  const service = fixture(linkedPaid, { CONVERSION_DURABLE_RECEIPT: 'true', CONVERSION_RECEIPT_MEASUREMENT: 'true' });
  const paidAt = new Date();
  const link = service.lienRecuCommande(key, 'https://boutique.example.invalid', id, paidAt);
  assert.equal(link, service.lienRecuCommande(key, 'https://boutique.example.invalid', id, paidAt));
  assert.throws(() => service.lienRecuCommande(key, 'http://boutique.example.invalid', id, paidAt), /non sécurisée/);
  assert.match(service.lienRecuCommande(key, 'http://127.0.0.1:7070', id, paidAt), /^http:\/\/127\.0\.0\.1:7070\//);
  const parsed = new URL(link);
  assert.equal(parsed.pathname, '/success.html');
  assert.equal(parsed.search, '');
  const fragment = new URLSearchParams(parsed.hash.slice(1));
  assert.equal(fragment.get('order_id'), id);
  const token = fragment.get('order_view');
  assert.match(token, /^r\.\d{10}\.[\w-]{43}$/);
  const expiration = Number(token.split('.')[1]) * 1000;
  assert.equal(expiration - Math.floor(+paidAt / 1000) * 1000, 90 * 24 * 60 * 60 * 1000);
  assert.equal(service.verifierRecuCommande(key, id, token, new Date(expiration - 1)), true);
  assert.equal(service.verifierRecuCommande(key, id, token, new Date(expiration)), false);
  assert.equal(service.verifierRecuCommande(key, 'autre-commande', token, paidAt), false);
  assert.equal(service.verifierVueCommande(key, id, token.slice(2), paidAt), false);

  const res = await service.fetch(token, 'audience,publicite');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  const payload = (await res.json()).order;
  assert.deepEqual(payload.reorder_lines, [{ product_id: item, quantity: 1, variant: null }]);
  assert.equal(payload.purchase_measurement, undefined);
  assert.equal(payload.conversion_attempt_id, undefined);
  assert.equal((await service.fetch(token + 'x')).status, 404);
  assert.equal((await fixture().fetch(token)).status, 404);
  assert.equal((await fixture({ ...linkedPaid, status: 'pending' }, { CONVERSION_DURABLE_RECEIPT: 'true' }).fetch(token)).status, 404);
});

test('PR06 : une preuve courte ne fournit que les pseudonymes sélectionnés, indépendants et stables', async () => {
  const service = fixture(linkedPaid, { CONVERSION_RECEIPT_MEASUREMENT: 'true' });
  const token = service.creerVueCommande(key, id, new Date().toISOString());
  const read = async (target, bearer, purpose) => (await (await target.fetch(bearer, purpose)).json()).order;
  const a = (await read(service, token, 'audience')).purchase_measurement;
  const m = (await read(service, token, 'publicite')).purchase_measurement;
  assert.deepEqual(Object.keys(a), ['audience']);
  assert.deepEqual(Object.keys(m), ['publicite']);
  assert.match(a.audience, /^sd_a_[\da-f]{32}$/);
  assert.match(m.publicite, /^sd_m_[\da-f]{32}$/);
  assert.notEqual(a.audience.slice(5), m.publicite.slice(5));
  assert.deepEqual((await read(service, token, 'audience,publicite')).purchase_measurement, { ...a, ...m });
  assert.equal((await read(service, token, 'analytics,personalization')).purchase_measurement, undefined);
  assert.equal((await read(service, token)).purchase_measurement, undefined);
  assert.equal((await service.fetch(null, 'audience')).status, 404);
  assert.equal((await read(fixture(), token, 'audience')).purchase_measurement, undefined);
  const pending = fixture({ ...linkedPaid, status: 'pending' }, { CONVERSION_RECEIPT_MEASUREMENT: 'true' });
  assert.equal((await read(pending, token, 'audience')).purchase_measurement, undefined);
  const reusedKey = fixture(linkedPaid, { CONVERSION_RECEIPT_MEASUREMENT: 'true', CONVERSION_AUDIENCE_PURCHASE_SECRET: adsKey });
  assert.equal((await read(reusedKey, token, 'audience,publicite')).purchase_measurement, undefined);
  assert.match((await service.options()).headers.get('Access-Control-Allow-Headers'), /X-SD-Purchase-Purposes/);
});
