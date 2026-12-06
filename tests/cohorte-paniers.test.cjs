const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const root = path.join(__dirname, '..', 'src');
const compileBefore = require.extensions['.ts'];
const originalLoad = Module._load;
let writes = [];
let erreurDb = false;
const fakeSupabase = {
  from(table) {
    return {
      async upsert(data, params) {
        writes.push({ table, data, params });
        return { error: erreurDb ? { code: 'fixture-inactive' } : null };
      },
    };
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
const { synthetiserCohortePaniers } = require('../src/lib/conversion/cohorte-paniers.ts');
const { POST, OPTIONS } = require('../src/app/api/panier/enregistrement/route.ts');
Module._load = originalLoad;
if (compileBefore) require.extensions['.ts'] = compileBefore;
else delete require.extensions['.ts'];

const at = new Date('2026-12-06T15:00:00Z');
const cartId = 'c3010000-0000-4000-8000-000000000001';
const cout = (minor) => ({ etat: 'realized', minor, source: 'fixture-verifiee' });
const paiement = {
  cart_id: cartId, cart_created_at: '2026-10-01T08:00:00Z',
  attempt_id: 'tentative-fixture', attempt_status: 'paid',
  order_id: 'commande-fixture', order_status: 'paid', exclude_from_stats: false,
  scope_conflict: false, session_rapprochee: true, order_currency: 'EUR', delivery_mode: 'mondial_relay',
  refunded_amount: '0', transport_cost_real: '1.50', packaging_cost: '0.50',
  stripe_fee_eur: '0.40', stripe_fee_verified: true,
  capture_currency: 'EUR', capture_amount: '15.00', taxe_facture: '0',
  pmp_marchandises_minor: 400, pmp_cadeaux_minor: 50, remboursements_rapproches: [],
  couts_justifies: {
    preparation: cout(80), cotisations: cout(100), autresVariables: cout(0), acquisition: cout(0),
  },
};
const sansTentative = { ...paiement, cart_id: 'sans-tentative', attempt_id: null, attempt_status: null,
  order_id: null, order_status: null, session_rapprochee: false };

test('contribution par panier créé mature calculée avec les paniers sans achat au dénominateur', () => {
  const resultat = synthetiserCohortePaniers([
    paiement, sansTentative, { ...sansTentative, cart_id: 'recent', cart_created_at: '2026-12-01T10:00:00Z' },
  ], at);
  assert.equal(resultat.paniersCrees, 3);
  assert.equal(resultat.paniersMatures, 2);
  assert.equal(resultat.paniersRecents, 1);
  assert.equal(resultat.paniersPayesRapproches, 1);
  assert.equal(resultat.tauxPayeCohorteMature, 0.5);
  assert.equal(resultat.contribution.montantMinor, 630);
  assert.equal(resultat.contribution.contributionParPanierMinor, 315);
  assert.equal(resultat.contribution.etat, 'estimee');
});

test('mesure réalisée seulement quand les postes sont justifiés et la taxe est attestée', () => {
  const reel = { ...paiement, taxe_facture: '2.00', couts_justifies: {
    ...paiement.couts_justifies, marchandises: cout(400), cadeaux: cout(50), creditRetourStock: cout(0),
  } };
  const resultat = synthetiserCohortePaniers([reel], at);
  assert.equal(resultat.contribution.contributionParPanierMinor, 430);
  assert.equal(resultat.contribution.etat, 'realisee');
  for (const variation of [{ taxe_facture: null }, { stripe_fee_verified: false }, { packaging_cost: '0' }, { capture_amount: null }]) {
    const couverture = synthetiserCohortePaniers([{ ...reel, ...variation }], at).contribution;
    assert.equal(couverture.montantMinor, null);
    assert.equal(couverture.paniersAvecCoutsManquants, 1);
  }
});

test('un remboursement non rapproché rend la contribution inconnue sans déduire deux fois un remboursement prouvé', () => {
  const retour = { ...paiement, order_status: 'refunded', refunded_amount: '15.00', couts_justifies: {
    ...paiement.couts_justifies, fraisPaiement: cout(40), creditRetourStock: cout(300),
  } };
  assert.equal(synthetiserCohortePaniers([retour], at).contribution.contributionParPanierMinor, null);
  const mouvement = { type: 'refund', etat: 'settled', reference: 'stripe:refund-fixture', devise: 'EUR', minor: 1500 };
  const rapproche = synthetiserCohortePaniers([{ ...retour, remboursements_rapproches: [mouvement, mouvement] }], at);
  assert.equal(rapproche.contribution.contributionParPanierMinor, -570);
});

test('tentatives orphelines, captures sans commande, doublons et exclusions préservent les lacunes', () => {
  const resultat = synthetiserCohortePaniers([
    paiement, { ...paiement, attempt_id: 'tentative-secondaire', order_id: 'commande-secondaire' },
    { ...paiement, cart_id: 'orphelin', cart_created_at: null },
    { ...paiement, cart_id: 'capture-sans-commande', order_id: null, order_status: null },
    { ...paiement, cart_id: 'exclu', exclude_from_stats: true },
    { ...paiement, cart_id: 'differé', attempt_status: 'pending', order_status: 'pending' },
  ], at);
  assert.equal(resultat.paniersCrees, 3);
  assert.equal(resultat.paniersAvecTentativeSansInscription, 1);
  assert.equal(resultat.capturesSansCommande, 1);
  assert.equal(resultat.paniersMaturesNonResolus, 3);
  assert.equal(resultat.paniersExclus, 1);
  assert.equal(resultat.paniersPayesRapproches, 1);
  assert.equal(resultat.contribution.montantMinor, null);
  assert.equal(resultat.tauxPayeCohorteMature, null);
});

const origine = 'https://vitrine.fixture.invalid';
const requete = (body, origin = origine) => new Request('http://127.0.0.1/api/panier/enregistrement', {
  method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

test('enregistrement activé côté serveur seulement, strict, idempotent et séparé pour la recette', async (t) => {
  const env = { ...process.env };
  t.after(() => {
    process.env = env;
    erreurDb = false;
  });
  writes = [];
  process.env.CONVERSION_CART_ALLOWED_ORIGIN = origine;
  delete process.env.CONVERSION_CART_REGISTRATION_MODE;
  assert.equal((await POST(requete({ cartId }))).status, 404);
  process.env.CONVERSION_RECIPE_MODE = '1';
  process.env.CONVERSION_CART_REGISTRATION_MODE = 'live';
  assert.equal((await POST(requete({ cartId }))).status, 404);
  process.env.CONVERSION_CART_REGISTRATION_MODE = 'test';
  assert.equal(OPTIONS(requete({ cartId })).headers.get('Access-Control-Allow-Origin'), origine);
  assert.equal((await POST(requete({ cartId }, 'https://origine-invalide.test'))).status, 403);
  for (const corps of [{ cartId, email: 'fictif@example.test' }, { cartId: 'identifiant invalide' }, { cartId: cartId.repeat(10) }]) {
    assert.equal((await POST(requete(corps))).status, 400);
  }
  assert.equal(writes.length, 0);
  for (const identifiant of [cartId, cartId.toUpperCase()]) assert.equal((await POST(requete({ cartId: identifiant }))).status, 204);
  assert.deepEqual(writes, Array.from({ length: 2 }, () => ({
    table: 'conversion_cart_registry', data: { cart_id: cartId, boutique_id: 'sc', is_test: true },
    params: { onConflict: 'boutique_id,is_test,cart_id', ignoreDuplicates: true },
  })));
  erreurDb = true;
  assert.equal((await POST(requete({ cartId }))).status, 503);
});
