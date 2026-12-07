import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { base, racine, valeur } from './base-pglite.mjs';

/* Migration 121 : growth.mie_veille_economie_v2, contributions réelles ET estimées,
   lignes constatées à part ; la v1 (118) inchangée ; retour arrière propre. */

const db = await base();
const haut = await readFile(resolve(racine, 'supabase/migrations/121_growth_economie_estimee.sql'), 'utf8');
const bas = await readFile(resolve(racine, 'supabase/rollback/121_growth_economie_estimee_down.sql'), 'utf8');
const PA = 'aaaaaaaa-0000-4000-8000-000000000001';
const PB = 'bbbbbbbb-0000-4000-8000-000000000002';

test('v2 : lignes calculables (réelles + estimées), constatées à part ; v1 inchangée', async () => {
  // Vue Supply simulée (colonnes lues par les deux fonctions) ; le vrai schéma est mis de côté.
  const supplyReel = (await valeur(db, `SELECT to_regnamespace('supply') IS NOT NULL AS ok`)).ok;
  if (supplyReel) await db.exec(`ALTER SCHEMA supply RENAME TO supply_reel_test`);
  await db.exec(`CREATE SCHEMA supply;
    CREATE VIEW supply.v_product_economics_v1 AS
    SELECT * FROM (VALUES
      ('sc', '${PA}'::uuid, current_date - 5, 'web', 1380::bigint, 420::bigint, 'realized'),
      ('sc', '${PA}'::uuid, current_date - 6, 'web', 690::bigint, 200::bigint, 'estimated'),
      ('sc', '${PA}'::uuid, current_date - 6, 'web', 690::bigint, NULL::bigint, 'missing'),
      ('sc', '${PA}'::uuid, current_date - 6, 'market', 690::bigint, 210::bigint, 'estimated'),
      ('sc', '${PB}'::uuid, current_date - 7, 'web', 490::bigint, 150::bigint, 'estimated'),
      ('sc', '${PB}'::uuid, current_date - 200, 'web', 490::bigint, 150::bigint, 'estimated'),
      ('autre', '${PB}'::uuid, current_date - 7, 'web', 490::bigint, 150::bigint, 'estimated')
    ) AS t(boutique_id, product_id, jour, canal, recette_minor, contribution_minor, etat);`);
  const v2 = (await db.query(`SELECT product_id::text AS p, lignes_c06 AS l, lignes_realisees AS r, recette_minor::text AS rec, contribution_minor::text AS c
                                FROM growth.mie_veille_economie_v2('sc', 90) ORDER BY 1`)).rows;
  assert.deepEqual(v2, [
    { p: PA, l: 2, r: 1, rec: '2070', c: '620' },
    { p: PB, l: 1, r: 0, rec: '490', c: '150' },
  ], 'web, 90 jours, boutique sc ; « missing » et caisse exclus');
  const v1 = (await db.query(`SELECT product_id::text AS p, lignes_c06 AS l, contribution_minor::text AS c FROM growth.mie_veille_economie_v1('sc', 90) ORDER BY 1`)).rows;
  assert.deepEqual(v1, [{ p: PA, l: 1, c: '420' }], 'v1 : réalisées seulement, comme avant');
  // Droits : service_role seulement.
  const droits = await valeur(db, `SELECT has_function_privilege('anon', 'growth.mie_veille_economie_v2(text, integer)', 'EXECUTE') AS anon,
                                          has_function_privilege('service_role', 'growth.mie_veille_economie_v2(text, integer)', 'EXECUTE') AS svc`);
  assert.deepEqual(droits, { anon: false, svc: true });
  await db.exec(`DROP SCHEMA supply CASCADE`);
  if (supplyReel) await db.exec(`ALTER SCHEMA supply_reel_test RENAME TO supply`);
});

test('libellé du réglage, ré-exécutable, retour arrière puis réapplication', async () => {
  const lib = async () => (await valeur(db, `SELECT comment FROM growth.settings WHERE boutique_id = 'sc' AND key = 'seo.contribution_lignes_min' LIMIT 1`)).comment;
  assert.match(await lib(), /calculable/);
  await db.exec(haut);
  await db.exec(bas);
  assert.equal((await valeur(db, `SELECT to_regprocedure('growth.mie_veille_economie_v2(text, integer)') AS f`)).f, null);
  assert.ok((await valeur(db, `SELECT to_regprocedure('growth.mie_veille_economie_v1(text, integer)') AS f`)).f, 'v1 conservée');
  assert.match(await lib(), /réalisées/);
  await db.exec(haut);
  assert.ok((await valeur(db, `SELECT to_regprocedure('growth.mie_veille_economie_v2(text, integer)') AS f`)).f);
});
