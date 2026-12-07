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

// Contre-audit Conversion du 07/12 (données fictives) : une table protégée
// peut fuir par une vue, une vue matérialisée ou un droit par colonne.
test('vues, vues matérialisées et droits par colonne : repérés ; vue security_invoker : non', async () => {
  await db.exec(`
    CREATE TABLE public.zz_secret (id int, prive text);
    ALTER TABLE public.zz_secret ENABLE ROW LEVEL SECURITY;
    INSERT INTO public.zz_secret VALUES (1, 'fictif');
    CREATE VIEW public.zz_vue AS SELECT * FROM public.zz_secret;
    GRANT SELECT ON public.zz_vue TO anon;
    CREATE VIEW public.zz_vue_invoker WITH (security_invoker = true) AS SELECT * FROM public.zz_secret;
    GRANT SELECT ON public.zz_vue_invoker TO anon;
    CREATE MATERIALIZED VIEW public.zz_mat AS SELECT * FROM public.zz_secret;
    GRANT SELECT ON public.zz_mat TO authenticated;
    CREATE TABLE public.zz_colonnes (id int, prive text);
    GRANT SELECT (id, prive) ON public.zz_colonnes TO anon;
    CREATE TABLE public.zz_fermee_colonnes (id int);
    ALTER TABLE public.zz_fermee_colonnes ENABLE ROW LEVEL SECURITY;
    GRANT SELECT (id) ON public.zz_fermee_colonnes TO anon;`);
  const e = (await sante()).exposees_sans_rls;
  assert.ok(e.includes('public.zz_vue (vue)'), 'vue sans security_invoker');
  assert.ok(e.includes('public.zz_mat (vue matérialisée)'), 'vue matérialisée');
  assert.ok(e.includes('public.zz_colonnes'), 'droit par colonne sur une table sans RLS');
  assert.ok(!e.some(n => n.startsWith('public.zz_vue_invoker')), 'security_invoker : la RLS de la table s’applique');
  assert.ok(!e.includes('public.zz_secret'), 'table protégée sans droit');
  assert.ok(!e.includes('public.zz_fermee_colonnes'), 'droit par colonne mais RLS active');
  await db.exec(`DROP VIEW public.zz_vue, public.zz_vue_invoker; DROP MATERIALIZED VIEW public.zz_mat;
                 DROP TABLE public.zz_secret, public.zz_colonnes, public.zz_fermee_colonnes;`);
});

test('security_invoker sous toutes ses écritures ; fonctions de déclencheur ignorées', async () => {
  await db.exec(`
    CREATE TABLE public.zz_base (id int);
    ALTER TABLE public.zz_base ENABLE ROW LEVEL SECURITY;
    CREATE VIEW public.zz_on WITH (security_invoker = on) AS SELECT * FROM public.zz_base;
    CREATE VIEW public.zz_un WITH (security_invoker = 1) AS SELECT * FROM public.zz_base;
    CREATE VIEW public.zz_yes WITH (security_invoker = yes) AS SELECT * FROM public.zz_base;
    CREATE VIEW public.zz_off WITH (security_invoker = off) AS SELECT * FROM public.zz_base;
    GRANT SELECT ON public.zz_on, public.zz_un, public.zz_yes, public.zz_off TO anon;
    CREATE FUNCTION public.zz_decl() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS 'BEGIN RETURN NEW; END';
    CREATE FUNCTION public.zz_rpc() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1';
    GRANT EXECUTE ON FUNCTION public.zz_decl(), public.zz_rpc() TO anon;`);
  const s = await sante();
  const vues = s.exposees_sans_rls.filter(n => n.startsWith('public.zz_'));
  assert.deepEqual(vues, ['public.zz_off (vue)'], 'on, 1 et yes protègent ; off non');
  assert.ok(s.definer_anon.includes('public.zz_rpc'));
  assert.ok(!s.definer_anon.includes('public.zz_decl'), 'fonction de déclencheur : pas appelable par l’API');
  await db.exec(`DROP VIEW public.zz_on, public.zz_un, public.zz_yes, public.zz_off; DROP TABLE public.zz_base;
                 DROP FUNCTION public.zz_decl(), public.zz_rpc();`);
});

test('v_campaign_stats : fermée après 20261207150000, rouverte par son retour arrière, refermée ensuite', async () => {
  const vue = 'public.v_campaign_stats (vue)';
  assert.ok(!(await sante()).exposees_sans_rls.includes(vue));
  // row_security à on comme derrière l'API (la base de test le met à off).
  await db.exec('SET row_security = on; SET ROLE anon');
  try { await assert.rejects(db.query('SELECT * FROM public.v_campaign_stats'), /permission denied/); }
  finally { await db.exec('RESET ROLE; RESET row_security'); }
  const haut = await readFile(resolve(racine, 'supabase/migrations/20261207150000_securite_v_campaign_stats.sql'), 'utf8');
  const bas = await readFile(resolve(racine, 'supabase/rollback/20261207150000_securite_v_campaign_stats_down.sql'), 'utf8');
  await db.exec(bas);
  assert.ok((await sante()).exposees_sans_rls.includes(vue), 'état d’origine : repérée par le contrôle');
  await db.exec(haut);
  await db.exec(haut);
  assert.ok(!(await sante()).exposees_sans_rls.includes(vue));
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
