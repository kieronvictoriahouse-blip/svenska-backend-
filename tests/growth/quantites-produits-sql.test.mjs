import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { base, racine, valeur } from './base-pglite.mjs';

/* Migration 20261207200000 : quantité nette, base du prix à l'unité et poids
   brut calculés par la base (décision du titulaire du 07/12/2026), une seule
   méthode pour la fiche, le flux Merchant, Supply et la veille. Base PGlite
   éphémère, produits fictifs. */

const require = createRequire(import.meta.url);
const { chargerTs } = require('./charger-ts.cjs');
const Q = chargerTs('src/lib/growth/marche/veille/quantite.ts');

const db = await base();
const lire = (chemin) => readFile(resolve(racine, chemin), 'utf8');
// Réappliquer = 20261207200000 puis 20261207210000 (« grams ») : l'état en production.
const haut = await lire('supabase/migrations/20261207200000_conversion_quantites_produits.sql')
  + '\n' + await lire('supabase/migrations/20261207210000_conversion_quantites_grams.sql');
const bas = await lire('supabase/rollback/20261207200000_conversion_quantites_produits_down.sql');

const nb = (v) => (v === null || v === undefined ? null : Number(v));
const COLONNES = 'quantite_nette, quantite_unite, quantite_origine, quantite_prix_unitaire, prix_unitaire_motif, poids_brut_g, poids_brut_origine';
const etat = async (id) => {
  const r = await valeur(db, `SELECT ${COLONNES}, weight FROM public.products WHERE id = $1`, [id]);
  return { net: nb(r.quantite_nette), unite: r.quantite_unite, origine: r.quantite_origine, pu: nb(r.quantite_prix_unitaire),
    motif: r.prix_unitaire_motif, brut: nb(r.poids_brut_g), brutOrigine: r.poids_brut_origine, weight: r.weight };
};
const produit = async (nom, weight, { tags = [], lot = null, id = null } = {}) => (await valeur(db,
  `INSERT INTO public.products (id, name_sv, name_fr, name_en, price, weight, tags, bundle_items)
   VALUES (coalesce($1::uuid, gen_random_uuid()), $2, $2, $2, 4.9, $3, $4, $5::jsonb) RETURNING id`,
  [id, nom, weight, tags, lot === null ? null : JSON.stringify(lot.map(([p, q]) => ({ product_id: p, qty: q })))])).id;

/* Table de cas commune à public.quantite_lue et à lireQuantite (veille). */
const CAS = [
  // texte, nette, unité, égouttée, brute, motif
  ['200 g', 200, 'g', null, 200, null],
  ['200g', 200, 'g', null, 200, null],
  ['200 grammes', 200, 'g', null, 200, null],
  ['200 gr', 200, 'g', null, 200, null],
  ['100 grams', 100, 'g', null, 100, null],
  ['100 Grams', 100, 'g', null, 100, null],
  ['100 gramsxx', null, null, null, null, 'illisible'],
  ['16x22g', 352, 'g', null, 352, null],
  ['16 × 21 g', 336, 'g', null, 336, null],
  ['22 g × 16', 352, 'g', null, 352, null],
  ['6 x 40 g', 240, 'g', null, 240, null],
  // Contre-audit Supply R1 : tous les multiplicateurs, avant comme après.
  ['3 × 6 × 40 g', 720, 'g', null, 720, null],
  ['2 x 3 x 100 g', 600, 'g', null, 600, null],
  ['3 x 2 x 50 g', 300, 'g', null, 300, null],
  ['40 g × 6 × 3', 720, 'g', null, 720, null],
  // R2 : un mot de quantité avant le poids.
  ['4 st × 50 g', 200, 'g', null, 200, null],
  ['16 st × 22 g', 352, 'g', null, 352, null],
  ['Pack 4 × 33 cl', 1320, 'ml', null, 1320, null],
  ['1 st 150 g', 150, 'g', null, 150, null],
  ['16 sachets de 22 g', null, null, null, null, 'ambigu'],
  ['6-pack 40 g', null, null, null, null, 'ambigu'],
  ['Ahlgrens 24 bitar 125 g', null, null, null, null, 'ambigu'],
  ['2 x sachets 100 g', null, null, null, null, 'ambigu'],
  ['155 g', 155, 'g', null, 155, null],
  ['460 g', 460, 'g', null, 460, null],
  ['2 x 1,5 kg', 3000, 'g', null, 3000, null],
  ['240 g (6 × 40 g)', 240, 'g', null, 240, null],
  ['125 g (79 g égoutté)', 125, 'g', 79, 125, null],
  ['185 g, égoutté : 130 g', 185, 'g', 130, 185, null],
  // N2 : le poids net se lit hors de la mention du poids égoutté.
  ['égoutté : 79 g, 125 g', 125, 'g', 79, 125, null],
  ['79 g égoutté', null, null, null, null, 'illisible'],
  // N3 : une addition est ambiguë ; N1 : nombre de pièces devant un lot lisible, laissé ambigu (rien d'inventé).
  ['2 x 150 g + 1 x 100 g', null, null, null, null, 'ambigu'],
  ['500 g + 20 % offert', null, null, null, null, 'ambigu'],
  ['Daim 3-pack 3 x 28 g', null, null, null, null, 'ambigu'],
  ['7up 33 cl', 330, 'ml', null, 330, null],
  ['Coca-Cola 6 x 33 cl', 1980, 'ml', null, 1980, null],
  ['Marabou 3 smaker 200 g', 200, 'g', null, 200, null],
  // N6 : addition avant le poids ; N5 : « + pant » ignoré ; N4 : lot avec poids égoutté.
  ['+ 500 g', null, null, null, null, 'ambigu'],
  ['33 cl + pant', 330, 'ml', null, 330, null],
  ['Coca-Cola 6 x 33 cl + pant', 1980, 'ml', null, 1980, null],
  ['3 x 125 g (79 g égoutté)', 375, 'g', null, 375, 'ambigu'],
  ['1 kg (égoutté 600 g)', 1000, 'g', 600, 1000, null],
  ['1,2 kg', 1200, 'g', null, 1200, null],
  ['1.5 kg', 1500, 'g', null, 1500, null],
  ['0,5 g', 0.5, 'g', null, 0.5, null],
  ['33 cl', 330, 'ml', null, 330, null],
  ['6 x 33 cl', 1980, 'ml', null, 1980, null],
  ['2 x 1,5 l', 3000, 'ml', null, 3000, null],
  ['1 l', 1000, 'ml', null, 1000, null],
  ['1 litre', 1000, 'ml', null, 1000, null],
  ['5 dl', 500, 'ml', null, 500, null],
  ['Daim 460 g', 460, 'g', null, 460, null],
  ['Box 200 g', 200, 'g', null, 200, null],
  ['200 g ', 200, 'g', null, 200, null],
  ['≈ 1,1 kg', null, 'g', null, 1100, 'approximatif'],
  ['environ 200 g', null, 'g', null, 200, 'approximatif'],
  ['ca 300 g', null, 'g', null, 300, 'approximatif'],
  ['ca. 300 g', null, 'g', null, 300, 'approximatif'],
  ['~250 g', null, 'g', null, 250, 'approximatif'],
  ['ungefär 300 g', null, 'g', null, 300, 'approximatif'],
  ['', null, null, null, null, 'sans_poids'],
  ['   ', null, null, null, null, 'sans_poids'],
  [null, null, null, null, null, 'sans_poids'],
  ['20 serviettes · 33 × 33 cm', null, null, null, null, 'illisible'],
  ['Marabou 2 pièces', null, null, null, null, 'illisible'],
  ['lot de 3', null, null, null, null, 'illisible'],
  ['0 g', null, null, null, null, 'illisible'],
  ['2000 kg', null, null, null, null, 'illisible'],
];

test('quantite_lue : poids, lots, égoutté, approximatif, illisible', async () => {
  for (const [texte, nette, unite, egouttee, brute, motif] of CAS) {
    const r = await valeur(db, 'SELECT nette, unite, egouttee, brute, motif FROM public.quantite_lue($1)', [texte]);
    assert.deepEqual([nb(r.nette), r.unite, nb(r.egouttee), nb(r.brute), r.motif], [nette, unite, egouttee, brute, motif], String(texte));
  }
});

/* Lecteur logistique de Supply (poidsNetGrammes, en production) : même poids
   brut sur toute la table, sauf les écarts listés ici, tous en faveur de la
   base (unités qu'il ne lit pas, plafond de 100 kg, multiplicateurs après le
   poids enchaînés). Supply passera sur poids_brut_g. */
const ANO = chargerTs('src/lib/supply/socle/anomalies.ts');
const ECARTS_SUPPLY = {
  '200 grammes': null, '200 gr': null, '100 grams': null, '100 Grams': null, '5 dl': null, '1 litre': null,
  '2000 kg': 2000000,
  '40 g × 6 × 3': 240, // un seul multiplicateur lu après le poids
  'égoutté : 79 g, 125 g': 79, // N2 : Supply lit le poids égoutté comme poids net
  '79 g égoutté': 79, // base : pas de poids net indiqué, illisible
  '2 x 150 g + 1 x 100 g': 300, // N3 : Supply ignore l'addition ; base : ambigu
  '500 g + 20 % offert': 500, // base : ambigu
  'Daim 3-pack 3 x 28 g': 84, // N1 : Supply lit 84 g (juste ici) ; base : ambigu, à vérifier, rien d'inventé
  '+ 500 g': 500, // N6 : base : ambigu
};
test('parité : poids brut de la base = lecteur logistique de Supply, écarts listés', () => {
  const ecarts = {};
  for (const [texte, , , , brute] of CAS) {
    const s = ANO.poidsNetGrammes(texte);
    if (s !== brute) ecarts[texte] = s;
  }
  assert.deepEqual(ecarts, ECARTS_SUPPLY);
});

test('parité : lireQuantite (textes des concurrents) suit la même règle que la base', () => {
  for (const [texte, nette, unite, egouttee, , motif] of CAS) {
    const attendu = nette === null || motif !== null ? null : { quantite: egouttee ?? nette, unite };
    const q = Q.lireQuantite(texte);
    assert.deepEqual(q && { quantite: q.quantite, unite: q.unite }, attendu, String(texte));
  }
});

const A = await produit('Bilar', '100 g');
const B = await produit('Delicato', '240 g (6 × 40 g)');
const C = await produit('Grebbestads', '125 g (79 g égoutté)');
const D = await produit('Choklad', '≈ 1,1 kg');
const J = await produit('Saft', '33 cl');

test('produit simple : fiche lue, égoutté pour le prix à l’unité, approximatif sans prix', async () => {
  assert.deepEqual(await etat(A), { net: 100, unite: 'g', origine: 'fiche', pu: 100, motif: null, brut: 100, brutOrigine: 'fiche', weight: '100 g' });
  assert.deepEqual(await etat(C), { net: 125, unite: 'g', origine: 'fiche', pu: 79, motif: null, brut: 125, brutOrigine: 'fiche', weight: '125 g (79 g égoutté)' });
  assert.deepEqual(await etat(D), { net: null, unite: null, origine: null, pu: null, motif: 'approximatif', brut: 1100, brutOrigine: 'fiche', weight: '≈ 1,1 kg' });
  const vide = await produit('Sans poids', null);
  assert.deepEqual(await etat(vide), { net: null, unite: null, origine: null, pu: null, motif: 'sans_poids', brut: null, brutOrigine: null, weight: null });
  const lotEgoutte = await produit('Lot de conserves', '3 x 125 g (79 g égoutté)');
  assert.deepEqual(await etat(lotEgoutte), { net: 375, unite: 'g', origine: 'fiche', pu: null, motif: 'ambigu', brut: 375, brutOrigine: 'fiche', weight: '3 x 125 g (79 g égoutté)' },
    'N4 : poids net et brut gardés, pas de prix à l’unité (égoutté par boîte ou pour le lot ?)');
  const pack = await produit('Pack de ce lot', null, { lot: [[lotEgoutte, 2]] });
  assert.deepEqual([(await etat(pack)).net, (await etat(pack)).pu, (await etat(pack)).motif], [750, null, 'ambigu'], 'le motif suit dans un lot du même produit');
});

let BOX, PACK;
test('lot hétérogène : poids net = composition, poids brut = weight saisi, pas de prix au kilo', async () => {
  BOX = await produit('Box', '700 g', { tags: ['box'], lot: [[A, 1], [B, 1], [C, 2]] });
  assert.deepEqual(await etat(BOX), { net: 590, unite: 'g', origine: 'composition', pu: null, motif: 'lot_heterogene', brut: 700, brutOrigine: 'fiche', weight: '700 g' });
});

test('lot d’un seul produit : prix à l’unité sur n × le composant (égoutté compris)', async () => {
  PACK = await produit('Pack Bilar', null, { lot: [[A, 3]] });
  assert.deepEqual(await etat(PACK), { net: 300, unite: 'g', origine: 'composition', pu: 300, motif: null, brut: 300, brutOrigine: 'composition', weight: null });
  const conserves = await produit('Pack conserves', '260 g', { lot: [[C, 2]] });
  assert.deepEqual(await etat(conserves), { net: 250, unite: 'g', origine: 'composition', pu: 158, motif: null, brut: 260, brutOrigine: 'fiche', weight: '260 g' });
});

test('recalcul automatique : composition puis poids d’un composant ; weight jamais réécrit', async () => {
  await db.query(`UPDATE public.products SET bundle_items = $2::jsonb WHERE id = $1`, [BOX, JSON.stringify([{ product_id: A, qty: 1 }, { product_id: C, qty: 2 }])]);
  assert.equal((await etat(BOX)).net, 350);
  await db.query(`UPDATE public.products SET weight = '110 g' WHERE id = $1`, [A]);
  const box = await etat(BOX);
  assert.deepEqual([box.net, box.brut, box.weight], [360, 700, '700 g'], 'le poids brut saisi de la box reste');
  const pack = await etat(PACK);
  assert.deepEqual([pack.net, pack.pu, pack.brut], [330, 330, 330]);
});

test('lot : composant approximatif, absent, unités mêlées, tag box sans composition', async () => {
  const approx = await produit('Pack choklad', null, { lot: [[D, 2]] });
  assert.deepEqual(await etat(approx), { net: null, unite: null, origine: null, pu: null, motif: 'composant_sans_quantite', brut: 2200, brutOrigine: 'composition', weight: null });
  const E = await produit('Éphémère', '50 g');
  const absent = await produit('Pack éphémère', null, { lot: [[E, 2]] });
  assert.equal((await etat(absent)).net, 100);
  await db.query('DELETE FROM public.products WHERE id = $1', [E]);
  assert.deepEqual(await etat(absent), { net: null, unite: null, origine: null, pu: null, motif: 'composant_absent', brut: null, brutOrigine: null, weight: null });
  const F = await produit('Éphémère 2', '30 g');
  const mixteAbsent = await produit('Box éphémère', null, { lot: [[A, 1], [F, 1]] });
  assert.equal((await etat(mixteAbsent)).motif, 'lot_heterogene');
  await db.query('DELETE FROM public.products WHERE id = $1', [F]);
  assert.deepEqual(await etat(mixteAbsent), { net: null, unite: null, origine: null, pu: null, motif: 'composant_absent', brut: null, brutOrigine: null, weight: null },
    'lot de produits différents : un composant supprimé passe avant « lot hétérogène »');
  const melange = await produit('Fika', null, { lot: [[A, 1], [J, 1]] });
  assert.deepEqual(await etat(melange), { net: null, unite: null, origine: null, pu: null, motif: 'lot_heterogene', brut: 440, brutOrigine: 'composition', weight: null },
    'grammes et millilitres : pas de total net ; le brut les additionne');
  const nue = await produit('Box Grande', '2010 g', { tags: ['box'] });
  assert.deepEqual(await etat(nue), { net: null, unite: null, origine: null, pu: null, motif: 'lot_sans_composition', brut: 2010, brutOrigine: 'fiche', weight: '2010 g' });
});

test('box dans une box, composition circulaire détectée', async () => {
  const dedans = await produit('Box dans box', '1 kg', { lot: [[BOX, 1], [A, 1]] });
  assert.deepEqual([(await etat(dedans)).net, (await etat(dedans)).brut], [470, 1000]);
  const X = '00000000-0000-4000-8000-00000000000a';
  const Y = '00000000-0000-4000-8000-00000000000b';
  await produit('X', null, { id: X, lot: [[Y, 1]] });
  assert.equal((await etat(X)).motif, 'composant_absent');
  await produit('Y', null, { id: Y, lot: [[X, 1]] });
  assert.equal((await etat(Y)).motif, 'composition_circulaire');
  assert.equal((await etat(X)).motif, 'composition_circulaire', 'X recalculé quand Y apparaît');
  const Z = '00000000-0000-4000-8000-00000000000c';
  await produit('Z', '300 g', { id: Z, lot: [[Z, 1]] });
  assert.deepEqual([(await etat(Z)).motif, (await etat(Z)).net, (await etat(Z)).brut], ['composition_circulaire', null, 300]);
});

test('saisie à la main écrasée ; une écriture de stock ne change rien', async () => {
  await db.query(`UPDATE public.products SET quantite_nette = 9999, prix_unitaire_motif = 'illisible', poids_brut_g = 1 WHERE id = $1`, [A]);
  assert.deepEqual(await etat(A), { net: 110, unite: 'g', origine: 'fiche', pu: 110, motif: null, brut: 110, brutOrigine: 'fiche', weight: '110 g' });
  const avant = await etat(BOX);
  await db.query('UPDATE public.products SET stock = 7, track_stock = true WHERE id = $1', [A]);
  assert.deepEqual(await etat(BOX), avant);
});

test('une erreur de calcul ne bloque jamais l’écriture du produit', async () => {
  await db.exec(`CREATE OR REPLACE FUNCTION public.produit_quantites(p_id uuid, p_weight text, p_tags text[], p_bundle jsonb, p_chemin uuid[] DEFAULT '{}',
    OUT quantite_nette numeric, OUT quantite_unite text, OUT quantite_origine text, OUT quantite_prix_unitaire numeric, OUT prix_unitaire_motif text,
    OUT poids_brut_g numeric, OUT poids_brut_origine text) LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'panne simulée'; END $$`);
  await db.query('UPDATE public.products SET stock = 3, weight = $2 WHERE id = $1', [C, '130 g']);
  const c = await etat(C);
  assert.deepEqual([c.weight, c.net, c.pu], ['130 g', 125, 79], 'stock et weight écrits, calcul précédent gardé');
  const n = await produit('Nouveau pendant la panne', '90 g');
  assert.equal((await etat(n)).net, null);
  await db.exec(haut);
  assert.deepEqual([(await etat(C)).net, (await etat(C)).pu, (await etat(n)).net], [130, 130, 90], 'la réapplication recalcule tout (plus d’égoutté dans « 130 g »)');
});

test('réapplication : ni date de modification, ni journal Supply, ni masquage touchés', async () => {
  const lignes = async () => (await db.query(`SELECT id, updated_at::text AS u, is_active, tags FROM public.products ORDER BY id`)).rows;
  const journal = async () => Number((await valeur(db, 'SELECT count(*) AS n FROM supply.journal_publication')).n);
  const [avant, j] = [await lignes(), await journal()];
  await db.exec(haut);
  assert.deepEqual(await lignes(), avant);
  assert.equal(await journal(), j);
});

test('droits : fonctions réservées à service_role, colonnes invisibles à anon (055)', async () => {
  const peut = async (role, fn) => (await valeur(db, `SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [role, fn])).ok;
  for (const fn of ['public.quantite_lue(text)', 'public.produit_quantites(uuid, text, text[], jsonb, uuid[])',
    'public.quantites_produit_calculer()', 'public.quantites_lots_rafraichir()']) {
    assert.equal(await peut('anon', fn), false, fn);
    assert.equal(await peut('authenticated', fn), false, fn);
  }
  assert.equal(await peut('service_role', 'public.quantite_lue(text)'), true);
  const colonne = async (role) => (await valeur(db, `SELECT has_column_privilege($1, 'public.products', 'quantite_nette', 'SELECT') AS ok`, [role])).ok;
  assert.equal(await colonne('anon'), false);
});

test('retour arrière puis réapplication', async () => {
  await db.exec(bas);
  const cols = async () => Number((await valeur(db, `SELECT count(*) AS n FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name IN ('quantite_nette', 'quantite_unite', 'quantite_origine',
      'quantite_prix_unitaire', 'prix_unitaire_motif', 'poids_brut_g', 'poids_brut_origine')`)).n);
  assert.equal(await cols(), 0);
  await db.query('UPDATE public.products SET stock = 4, weight = $2 WHERE id = $1', [A, '120 g']);
  assert.equal((await valeur(db, 'SELECT weight FROM public.products WHERE id = $1', [A])).weight, '120 g');
  await db.exec(bas);
  await db.exec(haut);
  assert.equal(await cols(), 7);
  assert.deepEqual([(await etat(A)).net, (await etat(BOX)).net, (await etat(PACK)).pu], [120, 380, 360], 'écrit sans déclencheur, recalculé à la réapplication');
});
