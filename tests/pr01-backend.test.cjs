const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

function loadRoute(relativePath, { modules = {}, env = {}, fetch } = {}) {
  const filename = path.join(root, 'src', 'app', 'api', relativePath, 'route.ts');
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, {
    exports,
    require(name) {
      if (name === 'next/server') {
        return { NextResponse: Object.assign(Response, { json: Response.json }) };
      }
      if (!Object.hasOwn(modules, name)) throw new Error(`Dépendance non simulée : ${name}`);
      return modules[name];
    },
    fetch: fetch ?? (() => { throw new Error('Réseau interdit dans ce test'); }),
    process: { env },
    AbortSignal,
    URL,
    URLSearchParams,
    console: { error() {} },
  }, { filename });
  return exports;
}

test('PR01 : lecture des paniers historiques sans suppression', async () => {
  const from = (table) => {
    if (table === 'orders') {
      return {
        select: () => ({ in: async () => ({ data: [{ id: 'command-test', order_number: 'SD-TEST', status: 'paid', total: '12.30' }] }) }),
      };
    }
    assert.equal(table, 'live_carts');
    return {
      select: () => ({
        gte: () => ({
          gt: () => ({
            order: () => ({
              limit: async () => ({ data: [{ sid: 'cart-test', order_id: 'command-test', total: '12.30' }] }),
            }),
          }),
        }),
      }),
    };
  };
  const { GET } = loadRoute('admin/paniers', {
    modules: {
      '@/lib/supabase': { supabaseAdmin: { from } },
      '@/lib/auth': { requireAuth: async () => true },
    },
  });
  const result = await GET(new Request('http://127.0.0.1/api/admin/paniers?h=48'));
  assert.equal(result.status, 200);
  const { paniers } = await result.json();
  assert.equal(paniers[0].commande.status, 'paid');
  assert.equal(paniers[0].total, 12.30);
});

test('PR01 : le point d’entrée historique des snapshots répond sans persistance', async () => {
  const { OPTIONS, POST } = loadRoute('paniers/live');
  assert.equal(OPTIONS().status, 204);
  const result = POST();
  assert.deepEqual(await result.json(), { ok: true });
});

test('PR01 : les avis non configurés restent facultatifs', async () => {
  const { GET } = loadRoute('google-reviews');
  const result = await GET();
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { rating: null, reviews: [], total: null });
});

test('PR01 : une indisponibilité des avis ne provoque pas de nouvelle requête à chaque visite', async () => {
  let appels = 0;
  const { GET } = loadRoute('google-reviews', {
    env: { GOOGLE_PLACE_ID: 'fixture', GOOGLE_PLACES_API_KEY: 'test-fixture' },
    fetch: async (_url, { signal }) => {
      assert.equal(signal.aborted, false);
      appels++;
      return new Response(null, { status: 503 });
    },
  });
  const results = await Promise.all([GET(), GET(), GET()]);
  for (const result of results) {
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { rating: null, total: null, reviews: [] });
  }
  assert.equal(appels, 1);
});

test('PR01 : les avis valides gardent le contrat de réponse et le cache', async () => {
  let appels = 0;
  const { GET } = loadRoute('google-reviews', {
    env: { GOOGLE_PLACE_ID: 'fixture', GOOGLE_PLACES_API_KEY: 'test-fixture' },
    fetch: async () => {
      appels++;
      return Response.json({
        status: 'OK',
        result: {
          rating: 5,
          user_ratings_total: 1,
          reviews: [{ author_name: 'Avis fictif', rating: 5, text: 'Fixture', relative_time_description: 'hier' }],
        },
      });
    },
  });
  const attendu = { rating: 5, total: 1, reviews: [{ author: 'Avis fictif', rating: 5, text: 'Fixture', date: 'hier', photo: null }] };
  assert.deepEqual(await (await GET()).json(), attendu);
  assert.deepEqual(await (await GET()).json(), attendu);
  assert.equal(appels, 1);
});

test('PR01 : checkout de test sans clé de test ne peut pas utiliser la clé live', async () => {
  let stripeInitialise = false;
  const { POST } = loadRoute('checkout', {
    env: { ADMIN_TEST_EMAILS: 'checkout@example.invalid', STRIPE_SECRET_KEY: 'fixture-live' },
    modules: {
      stripe: class Stripe { constructor() { stripeInitialise = true; } },
      '@/lib/supabase': {},
      '@/lib/shipping': {},
      '@/lib/promo': {},
      '@/lib/conversion/devis': {},
      '@/lib/conversion/preuve-devis': {},
      '@/lib/conversion/tentative': {},
      '@/lib/conversion/vue-commande': {},
      '@/lib/conversion/prestataires-recette': {},
      '@/lib/precommande': {},
      crypto: {},
      '@/lib/secret-interne': {},
      '@/lib/boutique': { BOUTIQUE_DEFAUT: 'sc', boutiqueDeRequete: () => 'sc' },
      '@/lib/devise': { deviseStripe: () => 'eur' },
      '@/lib/seuil-ue': {},
      '@/lib/panier-dispo': {},
    },
  });
  const result = await POST(new Request('http://127.0.0.1/api/checkout', {
    method: 'POST',
    body: JSON.stringify({ customer_email: 'checkout@example.invalid', items: [{ id: 'fixture', quantity: 1 }], delivery_mode: 'pickup' }),
  }));
  assert.equal(result.status, 500);
  assert.equal((await result.json()).code, 'SERVER_ERROR');
  assert.equal(stripeInitialise, false);
});

test('PR04 : le webhook reçoit des paiements différés en recette sans aucune clé live', async () => {
  const traces = [];
  const payload = { type: 'checkout.session.completed', livemode: false, data: { object: {
    id: 'cs_test_fixture', payment_status: 'unpaid',
    metadata: { order_id: 'order-fixture', conversion_attempt_id: 'attempt-fixture' },
  } } };
  class StripeRecette {
    constructor(key) { assert.equal(key, 'cle-test-fictive'); }
    webhooks = { constructEvent: (_body, _signature, secret) => {
      assert.equal(secret, 'secret-test-fictif');
      return payload;
    } };
  }
  const requete = () => new Request('http://127.0.0.1/api/webhook/stripe', { method: 'POST', body: 'fixture' });
  const { POST } = loadRoute('webhook/stripe', {
    env: { STRIPE_SECRET_KEY_TEST: 'cle-test-fictive', STRIPE_WEBHOOK_SECRET_TEST: 'secret-test-fictif' },
    modules: {
      stripe: { default: StripeRecette },
      '@/lib/conversion/tentative': { enregistrerEvenementTentative: async (...args) => traces.push(args) },
      '@/lib/supabase': { supabaseAdmin: { from: () => ({ update: (values) => ({
        eq: () => ({ eq: async () => {
          traces.push(values);
          return { error: null };
        } }),
      }) }) } },
    },
  });
  assert.equal((await POST(requete())).status, 200);
  assert.match(traces[0].recovery_skip_reason, /validation/);
  assert.deepEqual(traces[1], ['cs_test_fixture', 'pending']);
  payload.livemode = true;
  assert.equal((await POST(requete())).status, 400);
  assert.equal(traces.length, 2);
});

test('PR04 : le cron remonte un échec partiel sans omettre les étapes suivantes', async () => {
  const etapes = [];
  const erreurs = [];
  const { GET } = loadRoute('cron/sync', {
    env: { CRON_SECRET: 'secret-fixture' },
    modules: { '@/lib/system-events': { logSystemEvent: async (event) => erreurs.push(event) } },
    fetch: async (url) => {
      const path = new URL(url).pathname;
      etapes.push(path);
      return Response.json(path === '/api/accounting/sync' ? { ok: false } : { ok: true });
    },
  });
  const result = await GET({
    headers: new Headers({ authorization: 'Bearer secret-fixture' }),
    nextUrl: { origin: 'http://127.0.0.1' },
  });
  assert.equal(result.status, 502);
  assert.equal((await result.json()).ok, false);
  assert.equal(etapes.length, 4);
  assert.equal(erreurs.length, 1);
  assert.match(erreurs[0].message, /accounting/);
});
