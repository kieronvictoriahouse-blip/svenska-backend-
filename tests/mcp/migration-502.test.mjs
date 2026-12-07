import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, revenirA, valeur } from '../growth/base-pglite.mjs';

/* Migration 502 (agent serveur) sur PGlite : moteur AGT et sa tâche
   éteints et en simulation, mémoire et rapports fermés au public, sans
   suppression, retour arrière propre. */

const db = await base();

test('moteur AGT désactivé, en simulation ; tâche désactivée', async () => {
  const m = await valeur(db, `SELECT enabled, simulation FROM growth.engines WHERE boutique_id = 'sc' AND code = 'AGT'`);
  assert.deepEqual({ enabled: m.enabled, simulation: m.simulation }, { enabled: false, simulation: true });
  const j = await valeur(db, `SELECT enabled, engine, cadence FROM growth.jobs WHERE boutique_id = 'sc' AND code = 'mcp.agent_cycle'`);
  assert.deepEqual({ enabled: j.enabled, engine: j.engine, cadence: j.cadence }, { enabled: false, engine: 'AGT', cadence: 'daily' });
  const r = await db.query(`SELECT cle, valeur FROM mcp.reglages WHERE cle LIKE 'agent.%' ORDER BY cle`);
  assert.deepEqual(Object.fromEntries(r.rows.map(x => [x.cle, x.valeur])), { 'agent.envois_max_cycle': 10, 'agent.rapport_email': true, 'agent.retard_jours_ouvres': 2 });
});

test('mémoire et rapports : fermés à anon et authenticated, sans suppression', async () => {
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`);
    await assert.rejects(db.exec(`SELECT * FROM mcp.agent_rapports`), /permission denied/);
    await assert.rejects(db.exec(`SELECT * FROM mcp.agent_signaux`), /permission denied/);
    await db.exec(`RESET ROLE`);
  }
  await db.exec(`SET ROLE service_role`);
  await db.exec(`INSERT INTO mcp.agent_rapports (jour, mode, contenu) VALUES ('2026-12-08', 'simulation', '{}')`);
  await db.exec(`INSERT INTO mcp.agent_signaux (cle, type, gravite, libelle, source) VALUES ('commande_non_expediee:SD-0301', 'commande_non_expediee', 1, 'SD-0301', 'public.orders')`);
  await assert.rejects(db.exec(`DELETE FROM mcp.agent_rapports`), /permission denied/);
  await assert.rejects(db.exec(`DELETE FROM mcp.agent_signaux`), /permission denied/);
  await db.exec(`RESET ROLE`);
  await assert.rejects(db.exec(`INSERT INTO mcp.agent_rapports (jour, mode, contenu) VALUES ('2026-12-09', 'production', '{}')`), /check/i);
});

test('retour arrière vers 501 : tables, réglages, moteur et tâche retirés', async () => {
  await revenirA(db, 501);
  assert.equal((await valeur(db, `SELECT to_regclass('mcp.agent_rapports') IS NULL AS absent`)).absent, true);
  assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.engines WHERE code = 'AGT'`)).n, 0);
  assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.jobs WHERE code = 'mcp.agent_cycle'`)).n, 0);
  assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM mcp.reglages WHERE cle LIKE 'agent.%'`)).n, 0);
  assert.equal((await valeur(db, `SELECT to_regclass('mcp.politiques') IS NULL AS absent`)).absent, false);
});
