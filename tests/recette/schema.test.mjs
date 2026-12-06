import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';

const root = resolve(import.meta.dirname, '../..');
const migrationsDirectory = resolve(root, 'supabase/migrations');

// Le snapshot déposé à dcd98c8 contient l'historique jusqu'à 054,
// y compris 20260503_customer_profiles.sql (dépendance de 039).
const lastMigrationInSnapshot = 54;
const datedMigrationInSnapshot = '20260503_customer_profiles.sql';

async function runSqlFile(db, file) {
  try {
    await db.exec(await readFile(file, 'utf8'));
  } catch (error) {
    throw new Error('Échec du schéma de recette dans ' + file + ' : ' + error.message, { cause: error });
  }
}

test('rejoue le schéma historique et son delta sur un Postgres de recette vierge', async t => {
  const db = new PGlite({ extensions: { pgcrypto, uuid_ossp } });
  t.after(() => db.close());

  await runSqlFile(db, resolve(import.meta.dirname, 'supabase-fixture.sql'));
  await runSqlFile(db, resolve(root, 'install/schema.sql'));
  await db.exec('SET search_path = public, extensions; SET check_function_bodies = true; SET row_security = on;');
  await runSqlFile(db, resolve(root, 'install/seed.sql'));

  const migrations = (await readdir(migrationsDirectory)).filter(file => file.endsWith('.sql')).sort();
  assert.ok(migrations.includes(datedMigrationInSnapshot));
  assert.ok(migrations.includes('054_lots.sql'));

  const seen = new Set();
  for (const migration of migrations) {
    if (migration === datedMigrationInSnapshot) continue;
    const match = migration.match(/^(\d+)_[\w-]+\.sql$/);
    assert.ok(match, 'nom de migration inattendu : ' + migration);
    if (Number(match[1]) <= lastMigrationInSnapshot) continue;
    assert.ok(!seen.has(match[1]), 'deux migrations après le snapshot portent le numéro ' + match[1]);
    seen.add(match[1]);

    await runSqlFile(db, resolve(migrationsDirectory, migration));
  }
  assert.ok(seen.size >= 16, 'delta historique 055 à 071 attendu');
  t.diagnostic(seen.size + ' migrations rejouées après le snapshot');

  await db.query(
    'INSERT INTO public.products (id, name_fr, name_sv, name_en, price, boutique_id, frais, stock, track_stock) ' +
    'VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE), ($9, $10, $3, $4, $11, $6, TRUE, 3, TRUE)',
    [
      'e1010000-0000-4000-8000-000000000001', 'Crackers de recette', 'Testkex', 'Fixture crackers',
      12.20, 'sc', false, 8, 'e1010000-0000-4000-8000-000000000002', 'Produit frais de recette', 16.80,
    ],
  );
  const { rows } = await db.query(
    'SELECT price::text AS price, frais, stock FROM public.products WHERE boutique_id = $1 ORDER BY frais',
    ['sc'],
  );
  assert.deepEqual(rows, [
    { price: '12.20', frais: false, stock: 8 },
    { price: '16.80', frais: true, stock: 3 },
  ]);

  const panier = '51a0c7fe-1732-4c93-b9e3-1d3cb2f8bdc2';
  const tentativeA = 'b6f587f2-ca90-415a-88bb-093b706c91c5';
  const tentativeB = '169a72a3-4f11-4aa3-93ea-f31d98d51c1e';
  const insererTentative = (id, revision) => db.query(
    'INSERT INTO public.conversion_checkout_attempts ' +
    '(id, boutique_id, is_test, cart_id, cart_revision, request_hash, expires_at) ' +
    "VALUES ($1, 'sc', TRUE, $2, $3, repeat('a',64), now() + interval '3 hours')",
    [id, panier, revision],
  );
  await insererTentative(tentativeA, 'fixture-a');
  await assert.rejects(() => insererTentative(tentativeB, 'fixture-b'), { code: '23505' });
  await db.query("UPDATE public.conversion_checkout_attempts SET status = 'paid' WHERE id = $1", [tentativeA]);
  await assert.rejects(() => insererTentative(tentativeB, 'fixture-a'), { code: '23505' });
  await insererTentative(tentativeB, 'fixture-b');
  const droitsTentatives = await db.query(
    "SELECT has_table_privilege('anon', 'public.conversion_checkout_attempts', 'SELECT') AS read_public, " +
    "has_table_privilege('service_role', 'public.conversion_checkout_attempts', 'UPDATE') AS update_service",
  );
  assert.deepEqual(droitsTentatives.rows, [{ read_public: false, update_service: true }]);

  const permissions = await db.query(
    "SELECT has_column_privilege('anon', 'public.products', 'cost_price', 'SELECT') AS cost_visible",
  );
  assert.equal(permissions.rows[0].cost_visible, false);
  await db.exec('SET ROLE anon;');
  const cartProtection = await db.query("SELECT row_security_active('public.live_carts'::regclass) AS active");
  assert.equal(cartProtection.rows[0].active, true);
});
