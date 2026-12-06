import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { base, fichier, migrations, valeur } from './base-pglite.mjs';

/* Migration 102 (PIE) rejouée sur le schéma historique réel, dans un
   PostgreSQL éphémère (PGlite), sans réseau : les vues compilent et
   filtrent comme velocity.ts, aucun droit public, RLS partout, tâches
   et réglages neutres. Données fictives uniquement. */

const TABLES_PIE = ['stock_lots', 'demand_forecasts', 'lost_sales', 'product_scores', 'restock_lists', 'product_affinities'];

test('PIE : vues, tables, droits et données initiales', async t => {
  const db = await base();
  t.after(() => db.close());

  await t.test('les vues compilent et appliquent le filtre de velocity.ts', async () => {
    const produit = await valeur(db, `INSERT INTO public.products (name_sv, name_fr, name_en, price) VALUES ('A', 'A', 'A', 5) RETURNING id`);
    const box = await valeur(db, `INSERT INTO public.products (name_sv, name_fr, name_en, price) VALUES ('B', 'B', 'B', 9) RETURNING id`);
    const lignes = JSON.stringify([{ product_id: produit.id, name: 'A', qty: 2, price: 5 }, { product_id: box.id, qty: 1, price: 9 }]);
    const ins = `INSERT INTO public.orders (order_number, status, lines, is_test, exclude_from_stats, customer_email, notes)
                 VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)`;
    await db.query(ins, ['T-1', 'paid', lignes, false, false, ' Client@Example.test ', null]);
    await db.query(ins, ['T-2', 'delivered', lignes, false, false, null, '[CAISSE] ticket']);
    await db.query(ins, ['T-3', 'refunded', JSON.stringify(lignes), false, false, null, null]); // lignes rangées en chaîne JSON
    await db.query(ins, ['T-4', 'cancelled', lignes, false, false, null, null]);
    await db.query(ins, ['T-5', 'abandoned', lignes, false, false, null, null]);
    await db.query(ins, ['T-6', 'pending', lignes, false, false, null, null]);
    await db.query(ins, ['T-7', 'paid', lignes, true, false, null, null]);
    await db.query(ins, ['T-8', 'paid', lignes, false, true, null, null]);
    await db.query(ins, ['T-9', 'shipped', JSON.stringify('pas du json'), false, false, null, null]);

    const cmd = (await db.query(`SELECT order_number, canal, client_hash, jsonb_array_length(lines) AS n FROM growth.v_paid_orders ORDER BY order_number`)).rows;
    assert.deepEqual(cmd.map(r => r.order_number), ['T-1', 'T-2', 'T-3', 'T-9']);
    assert.equal(cmd[0].canal, 'web');
    assert.equal(cmd[1].canal, 'caisse');
    assert.match(cmd[0].client_hash, /^[0-9a-f]{32}$/, 'empreinte, jamais l’adresse');
    assert.equal(cmd[0].client_hash, (await valeur(db, `SELECT md5('client@example.test') AS h`)).h);
    assert.equal(cmd[2].n, 2, 'lignes en chaîne JSON relues');
    assert.equal(cmd[3].n, 0, 'chaîne illisible : aucune ligne, pas d’erreur');

    const l = (await db.query(`SELECT product_id, qty::float AS qty, unit_price::float AS prix FROM growth.v_order_lines WHERE order_id = (SELECT id FROM public.orders WHERE order_number = 'T-1') ORDER BY line_no`)).rows;
    assert.deepEqual(l, [{ product_id: produit.id, qty: 2, prix: 5 }, { product_id: box.id, qty: 1, prix: 9 }]);
    const total = await valeur(db, `SELECT count(*)::int AS n FROM growth.v_order_lines`);
    assert.equal(total.n, 6);
    for (const v of ['v_paid_orders', 'v_order_lines']) {
      const opt = await valeur(db, `SELECT reloptions FROM pg_class WHERE oid = $1::regclass`, ['growth.' + v]);
      assert.ok((opt.reloptions || []).includes('security_invoker=true'), v + ' en security_invoker');
    }
  });

  await t.test('aucun droit pour anon ni authenticated, RLS sans politique', async () => {
    for (const objet of [...TABLES_PIE, 'v_paid_orders', 'v_order_lines']) {
      for (const role of ['anon', 'authenticated']) {
        for (const droit of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
          const r = await valeur(db, `SELECT has_table_privilege($1, $2, $3) AS ok`, [role, 'growth.' + objet, droit]);
          assert.equal(r.ok, false, `${role} a ${droit} sur growth.${objet}`);
        }
      }
    }
    for (const table of TABLES_PIE) {
      const rls = await valeur(db, `SELECT relrowsecurity FROM pg_class WHERE oid = $1::regclass`, ['growth.' + table]);
      assert.equal(rls.relrowsecurity, true, 'RLS inactive sur growth.' + table);
      const pol = await valeur(db, `SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'growth' AND tablename = $1`, [table]);
      assert.equal(pol.n, 0);
      const sr = await valeur(db, `SELECT has_table_privilege('service_role', $1, 'INSERT') AS ok`, ['growth.' + table]);
      assert.equal(sr.ok, true);
    }
    const f = await valeur(db, `SELECT has_function_privilege('anon', 'growth.lignes_json(jsonb)', 'EXECUTE') AS ok`);
    assert.equal(f.ok, false);
    const vs = await valeur(db, `SELECT has_table_privilege('service_role', 'growth.v_paid_orders', 'SELECT') AS ok`);
    assert.equal(vs.ok, true);
  });

  await t.test('tâches PIE sans source Google, réglages neutres', async () => {
    const jobs = (await db.query(`SELECT code, engine, cadence, requires_sources FROM growth.jobs WHERE code LIKE 'pie.%' ORDER BY priority`)).rows;
    assert.deepEqual(jobs.map(j => [j.code, j.cadence]), [['pie.previsions', 'daily'], ['pie.scores', 'daily'], ['pie.reassort', 'daily'], ['pie.affinites', 'weekly:1']]);
    for (const j of jobs) { assert.equal(j.engine, 'PIE'); assert.deepEqual(j.requires_sources, []); }
    const budget = await valeur(db, `SELECT value FROM growth.settings WHERE key = 'pie.budget_tournee_eur'`);
    assert.equal(budget.value, null, 'budget de tournée neutre : sans contrainte');
    const s = await valeur(db, `SELECT value FROM growth.settings WHERE key = 'pie.substitution'`);
    assert.equal(Number(s.value), 0.3);
    const poids = await valeur(db, `SELECT value FROM growth.settings WHERE key = 'pie.score.poids'`);
    assert.equal(Object.keys(poids.value).length, 9);
    const saisons = await valeur(db, `SELECT value FROM growth.settings WHERE key = 'pie.saisons'`);
    assert.ok(saisons.value.every(x => x.facteur === 1 || x.code === 'jul'), 'facteurs neutres sauf Noël');
  });

  await t.test('contraintes des tables', async () => {
    const p = await valeur(db, `SELECT id FROM public.products LIMIT 1`);
    await db.query(`INSERT INTO growth.stock_lots (product_id, quantity, best_before) VALUES ($1, 3, '2027-03-01')`, [p.id]);
    await assert.rejects(db.query(`INSERT INTO growth.stock_lots (product_id, quantity, best_before) VALUES ($1, 0, '2027-03-01')`, [p.id]));
    await assert.rejects(db.query(`INSERT INTO growth.stock_lots (product_id, quantity, best_before, source) VALUES ($1, 1, '2027-03-01', 'Pas Valide')`, [p.id]));
    await assert.rejects(db.query(`INSERT INTO growth.restock_lists (computed_on, status) VALUES ('2026-12-06', 'commandée')`), 'aucun statut de commande');
    const [a, b] = (await db.query(`SELECT id FROM public.products ORDER BY id LIMIT 2`)).rows.map(r => r.id);
    await assert.rejects(db.query(`INSERT INTO growth.product_affinities (computed_on, product_a, product_b, n_ab, n_a, n_b, commandes, support, confidence_ab, confidence_ba, lift, window_days)
      VALUES ('2026-12-06', $1, $2, 1, 1, 1, 1, 1, 1, 1, 1, 365)`, [b, a]), 'paire ordonnée');
  });

  await t.test('la migration se rejoue sans erreur ni doublon', async () => {
    await fichier(db, resolve(migrations, '102_growth_pie.sql'));
    const j = await valeur(db, `SELECT count(*)::int AS n FROM growth.jobs WHERE code LIKE 'pie.%'`);
    assert.equal(j.n, 4);
    const s = await valeur(db, `SELECT count(*)::int AS n FROM growth.settings WHERE key = 'pie.substitution'`);
    assert.equal(s.n, 1);
  });
});
