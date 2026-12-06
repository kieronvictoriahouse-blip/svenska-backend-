const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { chargerTs } = require('./growth/charger-ts.cjs');

/* Connecteurs Google de la Growth Machine (G01), sans réseau : chaque
   appel HTTP passe par une doublure de fetch, la base par une doublure
   de supabase-js. Clés, comptes et réponses sont fictifs. */

const API = chargerTs('src/lib/growth/connecteurs/google-api.ts');
const AUTH = chargerTs('src/lib/growth/connecteurs/google-auth.ts');
const GSC = chargerTs('src/lib/growth/connecteurs/gsc.ts');
const MERCHANT = chargerTs('src/lib/growth/connecteurs/merchant.ts');
const GA4 = chargerTs('src/lib/growth/connecteurs/ga4.ts');
const { GOOGLE } = API;

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const SA = { type: 'service_account', client_email: 'robot@projet-fictif.iam.gserviceaccount.com', private_key: privateKey, private_key_id: 'cle-fictive-1' };
const SITE = 'https://www.exemple.fr/';
const ENV = { GOOGLE_SA_JSON: JSON.stringify(SA), GSC_SITE_URL: SITE, MERCHANT_ACCOUNT_ID: '123456', GA4_PROPERTY_ID: '987654' };
const MAINTENANT = new Date('2026-12-06T08:00:00Z');
const SANS_LIMITE = Number.MAX_SAFE_INTEGER;

/* ─── Doublures ─────────────────────────────────────────────────── */

const reponse = (corps, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof corps === 'string' ? corps : JSON.stringify(corps)),
});

function fauxFetch(gestionnaire) {
  const appels = [];
  const f = async (url, init = {}) => {
    let corps;
    try { corps = init.body ? JSON.parse(init.body) : undefined; } catch { corps = undefined; }
    const appel = { url, methode: init.method || 'GET', entetes: init.headers || {}, corps, brut: init.body };
    appels.push(appel);
    const r = await gestionnaire(appel, appels);
    if (!r) throw new Error('Appel inattendu : ' + url);
    return r;
  };
  f.appels = appels;
  return f;
}

function fausseBase() {
  const tables = {};
  const journal = [];
  const correspond = (l, filtres) => filtres.every(([c, op, v]) =>
    op === '=' ? l[c] === v : op === '>=' ? l[c] >= v : op === '<=' ? l[c] <= v : op === '<' ? l[c] < v
      : op === 'is' ? (l[c] ?? null) === v : op === 'in' ? v.includes(l[c]) : true);
  function executer(e) {
    journal.push(e);
    const lignes = (tables[e.table] ||= []);
    if (e.op === 'select') {
      let r = lignes.filter(l => correspond(l, e.filtres));
      for (const [c, asc] of [...e.ordres].reverse()) r.sort((a, b) => (a[c] < b[c] ? -1 : a[c] > b[c] ? 1 : 0) * (asc ? 1 : -1));
      if (e.plage) r = r.slice(e.plage[0], e.plage[1] + 1);
      if (e.limite != null) r = r.slice(0, e.limite);
      return { data: e.single ? r[0] ?? null : r, error: null };
    }
    if (e.op === 'delete') {
      tables[e.table] = lignes.filter(l => !correspond(l, e.filtres));
      return { data: null, error: null };
    }
    if (e.op === 'upsert') {
      const cols = e.options.onConflict.split(',');
      for (const p of [].concat(e.payload)) {
        const i = lignes.findIndex(l => cols.every(c => l[c] === p[c]));
        if (i >= 0) lignes[i] = { ...lignes[i], ...p }; else lignes.push({ ...p });
      }
      return { data: null, error: null };
    }
    if (e.op === 'insert') {
      for (const p of [].concat(e.payload)) lignes.push({ id: `id-${lignes.length}`, ...p });
      return { data: e.single ? { id: `id-${lignes.length - 1}` } : null, error: null };
    }
    for (const l of lignes) if (correspond(l, e.filtres)) Object.assign(l, e.payload);
    return { data: null, error: null };
  }
  function from(table) {
    const e = { table, op: 'select', filtres: [], ordres: [], limite: null, plage: null };
    const b = {
      select() { return b; },
      insert(p) { e.op = 'insert'; e.payload = p; return b; },
      upsert(p, o) { e.op = 'upsert'; e.payload = p; e.options = o; return b; },
      update(p) { e.op = 'update'; e.payload = p; return b; },
      delete() { e.op = 'delete'; return b; },
      eq(c, v) { e.filtres.push([c, '=', v]); return b; },
      gte(c, v) { e.filtres.push([c, '>=', v]); return b; },
      lte(c, v) { e.filtres.push([c, '<=', v]); return b; },
      lt(c, v) { e.filtres.push([c, '<', v]); return b; },
      is(c, v) { e.filtres.push([c, 'is', v]); return b; },
      in(c, v) { e.filtres.push([c, 'in', v]); return b; },
      order(c, o) { e.ordres.push([c, o?.ascending !== false]); return b; },
      limit(n) { e.limite = n; return b; },
      range(a, z) { e.plage = [a, z]; return b; },
      single() { e.single = true; return b; },
      then(ok, ko) { return Promise.resolve().then(() => executer(e)).then(ok, ko); },
    };
    return b;
  }
  return {
    tables, journal,
    vider() { for (const k of Object.keys(tables)) delete tables[k]; journal.length = 0; },
    supabaseAdmin: { schema: () => ({ from, rpc: async () => ({ data: true, error: null }) }) },
  };
}

const BASE = fausseBase();
const chargerSources = () => chargerTs('src/lib/growth/jobs/sources-google.ts', { '@/lib/supabase': BASE });
const SOURCES = chargerSources();

const ctx = (sur = {}) => ({ boutique: 'sc', maintenant: MAINTENANT, echeance: SANS_LIMITE, cursor: null, simulation: true, ...sur });
const statut = source => (BASE.tables.source_status || []).find(s => s.source === source);
const sansAttente = async () => {};

/* Réponses Google fictives, selon l'URL et le corps. */
function googleFictif(sur = {}) {
  return async appel => {
    if (sur[appel.url]) return sur[appel.url](appel);
    if (appel.url.includes('/searchAnalytics/query')) {
      const { startDate, dimensions } = appel.corps;
      const page = SITE + 'produit/kanelbulle';
      return reponse({
        rows: dimensions.includes('query')
          ? [{ keys: [startDate, page, 'brioche suedoise', 'fra', 'MOBILE'], clicks: 1, impressions: 10, position: 2 }]
          : [{ keys: [startDate, page, 'fra', 'MOBILE'], clicks: 2, impressions: 15, position: 2.5 }],
      });
    }
    if (appel.url.includes('merchantapi.googleapis.com/products/')) {
      return reponse({ products: [produitV1('SKU-1', ['FR'], [])] });
    }
    if (appel.url.includes('reports:search')) {
      const du = /BETWEEN '(\d{4})-(\d{2})-(\d{2})'/.exec(appel.corps.query);
      return reponse({ results: [{ productPerformanceView: { date: { year: +du[1], month: +du[2], day: +du[3] }, offerId: 'SKU-1', marketingMethod: 'ORGANIC', clicks: '3', impressions: '40' } }] });
    }
    if (appel.url.includes(':runReport')) {
      const debut = appel.corps.dateRanges[0].startDate.replace(/-/g, '');
      return reponse({
        dimensionHeaders: [{ name: 'date' }, { name: 'sessionDefaultChannelGroup' }, { name: 'sessionSource' }, { name: 'sessionMedium' }, { name: 'sessionCampaignName' }, { name: 'landingPage' }],
        metricHeaders: [{ name: 'sessions' }, { name: 'engagedSessions' }, { name: 'keyEvents' }, { name: 'purchaseRevenue' }],
        rows: [{ dimensionValues: [{ value: debut }, { value: 'Organic Search' }, { value: 'google' }, { value: 'organic' }, { value: '(organic)' }, { value: '/' }], metricValues: [{ value: '5' }, { value: '3' }, { value: '1' }, { value: '12.5' }] }],
        rowCount: 1,
      });
    }
    return null;
  };
}

function produitV1(offre, approuves, refuses, problemes = []) {
  return {
    name: `accounts/123456/products/fr~FR~${offre}`, offerId: offre, contentLanguage: 'fr', feedLabel: 'FR',
    productAttributes: { title: `Produit ${offre}`, price: { amountMicros: '4900000', currencyCode: 'EUR' }, availability: 'IN_STOCK' },
    productStatus: {
      destinationStatuses: [
        { reportingContext: 'FREE_LISTINGS', approvedCountries: approuves },
        { reportingContext: 'SHOPPING_ADS', disapprovedCountries: refuses },
      ],
      itemLevelIssues: problemes,
    },
  };
}

/* ═══ Authentification ═════════════════════════════════════════════ */

test('JWT du compte de service : RS256, signature vérifiable avec la clé publique', () => {
  const compte = AUTH.lireCompteService({ GOOGLE_SA_JSON: JSON.stringify(SA) });
  const jwt = AUTH.construireJwt(compte, [GOOGLE.portees.gsc, GOOGLE.portees.ga4], 1_800_000_000);
  const [h, p, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'RS256', typ: 'JWT', kid: 'cle-fictive-1' });
  assert.deepEqual(JSON.parse(Buffer.from(p, 'base64url')), {
    iss: SA.client_email,
    scope: 'https://www.googleapis.com/auth/webmasters.readonly https://www.googleapis.com/auth/analytics.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat: 1_800_000_000,
    exp: 1_800_003_600,
  });
  assert.equal(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, 'base64url')), true);
  const falsifie = Buffer.from(JSON.stringify({ iss: 'autre@exemple.fr' })).toString('base64url');
  assert.equal(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${falsifie}`), publicKey, Buffer.from(s, 'base64url')), false);
});

test('identifiants : JSON brut ou base64, « \\n » littéraux, absence typée, contenu illisible', () => {
  const b64 = Buffer.from(JSON.stringify(SA)).toString('base64');
  assert.equal(AUTH.lireCompteService({ GOOGLE_SA_JSON: b64 }).client_email, SA.client_email);
  const echappe = JSON.stringify({ ...SA, private_key: privateKey.replace(/\n/g, '\\n') });
  assert.equal(AUTH.lireCompteService({ GOOGLE_SA_JSON: echappe }).private_key, privateKey);

  assert.throws(() => AUTH.lireCompteService({}), e => e.name === 'SourceNonConfiguree' && e.nonConfiguree === true && /GOOGLE_SA_JSON/.test(e.manquants[0]));
  assert.throws(() => AUTH.lireCompteService({ GOOGLE_SA_JSON: '   ' }), { name: 'SourceNonConfiguree' });
  assert.throws(() => AUTH.lireCompteService({ GOOGLE_SA_JSON: 'pas du json' }), { name: 'ErreurConfiguration' });
  assert.throws(() => AUTH.lireCompteService({ GOOGLE_SA_JSON: JSON.stringify({ client_email: 'x@y' }) }), { name: 'ErreurConfiguration' });
  assert.throws(() => AUTH.lireCompteService({ GOOGLE_SA_JSON: JSON.stringify({ ...SA, type: 'authorized_user' }) }), { name: 'ErreurConfiguration' });
  const casse = AUTH.lireCompteService({ GOOGLE_SA_JSON: JSON.stringify({ ...SA, private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n' }) });
  assert.throws(() => AUTH.construireJwt(casse, [GOOGLE.portees.gsc], 1), e => e.name === 'ErreurConfiguration' && !e.message.includes('abc'));
});

test('jeton : échange du JWT, cache jusqu’à 5 minutes avant expiration, portées en lecture seule', async () => {
  AUTH.viderCacheJetons();
  let n = 0;
  const f = fauxFetch(async () => reponse({ access_token: `jeton-fictif-${++n}`, expires_in: 3600, token_type: 'Bearer' }));
  let horloge = 1_800_000_000_000;
  const opts = { fetch: f, env: ENV, maintenant: () => horloge };

  assert.equal(await AUTH.jetonAcces([GOOGLE.portees.gsc], opts), 'jeton-fictif-1');
  const a = f.appels[0];
  assert.equal(a.url, 'https://oauth2.googleapis.com/token');
  assert.equal(a.methode, 'POST');
  assert.equal(a.entetes['content-type'], 'application/x-www-form-urlencoded');
  const form = new URLSearchParams(a.brut);
  assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  const [h, p, s] = form.get('assertion').split('.');
  assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, 'base64url')));

  horloge += 3000 * 1000; // 50 min : encore valable
  assert.equal(await AUTH.jetonAcces([GOOGLE.portees.gsc], opts), 'jeton-fictif-1');
  assert.equal(f.appels.length, 1);

  horloge += 400 * 1000; // moins de 5 min avant l'expiration : renouvelé
  assert.equal(await AUTH.jetonAcces([GOOGLE.portees.gsc], opts), 'jeton-fictif-2');
  assert.equal(await AUTH.jetonAcces([GOOGLE.portees.merchant], opts), 'jeton-fictif-3', 'une autre portée a son propre jeton');
  assert.equal(f.appels.length, 3);

  await assert.rejects(AUTH.jetonAcces(['https://www.googleapis.com/auth/webmasters'], opts), e => e.name === 'ErreurConfiguration' && /lecture seule/.test(e.message));
  await assert.rejects(AUTH.jetonAcces(['https://www.googleapis.com/auth/analytics.edit'], opts), { name: 'ErreurConfiguration' });
  assert.equal(f.appels.length, 3, 'aucune portée d’écriture n’est demandée à Google');
});

test('jeton : refus OAuth typé, sans fuite de la clé ; variable absente = non configuré', async () => {
  AUTH.viderCacheJetons();
  const f = fauxFetch(async () => reponse({ error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }, 400));
  await assert.rejects(AUTH.jetonAcces([GOOGLE.portees.gsc], { fetch: f, env: ENV }), e => {
    assert.equal(e.name, 'ErreurApiGoogle');
    assert.equal(e.statut, 400);
    assert.equal(e.etat, 'invalid_grant');
    assert.match(e.message, /Invalid JWT Signature/);
    assert.ok(!e.message.includes('PRIVATE KEY'));
    return true;
  });
  const sansReseau = fauxFetch(async () => { throw new Error('ECONNRESET'); });
  await assert.rejects(AUTH.jetonAcces([GOOGLE.portees.gsc], { fetch: sansReseau, env: ENV }), e => e.name === 'ErreurApiGoogle' && e.statut === 0);
  const jamais = fauxFetch(async () => null);
  await assert.rejects(AUTH.jetonAcces([GOOGLE.portees.gsc], { fetch: jamais, env: {} }), { name: 'SourceNonConfiguree' });
  assert.equal(jamais.appels.length, 0);
});

const FED = {
  GCP_PROJECT_NUMBER: '123456789012',
  GCP_WORKLOAD_IDENTITY_POOL_ID: 'vercel',
  GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID: 'vercel',
  GCP_SERVICE_ACCOUNT_EMAIL: 'growth-lecture@projet-fictif.iam.gserviceaccount.com',
};

test('fédération sans clé : OIDC Vercel → STS → emprunt d’identité, portées en lecture, cache', async () => {
  AUTH.viderCacheJetons();
  let n = 0;
  const f = fauxFetch(async a => {
    if (a.url === 'https://sts.googleapis.com/v1/token') return reponse({ access_token: 'federe-' + (++n), token_type: 'Bearer', expires_in: 3600 });
    if (a.url.startsWith('https://iamcredentials.googleapis.com/')) return reponse({ accessToken: 'sa-' + n, expireTime: new Date(1_800_003_600_000).toISOString() });
    return null;
  });
  let horloge = 1_800_000_000_000;
  const opts = { fetch: f, env: { ...FED, GOOGLE_SA_JSON: ENV.GOOGLE_SA_JSON }, maintenant: () => horloge, jetonOidc: () => 'jwt-vercel-fictif' };

  assert.equal(await AUTH.jetonAcces([GOOGLE.portees.gsc], opts), 'sa-1', 'la fédération passe avant la clé');
  const [sts, iam] = f.appels;
  const form = new URLSearchParams(sts.brut);
  assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:token-exchange');
  assert.equal(form.get('audience'), '//iam.googleapis.com/projects/123456789012/locations/global/workloadIdentityPools/vercel/providers/vercel');
  assert.equal(form.get('subject_token'), 'jwt-vercel-fictif');
  assert.equal(form.get('subject_token_type'), 'urn:ietf:params:oauth:token-type:jwt');
  assert.equal(iam.url, 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/growth-lecture%40projet-fictif.iam.gserviceaccount.com:generateAccessToken');
  assert.equal(iam.entetes.authorization, 'Bearer federe-1');
  assert.deepEqual(iam.corps, { scope: [GOOGLE.portees.gsc], lifetime: '3600s' });

  horloge += 50 * 60 * 1000;
  assert.equal(await AUTH.jetonAcces([GOOGLE.portees.gsc], opts), 'sa-1', 'encore valable : pas de nouvel échange');
  assert.equal(f.appels.length, 2);
  await assert.rejects(AUTH.jetonAcces(['https://www.googleapis.com/auth/webmasters'], opts), /lecture seule/);
});

test('fédération : configuration partielle refusée, jeton OIDC absent expliqué, identité détectée', async () => {
  AUTH.viderCacheJetons();
  const jamais = fauxFetch(async () => null);
  await assert.rejects(AUTH.jetonAcces([GOOGLE.portees.gsc], { fetch: jamais, env: { GCP_PROJECT_NUMBER: '1' } }),
    e => e.name === 'ErreurConfiguration' && /GCP_SERVICE_ACCOUNT_EMAIL/.test(e.message));
  await assert.rejects(AUTH.jetonAcces([GOOGLE.portees.gsc], { fetch: jamais, env: FED, jetonOidc: () => null }),
    e => e.name === 'ErreurConfiguration' && /OIDC/.test(e.message));
  assert.equal(jamais.appels.length, 0);
  assert.equal(AUTH.identiteGoogleConfiguree(FED), true);
  assert.equal(AUTH.identiteGoogleConfiguree({ GOOGLE_SA_JSON: '{}' }), true);
  assert.equal(AUTH.identiteGoogleConfiguree({}), false);
  // Le jeton OIDC est lu dans l'en-tête de la requête Vercel en cours, puis dans l'environnement.
  const cle = Symbol.for('@vercel/request-context');
  globalThis[cle] = { get: () => ({ headers: { 'x-vercel-oidc-token': 'depuis-en-tete' } }) };
  try { assert.equal(AUTH.jetonOidcVercel({ VERCEL_OIDC_TOKEN: 'depuis-env' }), 'depuis-en-tete'); }
  finally { delete globalThis[cle]; }
  assert.equal(AUTH.jetonOidcVercel({ VERCEL_OIDC_TOKEN: 'depuis-env' }), 'depuis-env');
  assert.equal(AUTH.jetonOidcVercel({}), null);
});

/* ═══ Outils communs ═══════════════════════════════════════════════ */

test('dates : tranches, historique de 16 mois, bornes', () => {
  assert.deepEqual(API.decouper('2026-01-01', '2026-01-20', 7), [
    { du: '2026-01-01', au: '2026-01-07' }, { du: '2026-01-08', au: '2026-01-14' }, { du: '2026-01-15', au: '2026-01-20' },
  ]);
  assert.deepEqual(API.decouper('2026-01-05', '2026-01-05', 30), [{ du: '2026-01-05', au: '2026-01-05' }]);
  assert.deepEqual(API.decouper('2026-01-06', '2026-01-05', 7), []);
  assert.deepEqual(API.decouper('n’importe', '2026-01-05', 7), []);
  assert.equal(API.moisAvant('2026-12-04', 16), '2025-08-04');
  assert.equal(API.moisAvant('2026-03-31', 1), '2026-02-28');
  assert.equal(API.decaler('2026-03-01', -1), '2026-02-28');
});

test('appel Google : reprise sur 429 et 5xx, erreur 4xx immédiate et typée', async () => {
  const pauses = [];
  const attendre = async ms => { pauses.push(ms); };
  let n = 0;
  const f = fauxFetch(async () => (++n < 3 ? reponse({ error: { code: 429, message: 'Quota', status: 'RESOURCE_EXHAUSTED' } }, 429) : reponse({ ok: 1 })));
  assert.deepEqual(await API.appelerGoogle({ fetch: f, token: 't', attendre }, 'test', 'https://exemple.test/a'), { ok: 1 });
  assert.deepEqual(pauses, [1000, 2000]);
  assert.equal(f.appels[0].entetes.authorization, 'Bearer t');

  const interdit = fauxFetch(async () => reponse({ error: { code: 403, message: 'User does not have sufficient permission', status: 'PERMISSION_DENIED' } }, 403));
  await assert.rejects(API.appelerGoogle({ fetch: interdit, token: 't', attendre }, 'gsc', 'https://exemple.test/b'), e =>
    e.name === 'ErreurApiGoogle' && e.statut === 403 && e.etat === 'PERMISSION_DENIED' && /sufficient permission/.test(e.message));
  assert.equal(interdit.appels.length, 1);

  const panne = fauxFetch(async () => reponse('Service Unavailable', 503));
  await assert.rejects(API.appelerGoogle({ fetch: panne, token: 't', attendre }, 'ga4', 'https://exemple.test/c'), e => e.statut === 503);
  assert.equal(panne.appels.length, 3);
});

/* ═══ Search Console ═══════════════════════════════════════════════ */

test('GSC : propriété encodée dans le chemin (préfixe d’URL et domaine)', () => {
  assert.equal(GOOGLE.gsc.searchAnalytics('https://www.swedishcravings.fr/'),
    'https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fwww.swedishcravings.fr%2F/searchAnalytics/query');
  assert.equal(GOOGLE.gsc.searchAnalytics('sc-domain:exemple.fr'),
    'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexemple.fr/searchAnalytics/query');
});

test('GSC : corps de requête, pagination par startRow, requêtes anonymisées sous « (autres) »', async () => {
  const A = SITE + 'a';
  const B = SITE + 'b';
  const detail = [
    { keys: ['2026-11-01', A, 'q1', 'fra', 'MOBILE'], clicks: 3, impressions: 30, position: 2 },
    { keys: ['2026-11-01', A, 'q2', 'fra', 'MOBILE'], clicks: 1, impressions: 10, position: 4 },
    { keys: ['2026-11-01', B, 'q3', 'fra', 'DESKTOP'], clicks: 1, impressions: 5, position: 1.5 },
  ];
  const totaux = [
    { keys: ['2026-11-01', A, 'fra', 'MOBILE'], clicks: 6, impressions: 60, position: 3 },
    { keys: ['2026-11-01', B, 'fra', 'DESKTOP'], clicks: 1, impressions: 5, position: 1.5 },
  ];
  const f = fauxFetch(async a => {
    const source = a.corps.dimensions.includes('query') ? detail : totaux;
    return reponse({ rows: source.slice(a.corps.startRow, a.corps.startRow + a.corps.rowLimit), responseAggregationType: 'byPage' });
  });
  const lignes = await GSC.lireJours({ fetch: f, token: 't' }, SITE, '2026-11-01', '2026-11-07', { lignesParPage: 2 });

  assert.equal(f.appels.length, 4, 'détail sur 2 pages, totaux sur 2 pages');
  assert.ok(f.appels.every(a => a.url === 'https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fwww.exemple.fr%2F/searchAnalytics/query' && a.methode === 'POST'));
  assert.deepEqual(f.appels[0].corps, {
    startDate: '2026-11-01', endDate: '2026-11-07', dimensions: ['date', 'page', 'query', 'country', 'device'],
    type: 'web', dataState: 'final', aggregationType: 'auto', rowLimit: 2, startRow: 0,
  });
  assert.equal(f.appels[1].corps.startRow, 2);
  assert.deepEqual(f.appels[2].corps.dimensions, ['date', 'page', 'country', 'device']);

  assert.equal(lignes.length, 4);
  assert.deepEqual(lignes.find(l => l.query === 'q1'), { date: '2026-11-01', page: A, query: 'q1', country: 'fra', device: 'MOBILE', clicks: 3, impressions: 30, position: 2 });
  const autres = lignes.filter(l => l.query === GSC.REQUETE_AUTRES);
  assert.deepEqual(autres, [{ date: '2026-11-01', page: A, query: '(autres)', country: 'fra', device: 'MOBILE', clicks: 2, impressions: 20, position: 4 }]);
  // Les totaux par page restent ceux de l'interface.
  const parPage = p => lignes.filter(l => l.page === p).reduce((s, l) => s + l.clicks, 0);
  assert.equal(parPage(A), 6);
  assert.equal(parPage(B), 1);
});

test('GSC : inspection d’URL, sitemaps de la propriété seulement, sans jeton vers le site', async () => {
  const f = fauxFetch(async a => {
    if (a.url === GOOGLE.gsc.inspection) {
      return reponse({ inspectionResult: { indexStatusResult: {
        verdict: 'PASS', coverageState: 'Submitted and indexed', indexingState: 'INDEXING_ALLOWED', robotsTxtState: 'ALLOWED',
        pageFetchState: 'SUCCESSFUL', lastCrawlTime: '2026-11-30T10:00:00Z', googleCanonical: SITE + 'a', userCanonical: SITE + 'a', crawledAs: 'MOBILE',
      } } });
    }
    if (a.url === GOOGLE.gsc.sitemaps(SITE)) {
      return reponse({ sitemap: [{ path: SITE + 'sitemap.xml' }, { path: 'https://ailleurs.test/sitemap.xml' }] });
    }
    if (a.url === SITE + 'sitemap.xml') {
      return reponse(`<?xml version="1.0"?><sitemapindex><sitemap><loc>${SITE}sitemap-produits.xml</loc></sitemap><sitemap><loc>https://ailleurs.test/s.xml</loc></sitemap></sitemapindex>`);
    }
    if (a.url === SITE + 'sitemap-produits.xml') {
      return reponse(`<urlset><url><loc>${SITE}b</loc></url><url><loc> ${SITE}a?x=1&amp;y=2 </loc></url><url><loc>https://ailleurs.test/p</loc></url><url><loc>${SITE}b</loc></url></urlset>`);
    }
    return null;
  });
  const acces = { fetch: f, token: 'jeton-secret' };

  const r = await GSC.inspecterUrl(acces, SITE, SITE + 'a');
  assert.deepEqual(f.appels[0].corps, { inspectionUrl: SITE + 'a', siteUrl: SITE, languageCode: 'fr-FR' });
  assert.equal(f.appels[0].url, 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect');
  assert.deepEqual(r, {
    url: SITE + 'a', verdict: 'PASS', coverage_state: 'Submitted and indexed', indexing_state: 'INDEXING_ALLOWED', robots_txt_state: 'ALLOWED',
    page_fetch_state: 'SUCCESSFUL', last_crawl: '2026-11-30T10:00:00Z', google_canonical: SITE + 'a', user_canonical: SITE + 'a', crawled_as: 'MOBILE',
  });

  const sitemaps = await GSC.listerSitemaps(acces, SITE);
  assert.deepEqual(sitemaps, [SITE + 'sitemap.xml']);
  const urls = await GSC.urlsDesSitemaps(acces, SITE, sitemaps);
  assert.deepEqual(urls, [SITE + 'a?x=1&y=2', SITE + 'b']);
  assert.ok(!f.appels.some(a => a.url.includes('ailleurs.test')), 'aucun hôte hors propriété n’est lu');
  for (const a of f.appels.filter(x => x.url.endsWith('.xml'))) assert.equal(a.entetes.authorization, undefined, 'le jeton Google ne part pas vers le site');

  assert.ok(GSC.urlDansPropriete('https://shop.exemple.fr/x', 'sc-domain:exemple.fr'));
  assert.ok(!GSC.urlDansPropriete('https://exemple.fr.ailleurs.test/x', 'sc-domain:exemple.fr'));
  assert.ok(!GSC.urlDansPropriete('https://exemple.fr/x', SITE), 'préfixe d’URL : l’hôte exact compte');
});

/* ═══ Merchant ═════════════════════════════════════════════════════ */

test('Merchant : produits paginés, statut par destination pour la France, problèmes', async () => {
  const probleme = { code: 'missing_gtin', severity: 'DEMOTED', attribute: 'gtin', reportingContext: 'SHOPPING_ADS', description: 'GTIN manquant', applicableCountries: ['FR'], documentation: 'https://exemple.test/doc' };
  const f = fauxFetch(async a => {
    const u = new URL(a.url);
    if (!u.searchParams.get('pageToken')) return reponse({ products: [produitV1('SKU-1', ['FR'], ['FR'], [probleme])], nextPageToken: 'page-2' });
    return reponse({ products: [{
      name: 'accounts/123456/products/fr~FR~SKU-2', offerId: 'SKU-2', contentLanguage: 'fr', feedLabel: 'FR',
      attributes: { title: 'Ancien format' },
      productStatus: { destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', pendingCountries: ['FR'] }] },
    }] });
  });
  const produits = await MERCHANT.listerProduits({ fetch: f, token: 't' }, '123456');

  assert.equal(f.appels.length, 2);
  assert.equal(f.appels[0].url, 'https://merchantapi.googleapis.com/products/v1/accounts/123456/products?pageSize=1000');
  assert.equal(f.appels[0].methode, 'GET');
  assert.equal(new URL(f.appels[1].url).searchParams.get('pageToken'), 'page-2');
  assert.deepEqual(produits[0], {
    product_id: 'fr~FR~SKU-1', offer_id: 'SKU-1', content_language: 'fr', feed_label: 'FR', title: 'Produit SKU-1',
    price: 4.9, currency: 'EUR', availability: 'IN_STOCK',
    status_free_listings: 'approved', status_shopping_ads: 'disapproved',
    destination_statuses: produitV1('SKU-1', ['FR'], ['FR']).productStatus.destinationStatuses,
    issues: [{ code: 'missing_gtin', severity: 'DEMOTED', attribute: 'gtin', reportingContext: 'SHOPPING_ADS', description: 'GTIN manquant', detail: null, resolution: null, applicableCountries: ['FR'] }],
  });
  assert.equal(produits[1].title, 'Ancien format');
  assert.equal(produits[1].status_free_listings, 'pending');
  assert.equal(produits[1].status_shopping_ads, 'absent');
  assert.equal(MERCHANT.statutDestination([{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BE'] }], 'FREE_LISTINGS'), 'absent');
});

test('Merchant : rapport de performances (MCQL), pagination, programmes gratuit et annonces', async () => {
  const f = fauxFetch(async a => {
    if (!a.corps.pageToken) {
      return reponse({ results: [
        { productPerformanceView: { date: { year: 2026, month: 11, day: 2 }, offerId: 'SKU-1', marketingMethod: 'ORGANIC', clicks: '12', impressions: '340' } },
        { productPerformanceView: { date: { year: 2026, month: 11, day: 2 }, offerId: 'SKU-1', marketingMethod: 'ADS', clicks: '2', impressions: '50' } },
      ], nextPageToken: 'suite' });
    }
    return reponse({ results: [
      { productPerformanceView: { date: { year: 2026, month: 11, day: 2 }, offerId: 'SKU-1', marketingMethod: 'ORGANIC', clicks: '1', impressions: '10' } },
      { productPerformanceView: { date: { year: 2026, month: 11, day: 3 }, offerId: 'SKU-2', clicks: '0' } },
    ] });
  });
  const lignes = await MERCHANT.performance({ fetch: f, token: 't' }, '123456', '2026-11-01', '2026-11-30');

  assert.equal(f.appels[0].url, 'https://merchantapi.googleapis.com/reports/v1/accounts/123456/reports:search');
  assert.equal(f.appels[0].methode, 'POST');
  assert.deepEqual(f.appels[0].corps, {
    query: "SELECT date, offer_id, marketing_method, clicks, impressions FROM product_performance_view WHERE date BETWEEN '2026-11-01' AND '2026-11-30'",
    pageSize: 10000,
  });
  assert.equal(f.appels[1].corps.pageToken, 'suite');
  assert.deepEqual(lignes, [
    { date: '2026-11-02', offer_id: 'SKU-1', program: 'free', clicks: 13, impressions: 350 },
    { date: '2026-11-02', offer_id: 'SKU-1', program: 'ads', clicks: 2, impressions: 50 },
    { date: '2026-11-03', offer_id: 'SKU-2', program: 'autre', clicks: 0, impressions: 0 },
  ]);
  assert.throws(() => MERCHANT.requetePerformance("2026-11-01' OR '1'='1", '2026-11-30'), { name: 'ErreurConfiguration' });
});

/* ═══ GA4 ══════════════════════════════════════════════════════════ */

test('GA4 : corps runReport, pagination par offset, lecture des lignes et des métadonnées', async () => {
  const ligne = (date, page, sessions) => ({
    dimensionValues: [{ value: date }, { value: 'Organic Search' }, { value: 'google' }, { value: 'organic' }, { value: '(organic)' }, { value: page }],
    metricValues: [{ value: String(sessions) }, { value: '2' }, { value: '1' }, { value: '19.9' }],
  });
  const toutes = [ligne('20261101', '/', 5), ligne('20261101', '/boutique', 3), ligne('20261102', '/', 4)];
  const f = fauxFetch(async a => reponse({
    dimensionHeaders: GA4.DIMENSIONS_GA4.map(name => ({ name })),
    metricHeaders: GA4.METRIQUES_GA4.map(name => ({ name, type: 'TYPE_INTEGER' })),
    rows: toutes.slice(Number(a.corps.offset), Number(a.corps.offset) + Number(a.corps.limit)),
    rowCount: toutes.length,
    metadata: { dataLossFromOtherRow: a.corps.offset === '2', currencyCode: 'EUR', timeZone: 'Europe/Paris' },
    propertyQuota: { tokensPerDay: { consumed: 10, remaining: 199_990 } },
  }));
  const r = await GA4.rapportQuotidien({ fetch: f, token: 't' }, '987654', '2026-11-01', '2026-11-30', { lignesParPage: 2 });

  assert.equal(f.appels.length, 2);
  assert.equal(f.appels[0].url, 'https://analyticsdata.googleapis.com/v1beta/properties/987654:runReport');
  assert.deepEqual(f.appels[0].corps, {
    dateRanges: [{ startDate: '2026-11-01', endDate: '2026-11-30' }],
    dimensions: [{ name: 'date' }, { name: 'sessionDefaultChannelGroup' }, { name: 'sessionSource' }, { name: 'sessionMedium' }, { name: 'sessionCampaignName' }, { name: 'landingPage' }],
    metrics: [{ name: 'sessions' }, { name: 'engagedSessions' }, { name: 'keyEvents' }, { name: 'purchaseRevenue' }],
    limit: '2', offset: '0', keepEmptyRows: false, returnPropertyQuota: true,
  });
  assert.equal(f.appels[1].corps.offset, '2');
  assert.equal(r.lignes.length, 3);
  assert.deepEqual(r.lignes[0], {
    date: '2026-11-01', channel_group: 'Organic Search', source: 'google', medium: 'organic', campaign: '(organic)', landing_page: '/',
    sessions: 5, engaged_sessions: 2, key_events: 1, purchase_revenue: 19.9,
  });
  assert.equal(r.perteAutres, true);
  assert.equal(r.seuils, false);
  assert.equal(r.quotaJourRestant, 199_990);
});

/* ═══ Tâches de l'orchestrateur ════════════════════════════════════ */

test('registre : les quatre tâches sources sont enregistrées auprès de l’orchestrateur', () => {
  const { TACHES } = chargerTs('src/lib/growth/jobs/index.ts', { '@/lib/supabase': BASE });
  for (const code of ['sources.gsc', 'sources.merchant', 'sources.ga4', 'sources.gsc_index']) assert.equal(typeof TACHES[code], 'function', code);
  assert.deepEqual(Object.keys(SOURCES.TACHES_SOURCES).sort(), ['sources.ga4', 'sources.gsc', 'sources.gsc_index', 'sources.merchant']);
});

test('tâches : configuration absente → « ignoré », source non configurée, aucune alerte, aucun appel', async () => {
  BASE.vider();
  const f = fauxFetch(async () => null);
  const taches = SOURCES.creerTachesSources({ fetch: f, env: { GSC_SITE_URL: SITE } });
  for (const code of ['sources.gsc', 'sources.merchant', 'sources.ga4', 'sources.gsc_index']) {
    const r = await taches[code](ctx());
    assert.equal(r.statut, 'ignoré', code);
    assert.match(r.message, /GOOGLE_SA_JSON/);
  }
  assert.equal(f.appels.length, 0);
  for (const source of ['gsc', 'merchant', 'ga4']) {
    assert.equal(statut(source).configured, false, source);
    assert.match(statut(source).last_error, /Non configuré/);
  }
  assert.match(statut('merchant').last_error, /MERCHANT_ACCOUNT_ID/);
  assert.ok(!BASE.journal.some(e => e.table === 'alerts'), 'aucune alerte ouverte');
});

test('tâche GSC : premier passage = 16 mois en tranches de 7 jours, interruption puis reprise par curseur', async () => {
  BASE.vider();
  const f = fauxFetch(googleFictif());
  const taches = SOURCES.creerTachesSources({ fetch: f, env: ENV, jeton: async () => 'jeton-fictif', attendre: sansAttente });

  // Échéance déjà passée : une tranche (progrès garanti), puis la main est rendue.
  const r1 = await taches['sources.gsc'](ctx({ echeance: 0 }));
  assert.equal(r1.statut, 'partiel');
  assert.deepEqual(r1.cursor, { source: 'gsc', du: '2025-08-11', au: '2026-12-04' });
  assert.equal(f.appels.length, 2);
  assert.equal(f.appels[0].corps.startDate, '2025-08-04', '16 mois avant J−2');
  assert.equal(f.appels[0].corps.endDate, '2025-08-10');
  assert.equal(f.appels[0].entetes.authorization, 'Bearer jeton-fictif');
  assert.equal(BASE.tables.gsc_daily.length, 2, 'une ligne de détail et une ligne « (autres) »');
  assert.equal(BASE.tables.gsc_daily[0].boutique_id, 'sc');
  assert.equal(statut('gsc'), undefined, 'pas de succès tant que l’historique n’est pas complet');

  const r2 = await taches['sources.gsc'](ctx({ cursor: r1.cursor }));
  assert.equal(r2.statut, 'ok');
  const tranches = API.decouper('2025-08-11', '2026-12-04', 7).length;
  assert.equal(f.appels.length, 2 + 2 * tranches);
  assert.equal(r2.compteurs.tranches, tranches);
  assert.equal(f.appels.at(-1).corps.endDate, '2026-12-04');
  const s = statut('gsc');
  assert.equal(s.configured, true);
  assert.ok(s.last_success_at);
  assert.equal(s.coverage.du, '2025-08-04');
  assert.equal(s.coverage.au, API.decouper('2025-08-04', '2026-12-04', 7).at(-1).du, 'la doublure date chaque ligne du début de sa tranche');
  assert.match(s.coverage.mesure, /pas des sessions/);
  const upserts = BASE.journal.filter(e => e.table === 'gsc_daily' && e.op === 'upsert');
  assert.ok(upserts.every(e => e.options.onConflict === SOURCES.CONFLITS.gsc_daily));
});

test('tâche GSC : passage suivant = les 3 derniers jours relus et remplacés, plus les jours nouveaux', async () => {
  BASE.vider();
  const ancienne = { boutique_id: 'sc', date: '2026-11-20', page: SITE, query: 'q', country: 'fra', device: 'MOBILE', clicks: 9, impressions: 9, position: 1 };
  const perimee = { ...ancienne, date: '2026-11-30', query: 'disparue' };
  const derniere = { ...ancienne, date: '2026-12-01', query: 'derniere' };
  BASE.tables.gsc_daily = [ancienne, perimee, derniere];
  const f = fauxFetch(googleFictif());
  const taches = SOURCES.creerTachesSources({ fetch: f, env: ENV, jeton: async () => 'j', attendre: sansAttente });

  const r = await taches['sources.gsc'](ctx());
  assert.equal(r.statut, 'ok');
  assert.equal(f.appels.length, 2);
  assert.equal(f.appels[0].corps.startDate, '2026-11-29');
  assert.equal(f.appels[0].corps.endDate, '2026-12-04');
  const requetes = BASE.tables.gsc_daily.map(l => `${l.date}:${l.query}`).sort();
  assert.deepEqual(requetes, ['2026-11-20:q', '2026-11-29:(autres)', '2026-11-29:brioche suedoise']);
});

test('tâche GSC : erreur d’API notée sur la source puis levée ; site sans barre finale corrigé ; site invalide', async () => {
  BASE.vider();
  const refus = fauxFetch(async () => reponse({ error: { code: 403, message: 'User does not have sufficient permission for site', status: 'PERMISSION_DENIED' } }, 403));
  const taches = SOURCES.creerTachesSources({ fetch: refus, env: { ...ENV, GSC_SITE_URL: 'https://www.exemple.fr' }, jeton: async () => 'j', attendre: sansAttente });
  await assert.rejects(taches['sources.gsc'](ctx()), e => e.statut === 403);
  assert.equal(refus.appels[0].url, 'https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fwww.exemple.fr%2F/searchAnalytics/query');
  assert.equal(statut('gsc').configured, true, 'une erreur d’API garde la source configurée (alerte de fraîcheur possible)');
  assert.match(statut('gsc').last_error, /403/);
  assert.equal(statut('gsc').last_success_at, undefined);

  const panne = fauxFetch(async () => reponse('Backend Error', 500));
  const t2 = SOURCES.creerTachesSources({ fetch: panne, env: ENV, jeton: async () => 'j', attendre: sansAttente });
  await assert.rejects(t2['sources.gsc'](ctx()), e => e.statut === 500);
  assert.equal(panne.appels.length, 3, 'trois essais, puis abandon');

  const t3 = SOURCES.creerTachesSources({ fetch: fauxFetch(async () => null), env: { ...ENV, GSC_SITE_URL: 'exemple.fr' }, jeton: async () => 'j' });
  await assert.rejects(t3['sources.gsc'](ctx()), { name: 'ErreurConfiguration' });
  assert.match(statut('gsc').last_error, /GSC_SITE_URL/);

  const t4 = SOURCES.creerTachesSources({ fetch: fauxFetch(async () => null), env: { ...ENV, GOOGLE_SA_JSON: 'illisible' } });
  await assert.rejects(t4['sources.gsc'](ctx()), { name: 'ErreurConfiguration' });
  assert.equal(statut('gsc').configured, true, 'une clé illisible est une erreur, pas une absence');
});

test('tâche Merchant : instantané des produits, performances sur 90 jours, reprise sans relire les produits', async () => {
  BASE.vider();
  const f = fauxFetch(googleFictif());
  const taches = SOURCES.creerTachesSources({ fetch: f, env: { ...ENV, MERCHANT_ACCOUNT_ID: 'accounts/123456' }, jeton: async () => 'j', attendre: sansAttente });

  const r1 = await taches['sources.merchant'](ctx({ echeance: 0 }));
  assert.equal(r1.statut, 'partiel');
  assert.equal(f.appels.length, 1, 'produits lus, performances reportées');
  assert.equal(f.appels[0].url, 'https://merchantapi.googleapis.com/products/v1/accounts/123456/products?pageSize=1000');
  assert.deepEqual(BASE.tables.merchant_products.map(p => [p.snapshot_date, p.offer_id, p.status_free_listings]), [['2026-12-06', 'SKU-1', 'approved']]);
  assert.equal(r1.cursor.du, '2026-09-07');
  assert.equal(r1.cursor.au, '2026-12-05');
  assert.equal(r1.cursor.produits.total, 1);

  const r2 = await taches['sources.merchant'](ctx({ cursor: r1.cursor }));
  assert.equal(r2.statut, 'ok');
  const rapports = f.appels.filter(a => a.url.endsWith('reports:search'));
  assert.equal(rapports.length, 3, '90 jours en tranches de 30');
  assert.ok(!f.appels.slice(1).some(a => a.url.includes('/products/')), 'pas de relecture des produits à la reprise');
  assert.deepEqual(BASE.tables.merchant_perf_daily.map(l => l.date), ['2026-09-07', '2026-10-07', '2026-11-06']);
  assert.ok(BASE.tables.merchant_perf_daily.every(l => l.program === 'free' && l.clicks === 3));
  const s = statut('merchant');
  assert.equal(s.configured, true);
  assert.equal(s.coverage.produits.fiches_gratuites.approved, 1);
  assert.match(s.coverage.mesure, /pas des sessions/);
});

test('tâche GA4 : sessions par canal et page ; la couverture précise les visites consenties', async () => {
  BASE.vider();
  const f = fauxFetch(googleFictif());
  const taches = SOURCES.creerTachesSources({ fetch: f, env: { ...ENV, GA4_PROPERTY_ID: 'properties/987654' }, jeton: async () => 'j', attendre: sansAttente });
  BASE.tables.ga4_daily = [{ boutique_id: 'sc', date: '2026-12-01', channel_group: 'Direct', source: '(direct)', medium: '(none)', campaign: '(direct)', landing_page: '/', sessions: 1 }];

  const r = await taches['sources.ga4'](ctx());
  assert.equal(r.statut, 'ok');
  assert.equal(f.appels.length, 1);
  assert.equal(f.appels[0].url, 'https://analyticsdata.googleapis.com/v1beta/properties/987654:runReport');
  assert.deepEqual(f.appels[0].corps.dateRanges, [{ startDate: '2026-11-29', endDate: '2026-12-05' }]);
  assert.deepEqual(BASE.tables.ga4_daily.map(l => [l.date, l.channel_group, l.sessions]), [['2026-11-29', 'Organic Search', 5]]);
  const s = statut('ga4');
  assert.equal(s.coverage.consentement, 'visites consenties uniquement');
  assert.match(s.coverage.mesure, /accepté la mesure d’audience/);

  const mesure = SOURCES.creerTachesSources({ fetch: f, env: { ...ENV, GA4_PROPERTY_ID: 'G-ABCDE12345' }, jeton: async () => 'j' });
  await assert.rejects(mesure['sources.ga4'](ctx()), e => e.name === 'ErreurConfiguration' && /G-/.test(e.message));
});

test('tâche inspection : plafond quotidien, URL récentes sautées, reprise le lendemain', async () => {
  BASE.vider();
  const urls = ['a', 'b', 'c', 'd'].map(x => SITE + x);
  BASE.tables.gsc_page_index = [{ boutique_id: 'sc', url: SITE + 'c', checked_on: '2026-12-03', verdict: 'PASS' }];
  const f = fauxFetch(async a => {
    if (a.url === GOOGLE.gsc.sitemaps(SITE)) return reponse({ sitemap: [{ path: SITE + 'sitemap.xml' }] });
    if (a.url === SITE + 'sitemap.xml') return reponse(`<urlset>${urls.map(u => `<url><loc>${u}</loc></url>`).join('')}</urlset>`);
    if (a.url === GOOGLE.gsc.inspection) return reponse({ inspectionResult: { indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed' } } });
    return null;
  });
  const taches = SOURCES.creerTachesSources({ fetch: f, env: ENV, jeton: async () => 'j', attendre: sansAttente });
  const plafond = SOURCES.REGLAGES_SOURCES.inspectionsParJour;
  SOURCES.REGLAGES_SOURCES.inspectionsParJour = 2;
  try {
    const inspectees = () => f.appels.filter(a => a.url === GOOGLE.gsc.inspection).map(a => a.corps.inspectionUrl);

    const r1 = await taches['sources.gsc_index'](ctx());
    assert.equal(r1.statut, 'partiel');
    assert.deepEqual(inspectees(), [SITE + 'a', SITE + 'b']);
    assert.deepEqual(r1.compteurs, { urls: 4, sitemaps: 1, inspectees: 2, deja_vues: 1 });

    const r2 = await taches['sources.gsc_index'](ctx({ cursor: r1.cursor }));
    assert.equal(r2.statut, 'partiel', 'plafond du jour atteint');
    assert.equal(inspectees().length, 2);

    const demain = new Date(MAINTENANT.getTime() + 86_400_000);
    const r3 = await taches['sources.gsc_index'](ctx({ maintenant: demain, cursor: r2.cursor }));
    assert.equal(r3.statut, 'ok');
    assert.deepEqual(inspectees(), [SITE + 'a', SITE + 'b', SITE + 'd']);
    const lignes = BASE.tables.gsc_page_index.filter(l => l.checked_on >= '2026-12-06');
    assert.deepEqual(lignes.map(l => `${l.checked_on} ${l.url.slice(SITE.length)} ${l.verdict}`).sort(), ['2026-12-06 a PASS', '2026-12-06 b PASS', '2026-12-07 d PASS']);
    assert.ok(BASE.journal.filter(e => e.table === 'gsc_page_index' && e.op === 'upsert').every(e => e.options.onConflict === 'boutique_id,url,checked_on'));
  } finally {
    SOURCES.REGLAGES_SOURCES.inspectionsParJour = plafond;
  }
});

test('tâches avec le vrai échange OAuth : un seul jeton pour deux passages, envoyé en Bearer', async () => {
  BASE.vider();
  const S = chargerSources(); // cache de jetons neuf
  let echanges = 0;
  const f = fauxFetch(async (a, appels) => {
    if (a.url === GOOGLE.jeton) {
      echanges += 1;
      const assertion = new URLSearchParams(a.brut).get('assertion');
      const charge = JSON.parse(Buffer.from(assertion.split('.')[1], 'base64url'));
      assert.equal(charge.scope, GOOGLE.portees.gsc);
      return reponse({ access_token: 'jeton-oauth-fictif', expires_in: 3599 });
    }
    return googleFictif()(a, appels);
  });
  const taches = S.creerTachesSources({ fetch: f, env: ENV, attendre: sansAttente });
  BASE.tables.gsc_daily = [{ boutique_id: 'sc', date: '2026-12-02', page: SITE, query: 'q', country: 'fra', device: 'MOBILE', clicks: 1, impressions: 1, position: 1 }];
  assert.equal((await taches['sources.gsc'](ctx())).statut, 'ok');
  assert.equal((await taches['sources.gsc'](ctx())).statut, 'ok');
  assert.equal(echanges, 1);
  assert.ok(f.appels.filter(a => a.url !== GOOGLE.jeton).every(a => a.entetes.authorization === 'Bearer jeton-oauth-fictif'));
});
