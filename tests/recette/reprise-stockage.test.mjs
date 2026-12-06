import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migration = resolve(import.meta.dirname, '../../supabase/migrations/20261206124012_conversion_cart_recoveries.sql');
const panier = 'f9010000-0000-4000-8000-000000000001';
const panierPaye = 'f9010000-0000-4000-8000-000000000002';
const panierExpire = 'f9010000-0000-4000-8000-000000000003';
const tentative = 'f9010000-0000-4000-8000-000000000101';
const source = { items: [{ id: '42', quantity: 1, variant: null }], delivery_mode: 'pickup', country: 'FR' };
const h = (n) => n.repeat(64);

test('la migration isole les liens, refuse une commande payée et purge les expirations de façon idempotente', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE TABLE public.conversion_checkout_attempts (id uuid, cart_id uuid, boutique_id text, is_test boolean, status text);
    CREATE TABLE public.orders (conversion_attempt_id uuid, boutique_id text, is_test boolean, status text);
    GRANT SELECT ON public.orders, public.conversion_checkout_attempts TO service_role;
  `);
  await db.exec(await readFile(migration, 'utf8'));
  const droits = await db.query(
    "SELECT has_table_privilege('anon','public.conversion_cart_recoveries','SELECT') AS read_public," +
    " has_function_privilege('authenticated','public.conversion_lire_reprise(text,boolean,text)','EXECUTE') AS rpc_public",
  );
  assert.deepEqual(droits.rows, [{ read_public: false, rpc_public: false }]);
  await db.query(
    "INSERT INTO public.conversion_checkout_attempts VALUES ($1,$2,'sc',TRUE,'pending')", [tentative, panierPaye],
  );
  await db.exec('SET ROLE service_role');
  const creer = (cartId, empreinte, testPartition = true) => db.query(
    "SELECT public.conversion_creer_reprise('sc',$1,$2,$3,$4::jsonb,now(),now()+interval '7 days') AS cree",
    [testPartition, cartId, empreinte, JSON.stringify(source)],
  );
  const lire = (empreinte, testPartition = true, boutique = 'sc') => db.query(
    'SELECT cart_id,cart_payload FROM public.conversion_lire_reprise($1,$2,$3)', [boutique, testPartition, empreinte],
  );
  assert.equal((await creer(panier, h('a'))).rows[0].cree, true);
  assert.deepEqual((await lire(h('a'))).rows, [{ cart_id: panier, cart_payload: source }]);
  assert.deepEqual((await lire(h('a'), false)).rows, []);
  assert.deepEqual((await lire(h('a'), true, 'fc')).rows, []);
  const reserver = (empreinte) => db.query(
    "SELECT etat, reserve_at::text AS reserve_at FROM public.conversion_reserver_courriel_reprise('sc',$1)", [empreinte],
  );
  assert.equal((await creer(panier, h('9'), false)).rows[0].cree, true);
  assert.deepEqual((await reserver(h('9'))).rows, []);
  const preuve = (await reserver(h('a'))).rows[0];
  assert.equal(preuve.etat, 'reserve');
  assert.ok(preuve.reserve_at);
  assert.equal((await reserver(h('a'))).rows[0].etat, 'en_cours');
  const confirmation = await db.query(
    "SELECT public.conversion_confirmer_courriel_reprise('sc',$1,$2) AS ok", [h('a'), preuve.reserve_at],
  );
  assert.equal(confirmation.rows[0].ok, true);
  assert.equal((await reserver(h('a'))).rows[0].etat, 'collecte');
  assert.equal((await creer(panier, h('b'))).rows[0].cree, true);
  assert.deepEqual((await lire(h('a'))).rows, []);
  assert.equal((await lire(h('b'))).rows.length, 1);
  assert.equal((await reserver(h('b'))).rows[0].etat, 'reserve');
  await db.query("SELECT public.conversion_revoquer_reprise('sc',true,$1)", [h('b')]);
  assert.deepEqual((await lire(h('b'))).rows, []);

  assert.equal((await creer(panierPaye, h('c'))).rows[0].cree, true);
  await db.exec('RESET ROLE');
  await db.query("INSERT INTO public.orders VALUES ($1,'sc',true,'paid')", [tentative]);
  await db.exec('SET ROLE service_role');
  assert.deepEqual((await lire(h('c'))).rows, []);
  assert.equal((await creer(panierPaye, h('d'))).rows[0].cree, false);

  await db.query(
    'INSERT INTO public.conversion_cart_recoveries (boutique_id,is_test,cart_id,token_hash,cart_payload,requested_at,expires_at)' +
    " VALUES ('sc',true,$1,$2,$4::jsonb,now()-interval '8 days',now()-interval '1 day')," +
    " ('sc',false,$1,$3,$4::jsonb,now()-interval '8 days',now()-interval '1 day')",
    [panierExpire, h('e'), h('f'), JSON.stringify(source)],
  );
  assert.deepEqual((await lire(h('e'))).rows, []);
  assert.equal((await db.query('SELECT public.conversion_purger_reprises(true) AS nombre')).rows[0].nombre, 1);
  assert.equal((await db.query('SELECT public.conversion_purger_reprises(true) AS nombre')).rows[0].nombre, 0);
  assert.equal((await db.query('SELECT public.conversion_purger_reprises(false) AS nombre')).rows[0].nombre, 1);
});
