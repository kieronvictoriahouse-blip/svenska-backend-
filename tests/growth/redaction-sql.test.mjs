import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { base, racine } from './base-pglite.mjs';

/* Migration 123 : trois tables fermées à anon et authenticated, six tâches,
   onze réglages ; règles de décision tenues par la base ; ré-exécutable ;
   retour arrière propre. */

const db = await base();
const un = async (sql, params) => (await db.query(sql, params)).rows[0];
const echoue = async (sql, motif) => assert.rejects(db.query(sql), motif);
const haut = await readFile(resolve(racine, 'supabase/migrations/123_growth_redaction.sql'), 'utf8');
const bas = await readFile(resolve(racine, 'supabase/rollback/123_growth_redaction_down.sql'), 'utf8');
await db.exec(haut);

const TACHES = ['rap.quotidien', 'red.brouillons', 'red.calendrier', 'seo.corrections', 'seo.fiches', 'seo.maillage'];

test('six tâches sur des moteurs déclarés, maillage le lundi', async () => {
  const r = (await db.query(`SELECT j.code, j.engine, j.cadence, j.enabled, (e.code IS NOT NULL) AS moteur
    FROM growth.jobs j LEFT JOIN growth.engines e ON e.boutique_id = j.boutique_id AND e.code = j.engine
    WHERE j.boutique_id = 'sc' AND j.code = ANY($1) ORDER BY j.code`, [TACHES])).rows;
  assert.deepEqual(r.map(x => x.code), TACHES);
  assert.ok(r.every(x => x.enabled && x.moteur), 'tâches actives, moteurs déclarés par le socle');
  assert.equal(r.find(x => x.code === 'seo.maillage').cadence, 'weekly:1');
  assert.equal(r.find(x => x.code === 'rap.quotidien').engine, 'ORC');
});

test('réglages lisibles par le code', async () => {
  const v = Object.fromEntries((await db.query(`SELECT key, value FROM growth.settings WHERE boutique_id = 'sc' AND key LIKE 'red.%'`)).rows.map(r => [r.key, r.value]));
  assert.equal(Object.keys(v).length, 12);
  assert.equal(v['red.fiches_propositions_max'], 20);
  assert.equal(v['red.horizon_jours'], 42);
  assert.deepEqual(v['red.rythme'], { blog: [4], instagram: [2, 5], facebook: [3] });
  assert.equal(v['red.gamme'], 'haiku');
  assert.equal(v['red.site'], 'https://www.swedishcravings.fr');
});

test('droits : rien pour anon ni authenticated, RLS active', async () => {
  for (const t of ['calendrier_editorial', 'brouillons', 'rapports_quotidiens']) {
    const r = await un(`SELECT has_table_privilege('anon', 'growth.${t}', 'SELECT') AS anon, has_table_privilege('authenticated', 'growth.${t}', 'SELECT') AS auth,
      has_table_privilege('service_role', 'growth.${t}', 'INSERT') AS service, (SELECT relrowsecurity FROM pg_class WHERE oid = 'growth.${t}'::regclass) AS rls`);
    assert.deepEqual(r, { anon: false, auth: false, service: true, rls: true }, t);
  }
});

const INS = (x = {}) => {
  const l = { boutique_id: 'sc', engine: 'BLG', canal: 'blog', type: 'article_produit', dedupe_key: 'red:k1', titre: 'Titre fictif', corps: 'Corps', source: 'modele', ...x };
  const cols = Object.keys(l);
  return `INSERT INTO growth.brouillons (${cols.join(', ')}) VALUES (${cols.map(c => (l[c] === null ? 'NULL' : `'${String(l[c]).replace(/'/g, "''")}'`)).join(', ')})`;
};

test('brouillons : une clé par boutique, décisions signées, rejet motivé', async () => {
  await db.exec(INS());
  await echoue(INS(), /unique|duplicate/i);
  await db.exec(INS({ boutique_id: 'autre' }));
  await echoue(`UPDATE growth.brouillons SET statut = 'valide' WHERE dedupe_key = 'red:k1' AND boutique_id = 'sc'`, /check/i);
  await db.exec(`UPDATE growth.brouillons SET statut = 'valide', decide_par = 'admin@example.com', decide_le = now() WHERE dedupe_key = 'red:k1' AND boutique_id = 'sc'`);
  await echoue(`UPDATE growth.brouillons SET statut = 'rejete', motif = '  ' WHERE dedupe_key = 'red:k1' AND boutique_id = 'sc'`, /check/i);
  await db.exec(`UPDATE growth.brouillons SET statut = 'rejete', motif = 'Hors sujet' WHERE dedupe_key = 'red:k1' AND boutique_id = 'sc'`);
  await echoue(INS({ dedupe_key: 'red:k2', canal: 'tiktok' }), /check/i);
  await echoue(INS({ dedupe_key: 'red:k3', engine: 'RET' }), /check/i);
  await echoue(INS({ dedupe_key: 'red:k4', source: 'humain' }), /check/i);
  await echoue(INS({ dedupe_key: 'red:k5', corps: '' }), /check/i);
  await echoue(`INSERT INTO growth.brouillons (boutique_id, engine, canal, type, dedupe_key, titre, corps, source, cout_usd) VALUES ('sc','BLG','blog','abc','red:k6','Titre','x','ia',-1)`, /check/i);
});

test('calendrier : canal, thème et statut bornés, clé unique', async () => {
  const cal = (cle, x = '') => `INSERT INTO growth.calendrier_editorial (boutique_id, jour, canal, theme, titre, dedupe_key${x ? ', statut' : ''}) VALUES ('sc', '2026-12-10', 'blog', 'usage', 'Comment déguster', '${cle}'${x ? `, '${x}'` : ''})`;
  await db.exec(cal('cal:blog:2026-12-10'));
  await echoue(cal('cal:blog:2026-12-10'), /unique|duplicate/i);
  await echoue(cal('cal:x', 'publie'), /check/i);
  await echoue(`INSERT INTO growth.calendrier_editorial (boutique_id, jour, canal, theme, titre, dedupe_key) VALUES ('sc', '2026-12-10', 'blog', 'promo', 'Titre', 'cal:y')`, /check/i);
  await db.exec(`INSERT INTO growth.rapports_quotidiens (boutique_id, jour, contenu) VALUES ('sc', '2026-12-08', '{"alertes": []}')`);
  await echoue(`INSERT INTO growth.rapports_quotidiens (boutique_id, jour, contenu) VALUES ('sc', '2026-12-09', '[]')`, /check/i);
});

test('ré-exécutable : réglage du titulaire et données gardés', async () => {
  await db.exec(`UPDATE growth.settings SET value = '7' WHERE boutique_id = 'sc' AND key = 'red.brouillons_max'`);
  await db.exec(haut);
  assert.equal(Number((await un(`SELECT value FROM growth.settings WHERE boutique_id = 'sc' AND key = 'red.brouillons_max'`)).value), 7);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.brouillons`)).n), 2);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.jobs WHERE code = ANY($1)`, [TACHES])).n), 6);
});

test('retour arrière puis réapplication', async () => {
  // Propositions ouvertes des types de 123 : fermées par le retour arrière ; les autres, intactes.
  await db.exec(`INSERT INTO growth.opportunities (boutique_id, engine, type, subject_type, dedupe_key, title) VALUES
    ('sc', 'SEO', 'seo.fiche_incomplete', 'product', 'seo.fiche_incomplete:x', 'Fiche à compléter'),
    ('sc', 'SEO', 'seo.maillage_faible', 'page', 'seo.maillage_faible:/produit/x', 'Fiche peu liée'),
    ('sc', 'SEO', 'seo.indexation', 'page', 'seo.indexation:x', 'Page non indexée')`);
  await db.exec(bas);
  const st = Object.fromEntries((await db.query(`SELECT type, status FROM growth.opportunities WHERE dedupe_key IN ('seo.fiche_incomplete:x', 'seo.maillage_faible:/produit/x', 'seo.indexation:x')`)).rows.map(r => [r.type, r.status]));
  assert.deepEqual(st, { 'seo.fiche_incomplete': 'expired', 'seo.maillage_faible': 'expired', 'seo.indexation': 'new' });
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.jobs WHERE code = ANY($1)`, [TACHES])).n), 0);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.settings WHERE key LIKE 'red.%'`)).n), 0);
  assert.equal((await un(`SELECT to_regclass('growth.brouillons') AS t`)).t, null);
  // Les réglages et tâches SEO de 120 ne sont pas touchés.
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.jobs WHERE code IN ('seo.detecteurs', 'shp.diagnostics')`)).n), 2);
  await db.exec(haut);
  await db.exec(haut);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.jobs WHERE code = ANY($1)`, [TACHES])).n), 6);
  await db.close();
});
