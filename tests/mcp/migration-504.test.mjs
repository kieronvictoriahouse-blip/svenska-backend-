import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { base, fichier, racine, valeur } from '../growth/base-pglite.mjs';

/* Migration 504 (limites de débit, correctif 8/12) sur PGlite : mcp.consommer_appel (refus sans
   consommation, minute et journée de Paris vérifiées ensemble, compteurs rendus, droits de la clé de service
   seulement) ; valeurs de départ relevées seulement si personne ne les a changées ; retour arrière. */

const db = await base();
await db.exec(`SET TIME ZONE 'UTC'`);   // comme Supabase : la journée de Paris ne doit pas dépendre du fuseau de session
const MIG = resolve(racine, 'supabase/migrations/504_mcp_limites.sql');
const RETOUR = resolve(racine, 'supabase/rollback/504_mcp_limites_down.sql');
const lire = async () => {
  const r = (await db.query(`SELECT cle, valeur, modifie_par FROM mcp.reglages WHERE cle IN ('limite.appels_minute', 'limite.appels_jour') ORDER BY cle`)).rows;
  return Object.fromEntries(r.map(x => [x.cle, `${x.valeur}|${x.modifie_par}`]));
};
const appel = async (m, lm, j, lj) => (await valeur(db, `SELECT mcp.consommer_appel($1, $2, $3, $4) AS r`, [m, lm, j, lj])).r;
const n = async (cle) => (await valeur(db, `SELECT coalesce(sum(n), 0)::int AS n FROM mcp.compteurs WHERE cle = $1`, [cle])).n;

test('appliquée sur une base neuve : 30 par minute, 300 par jour', async () => {
  assert.deepEqual(await lire(), { 'limite.appels_jour': '300|migration 504', 'limite.appels_minute': '30|migration 504' });
});

// Dans une transaction, now() est figé : un changement de minute pendant le test ne remet plus les compteurs à zéro.
const figer = async (f) => { await db.exec('BEGIN'); try { await f(); } finally { await db.exec('COMMIT'); } };

test('consommer_appel : compte minute et jour ensemble, rend les compteurs', () => figer(async () => {
  assert.deepEqual(await appel('am:a', 5, 'aj:a', 10), { refus: null, minute: 1, jour: 1 });
  assert.deepEqual(await appel('am:a', 5, 'aj:a', 10), { refus: null, minute: 2, jour: 2 });
  assert.deepEqual(await appel('ap:a', 5, null, null), { refus: null, minute: 1, jour: null });
}));

test('consommer_appel : un refus ne consomme rien (ni la minute, ni le jour)', () => figer(async () => {
  assert.deepEqual(await appel('am:b', 2, 'aj:b', 100), { refus: null, minute: 1, jour: 1 });
  assert.deepEqual(await appel('am:b', 2, 'aj:b', 100), { refus: null, minute: 2, jour: 2 });
  for (let i = 0; i < 5; i++) assert.deepEqual(await appel('am:b', 2, 'aj:b', 100), { refus: 'minute', minute: 2, jour: 2 });
  assert.equal(await n('am:b'), 2);
  assert.equal(await n('aj:b'), 2, 'les refus par minute n’entament pas le jour');
  // Limite du jour : refus sans toucher la minute.
  assert.deepEqual(await appel('am:c', 10, 'aj:b', 2), { refus: 'jour', minute: 0, jour: 2 });
  assert.deepEqual(await appel('am:c', 10, 'aj:b', 2), { refus: 'jour', minute: 0, jour: 2 });
  assert.equal(await n('am:c'), 0);
  assert.equal(await n('aj:b'), 2);
}));

test('consommer_appel : journée de Paris (minuit à Paris), minute UTC', async () => {
  await appel('am:d', 5, 'aj:d', 5);
  const j = await valeur(db, `SELECT to_char(fenetre AT TIME ZONE 'Europe/Paris', 'HH24:MI:SS') AS h, (fenetre AT TIME ZONE 'Europe/Paris')::date = (now() AT TIME ZONE 'Europe/Paris')::date AS jour FROM mcp.compteurs WHERE cle = 'aj:d'`);
  assert.deepEqual(j, { h: '00:00:00', jour: true });
  const m = await valeur(db, `SELECT fenetre = date_trunc('minute', now()) AS ok FROM mcp.compteurs WHERE cle = 'am:d'`);
  assert.equal(m.ok, true);
});

test('consommer_appel : limites invalides refusées, clé de service seulement', async () => {
  await assert.rejects(appel('am:e', 0, null, null), /limite invalide/);
  await assert.rejects(appel('am:e', 5, 'aj:e', null), /limite invalide/);
  await assert.rejects(appel(null, 5, null, null), /limite invalide/);
  for (const role of ['anon', 'authenticated', 'public']) {
    assert.equal((await valeur(db, `SELECT has_function_privilege('${role}', 'mcp.consommer_appel(text, integer, text, integer)', 'EXECUTE') AS ok`)).ok, false, role);
  }
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`);
    await assert.rejects(db.query(`SELECT mcp.consommer_appel('am:f', 5, null, null)`), /permission denied/);
    await db.exec(`RESET ROLE`);
  }
  await db.exec(`SET ROLE service_role`);
  assert.equal((await valeur(db, `SELECT mcp.consommer_appel('am:f', 5, null, null) AS r`)).r.minute, 1);
  await db.exec(`RESET ROLE`);
});

test('retour arrière puis réapplication : fonction retirée, 10/60, puis 30/300', async () => {
  await fichier(db, RETOUR);
  assert.deepEqual(await lire(), { 'limite.appels_jour': '60|migration 500', 'limite.appels_minute': '10|migration 500' });
  assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'consommer_appel'`)).n, 0);
  await fichier(db, MIG);
  assert.deepEqual(await lire(), { 'limite.appels_jour': '300|migration 504', 'limite.appels_minute': '30|migration 504' });
});

test('un réglage changé depuis l’écran n’est jamais écrasé, ni par la migration ni par le retour arrière', async () => {
  await fichier(db, RETOUR);
  await db.exec(`UPDATE mcp.reglages SET valeur = '10'::jsonb, modifie_par = 'kieron' WHERE cle = 'limite.appels_minute'`);
  await fichier(db, MIG);
  assert.equal((await lire())['limite.appels_minute'], '10|kieron', 'même valeur, mais choisie à l’écran');
  assert.equal((await lire())['limite.appels_jour'], '300|migration 504');
  await db.exec(`UPDATE mcp.reglages SET valeur = '30'::jsonb, modifie_par = 'kieron' WHERE cle = 'limite.appels_minute'`);
  await db.exec(`UPDATE mcp.reglages SET valeur = '300'::jsonb, modifie_par = 'admin' WHERE cle = 'limite.appels_jour'`);
  await fichier(db, RETOUR);
  assert.deepEqual(await lire(), { 'limite.appels_jour': '300|admin', 'limite.appels_minute': '30|kieron' });
});
