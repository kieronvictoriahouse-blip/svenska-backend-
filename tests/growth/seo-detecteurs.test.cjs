const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./charger-ts.cjs');

/* Moteurs SEO et SHP : détecteurs purs, sur données fictives (aucune base, aucun réseau). */

const D = chargerTs('src/lib/growth/moteurs/seo/detecteurs.ts');
const {
  ctrAttendu, economie, valeurClics, agregerPages, problemeIndex, detecterSeo, detecterShp, reglagesSeo, REGLAGES_SEO_DEFAUT, urlPage,
} = D;

const SITE = 'https://www.example.com';
const id = (c) => `${c.repeat(8)}-0000-4000-8000-000000000001`;
const PRODUITS = [
  { id: id('a'), name_fr: 'Bonbon fictif A', is_active: true, stock: 10, track_stock: true, price: 5, cost_price: 3, image_url: 'a.jpg' },
  { id: id('b'), name_fr: 'Biscuit fictif B', is_active: true, stock: 5, track_stock: true, price: 10, cost_price: 6, image_url: 'b.jpg' },
  { id: id('c'), name_fr: 'Produit masqué C', is_active: false, stock: 0, track_stock: true, price: 4, cost_price: 2, image_url: 'c.jpg' },
  { id: id('d'), name_fr: 'Chocolat fictif D', is_active: true, stock: 3, track_stock: true, price: 8, cost_price: 4, image_url: 'd.jpg' },
  { id: id('e'), name_fr: 'Sans image E', is_active: true, stock: 3, track_stock: true, price: 4, cost_price: null, image_url: null },
];
const GA4 = [
  { channel_group: 'Organic Search', sessions: 60, purchase_revenue: 30 },
  { channel_group: 'Organic Search', sessions: 40, purchase_revenue: 20 },
  { channel_group: 'Organic Shopping', sessions: 10, purchase_revenue: 40 },
];
const R = REGLAGES_SEO_DEFAUT;
const ECO = economie(GA4, PRODUITS, R);
const JOUR = '2026-12-07';
const PERIODE = { du: '2026-11-08', au: '2026-12-05' };
const page = (chemin) => SITE + chemin;
const PAGE_A = page(`/produit/bonbon-fictif-a-${'a'.repeat(8)}`);
const PAGE_B = page(`/produit/biscuit-fictif-b-${'b'.repeat(8)}`);
const PAGE_C = page(`/produit/produit-masque-c-${'c'.repeat(8)}`);

test('taux de clic attendu : courbe, positions 11 à 20, au-delà nul', () => {
  assert.equal(ctrAttendu(1, R.ctrCourbe), 0.2);
  assert.equal(ctrAttendu(3.4, R.ctrCourbe), 0.08);
  assert.equal(ctrAttendu(15, R.ctrCourbe), 0.009);
  assert.equal(ctrAttendu(25, R.ctrCourbe), 0);
  assert.equal(ctrAttendu(null, R.ctrCourbe), 0);
});

test('économie : CA par session par canal (repli Organic Search sous 30 sessions), marge médiane', () => {
  assert.equal(ECO.caParSession['Organic Search'], 0.5);
  assert.equal(ECO.caParSession['Organic Shopping'], 0.5, '10 sessions Shopping : repli sur Organic Search');
  assert.equal(ECO.tauxMarge, 0.4, 'A 0,4 · B 0,4 · D 0,5 (C masqué, E sans coût exclus)');
  const v = valeurClics(10, 'Organic Search', ECO);
  assert.equal(v.eur, 6.43);
  assert.equal(v.signal.statut, 'estimée');
  const sans = valeurClics(10, 'Organic Search', economie([], PRODUITS, R));
  assert.equal(sans.eur, 0);
  assert.equal(sans.signal.statut, 'manquante');
  assert.deepEqual(sans.signal.manque, ['CA par session GA4 (Organic Search)']);
});

test('pages : requêtes de marque écartées, fragments regroupés, position pondérée', () => {
  const lignes = [
    { page: PAGE_A, query: 'bonbon suedois', clicks: 1, impressions: 300, position: 2 },
    { page: PAGE_A + '#avis', query: 'bonbon suede', clicks: 1, impressions: 100, position: 4 },
    { page: PAGE_A, query: 'swedish cravings bonbon', clicks: 50, impressions: 60, position: 1 },
  ];
  const [a] = agregerPages(lignes, ['swedish cravings'], R.ctrCourbe);
  assert.equal(a.page, PAGE_A);
  assert.equal(a.impressions, 400);
  assert.equal(a.clics, 2);
  assert.equal(a.position, 2.5);
  assert.equal(a.clicsAttendus, 42, '300 × 0,12 + 100 × 0,06');
  assert.equal(urlPage(SITE + '/a/'), SITE + '/a');
});

test('problème d’indexation reconnu depuis l’état et le libellé français de Search Console', () => {
  const base = { url: PAGE_A, checked_on: JOUR, robots_txt_state: 'ALLOWED', page_fetch_state: 'SUCCESSFUL', google_canonical: null, user_canonical: null };
  assert.equal(problemeIndex({ ...base, verdict: 'PASS', coverage_state: 'Envoyée et indexée', indexing_state: 'INDEXING_ALLOWED' }), null);
  assert.equal(problemeIndex({ ...base, verdict: 'NEUTRAL', coverage_state: 'Exclue par la balise « noindex »', indexing_state: 'BLOCKED_BY_META_TAG' }), 'noindex');
  assert.equal(problemeIndex({ ...base, verdict: 'NEUTRAL', coverage_state: 'Explorée, actuellement non indexée', indexing_state: 'INDEXING_ALLOWED' }), 'exploree_non_indexee');
  assert.equal(problemeIndex({ ...base, verdict: 'NEUTRAL', coverage_state: 'Détectée, actuellement non indexée', indexing_state: 'INDEXING_STATE_UNSPECIFIED' }), 'detectee_non_indexee');
  assert.equal(problemeIndex({ ...base, verdict: 'NEUTRAL', coverage_state: 'Google ne reconnaît pas cette URL', indexing_state: 'INDEXING_STATE_UNSPECIFIED' }), 'inconnue');
  assert.equal(problemeIndex({ ...base, verdict: 'FAIL', coverage_state: 'x', indexing_state: 'x', page_fetch_state: 'SOFT_404' }), 'chargement');
});

const entreeSeo = (gsc, inspections, reglages = R) => ({
  gsc, inspections, produits: PRODUITS, economie: ECO, termesMarque: ['swedish cravings'], reglages, jour: JOUR, periode: PERIODE,
});

test('extrait peu cliqué : page bien placée et peu cliquée seulement ; positions 8 à 20 laissées à la MIE', () => {
  const gsc = [
    { page: PAGE_A, query: 'bonbon suedois', clicks: 2, impressions: 400, position: 2 },         // attendu 48 : proposé
    { page: PAGE_B, query: 'biscuit suedois', clicks: 30, impressions: 400, position: 3 },       // attendu 32 : bon
    { page: page('/blog/fika'), query: 'fika', clicks: 0, impressions: 500, position: 12 },        // MIE
    { page: page('/petite'), query: 'petite page', clicks: 0, impressions: 50, position: 1 },      // trop peu vue
    { page: page('/'), query: 'swedish cravings', clicks: 5, impressions: 500, position: 1 },      // marque
    { page: PAGE_C, query: 'produit masque', clicks: 0, impressions: 300, position: 2 },           // masqué
  ];
  const o = detecterSeo(entreeSeo(gsc, []));
  assert.deepEqual(o.map(x => x.type), ['seo.snippet_ctr']);
  const [s] = o;
  assert.equal(s.engine, 'SEO');
  assert.equal(s.subject_ref, PAGE_A);
  assert.equal(s.dedupe_key, `seo.snippet_ctr:${PAGE_A}`);
  assert.equal(s.value_90d_eur, 29.57, '46 clics × 90/28 × 0,5 € × 0,4');
  assert.equal(s.signals.valeur.statut, 'estimée');
  assert.equal(s.risk, 'R1');
  assert.equal(s.expires_at, '2026-12-10T00:00:00.000Z');
  assert.match(s.title, /position 2, 0,5 % de clics contre ≈ 12 %/);
});

test('indexation et canonique : dernière inspection seulement, fiche masquée ignorée', () => {
  const ins = (url, j, verdict, coverage, indexing, extra = {}) => ({
    url, checked_on: j, verdict, coverage_state: coverage, indexing_state: indexing, robots_txt_state: 'ALLOWED',
    page_fetch_state: 'SUCCESSFUL', google_canonical: null, user_canonical: null, ...extra,
  });
  const inspections = [
    ins(page('/blog/fika'), '2026-12-01', 'NEUTRAL', 'Explorée, actuellement non indexée', 'INDEXING_ALLOWED'),
    ins(PAGE_C, '2026-12-01', 'NEUTRAL', 'Exclue par la balise « noindex »', 'BLOCKED_BY_META_TAG'),
    ins(PAGE_A, '2026-11-20', 'FAIL', 'Erreur', 'INDEXING_ALLOWED', { page_fetch_state: 'SERVER_ERROR' }),
    ins(PAGE_A, '2026-12-02', 'PASS', 'Envoyée et indexée', 'INDEXING_ALLOWED'),
    ins(PAGE_B, '2026-12-02', 'PASS', 'Envoyée et indexée', 'INDEXING_ALLOWED', { google_canonical: page('/produit/autre-bbbbbbbb'), user_canonical: PAGE_B }),
  ];
  const gsc = [{ page: PAGE_B, query: 'biscuit', clicks: 4, impressions: 40, position: 5 }];
  const o = detecterSeo(entreeSeo(gsc, inspections));
  const parType = Object.fromEntries(o.map(x => [x.type + ':' + x.subject_ref, x]));
  assert.deepEqual(Object.keys(parType).sort(), [`seo.canonique:${PAGE_B}`, `seo.indexation:${page('/blog/fika')}`]);
  const idx = parType[`seo.indexation:${page('/blog/fika')}`];
  assert.equal(idx.signals.probleme, 'exploree_non_indexee');
  assert.equal(idx.risk, 'R0');
  assert.equal(idx.value_90d_eur, 0, 'page sans clic passé et hors fiche produit');
  assert.equal(idx.signals.valeur.statut, 'manquante');
});

test('réglages : bornes et courbe invalide', () => {
  const r = reglagesSeo({ 'seo.ctr_position_max': 12, 'seo.ctr_ratio_alerte': 2, 'seo.ctr_courbe': ['x'], 'seo.max_opportunites': 0, 'seo.jours_validite': 99 });
  assert.equal(r.ctrPositionMax, 7.9, 'jamais sur le terrain de la MIE');
  assert.equal(r.ctrRatioAlerte, 0.95);
  assert.deepEqual(r.ctrCourbe, REGLAGES_SEO_DEFAUT.ctrCourbe);
  assert.equal(r.maxOpportunites, 1);
  assert.equal(r.joursValidite, 14);
});

test('Shopping : refus et qualité par motif, offre sans clic, absent, produits masqués à part', () => {
  const pb = (code, severity, ctx, attribute = null) => ({ code, severity, reportingContext: ctx, attribute, description: null, resolution: null });
  const merchant = [
    { offer_id: 'aaaaaaaa', title: 'A', price: 5, availability: 'IN_STOCK', status_free_listings: 'approved', status_shopping_ads: 'approved',
      issues: [pb('image_too_small_for_high_resolution', 'NOT_IMPACTED', 'SHOPPING_ADS', 'image link'), pb('image_too_small_for_high_resolution', 'NOT_IMPACTED', 'VIDEO_ADS', 'image link')] },
    { offer_id: id('b'), title: 'B', price: null, availability: 'IN_STOCK', status_free_listings: 'disapproved', status_shopping_ads: 'disapproved',
      issues: [pb('item_missing_required_attribute', 'DISAPPROVED', 'FREE_LISTINGS', 'price'), pb('personal_hardships_policy_violation', 'DISAPPROVED', 'DEMAND_GEN_ADS')] },
    { offer_id: id('c'), title: 'C', price: null, availability: 'IN_STOCK', status_free_listings: 'disapproved', status_shopping_ads: 'disapproved',
      issues: [pb('item_missing_required_attribute', 'DISAPPROVED', 'FREE_LISTINGS', 'price')] },
  ];
  const perf = [
    { offer_id: 'aaaaaaaa', program: 'free', clicks: 0, impressions: 150 },
    { offer_id: id('b'), program: 'free', clicks: 4, impressions: 100 },
    { offer_id: 'aaaaaaaa', program: 'ads', clicks: 9, impressions: 900 },
  ];
  const o = detecterShp({ merchant, perf, produits: PRODUITS, economie: ECO, reglages: R, jour: JOUR, periode: PERIODE });
  const cles = o.map(x => x.dedupe_key).sort();
  assert.deepEqual(cles, [
    `shp.absent:${id('d')}`,
    'shp.masques',
    'shp.qualite:image_too_small_for_high_resolution:image link',
    'shp.refus:item_missing_required_attribute:price',
    'shp.sans_clic:aaaaaaaa',
  ]);
  const get = (k) => o.find(x => x.dedupe_key === k);
  assert.equal(get('shp.refus:item_missing_required_attribute:price').signals.produits, 1, 'le produit masqué n’est pas compté');
  assert.deepEqual(get('shp.refus:item_missing_required_attribute:price').signals.offres, [id('b')]);
  const sc = get('shp.sans_clic:aaaaaaaa');
  assert.equal(sc.subject_ref, id('a'), 'offre à 8 caractères rapprochée du produit');
  assert.equal(sc.signals.ctr_site, 0.016, 'fiches gratuites seulement : 4 clics / 250 impressions');
  assert.equal(sc.value_90d_eur, 1.54);
  const m = get('shp.masques');
  assert.equal(m.signals.produits, 1);
  assert.equal(m.signals.annonces_en_stock, 1);
  assert.equal(m.value_90d_eur, 0);
  assert.ok(!o.some(x => x.dedupe_key.includes('personal_hardships')), 'contextes vidéo et Demand Gen ignorés');
  assert.ok(!o.some(x => x.subject_ref === id('e')), 'sans image : pas dans le flux, pas « absent »');
  assert.ok(o.every(x => x.engine === 'SHP' && x.expires_at === '2026-12-10T00:00:00.000Z'));
});

test('Shopping : sans instantané Merchant, aucun « absent » inventé', () => {
  const o = detecterShp({ merchant: [], perf: [], produits: PRODUITS, economie: ECO, reglages: R, jour: JOUR, periode: PERIODE });
  assert.deepEqual(o, []);
});

test('plafond de propositions par passage, les plus utiles d’abord', () => {
  const gsc = Array.from({ length: 5 }, (_, i) => ({ page: page(`/p${i}`), query: `requete ${i}`, clicks: 0, impressions: 200 + i * 100, position: 2 }));
  const o = detecterSeo(entreeSeo(gsc, [], { ...R, maxOpportunites: 2 }));
  assert.deepEqual(o.map(x => x.subject_ref), [page('/p4'), page('/p3')]);
});
