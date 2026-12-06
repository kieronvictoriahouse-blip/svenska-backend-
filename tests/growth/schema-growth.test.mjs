import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';

/* Rejoue le schéma historique, ses migrations et celles de la Growth
   Machine sur un PostgreSQL éphémère en mémoire (PGlite), sans réseau
   ni projet hébergé, puis vérifie les garanties du socle : schéma
   privé, journal en ajout seul, engagements figés, données initiales
   prudentes. Même méthode que la recette du Conversion Engine. */

const racine = resolve(import.meta.dirname, '../..');
const migrations = resolve(racine, 'supabase/migrations');
const DERNIERE_DU_SNAPSHOT = 54;
const DATEE_DU_SNAPSHOT = '20260503_customer_profiles.sql';

async function fichier(db, chemin) {
  try { await db.exec(await readFile(chemin, 'utf8')); }
  catch (e) { throw new Error('Échec dans ' + chemin + ' : ' + e.message, { cause: e }); }
}

async function base() {
  const db = new PGlite({ extensions: { pgcrypto, uuid_ossp } });
  await fichier(db, resolve(import.meta.dirname, 'supabase-fixture.sql'));
  await fichier(db, resolve(racine, 'install/schema.sql'));
  await db.exec('SET search_path = public, extensions; SET check_function_bodies = true;');
  await fichier(db, resolve(racine, 'install/seed.sql'));
  const liste = (await readdir(migrations)).filter(f => f.endsWith('.sql')).sort();
  for (const m of liste) {
    if (m === DATEE_DU_SNAPSHOT) continue;
    const n = Number((m.match(/^(\d+)_/) || [])[1]);
    if (n <= DERNIERE_DU_SNAPSHOT) continue;
    await fichier(db, resolve(migrations, m));
  }
  return db;
}

const valeur = async (db, sql, params) => (await db.query(sql, params)).rows[0];

test('socle growth : schéma privé, garanties et données initiales', async t => {
  const db = await base();
  t.after(() => db.close());

  await t.test('aucun droit pour anon ni authenticated, RLS partout', async () => {
    const tables = (await db.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'growth'`)).rows.map(r => r.tablename);
    assert.ok(tables.length >= 13, 'tables growth créées : ' + tables.join(', '));
    for (const table of tables) {
      for (const role of ['anon', 'authenticated']) {
        for (const droit of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
          const r = await valeur(db, `SELECT has_table_privilege($1, $2, $3) AS ok`, [role, 'growth.' + table, droit]);
          assert.equal(r.ok, false, `${role} a ${droit} sur growth.${table}`);
        }
      }
      const rls = await valeur(db, `SELECT relrowsecurity FROM pg_class WHERE oid = $1::regclass`, ['growth.' + table]);
      assert.equal(rls.relrowsecurity, true, 'RLS inactive sur growth.' + table);
      const pol = await valeur(db, `SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'growth' AND tablename = $1`, [table]);
      assert.equal(pol.n, 0, 'politique RLS inattendue sur growth.' + table);
    }
    for (const role of ['anon', 'authenticated']) {
      const r = await valeur(db, `SELECT has_schema_privilege($1, 'growth', 'USAGE') AS ok`, [role]);
      assert.equal(r.ok, false);
      const f = await valeur(db, `SELECT has_function_privilege($1, 'growth.prendre_verrou(text,text,integer)', 'EXECUTE') AS ok`, [role]);
      assert.equal(f.ok, false);
    }
    const sr = await valeur(db, `SELECT has_table_privilege('service_role', 'growth.actions', 'INSERT') AS ok`);
    assert.equal(sr.ok, true);
  });

  await t.test('démarrage prudent : niveau 1, simulation, budgets à zéro, aucune politique active', async () => {
    const m = await valeur(db, `SELECT count(*)::int AS n, max(level)::int AS niveau, bool_and(simulation) AS sim FROM growth.engines WHERE boutique_id = 'sc'`);
    assert.deepEqual(m, { n: 10, niveau: 1, sim: true });
    const b = await valeur(db, `SELECT coalesce(sum(cap_eur), 0)::float AS total FROM growth.budgets`);
    assert.equal(b.total, 0);
    const p = await valeur(db, `SELECT count(*)::int AS total, count(*) FILTER (WHERE active)::int AS actives FROM growth.policies`);
    assert.deepEqual(p, { total: 8, actives: 0 });
    const k = await valeur(db, `SELECT active FROM growth.kill_switches WHERE scope = 'global'`);
    assert.equal(k.active, false);
    const o = await valeur(db, `SELECT value FROM growth.settings WHERE key = 'objectifs'`);
    assert.equal(o.value.ca_web_mensuel_eur, null, 'aucun objectif commercial écrit dans le dépôt public');
  });

  await t.test('contraintes : niveau ≤ plafond, politique active approuvée, budget > 0 approuvé', async () => {
    await assert.rejects(db.query(`UPDATE growth.engines SET level = 3 WHERE code = 'PIE'`));
    await assert.rejects(db.query(`UPDATE growth.policies SET active = true WHERE id = 'P01'`));
    await assert.rejects(db.query(`UPDATE growth.budgets SET cap_eur = 10 WHERE id = 'ia.mensuel'`));
    await assert.rejects(db.query(`UPDATE growth.kill_switches SET active = true WHERE scope = 'global'`), 'un arrêt exige un motif');
    await db.query(`UPDATE growth.kill_switches SET active = true, reason = 'test' WHERE scope = 'global'`);
    await db.query(`UPDATE growth.kill_switches SET active = false, reason = NULL WHERE scope = 'global'`);
  });

  await t.test('journal en ajout seul, engagements figés après approbation', async () => {
    const a = await valeur(db, `INSERT INTO growth.actions (engine, action_type, title, rationale, objective, risk, reversible)
      VALUES ('SEO', 'seo.meta_description', 'Titre', 'Pourquoi', 'Objectif', 'R1', true) RETURNING id`);
    await db.query(`INSERT INTO growth.action_events (action_id, actor, event) VALUES ($1, 'system', 'proposed')`, [a.id]);
    await assert.rejects(db.query(`UPDATE growth.action_events SET actor = 'agent'`));
    await assert.rejects(db.query(`DELETE FROM growth.action_events`));
    await assert.rejects(db.query(`TRUNCATE growth.action_events`));
    // Événement d'action sans action : refusé ; événement de gouvernance : accepté.
    await assert.rejects(db.query(`INSERT INTO growth.action_events (actor, event) VALUES ('system', 'executed')`));
    await db.query(`INSERT INTO growth.action_events (actor, event) VALUES ('admin:test', 'settings_changed')`);

    // Avant approbation, l'objectif se corrige ; après, il est figé.
    await db.query(`UPDATE growth.actions SET objective = 'Objectif corrigé' WHERE id = $1`, [a.id]);
    await assert.rejects(db.query(`UPDATE growth.actions SET status = 'approved' WHERE id = $1`, [a.id]), 'approbation sans approbateur');
    await db.query(`UPDATE growth.actions SET status = 'approved', approved_by = 'admin', approved_at = now() WHERE id = $1`, [a.id]);
    await assert.rejects(db.query(`UPDATE growth.actions SET objective = 'Réécrit après coup' WHERE id = $1`, [a.id]));
    await assert.rejects(db.query(`UPDATE growth.actions SET min_effect = 0.01 WHERE id = $1`, [a.id]));
    // Exécutée pour de vrai et réversible : l'état antérieur est obligatoire.
    await assert.rejects(db.query(`UPDATE growth.actions SET status = 'done', simulated = false WHERE id = $1`, [a.id]));
    await db.query(`UPDATE growth.actions SET status = 'done', simulated = false, previous_state = '{"title":"avant"}' WHERE id = $1`, [a.id]);
  });

  await t.test('opportunités : une seule ouverte par clé', async () => {
    const o = `INSERT INTO growth.opportunities (engine, type, subject_type, dedupe_key, title) VALUES ('PIE', 'rupture', 'product', 'pie:rupture:x', 'X')`;
    await db.query(o);
    await assert.rejects(db.query(o));
    await db.query(`UPDATE growth.opportunities SET status = 'expired' WHERE dedupe_key = 'pie:rupture:x'`);
    await db.query(o);
  });

  await t.test('verrou de tâche atomique', async () => {
    assert.equal((await valeur(db, `SELECT growth.prendre_verrou('sc', 'orc.executer', 60) AS ok`)).ok, true);
    assert.equal((await valeur(db, `SELECT growth.prendre_verrou('sc', 'orc.executer', 60) AS ok`)).ok, false);
    await db.query(`SELECT growth.rendre_verrou('sc', 'orc.executer')`);
    assert.equal((await valeur(db, `SELECT growth.prendre_verrou('sc', 'orc.executer', 60) AS ok`)).ok, true);
  });

  await t.test('la migration se rejoue sans erreur', async () => {
    await fichier(db, resolve(migrations, '100_growth_socle.sql'));
    const m = await valeur(db, `SELECT count(*)::int AS n FROM growth.engines`);
    assert.equal(m.n, 10);
  });
});
