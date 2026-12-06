const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const root = path.join(__dirname, '..', 'src');
const compileBefore = require.extensions['.ts'];
const originalLoad = Module._load;
let appels = [];
let enregistrement = null;
let ferme = false;
let echec = false;
let courriel = null;
const fakeSupabase = {
  rpc(name, params) {
    appels.push({ name, params });
    const error = echec ? { code: 'fixture' } : null;
    switch (name) {
      case 'conversion_creer_reprise': {
        if (!ferme && !error) {
          enregistrement = {
            cart_id: params.p_cart, token_hash: params.p_hash, cart_payload: params.p_cart_payload,
            requested_at: params.p_requested_at, expires_at: params.p_expires_at,
          };
        }
        return Promise.resolve({ data: !ferme, error });
      }
      case 'conversion_lire_reprise':
        return { maybeSingle: async () => ({ data: !ferme && enregistrement?.token_hash === params.p_hash ? enregistrement : null, error }) };
      case 'conversion_revoquer_reprise':
        if (!error && enregistrement?.token_hash === params.p_hash) enregistrement = null;
        return Promise.resolve({ error });
      case 'conversion_purger_reprises':
        return Promise.resolve({ data: params.p_is_test ? 1 : 0, error });
      case 'conversion_reserver_courriel_reprise':
        return { maybeSingle: async () => {
          if (ferme || enregistrement?.token_hash !== params.p_hash || error) return { data: null, error };
          if (courriel?.collecte) return { data: { etat: 'collecte' }, error };
          if (courriel) return { data: { etat: 'en_cours' }, error };
          courriel = { reserve_at: '2026-12-06T14:00:00Z' };
          return { data: { etat: 'reserve', ...courriel }, error };
        } };
      case 'conversion_confirmer_courriel_reprise':
        courriel.collecte = courriel.reserve_at === params.p_reserve_at;
        return Promise.resolve({ data: courriel.collecte, error });
      default:
        throw new Error('RPC inattendue');
    }
  },
};

require.extensions['.ts'] = (module, filename) => {
  const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  }).outputText;
  module._compile(js, filename);
};
Module._load = function (name, parent, isMain) {
  if (name === '@/lib/supabase') return { supabaseAdmin: fakeSupabase };
  if (name.startsWith('@/')) return originalLoad.call(this, path.join(root, name.slice(2)), parent, isMain);
  return originalLoad.call(this, name, parent, isMain);
};
const { POST, OPTIONS } = require('../src/app/api/panier/reprise/route.ts');
const { purgerReprisesExpirees } = require('../src/lib/conversion/reprise-stockage.ts');
Module._load = originalLoad;
if (compileBefore) require.extensions['.ts'] = compileBefore;
else delete require.extensions['.ts'];

const origine = 'https://reprise.fixture.invalid';
const cartId = 'c3010000-0000-4000-8000-000000000001';
const creation = {
  action: 'create', requested: true, cartId,
  items: [{ id: '42', quantity: 2, variant: 'Petit' }, { id: '75', gift: true }],
  delivery_mode: 'pickup', country: 'fr', promo_code: 'OFFRE-TEST', revision: 1,
};
function req(payload, origin = origine) {
  return new Request('http://127.0.0.1/api/panier/reprise', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
}

test('création après une demande, empreinte seule, réouverture et révocation sans contacts', async (t) => {
  const env = { ...process.env };
  t.after(() => {
    process.env = env;
    echec = false;
    ferme = false;
  });
  appels = [];
  enregistrement = null;
  process.env.CONVERSION_CART_ALLOWED_ORIGIN = origine;
  process.env.CONVERSION_RECIPE_MODE = '1';
  delete process.env.CONVERSION_CART_RECOVERY_MODE;
  assert.equal((await POST(req(creation))).status, 404);
  process.env.CONVERSION_CART_RECOVERY_MODE = 'live';
  assert.equal((await POST(req(creation))).status, 404);
  process.env.CONVERSION_CART_RECOVERY_MODE = 'test';
  assert.equal(OPTIONS(req(creation)).headers.get('Access-Control-Allow-Origin'), origine);
  assert.equal((await POST(req(creation, 'https://tiers.fixture.invalid'))).status, 403);
  assert.equal((await POST(req({ ...creation, requested: false }))).status, 400);
  assert.equal((await POST(req({ ...creation, email: 'fictif@example.test' }))).status, 400);
  assert.equal(appels.length, 0);
  const res = await POST(req(creation));
  assert.equal(res.status, 201);
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer');
  const { token, expiresAt } = await res.json();
  assert.match(token, /^[a-zA-Z0-9_-]{43}$/);
  assert.equal(expiresAt, enregistrement.expires_at);
  assert.equal(Date.parse(expiresAt) - Date.parse(enregistrement.requested_at), 7 * 86_400_000);
  assert.equal(appels[0].params.p_is_test, true);
  assert.equal(JSON.stringify(appels[0]).includes(token), false);
  assert.deepEqual(enregistrement.cart_payload, {
    items: [{ id: '42', quantity: 2, variant: 'Petit' }], delivery_mode: 'pickup', country: 'FR',
  });
  assert.deepEqual(await (await POST(req({ action: 'open', token }))).json(), { cartId, ...enregistrement.cart_payload });
  process.env.CONVERSION_CART_RECOVERY_READ_ONLY = '1';
  assert.equal((await POST(req(creation))).status, 404);
  assert.equal((await POST(req({ action: 'open', token }))).status, 200);
  delete process.env.CONVERSION_CART_RECOVERY_READ_ONLY;
  ferme = true;
  const fermeRes = await POST(req({ action: 'open', token }));
  assert.equal(fermeRes.status, 404);
  assert.deepEqual(await fermeRes.json(), { code: 'RECOVERY_UNAVAILABLE' });
  assert.equal((await POST(req(creation))).status, 404);
  ferme = false;
  assert.equal((await POST(req({ action: 'revoke', token }))).status, 204);
  assert.equal((await POST(req({ action: 'revoke', token }))).status, 204);
  assert.equal((await POST(req({ action: 'open', token }))).status, 404);
  echec = true;
  assert.equal((await POST(req(creation))).status, 503);
});

test('purge bornée par partition et compteur vérifié', async () => {
  assert.equal(await purgerReprisesExpirees(true), 1);
  assert.equal(await purgerReprisesExpirees(false), 0);
  assert.deepEqual(appels.at(-1), { name: 'conversion_purger_reprises', params: { p_is_test: false } });
});

test('courriel transactionnel déclenché seulement sur demande locale, avec destinataire fixe et réservation idempotente', async (t) => {
  const env = { ...process.env };
  const fetchAvant = global.fetch;
  t.after(() => {
    process.env = env;
    global.fetch = fetchAvant;
    courriel = null;
  });
  appels = [];
  enregistrement = null;
  courriel = null;
  const local = 'http://127.0.0.1:8083';
  const collecteur = 'http://127.0.0.1:8084/courriels';
  const messages = [];
  global.fetch = async (url, opts) => {
    messages.push({ url: String(url), opts, body: JSON.parse(opts.body) });
    return new Response(null, { status: 204 });
  };
  process.env.CONVERSION_CART_ALLOWED_ORIGIN = local;
  process.env.CONVERSION_CART_RECOVERY_MODE = 'test';
  process.env.CONVERSION_RECIPE_MODE = '1';
  process.env.CONVERSION_RECIPE_EMAIL_URL = collecteur;
  const lien = await POST(req(creation, local));
  assert.equal(lien.status, 201);
  const { token } = await lien.json();
  const demande = { action: 'email', token, requested: true };
  assert.equal((await POST(req({ ...demande, requested: false }, local))).status, 400);
  assert.equal((await POST(req({ ...demande, email: 'adresse@example.test' }, local))).status, 400);
  assert.equal(messages.length, 0);

  delete process.env.CONVERSION_RECIPE_MODE;
  assert.equal((await POST(req(demande, local))).status, 404);
  process.env.CONVERSION_RECIPE_MODE = '1';
  process.env.CONVERSION_CART_ALLOWED_ORIGIN = origine;
  assert.equal((await POST(req(demande, origine))).status, 404);
  process.env.CONVERSION_CART_ALLOWED_ORIGIN = local;
  delete process.env.CONVERSION_RECIPE_EMAIL_URL;
  assert.equal((await POST(req(demande, local))).status, 404);
  process.env.CONVERSION_RECIPE_EMAIL_URL = 'https://hors-recette.fixture.invalid';
  assert.equal((await POST(req(demande, local))).status, 503);
  assert.equal(messages.length, 0);
  assert.equal(appels.filter((appel) => appel.name === 'conversion_reserver_courriel_reprise').length, 0);

  process.env.CONVERSION_RECIPE_EMAIL_URL = collecteur;
  courriel = { reserve_at: '2026-12-06T14:00:00Z' };
  assert.equal((await POST(req(demande, local))).status, 202);
  assert.equal(messages.length, 0);
  courriel = null;
  assert.equal((await POST(req(demande, local))).status, 204);
  assert.equal((await POST(req(demande, local))).status, 204);
  assert.equal(messages.length, 1);
  const [message] = messages;
  assert.equal(message.url, collecteur);
  assert.equal(message.opts.redirect, 'error');
  assert.equal(message.opts.headers['Idempotency-Key'], 'conversion:reprise-courriel:' + enregistrement.token_hash);
  assert.equal(message.body.to, 'reprise@example.invalid');
  assert.ok(message.body.html.includes(`${local}/panier.html#reprise=${token}`));
  assert.equal(JSON.stringify(appels).includes(token), false);
  assert.equal(appels.filter((appel) => appel.name === 'conversion_confirmer_courriel_reprise').length, 1);
});
