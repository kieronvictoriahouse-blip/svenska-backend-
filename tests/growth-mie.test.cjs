const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./growth/charger-ts.cjs');

/* Moteur MIE (G07) : logique pure, sur données fictives uniquement.
   Aucun accès réseau ni base : le client Supabase est une doublure vide. */

const doublures = { '@/lib/supabase': { supabaseAdmin: {} } };
const M = (f) => chargerTs('src/lib/growth/marche/' + f, doublures);
const norm = M('normaliser.ts');
const reso = M('resolution.ts');
const det = M('detecteurs.ts');
const csv = M('sources/trends-csv.ts');
const int = M('sources/internes.ts');

test('normalisation : clé, accents suédois, mots vides, intention', () => {
  assert.deepEqual(norm.normaliserSujet('Bonbons suédois'), { cle: 'bonbon suedois', intention: 'popularite', marqueurs: [] });
  assert.equal(norm.normaliserSujet('Kanelbullar').cle, 'kanelbullar');
  assert.equal(norm.normaliserSujet('Smörgåstårta').cle, 'smorgastarta');
  assert.equal(norm.normaliserSujet('où acheter des Daim en France').cle, 'daim');
  assert.equal(norm.normaliserSujet('où acheter des Daim en France').intention, 'achat');
  assert.equal(norm.normaliserSujet('recette kanelbulle traditionnelle').intention, 'culturel');
  assert.equal(norm.normaliserSujet('recette kanelbulle traditionnelle').cle, 'kanelbulle');
  assert.equal(norm.normaliserSujet('acheter en ligne').cle, '', 'que des marqueurs : clé vide');
  assert.equal(norm.normaliserSujet('L’épicerie   suédoise !!').cle, 'epicerie suedoise');
  assert.equal(norm.normaliserSujet('gâteaux').cle, 'gateau');
  assert.ok(norm.cleValide('bonbon suedois'));
  assert.ok(!norm.cleValide('Bonbon'));
  assert.ok(!norm.cleValide(''));
  const long = norm.normaliserSujet(Array.from({ length: 60 }, (_, i) => 'mot' + i).join(' ')).cle;
  assert.ok(long.length <= 120 && norm.cleValide(long), 'clé bornée à 120 caractères, sans mot coupé');
});

test('requêtes de marque exclues', () => {
  const marque = ['swedish cravings', 'swedishcravings'];
  assert.ok(norm.estRequeteDeMarque('swedish craving', marque));
  assert.ok(norm.estRequeteDeMarque('swedishcraving avis', marque));
  assert.ok(!norm.estRequeteDeMarque('bonbon suedois', marque));
});

const PRODUITS = [
  { id: 'p-daim', name_fr: 'Daim Minis', name_sv: 'Daim Minis', manufacturer: 'Mondelez', tags: ['chocolat'], is_active: true, stock: 4, track_stock: true, price: 4.4, cost_price: 2.5 },
  { id: 'p-kaviar', name_fr: 'Kalles Kaviar', manufacturer: 'Abba', tags: ['masque-rupture'], is_active: false, stock: 0, track_stock: true, price: 6.9, cost_price: 3.9 },
  { id: 'p-ahlgrens', name_fr: 'Ahlgrens Bilar', manufacturer: 'Cloetta', tags: ['bonbon'], is_active: true, stock: 0, track_stock: true, price: 3.9, cost_price: 2 },
  { id: 'p-marabou1', name_fr: 'Marabou Mjölkchoklad', manufacturer: 'Marabou', tags: ['chocolat'], is_active: true, stock: 10, track_stock: true, price: 5.9, cost_price: 3.2 },
  { id: 'p-marabou2', name_fr: 'Marabou Daim', manufacturer: 'Marabou', tags: ['chocolat'], is_active: true, stock: 0, track_stock: true, price: 5.9, cost_price: 3.2 },
];

test('rapprochement avec le catalogue', () => {
  const idx = reso.indexerCatalogue(PRODUITS);
  const r = (q) => reso.resoudre(norm.normaliserSujet(q).cle, idx);
  assert.equal(r('Daim minis').catalog_match, 'oui');
  assert.equal(r('Daim minis').product_id, 'p-daim');
  assert.equal(r('kalles kaviar').catalog_match, 'masque', 'produit masqué pour rupture');
  assert.equal(r('ahlgrens bilar').catalog_match, 'epuise');
  assert.equal(r('ahlgrens bilar').score, 1);
  assert.equal(r('kalles kavier').catalog_match, 'masque', 'faute de frappe tolérée');
  const marabou = r('marabou');
  assert.equal(marabou.type, 'marque');
  assert.equal(marabou.catalog_match, 'oui', 'un produit disponible suffit');
  assert.equal(marabou.product_id, null, 'plusieurs produits : pas de fiche unique');
  assert.equal(r('semla').catalog_match, 'oui', 'fête : sujet culturel');
  assert.equal(r('semla').type, 'fete');
  assert.equal(r('bonbons suédois').type, 'categorie');
  assert.equal(r('bonbons suédois').catalog_match, 'epuise', 'seul bonbon du catalogue : épuisé');
  assert.equal(r('fromage suédois').catalog_match, 'non', 'catégorie absente');
  assert.equal(r('kanelbulle').catalog_match, 'non');
  assert.equal(r('kanelbulle').type, 'produit');
  assert.equal(r('daim chocolat noir').catalog_match, 'partiel', 'ressemblance sans certitude');
  assert.equal(r('').catalog_match, 'exclu');
  assert.equal(reso.similarite('kexchoklad', 'kexchoklad'), 1);
  assert.ok(reso.similarite('kexchoklad', 'kexchokladd') > 0.9);
  assert.equal(reso.similarite('', 'a'), 0);
});

const F = (o) => ({
  source: 'gsc', mesure: 'impressions', geo: 'FR', sujet_brut: o.sujet_cle, intention: 'popularite', reference_externe: null,
  s13: 0, m13: null, n13: 0, d4: 0, m_d4: null, n_d4: 0, p4: 0, m_p4: null, n_p4: 0, a4: 0, m_a4: null, n_a4: 0,
  semaines: 13, premiere: '2025-06-02', derniere: '2026-11-23', ...o,
});

function detection(fenetres, produits = PRODUITS, reglages = {}) {
  const idx = reso.indexerCatalogue(produits);
  const resolutions = new Map([...new Set(fenetres.map(f => f.sujet_cle))].map(c => [c, reso.resoudre(c, idx)]));
  return det.detecter({
    fenetres, resolutions, produits, reglages: { ...det.REGLAGES_MIE_DEFAUT, ...reglages },
    ref: '2026-11-29', verifieLe: '2026-12-07T05:30:00.000Z',
  });
}

test('D1 : recherché sans produit, seuil Search Console ou deux sources', () => {
  const o = detection([F({ sujet_cle: 'kanelbulle', s13: 120, d4: 40, p4: 35 })]);
  assert.equal(o.length, 1);
  assert.equal(o[0].type, 'mie.recherche_sans_produit');
  assert.equal(o[0].engine, 'MIE');
  assert.equal(o[0].dedupe_key, 'mie:kanelbulle');
  assert.equal(o[0].subject_type, 'query');
  assert.deepEqual(o[0].signals.detecteurs, ['D1']);
  assert.equal(o[0].signals.confiance, 'faible');
  assert.equal(o[0].risk, 'R1');
  // Sous le seuil, une seule source : rien.
  assert.equal(detection([F({ sujet_cle: 'kanelbulle', s13: 10, d4: 3, p4: 3 })]).length, 0);
  // Sous le seuil, mais deux sources indépendantes : D1.
  const deux = detection([
    F({ sujet_cle: 'kanelbulle', s13: 10, d4: 3, p4: 3 }),
    F({ sujet_cle: 'kanelbulle', source: 'trends_manuel', mesure: 'interet_relatif', s13: 300, m13: 23, m_d4: 20, m_p4: 22 }),
  ]);
  assert.equal(deux.length, 1);
  assert.equal(deux[0].signals.confiance, 'moyenne');
  assert.deepEqual(deux[0].signals.sources, ['gsc', 'trends_manuel']);
  // Une requête de produit disponible n'est pas une opportunité D1.
  assert.equal(detection([F({ sujet_cle: 'daim mini', s13: 500, d4: 40, p4: 39 })]).length, 0);
});

test('D5 et réassort : demande exprimée, alertes sur produit indisponible', () => {
  const o = detection([F({ sujet_cle: 'kalle kaviar', source: 'suggestions_clients', mesure: 'demandes', s13: 3, d4: 1, intention: 'achat' })]);
  assert.equal(o[0].type, 'mie.reassort');
  assert.equal(o[0].subject_type, 'product');
  assert.equal(o[0].subject_ref, 'p-kaviar');
  assert.equal(o[0].signals.intention, 'achat');
  assert.match(o[0].signals.action_recommandee, /Réapprovisionner « Kalles Kaviar »/);
  const absent = detection([F({ sujet_cle: 'polkagris', source: 'suggestions_clients', mesure: 'demandes', s13: 2, d4: 1, intention: 'achat' })]);
  assert.equal(absent[0].type, 'mie.demande_exprimee');
  assert.equal(absent[0].signals.rentabilite.origine_marge, 'marge médiane du catalogue (produit absent ou sans coût)');
  const alerte = detection([F({ sujet_cle: 'ahlgren bilar', source: 'alertes_stock', mesure: 'demandes', s13: 4, d4: 2 })]);
  assert.equal(alerte[0].type, 'mie.reassort');
  assert.equal(alerte[0].signals.rentabilite.marge_unitaire_eur, 1.9, 'marge de la fiche : 3,90 − 2,00');
  assert.equal(alerte[0].signals.rentabilite.unites_90j, 2);
  assert.equal(alerte[0].value_90d_eur, 3.8);
});

test('D2 : progression sur sa propre échelle, historique exigé', () => {
  const hausse = F({ sujet_cle: 'daim mini', s13: 400, d4: 200, p4: 60 });
  const o = detection([hausse]);
  assert.equal(o.length, 1);
  assert.equal(o[0].type, 'mie.progression');
  assert.deepEqual(o[0].signals.evolution, { source: 'gsc', recent: 3.33, annuel: null, emergente: false });
  // Sous le plancher de la source : rien.
  assert.equal(detection([F({ sujet_cle: 'daim mini', s13: 40, d4: 20, p4: 5 })]).length, 0);
  // Source trop récente (moins de 56 jours) : pas de comparaison, pas d'« émergence » artificielle.
  const recente = F({ sujet_cle: 'daim mini', source: 'paniers_agregats', mesure: 'ajouts_panier', s13: 30, d4: 30, p4: 0, premiere: '2026-11-02' });
  assert.equal(detection([recente]).length, 0);
  // Émergente : rien sur les 28 jours d'avant, assez d'historique pour le dire.
  const em = detection([F({ sujet_cle: 'daim mini', s13: 120, d4: 120, p4: 0 })]);
  assert.equal(em[0].signals.evolution.emergente, true);
  // Sur un an : × 1,5 au moins sur les mêmes 28 jours.
  const an = detection([F({ sujet_cle: 'daim mini', s13: 300, d4: 100, p4: 90, a4: 50, n_a4: 4, premiere: '2025-06-02' })]);
  assert.equal(an[0].signals.evolution.annuel, 2);
  // Échelle relative (Trends) : moyennes, jamais de sommes.
  const rel = det.progression(F({ sujet_cle: 'x', source: 'trends_manuel', mesure: 'interet_relatif', d4: 400, m_d4: 40, p4: 100, m_p4: 10 }),
    det.REGLAGES_MIE_DEFAUT, { recent: true, annuel: false });
  assert.equal(rel.recent, 4);
});

test('SEO et contenu', () => {
  const seo = detection([
    F({ sujet_cle: 'daim mini', s13: 300, d4: 90, p4: 90 }),
    F({ sujet_cle: 'daim mini', mesure: 'position', s13: 140, m13: 11.4 }),
  ]);
  assert.equal(seo[0].type, 'mie.seo_position');
  assert.match(seo[0].signals.action_recommandee, /position moyenne 11,4|position moyenne 11.4/);
  const cnt = detection([F({ sujet_cle: 'semla', s13: 80, d4: 20, p4: 20, intention: 'culturel' })]);
  assert.equal(cnt[0].type, 'mie.contenu');
  assert.equal(cnt[0].signals.intention, 'culturel');
});

test('fusion : une opportunité par sujet, le type le plus fort, demande jamais additionnée', () => {
  const o = detection([
    F({ sujet_cle: 'kalle kaviar', s13: 200, d4: 60, p4: 50 }),
    F({ sujet_cle: 'kalle kaviar', source: 'suggestions_clients', mesure: 'demandes', s13: 2, d4: 1 }),
    F({ sujet_cle: 'kanelbulle', s13: 50, d4: 15, p4: 15 }),
  ]);
  assert.equal(o.length, 2);
  const k = o.find(x => x.dedupe_key === 'mie:kalle kaviar');
  assert.equal(k.type, 'mie.reassort');
  assert.deepEqual(k.signals.detecteurs, ['D1', 'D5']);
  assert.equal(k.signals.confiance, 'moyenne');
  assert.ok(k.signals.demande.centile <= 1);
  // Plafond du réglage.
  assert.equal(detection([
    F({ sujet_cle: 'kanelbulle', s13: 50 }), F({ sujet_cle: 'polkagris', s13: 60 }), F({ sujet_cle: 'lakrits salt', s13: 70 }),
  ], PRODUITS, { maxOpportunites: 2 }).length, 2);
  // Sujet exclu (marque) ou non résolu : jamais proposé.
  const idx = reso.indexerCatalogue(PRODUITS);
  const res = new Map([['swedish craving', { cle: 'swedish craving', type: 'theme', catalog_match: 'exclu', product_id: null, produit_nom: null, score: 1, resolu_par: 'regle' }]]);
  assert.equal(det.detecter({ fenetres: [F({ sujet_cle: 'swedish craving', s13: 900 })], resolutions: res, produits: PRODUITS, reglages: det.REGLAGES_MIE_DEFAUT, ref: '2026-11-29', verifieLe: 'x' }).length, 0);
  void idx;
});

test('réglages : lecture tolérante, bornes', () => {
  const r = det.reglagesMie({ 'mie.d1_impressions_min': '50', 'mie.d2_planchers': { gsc: 80 }, 'mie.max_opportunites': 5000, 'mie.ctr_cible': null });
  assert.equal(r.d1ImpressionsMin, 50);
  assert.equal(r.d2Planchers.gsc, 80);
  assert.equal(r.d2Planchers.paniers_agregats, 5);
  assert.equal(r.maxOpportunites, 200);
  assert.equal(r.ctrCible, 0.05);
  assert.equal(det.margeMediane([]), null);
  assert.equal(det.margeMediane(PRODUITS), 2.3, 'actifs avec coût : 1,90 · 1,90 · 2,70 · 2,70, le produit masqué exclu');
});

const CSV_FR = '﻿Catégorie : Toutes catégories\r\n\r\nSemaine,kanelbulle: (France),Semla: (France)\r\n2025-12-07,45,<1\r\n2025-12-14,52,3\r\n2025-12-21,,4\r\n';

test('import CSV Trends : forme française, « <1 », cases vides, empreinte', () => {
  const r = csv.lireCsvTrends(CSV_FR);
  assert.equal(r.geo, 'FR');
  assert.equal(r.granularite, 'semaine');
  assert.deepEqual(r.termes, [{ brut: 'kanelbulle', cle: 'kanelbulle' }, { brut: 'Semla', cle: 'semla' }]);
  assert.equal(r.du, '2025-12-07');
  assert.equal(r.au, '2025-12-21');
  assert.equal(r.points.length, 5, 'case vide ignorée');
  const p = r.points.find(x => x.sujet_cle === 'semla' && x.periode_debut === '2025-12-07');
  assert.equal(p.valeur, 0.5);
  assert.equal(p.periode_fin, '2025-12-13');
  assert.equal(p.mesure, 'interet_relatif');
  assert.match(r.empreinte, /^[0-9a-f]{64}$/);
  assert.equal(csv.lireCsvTrends(CSV_FR).empreinte, r.empreinte, 'même fichier, même empreinte');
  const mois = csv.lireCsvTrends('Month,kanelbulle: (Sweden)\n2021-01,80\n2021-02,70\n');
  assert.equal(mois.geo, 'SE');
  assert.equal(mois.granularite, 'mois');
  assert.equal(mois.points[1].periode_fin, '2021-02-28');
});

test('import CSV Trends : refus explicites', () => {
  const refus = (contenu, motif) => assert.throws(() => csv.lireCsvTrends(contenu), e => e instanceof csv.ErreurImport && motif.test(e.message));
  refus('', /vide/);
  refus('a,b\n1,2\n', /En-tête introuvable/);
  refus('Semaine,a: (France),b: (Allemagne)\n2025-01-05,1,2\n', /Zone non prise en charge/);
  refus('Semaine,a: (France),b: (Suède)\n2025-01-05,1,2\n', /même zone/);
  refus('Semaine,a,b,c,d,e,f\n2025-01-05,1,1,1,1,1,1\n', /Cinq termes/);
  refus('Semaine,kanelbulle: (France)\n2025-01-05,180\n', /hors de l'échelle/);
  refus('Semaine,kanelbulle: (France)\n05/01/2025,10\n', /Date illisible/);
  refus('Semaine,kanelbulle: (France)\n2025-01-05,10\n2025-01-05,11\n', /double/);
  refus('Semaine,Bonbons,bonbon\n2025-01-05,10,11\n', /même sujet/);
  refus('Semaine,kanelbulle\n' + 'x'.repeat(1_100_000), /trop lourd/);
});

test('sources internes : agrégation par clé, position pondérée, aucune donnée personnelle', () => {
  const pts = int.pointsGsc([
    { semaine: '2026-11-23', requete: 'Bonbons suédois', impressions: '30', clics: '2', position_moyenne: '10' },
    { semaine: '2026-11-23', requete: 'bonbon suedois', impressions: 10, clics: 0, position_moyenne: 20 },
    { semaine: '2026-11-23', requete: 'swedish cravings', impressions: 500, clics: 90, position_moyenne: 1 },
    { semaine: '2026-11-23', requete: 'acheter', impressions: 5, clics: 0, position_moyenne: 30 },
  ], ['swedish cravings']);
  const imp = pts.find(p => p.mesure === 'impressions');
  assert.equal(pts.filter(p => p.mesure === 'impressions').length, 1, 'marque et clé vide écartées');
  assert.equal(imp.valeur, 40);
  assert.equal(imp.periode_fin, '2026-11-29');
  assert.equal(pts.find(p => p.mesure === 'clics').valeur, 2);
  assert.equal(pts.find(p => p.mesure === 'position').valeur, 12.5, '(10 × 30 + 20 × 10) / 40');
  const s = int.pointsSuggestions([{ semaine: '2026-11-23', produit: 'polkagris', langue: 'xx', demandes: '2' }]);
  assert.deepEqual(Object.keys(s[0]).sort(), ['geo', 'granularite', 'intention', 'langue', 'mesure', 'periode_debut', 'periode_fin', 'source', 'sujet_brut', 'sujet_cle', 'valeur']);
  assert.equal(s[0].langue, 'fr');
  const produits = new Map(PRODUITS.map(p => [p.id, p]));
  const a = int.pointsProduits([{ semaine: '2026-11-23', product_id: 'p-kaviar', valeur: 3 }, { semaine: '2026-11-23', product_id: 'inconnu', valeur: 9 }], produits, 'alertes_stock', 'demandes');
  assert.equal(a.length, 1);
  assert.equal(a[0].sujet_cle, 'kalle kaviar');
  assert.equal(a[0].reference_externe, 'product:p-kaviar');
});

test('sources internes : texte libre avec une donnée personnelle possible, ligne écartée avant stockage', () => {
  const conf = chargerTs('src/lib/growth/marche/confidentialite.ts');
  for (const t of ['polkagris jean.dupont@example.com', 'daim, appelez-moi 06 12 34 56 78', 'marabou +46 70 123 45 67',
    'kexchoklad FR76 3000 6000 0112 3456 7890 189', 'salmiak 0612345678', 'lakrits user＠example.org']) {
    assert.equal(conf.texteSansDonneePersonnelle(t), false, t);
  }
  for (const t of ['polkagris', 'Daim 460 g', 'Marabou 200g x 3', 'Kalles Kaviar 300 g (2026)', 'xl12 marabou mjolkchoklad']) {
    assert.equal(conf.texteSansDonneePersonnelle(t), true, t);
  }
  const s = int.pointsSuggestions([
    { semaine: '2026-11-23', produit: 'polkagris', langue: 'fr', demandes: 2 },
    { semaine: '2026-11-23', produit: 'polkagris, rappel au 06 12 34 56 78', langue: 'fr', demandes: 1 },
    { semaine: '2026-11-23', produit: 'lakrits — moi@example.com', langue: 'fr', demandes: 1 },
  ]);
  assert.equal(s.length, 1, 'les deux lignes à risque sont écartées en entier, clé comprise');
  assert.equal(s[0].sujet_brut, 'polkagris');
  assert.equal(s[0].valeur, 2, 'la demande écartée n’est pas ajoutée sous une autre clé');
  assert.ok(!JSON.stringify(s).match(/@|\d{2} \d{2} \d{2}/), 'rien de personnel dans les points');
  const g = int.pointsGsc([
    { semaine: '2026-11-23', requete: 'bonbons suédois', impressions: 5, clics: 0, position_moyenne: 9 },
    { semaine: '2026-11-23', requete: 'commande 1234567890 bonbons suédois', impressions: 3, clics: 0, position_moyenne: 9 },
  ], []);
  assert.equal(g.find(p => p.mesure === 'impressions').valeur, 5, 'requête Search Console à risque écartée aussi');
});

test('semaine de référence : dernier dimanche couvert par Search Console (J−3)', () => {
  assert.equal(int.dimancheDeReference('2026-12-07'), '2026-11-29', 'lundi : le dimanche d’avant la veille de J−2');
  assert.equal(int.dimancheDeReference('2026-12-03'), '2026-11-29');
  assert.equal(int.dimancheDeReference('2026-12-02'), '2026-11-29');
  assert.equal(int.dimancheDeReference('2026-12-01'), '2026-11-22');
});

/* ─── M4 : connecteur Google Trends API, sur réponses SIMULÉES ─── */
const appels = [];
const fauxSupabase = { '@/lib/supabase': { supabaseAdmin: { schema: () => ({ from: (table) => ({ upsert: async (ligne) => { appels.push({ table, ligne }); return { data: null, error: null }; } }) }) } } };
const api = chargerTs('src/lib/growth/marche/sources/trends-api.ts', fauxSupabase);
const taches = chargerTs('src/lib/growth/marche/taches.ts', fauxSupabase);

test('Trends API : non configurée sans accès, aucun appel réseau, aucune alerte', async () => {
  assert.deepEqual(api.manquantsTrendsApi({}), ['TRENDS_API_ACTIVE', 'TRENDS_API_ENDPOINT', 'TRENDS_API_SCOPE', 'GCP_SERVICE_ACCOUNT_EMAIL (fédération) ou GOOGLE_SA_JSON']);
  assert.ok(api.manquantsTrendsApi({ TRENDS_API_ACTIVE: 'oui', TRENDS_API_ENDPOINT: 'https://exemple.com/x' }).includes('TRENDS_API_ENDPOINT'), 'domaine googleapis.com exigé');
  appels.length = 0;
  const tache = taches.creerTacheTrendsApi({ env: {}, fetch: async () => { throw new Error('aucun appel attendu'); } });
  const r = await tache({ boutique: 'sc', maintenant: new Date('2026-12-07T05:30:00Z'), echeance: Date.now() + 60_000, cursor: null, simulation: true });
  assert.equal(r.statut, 'ignoré');
  assert.equal(appels.length, 1);
  assert.equal(appels[0].table, 'source_status');
  assert.equal(appels[0].ligne.source, 'trends_api');
  assert.equal(appels[0].ligne.configured, false, 'non configurée : pas d’alerte de fraîcheur');
});

test('Trends API : le format officiel inconnu est refusé, même activé trop tôt', () => {
  assert.throws(() => api.lireReponseOfficielle({ quoi: 'que ce soit' }), e => e.nonConfiguree === true);
});

test('Trends API : contrat interne → points (réponse simulée)', () => {
  const pts = api.pointsDepuisSeries([{ terme: 'Kanelbulle', geo: 'FR', granularite: 'semaine', points: [{ debut: '2026-11-22', valeur: 40 }, { debut: '2026-11-29', valeur: 55 }] }]);
  assert.equal(pts.length, 2);
  assert.equal(pts[0].source, 'trends_api');
  assert.equal(pts[0].sujet_cle, 'kanelbulle');
  assert.equal(pts[0].periode_fin, '2026-11-28');
  assert.equal(pts[1].mesure, 'interet_relatif');
  assert.throws(() => api.pointsDepuisSeries([{ terme: 'x', geo: 'FR', granularite: 'semaine', points: [{ debut: '2026-11-22', valeur: 140 }] }]), /échelle/);
  assert.throws(() => api.pointsDepuisSeries([{ terme: 'x', geo: 'FR', granularite: 'semaine', points: [{ debut: '2026-11-22', valeur: 1 }, { debut: '2026-11-22', valeur: 2 }] }]), /double/);
  const t = api.termesSuivis(['Kanelbulle', 'kanelbulle', 42, '', ...Array.from({ length: 40 }, (_, i) => 'terme' + i)]);
  assert.equal(t.length, 25, '25 termes au plus');
  assert.equal(t[0].cle, 'kanelbulle');
  assert.equal(t.filter(x => x.cle === 'kanelbulle').length, 1, 'dédoublonné');
});