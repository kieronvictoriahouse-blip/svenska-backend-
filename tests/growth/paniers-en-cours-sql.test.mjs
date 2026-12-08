import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { base, fichier, racine, valeur } from './base-pglite.mjs';

/* Paniers en cours (20261208200000, fiche du titulaire du 8/12) : étapes
   « vide » et « converti » gardées sans aucune donnée de commande, étapes
   finales, opposition toujours effaçante, durée de conservation réglable
   (1 à 7 jours, 7 par défaut), purge qui laisse intacts les cumuls anonymes,
   droits réservés au rôle de service, retour arrière. */

const db = await base();
after(() => db.close());

const P1 = 'a3000000-0000-4000-8000-000000000001';
const P2 = 'a3000000-0000-4000-8000-000000000002';
const pid = i => `0c000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const TOUS = ['accord', 'sans_accord'];
const nombre = async (sql, params) => Number(Object.values(await valeur(db, sql, params))[0]);

const ecrire = async (panier, action, lignes = {}, { base: b = 'sans_accord', bases = TOUS, boutique = 'sc', seq = null } = {}) =>
  (await valeur(db, `select public.paniers_op_enregistrer_v1($1, $2::uuid, $3, $4, $5::jsonb, $6::text[], $7::bigint) r`,
    [boutique, panier, b, action, JSON.stringify(lignes), bases, seq])).r;
const lire = async (panier, boutique = 'sc') => (await db.query(
  `select base, lignes, nb, valeur::text, statut, mouvements, cree_le, modifie_le, paiement_le, seq
   from public.paniers_operationnels where boutique_id = $1 and panier_id = $2::uuid`, [boutique, panier])).rows[0];
const vider = () => db.exec(`delete from public.paniers_operationnels;
  delete from public.paniers_op_reglages where boutique_id <> 'sc';
  update public.paniers_op_reglages set conservation_jours = 7;
  update public.mesure_paniers_plafonds set nouveaux_par_heure = 200, paniers_max = 20000, articles_par_envoi = 200;`);
const vieillir = (panier, jours) => db.query(
  `update public.paniers_operationnels set modifie_le = now() - make_interval(days => $2::int) - interval '1 minute',
     cree_le = now() - make_interval(days => $2::int) - interval '2 minutes' where panier_id = $1::uuid`, [panier, jours]);

test('vidage : étape « vide », lignes retirées, retraits tracés, jamais créé vide', async () => {
  await vider();
  await ecrire(pid(1), 'etat', { [P1]: { q: 2, p: 4.9 }, [P2]: { q: 1, p: 8 } }, { seq: 1 });
  assert.deepEqual(await ecrire(pid(1), 'etat', {}, { seq: 2 }), { ok: true, etat: 'vide' });
  const l = await lire(pid(1));
  assert.equal(l.statut, 'vide');
  assert.deepEqual(l.lignes, {});
  assert.equal(l.nb, 0);
  assert.equal(Number(l.valeur), 0);
  assert.deepEqual(l.mouvements.map(m => [m.p, m.d]), [[P1, 2], [P2, 1], [P1, -2], [P2, -1]]);
  assert.equal(Number(l.seq), 2);
  // Un panier jamais rempli n'est pas créé.
  assert.deepEqual(await ecrire(pid(2), 'etat', {}), { ok: true, etat: 'efface', efface: 0 });
  assert.equal(await lire(pid(2)), undefined);
});

test('paiement signalé : étape « converti », contenu gardé, aucune colonne de commande', async () => {
  await vider();
  await ecrire(pid(3), 'etat', { [P1]: { q: 3, p: 4.9 } });
  await ecrire(pid(3), 'paiement', { [P1]: { q: 3, p: 4.9 } });
  await db.query(`update public.paniers_operationnels set modifie_le = modifie_le - interval '20 minutes' where panier_id = $1::uuid`, [pid(3)]);
  const avant = await lire(pid(3));
  assert.deepEqual(await ecrire(pid(3), 'paye'), { ok: true, etat: 'converti' });
  const l = await lire(pid(3));
  assert.equal(l.statut, 'converti');
  assert.deepEqual(l.lignes, avant.lignes);
  assert.equal(l.nb, 3);
  assert.equal(l.valeur, avant.valeur);
  assert.ok(+l.modifie_le > +avant.modifie_le, 'la dernière activité est le passage « converti »');
  assert.equal(+l.paiement_le, +avant.paiement_le);
  // Deuxième signal : rien ne change.
  assert.deepEqual(await ecrire(pid(3), 'paye'), { ok: true, etat: 'inchange', efface: 0 });
  // Aucune colonne de commande, de client ou de navigation n'a été ajoutée.
  const colonnes = (await db.query(`select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'paniers_operationnels' order by ordinal_position`)).rows.map(c => c.column_name);
  assert.deepEqual(colonnes, ['boutique_id', 'panier_id', 'base', 'lignes', 'nb', 'valeur', 'statut', 'mouvements',
    'cree_le', 'modifie_le', 'paiement_le', 'seq']);
  // Un panier inconnu signalé payé : rien n'est créé.
  assert.deepEqual(await ecrire(pid(4), 'paye'), { ok: true, etat: 'inchange', efface: 0 });
  assert.equal(await lire(pid(4)), undefined);
});

test('étapes finales : un envoi ultérieur sous le même identifiant est ignoré', async () => {
  await vider();
  await ecrire(pid(5), 'etat', { [P1]: { q: 1, p: 3 } }, { seq: 1 });
  await ecrire(pid(5), 'paye');
  assert.deepEqual(await ecrire(pid(5), 'etat', { [P1]: { q: 9, p: 3 } }, { seq: 5 }), { ok: true, etat: 'termine' });
  assert.deepEqual(await ecrire(pid(5), 'paiement', { [P1]: { q: 9, p: 3 } }, { seq: 6 }), { ok: true, etat: 'termine' });
  assert.equal((await lire(pid(5))).nb, 1);
  await ecrire(pid(6), 'etat', { [P1]: { q: 1, p: 3 } }, { seq: 1 });
  await ecrire(pid(6), 'etat', {}, { seq: 2 });
  assert.deepEqual(await ecrire(pid(6), 'etat', { [P1]: { q: 2, p: 3 } }, { seq: 3 }), { ok: true, etat: 'termine' });
  assert.deepEqual(await ecrire(pid(6), 'paye'), { ok: true, etat: 'inchange', efface: 0 });
  assert.equal((await lire(pid(6))).statut, 'vide');
});

test('opposition, retrait de l’accord, fermeture de la voie : toujours effacé, étape finale comprise', async () => {
  await vider();
  await ecrire(pid(7), 'etat', { [P1]: { q: 1, p: 3 } });
  await ecrire(pid(7), 'paye');
  assert.deepEqual(await ecrire(pid(7), 'effacer'), { ok: true, etat: 'efface', efface: 1 });
  await ecrire(pid(8), 'etat', { [P1]: { q: 1, p: 3 } });
  await ecrire(pid(8), 'etat', {});
  assert.deepEqual(await ecrire(pid(8), 'effacer', {}, { bases: [] }), { ok: true, etat: 'efface', efface: 1 });
  // Paiement signalé alors que la base n'est plus autorisée : effacé, pas converti.
  await ecrire(pid(9), 'etat', { [P1]: { q: 1, p: 3 } });
  assert.deepEqual(await ecrire(pid(9), 'paye', {}, { bases: ['accord'] }), { ok: true, etat: 'efface', efface: 1 });
  assert.equal(await nombre(`select count(*) from public.paniers_operationnels`), 0);
});

test('conservation : 7 jours par défaut, réglable de 1 à 7 jours, appliquée par boutique', async () => {
  await vider();
  assert.equal(await nombre(`select public.paniers_op_conservation_v1('sc')`), 7);
  assert.equal(await nombre(`select public.paniers_op_conservation_v1('zz')`), 7, 'boutique sans réglage : 7 jours');
  for (const i of [10, 11, 12]) await ecrire(pid(i), 'etat', { [P1]: { q: 1, p: 3 } });
  await ecrire(pid(12), 'paye');
  await vieillir(pid(10), 2);
  await vieillir(pid(11), 4);
  await vieillir(pid(12), 4);
  assert.equal(await nombre(`select public.paniers_op_purger_v1(null, $1::text[])`, [TOUS]), 0, '7 jours : rien à purger');
  await db.exec(`update public.paniers_op_reglages set conservation_jours = 3 where boutique_id = 'sc'`);
  assert.equal(await nombre(`select public.paniers_op_purger_v1(null, $1::text[])`, [TOUS]), 2, 'au-delà de 3 jours, étape « converti » comprise');
  assert.ok(await lire(pid(10)));
  assert.equal(await lire(pid(11)), undefined);
  assert.equal(await lire(pid(12)), undefined);
  // Bornes : 0 et 8 refusés par la base ; la politique annonce 7 jours au plus.
  for (const j of [0, 8, 30]) {
    await assert.rejects(db.query(`update public.paniers_op_reglages set conservation_jours = $1 where boutique_id = 'sc'`, [j]));
  }
  // Une autre boutique garde sa propre durée.
  await db.exec(`insert into public.paniers_op_reglages (boutique_id, conservation_jours) values ('zz', 1)`);
  await ecrire(pid(13), 'etat', { [P1]: { q: 1, p: 3 } }, { boutique: 'zz' });
  await vieillir(pid(13), 2);
  await db.exec(`update public.paniers_op_reglages set conservation_jours = 7 where boutique_id = 'sc'`);
  await vieillir(pid(10), 2);
  assert.equal(await nombre(`select public.paniers_op_purger_v1(null, $1::text[])`, [TOUS]), 1);
  assert.equal(await lire(pid(13), 'zz'), undefined);
  assert.ok(await lire(pid(10)));
});

test('purge : cumuls anonymes, commandes et paniers sous accord intacts', async () => {
  await vider();
  await db.exec(`insert into public.mesure_paniers_jour (boutique_id, jour, produit_id, ajouts, payes)
                 values ('sc', current_date - 3, '', 4, 1) on conflict do nothing;
                 insert into public.mesure_paniers_heure (boutique_id, heure, produit_id, ajouts)
                 values ('sc', date_trunc('hour', now()) - interval '5 days', '', 2) on conflict do nothing;`);
  const tables = ['mesure_paniers_jour', 'mesure_paniers_heure', 'orders', 'live_carts', 'system_events'];
  const avant = {};
  for (const t of tables) avant[t] = await nombre(`select count(*) from public.${t}`);
  await ecrire(pid(14), 'etat', { [P1]: { q: 1, p: 3 } });
  await vieillir(pid(14), 9);
  assert.equal(await nombre(`select public.paniers_op_purger_v1(null, $1::text[])`, [TOUS]), 1);
  for (const t of tables) assert.equal(await nombre(`select count(*) from public.${t}`), avant[t], t);
  assert.ok(avant.mesure_paniers_jour > 0 && avant.mesure_paniers_heure > 0);
});

test('droits : réglage et fonction réservés au rôle de service, RLS active', async () => {
  const rls = await valeur(db, `select relrowsecurity r from pg_class where oid = 'public.paniers_op_reglages'::regclass`);
  assert.equal(rls.r, true);
  for (const role of ['anon', 'authenticated']) {
    assert.equal((await valeur(db, `select has_table_privilege($1, 'public.paniers_op_reglages', 'SELECT') v`, [role])).v, false);
    assert.equal((await valeur(db, `select has_function_privilege($1, 'public.paniers_op_conservation_v1(text)', 'EXECUTE') v`, [role])).v, false);
    assert.equal((await valeur(db, `select has_function_privilege($1, 'public.paniers_op_enregistrer_v1(text, uuid, text, text, jsonb, text[], bigint)', 'EXECUTE') v`, [role])).v, false);
  }
  assert.equal((await valeur(db, `select has_function_privilege('service_role', 'public.paniers_op_conservation_v1(text)', 'EXECUTE') v`)).v, true);
});

test('migration rejouable, puis retour arrière avant celui de 20261207050000', async () => {
  await vider();
  await fichier(db, resolve(racine, 'supabase/migrations/20261208200000_paniers_en_cours.sql'));
  await fichier(db, resolve(racine, 'supabase/migrations/20261208200000_paniers_en_cours.sql'));
  await ecrire(pid(15), 'etat', { [P1]: { q: 1, p: 3 } });
  await ecrire(pid(16), 'etat', { [P1]: { q: 1, p: 3 } });
  await ecrire(pid(16), 'paye');
  await fichier(db, resolve(racine, 'supabase/rollback/20261208200000_paniers_en_cours_down.sql'));
  assert.equal((await valeur(db, `select to_regclass('public.paniers_op_reglages') t`)).t, null);
  assert.equal((await valeur(db, `select to_regprocedure('public.paniers_op_conservation_v1(text)') f`)).f, null);
  assert.ok(await lire(pid(15)), 'un panier ouvert reste');
  assert.equal(await lire(pid(16)), undefined, 'une étape finale est effacée, comme l’auraient fait les règles du 7/12');
  // Règles du 7/12 rétablies : vidage et paiement effacent.
  assert.deepEqual(await ecrire(pid(15), 'etat', {}), { ok: true, etat: 'efface', efface: 1 });
  await ecrire(pid(17), 'etat', { [P1]: { q: 1, p: 3 } });
  assert.deepEqual(await ecrire(pid(17), 'paye'), { ok: true, etat: 'efface', efface: 1 });
  await ecrire(pid(18), 'etat', { [P1]: { q: 1, p: 3 } });
  await assert.rejects(db.query(`update public.paniers_operationnels set statut = 'vide' where panier_id = $1::uuid`, [pid(18)]),
    'contrainte du 7/12 rétablie');
  // Puis le retour arrière de 20261207050000 passe, et tout se rejoue dans l'ordre.
  await fichier(db, resolve(racine, 'supabase/rollback/20261207050000_paniers_operationnels_down.sql'));
  assert.equal((await valeur(db, `select to_regclass('public.paniers_operationnels') t`)).t, null);
  await fichier(db, resolve(racine, 'supabase/migrations/20261207050000_paniers_operationnels.sql'));
  await fichier(db, resolve(racine, 'supabase/migrations/20261208200000_paniers_en_cours.sql'));
  await ecrire(pid(19), 'etat', { [P1]: { q: 1, p: 3 } });
  assert.deepEqual(await ecrire(pid(19), 'paye'), { ok: true, etat: 'converti' });
});
