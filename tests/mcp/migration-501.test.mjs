import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, revenirA, valeur } from '../growth/base-pglite.mjs';

/* Migration 501 (autorisations permanentes) sur PGlite : rien d'accordé
   par défaut, autorisation figée, révocation seule et définitive, bornes
   (plafond, durée, assistants), canal « politique » accepté, retour arrière. */

const db = await base();
const U = '55555555-5555-4555-8555-555555555555';
const H = 'a'.repeat(64);

async function refuse(sql, motif) {
  await assert.rejects(db.exec(sql), motif);
}

const inserer = () => valeur(db, `INSERT INTO mcp.politiques (type_action, user_id, assistants, canal, plafond_jour, expire_le, cree_par)
  VALUES ('client.email_operationnel', '${U}', ARRAY['claude'], 'operationnel', 10, now() + interval '30 days', 'test') RETURNING id`);

test('état initial : aucune autorisation, interrupteur présent, droits de la clé de service seulement', async () => {
  assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM mcp.politiques`)).n, 0);
  assert.equal((await valeur(db, `SELECT valeur FROM mcp.reglages WHERE cle = 'politiques.actives'`)).valeur, false, 'naît coupé');
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`);
    await refuse(`SELECT * FROM mcp.politiques`, /permission denied/);
    await db.exec(`RESET ROLE`);
  }
  await db.exec(`INSERT INTO mcp.profils (user_id, libelle, niveau_max, actif) VALUES ('${U}', 'Test', 3, true)`);
  await db.exec(`SET ROLE service_role`);
  const id = (await inserer()).id;
  await refuse(`DELETE FROM mcp.politiques WHERE id = '${id}'`, /permission denied/);
  await db.exec(`RESET ROLE`);
});

test('bornes : plafond, durée, assistants, canal', async () => {
  await refuse(`INSERT INTO mcp.politiques (type_action, user_id, assistants, canal, plafond_jour, expire_le, cree_par) VALUES ('client.email_operationnel', '${U}', ARRAY['claude'], 'operationnel', 500, now() + interval '1 day', 't')`, /check/i);
  await refuse(`INSERT INTO mcp.politiques (type_action, user_id, assistants, canal, plafond_jour, expire_le, cree_par) VALUES ('client.email_operationnel', '${U}', ARRAY['claude'], 'operationnel', 5, now() + interval '400 days', 't')`, /check/i);
  await refuse(`INSERT INTO mcp.politiques (type_action, user_id, assistants, canal, plafond_jour, expire_le, cree_par) VALUES ('client.email_operationnel', '${U}', ARRAY['inconnu'], 'operationnel', 5, now() + interval '1 day', 't')`, /check/i);
  await refuse(`INSERT INTO mcp.politiques (type_action, user_id, assistants, canal, plafond_jour, expire_le, cree_par) VALUES ('client.email_operationnel', '${U}', ARRAY['claude'], 'publicitaire', 5, now() + interval '1 day', 't')`, /check/i);
});

test('figée : seule la révocation est permise, une fois, définitivement', async () => {
  const id = (await inserer()).id;
  await refuse(`UPDATE mcp.politiques SET plafond_jour = 200 WHERE id = '${id}'`, /figée|révocation/);
  await refuse(`UPDATE mcp.politiques SET expire_le = now() + interval '300 days' WHERE id = '${id}'`, /figée|révocation/);
  await refuse(`UPDATE mcp.politiques SET categories = ARRAY['retard'], revoque_le = now() WHERE id = '${id}'`, /figée/);
  await db.exec(`UPDATE mcp.politiques SET revoque_le = now(), revoque_par = 'test' WHERE id = '${id}'`);
  await refuse(`UPDATE mcp.politiques SET revoque_le = NULL WHERE id = '${id}'`, /définitive/);
});

test('actions : le canal « politique » est accepté, un canal inconnu refusé', async () => {
  const a = (await valeur(db, `INSERT INTO mcp.actions (type, niveau, params, empreinte, resume, user_id, client_id, expire_le)
    VALUES ('client.email_operationnel', 3, '{}', '${H}', 'r', '${U}', 'c1', now() + interval '10 minutes') RETURNING id`)).id;
  assert.equal((await db.query(`SELECT * FROM mcp.prendre_action($1, $2, $3, 'politique')`, [a, H, U])).rows.length, 1);
  // Autre empreinte : avec la même, la prise serait refusée avant (I5, identique en cours) et le contrôle du canal jamais atteint.
  const H2 = '2'.repeat(64);
  const b = (await valeur(db, `INSERT INTO mcp.actions (type, niveau, params, empreinte, resume, user_id, client_id, expire_le)
    VALUES ('client.email_operationnel', 3, '{}', '${H2}', 'r', '${U}', 'c1', now() + interval '10 minutes') RETURNING id`)).id;
  await assert.rejects(db.query(`SELECT * FROM mcp.prendre_action($1, $2, $3, 'courriel')`, [b, H2, U]), /check/i);
});

test('retour arrière vers 500 : table retirée, canal ramené, schéma mcp conservé', async () => {
  await revenirA(db, 500);
  assert.equal((await valeur(db, `SELECT to_regclass('mcp.politiques') IS NULL AS absent`)).absent, true);
  assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM mcp.actions WHERE canal = 'politique'`)).n, 0);
  assert.equal((await valeur(db, `SELECT to_regnamespace('mcp') IS NULL AS absent`)).absent, false);
});
