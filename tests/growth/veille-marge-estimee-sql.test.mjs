import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { base, racine, valeur } from './base-pglite.mjs';

/* Migrations 122 et 124 : origine de marge « estimee_c06 » acceptée par
   growth.concurrence_positions, une seule contrainte sur la colonne (122) ;
   libellé du seuil C06 (124) ; retours arrière (124 puis 122) sans marge
   « estimée » présentée comme réelle ni proposition sans marge ; réapplication. */

const db = await base();
const lire = (chemin) => readFile(resolve(racine, chemin), 'utf8');
const haut122 = await lire('supabase/migrations/122_growth_veille_marge_estimee.sql');
const bas122 = await lire('supabase/rollback/122_growth_veille_marge_estimee_down.sql');
const haut124 = await lire('supabase/migrations/124_growth_veille_libelle_seuil.sql');
const bas124 = await lire('supabase/rollback/124_growth_veille_libelle_seuil_down.sql');
const produit = (await valeur(db, `INSERT INTO public.products (name_sv, name_fr, name_en, price) VALUES ('Daim', 'Daim', 'Daim', 4.4) RETURNING id`)).id;

const position = (jour, source, marge, reco = 'maintenir') => db.query(
  `INSERT INTO growth.concurrence_positions (boutique_id, jour, product_id, notre_prix_eur, notre_livre_eur, en_stock, concurrents, concurrents_en_stock,
     base_comparaison, position, marge_unitaire_eur, marge_pct, marge_source, recommandation, prix_propose_eur, seuil_volume_pct, effet_90j_eur, details)
   VALUES ('sc', $1, $2, 4.4, 4.4, true, 2, 2, 'prix_article', 'plus_cher', $3, $4, $5, $6, $7, $8, $9, $10)`,
  [jour, produit, marge, marge === null ? null : 30, source, reco,
    reco === 'maintenir' ? null : 3.9, reco === 'maintenir' ? null : 40, reco === 'maintenir' ? null : -15,
    JSON.stringify(reco === 'maintenir' ? { motifs: [] } : { motifs: [], marge_apres_eur: 0.82, taux_contribution: 0.3, median: 4 })]);
const contraintes = async () => Number((await valeur(db, `SELECT count(*) AS n FROM pg_constraint
  WHERE conrelid = 'growth.concurrence_positions'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%marge_source%'`)).n);
const libelle = async () => (await valeur(db, `SELECT comment FROM growth.settings WHERE boutique_id = 'sc' AND key = 'mie.veille_c06_lignes_min'`)).comment;
const LIBELLE_118 = 'Veille : lignes réalisées (C06, Supply) minimales pour employer la marge réelle';

test('122 : « estimee_c06 » accepté, valeurs inconnues refusées, une seule contrainte', async () => {
  assert.equal(await contraintes(), 1, 'l’ancienne contrainte de 118 est remplacée, pas doublée');
  await position('2026-12-05', 'estimee_c06', 1.32, 'baisse_possible');
  await position('2026-12-06', 'reelle_c06', 1.32, 'baisse_possible');
  // Recommandations qui ne dépendent pas (ou pas toutes) de la marge.
  await position('2026-12-01', 'estimee_c06', 1.32, 'hausse_possible');
  await position('2026-12-02', 'estimee_c06', 1.32, 'differenciation');
  await position('2026-12-03', 'estimee_c06', 1.32, 'a_documenter');
  await assert.rejects(position('2026-12-07', 'devinee', 1), /check constraint/);
});

test('124 : libellé du seuil (calculables, réelles ou estimées), retour arrière, réapplication', async () => {
  assert.match(await libelle(), /réelle ou estimée/);
  await db.exec(bas124);
  assert.equal(await libelle(), LIBELLE_118, 'libellé de 118 rétabli');
  await db.exec(haut124);
  await db.exec(haut124);
  assert.match(await libelle(), /réelle ou estimée/);
});

test('122 : retour arrière (estimées → inconnue, proposition retirée), puis réapplication ré-exécutable', async () => {
  await db.exec(bas124);
  await db.exec(bas122);
  const lignes = (await db.query(`SELECT jour::text AS j, marge_source AS s, marge_unitaire_eur AS m, marge_pct AS p, recommandation AS r,
                                         prix_propose_eur AS pp, seuil_volume_pct AS sv, effet_90j_eur AS e, details AS d
                                    FROM growth.concurrence_positions WHERE product_id = $1 ORDER BY jour`, [produit])).rows;
  const jour = j => lignes.find(l => l.j === j);
  const [est, reel] = [jour('2026-12-05'), jour('2026-12-06')];
  assert.deepEqual([est.s, est.m, est.p, est.r, est.pp, est.sv, est.e], ['inconnue', null, null, 'maintenir', null, null, null],
    'une marge estimée ne devient jamais « réelle », et aucune baisse n’est proposée sans marge connue');
  assert.deepEqual(est.d, { motifs: [], median: 4 }, 'marge après et taux retirés, le reste des détails gardé');
  // Comme l'ancien code : la hausse reste proposée (prix et effet), sans seuil de volume ; les autres ne bougent pas.
  const hausse = jour('2026-12-01');
  assert.deepEqual([hausse.s, hausse.m, hausse.r, Number(hausse.pp), hausse.sv, Number(hausse.e)], ['inconnue', null, 'hausse_possible', 3.9, null, -15]);
  assert.deepEqual([jour('2026-12-02').r, jour('2026-12-03').r], ['differenciation', 'a_documenter'], 'indépendantes de la marge : gardées');
  assert.ok(lignes.every(l => l.s !== 'estimee_c06'));
  assert.deepEqual([reel.j, reel.s, reel.r, reel.m === null, reel.d.marge_apres_eur], ['2026-12-06', 'reelle_c06', 'baisse_possible', false, 0.82], 'la réelle est intacte');
  await assert.rejects(position('2026-12-07', 'estimee_c06', 1), /check constraint/, 'contrainte de 118 rétablie');
  assert.equal(await contraintes(), 1);
  assert.equal(await libelle(), LIBELLE_118);
  await db.exec(haut122);
  await db.exec(haut122);
  await db.exec(haut124);
  assert.equal(await contraintes(), 1, 'ré-exécutable');
  await position('2026-12-07', 'estimee_c06', 1.32);
});
