import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { base, racine } from './base-pglite.mjs';

/* Migration 120 : deux tâches quotidiennes et des réglages, rien d'autre ;
   ré-exécutable ; retour arrière propre. */

const db = await base();
const un = async (sql, params) => (await db.query(sql, params)).rows[0];
const haut = await readFile(resolve(racine, 'supabase/migrations/120_growth_seo_shp.sql'), 'utf8');
const bas = await readFile(resolve(racine, 'supabase/rollback/120_growth_seo_shp_down.sql'), 'utf8');

test('tâches SEO et SHP posées, quotidiennes, sur leur moteur', async () => {
  const r = (await db.query(`SELECT code, engine, cadence, enabled FROM growth.jobs WHERE boutique_id = 'sc' AND code IN ('seo.detecteurs', 'shp.diagnostics') ORDER BY code`)).rows;
  assert.deepEqual(r, [
    { code: 'seo.detecteurs', engine: 'SEO', cadence: 'daily', enabled: true },
    { code: 'shp.diagnostics', engine: 'SHP', cadence: 'daily', enabled: true },
  ]);
  const moteurs = (await db.query(`SELECT code FROM growth.engines WHERE boutique_id = 'sc' AND code IN ('SEO', 'SHP') ORDER BY code`)).rows.map(x => x.code);
  assert.deepEqual(moteurs, ['SEO', 'SHP'], 'moteurs déjà déclarés par le socle');
});

test('réglages : valeurs lisibles par le code (nombres, tableau, texte)', async () => {
  const v = Object.fromEntries((await db.query(`SELECT key, value FROM growth.settings WHERE boutique_id = 'sc' AND (key LIKE 'seo.%' OR key LIKE 'shp.%')`)).rows.map(r => [r.key, r.value]));
  assert.equal(v['seo.pays'], 'fra');
  assert.equal(v['seo.ctr_position_max'], 7.9);
  assert.equal(v['seo.ctr_courbe'].length, 10);
  assert.equal(v['shp.impressions_min'], 100);
  assert.equal(v['seo.contribution_lignes_min'], 30);
  assert.equal(Object.keys(v).length, 11);
});

test('ré-exécutable : un réglage modifié par le titulaire n’est pas écrasé', async () => {
  await db.exec(`UPDATE growth.settings SET value = '200' WHERE boutique_id = 'sc' AND key = 'seo.ctr_impressions_min'`);
  await db.exec(haut);
  assert.equal(Number((await un(`SELECT value FROM growth.settings WHERE boutique_id = 'sc' AND key = 'seo.ctr_impressions_min'`)).value), 200);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.jobs WHERE code IN ('seo.detecteurs', 'shp.diagnostics')`)).n), 2);
});

test('retour arrière puis réapplication', async () => {
  await db.exec(bas);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.jobs WHERE code IN ('seo.detecteurs', 'shp.diagnostics')`)).n), 0);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.settings WHERE key LIKE 'seo.%' OR key LIKE 'shp.%'`)).n), 0);
  await db.exec(haut);
  await db.exec(haut);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.jobs WHERE code IN ('seo.detecteurs', 'shp.diagnostics')`)).n), 2);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.settings WHERE key LIKE 'seo.%' OR key LIKE 'shp.%'`)).n), 11);
  await db.close();
});
