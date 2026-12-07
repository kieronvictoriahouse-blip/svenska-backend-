const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const root = path.join(__dirname, '..', 'src');
const compileBefore = require.extensions['.ts'];
const originalLoad = Module._load;

let authorized = true;
let data = [];
let failRead = false;
let reads = [];
let donneesCohorte = [];
let lecturesCohorte = [];
let erreurCohorte = null;

const fakeSupabase = {
  rpc(name, params) {
    lecturesCohorte.push({ name, params });
    const query = {
      order() { return query; },
      range(from, to) { return Promise.resolve(erreurCohorte ? { error: erreurCohorte } : { data: donneesCohorte.slice(from, to + 1) }); },
    };
    return query;
  },
  from(table) {
    const appel = { table, filtres: [] };
    reads.push(appel);
    const query = {
      select(fields) { appel.fields = fields; return query; },
      eq(...entree) { appel.filtres.push(['eq', ...entree]); return query; },
      gte(...entree) { appel.filtres.push(['gte', ...entree]); return query; },
      lt(...entree) { appel.filtres.push(['lt', ...entree]); return query; },
      order(...entree) { appel.filtres.push(['order', ...entree]); return query; },
      range(from, to) {
        appel.range = [from, to];
        return Promise.resolve(failRead ? { error: { message: 'Détail interne fictif' } } : { data: data.slice(from, to + 1) });
      },
    };
    return query;
  },
};

require.extensions['.ts'] = (module, filename) => {
  const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText;
  module._compile(js, filename);
};
Module._load = function (name, parent, isMain) {
  if (name === '@/lib/supabase') return { supabaseAdmin: fakeSupabase };
  if (name === '@/lib/auth') return { requireAuth: async () => authorized ? { id: 'admin-fixture' } : null };
  if (name.startsWith('@/')) return originalLoad.call(this, path.join(root, name.slice(2)), parent, isMain);
  return originalLoad.call(this, name, parent, isMain);
};
const { lirePeriodeSynthese, synthetiserCommandes } = require('../src/lib/conversion/synthese-commandes.ts');
const { GET } = require('../src/app/api/admin/conversion-intelligence/route.ts');
const { lireSyntheseConversion, PeriodeTropVolumineuse } = require('../src/lib/conversion/synthese-lecture.ts');
Module._load = originalLoad;
if (compileBefore) require.extensions['.ts'] = compileBefore;
else delete require.extensions['.ts'];

const defaut = {
  status: 'paid', currency: 'EUR', notes: null, snipcart_token: null, total: '12.02', refunded_amount: '0',
  montant_regle_devise: null, stripe_fee_eur: null, fx_source: null, stripe_balance_tx: null,
};
const commande = (champs) => ({ ...defaut, ...champs });
const req = (search = '') => new Request('http://127.0.0.1/api/admin/conversion-intelligence' + search);

test('la route agrège la cohorte du registre sans renvoyer les références internes', async () => {
  lecturesCohorte = [];
  donneesCohorte = [{ cart_id: 'panier-fixture-prive', cart_created_at: '2026-10-01T10:00:00Z' }];
  const res = await GET(req('?boutique=sc&from=2026-10-01&to=2026-10-02'));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.cohorte.paniersCrees, 1);
  assert.equal(body.cohorte.schemaVersion, 1);
  assert.equal(JSON.stringify(body).includes('panier-fixture-prive'), false);
  assert.deepEqual(lecturesCohorte, [{ name: 'conversion_lire_cohorte', params: {
    p_boutique: 'sc', p_is_test: false, p_from: '2026-09-30T22:00:00.000Z', p_to: '2026-10-01T22:00:00.000Z',
  } }]);
  donneesCohorte = [];
  reads = [];
});

test('Growth reçoit uniquement la synthèse de la boutique configurée avec son propre jeton', async () => {
  const value = 'jeton-growth-de-recette-'.repeat(2);
  const ancien = process.env.CONVERSION_GROWTH_READ_TOKEN;
  authorized = false;
  process.env.CONVERSION_GROWTH_READ_TOKEN = value;
  try {
    const get = (boutique, secret = value) => GET(new Request('http://127.0.0.1/api/admin/conversion-intelligence?boutique=' + boutique, {
      headers: { Authorization: 'Bearer ' + secret },
    }));
    assert.equal((await get('sc', value + 'x')).status, 401);
    assert.equal((await get('fc')).status, 403);
    const resultat = await get('sc');
    assert.equal(resultat.status, 200);
    const data = await resultat.json();
    assert.equal(data.cohorte.schemaVersion, 1);
    assert.equal(JSON.stringify(data).includes('panier-fixture-prive'), false);
  } finally {
    authorized = true;
    if (ancien == null) delete process.env.CONVERSION_GROWTH_READ_TOKEN;
    else process.env.CONVERSION_GROWTH_READ_TOKEN = ancien;
  }
});

test('limites exclusives des journées de Paris autour des changements d’heure', () => {
  const at = new Date('2026-03-30T12:00:00.000Z');
  const sortie = lirePeriodeSynthese(new URLSearchParams('from=2026-03-29&to=2026-03-30'), at);
  assert.equal(sortie.fromInstant, '2026-03-28T23:00:00.000Z');
  assert.equal(sortie.toInstant, '2026-03-29T22:00:00.000Z');
  assert.equal(sortie.toExclusive, true);
  const automne = lirePeriodeSynthese(new URLSearchParams('from=2026-10-25&to=2026-10-26'), at);
  assert.equal(automne.fromInstant, '2026-10-24T22:00:00.000Z');
  assert.equal(automne.toInstant, '2026-10-25T23:00:00.000Z');
});

test('fenêtre bornée, date invalide rejetée et 30 jours complets par défaut', () => {
  const at = new Date('2026-12-06T23:15:00Z');
  assert.equal(lirePeriodeSynthese(new URLSearchParams(), at).to, '2026-12-07');
  assert.equal(lirePeriodeSynthese(new URLSearchParams(), at).from, '2026-11-07');
  for (const search of [
    'from=2026-12-02',
    'from=2026-02-30&to=2026-03-01',
    'from=2026-12-03&to=2026-12-02',
    'from=2026-12-02&to=2026-12-02',
    'from=2026-08-03&to=2026-12-02',
  ]) {
    assert.equal(lirePeriodeSynthese(new URLSearchParams(search), at), null, search);
  }
  assert.ok(lirePeriodeSynthese(new URLSearchParams('from=2026-09-07&to=2026-12-06'), at));
});

test('canaux probants, marqueur historique distinct et fonds de caisse exclus du canal web', () => {
  const result = synthetiserCommandes([
    commande({ snipcart_token: 'fixture-historique' }),
    commande({ notes: '[CAISSE] QR code · Identifiant interne confidentiel' }),
    commande({ stripe_balance_tx: 'verifie', stripe_fee_eur: '0.72', montant_regle_devise: '12.35', fx_source: 'stripe' }),
    commande({ snipcart_token: 'fixture-contradictoire', notes: '[CAISSE] Carte sans contact (Tap to Pay)' }),
    commande({ status: 'pending', notes: 'à vérifier' }),
  ]);
  assert.equal(result.global.commandes, 5);
  assert.equal(result.global.commandesMarqueesPayees, 4);
  const [web, market, unknown] = result.canaux;
  assert.equal(web.commandes, 1);
  assert.equal(web.provenanceCanal.snipcart_historique, 1);
  assert.equal(market.commandes, 1);
  assert.equal(market.provenanceCanal.marqueur_caisse_legacy, 1);
  assert.equal(unknown.commandes, 3);
  assert.equal(unknown.provenanceCanal.conflit, 1);
  assert.equal(unknown.fraisStripeCaptureEUR.sommeMinor, 72);
  assert.equal(result.couverture.commandesCanalInconnu, 3);
  assert.equal(result.couverture.conversionPanier.taux, null);
  assert.equal(result.couverture.contribution.montantMinor, null);
  assert.doesNotMatch(JSON.stringify(result), /confidentiel|fixture-historique|verifie/);
});

test('totaux courants, remboursements enregistrés et historique de Stripe restent séparés', () => {
  const result = synthetiserCommandes([
    commande({ status: 'refunded', total: '12.02', refunded_amount: '0' }),
    commande({ total: '9.17', refunded_amount: '2.85', stripe_fee_eur: '0.54', montant_regle_devise: '12.02', fx_source: 'bce', stripe_balance_tx: 'x' }),
    commande({ total: '10.91', refunded_amount: '1.11', stripe_fee_eur: '0.50', montant_regle_devise: '12.02', fx_source: 'stripe', stripe_balance_tx: 'y' }),
    commande({ currency: 'SEK', total: 250, stripe_fee_eur: '1.50', montant_regle_devise: '250', fx_source: 'stripe', stripe_balance_tx: 'z' }),
    commande({ currency: null, total: '31.01' }),
  ]);
  const [eur, sek] = result.global.montantsParDevise;
  assert.equal(result.global.commandesMarqueesRemboursees, 1);
  assert.equal(result.global.commandesPayeesSansDevise, 1);
  assert.equal(eur.devise, 'EUR');
  assert.deepEqual(eur.totalCommandeActuelTtc, { sommeMinor: 3210, renseigne: 3, manquant: 0 });
  assert.deepEqual(eur.remboursementsTtcEnregistres, { sommeMinor: 396, renseigne: 2, manquant: 1 });
  assert.deepEqual(eur.capturesStripeTtcDocumentees, { sommeMinor: 1202, renseigne: 1, manquant: 2 });
  assert.equal(sek.devise, 'SEK');
  assert.equal(sek.totalCommandeActuelTtc.sommeMinor, 25000);
  assert.deepEqual(result.global.fraisStripeCaptureEUR, { sommeMinor: 200, renseigne: 2, manquant: 3 });
});

test('absence de capture justifiée et zéro de frais explicitement documenté', () => {
  const result = synthetiserCommandes([commande({
    stripe_fee_eur: '0', montant_regle_devise: null, stripe_balance_tx: 'preuve-capture', fx_source: 'stripe',
  })]);
  assert.deepEqual(result.global.fraisStripeCaptureEUR, { sommeMinor: 0, renseigne: 1, manquant: 0 });
  assert.deepEqual(result.global.montantsParDevise[0].capturesStripeTtcDocumentees, { sommeMinor: null, renseigne: 0, manquant: 1 });
});

test('route protégée, lecture paginée stable et filtrée sur boutique et cohorte', async () => {
  reads = [];
  authorized = false;
  try {
    assert.equal((await GET(req())).status, 401);
    assert.deepEqual(reads, []);
  } finally { authorized = true; }

  assert.equal((await GET(req('?boutique=unknown-shop'))).status, 400);
  assert.equal((await GET(req('?from=2026-12-03'))).status, 400);
  assert.deepEqual(reads, []);

  data = Array.from({ length: 501 }, () => commande({ notes: 'détail confidentiel' }));
  const r = await GET(req('?boutique=fc&from=2026-11-01&to=2026-12-01'));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'private, no-store');
  const response = await r.json();
  assert.equal(response.boutique, 'fc');
  assert.equal(response.global.commandes, 501);
  assert.equal(response.periode.fromInstant, '2026-10-31T23:00:00.000Z');
  assert.equal(response.periode.toInstant, '2026-11-30T23:00:00.000Z');
  assert.doesNotMatch(JSON.stringify(response), /détail confidentiel|notes|client|email/i);
  assert.deepEqual(reads.map((a) => a.range), [[0, 499], [500, 999]]);
  for (const appel of reads) {
    assert.equal(appel.table, 'orders');
    assert.doesNotMatch(appel.fields, /customer|address|lines|^\*$/);
    assert.deepEqual(appel.filtres, [
      ['eq', 'boutique_id', 'fc'], ['eq', 'is_test', false], ['eq', 'exclude_from_stats', false],
      ['gte', 'created_at', response.periode.fromInstant], ['lt', 'created_at', response.periode.toInstant],
      ['order', 'created_at', { ascending: true }], ['order', 'id', { ascending: true }],
    ]);
  }
});

test('lecture partagée (écran admin et MCP) : même synthèse que la route, aucune donnée de panier ni de client', async () => {
  const params = new URLSearchParams('from=2026-11-01&to=2026-12-01');
  const maintenant = new Date('2026-12-07T12:00:00Z');
  const periode = lirePeriodeSynthese(params, maintenant);
  data = [commande({ notes: 'détail confidentiel' }), commande({ status: 'pending', total: '5.00' })];
  donneesCohorte = [{ cart_id: 'panier-fixture-prive', cart_created_at: '2026-11-02T10:00:00Z' }];
  reads = [];
  lecturesCohorte = [];
  const direct = await lireSyntheseConversion('fc', periode, maintenant);
  const viaRoute = await (await GET(req('?boutique=fc&from=2026-11-01&to=2026-12-01'))).json();
  assert.deepEqual(direct, viaRoute, 'la route ne fait que contrôler l’accès puis appeler la lecture partagée');
  assert.equal(direct.global.commandes, 2);
  assert.equal(direct.cohorte.paniersCrees, 1);
  assert.doesNotMatch(JSON.stringify(direct), /détail confidentiel|panier-fixture-prive|notes|email/i);
  assert.equal(direct.isTest, false);
  assert.equal('experience' in direct, false, 'aucune expérience hors recette');
  assert.deepEqual(reads[0].filtres.slice(0, 3), [['eq', 'boutique_id', 'fc'], ['eq', 'is_test', false], ['eq', 'exclude_from_stats', false]]);
  assert.equal(lecturesCohorte[0].params.p_is_test, false);

  // Mode test : lu dans process.env, jamais fourni par l'appelant.
  const ancienMode = process.env.CONVERSION_CART_REGISTRATION_MODE;
  process.env.CONVERSION_CART_REGISTRATION_MODE = 'test';
  let enTest;
  try {
    enTest = await lireSyntheseConversion('fc', periode, maintenant);
  } finally {
    if (ancienMode == null) delete process.env.CONVERSION_CART_REGISTRATION_MODE;
    else process.env.CONVERSION_CART_REGISTRATION_MODE = ancienMode;
  }
  assert.equal(enTest.isTest, true);
  assert.deepEqual(reads.at(-1).filtres[1], ['eq', 'is_test', true]);
  data = [];
  donneesCohorte = [];
});

test('lecture partagée : boutique mal formée refusée avant toute lecture, jamais la boutique par défaut', async () => {
  const maintenant = new Date('2026-12-07T12:00:00Z');
  const periode = lirePeriodeSynthese(new URLSearchParams(), maintenant);
  reads = [];
  lecturesCohorte = [];
  for (const b of ['SC', 'x!', '', 'sc ', 'boutique-trop-longue']) {
    await assert.rejects(lireSyntheseConversion(b, periode, maintenant), /Boutique invalide/, JSON.stringify(b));
  }
  assert.deepEqual(reads, []);
  assert.deepEqual(lecturesCohorte, []);
});

test('lecture partagée : période trop volumineuse et panne levées, jamais de totaux partiels', async () => {
  const maintenant = new Date('2026-12-07T12:00:00Z');
  const periode = lirePeriodeSynthese(new URLSearchParams(), maintenant);
  data = Array.from({ length: 10_001 }, () => commande({}));
  await assert.rejects(lireSyntheseConversion('sc', periode, maintenant), PeriodeTropVolumineuse);
  data = [];
  donneesCohorte = Array.from({ length: 10_001 }, (_, i) => ({ cart_id: 'p' + i, cart_created_at: '2026-11-20T10:00:00Z' }));
  await assert.rejects(lireSyntheseConversion('sc', periode, maintenant), PeriodeTropVolumineuse);
  donneesCohorte = [];
  failRead = true;
  try {
    await assert.rejects(lireSyntheseConversion('sc', periode, maintenant), /Lecture des commandes indisponible/);
  } finally { failRead = false; }
});

/* Contre-audit Supply de 5de6ab8 : quatre mutations survivaient déjà sur la
   route. Le MCP lisant aussi cette synthèse, elles sont fermées par des tests. */
const avecEnv = async (valeurs, f) => {
  const avant = {};
  for (const k of Object.keys(valeurs)) { avant[k] = process.env[k]; if (valeurs[k] == null) delete process.env[k]; else process.env[k] = valeurs[k]; }
  try { return await f(); } finally {
    for (const k of Object.keys(avant)) { if (avant[k] == null) delete process.env[k]; else process.env[k] = avant[k]; }
  }
};

test('lecture partagée : aucune mesure d’expérience hors recette, même avec les offres de recette allumées', async () => {
  const maintenant = new Date('2026-12-07T12:00:00Z');
  const periode = lirePeriodeSynthese(new URLSearchParams(), maintenant);
  donneesCohorte = [{ cart_id: 'p1', cart_created_at: '2026-11-20T10:00:00Z' }];
  try {
    for (const env of [
      { CONVERSION_RECIPE_MODE: null, CONVERSION_OFFRES_RECETTE: '1' },
      { CONVERSION_RECIPE_MODE: '1', CONVERSION_OFFRES_RECETTE: null },
      { CONVERSION_RECIPE_MODE: '0', CONVERSION_OFFRES_RECETTE: '1' },
    ]) {
      const r = await avecEnv(env, () => lireSyntheseConversion('sc', periode, maintenant));
      assert.equal('experience' in r, false, JSON.stringify(env));
      assert.notEqual(r.cohorte, null);
    }
  } finally { donneesCohorte = []; }
});

test('lecture partagée : fonction de cohorte absente → null ; toute autre panne → erreur, jamais null', async () => {
  const maintenant = new Date('2026-12-07T12:00:00Z');
  const periode = lirePeriodeSynthese(new URLSearchParams(), maintenant);
  try {
    for (const code of ['PGRST202', '42883']) {
      erreurCohorte = { code, message: 'absente' };
      const r = await lireSyntheseConversion('sc', periode, maintenant);
      assert.equal(r.cohorte, null, code);
    }
    for (const erreur of [{ code: 'XX000', message: 'panne' }, { code: '57014', message: 'délai' }, { message: 'sans code' }]) {
      erreurCohorte = erreur;
      await assert.rejects(lireSyntheseConversion('sc', periode, maintenant), /Lecture des paniers indisponible/, JSON.stringify(erreur));
    }
  } finally { erreurCohorte = null; }
});

test('lecture partagée : devise par défaut de la cohorte (sans vente) en EUR pour sc seulement', async () => {
  const maintenant = new Date('2026-12-07T12:00:00Z');
  const periode = lirePeriodeSynthese(new URLSearchParams(), maintenant);
  donneesCohorte = [{ cart_id: 'p1', cart_created_at: '2026-11-20T10:00:00Z' }];
  try {
    assert.equal((await lireSyntheseConversion('sc', periode, maintenant)).cohorte.contribution.devise, 'EUR');
    assert.equal((await lireSyntheseConversion('fc', periode, maintenant)).cohorte.contribution.devise, null);
  } finally { donneesCohorte = []; }
});

test('une seule lecture des statistiques : la route ne lit plus la base elle-même', () => {
  const route = fs.readFileSync(path.join(root, 'app/api/admin/conversion-intelligence/route.ts'), 'utf8');
  assert.doesNotMatch(route, /supabaseAdmin|conversion_lire_cohorte|from\('orders'\)/);
  const lecteurs = [];
  const parcourir = (dossier) => {
    for (const e of fs.readdirSync(dossier, { withFileTypes: true })) {
      const p = path.join(dossier, e.name);
      if (e.isDirectory()) parcourir(p);
      else if (/\.tsx?$/.test(e.name) && fs.readFileSync(p, 'utf8').includes('conversion_lire_cohorte')) lecteurs.push(path.relative(root, p).replace(/\\/g, '/'));
    }
  };
  parcourir(root);
  assert.deepEqual(lecteurs, ['lib/conversion/synthese-lecture.ts']);
});

test('une panne de lecture et une période trop volumineuse ne publient aucun total trompeur', async () => {
  failRead = true;
  try {
    const r = await GET(req());
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { code: 'CONVERSION_INTELLIGENCE_UNAVAILABLE' });
  } finally { failRead = false; }

  data = Array.from({ length: 10_001 }, () => commande({ status: 'pending' }));
  reads = [];
  const r = await GET(req());
  assert.equal(r.status, 422);
  assert.deepEqual(await r.json(), { code: 'PERIOD_TOO_LARGE' });
  assert.deepEqual(reads.at(-1).range, [10_000, 10_000]);
});
