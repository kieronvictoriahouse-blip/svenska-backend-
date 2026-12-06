import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { base, racine } from './base-pglite.mjs';

/* Sauvegarde quotidienne, côté SQL : inventaire de tous les schémas,
   lecture paginée bornée, refus hors inventaire, droits, et aller-retour
   complet avec le script de restauration (sur PGlite, jamais la prod). */

const require = createRequire(import.meta.url);
const { restaurerDans } = require(resolve(racine, 'scripts/restaurer-sauvegarde.js'));

const db = await base();
await db.exec(`
  GRANT USAGE ON SCHEMA public, growth, conversion_experiments TO service_role;
  GRANT SELECT ON ALL TABLES IN SCHEMA public, growth, conversion_experiments TO service_role;
  CREATE TABLE public.zz_secret (id int PRIMARY KEY);
  CREATE VIEW public.v_zz AS SELECT 1 AS x;
  CREATE TABLE public.zz_part (id int, jour date, PRIMARY KEY (id, jour)) PARTITION BY RANGE (jour);
  CREATE TABLE public.zz_part_2026 PARTITION OF public.zz_part FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
  CREATE TABLE public.zz_lourde (id int PRIMARY KEY, corps text);
  CREATE TABLE public.zz_sans_cle (x int);
  CREATE TABLE public.zz_ident (
    id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, a int, double int GENERATED ALWAYS AS (a * 2) STORED
  );
  GRANT SELECT ON public.zz_part, public.zz_part_2026, public.zz_lourde, public.zz_sans_cle, public.zz_ident TO service_role;
  INSERT INTO public.zz_lourde VALUES (5, repeat('e', 1000)), (3, repeat('c', 1000)), (1, repeat('a', 1000)), (4, repeat('d', 1000)), (2, repeat('b', 1000));
  INSERT INTO public.zz_part VALUES (1, '2026-03-01'), (2, '2026-04-01');
  INSERT INTO public.zz_sans_cle VALUES (7), (8);
  INSERT INTO public.zz_ident (a) VALUES (10), (20);
`);

const commeService = async (fn) => {
  await db.exec('SET ROLE service_role');
  try { return await fn(); } finally { await db.exec('RESET ROLE'); }
};
const inventaire = () => commeService(async () => (await db.query('SELECT * FROM public.sauvegarde_inventaire_v1()')).rows);
const page = (schema, table, decalage = 0, lignes = 1000, octets = 4000000) => commeService(async () =>
  (await db.query('SELECT public.sauvegarde_page_v1($1, $2, $3, $4, $5) AS p', [schema, table, decalage, lignes, octets])).rows[0].p);

test('inventaire : tous les schémas applicatifs, sans Supabase, vues ni partitions', async () => {
  const inv = await inventaire();
  const noms = new Set(inv.map(t => `${t.schema_nom}.${t.table_nom}`));
  for (const attendu of ['public.orders', 'public.live_carts', 'growth.jobs', 'growth.settings', 'conversion_experiments.offer_trials', 'public.zz_part']) {
    assert.ok(noms.has(attendu), 'manque ' + attendu);
  }
  for (const exclu of ['auth.users', 'storage.objects', 'storage.buckets', 'public.v_zz', 'public.zz_part_2026']) {
    assert.ok(!noms.has(exclu), 'ne doit pas figurer : ' + exclu);
  }
  const par = Object.fromEntries(inv.map(t => [`${t.schema_nom}.${t.table_nom}`, t]));
  assert.deepEqual(par['public.zz_part'].cle, ['id', 'jour'], 'clé composite dans l’ordre');
  assert.deepEqual(par['public.orders'].cle, ['id']);
  assert.equal(par['public.zz_sans_cle'].cle, null);
  assert.equal(par['public.zz_secret'].lisible, false, 'sans droit de lecture : signalé, pas omis');
  assert.equal(par['public.orders'].lisible, true);
  assert.ok(inv.length > 60, 'le schéma historique compte plus de 60 tables : ' + inv.length);
});

test('lecture paginée : ordre de la clé primaire, bornes en lignes et en octets, au moins une ligne par page', async () => {
  const p1 = await page('public', 'zz_lourde', 0, 2);
  assert.deepEqual(p1.lignes.map(l => l.id), [1, 2]);
  assert.equal(p1.suivant, 2);
  assert.equal(p1.fin, false);
  const p2 = await page('public', 'zz_lourde', 2, 2);
  assert.deepEqual(p2.lignes.map(l => l.id), [3, 4]);
  const p3 = await page('public', 'zz_lourde', 4, 2);
  assert.deepEqual(p3.lignes.map(l => l.id), [5]);
  assert.equal(p3.fin, true);
  assert.equal(p3.suivant, 5);

  const octets = await page('public', 'zz_lourde', 0, 1000, 1500);
  assert.deepEqual(octets.lignes.map(l => l.id), [1], 'une ligne de ~1 Ko par page de 1,5 Ko');
  assert.equal(octets.fin, false);
  const minuscule = await page('public', 'zz_lourde', 0, 1000, 10);
  assert.equal(minuscule.lignes.length, 1, 'une ligne plus grosse que la borne passe seule');

  const vide = await page('public', 'zz_lourde', 5);
  assert.deepEqual(vide.lignes, []);
  assert.equal(vide.fin, true);

  const parent = await page('public', 'zz_part');
  assert.deepEqual(parent.lignes.map(l => l.id), [1, 2], 'le parent partitionné rend les lignes des partitions');
  const sansCle = await page('public', 'zz_sans_cle');
  assert.deepEqual(sansCle.lignes.map(l => l.x).sort(), [7, 8]);
  const g = await page('growth', 'jobs');
  assert.ok(g.lignes.length > 0, 'growth.jobs lisible (tâches semées par les migrations)');
});

test('lecture refusée hors inventaire : auth.users, storage, vue, partition, nom piégé', async () => {
  for (const [s, t] of [['auth', 'users'], ['storage', 'objects'], ['public', 'v_zz'], ['public', 'zz_part_2026'], ['public', 'orders; DROP TABLE public.orders'], ['pg_catalog', 'pg_authid']]) {
    await assert.rejects(page(s, t), /hors inventaire de sauvegarde/, `${s}.${t}`);
  }
  assert.ok((await db.query("SELECT to_regclass('public.orders') AS r")).rows[0].r, 'orders intacte');
});

test('droits : anon et authenticated ne peuvent appeler ni l’inventaire ni la lecture', async () => {
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`);
    try {
      await assert.rejects(db.query('SELECT * FROM public.sauvegarde_inventaire_v1()'), /permission denied/);
      await assert.rejects(db.query("SELECT public.sauvegarde_page_v1('public', 'orders')"), /permission denied/);
    } finally {
      await db.exec('RESET ROLE');
    }
  }
});

test('aller-retour : export comme la route, puis restauration fusion et remplacement (identité, colonne calculée, schéma growth)', async () => {
  /* Export : même boucle que /api/cron/sauvegarde. */
  const tables = {};
  for (const t of await inventaire()) {
    if (!t.lisible) continue;
    const cle = t.schema_nom === 'public' ? t.table_nom : `${t.schema_nom}.${t.table_nom}`;
    const lignes = [];
    for (let decalage = 0; ;) {
      const p = await page(t.schema_nom, t.table_nom, decalage, 3, 4000000);
      lignes.push(...p.lignes);
      if (p.fin) break;
      decalage = p.suivant;
    }
    tables[cle] = lignes;
  }
  const svg = JSON.parse(JSON.stringify({ version: 2, tables: { ...tables, 'auth.users': [{ id: 'x' }] } }));
  assert.equal(svg.tables.zz_lourde.length, 5);
  assert.ok(svg.tables['growth.jobs'].length > 0);
  const jobsAvant = (await db.query('SELECT code, priority FROM growth.jobs ORDER BY boutique_id, code')).rows;
  const identAvant = (await db.query('SELECT id, a, double FROM public.zz_ident ORDER BY id')).rows;

  /* Perte simulée. */
  await db.exec(`DELETE FROM growth.jobs; DELETE FROM public.zz_lourde WHERE id IN (2, 4); DELETE FROM public.zz_ident;
                 UPDATE public.zz_lourde SET corps = 'modifié' WHERE id = 1;`);

  const client = { query: async (sql, params) => { const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? 0 }; } };
  const filtre = new Set(['growth.jobs', 'zz_lourde', 'zz_ident', 'auth.users', 'table_disparue']);
  const svgAvecDisparue = { ...svg, tables: { ...svg.tables, table_disparue: [{ id: 1 }] } };
  const detail = await restaurerDans(client, svgAvecDisparue, { filtre });
  const par = Object.fromEntries(detail.map(d => [d.table, d]));
  assert.ok(!('auth.users' in par), 'les comptes ne sont jamais restaurés');
  assert.equal(par.table_disparue.absente, true);
  assert.equal(par['growth.jobs'].ecrites, jobsAvant.length);
  assert.equal(par.zz_lourde.ecrites, 2, 'fusion : seules les lignes absentes');
  assert.deepEqual((await db.query('SELECT code, priority FROM growth.jobs ORDER BY boutique_id, code')).rows, jobsAvant);
  assert.deepEqual((await db.query('SELECT id, a, double FROM public.zz_ident ORDER BY id')).rows, identAvant, 'identité gardée, colonne calculée recalculée');
  assert.equal((await db.query('SELECT corps FROM public.zz_lourde WHERE id = 1')).rows[0].corps, 'modifié', 'la fusion n’écrase rien');

  /* Remplacement : la sauvegarde fait foi. */
  await restaurerDans(client, svg, { filtre: new Set(['zz_lourde']), remplacer: true });
  assert.equal((await db.query('SELECT corps FROM public.zz_lourde WHERE id = 1')).rows[0].corps, 'a'.repeat(1000));
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.zz_lourde')).rows[0].n, 5);
});

test('retour arrière : supprime les deux fonctions, réapplication propre', async () => {
  const { readFile } = await import('node:fs/promises');
  await db.exec(await readFile(resolve(racine, 'supabase/rollback/20261207030000_sauvegarde_inventaire_down.sql'), 'utf8'));
  const reste = (await db.query("SELECT count(*)::int AS n FROM pg_proc WHERE proname IN ('sauvegarde_inventaire_v1', 'sauvegarde_page_v1')")).rows[0].n;
  assert.equal(reste, 0);
  await db.exec(await readFile(resolve(racine, 'supabase/migrations/20261207030000_sauvegarde_inventaire.sql'), 'utf8'));
  await db.exec(await readFile(resolve(racine, 'supabase/migrations/20261207030000_sauvegarde_inventaire.sql'), 'utf8'));
  assert.ok((await inventaire()).length > 60, 'rejouable deux fois');
});
