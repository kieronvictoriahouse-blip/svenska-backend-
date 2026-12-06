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

  const permissions = await db.query(
    "SELECT has_column_privilege('anon', 'public.products', 'cost_price', 'SELECT') AS cost_visible",
  );
  assert.equal(permissions.rows[0].cost_visible, false);
  await db.exec('SET ROLE anon;');
  const cartProtection = await db.query("SELECT row_security_active('public.live_carts'::regclass) AS active");
  assert.equal(cartProtection.rows[0].active, true);
});
