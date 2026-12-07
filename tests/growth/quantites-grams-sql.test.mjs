import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { base, racine, valeur } from './base-pglite.mjs';

/* Migration 20261207210000 : l'unité « grams » est lue. Seuls les produits
   dont le résultat change sont réécrits, sans date de modification ni
   journal Supply. Base PGlite éphémère, produits fictifs. */

const db = await base();
const lire = (chemin) => readFile(resolve(racine, chemin), 'utf8');
const haut = await lire('supabase/migrations/20261207210000_conversion_quantites_grams.sql');
const bas = await lire('supabase/rollback/20261207210000_conversion_quantites_grams_down.sql');

const nb = (v) => (v === null || v === undefined ? null : Number(v));
const etat = async (id) => {
  const r = await valeur(db, `SELECT quantite_nette, quantite_prix_unitaire, prix_unitaire_motif, poids_brut_g FROM public.products WHERE id = $1`, [id]);
  return [nb(r.quantite_nette), nb(r.quantite_prix_unitaire), r.prix_unitaire_motif, nb(r.poids_brut_g)];
};
const produit = async (nom, weight, { tags = [], lot = null, actif = true } = {}) => (await valeur(db,
  `INSERT INTO public.products (name_sv, name_fr, name_en, price, weight, tags, bundle_items, is_active)
   VALUES ($1, $1, $1, 4.9, $2, $3, $4::jsonb, $5) RETURNING id`,
  [nom, weight, tags, lot === null ? null : JSON.stringify(lot.map(([p, q]) => ({ product_id: p, qty: q }))), actif])).id;
const lignes = async () => (await db.query(`SELECT id, xmin::text AS x, updated_at::text AS u, is_active, tags FROM public.products ORDER BY id`)).rows;
const journal = async () => Number((await valeur(db, 'SELECT count(*) AS n FROM supply.journal_publication')).n);

const G = await produit('Fèves grillées', '100 grams', { actif: false });
const H = await produit('Bilar', '100 g');
const PACK = await produit('Pack fèves', null, { lot: [[G, 2]] });
const BOX = await produit('Box', '400 g', { tags: ['box'], lot: [[G, 1], [H, 1]] });

test('base à jour : « 100 grams » lu, lots compris', async () => {
  assert.deepEqual(await etat(G), [100, 100, null, 100]);
  assert.deepEqual(await etat(PACK), [200, 200, null, 200]);
  assert.deepEqual(await etat(BOX), [200, null, 'lot_heterogene', 400]);
});

test('retour arrière : « grams » redevient illisible, produits recalculés', async () => {
  const j = await journal();
  await db.exec(bas);
  assert.deepEqual(await etat(G), [null, null, 'illisible', null]);
  assert.deepEqual(await etat(PACK), [null, null, 'composant_sans_quantite', null]);
  assert.deepEqual(await etat(BOX), [null, null, 'lot_heterogene', 400]);
  assert.deepEqual(await etat(H), [100, 100, null, 100]);
  assert.equal(await journal(), j);
});

test('application : seuls les produits dont le résultat change sont réécrits, sans date ni journal', async () => {
  const avant = await lignes();
  const j = await journal();
  await db.exec(haut);
  const apres = await lignes();
  const reecrits = new Set(apres.filter((l, i) => l.x !== avant[i].x).map(l => l.id));
  assert.deepEqual([...reecrits].sort(), [G, PACK, BOX].sort(), 'H et les produits du seed ne sont pas réécrits');
  assert.deepEqual(apres.map(({ x, ...l }) => l), avant.map(({ x, ...l }) => l), 'date de modification, actif et tags inchangés');
  assert.equal(await journal(), j);
  assert.deepEqual(await etat(G), [100, 100, null, 100]);
  assert.deepEqual(await etat(PACK), [200, 200, null, 200]);
  assert.deepEqual(await etat(BOX), [200, null, 'lot_heterogene', 400]);
});

test('réapplication : rien n’est réécrit', async () => {
  const avant = await lignes();
  await db.exec(haut);
  assert.deepEqual(await lignes(), avant);
});

test('droits : quantite_lue reste réservée à service_role', async () => {
  const peut = async (role) => (await valeur(db, `SELECT has_function_privilege($1, 'public.quantite_lue(text)', 'EXECUTE') AS ok`, [role])).ok;
  assert.equal(await peut('anon'), false);
  assert.equal(await peut('authenticated'), false);
  assert.equal(await peut('service_role'), true);
});
