import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, revenirA, valeur } from '../growth/base-pglite.mjs';

/* Migration 503 (mémoire opérationnelle) sur PGlite : fermée au public,
   écrite une fois, close une fois, jamais supprimée ; retour arrière propre. */

const db = await base();
const U = '11111111-1111-4111-8111-111111111111';

test('mémoire : fermée à anon et authenticated', async () => {
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`);
    await assert.rejects(db.exec(`SELECT * FROM mcp.memoire`), /permission denied/);
    await assert.rejects(db.exec(`INSERT INTO mcp.memoire (nature, sujet, contenu, user_id) VALUES ('consigne', 'abc', 'abc', '${U}')`), /permission denied/);
    await db.exec(`RESET ROLE`);
  }
  assert.equal((await valeur(db, `SELECT valeur FROM mcp.reglages WHERE cle = 'memoire.max_jour'`)).valeur, 20);
});

test('mémoire : une note s’écrit une fois, se clôt une fois, ne se supprime pas', async () => {
  await db.exec(`SET ROLE service_role`);
  const { id } = await valeur(db, `INSERT INTO mcp.memoire (nature, sujet, contenu, user_id, assistant) VALUES ('dossier', 'Kube', 'Relancer le devis', '${U}', 'claude') RETURNING id`);
  await assert.rejects(db.exec(`UPDATE mcp.memoire SET contenu = 'autre' WHERE id = ${id}`), /ne se réécrit pas/);
  await assert.rejects(db.exec(`UPDATE mcp.memoire SET nature = 'decision' WHERE id = ${id}`), /ne se réécrit pas/);
  await assert.rejects(db.exec(`UPDATE mcp.memoire SET clos_le = now() WHERE id = ${id}`), /check/i);
  await db.exec(`UPDATE mcp.memoire SET clos_le = now(), clos_par = '${U}', motif_cloture = 'fait' WHERE id = ${id}`);
  await assert.rejects(db.exec(`UPDATE mcp.memoire SET motif_cloture = 'autre' WHERE id = ${id}`), /déjà close/);
  await assert.rejects(db.exec(`DELETE FROM mcp.memoire WHERE id = ${id}`), /permission denied/);
  await assert.rejects(db.exec(`TRUNCATE mcp.memoire`), /permission denied/);
  await db.exec(`RESET ROLE`);
  await assert.rejects(db.exec(`INSERT INTO mcp.memoire (nature, sujet, contenu, user_id) VALUES ('ordre', 'abc', 'abc', '${U}')`), /check/i);
  await assert.rejects(db.exec(`INSERT INTO mcp.memoire (nature, sujet, contenu, user_id) VALUES ('consigne', 'ab', 'abc', '${U}')`), /check/i);
});

test('retour arrière vers 502 : table, fonction et réglage retirés, le reste intact', async () => {
  await revenirA(db, 502);
  assert.equal((await valeur(db, `SELECT to_regclass('mcp.memoire') IS NULL AS absent`)).absent, true);
  assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'memoire_figee'`)).n, 0);
  assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM mcp.reglages WHERE cle = 'memoire.max_jour'`)).n, 0);
  assert.equal((await valeur(db, `SELECT to_regclass('mcp.agent_rapports') IS NULL AS absent`)).absent, false);
});
