import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { base, racine } from './base-pglite.mjs';

/* Sauvegarde quotidienne, côté SQL : inventaire de tous les schémas,
   lecture paginée par clé et bornée, refus hors inventaire, droits, et
   aller-retour complet avec le script de restauration, y compris vers
   une base NEUVE (sur PGlite, jamais la prod). */

const require = createRequire(import.meta.url);
const { restaurerDans } = require(resolve(racine, 'scripts/restaurer-sauvegarde.js'));

const TABLES_TEST = `
  CREATE TABLE public.zz_lourde (id int PRIMARY KEY, corps text);
  CREATE TABLE public.zz_sans_cle (x int);
  CREATE TABLE public.zz_ident (
    id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, a int, double int GENERATED ALWAYS AS (a * 2) STORED
  );
  CREATE TABLE public.zz_serie (id serial PRIMARY KEY, v text);
  CREATE TABLE growth.zz_journal (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "Libellé" text);
  CREATE TABLE public.zz_uuid (id uuid PRIMARY KEY, n int);
`;

const db = await base();
await db.exec(`
  GRANT USAGE ON SCHEMA public, growth, conversion_experiments TO service_role;
  GRANT SELECT ON ALL TABLES IN SCHEMA public, growth, conversion_experiments TO service_role;
  CREATE TABLE public.zz_secret (id int PRIMARY KEY);
  CREATE VIEW public.v_zz AS SELECT 1 AS x;
  CREATE TABLE public.zz_part (id int, jour date, PRIMARY KEY (id, jour)) PARTITION BY RANGE (jour);
  CREATE TABLE public.zz_part_2026 PARTITION OF public.zz_part FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
  ${TABLES_TEST}
  GRANT SELECT ON public.zz_part, public.zz_part_2026, public.zz_lourde, public.zz_sans_cle, public.zz_ident,
                  public.zz_serie, growth.zz_journal, public.zz_uuid TO service_role;
  INSERT INTO public.zz_lourde VALUES (5, repeat('e', 1000)), (3, repeat('c', 1000)), (1, repeat('a', 1000)), (4, repeat('d', 1000)), (2, repeat('b', 1000));
  INSERT INTO public.zz_part VALUES (1, '2026-03-01'), (2, '2026-04-01'), (2, '2026-05-01');
  INSERT INTO public.zz_sans_cle VALUES (7), (8);
  INSERT INTO public.zz_ident (a) VALUES (10), (20);
  INSERT INTO public.zz_serie (v) VALUES ('un'), ('deux'), ('trois');
  INSERT INTO growth.zz_journal ("Libellé") VALUES ('a'), ('b'), ('c'), ('d');
  INSERT INTO public.zz_uuid VALUES ('10000000-0000-0000-0000-000000000000', 1), ('20000000-0000-0000-0000-000000000000', 2),
                                    ('30000000-0000-0000-0000-000000000000', 3), ('40000000-0000-0000-0000-000000000000', 4);
`);

const commeService = async (fn) => {
  await db.exec('SET ROLE service_role');
  try { return await fn(); } finally { await db.exec('RESET ROLE'); }
};
const inventaire = () => commeService(async () => (await db.query('SELECT * FROM public.sauvegarde_inventaire_v1()')).rows);
const page = (schema, table, apres = null, lignes = 1000, octets = 4000000) => commeService(async () =>
  (await db.query('SELECT public.sauvegarde_page_v1($1, $2, $3::text::jsonb, $4, $5) AS p',
    [schema, table, apres === null ? null : JSON.stringify(apres), lignes, octets])).rows[0].p);
const toute = async (schema, table, taille) => {
  const lignes = [];
  for (let apres = null, n = 0; ; n++) {
    if (n > 500) throw new Error(`${schema}.${table} : pagination sans fin`);
    const p = await page(schema, table, apres, taille);
    lignes.push(...p.lignes);
    if (p.fin) return lignes;
    apres = p.suivant;
  }
};
const client = (base) => ({ query: async (sql, params) => { const r = await base.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? 0 }; } });

/* Export : même boucle que /api/cron/sauvegarde. */
async function exporter(taille = 3) {
  const tables = {};
  for (const t of await inventaire()) {
    if (!t.lisible) continue;
    tables[t.schema_nom === 'public' ? t.table_nom : `${t.schema_nom}.${t.table_nom}`] = await toute(t.schema_nom, t.table_nom, taille);
  }
  return JSON.parse(JSON.stringify({ version: 2, tables: { ...tables, 'auth.users': [{ id: 'x' }] } }));
}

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

test('lecture par clé : reprise après la dernière clé, bornes en lignes et en octets, au moins une ligne par page', async () => {
  const p1 = await page('public', 'zz_lourde', null, 2);
  assert.deepEqual(p1.lignes.map(l => l.id), [1, 2]);
  assert.deepEqual(p1.suivant, { id: 2 });
  assert.equal(p1.fin, false);
  const p2 = await page('public', 'zz_lourde', p1.suivant, 2);
  assert.deepEqual(p2.lignes.map(l => l.id), [3, 4]);
  const p3 = await page('public', 'zz_lourde', p2.suivant, 2);
  assert.deepEqual(p3.lignes.map(l => l.id), [5]);
  assert.equal(p3.fin, true);
  assert.deepEqual(p3.suivant, { id: 5 });

  const octets = await page('public', 'zz_lourde', null, 1000, 1500);
  assert.deepEqual(octets.lignes.map(l => l.id), [1], 'une ligne de ~1 Ko par page de 1,5 Ko');
  assert.equal(octets.fin, false);
  const minuscule = await page('public', 'zz_lourde', null, 1000, 10);
  assert.equal(minuscule.lignes.length, 1, 'une ligne plus grosse que la borne passe seule');

  const vide = await page('public', 'zz_lourde', { id: 5 });
  assert.deepEqual(vide.lignes, []);
  assert.equal(vide.fin, true);
  assert.deepEqual(vide.suivant, { id: 5 });

  const c1 = await page('public', 'zz_part', null, 2);
  assert.deepEqual(c1.lignes.map(l => [l.id, l.jour]), [[1, '2026-03-01'], [2, '2026-04-01']], 'le parent partitionné rend les lignes des partitions');
  assert.deepEqual(c1.suivant, { id: 2, jour: '2026-04-01' }, 'clé composite');
  const c2 = await page('public', 'zz_part', c1.suivant, 2);
  assert.deepEqual(c2.lignes.map(l => [l.id, l.jour]), [[2, '2026-05-01']], 'comparaison de la clé composite entière, dans son type (date)');

  assert.deepEqual((await toute('public', 'zz_sans_cle', 1)).map(l => l.x).sort(), [7, 8], 'sans clé : reprise après le dernier ctid');
  assert.ok((await toute('growth', 'zz_journal', 1)).length === 4, 'colonne au nom accentué, schéma growth');
  const g = await page('growth', 'jobs');
  assert.ok(g.lignes.length > 0, 'growth.jobs lisible (tâches semées par les migrations)');
  await assert.rejects(page('public', 'zz_lourde', 'x'), /Reprise invalide/);
});

test('écriture pendant la lecture : aucune ligne existante perdue ni lue deux fois (clés UUID)', async () => {
  const p1 = await page('public', 'zz_uuid', null, 2);
  assert.deepEqual(p1.lignes.map(l => l.n), [1, 2]);
  // La vitrine insère une ligne dont la clé se classe AVANT la reprise : avec un décalage, la ligne 2 revenait.
  await db.query(`INSERT INTO public.zz_uuid VALUES ('05000000-0000-0000-0000-000000000000', 99)`);
  const reste = [];
  for (let apres = p1.suivant, n = 0; ; n++) {
    if (n > 20) throw new Error('pagination sans fin');
    const p = await page('public', 'zz_uuid', apres, 2);
    reste.push(...p.lignes);
    if (p.fin) break;
    apres = p.suivant;
  }
  assert.deepEqual([...p1.lignes, ...reste].map(l => l.n), [1, 2, 3, 4]);
  await db.query(`DELETE FROM public.zz_uuid WHERE n = 99`);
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
  const svg = await exporter();
  assert.equal(svg.tables.zz_lourde.length, 5);
  assert.ok(svg.tables['growth.jobs'].length > 0);
  const jobsAvant = (await db.query('SELECT code, priority FROM growth.jobs ORDER BY boutique_id, code')).rows;
  const identAvant = (await db.query('SELECT id, a, double FROM public.zz_ident ORDER BY id')).rows;

  /* Perte simulée. */
  await db.exec(`DELETE FROM growth.jobs; DELETE FROM public.zz_lourde WHERE id IN (2, 4); DELETE FROM public.zz_ident;
                 UPDATE public.zz_lourde SET corps = 'modifié' WHERE id = 1;`);

  const filtre = new Set(['growth.jobs', 'zz_lourde', 'zz_ident', 'auth.users', 'table_disparue']);
  const svgAvecDisparue = { ...svg, tables: { ...svg.tables, table_disparue: [{ id: 1 }] } };
  const detail = await restaurerDans(client(db), svgAvecDisparue, { filtre });
  const par = Object.fromEntries(detail.map(d => [d.table, d]));
  assert.ok(!('auth.users' in par), 'les comptes ne sont jamais restaurés');
  assert.equal(par.table_disparue.absente, true);
  assert.equal(par['growth.jobs'].ecrites, jobsAvant.length);
  assert.equal(par.zz_lourde.ecrites, 2, 'fusion : seules les lignes absentes');
  assert.deepEqual(par.zz_ident.sequences, {}, 'même base : la séquence était déjà au bon numéro');
  assert.deepEqual((await db.query('SELECT code, priority FROM growth.jobs ORDER BY boutique_id, code')).rows, jobsAvant);
  assert.deepEqual((await db.query('SELECT id, a, double FROM public.zz_ident ORDER BY id')).rows, identAvant, 'identité gardée, colonne calculée recalculée');
  assert.equal((await db.query('SELECT corps FROM public.zz_lourde WHERE id = 1')).rows[0].corps, 'modifié', 'la fusion n’écrase rien');

  /* Remplacement : la sauvegarde fait foi. */
  await restaurerDans(client(db), svg, { filtre: new Set(['zz_lourde']), remplacer: true });
  assert.equal((await db.query('SELECT corps FROM public.zz_lourde WHERE id = 1')).rows[0].corps, 'a'.repeat(1000));
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.zz_lourde')).rows[0].n, 5);
});

test('restauration dans une base NEUVE : séquences avancées, l’insertion suivante passe ; jamais reculées ensuite', async () => {
  const svg = await exporter();
  const neuve = await base();
  try {
    await neuve.exec(TABLES_TEST);
    const filtre = new Set(['zz_ident', 'zz_serie', 'growth.zz_journal']);
    const detail = Object.fromEntries((await restaurerDans(client(neuve), svg, { filtre })).map(d => [d.table, d]));
    assert.deepEqual(detail.zz_ident.sequences, { id: '2' });
    assert.deepEqual(detail.zz_serie.sequences, { id: '3' });
    assert.deepEqual(detail['growth.zz_journal'].sequences, { id: '4' });

    // Sans le recalage, chacune de ces insertions échouait : clé en double (séquence restée à 1).
    assert.equal((await neuve.query(`INSERT INTO public.zz_ident (a) VALUES (30) RETURNING id`)).rows[0].id, 3);
    assert.equal((await neuve.query(`INSERT INTO public.zz_serie (v) VALUES ('quatre') RETURNING id`)).rows[0].id, 4);
    assert.equal(Number((await neuve.query(`INSERT INTO growth.zz_journal ("Libellé") VALUES ('e') RETURNING id`)).rows[0].id), 5);

    // Fusion dans une base qui a continué de vivre : rien n'est reculé.
    await neuve.query(`SELECT setval(pg_get_serial_sequence('public.zz_serie', 'id'), 100)`);
    const encore = Object.fromEntries((await restaurerDans(client(neuve), svg, { filtre })).map(d => [d.table, d]));
    assert.deepEqual(encore.zz_ident.sequences, {});
    assert.deepEqual(encore.zz_serie.sequences, {});
    assert.equal((await neuve.query(`INSERT INTO public.zz_ident (a) VALUES (40) RETURNING id`)).rows[0].id, 4);
    assert.equal((await neuve.query(`INSERT INTO public.zz_serie (v) VALUES ('cinq') RETURNING id`)).rows[0].id, 101);

    // Remplacement dans la base neuve : la séquence reste devant les lignes rechargées.
    await restaurerDans(client(neuve), svg, { filtre: new Set(['zz_ident']), remplacer: true });
    assert.equal((await neuve.query(`INSERT INTO public.zz_ident (a) VALUES (50) RETURNING id`)).rows[0].id, 5);
  } finally {
    await neuve.close();
  }
});

test('retour arrière : supprime les deux fonctions, réapplication propre', async () => {
  const { readFile } = await import('node:fs/promises');
  await db.exec(await readFile(resolve(racine, 'supabase/rollback/20261207030000_sauvegarde_inventaire_down.sql'), 'utf8'));
  const reste = (await db.query("SELECT count(*)::int AS n FROM pg_proc WHERE proname IN ('sauvegarde_inventaire_v1', 'sauvegarde_page_v1')")).rows[0].n;
  assert.equal(reste, 0);
  await db.exec(await readFile(resolve(racine, 'supabase/migrations/20261207030000_sauvegarde_inventaire.sql'), 'utf8'));
  await db.exec(await readFile(resolve(racine, 'supabase/migrations/20261207030000_sauvegarde_inventaire.sql'), 'utf8'));
  assert.ok((await inventaire()).length > 60, 'rejouable deux fois');
  await db.close();
});
