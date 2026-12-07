import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { base, fichier, migrations, racine, valeur } from './base-pglite.mjs';

/* Double clé du Conversion Engine (20261207170000) dans un PostgreSQL
   éphémère (PGlite), sans réseau : table vide, droits, motif exigé pour
   allumer, journal à chaque changement, ni effacement ni réécriture du
   journal, retour arrière puis réapplication. Données fictives. */

const MIGRATION = resolve(migrations, '20261207170000_conversion_interrupteurs.sql');
const RETOUR = resolve(racine, 'supabase/rollback/20261207170000_conversion_interrupteurs_down.sql');
const refuse = async (db, sql, params, motif) => {
  await assert.rejects(db.query(sql, params), motif);
};

test('Conversion : interrupteurs commerciaux journalisés', async t => {
  const db = await base();
  t.after(() => db.close());

  await t.test('naît vide ; aucun droit pour anon ni authenticated', async () => {
    assert.equal((await valeur(db, 'SELECT count(*)::int AS n FROM public.conversion_interrupteurs')).n, 0, 'aucune fonction allumée par la migration');
    for (const tbl of ['public.conversion_interrupteurs', 'public.conversion_interrupteurs_journal']) {
      for (const role of ['anon', 'authenticated']) {
        for (const droit of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
          assert.equal((await valeur(db, 'SELECT has_table_privilege($1, $2, $3) AS ok', [role, tbl, droit])).ok, false, `${role} ${droit} ${tbl}`);
        }
      }
    }
    assert.equal((await valeur(db, `SELECT has_table_privilege('service_role', 'public.conversion_interrupteurs_journal', 'INSERT') AS ok`)).ok, false, 'journal : écrit par le déclencheur seulement');
  });

  await t.test('allumer exige un motif ; code inconnu refusé', async () => {
    const ins = `INSERT INTO public.conversion_interrupteurs (boutique_id, code, actif, motif, decision, modifie_par) VALUES ($1, $2, $3, $4, $5, 'admin')`;
    await refuse(db, ins, ['sc', 'lecture_growth', true, null, 'go'], /motif_requis/);
    await refuse(db, ins, ['sc', 'lecture_growth', true, '   court   ', 'go'], /motif_requis/);
    await refuse(db, ins, ['sc', 'lecture_growth', true, 'Motif assez long pour passer', null], /decision_requise/);
    await refuse(db, ins, ['sc', 'lecture_growth', true, 'Motif assez long pour passer', 'no_go'], /check/i);
    await refuse(db, ins, ['sc', 'recette', false, null, null], /check/i);
    await refuse(db, ins, ['sc', 'paniers_conformes', false, null, null], /check/i, 'déjà en service : aucun interrupteur');
    await refuse(db, ins, ['sc', 'inconnu', false, null, null], /check/i);
    await db.query(ins, ['sc', 'lecture_growth', false, null, null]);
  });

  await t.test('journal : une ligne par changement réel, avec l’état d’avant', async () => {
    // Une date envoyée par l'application (ici antidatée) est remplacée par l'heure de la base.
    await db.query(`UPDATE public.conversion_interrupteurs SET actif = true, motif = 'Branchement de la lecture Growth', decision = 'go', modifie_par = 'titulaire',
                           modifie_le = '2020-01-01T00:00:00Z' WHERE boutique_id = 'sc' AND code = 'lecture_growth'`);
    const recent = `> now() - interval '1 hour'`;
    assert.equal((await valeur(db, `SELECT modifie_le ${recent} AS ok FROM public.conversion_interrupteurs WHERE code = 'lecture_growth'`)).ok, true, 'interrupteur : heure de la base');
    assert.equal((await valeur(db, `SELECT bool_and(le ${recent}) AS ok FROM public.conversion_interrupteurs_journal`)).ok, true, 'journal : jamais antidaté');
    await db.query(`UPDATE public.conversion_interrupteurs SET modifie_le = now() WHERE code = 'lecture_growth'`);
    await db.query(`UPDATE public.conversion_interrupteurs SET actif = false, motif = NULL, decision = NULL, modifie_par = 'titulaire' WHERE code = 'lecture_growth'`);
    const j = (await db.query(`SELECT code, actif, avant, motif, decision, par FROM public.conversion_interrupteurs_journal ORDER BY id`)).rows;
    assert.deepEqual(j.map(l => [l.actif, l.avant, l.par]), [[false, null, 'admin'], [true, false, 'titulaire'], [false, true, 'titulaire']], 'la mise à jour sans changement n’est pas journalisée');
    assert.equal(j[1].motif, 'Branchement de la lecture Growth');
    assert.deepEqual(j.map(l => l.decision), [null, 'go', null], 'la décision d’allumage est journalisée');
  });

  await t.test('ni effacement d’un interrupteur, ni réécriture du journal', async () => {
    await refuse(db, `DELETE FROM public.conversion_interrupteurs WHERE code = 'lecture_growth'`, [], /interdit/);
    await refuse(db, `UPDATE public.conversion_interrupteurs_journal SET par = 'autre'`, [], /interdit/);
    await refuse(db, `DELETE FROM public.conversion_interrupteurs_journal`, [], /interdit/);
    assert.equal((await valeur(db, 'SELECT count(*)::int AS n FROM public.conversion_interrupteurs_journal')).n, 3);
  });

  await t.test('retour arrière puis réapplication', async () => {
    await fichier(db, RETOUR);
    assert.equal((await valeur(db, `SELECT to_regclass('public.conversion_interrupteurs') IS NULL AS absent`)).absent, true);
    await fichier(db, MIGRATION);
    await fichier(db, MIGRATION);
    assert.equal((await valeur(db, 'SELECT count(*)::int AS n FROM public.conversion_interrupteurs')).n, 0);
  });

  /* Contre-audit Supply du 07/12/2026 : Supabase donne par défaut TOUS les
     droits sur chaque nouvelle table de public à anon, authenticated et
     service_role ; PGlite ne le fait pas. On rejoue ce défaut avant la
     migration pour tester ce que la production verra. */
  await t.test('droits par défaut de Supabase rejoués : ni faux journal, ni vidage', async () => {
    await fichier(db, RETOUR);
    await db.exec(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
                   ALTER ROLE service_role BYPASSRLS;`); // service_role contourne la RLS, comme sur Supabase
    try {
      await fichier(db, MIGRATION);
      const droit = async (role, tbl, d) => (await valeur(db, 'SELECT has_table_privilege($1, $2, $3) AS ok', [role, tbl, d])).ok;
      for (const d of ['SELECT', 'INSERT', 'UPDATE']) assert.equal(await droit('service_role', 'public.conversion_interrupteurs', d), true, d);
      for (const d of ['DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) assert.equal(await droit('service_role', 'public.conversion_interrupteurs', d), false, d);
      assert.equal(await droit('service_role', 'public.conversion_interrupteurs_journal', 'SELECT'), true);
      for (const d of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) assert.equal(await droit('service_role', 'public.conversion_interrupteurs_journal', d), false, 'journal ' + d);
      for (const role of ['anon', 'authenticated']) {
        for (const tbl of ['public.conversion_interrupteurs', 'public.conversion_interrupteurs_journal']) {
          for (const d of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) assert.equal(await droit(role, tbl, d), false, `${role} ${d} ${tbl}`);
        }
      }

      await db.exec('SET ROLE service_role');
      await refuse(db, `INSERT INTO public.conversion_interrupteurs_journal (boutique_id, code, actif, motif, par) VALUES ('sc', 'offres', true, 'Faux motif posé à la main', 'titulaire')`, [], /permission denied/);
      await refuse(db, 'TRUNCATE public.conversion_interrupteurs_journal', [], /permission denied/);
      await refuse(db, 'TRUNCATE public.conversion_interrupteurs', [], /permission denied/);
      // Le chemin normal reste ouvert et journalisé.
      await db.query(`INSERT INTO public.conversion_interrupteurs (boutique_id, code, actif, motif, decision, modifie_par) VALUES ('sc', 'lecture_growth', true, 'Branchement de la lecture Growth', 'go', 'id-admin')`);
      await db.query(`UPDATE public.conversion_interrupteurs SET actif = false, motif = NULL, decision = NULL WHERE boutique_id = 'sc' AND code = 'lecture_growth'`);
      const j = (await db.query('SELECT actif, avant FROM public.conversion_interrupteurs_journal ORDER BY id')).rows;
      assert.deepEqual(j.map(l => [l.actif, l.avant]), [[true, null], [false, true]]);
      await db.exec('RESET ROLE');

      // Même le propriétaire ne vide pas les tables.
      await refuse(db, 'TRUNCATE public.conversion_interrupteurs_journal', [], /interdit/);
      await refuse(db, 'TRUNCATE public.conversion_interrupteurs', [], /interdit/);
      assert.equal((await valeur(db, 'SELECT count(*)::int AS n FROM public.conversion_interrupteurs_journal')).n, 2);
    } finally {
      await db.exec(`RESET ROLE;
                     ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, service_role;`);
    }
  });
});
