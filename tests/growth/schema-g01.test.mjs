import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { base, fichier, migrations, racine, valeur } from './base-pglite.mjs';

/* Migration 101 (G01, sources Google) rejouée sur un PostgreSQL
   éphémère (PGlite) après le socle : tables privées, RLS sans
   politique, tâches et sources initiales, et clés d'upsert du code
   égales aux clés primaires. Sans réseau, données fictives. */

const require = createRequire(import.meta.url);
const { chargerTs } = require('./charger-ts.cjs');
const { CONFLITS, TACHES_SOURCES } = chargerTs('src/lib/growth/jobs/sources-google.ts', { '@/lib/supabase': { supabaseAdmin: {} } });

const TABLES = ['gsc_daily', 'gsc_page_index', 'merchant_products', 'merchant_perf_daily', 'ga4_daily'];

// Une ligne fictive par table, et la mesure que la seconde écriture modifie.
const EXEMPLES = {
  gsc_daily: [{ date: '2026-11-01', page: 'https://www.exemple.fr/a', query: 'q', country: 'fra', device: 'MOBILE', clicks: 1, impressions: 10, position: 2 }, 'clicks'],
  gsc_page_index: [{ url: 'https://www.exemple.fr/a', checked_on: '2026-11-02', verdict: 'NEUTRAL' }, 'verdict'],
  merchant_products: [{ snapshot_date: '2026-11-02', product_id: 'fr~FR~SKU-1', offer_id: 'SKU-1', status_free_listings: 'approved', issues: '[]' }, 'title'],
  merchant_perf_daily: [{ date: '2026-11-01', offer_id: 'SKU-1', program: 'free', clicks: 1, impressions: 5 }, 'clicks'],
  ga4_daily: [{ date: '2026-11-01', channel_group: 'Organic Search', source: 'google', medium: 'organic', campaign: '(organic)', landing_page: '/', sessions: 3 }, 'sessions'],
};
const NOUVELLE = { clicks: 7, verdict: 'PASS', title: 'Titre corrigé', sessions: 9 };

async function ecrire(db, table, ligne) {
  const cols = Object.keys(ligne);
  const conflit = CONFLITS[table];
  const maj = cols.filter(c => !conflit.split(',').includes(c)).map(c => `${c} = EXCLUDED.${c}`).join(', ');
  await db.query(
    `INSERT INTO growth.${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(', ')})
     ON CONFLICT (${conflit}) DO UPDATE SET ${maj}`,
    cols.map(c => ligne[c]),
  );
}

test('G01 : faits Google privés, tâches déclarées, clés d’upsert du code', async t => {
  const db = await base();
  t.after(() => db.close());

  await t.test('cinq tables, aucun droit pour anon ni authenticated, RLS sans politique', async () => {
    for (const table of TABLES) {
      const existe = await valeur(db, `SELECT to_regclass($1) IS NOT NULL AS ok`, ['growth.' + table]);
      assert.equal(existe.ok, true, 'table absente : ' + table);
      for (const role of ['anon', 'authenticated']) {
        for (const droit of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
          const r = await valeur(db, `SELECT has_table_privilege($1, $2, $3) AS ok`, [role, 'growth.' + table, droit]);
          assert.equal(r.ok, false, `${role} a ${droit} sur growth.${table}`);
        }
      }
      const rls = await valeur(db, `SELECT relrowsecurity FROM pg_class WHERE oid = $1::regclass`, ['growth.' + table]);
      assert.equal(rls.relrowsecurity, true, 'RLS inactive sur growth.' + table);
      const pol = await valeur(db, `SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'growth' AND tablename = $1`, [table]);
      assert.equal(pol.n, 0);
      for (const droit of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        const sr = await valeur(db, `SELECT has_table_privilege('service_role', $1, $2) AS ok`, ['growth.' + table, droit]);
        assert.equal(sr.ok, true, `service_role sans ${droit} sur growth.${table}`);
      }
      const fk = await valeur(db, `SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'f' AND confrelid = 'public.boutiques'::regclass`, ['growth.' + table]);
      assert.equal(fk.n, 1, 'boutique_id doit référencer public.boutiques');
    }
    const f = await valeur(db, `SELECT has_function_privilege('anon', 'growth.horodater_maj()', 'EXECUTE') AS ok`);
    assert.equal(f.ok, false);
  });

  await t.test('tâches sources.* du moteur ORC et sources non configurées au départ', async () => {
    const jobs = (await db.query(`SELECT code, engine, cadence, enabled FROM growth.jobs WHERE code LIKE 'sources.%' ORDER BY code`)).rows;
    assert.deepEqual(jobs, [
      { code: 'sources.ga4', engine: 'ORC', cadence: 'daily', enabled: true },
      { code: 'sources.gsc', engine: 'ORC', cadence: 'daily', enabled: true },
      { code: 'sources.gsc_index', engine: 'ORC', cadence: 'weekly:1', enabled: true },
      { code: 'sources.merchant', engine: 'ORC', cadence: 'daily', enabled: true },
    ]);
    assert.deepEqual(jobs.map(j => j.code), Object.keys(TACHES_SOURCES).sort(), 'chaque ligne a sa tâche enregistrée');
    const sources = (await db.query(`SELECT source, configured, last_success_at FROM growth.source_status WHERE source IN ('gsc', 'merchant', 'ga4') ORDER BY source`)).rows;
    assert.deepEqual(sources, [
      { source: 'ga4', configured: false, last_success_at: null },
      { source: 'gsc', configured: false, last_success_at: null },
      { source: 'merchant', configured: false, last_success_at: null },
    ]);
  });

  await t.test('les clés de conflit du code sont les clés primaires : l’upsert remplace sans doublon', async () => {
    for (const table of TABLES) {
      const pk = (await db.query(
        `SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
          WHERE i.indrelid = $1::regclass AND i.indisprimary`, ['growth.' + table])).rows.map(r => r.attname).sort();
      assert.deepEqual(pk, CONFLITS[table].split(',').sort(), 'clé primaire de growth.' + table);

      const [ligne, mesure] = EXEMPLES[table];
      await ecrire(db, table, ligne);
      await ecrire(db, table, { ...ligne, [mesure]: NOUVELLE[mesure] });
      const r = await valeur(db, `SELECT count(*)::int AS n, max(${mesure}::text) AS v, bool_and(boutique_id = 'sc') AS sc FROM growth.${table}`);
      assert.deepEqual(r, { n: 1, v: String(NOUVELLE[mesure]), sc: true }, 'upsert de growth.' + table);
    }
    const h = await valeur(db, `SELECT updated_at >= created_at AS ok FROM growth.gsc_daily`);
    assert.equal(h.ok, true);
  });

  await t.test('contraintes : mesures positives, programme et statuts connus', async () => {
    const g = EXEMPLES.gsc_daily[0];
    await assert.rejects(ecrire(db, 'gsc_daily', { ...g, query: 'neg', clicks: -1 }));
    await assert.rejects(ecrire(db, 'gsc_daily', { ...g, query: 'pos', position: 0 }));
    await ecrire(db, 'gsc_daily', { ...g, query: '(autres)', position: null });
    await assert.rejects(ecrire(db, 'merchant_perf_daily', { ...EXEMPLES.merchant_perf_daily[0], program: 'payant' }));
    await assert.rejects(ecrire(db, 'merchant_products', { ...EXEMPLES.merchant_products[0], product_id: 'x', status_shopping_ads: 'ok' }));
    await assert.rejects(ecrire(db, 'ga4_daily', { ...EXEMPLES.ga4_daily[0], landing_page: '/x', sessions: -2 }));
    await assert.rejects(db.query(`INSERT INTO growth.gsc_daily (boutique_id, date, page, query) VALUES ('inconnue', '2026-11-01', 'p', 'q')`), 'boutique inconnue');
  });

  await t.test('la migration se rejoue, le retour arrière ne touche qu’à G01', async () => {
    await fichier(db, resolve(migrations, '101_growth_sources_google.sql'));
    const n = await valeur(db, `SELECT count(*)::int AS n FROM growth.jobs WHERE code LIKE 'sources.%'`);
    assert.equal(n.n, 4);
    const donnees = await valeur(db, `SELECT count(*)::int AS n FROM growth.gsc_daily`);
    assert.equal(donnees.n, 2, 'données conservées au rejeu');

    await fichier(db, resolve(racine, 'supabase/rollback/101_growth_sources_google_down.sql'));
    for (const table of TABLES) assert.equal((await valeur(db, `SELECT to_regclass($1) IS NULL AS ok`, ['growth.' + table])).ok, true);
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.jobs WHERE code LIKE 'sources.%'`)).n, 0);
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.engines`)).n, 12, 'socle intact (10 + SUP + AGT)');

    await fichier(db, resolve(migrations, '101_growth_sources_google.sql'));
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.jobs WHERE code LIKE 'sources.%'`)).n, 4);
  });
});
