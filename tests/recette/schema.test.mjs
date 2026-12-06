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
  await assert.rejects(() => insererTentative(tentativeB, 'fixture-a'), { code: '23514' });
  await assert.rejects(() => insererTentative(tentativeB, 'fixture-b'), { code: '23514' });
  await db.query(
    "INSERT INTO public.conversion_checkout_attempts (id, boutique_id, is_test, cart_id, cart_revision, request_hash, expires_at) VALUES ($1,'sc',TRUE,$2,'test-stock-a',repeat('c',64),now()+interval '3 hours')",
    [tentativeB, '51a0c7fe-1732-4c93-b9e3-1d3cb2f8bdc4'],
  );
  const droitsTentatives = await db.query(
    "SELECT has_table_privilege('anon', 'public.conversion_checkout_attempts', 'SELECT') AS read_public, " +
    "has_table_privilege('service_role', 'public.conversion_checkout_attempts', 'UPDATE') AS update_service",
  );
  assert.deepEqual(droitsTentatives.rows, [{ read_public: false, update_service: true }]);

  const produitBloque = 'e1010000-0000-4000-8000-000000000001';
  const tentativeConcurrente = '169a72a3-4f11-4aa3-93ea-f31d98d51c1f';
  const autrePanier = '51a0c7fe-1732-4c93-b9e3-1d3cb2f8bdc3';
  await db.query(
    "INSERT INTO public.conversion_checkout_attempts (id, boutique_id, is_test, cart_id, cart_revision, request_hash, expires_at) VALUES ($1,'sc',TRUE,$2,'test-stock-b',repeat('b',64),now()+interval '3 hours')",
    [tentativeConcurrente, autrePanier],
  );
  const reserver = async (id, n) => (await db.query(
    'SELECT public.conversion_reserve_stock($1, $2::jsonb) AS ok', [id, JSON.stringify([{ product_id: produitBloque, qty: n }])],
  )).rows[0].ok;
  assert.equal(await reserver(tentativeB, 6), true);
  assert.equal(await reserver(tentativeB, 6), true);
  assert.equal(await reserver(tentativeConcurrente, 3), false);
  const engagement = async (testMode) => (await db.query(
    'SELECT quantity::int FROM public.conversion_stock_engaged(ARRAY[$1::uuid],$2)', [produitBloque, testMode],
  )).rows[0]?.quantity ?? 0;
  assert.equal(await engagement(true), 6);
  assert.equal(await engagement(false), 0);

  const ordre = '07d41e31-4704-489e-816e-ca81fa4fb914';
  await db.query("UPDATE public.conversion_checkout_attempts SET status = 'open', stripe_session_id = 'cs_test_fixture' WHERE id = $1", [tentativeB]);
  await db.query(
    "INSERT INTO public.orders (id, order_number, boutique_id, is_test, lines, conversion_attempt_id) VALUES ($1, 'REC-FIX-STOCK', 'sc', TRUE, $2::jsonb, $3)",
    [ordre, JSON.stringify([{ product_id: produitBloque, qty: 6, price: 12.20 }]), tentativeB],
  );
  const payer = async (session) => (await db.query(
    'SELECT public.conversion_commit_paid_order($1,$2,$3,TRUE,$4::jsonb,NULL) AS ok',
    [ordre, tentativeB, session, JSON.stringify({ subtotal: 73.2, total: 73.2, discount: 0, shipping: 0 })],
  )).rows[0].ok;
  assert.equal(await payer('cs_test_autre'), false);
  assert.equal(await payer('cs_test_fixture'), true);
  assert.equal(await payer('cs_test_fixture'), true);
  assert.equal(await engagement(true), 6);
  const getJobs = async () => (await db.query('SELECT order_id FROM public.conversion_claim_payment_jobs(TRUE, 1)')).rows;
  assert.deepEqual(await getJobs(), [{ order_id: ordre }]);
  assert.deepEqual(await getJobs(), []);
  await db.query("UPDATE public.conversion_payment_jobs SET lease_until = now() - interval '1 minute' WHERE order_id = $1", [ordre]);
  assert.deepEqual(await getJobs(), [{ order_id: ordre }]);
  const privileges = await db.query("SELECT has_function_privilege('anon', 'public.conversion_reserve_stock(uuid,jsonb)', 'execute') AS allowed");
  assert.equal(privileges.rows[0].allowed, false);

  const panierCohorte = 'e2010000-0000-4000-8000-000000000001';
  const tentativeCohorte = 'e2010000-0000-4000-8000-000000000002';
  const commandeCohorte = 'e2010000-0000-4000-8000-000000000003';
  await db.query(
    "INSERT INTO public.conversion_cart_registry (boutique_id,is_test,cart_id,created_at) VALUES ('sc',true,$1,'2026-11-01')",
    [panierCohorte],
  );
  await db.query(
    'INSERT INTO public.conversion_checkout_attempts (id, boutique_id, is_test, cart_id, cart_revision, request_hash, expires_at, stripe_session_id)' +
    " VALUES ($1,'sc',true,$2,'fixture-registre',repeat('a',64),now()+interval '3 hours','cs_test_cohorte')",
    [tentativeCohorte, panierCohorte],
  );
  await db.exec("UPDATE public.products SET cost_price = 4 WHERE id = 'e1010000-0000-4000-8000-000000000001'");
  await db.query(
    'INSERT INTO public.orders (id,order_number,boutique_id,is_test,conversion_attempt_id,status,stripe_session_id,total,shipping,lines)' +
    " VALUES ($1,'SD-TEST-COHORTE','sc',true,$2,'paid','cs_test_cohorte',29,5,$3::jsonb)",
    [commandeCohorte, tentativeCohorte, JSON.stringify([{ product_id: 'e1010000-0000-4000-8000-000000000001', qty: 2, price: 12 }])],
  );
  await db.query("UPDATE public.conversion_checkout_attempts SET status = 'paid' WHERE id = $1", [tentativeCohorte]);
  // Le coût courant et le total courant peuvent changer. Le snapshot reste celui du paiement.
  await db.exec("UPDATE public.products SET cost_price = 6 WHERE id = 'e1010000-0000-4000-8000-000000000001'");
  await db.query("UPDATE public.orders SET total = 27, stripe_fee_eur = 0.96, stripe_balance_tx = 'txn_fixture', fx_source = 'stripe' WHERE id = $1", [commandeCohorte]);
  const cohorte = await db.query(
    "SELECT cart_id, cart_created_at IS NOT NULL AS inscrit, attempt_status, session_rapprochee, capture_amount::text AS capture," +
    " pmp_marchandises_minor::text AS pmp, pmp_cadeaux_minor::text AS cadeaux, stripe_fee_verified" +
    " FROM public.conversion_lire_cohorte('sc',true,'2026-11-01','2026-11-02')",
  );
  assert.deepEqual(cohorte.rows, [{
    cart_id: panierCohorte, inscrit: true, attempt_status: 'paid', session_rapprochee: true,
    capture: '29.00', pmp: '800', cadeaux: '0', stripe_fee_verified: true,
  }]);
  assert.deepEqual((await db.query("SELECT * FROM public.conversion_lire_cohorte('sc',false,'2026-11-01','2026-11-02')")).rows, []);
  const droitsCohorte = await db.query(
    "SELECT has_table_privilege('anon','public.conversion_cart_registry','SELECT') AS read_public," +
    " has_function_privilege('authenticated','public.conversion_lire_cohorte(text,boolean,timestamptz,timestamptz)','execute') AS execute_public",
  );
  assert.deepEqual(droitsCohorte.rows, [{ read_public: false, execute_public: false }]);

  const permissions = await db.query(
    "SELECT has_column_privilege('anon', 'public.products', 'cost_price', 'SELECT') AS cost_visible",
  );
  assert.equal(permissions.rows[0].cost_visible, false);
  await db.exec('SET ROLE anon;');
  const cartProtection = await db.query("SELECT row_security_active('public.live_carts'::regclass) AS active");
  assert.equal(cartProtection.rows[0].active, true);
});
