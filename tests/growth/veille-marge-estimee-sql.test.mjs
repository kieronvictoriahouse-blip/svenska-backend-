import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { base, racine, valeur } from './base-pglite.mjs';

/* Migration 122 : origine de marge « estimee_c06 » acceptée par
   growth.concurrence_positions ; une seule contrainte sur la colonne ;
   retour arrière sans marge « estimée » présentée comme réelle ; réapplication. */

const db = await base();
const haut = await readFile(resolve(racine, 'supabase/migrations/122_growth_veille_marge_estimee.sql'), 'utf8');
const bas = await readFile(resolve(racine, 'supabase/rollback/122_growth_veille_marge_estimee_down.sql'), 'utf8');
const produit = (await valeur(db, `INSERT INTO public.products (name_sv, name_fr, name_en, price) VALUES ('Daim', 'Daim', 'Daim', 4.4) RETURNING id`)).id;

const position = (jour, source, marge) => db.query(
  `INSERT INTO growth.concurrence_positions (boutique_id, jour, product_id, notre_prix_eur, notre_livre_eur, en_stock, concurrents, concurrents_en_stock,
     base_comparaison, position, marge_unitaire_eur, marge_pct, marge_source, recommandation)
   VALUES ('sc', $1, $2, 4.4, 4.4, true, 2, 2, 'prix_article', 'dans_le_marche', $3, $4, $5, 'maintenir')`,
  [jour, produit, marge, marge === null ? null : 30, source]);
const contraintes = async () => Number((await valeur(db, `SELECT count(*) AS n FROM pg_constraint
  WHERE conrelid = 'growth.concurrence_positions'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%marge_source%'`)).n);

test('122 : « estimee_c06 » accepté, valeurs inconnues refusées, une seule contrainte', async () => {
  assert.equal(await contraintes(), 1, 'l’ancienne contrainte de 118 est remplacée, pas doublée');
  await position('2026-12-05', 'estimee_c06', 1.32);
  await position('2026-12-06', 'reelle_c06', 1.32);
  await assert.rejects(position('2026-12-07', 'devinee', 1), /check constraint/);
});

test('122 : retour arrière (estimées → inconnue, montants vidés), puis réapplication ré-exécutable', async () => {
  await db.exec(bas);
  const lignes = (await db.query(`SELECT jour::text AS j, marge_source AS s, marge_unitaire_eur AS m, marge_pct AS p
                                    FROM growth.concurrence_positions WHERE product_id = $1 ORDER BY jour`, [produit])).rows;
  assert.deepEqual(lignes.map(l => [l.j, l.s, l.m === null, l.p === null]), [
    ['2026-12-05', 'inconnue', true, true],
    ['2026-12-06', 'reelle_c06', false, false],
  ], 'une marge estimée ne devient jamais « réelle » ; la réelle est intacte');
  await assert.rejects(position('2026-12-07', 'estimee_c06', 1), /check constraint/, 'contrainte de 118 rétablie');
  assert.equal(await contraintes(), 1);
  await db.exec(haut);
  await db.exec(haut);
  assert.equal(await contraintes(), 1, 'ré-exécutable');
  await position('2026-12-07', 'estimee_c06', 1.32);
});
