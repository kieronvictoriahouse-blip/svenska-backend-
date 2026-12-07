import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { base, racine } from './base-pglite.mjs';

/* Santé de l'infrastructure, côté base : relevés exacts, lecture seule,
   droits réservés au service, retour arrière rejouable. */

const db = await base();
const un = async (sql, params) => (await db.query(sql, params)).rows[0];
const sante = async () => (await un(`SELECT growth.sante_infra_v1() AS s`)).s;

test('relevés : table exposée sans RLS repérée, sauvegardes lues dans system_events, taille de la base', async () => {
  let s = await sante();
  assert.ok(s.tables > 50);
  assert.ok(s.taille_mo > 0);
  const avant = s.exposees_sans_rls.length;
  await db.exec(`CREATE TABLE public.essai_ouverte (id int); GRANT SELECT ON public.essai_ouverte TO anon;
                 CREATE TABLE public.essai_fermee (id int);`);
  s = await sante();
  assert.ok(s.exposees_sans_rls.includes('public.essai_ouverte'));
  assert.ok(!s.exposees_sans_rls.includes('public.essai_fermee'), 'sans droit pour anon : fermée');
  assert.equal(s.exposees_sans_rls.length, avant + 1);
  await db.exec(`ALTER TABLE public.essai_ouverte ENABLE ROW LEVEL SECURITY`);
  assert.ok(!(await sante()).exposees_sans_rls.includes('public.essai_ouverte'), 'RLS active : plus exposée');

  await db.query(`INSERT INTO public.system_events (level, source, message, created_at) VALUES
    ('info', 'sauvegarde', 'Sauvegarde quotidienne écrite', now() - interval '3 hours'),
    ('error', 'sauvegarde', 'Sauvegarde non écrite', now() - interval '30 hours'),
    ('info', 'autre', 'x', now())`);
  s = await sante();
  assert.ok(Date.now() - Date.parse(s.sauvegarde_ok_le) < 4 * 3_600_000);
  assert.ok(Date.now() - Date.parse(s.sauvegarde_echec_le) > 29 * 3_600_000);
});

test('tâche et réglages posés ; droits : service seulement', async () => {
  const j = await un(`SELECT engine, cadence, enabled FROM growth.jobs WHERE boutique_id = 'sc' AND code = 'orc.sante_infra'`);
  assert.deepEqual(j, { engine: 'ORC', cadence: 'daily', enabled: true });
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`);
    try { await assert.rejects(db.query(`SELECT growth.sante_infra_v1()`), /permission denied/); }
    finally { await db.exec('RESET ROLE'); }
  }
});

test('retour arrière puis réapplication', async () => {
  const haut = await readFile(resolve(racine, 'supabase/migrations/20261207140000_growth_sante_infra.sql'), 'utf8');
  const bas = await readFile(resolve(racine, 'supabase/rollback/20261207140000_growth_sante_infra_down.sql'), 'utf8');
  await db.exec(bas);
  assert.equal((await un(`SELECT to_regprocedure('growth.sante_infra_v1()') AS f`)).f, null);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.jobs WHERE code = 'orc.sante_infra'`)).n), 0);
  await db.exec(haut);
  await db.exec(haut);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.jobs WHERE code = 'orc.sante_infra'`)).n), 1);
  await db.close();
});
