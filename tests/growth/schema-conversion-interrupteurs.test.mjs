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
    const ins = `INSERT INTO public.conversion_interrupteurs (boutique_id, code, actif, motif, modifie_par) VALUES ($1, $2, $3, $4, 'admin')`;
    await refuse(db, ins, ['sc', 'lecture_growth', true, null], /motif_requis/);
    await refuse(db, ins, ['sc', 'lecture_growth', true, '   court   '], /motif_requis/);
    await refuse(db, ins, ['sc', 'recette', false, null], /check/i);
    await refuse(db, ins, ['sc', 'inconnu', false, null], /check/i);
    await db.query(ins, ['sc', 'lecture_growth', false, null]);
  });

  await t.test('journal : une ligne par changement réel, avec l’état d’avant', async () => {
    await db.query(`UPDATE public.conversion_interrupteurs SET actif = true, motif = 'Branchement de la lecture Growth', modifie_par = 'titulaire', modifie_le = now()
                     WHERE boutique_id = 'sc' AND code = 'lecture_growth'`);
    await db.query(`UPDATE public.conversion_interrupteurs SET modifie_le = now() WHERE code = 'lecture_growth'`);
    await db.query(`UPDATE public.conversion_interrupteurs SET actif = false, motif = NULL, modifie_par = 'titulaire' WHERE code = 'lecture_growth'`);
    const j = (await db.query(`SELECT code, actif, avant, motif, par FROM public.conversion_interrupteurs_journal ORDER BY id`)).rows;
    assert.deepEqual(j.map(l => [l.actif, l.avant, l.par]), [[false, null, 'admin'], [true, false, 'titulaire'], [false, true, 'titulaire']], 'la mise à jour sans changement n’est pas journalisée');
    assert.equal(j[1].motif, 'Branchement de la lecture Growth');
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
});
