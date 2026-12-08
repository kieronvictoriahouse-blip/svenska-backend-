const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* Correctif opérationnel du 8/12, point 5 (Supply). Données FICTIVES
   (identifiants et prix inventés ; noms d'enseignes publics).
   1. Gekås : « Gekås », « gekas », « Gekås Ullared » trouvent la fiche « GEKAS ».
   2. Prix relevés sur ticket : un article acheté chez un magasin sans fiche
      product_suppliers apparaît chez ce fournisseur ; magasin non rapproché
      jamais deviné ; aucun coût recopié.
   3. Voyages personnel / professionnel / mixte, véhicule / colis ; mixte sans
      part = coût manquant.
   4. Réglages transport.parametres et direction.paliers_eur : rien saisi =
      exactement le comportement d'avant. */

const nom = chargerTs('src/lib/supply/fournisseurs/nom.ts');
const to = chargerTs('src/lib/supply/transport/tournee.ts', { '@/lib/supabase': { supabaseAdmin: {} } });
const pa = chargerTs('src/lib/supply/parametres.ts', { '@/lib/supabase': { supabaseAdmin: {} } });
const ta = chargerTs('src/lib/supply/direction/tableau.ts');

const ID = { coop: 'f-coop', gekas: 'f-gekas', ica: 'f-ica', normal: 'f-normal', willys: 'f-willys' };
// Fiches du back-office telles que lues le 8/12 : aucun accent.
const FICHES = [
  { id: ID.coop, company: 'COOP' }, { id: ID.gekas, company: 'GEKAS' }, { id: ID.ica, company: 'ICA SUPERMARKET' },
  { id: ID.normal, company: 'Normal' }, { id: ID.willys, company: 'WILLYS' },
];

/* ── 1. Noms ─────────────────────────────────────────────────────── */
test('P5 Gekås : la saisie avec ou sans accent, ou le nom du ticket, trouve la fiche GEKAS seule', () => {
  for (const s of ['Gekås', 'gekas', 'GEKÅS', 'Gekås Ullared', 'gek', '  Gekås  ']) {
    assert.deepEqual(nom.choisirFournisseurs(FICHES, s).map(f => f.id), [ID.gekas], s);
  }
  assert.deepEqual(nom.choisirFournisseurs(FICHES, 'Willys Värnamo Gröndal').map(f => f.id), [ID.willys]);
  assert.deepEqual(nom.choisirFournisseurs(FICHES, 'ica').map(f => f.id), [ID.ica]);
  assert.deepEqual(nom.choisirFournisseurs(FICHES, 'Lidl'), [], 'inconnu : rien, jamais un voisin');
  assert.deepEqual(nom.choisirFournisseurs(FICHES, 'ge'), [], 'moins de 3 caractères : rien');
  // Deux fiches proches : ambiguïté rendue à l'appelant, jamais de choix silencieux.
  const deux = [{ id: 'a', company: 'Gekås A' }, { id: 'b', company: 'Gekås B' }];
  assert.equal(nom.choisirFournisseurs(deux, 'Gekås').length, 2);
});

test('P5 Gekås : même enseigne = égal ou mot entier en tête, sans accents ni casse', () => {
  assert.ok(nom.memeEnseigne('Gekås Ullared', 'GEKAS'));
  assert.ok(nom.memeEnseigne('GEKAS', 'gekås'));
  assert.ok(nom.memeEnseigne('ICA Supermarket Smålandsstenar', 'ICA SUPERMARKET'));
  assert.ok(!nom.memeEnseigne('ICA Maxi · Malmö', 'ICA SUPERMARKET'), 'ICA Maxi n’est pas ICA Supermarket');
  assert.ok(!nom.memeEnseigne('Normalt', 'Normal'), 'mot entier');
  assert.ok(!nom.memeEnseigne('Gekåsbutiken', 'GEKAS'), 'mot entier');
  assert.ok(!nom.memeEnseigne('Ge', 'Ge'), '3 caractères au moins');
  assert.ok(!nom.memeEnseigne(null, 'GEKAS'));
});

/* ── 2. Prix relevés sur ticket ──────────────────────────────────── */
const PRIX = [ // du plus récent au plus ancien
  { product_id: 'p2', magasin: 'Gekås Ullared', prix_sek: 21.5, releve_le: '2026-11-10' },
  { product_id: 'p5', magasin: 'Gekås Ullared', prix_sek: 30, releve_le: '2026-11-10' },
  { product_id: 'p3', magasin: 'ICA Maxi · Malmö', prix_sek: 12, releve_le: '2026-09-14' },
  { product_id: 'p4', magasin: 'Willys Värnamo Gröndal', prix_sek: 15, releve_le: '2026-11-05' },
  { product_id: 'p4', magasin: 'Gekås Ullared', prix_sek: 11, releve_le: '2026-11-01' },
  { product_id: 'p5', magasin: 'GEKAS', prix_sek: 25, releve_le: '2026-10-01' },
  { product_id: 'p6', magasin: 'Autre', prix_sek: 9, releve_le: '2026-10-01' },
  { product_id: 'p7', magasin: 'Gekås Ullared', prix_sek: 0, releve_le: '2026-11-10' },
  { product_id: 'p1', magasin: 'Gekås Ullared', prix_sek: 40, releve_le: '2026-11-10' },
];

test('P5 prix : magasin rapproché d’une seule fiche, dernier prix gardé, non rapproché jamais deviné', () => {
  const r = nom.rapprocherPrixTickets(PRIX, FICHES.map(f => ({ id: f.id, nom: f.company })));
  assert.deepEqual(r.parProduit.p2, [{ sup: ID.gekas, sek: 21.5, releve_le: '2026-11-10' }]);
  assert.deepEqual(r.parProduit.p5, [{ sup: ID.gekas, sek: 30, releve_le: '2026-11-10' }], 'le plus récent, « GEKAS » et « Gekås Ullared » même fiche');
  assert.deepEqual(r.parProduit.p4.map(s => s.sup), [ID.willys, ID.gekas]);
  assert.equal(r.parProduit.p3, undefined, 'ICA Maxi : aucune fiche');
  assert.equal(r.parProduit.p6, undefined);
  assert.equal(r.parProduit.p7[0].sek, null, 'prix nul : pas de prix, jamais 0');
  assert.deepEqual(r.nonRapproches, ['Autre', 'ICA Maxi · Malmö']);
  // Deux fiches qui correspondent au même magasin : non rapproché.
  const amb = nom.rapprocherPrixTickets([{ product_id: 'x', magasin: 'ICA Supermarket Nord', prix_sek: 5, releve_le: '2026-11-01' }],
    [{ id: 'i1', nom: 'ICA' }, { id: 'i2', nom: 'ICA SUPERMARKET' }]);
  assert.deepEqual(amb.parProduit, {});
  assert.deepEqual(amb.nonRapproches, ['ICA Supermarket Nord']);
});

/* Doublure Supabase par table (filtres ignorés : les fiches sont actives). */
function fauxSupabase(tables, { erreurPrix = false } = {}) {
  const lectures = [];
  const req = (t, schema) => {
    const ch = {
      select: () => ch, eq: () => ch, in: () => ch, is: () => ch, order: () => ch, limit: () => ch, range: () => ch,
      then: (ok, ko) => {
        lectures.push(`${schema || 'public'}.${t}`);
        return Promise.resolve(t === 'prix_fournisseurs' && erreurPrix ? { data: null, error: { message: 'illisible' } } : { data: tables[t] || [], error: null }).then(ok, ko);
      },
    };
    return ch;
  };
  return { lectures, from: (t) => req(t), schema: (s) => ({ from: (t) => req(t, s) }) };
}

const PRODUITS = [
  { id: 'p1', name_fr: 'Produit 1', track_stock: true, is_active: true, pack_size: 1, cost_price: 1.1 },
  { id: 'p2', name_fr: 'Produit 2', track_stock: true, is_active: true, pack_size: 12, cost_price: 2.2 },
  { id: 'p3', name_fr: 'Produit 3', track_stock: true, is_active: true, pack_size: 1, cost_price: 3.3 },
  { id: 'p4', name_fr: 'Produit 4', track_stock: true, is_active: true, pack_size: 1, cost_price: 4.4 },
  { id: 'p5', name_fr: 'Produit 5', track_stock: true, is_active: true, pack_size: 1, cost_price: 5.5 },
];
const LIENS = [
  { product_id: 'p1', supplier_id: ID.gekas, cost_eur: 1.2, cost_sek: 13, pack_size: 6, times_bought: 3, is_preferred: true },
  { product_id: 'p4', supplier_id: ID.willys, cost_eur: 1.4, cost_sek: 15, pack_size: 1, times_bought: 1, is_preferred: false },
];

function reappro(opts) {
  const sb = fauxSupabase({ contacts: FICHES.map(f => ({ ...f, type: 'supplier', is_active: true })), products: PRODUITS, product_suppliers: LIENS, product_velocity: [], purchase_orders: [], prix_fournisseurs: PRIX }, opts);
  const m = chargerTs('src/lib/reappro.ts', {
    '@/lib/supabase': { supabaseAdmin: sb },
    '@/lib/boutique': { BOUTIQUE_DEFAUT: 'sc', configBoutique: async () => ({ sek_rate: 0.09 }) },
  }, new Map());
  return { m, sb };
}

test('P5 prix : écran d’achat — l’article relevé chez Gekås sans fiche product_suppliers apparaît chez GEKAS, sans coût recopié', async () => {
  const { m, sb } = reappro();
  const d = await m.donneesReappro();
  assert.ok(sb.lectures.includes('supply.prix_fournisseurs'));
  const p = Object.fromEntries(d.catalogue.map(x => [x.id, x]));
  // Le filtre de l'écran (page.tsx) : p.sources.some(s => s.sup === fournisseur).
  const chezGekas = d.catalogue.filter(x => x.sources.some(s => s.sup === ID.gekas)).map(x => x.id).sort();
  assert.deepEqual(chezGekas, ['p1', 'p2', 'p4', 'p5'], 'avant : p1 seul');
  assert.deepEqual(p.p2.sources, [{ sup: ID.gekas, cost: 0, sek: 21.5, pack: 12, fois: 0, habituel: false, origine: 'ticket', releve_le: '2026-11-10' }]);
  assert.equal(p.p2.cost, 2.2, 'le coût du produit reste le sien');
  // Une fiche product_suppliers existante n'est ni doublée ni modifiée par le ticket.
  assert.deepEqual(p.p1.sources, [{ sup: ID.gekas, cost: 1.2, sek: 13, pack: 6, fois: 3, habituel: true }]);
  assert.deepEqual(p.p4.sources.map(s => [s.sup, s.origine || 'fiche']), [[ID.willys, 'fiche'], [ID.gekas, 'ticket']]);
  assert.deepEqual(p.p3.sources, [], 'ICA Maxi non rapproché : aucune source inventée');
  assert.deepEqual(d.prixTickets.magasinsNonRapproches, ['Autre', 'ICA Maxi · Malmö']);
  assert.equal(d.prixTickets.lus, true);
  assert.equal(p.p2.moinsCher, null, 'le moins cher ne lit que les fiches avec coût');
  assert.equal(d.sansFournisseur, 1);
});

test('P5 prix : prix relevés illisibles — l’écran garde ses fiches, PIE refuse (jamais de liste partielle)', async () => {
  const { m } = reappro({ erreurPrix: true });
  const d = await m.donneesReappro();
  assert.equal(d.prixTickets.lus, false);
  assert.deepEqual(d.catalogue.find(x => x.id === 'p2').sources, []);
  const pie = chargerPie(d);
  await assert.rejects(pie.chargerDonneesPie('sc', new Date('2026-12-08T08:00:00Z')), /prix relevés/);
});

function chargerPie(reapproDonnees, produits = [], liens = []) {
  const sb = fauxSupabase({ product_suppliers: liens, purchase_orders: [], stock_alerts: [] });
  const vraiReappro = chargerTs('src/lib/reappro.ts', { '@/lib/supabase': { supabaseAdmin: sb }, '@/lib/boutique': { BOUTIQUE_DEFAUT: 'sc', configBoutique: async () => ({}) } }, new Map());
  return chargerTs('src/lib/growth/moteurs/pie/donnees.ts', {
    '@/lib/supabase': { supabaseAdmin: sb },
    '@/lib/lots': { chargerLots: async () => ({}), composition: () => null },
    '@/lib/reserve': { quantitesReservees: async () => ({}) },
    '@/lib/reappro': { donneesReappro: async () => reapproDonnees, sourcesTicket: vraiReappro.sourcesTicket },
    '../../db': { growthDb: () => sb, toutLire: async (_f, quoi) => (quoi === 'produits' ? produits : []) },
  }, new Map());
}

test('P5 prix : moteur (PIE) — sources ticket des produits actifs et masqués, coût null (le coût du produit s’applique)', async () => {
  const { m } = reappro();
  const d = await m.donneesReappro();
  // Produit masqué par la rupture (inactif, étiquette) relevé chez Gekås : PIE relit ses sources elle-même.
  d.prixTickets.parProduit.m1 = [{ sup: ID.gekas, sek: 18, releve_le: '2026-11-10' }];
  const masque = { id: 'm1', name_fr: 'Masqué', is_active: false, tags: ['masque-rupture'], pack_size: 6, cost_price: 1.9, stock: 0, track_stock: true };
  const pie = chargerPie(d, [masque]);
  const r = await pie.chargerDonneesPie('sc', new Date('2026-12-08T08:00:00Z'));
  assert.deepEqual(r.sources.p2, [{ fournisseur_id: ID.gekas, cout: null, pack: 12, habituel: false, fois: 0 }]);
  assert.deepEqual(r.sources.m1, [{ fournisseur_id: ID.gekas, cout: null, pack: 6, habituel: false, fois: 0 }]);
  assert.equal(r.sources.p1[0].cout, 1.2, 'fiche existante inchangée');
});

/* ── 3. Voyages ──────────────────────────────────────────────────── */
test('P5 voyages : validation — mixte sans part accepté (coût manquant), part hors bornes ou hors mixte refusée', () => {
  assert.deepEqual(to.validerVoyage({ type: 'professionnel', transport: 'colis' }), { ok: true, voyage: { type: 'professionnel', partPro: null, transport: 'colis' } });
  assert.deepEqual(to.validerVoyage({ type: 'mixte', transport: 'vehicule' }).voyage, { type: 'mixte', partPro: null, transport: 'vehicule' });
  assert.equal(to.validerVoyage({ type: 'mixte', transport: 'colis', part_pro: 0.4 }).voyage.partPro, 0.4);
  assert.equal(to.validerVoyage({ type: 'mixte', transport: 'colis', partPro: '0,4' }).ok, false, 'texte non numérique');
  for (const part of [0, 1, -0.2, 1.5, true, 'abc', Infinity]) assert.equal(to.validerVoyage({ type: 'mixte', transport: 'colis', part_pro: part }).ok, false, String(part));
  assert.equal(to.validerVoyage({ type: 'personnel', transport: 'colis', part_pro: 0.5 }).ok, false, 'part seulement pour un mixte');
  assert.equal(to.validerVoyage({ type: 'affaires', transport: 'colis' }).ok, false);
  assert.equal(to.validerVoyage({ type: 'personnel', transport: 'avion' }).ok, false);
  assert.equal(to.validerVoyage(null).ok, false);
  assert.equal(to.validerVoyage([]).ok, false);
});

test('P5 voyages : coût — personnel sans kilométrage, véhicule sans colis, mixte à la part saisie, mixte sans part refusé', () => {
  const P = to.PARAMS_DEFAUT;
  const km = 130 * 2.5 / 10.8;
  const pro = to.coutTournee(750, 90);
  assert.deepEqual(to.coutTournee(750, 90, P, to.VOYAGE_DEFAUT), pro, 'sans voyage = professionnel par colis (modèle d’origine)');
  assert.equal(pro.kilometrageEur, Math.round(km * 100) / 100);
  assert.equal(pro.colis, 4);
  const perso = to.coutTournee(750, 90, P, { type: 'personnel', partPro: null, transport: 'colis' });
  assert.equal(perso.kilometrageEur, 0, 'voyage personnel : aucun coût de trajet');
  assert.equal(perso.colisEur, pro.colisEur);
  assert.equal(perso.remunerationEur, pro.remunerationEur, 'rémunération : paramètre à part');
  const vehicule = to.coutTournee(750, 90, P, { type: 'professionnel', partPro: null, transport: 'vehicule' });
  assert.deepEqual([vehicule.colis, vehicule.colisEur, vehicule.emballageEur, vehicule.kg], [0, 0, 0, 90]);
  assert.equal(vehicule.palette, 'manquant');
  const mixte = to.coutTournee(750, 90, P, { type: 'mixte', partPro: 0.5, transport: 'colis' });
  assert.equal(mixte.kilometrageEur, Math.round(km * 0.5 * 100) / 100);
  const sansPart = { type: 'mixte', partPro: null, transport: 'colis' };
  assert.ok(to.partManquante(sansPart));
  assert.ok(!to.partManquante({ type: 'mixte', partPro: 0.3, transport: 'colis' }));
  assert.ok(!to.partManquante(to.VOYAGE_DEFAUT));
  assert.throws(() => to.coutTournee(750, 90, P, sansPart), /coût manquant/);
  assert.throws(() => to.grille(P, 0.3, undefined, sansPart), /coût manquant/);
  // Grille : un voyage personnel en véhicule abaisse le minimum de tournée.
  assert.ok(to.grille(P, 0.3, undefined, { type: 'personnel', partPro: null, transport: 'vehicule' }).minimumEur < to.grille(P).minimumEur);
});

/* ── 4. Réglages : rien saisi = comportement d'avant ─────────────── */
test('P5 réglages : transport.parametres absent, vide ou invalide = exactement PARAMS_DEFAUT', () => {
  for (const v of [undefined, null, {}, 'x', [], { kmAllerRetour: -1 }, { inconnu: 3 }]) assert.deepEqual(to.paramsTournee(v), to.PARAMS_DEFAUT, JSON.stringify(v));
  assert.deepEqual(to.PARAMS_DEFAUT, { sekParEur: 10.8, kmAllerRetour: 130, sekParKm: 2.5, remunerationSek: 500, tarifColisEur: 31.7, kgMaxColis: 29, emballageParColisEur: 2, coefEmballage: 1.15, kgParEurRepli: 0.12, tarifPalette: null });
  assert.deepEqual(to.paramsTournee({ kmAllerRetour: 200, sekParKm: '' }), { ...to.PARAMS_DEFAUT, kmAllerRetour: 200 }, 'vide = valeur du modèle, jamais 0');
  assert.deepEqual(to.coutTournee(750, 90, to.paramsTournee(undefined)), to.coutTournee(750, 90));
});

test('P5 réglages : clés fermées transport.parametres, transport.voyages, direction.paliers_eur', () => {
  const J = '2026-12-08';
  assert.deepEqual(pa.validerParametre('transport.parametres', { kmAllerRetour: 140 }, J), { ok: true, valeur: { kmAllerRetour: 140 } });
  assert.equal(pa.validerParametre('transport.parametres', { kgMaxColis: 0 }, J).ok, false);
  assert.equal(pa.validerParametre('transport.parametres', { tarifPalette: 1 }, J).ok, false, 'champ hors liste');
  const v = pa.validerParametre('transport.voyages', { '2026-11-10': { type: 'mixte', transport: 'vehicule', note: 'visite famille' }, '2026-11-01': { type: 'professionnel', transport: 'colis' } }, J);
  assert.deepEqual(v, { ok: true, valeur: { '2026-11-10': { type: 'mixte', transport: 'vehicule', part_pro: null, note: 'visite famille' }, '2026-11-01': { type: 'professionnel', transport: 'colis', part_pro: null, note: null } } });
  // Voyage prévu (correctif du 8/12) : saisi à l'avance jusqu'à 180 jours, pas au-delà.
  assert.equal(pa.validerParametre('transport.voyages', { '2026-12-19': { type: 'professionnel', transport: 'vehicule' } }, J).ok, true, 'voyage prévu');
  assert.equal(pa.validerParametre('transport.voyages', { '2027-06-06': { type: 'personnel', transport: 'colis' } }, J).ok, true, '180 jours pile');
  assert.equal(pa.validerParametre('transport.voyages', { '2027-06-07': { type: 'personnel', transport: 'colis' } }, J).ok, false, 'au-delà de 180 jours');
  assert.equal(pa.validerParametre('transport.voyages', { '2026-13-01': { type: 'personnel', transport: 'colis' } }, J).ok, false);
  assert.equal(pa.validerParametre('transport.voyages', { '2026-11-01': { type: 'personnel', transport: 'colis', part_pro: 0.5 } }, J).ok, false);
  const trop = {}; for (let i = 0; i < 201; i++) trop[new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10)] = { type: 'personnel', transport: 'colis' };
  assert.equal(pa.validerParametre('transport.voyages', trop, J).ok, false);
  assert.deepEqual(pa.validerParametre('direction.paliers_eur', [4000, 8000], J), { ok: true, valeur: [4000, 8000] });
  for (const x of [[], [5000, 5000], [8000, 4000], [50], [1.5], 'x', [1, 2, 3, 4, 5, 6, 7].map(n => n * 1000)]) assert.equal(pa.validerParametre('direction.paliers_eur', x, J).ok, false, JSON.stringify(x));
});

test('P5 réglages : direction.paliers_eur absent = paliers par défaut, sortie identique', () => {
  const entree = (o = {}) => ({ maintenant: new Date('2026-12-11T07:00:00Z'), auj: '2026-12-11', tresorerie: null, anomalies: [], proposition: null, opportunitesMie: [], moteurs: [],
    faits: [{ cle: 'ventes.ca.mois', montant_minor: 120000, quantite: null, statut: 'reel', fiabilite: 'B', source: 'test', maj_le: '2026-12-11T05:00:00Z', periode_fin: '2026-12-11', detail: { commandes: 4 } }], ...o });
  const defaut = ta.construireDirection(entree());
  assert.deepEqual(ta.PALIERS_EUR, [3500, 5000, 10000, 25000]);
  assert.deepEqual(defaut.paliers.paliers.map(p => p.cible_eur), [3500, 5000, 10000, 25000]);
  assert.equal(defaut.paliers.origine, 'defaut');
  assert.equal(defaut.paliers.note, 'paliers de chiffre d’affaires mensuel (hypothèse provisoire : CA, pas bénéfice)');
  for (const p of [null, undefined, []]) assert.deepEqual(ta.construireDirection(entree({ paliers: p })), defaut);
  const regle = ta.construireDirection(entree({ paliers: [4000, 8000] }));
  assert.equal(regle.paliers.origine, 'titulaire');
  assert.deepEqual(regle.paliers.paliers.map(p => p.cible_eur), [4000, 8000]);
  assert.equal(regle.paliers.prochain_eur, 4000);
  // Même entrée, mêmes chiffres hors paliers.
  assert.deepEqual({ ...regle, paliers: null }, { ...defaut, paliers: null });
});
