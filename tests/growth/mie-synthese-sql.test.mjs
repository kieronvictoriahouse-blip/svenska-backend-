import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { base, racine } from './base-pglite.mjs';

/* Migration 20261207220000 (synthèse MIE) : table fermée à anon et
   authenticated, sans effacement pour service_role ; une ligne par semaine
   (lundi) ; modèle présent si et seulement si l'IA a rédigé ; tâche créée
   désactivée ; ré-exécutable ; retour arrière propre. PGlite, aucune
   donnée réelle. */

const db = await base();
const un = async (sql, params) => (await db.query(sql, params)).rows[0];
const echoue = async (sql, motif) => assert.rejects(db.query(sql), motif);
const haut = await readFile(resolve(racine, 'supabase/migrations/20261207220000_conversion_mie_synthese.sql'), 'utf8');
const bas = await readFile(resolve(racine, 'supabase/rollback/20261207220000_conversion_mie_synthese_down.sql'), 'utf8');

const INS = (x = {}) => {
  const l = { boutique_id: 'sc', semaine: '2026-12-07', source: 'modele', texte: 'Semaine du 7 décembre : aucune proposition MIE ouverte.', ...x };
  const cols = Object.keys(l);
  return `INSERT INTO growth.mie_syntheses (${cols.join(', ')}) VALUES (${cols.map(c => (l[c] === null ? 'NULL' : `'${String(l[c]).replace(/'/g, "''")}'`)).join(', ')})`;
};

test('droits : rien pour anon ni authenticated, pas d’effacement pour service_role, RLS active', async () => {
  const r = await un(`SELECT has_table_privilege('anon', 'growth.mie_syntheses', 'SELECT') AS anon,
    has_table_privilege('authenticated', 'growth.mie_syntheses', 'SELECT') AS auth,
    has_table_privilege('service_role', 'growth.mie_syntheses', 'SELECT') AS lire,
    has_table_privilege('service_role', 'growth.mie_syntheses', 'INSERT') AS ecrire,
    has_table_privilege('service_role', 'growth.mie_syntheses', 'UPDATE') AS modifier,
    has_table_privilege('service_role', 'growth.mie_syntheses', 'DELETE') AS effacer,
    has_table_privilege('service_role', 'growth.mie_syntheses', 'TRUNCATE') AS vider,
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'growth.mie_syntheses'::regclass) AS rls`);
  assert.deepEqual(r, { anon: false, auth: false, lire: true, ecrire: true, modifier: true, effacer: false, vider: false, rls: true });
});

test('tâche mie.synthese : moteur MIE déclaré, le lundi, après la détection, créée désactivée', async () => {
  const r = await un(`SELECT j.engine, j.cadence, j.enabled, j.priority, (e.code IS NOT NULL) AS moteur,
      (SELECT priority FROM growth.jobs WHERE boutique_id = 'sc' AND code = 'mie.detection') AS detection
    FROM growth.jobs j LEFT JOIN growth.engines e ON e.boutique_id = j.boutique_id AND e.code = j.engine
    WHERE j.boutique_id = 'sc' AND j.code = 'mie.synthese'`);
  assert.deepEqual({ ...r, priority: Number(r.priority), detection: Number(r.detection) },
    { engine: 'MIE', cadence: 'weekly:1', enabled: false, priority: 398, moteur: true, detection: 392 });
});

test('contraintes : lundi, source, modèle si IA, coût, longueurs, types JSON, une ligne par semaine', async () => {
  await db.exec(INS());
  await echoue(INS(), /unique|duplicate/i);
  await echoue(INS({ semaine: '2026-12-08' }), /check/i);
  await echoue(INS({ semaine: '2026-12-14', source: 'humain' }), /check/i);
  await echoue(INS({ semaine: '2026-12-14', source: 'ia' }), /check/i);
  await echoue(INS({ semaine: '2026-12-14', modele: 'claude-haiku-5-5' }), /check/i);
  await echoue(INS({ semaine: '2026-12-14', cout_usd: '-0.01' }), /check/i);
  await echoue(INS({ semaine: '2026-12-14', texte: '' }), /check/i);
  await echoue(INS({ semaine: '2026-12-14', texte: 'x'.repeat(8001) }), /check/i);
  await echoue(INS({ semaine: '2026-12-14', motif: 'x'.repeat(301) }), /check/i);
  await echoue(INS({ semaine: '2026-12-14', priorites: '{}' }), /check/i);
  await echoue(INS({ semaine: '2026-12-14', faits: '[]' }), /check/i);
  await echoue(INS({ semaine: '2026-12-14', boutique_id: 'inconnue' }), /foreign key|violates/i);
  await db.exec(INS({ semaine: '2026-12-14', source: 'ia', modele: 'claude-haiku-5-5', cout_usd: '0.00019', usage_id: '7', priorites: '[{"repere": "A"}]' }));
  // Réécriture de la semaine (upsert de la tâche) : la clé tient.
  await db.exec(`INSERT INTO growth.mie_syntheses (boutique_id, semaine, source, texte) VALUES ('sc', '2026-12-14', 'modele', 'Texte calculé')
    ON CONFLICT (boutique_id, semaine) DO UPDATE SET source = excluded.source, modele = NULL, texte = excluded.texte`);
  const r = await un(`SELECT source, modele, texte FROM growth.mie_syntheses WHERE semaine = '2026-12-14'`);
  assert.deepEqual(r, { source: 'modele', modele: null, texte: 'Texte calculé' });
});

test('ré-exécutable : tâche réactivée par le titulaire et synthèses gardées', async () => {
  await db.exec(`UPDATE growth.jobs SET enabled = true WHERE boutique_id = 'sc' AND code = 'mie.synthese'`);
  await db.exec(haut);
  assert.equal((await un(`SELECT enabled FROM growth.jobs WHERE boutique_id = 'sc' AND code = 'mie.synthese'`)).enabled, true);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.mie_syntheses`)).n), 2);
});

test('retour arrière puis réapplication ; les propositions MIE ne sont pas touchées', async () => {
  await db.exec(`INSERT INTO growth.opportunities (boutique_id, engine, type, subject_type, dedupe_key, title) VALUES
    ('sc', 'MIE', 'mie.reassort', 'query', 'mie:test-synthese', 'Proposition fictive')`);
  await db.exec(bas);
  assert.equal((await un(`SELECT to_regclass('growth.mie_syntheses') AS t`)).t, null);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.jobs WHERE code = 'mie.synthese'`)).n), 0);
  assert.equal((await un(`SELECT status FROM growth.opportunities WHERE dedupe_key = 'mie:test-synthese'`)).status, 'new');
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.jobs WHERE code = 'mie.detection'`)).n), 1);
  await db.exec(haut);
  await db.exec(haut);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.jobs WHERE code = 'mie.synthese'`)).n), 1);
  await db.close();
});
