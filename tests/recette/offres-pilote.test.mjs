import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migration = new URL('../../supabase/migrations/20261206123124_conversion_offer_trials.sql', import.meta.url);

const jeton = digit => digit.repeat(64);
const id = digit => 'f1100000-0000-4000-8000-00000000000' + digit;

test('PR10 PostgreSQL applique les droits, la version, le témoin et un quota atomique', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');
  await db.exec(await readFile(migration, 'utf8'));
  const scalar = async (sql, params = []) => (await db.query(sql, params)).rows[0].resultat;
  const affecter = (hash, bras = 'traitement', part = 5000) => scalar(
    'SELECT public.conversion_affecter_offre($1,$2,$3,$4,$5) AS resultat',
    ['sc', 'recette-v1', hash, bras, part],
  );
  const reserver = (hash, cle, over = {}) => scalar(
    'SELECT public.conversion_reserver_offre($1,$2,$3,$4,$5,$6,$7,$8) AS resultat',
    [over.boutique || 'sc', 'recette-v1', hash, cle, over.offre || 'essai', over.devise || 'EUR', over.montant ?? 300, over.contribution ?? 730],
  );
  const clore = (cle, etat) => scalar(
    'SELECT public.conversion_clore_reservation_offre($1,$2,$3,$4) AS resultat',
    ['sc', 'recette-v1', cle, etat],
  );

  await t.test('aucune RPC ni lecture exposée aux rôles publics', async () => {
    await db.exec('SET ROLE anon');
    await assert.rejects(() => affecter(jeton('a')), { code: '42501' });
    await assert.rejects(() => db.query('SELECT * FROM conversion_experiments.offer_assignments'), { code: '42501' });
    await db.exec('SET ROLE authenticated');
    await assert.rejects(() => reserver(jeton('a'), id('1')), { code: '42501' });
    await assert.rejects(() => clore(id('1'), 'released'), { code: '42501' });
    await db.exec('RESET ROLE');
  });

  await t.test('un pilote désactivé et des plafonds à zéro ferment à la création', async () => {
    const initial = await db.query(
      "INSERT INTO conversion_experiments.offer_trials " +
      "(boutique_id, version, devise, debut, fin, part_temoin_pb, plancher_minor) " +
      "VALUES ('sc','recette-v1','EUR',now()-interval '1 day',now()+interval '1 day',5000,700) " +
      "RETURNING actif, plafond_panier_minor, budget_periode_minor, quota_reservations",
    );
    assert.deepEqual(initial.rows, [{ actif: false, plafond_panier_minor: 0, budget_periode_minor: 0, quota_reservations: 0 }]);
    await db.exec('SET ROLE service_role');
    assert.equal(await affecter(jeton('a')), null);
    assert.equal(await reserver(jeton('a'), id('1')), 'hors_pilote');
    await db.exec('RESET ROLE');
  });

  await t.test('l’affectation persistée est stable et le groupe témoin ne réserve rien', async () => {
    await db.exec('UPDATE conversion_experiments.offer_trials SET actif = true, plafond_panier_minor = 400, budget_periode_minor = 600, quota_reservations = 2');
    await db.exec('SET ROLE service_role');
    assert.equal(await affecter(jeton('a'), 'temoin', 4000), null);
    assert.equal(await affecter(jeton('a'), 'temoin'), 'temoin');
    assert.equal(await affecter(jeton('a')), 'temoin');
    assert.equal(await reserver(jeton('a'), id('1')), 'hors_traitement');
    for (const digit of ['b', 'c', 'd']) assert.equal(await affecter(jeton(digit)), 'traitement');
  });

  await t.test('la première requête valide arbitre le dernier quota et les relances réseau', async () => {
    assert.equal(await reserver(jeton('b'), id('1'), { contribution: 699 }), 'plancher');
    assert.equal(await reserver(jeton('b'), id('1'), { montant: 401 }), 'plafond_panier');
    assert.equal(await reserver(jeton('b'), id('1'), { devise: 'USD' }), 'hors_pilote');
    assert.equal(await reserver(jeton('b'), id('1'), { boutique: 'aa' }), 'hors_pilote');
    const original = await Promise.all([
      reserver(jeton('b'), id('1')),
      reserver(jeton('c'), id('2')),
      reserver(jeton('d'), id('3')),
    ]);
    assert.deepEqual(original.sort(), ['quota', 'reserved', 'reserved']);
    assert.equal(await reserver(jeton('b'), id('1')), 'reserved');
    assert.equal(await reserver(jeton('b'), id('1'), { offre: 'autre' }), 'conflit');
    assert.equal(await reserver(jeton('b'), id('9')), 'panier_engage');
  });

  await t.test('consommation et libération idempotentes, sans libération d’une capture payée', async () => {
    assert.equal(await clore(id('1'), 'consumed'), 'consumed');
    assert.equal(await clore(id('1'), 'consumed'), 'consumed');
    assert.equal(await clore(id('1'), 'released'), 'conflit');
    assert.equal(await clore(id('2'), 'released'), 'released');
    assert.equal(await clore(id('2'), 'released'), 'released');
    assert.equal(await reserver(jeton('d'), id('3'), { montant: 301 }), 'budget');
    assert.equal(await reserver(jeton('d'), id('3')), 'reserved');
    await db.exec('RESET ROLE');
    await db.exec('UPDATE conversion_experiments.offer_trials SET actif = false');
    await db.exec('SET ROLE service_role');
    assert.equal(await affecter(jeton('e')), null);
    assert.equal(await reserver(jeton('c'), id('4')), 'hors_pilote');
    assert.equal(await reserver(jeton('d'), id('3')), 'hors_pilote');
    assert.equal(await clore(id('3'), 'consumed'), 'consumed');
    assert.equal(await scalar("SELECT sum(montant_minor)::integer AS resultat FROM conversion_experiments.offer_reservations WHERE etat = 'consumed'"), 600);
  });
});
