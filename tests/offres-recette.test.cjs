const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { createHmac } = require('node:crypto');
const { createServer } = require('node:http');
const { test } = require('node:test');
const ts = require('typescript');

const root = path.join(__dirname, '../src');
const idA = 'f2200000-0000-4000-8000-000000000001';
const idB = 'f2200000-0000-4000-8000-000000000002';
const idC = 'f2200000-0000-4000-8000-000000000003';
const idD = 'f2200000-0000-4000-8000-000000000004';
const idE = 'f2200000-0000-4000-8000-000000000005';
const carrierFixture = 'f4100000-0000-4000-8000-000000000001';
const produits = [
  { id: idA, price: '12.00', sort_order: 1, frais: false },
  { id: idB, price: '2.00', sort_order: 2, frais: false, product_variants: [{ label: 'Combo', price: '5.00' }] },
  { id: idC, price: '3.50', sort_order: 3, frais: true },
  { id: idD, price: '4.00', sort_order: 4, frais: false, preorder: true },
  { id: idE, price: '24.00', sort_order: 5, frais: true },
];
/* Sources fictives du garde-fou : prix d'achat 3 €, forfaits et frais
   Stripe plausibles, plancher de 4 €. Pour 12 € moins 1 € d'offre en
   retrait, la contribution est de 5,42 € : l'offre passe. */
const sourcesOk = {
  devise: 'EUR',
  produits: new Map([[idA, { cout: 3, lot: false, categorieId: null, fournisseurId: null }]]),
  reglages: { tauxCotisations: 0.124, preparationMinor: 50, autresVariablesMinor: 10, emballageCaisseMinor: null, emballageWebMinor: 20 },
  franchiseTva: true, transport: {}, frais: { fixeMinor: 25, taux: 0.015, points: 40 },
  plancherMinor: 400, tauxMin: null,
};
let sourcesGardeFou = sourcesOk;
let commandes = [];
let rupture = false;
let panne = false;
let rpcs = [];
let prochaineReponse;
let dbSql;
const stock = async (items, boutique) => {
  commandes.push({ items, boutique });
  return rupture && items.some(item => item.id === idB) ? [{ id: idB, max: 0 }] : [];
};
const fakeSupabase = {
  from(table) {
    const query = {
      select(columns) {
        assert.doesNotMatch(columns, /cost_price|owner_email|^\*$/);
        return query;
      },
      eq() { return query; },
      in(colonne, valeurs) {
        assert.equal(table, 'products');
        return Promise.resolve(panne
          ? { data: null, error: 'lecture indisponible' }
          : { data: produits.filter(p => valeurs.includes(p[colonne])) });
      },
      maybeSingle() {
        assert.equal(table, 'promo_codes');
        return Promise.resolve({ data: { is_active: true, type: 'percent', value: 75 }, error: null });
      },
    };
    return query;
  },
  async rpc(nom, donnees) {
    rpcs.push({ nom, donnees });
    if (dbSql) {
      const params = Object.entries(donnees);
      const sql = 'SELECT public.' + nom + '(' + params.map(([cle], i) => cle + ' => $' + (i + 1)).join(',') + ') AS resultat';
      const results = await dbSql.query(sql, params.map(([, valeur]) => valeur));
      return { data: results.rows[0].resultat, error: null };
    }
    return { data: prochaineReponse, error: null };
  },
};

const origLoad = Module._load;
const origExtension = require.extensions['.ts'];
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText;
  module._compile(js, filename);
};
Module._load = function (name, parent, isMain) {
  if (name === '@/lib/supabase') return { supabaseAdmin: fakeSupabase };
  if (name === '@/lib/boutique') return {
    BOUTIQUE_DEFAUT: 'sc',
    boutiqueDeRequete: req => req.headers.get('x-boutique') || 'sc',
    boutiqueStricte: () => { throw new Error('boutique hors test'); },
    configBoutique: async () => ({ free_shipping_threshold: 29, address: '9 rue de recette, 26800 Étoile-sur-Rhône, FR' }),
  };
  if (name === '@/lib/points-relais') return {
    lireAvecDelai: async url => ({ ok: true, texte: JSON.stringify(url.endsWith('/multi-rate')
      ? { offers: [{ carrier_name: 'CHRONOPOSTS2S', carrier_id: carrierFixture, price_te: 4.25 }] }
      : { locations: [
          { location_id: 'P1234', name: 'Point de recette', address1: 'Rue de recette', city: 'Paris', postcode: '75001', country_code: 'FR' },
          { location_id: 'P5678', name: 'Point hors usage', city: 'Bruxelles', postcode: '1000', country_code: 'BE' },
        ] }) }),
    langueRelais: () => 'fr', MESSAGES_RELAIS: {}, DELAI_MS: 6000, normaliserHoraires: () => [],
    rechercherPointsMondialRelay: async () => ({ ok: true, points: [] }),
  };
  if (name === '@/lib/panier-dispo') return { verifierPanier: stock };
  // Garde-fou de rentabilité : sources de Supply simulées (aucune base réelle).
  if (name === '@/lib/conversion/garde-fou-sources') return { chargerSourcesRentabilite: async () => sourcesGardeFou };
  if (name.startsWith('@/')) return origLoad.call(this, path.join(root, name.slice(2)), parent, isMain);
  return origLoad.call(this, name, parent, isMain);
};
const { POST: devis } = require('../src/app/api/panier/devis/route.ts');
const { POST: offres, OPTIONS } = require('../src/app/api/panier/recommandations/route.ts');
const { recetteTransportOffresAutorisee } = require('../src/lib/conversion/catalogue-offres.ts');
const { attesterPointRelais, destinationOffres } = require('../src/lib/conversion/transport-offres.ts');
const { GET: relaisHttp } = require('../src/app/api/logspher/relay-points/route.ts');
const { POST: piloteHttp } = require('../src/app/api/panier/recommandations/pilote/route.ts');
const { verifierReservationCheckoutRecette } = require('../src/lib/conversion/checkout-offres-recette.ts');
const { affecterOffreRecette, reserverOffreRecette, cloreReservationOffreRecette } = require('../src/lib/conversion/reservations-offres.ts');
Module._load = origLoad;
if (origExtension) require.extensions['.ts'] = origExtension;
else delete require.extensions['.ts'];

const base = { items: [{ id: idA, quantity: 1 }], delivery_mode: 'pickup', country: 'FR', revision: 3 };
const couts = {
  taxePb: 0, transportMinor: 0, emballageMinor: 20, preparationMinor: 50, fraisPaiementFixeMinor: 15,
  fraisPaiementPb: 140, cotisationsPb: 1200, autresVariablesMinor: 10, acquisitionMinor: 30,
};
const catalogue = {
  boutique: 'sc', devise: 'EUR', version: 'recette-v1', expireLe: '2099-12-01T00:00:00Z',
  source: 'bom interne recette confidentiel', plancherMinor: 200,
  coutUnitaireParProduit: { [idA]: 300, [idB]: 600, [idC]: 200, [idD]: 200 },
  coutsParMode: { pickup: couts },
  regles: [
    { id: 'fixt-association', declencheur: idA, motif: 'recette', pertinence: 90, ajouter: [{ id: idB, variant: 'Combo', quantity: 1 }] },
    { id: 'fixt-frais', declencheur: idA, motif: 'association', pertinence: 95, ajouter: [{ id: idC, quantity: 1 }] },
    { id: 'fixt-precommande', declencheur: idA, motif: 'association', pertinence: 95, ajouter: [{ id: idD, quantity: 1 }] },
  ],
};
const vide = { quote_id: null, offers: [] };
const requete = (body = base, headers = {}) => new Request('http://127.0.0.1:4123/api/recette', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});

function configurer(t, options = {}) {
  const fixture = {
    CONVERSION_OFFRES_RECETTE: '1',
    CONVERSION_CATALOGUE_OFFRES: JSON.stringify(catalogue),
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1',
    VERCEL_ENV: '',
    CONVERSION_AFFECTATION_CLE: Buffer.alloc(32, 24).toString('base64url'),
    ...options,
  };
  const avant = Object.fromEntries(Object.keys(fixture).map(k => [k, process.env[k]]));
  for (const [k,v] of Object.entries(fixture)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  commandes = [];
  rpcs = [];
  t.after(() => {
    rupture = false;
    panne = false;
    for (const [k,v] of Object.entries(avant)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

test('PR08 OFF par défaut, production bloquée même avec drapeau, contenu jamais mis en cache', async t => {
  configurer(t, { CONVERSION_OFFRES_RECETTE: undefined });
  const result = await offres(requete());
  assert.deepEqual(await result.json(), vide);
  assert.equal(OPTIONS().status, 204);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  process.env.CONVERSION_OFFRES_RECETTE = '1';
  process.env.VERCEL_ENV = 'production';
  assert.deepEqual(await (await offres(requete())).json(), vide);
  process.env.VERCEL_ENV = 'preview';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://independant.example.test';
  assert.deepEqual(await (await offres(requete())).json(), vide);
  assert.equal(commandes.length, 0);
});

test('PR08 devis commun et variante au centime, bénéfice client et aucune marge publiée', async t => {
  configurer(t);
  const devisNormal = await (await devis(requete())).json();
  const result = await (await offres(requete())).json();
  assert.equal(result.quote_id, devisNormal.quote_id);
  assert.equal(result.offers.length, 1);
  assert.deepEqual(result.offers[0], {
    id: 'fixt-association', motif: 'recette', ajouter: [{ id: idB, quantity: 1, variant: 'Combo' }], retirer: [],
    devise: 'EUR', totalLivreMinor: 1700, economieLivreeMinor: 0, surcoutLivreMinor: 500,
    portBaseMinor: 0, supplementFraisMinor: 0, expeditionLe: null,
  });
  assert.doesNotMatch(JSON.stringify(result), /mo?nte?ant.*minor|contribution|quota|confidentiel|engagement|coutUnitaireParProduit/i);
  assert.deepEqual(commandes[2].items.map(i => i.id), [idA, idB]);
  assert.equal(rpcs.length, 0);
});

test('PR08 bloque rupture, coût incomplet, règle expirée et panne sans secours', async t => {
  configurer(t);
  rupture = true;
  assert.deepEqual((await (await offres(requete())).json()).offers, []);
  rupture = false;
  process.env.CONVERSION_CATALOGUE_OFFRES = JSON.stringify({ ...catalogue, coutUnitaireParProduit: { [idA]: 300 } });
  assert.deepEqual((await (await offres(requete())).json()).offers, []);
  process.env.CONVERSION_CATALOGUE_OFFRES = JSON.stringify({ ...catalogue, expireLe: '2020-12-01T00:00:00Z' });
  assert.deepEqual(await (await offres(requete())).json(), vide);
  process.env.CONVERSION_CATALOGUE_OFFRES = JSON.stringify(catalogue);
  panne = true;
  assert.deepEqual(await (await offres(requete())).json(), vide);
});

test('PR08 préserve mode, disponibilité, boutique et non-cumul avant toute promesse', async t => {
  configurer(t);
  for (const options of [
    { delivery_mode: 'mondial_relay' }, { delivery_mode: 'domicile_frais' }, { promo_code: 'RECETTE75' },
    { items: [...base.items, { id: idB, gift: true }] },
    { items: [...base.items, { id: idD, quantity: 1 }] },
  ]) assert.deepEqual((await (await offres(requete({ ...base, ...options }))).json()).offers, []);
  assert.deepEqual(await (await offres(requete(base, { 'x-boutique': 'aa' }))).json(), vide);
  assert.equal((await offres(requete({ ...base, cost: 0 }))).status, 400);
  assert.equal((await offres(requete(base, { 'content-length': '20001' }))).status, 413);
});

test('PR10 adaptateur recette exige le périmètre et transmet uniquement une empreinte dédiée', async t => {
  configurer(t);
  const jeton = 'jeton-fictif-128bits-ssl-0000000000';
  const regle = { version: 'recette-v1', devise: 'EUR', partTemoinPb: 5000, plafondPanierMinor: 500, plancherContributionMinor: 400, budgetPeriodeMinor: 1000 };
  assert.equal(await affecterOffreRecette({ boutique: 'sc', regle, jeton, consentementRecette: false }), null);
  prochaineReponse = 'temoin';
  assert.deepEqual(await affecterOffreRecette({ boutique: 'sc', regle, jeton, consentementRecette: true }), { version: 'recette-v1', bras: 'temoin' });
  assert.equal(rpcs[0].nom, 'conversion_affecter_offre');
  assert.match(rpcs[0].donnees.p_hash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(rpcs).includes(jeton));
  assert.equal(rpcs[0].donnees.p_part_temoin_pb, 5000);

  const cleReservation = idA;
  prochaineReponse = 'reserved';
  const reserve = { boutique: 'sc', version: regle.version, jeton, consentementRecette: true, cleReservation,
    idOffre: 'fixture-only', devise: 'EUR', engagementMinor: 200, contributionBasseMinor: 500 };
  assert.equal(await reserverOffreRecette(reserve), 'reserved');
  assert.equal(rpcs[1].donnees.p_hash, rpcs[0].donnees.p_hash);
  assert.equal(await reserverOffreRecette({ ...reserve, engagementMinor: 0 }), 'invalide');
  prochaineReponse = 'consumed';
  assert.equal(await cloreReservationOffreRecette({ boutique: 'sc', version: regle.version, cleReservation, resolution: 'consumed' }), 'consumed');
  assert.equal(rpcs.length, 3);

  process.env.VERCEL_ENV = 'production';
  assert.equal(await reserverOffreRecette(reserve), 'invalide');
  assert.equal(rpcs.length, 3);
});

test('PR10 garde checkout exige Stripe test et une portée panier, devis et tentative', async t => {
  configurer(t, { CONVERSION_RECIPE_MODE: '1', STRIPE_SECRET_KEY_TEST: 'sk_live_interdit' });
  const scope = {
    phase: 'lire', isTest: true, boutique: 'sc', devise: 'EUR', reservationId: idA,
    version: 'recette-v1', quoteId: '4'.repeat(64), cartId: idB, tentativeId: idC,
  };
  assert.deepEqual(await verifierReservationCheckoutRecette(scope), { ok: false, code: 'indisponible' });
  assert.equal(rpcs.length, 0);
  process.env.STRIPE_SECRET_KEY_TEST = 'rk_test_recette_factice';
  prochaineReponse = { etat: 'reserved', remiseMinor: 123, commandeId: null };
  assert.deepEqual(await verifierReservationCheckoutRecette(scope), { ok: true, etat: 'reserved', remiseMinor: 123, commandeId: null });
  const requeteLiee = rpcs[0];
  assert.equal(requeteLiee.nom, 'conversion_verifier_reservation_checkout');
  assert.match(requeteLiee.donnees.p_liaison_hash, /^[0-9a-f]{64}$/);
  assert.match(requeteLiee.donnees.p_attempt_hash, /^[0-9a-f]{64}$/);
  await verifierReservationCheckoutRecette({ ...scope, quoteId: '5'.repeat(64) });
  await verifierReservationCheckoutRecette({ ...scope, tentativeId: idD });
  assert.notEqual(requeteLiee.donnees.p_liaison_hash, rpcs[1].donnees.p_liaison_hash);
  assert.equal(requeteLiee.donnees.p_liaison_hash, rpcs[2].donnees.p_liaison_hash);
  assert.notEqual(requeteLiee.donnees.p_attempt_hash, rpcs[2].donnees.p_attempt_hash);
});


test('PR10 chemin HTTP local, preuve et affectation vérifiées puis quota contrôlé dans PostgreSQL', async t => {
  const regle = { version: 'recette-v1', devise: 'EUR', partTemoinPb: 5000, plafondPanierMinor: 100,
    plancherContributionMinor: 400, budgetPeriodeMinor: 100, engagementMinor: 100 };
  configurer(t, { CONVERSION_PILOTE_OFFRES: JSON.stringify(regle), CONVERSION_RECIPE_MODE: '1', STRIPE_SECRET_KEY_TEST: 'sk_test_recette_factice' });

  const requireRecette = Module.createRequire(path.join(__dirname, 'recette', 'package.json'));
  const { PGlite } = requireRecette('@electric-sql/pglite');
  const db = new PGlite();
  dbSql = db;
  t.after(() => { dbSql = null; return db.close(); });
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');
  await db.exec(fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261206123124_conversion_offer_trials.sql'), 'utf8'));
  await db.exec("INSERT INTO conversion_experiments.offer_trials " +
    "(boutique_id, version, devise, actif, debut, fin, part_temoin_pb, plancher_minor, " +
    "plafond_panier_minor, budget_periode_minor, quota_reservations) VALUES " +
    "('sc','recette-v1','EUR',TRUE,now()-interval '1 day',now()+interval '1 day',5000,400,100,100,1)");
  await db.exec("CREATE TABLE public.conversion_checkout_attempts (" +
    "id uuid PRIMARY KEY, cart_id uuid, boutique_id text, is_test boolean, status text); " +
    "CREATE TABLE public.orders (id uuid PRIMARY KEY, conversion_attempt_id uuid, is_test boolean);" +
    "GRANT SELECT, INSERT, UPDATE ON public.conversion_checkout_attempts, public.orders TO service_role;");
  await db.exec('SET ROLE service_role');

  const chemin = '/api/panier/recommandations/pilote';
  const serveur = createServer(async (req, res) => {
    try {
      if (req.url !== chemin || req.method !== 'POST') { res.writeHead(404).end(); return; }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const resultat = await piloteHttp(new Request('http://127.0.0.1' + chemin, {
        method: 'POST', headers: req.headers, body: Buffer.concat(chunks),
      }));
      res.writeHead(resultat.status, Object.fromEntries(resultat.headers));
      res.end(Buffer.from(await resultat.arrayBuffer()));
    } catch (error) {
      res.writeHead(500).end(error.message);
    }
  });
  await new Promise(resolve => serveur.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => serveur.close(resolve)));
  const url = 'http://127.0.0.1:' + serveur.address().port + chemin;
  const quote_id = (await (await devis(requete())).json()).quote_id;
  const cle = Buffer.from(process.env.CONVERSION_AFFECTATION_CLE, 'base64url');

  const panier = 'f3300000-0000-4000-8000-000000000001';
  const autrePanier = 'f3300000-0000-4000-8000-000000000002';
  const paniers = new Map();
  const tentative = 'f3400000-0000-4000-8000-000000000001';
  const tentativeAutre = 'f3400000-0000-4000-8000-000000000002';
  const commande = 'f3500000-0000-4000-8000-000000000001';

  function preuve(jeton, expiration = Date.now() + 60_000, version = regle.version) {
    return expiration + '.' + createHmac('sha256', cle)
      .update(JSON.stringify(['swedish-cravings:conversion:choix-recette:v1', 'sc', version, paniers.get(jeton) || panier, jeton, expiration])).digest('base64url');
  }
  async function post(jeton, options = {}, headers = {}) {
    const response = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ phase: 'affecter', choixRecette: true, devis: base, quote_id,
        cartId: paniers.get(jeton) || panier, jeton, preuve: preuve(jeton), ...options }),
    });
    return { status: response.status, data: await response.json() };
  }

  const jetons = { temoin: [], traitement: [] };
  for (let i = 0; i < 32; i++) {
    const jeton = 'jeton-synthetique-offres-recette-' + i;
    const hash = createHmac('sha256', cle)
      .update(JSON.stringify(['swedish-cravings:conversion:pilote:v1', regle.version, jeton])).digest();
    jetons[hash.readUInt32BE(0) < 2 ** 31 ? 'temoin' : 'traitement'].push(jeton);
  }
  const [un, deux] = jetons.traitement;
  const [temoin] = jetons.temoin;
  paniers.set(deux, 'f3300000-0000-4000-8000-000000000003');
  paniers.set(temoin, 'f3300000-0000-4000-8000-000000000004');
  const reserverHttp = (jeton, id) => post(jeton, { phase: 'reserver', reservation_id: id });

  assert.equal((await post(un, { choixRecette: false })).status, 400);
  assert.equal((await post(un, { cartId: autrePanier })).status, 403);
  assert.equal((await post(un, { preuve: preuve(deux) })).status, 403);
  assert.equal((await post(un, { preuve: preuve(un, Date.now() - 1) })).status, 403);
  assert.equal((await post(un, { preuve: preuve(un, Date.now() + 60_000, 'recette-v2') })).status, 403);
  assert.equal((await post(un, {}, { 'X-Boutique': 'aa' })).status, 403);
  assert.equal((await post(un, { quote_id: 'a'.repeat(64) })).status, 409);
  assert.equal((await reserverHttp(un, idA)).data.etat, 'non_disponible');

  // Garde-fou de rentabilité : plancher au-dessus de la contribution (5,42 €), ou plancher non fixé → refus, rien d'affecté.
  sourcesGardeFou = { ...sourcesOk, plancherMinor: 600 };
  assert.deepEqual((await post(un)).data, { etat: 'non_eligible' });
  sourcesGardeFou = { ...sourcesOk, plancherMinor: null };
  assert.deepEqual((await post(un)).data, { etat: 'non_eligible' });
  sourcesGardeFou = { ...sourcesOk, produits: new Map() };
  assert.deepEqual((await post(un)).data, { etat: 'non_eligible' });
  sourcesGardeFou = sourcesOk;

  for (const [jeton, bras] of [[un, 'traitement'], [deux, 'traitement'], [temoin, 'temoin']]) {
    const resp = await post(jeton);
    assert.deepEqual(resp.data, { etat: 'affecte', version: 'recette-v1', bras, quote_id });
  }
  const autreJetonDuMemePanier = jetons.traitement[2];
  assert.equal((await post(autreJetonDuMemePanier)).data.etat, 'indisponible');
  assert.equal((await reserverHttp(temoin, idC)).data.etat, 'non_disponible');
  const suite = await reserverHttp(un, idA);
  assert.deepEqual(suite.data, {
    etat: 'reserve_en_recette', quote_id, reservation_id: idA, version: regle.version,
    offre: { id: 'concession-fictive', devise: 'EUR', totalMinor: 1100, remiseMinor: 100 },
  });
  assert.deepEqual(await reserverHttp(un, idA), suite);
  assert.equal((await reserverHttp(deux, idB)).data.etat, 'non_disponible');

  const affectations = await db.query('SELECT count(*)::integer AS total FROM conversion_experiments.offer_assignments');
  const engagements = await db.query('SELECT etat, montant_minor FROM conversion_experiments.offer_reservations');
  assert.deepEqual(affectations.rows, [{ total: 3 }]);
  assert.deepEqual(engagements.rows, [{ etat: 'reserved', montant_minor: 100 }]);
  assert.doesNotMatch(JSON.stringify(suite), /contribution|quota|coupon|jeton/);

  const scope = {
    phase: 'lire', isTest: true, boutique: 'sc', devise: 'EUR', reservationId: idA,
    version: regle.version, quoteId: quote_id, cartId: panier, tentativeId: tentative,
  };
  assert.deepEqual(await verifierReservationCheckoutRecette({ ...scope, isTest: false }), { ok: false, code: 'indisponible' });
  assert.deepEqual(await verifierReservationCheckoutRecette({ ...scope, quoteId: '4'.repeat(64) }), { ok: false, code: 'introuvable' });
  assert.deepEqual(await verifierReservationCheckoutRecette({ ...scope, cartId: autrePanier }), { ok: false, code: 'introuvable' });
  assert.deepEqual(await verifierReservationCheckoutRecette(scope), { ok: true, etat: 'reserved', remiseMinor: 100, commandeId: null });
  assert.deepEqual(await verifierReservationCheckoutRecette({ ...scope, phase: 'lier' }), { ok: false, code: 'tentative_invalide' });

  await db.query("INSERT INTO public.conversion_checkout_attempts (id, cart_id, boutique_id, is_test, status) " +
    "VALUES ($1,$2,'sc',FALSE,'creating'), ($3,$2,'sc',TRUE,'creating')", [tentative, panier, tentativeAutre]);
  assert.deepEqual(await verifierReservationCheckoutRecette({ ...scope, phase: 'lier' }), { ok: false, code: 'tentative_invalide' });
  await db.query('UPDATE public.conversion_checkout_attempts SET is_test = TRUE WHERE id = $1', [tentative]);
  assert.deepEqual(await verifierReservationCheckoutRecette({ ...scope, phase: 'lier' }), { ok: true, etat: 'reserved', remiseMinor: 100, commandeId: null });
  assert.deepEqual(await verifierReservationCheckoutRecette({ ...scope, phase: 'lier', tentativeId: tentativeAutre }), { ok: false, code: 'conflit' });
  assert.deepEqual(await verifierReservationCheckoutRecette({ ...scope, phase: 'consommer', commandeId: commande }), { ok: false, code: 'paiement_non_verifie' });
  assert.equal(await cloreReservationOffreRecette({ boutique: 'sc', version: regle.version, cleReservation: idA, resolution: 'released' }), 'paiement_non_verifie');

  await db.query("UPDATE public.conversion_checkout_attempts SET status = 'paid' WHERE id = $1", [tentative]);
  await db.query('INSERT INTO public.orders (id, conversion_attempt_id, is_test) VALUES ($1,$2,TRUE)', [commande, tentative]);
  const final = { ok: true, etat: 'consumed', remiseMinor: 100, commandeId: commande };
  assert.deepEqual(await verifierReservationCheckoutRecette({ ...scope, phase: 'consommer', commandeId: commande }), final);
  assert.deepEqual(await verifierReservationCheckoutRecette({ ...scope, phase: 'consommer', commandeId: commande }), final);
  const solde = await db.query('SELECT etat, montant_minor FROM conversion_experiments.offer_reservations');
  assert.deepEqual(solde.rows, [{ etat: 'consumed', montant_minor: 100 }]);
});

test('PR08 transport vérifié, relay et frais restent indicatifs et s’appuient sur le devis commun', async t => {
  const carrier = 'f4100000-0000-4000-8000-000000000001';
  const traces = [];
  let service = true;
  let fraisTtc = 10.70;
  const fournisseur = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const corps = JSON.parse(Buffer.concat(chunks));
    traces.push({ path: req.url, body: corps });
    const relais = req.url === '/api/carrier/' + carrier + '/rate';
    const offres = !service || corps.ship_to.postcode === '00000' ? [] : relais
      ? [{ delivery_to_collection_point: true, carrier_id: carrier, price_ti: 4.65 }]
      : [{ carrier_name: 'CHRONOPOST', service_code: '16', allow_dropoff: true, price_ti: fraisTtc }];
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: true, offers: offres }));
  });
  await new Promise(resolve => fournisseur.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => fournisseur.close(resolve)));
  const prise = 'http://127.0.0.1:' + fournisseur.address().port;
  const cle = 'preuve-de-recette-transport-factice-32';
  const colis = {
    poidsMaxGrammes: 1600, tareGrammes: 450, encombrementMax: 3, produits: {
      [idA]: { poidsGrammes: 500, encombrement: 1 },
      [idB]: { poidsGrammes: 200, encombrement: 1 },
      [idE]: { poidsGrammes: 600, encombrement: 2 },
    },
  };
  const catalogueTransport = {
    ...catalogue,
    coutUnitaireParProduit: { ...catalogue.coutUnitaireParProduit, [idB]: 100, [idE]: 500 },
    coutsParMode: { pickup: couts, mondial_relay: { ...couts, transportMinor: 600 }, domicile_frais: { ...couts, transportMinor: 1200 } },
    colisParMode: { mondial_relay: colis, domicile_frais: colis },
    regles: [...catalogue.regles, { id: 'fixt-frais-association', declencheur: idE,
      motif: 'recette', pertinence: 90, ajouter: [{ id: idB, variant: 'Combo', quantity: 1 }] }],
  };
  configurer(t, {
    LOGSPHER_API_URL: prise, LOGSPHER_API_KEY: 'recette-inutilisable', CONVERSION_TRANSPORT_PREUVE_CLE: cle,
    CONVERSION_TRANSPORT_RECETTE: '1', CONVERSION_CATALOGUE_OFFRES: JSON.stringify(catalogueTransport),
  });
  const point = { id: '001122', pays: 'FR', cp: '75001', ville: 'Paris', carrier_uuid: carrier };
  const signer = (boutique, maintenant = new Date()) => attesterPointRelais(cle, boutique, 'FR', point, maintenant);
  assert.equal(attesterPointRelais(cle, 'sc', 'SE', point, new Date()), null);
  const contexteRelais = { preuveRelais: signer('sc'), pointId: point.id, transporteur: carrier };
  const relais = { ...base, delivery_mode: 'mondial_relay' };

  async function recommandations(demande, livraison) {
    return (await offres(requete({ ...demande, ...(livraison ? { livraison } : {}) }))).json();
  }

  for (const invalide of [
    null, { ...contexteRelais, pointId: '554433' },
    { ...contexteRelais, preuveRelais: contexteRelais.preuveRelais.slice(0, -1) + (contexteRelais.preuveRelais.endsWith('A') ? 'B' : 'A') },
    { ...contexteRelais, preuveRelais: signer('aa') },
    { ...contexteRelais, preuveRelais: signer('sc', new Date(Date.now() - 15 * 60_001)) },
  ]) assert.deepEqual((await recommandations(relais, invalide)).offers, []);
  assert.equal(traces.length, 0);
  assert.deepEqual((await recommandations({ ...relais, country: 'CH' }, contexteRelais)).offers, []);
  assert.equal(traces.length, 0);
  const publicRelais = await (await devis(requete(relais))).json();
  const suggestionsRelais = await recommandations(relais, contexteRelais);
  assert.equal(suggestionsRelais.quote_id, publicRelais.quote_id);
  assert.equal(publicRelais.selected.status, 'estimate');
  assert.equal(suggestionsRelais.offers.length, 1);
  assert.equal(suggestionsRelais.offers[0].id, 'fixt-association');
  assert.equal(suggestionsRelais.offers[0].indicatif, true);
  assert.equal(traces[0].path, '/api/carrier/' + carrier + '/rate');
  assert.equal(traces[0].body.parcels[0].weight, 1.6);
  assert.equal(traces[0].body.shipment.delivery_type, 'DELIVERY_TO_COLLECTION_POINT');

  const frais = { ...base, items: [{ id: idE, quantity: 1 }], delivery_mode: 'domicile_frais' };
  const destination = { codePostal: '75001', ville: 'Paris' };
  const publicFrais = await (await devis(requete(frais))).json();
  const suggestionsFrais = await recommandations(frais, destination);
  assert.equal(suggestionsFrais.quote_id, publicFrais.quote_id);
  assert.deepEqual(publicFrais.selected.requires, ['DELIVERY_ADDRESS_REQUIRED']);
  assert.equal(suggestionsFrais.offers[0].indicatif, true);
  assert.equal(suggestionsFrais.offers[0].supplementFraisMinor, 699);
  assert.equal(suggestionsFrais.offers[0].portBaseMinor, 0);
  assert.equal(suggestionsFrais.offers[0].totalLivreMinor, 3599);
  assert.equal(traces[1].path, '/api/carrier/multi-rate');
  assert.equal(traces[1].body.shipment.delivery_type, undefined);
  assert.deepEqual(traces[1].body.ship_to, { pro: false, country_code: 'FR', postcode: '75001', city: 'Paris' });
  assert.doesNotMatch(JSON.stringify(suggestionsFrais), /Paris|75001|10\.70|encombrement|preuve/);

  assert.deepEqual((await recommandations(frais, { codePostal: '97100', ville: 'Basse-Terre' })).offers, []);
  assert.equal(traces.length, 2);
  assert.deepEqual((await recommandations({ ...frais, items: [{ id: idE, quantity: 2 }] }, destination)).offers, []);
  assert.equal(traces.length, 2);
  process.env.CONVERSION_CATALOGUE_OFFRES = JSON.stringify({
    ...catalogueTransport, colisParMode: { domicile_frais: { ...colis, encombrementMax: 2 } },
  });
  assert.deepEqual((await recommandations(frais, destination)).offers, []);
  assert.equal(traces.length, 3);
  process.env.CONVERSION_CATALOGUE_OFFRES = JSON.stringify(catalogueTransport);
  assert.deepEqual((await recommandations(frais, { codePostal: '00000', ville: 'Commune' })).offers, []);
  fraisTtc = 15;
  assert.deepEqual((await recommandations(frais, destination)).offers, []);
  service = false;
  assert.deepEqual((await recommandations(relais, contexteRelais)).offers, []);
  const compte = traces.length;
  process.env.LOGSPHER_API_URL = 'https://externe.example.test';
  assert.deepEqual((await recommandations(frais, destination)).offers, []);
  assert.equal(traces.length, compte);
  assert.ok(traces.every(trace => /\/rate$|\/multi-rate$/.test(trace.path)));
});

test('PR08 réseau de relais : la recherche n’atteste que les points valides du pays choisi', async t => {
  const cle = 'preuve-de-recette-transport-factice-32';
  configurer(t, {
    LOGSPHER_API_URL: 'http://127.0.0.1:4123', LOGSPHER_API_KEY: 'factice',
    CONVERSION_TRANSPORT_PREUVE_CLE: cle, CONVERSION_TRANSPORT_RECETTE: '1',
  });
  const result = await relaisHttp(new Request('http://127.0.0.1:4123/api/logspher/relay-points?cp=75001&country=FR'));
  const { points } = await result.json();
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(points.length, 2);
  assert.equal(typeof points[0].preuve_conversion, 'string');
  assert.equal(points[1].preuve_conversion, undefined);
  const contexte = { mode: 'mondial_relay', pointId: 'P1234', transporteur: carrierFixture, preuveRelais: points[0].preuve_conversion };
  assert.deepEqual(destinationOffres(contexte, 'sc', 'FR', cle, new Date()), {
    pays: 'FR', codePostal: '75001', ville: 'Paris', transporteur: carrierFixture,
  });
  assert.equal(destinationOffres(contexte, 'sc', 'BE', cle, new Date()), null);
});

test('PR08 retrait autorisé en preview isolée sans ouvrir les transports', async t => {
  const ref = 'abcdefghijklmnopqrst';
  const projet = 'prj_recette123456';
  configurer(t, {
    CONVERSION_RECIPE_MODE: '1', CONVERSION_RECIPE_SUPABASE_REF: ref, CONVERSION_RECIPE_VERCEL_PROJECT_ID: projet,
    VERCEL_ENV: 'preview', VERCEL_PROJECT_ID: projet, NEXT_PUBLIC_SUPABASE_URL: 'https://' + ref + '.supabase.co',
    NEXT_PUBLIC_FRONT_URL: 'https://front-recette.example.invalid',
    CONVERSION_CART_ALLOWED_ORIGIN: 'https://front-recette.example.invalid',
    STRIPE_SECRET_KEY_TEST: 'sk_test_factice', STRIPE_WEBHOOK_SECRET_TEST: 'whsec_factice',
    CONVERSION_TRANSPORT_RECETTE: '1', LOGSPHER_API_URL: 'http://127.0.0.1:4123', LOGSPHER_API_KEY: undefined,
  });
  assert.equal(recetteTransportOffresAutorisee(process.env), false);
  assert.equal((await (await offres(requete())).json()).offers.length, 1);
  process.env.LOGSPHER_API_KEY = 'quelle-que-soit-la-cle';
  assert.deepEqual(await (await offres(requete())).json(), vide);
});
