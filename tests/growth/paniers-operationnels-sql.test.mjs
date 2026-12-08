import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { base, fichier, racine, valeur } from './base-pglite.mjs';

/* Paniers en direct, voie opérationnelle (20261207050000) : contenu du panier
   seulement, mouvements calculés en base, statuts, effacements, base
   autorisée par le mode du serveur, purge à 7 jours, plafonds, aucune autre
   table touchée, droits réservés au rôle de service, retour arrière. */

const db = await base();
after(() => db.close());

const P1 = 'a2000000-0000-4000-8000-000000000001';
const P2 = 'a2000000-0000-4000-8000-000000000002';
const P3 = 'a2000000-0000-4000-8000-000000000003';
const pid = i => `0b000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const ACCORD = ['accord'];
const TOUS = ['accord', 'sans_accord'];
const nombre = async (sql, params) => Number(Object.values(await valeur(db, sql, params))[0]);

const ecrire = async (panier, action, lignes = {}, { base: b = 'accord', bases = TOUS, boutique = 'sc', seq = null } = {}) =>
  (await valeur(db, `select public.paniers_op_enregistrer_v1($1, $2::uuid, $3, $4, $5::jsonb, $6::text[], $7::bigint) r`,
    [boutique, panier, b, action, JSON.stringify(lignes), bases, seq])).r;
const lire = async (panier, boutique = 'sc') => (await db.query(
  `select base, lignes, nb, valeur::text, statut, mouvements, cree_le, modifie_le, paiement_le
   from public.paniers_operationnels where boutique_id = $1 and panier_id = $2::uuid`, [boutique, panier])).rows[0];
const vider = () => db.exec(`delete from public.paniers_operationnels;
  delete from public.mesure_paniers_plafonds where boutique_id <> 'sc';
  update public.mesure_paniers_plafonds set nouveaux_par_heure = 200, paniers_max = 20000, articles_par_envoi = 200;`);

test('création : contenu du panier seulement, prix gardés, ajouts tracés, statut ouvert', async () => {
  await vider();
  const r = await ecrire(pid(1), 'etat', { [P1]: { q: 2, p: 4.41 }, [P2]: { q: 1, p: 8 } });
  assert.deepEqual(r, { ok: true, etat: 'cree' });
  const l = await lire(pid(1));
  assert.deepEqual(l.lignes, { [P1]: { q: 2, p: 4.41 }, [P2]: { q: 1, p: 8 } });
  assert.equal(l.nb, 3);
  assert.equal(Number(l.valeur), 16.82);
  assert.equal(l.statut, 'ouvert');
  assert.equal(l.paiement_le, null);
  assert.deepEqual(l.mouvements.map(m => [m.p, m.d]), [[P1, 2], [P2, 1]]);
  assert.match(l.mouvements[0].t, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  // Aucune colonne de navigation, d'identification ou de commande.
  const colonnes = (await db.query(`select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'paniers_operationnels' order by ordinal_position`)).rows.map(c => c.column_name);
  assert.deepEqual(colonnes, ['boutique_id', 'panier_id', 'base', 'lignes', 'nb', 'valeur', 'statut', 'mouvements',
    'cree_le', 'modifie_le', 'paiement_le', 'seq']);
});

test('modifications : ajouts et retraits calculés en base ; état identique sans trace ; 50 mouvements au plus', async () => {
  await vider();
  await ecrire(pid(2), 'etat', { [P1]: { q: 1, p: 3 } });
  await db.query(`update public.paniers_operationnels set modifie_le = modifie_le - interval '10 minutes'`);
  const avant = await lire(pid(2));
  assert.deepEqual(await ecrire(pid(2), 'etat', { [P1]: { q: 1, p: 3 } }), { ok: true, etat: 'inchange' });
  const meme = await lire(pid(2));
  assert.equal(+meme.modifie_le, +avant.modifie_le, 'une page vue sans changement ne laisse aucune trace');
  assert.equal(meme.mouvements.length, 1);
  assert.deepEqual(await ecrire(pid(2), 'etat', { [P1]: { q: 3, p: 3 }, [P2]: { q: 1, p: 5 } }), { ok: true, etat: 'modifie' });
  await ecrire(pid(2), 'etat', { [P2]: { q: 1, p: 5 } });
  const l = await lire(pid(2));
  assert.deepEqual(l.mouvements.map(m => [m.p, m.d]), [[P1, 1], [P1, 2], [P2, 1], [P1, -3]]);
  assert.ok(+l.modifie_le > +avant.modifie_le);
  assert.equal(+l.cree_le, +avant.cree_le, 'la création garde son heure');
  // i = 0 laisse l'état inchangé (aucune trace), puis 60 changements : 64 mouvements en tout.
  for (let i = 0; i <= 60; i++) await ecrire(pid(2), 'etat', { [P2]: { q: 1 + (i % 2), p: 5 } });
  const long = await lire(pid(2));
  assert.equal(long.mouvements.length, 50);
  assert.deepEqual(long.mouvements.at(-1).d, -1, 'les plus récents sont gardés');
});

test('paiement : statut et heure ; un retour sans achat le garde ; une modification rouvre le panier', async () => {
  await vider();
  await ecrire(pid(3), 'etat', { [P1]: { q: 1, p: 3 } });
  await ecrire(pid(3), 'paiement', { [P1]: { q: 1, p: 3 } });
  let l = await lire(pid(3));
  assert.equal(l.statut, 'paiement');
  assert.ok(l.paiement_le);
  const heurePaiement = +l.paiement_le;
  assert.deepEqual(await ecrire(pid(3), 'etat', { [P1]: { q: 1, p: 3 } }), { ok: true, etat: 'inchange' });
  assert.equal((await lire(pid(3))).statut, 'paiement');
  await ecrire(pid(3), 'etat', { [P1]: { q: 2, p: 3 } });
  l = await lire(pid(3));
  assert.equal(l.statut, 'ouvert');
  assert.equal(+l.paiement_le, heurePaiement, 'l’heure du dernier passage au paiement reste');
  // Premier envoi directement au paiement (ajout puis Payer avant l'envoi différé).
  await ecrire(pid(4), 'paiement', { [P2]: { q: 1, p: 5 } });
  assert.equal((await lire(pid(4))).statut, 'paiement');
});

test('effacements : payé, opposition, vidage ; toujours acceptés, même voie fermée', async () => {
  await vider();
  for (const i of [5, 6, 7]) await ecrire(pid(i), 'etat', { [P1]: { q: 1, p: 3 } });
  assert.deepEqual(await ecrire(pid(5), 'paye', {}, { bases: [] }), { ok: true, etat: 'efface', efface: 1 });
  assert.deepEqual(await ecrire(pid(6), 'effacer', {}, { bases: [] }), { ok: true, etat: 'efface', efface: 1 });
  // Vidage : étape « vide » gardée depuis le 8/12 (fiche du titulaire « Paniers en cours »,
  // migration 20261208200000, détail dans paniers-en-cours-sql.test.mjs) ; payé ou effacé voie fermée : effacés.
  assert.deepEqual(await ecrire(pid(7), 'etat', {}), { ok: true, etat: 'vide' });
  assert.equal(await nombre(`select count(*) from public.paniers_operationnels`), 1);
  assert.equal((await lire(pid(7))).statut, 'vide');
  assert.deepEqual(await ecrire(pid(8), 'etat', {}), { ok: true, etat: 'efface', efface: 0 }, 'un panier vide n’est jamais créé');
  assert.deepEqual(await ecrire(pid(8), 'effacer'), { ok: true, etat: 'efface', efface: 0 });
});

test('base autorisée par le mode du serveur : sinon refus et effacement du panier', async () => {
  await vider();
  // Mode « accord » : un panier sans accord n'est pas gardé.
  assert.deepEqual(await ecrire(pid(9), 'etat', { [P1]: { q: 1, p: 3 } }, { base: 'sans_accord', bases: ACCORD }), { ok: false, raison: 'base' });
  assert.equal(await lire(pid(9)), undefined);
  // Voie fermée : un panier existant est effacé au premier envoi.
  await ecrire(pid(10), 'etat', { [P1]: { q: 1, p: 3 } }, { bases: ACCORD });
  assert.deepEqual(await ecrire(pid(10), 'etat', { [P1]: { q: 2, p: 3 } }, { bases: [] }), { ok: false, raison: 'base' });
  assert.equal(await lire(pid(10)), undefined);
  // Mode « tous » : retrait de l'accord, le panier continue sous l'autre base, sans mouvement fictif.
  await ecrire(pid(11), 'etat', { [P1]: { q: 1, p: 3 } }, { base: 'accord' });
  assert.deepEqual(await ecrire(pid(11), 'etat', { [P1]: { q: 1, p: 3 } }, { base: 'sans_accord' }), { ok: true, etat: 'inchange' });
  const l = await lire(pid(11));
  assert.equal(l.base, 'sans_accord');
  assert.equal(l.mouvements.length, 1);
  for (const b of ['', 'autre', null]) {
    assert.deepEqual(await ecrire(pid(12), 'etat', { [P1]: { q: 1, p: 3 } }, { base: b }), { ok: false, raison: 'base' });
  }
});

test('purge : 7 jours après la dernière modification, et toute base qui n’est plus autorisée', async () => {
  await vider();
  await ecrire(pid(13), 'etat', { [P1]: { q: 1, p: 3 } }, { base: 'accord' });
  await ecrire(pid(14), 'etat', { [P1]: { q: 1, p: 3 } }, { base: 'sans_accord' });
  await ecrire(pid(15), 'etat', { [P1]: { q: 1, p: 3 } }, { base: 'accord' });
  await ecrire(pid(16), 'etat', { [P1]: { q: 1, p: 3 } }, { base: 'accord', boutique: 'se' });
  await db.query(`update public.paniers_operationnels set modifie_le = now() - interval '7 days 1 minute' where panier_id = $1::uuid`, [pid(15)]);
  await db.query(`update public.paniers_operationnels set modifie_le = now() - interval '6 days 23 hours' where panier_id = $1::uuid`, [pid(13)]);
  assert.equal((await valeur(db, `select public.paniers_op_purger_v1('sc', array['accord']) n`)).n, 2, 'expiré + base retirée');
  assert.ok(await lire(pid(13)), 'moins de 7 jours : gardé');
  assert.equal(await nombre(`select count(*) from public.paniers_operationnels where boutique_id = 'se'`), 1, 'autre boutique intacte');
  // Entretien quotidien, voie fermée : tout est effacé, toutes boutiques.
  assert.equal((await valeur(db, `select public.paniers_op_purger_v1(null, array[]::text[]) n`)).n, 2);
  assert.equal(await nombre(`select count(*) from public.paniers_operationnels`), 0);
  assert.equal((await valeur(db, `select public.paniers_op_purger_v1('pas une boutique!', array['accord']) n`)).n, 0);
  // Une écriture purge aussi les paniers expirés de sa boutique.
  await ecrire(pid(17), 'etat', { [P1]: { q: 1, p: 3 } });
  await db.query(`update public.paniers_operationnels set modifie_le = now() - interval '8 days'`);
  await ecrire(pid(18), 'etat', { [P1]: { q: 1, p: 3 } });
  assert.equal(await lire(pid(17)), undefined);
});

test('lignes nettoyées : identifiants, quantités, prix, 60 lignes au plus', async () => {
  await vider();
  await ecrire(pid(19), 'etat', {
    [P1]: { q: 500, p: 3 }, [P2]: { q: 0, p: 2 }, [P3]: { q: '2', p: '1.5' },
    'pas un id !': { q: 1, p: 1 }, x: { q: -1, p: 1 }, y: { q: 1, p: -2 }, z: 3, w: { q: 1 },
  });
  const l = await lire(pid(19));
  assert.deepEqual(l.lignes, { [P1]: { q: 99, p: 3 }, [P3]: { q: 2, p: 1.5 } });
  const beaucoup = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`prod-${String(i).padStart(2, '0')}`, { q: 1, p: 1 }]));
  await ecrire(pid(20), 'etat', beaucoup);
  assert.equal(Object.keys((await lire(pid(20))).lignes).length, 60);
});

test('plafonds partagés avec la mesure : articles par envoi, nouveaux paniers par heure, paniers suivis', async () => {
  await vider();
  await db.exec(`update public.mesure_paniers_plafonds set articles_par_envoi = 5, nouveaux_par_heure = 2, paniers_max = 3 where boutique_id = 'sc'`);
  assert.deepEqual(await ecrire(pid(21), 'etat', { [P1]: { q: 6, p: 1 } }), { ok: false, raison: 'plafond' });
  await ecrire(pid(22), 'etat', { [P1]: { q: 1, p: 1 } });
  await ecrire(pid(23), 'etat', { [P1]: { q: 1, p: 1 } });
  assert.deepEqual(await ecrire(pid(24), 'etat', { [P1]: { q: 1, p: 1 } }), { ok: false, raison: 'plafond' });
  // Un panier déjà suivi continue d'être mis à jour.
  assert.deepEqual(await ecrire(pid(22), 'etat', { [P1]: { q: 2, p: 1 } }), { ok: true, etat: 'modifie' });
  await db.query(`update public.paniers_operationnels set cree_le = now() - interval '2 hours'`);
  await ecrire(pid(25), 'etat', { [P1]: { q: 1, p: 1 } });
  assert.deepEqual(await ecrire(pid(26), 'etat', { [P1]: { q: 1, p: 1 } }), { ok: false, raison: 'plafond' }, '3 paniers suivis au plus');
});

test('numéro d’envoi : un état rejoué ou arrivé en retard est ignoré (contre-audit Conversion, cas A)', async () => {
  await vider();
  assert.deepEqual(await ecrire(pid(40), 'etat', { [P1]: { q: 1, p: 3 } }, { seq: 1 }), { ok: true, etat: 'cree' });
  assert.deepEqual(await ecrire(pid(40), 'etat', { [P1]: { q: 2, p: 3 } }, { seq: 3 }), { ok: true, etat: 'modifie' });
  // L'envoi n° 2 arrive après le n° 3 : ignoré, sans retrait fictif.
  assert.deepEqual(await ecrire(pid(40), 'etat', { [P1]: { q: 1, p: 3 } }, { seq: 2 }), { ok: true, etat: 'ancien' });
  assert.deepEqual(await ecrire(pid(40), 'paiement', { [P1]: { q: 2, p: 3 } }, { seq: 3 }), { ok: true, etat: 'ancien' }, 'rejeu du même numéro');
  let l = await lire(pid(40));
  assert.equal(l.nb, 2);
  assert.equal(l.statut, 'ouvert');
  assert.deepEqual(l.mouvements.map(m => m.d), [1, 1]);
  // Un état identique sous un numéro plus grand ne laisse aucune trace, mais avance le numéro.
  const heure = +l.modifie_le;
  assert.deepEqual(await ecrire(pid(40), 'etat', { [P1]: { q: 2, p: 3 } }, { seq: 5 }), { ok: true, etat: 'inchange' });
  assert.equal(+(await lire(pid(40))).modifie_le, heure);
  assert.deepEqual(await ecrire(pid(40), 'etat', { [P1]: { q: 3, p: 3 } }, { seq: 4 }), { ok: true, etat: 'ancien' });
  assert.equal(Number((await valeur(db, `select seq from public.paniers_operationnels where panier_id = $1::uuid`, [pid(40)])).seq), 5);
  // Un panier vidé (état vide) plus ancien n'efface pas l'état gardé.
  assert.deepEqual(await ecrire(pid(40), 'etat', {}, { seq: 4 }), { ok: true, etat: 'ancien' });
  assert.ok(await lire(pid(40)));
  // L'effacement (paiement, retrait de l'accord, vidage) reste toujours accepté.
  assert.deepEqual(await ecrire(pid(40), 'effacer'), { ok: true, etat: 'efface', efface: 1 });
  // Sans numéro, ou numéro hors bornes : appliqué tel quel.
  await ecrire(pid(41), 'etat', { [P1]: { q: 2, p: 3 } }, { seq: 9 });
  assert.deepEqual(await ecrire(pid(41), 'etat', { [P1]: { q: 1, p: 3 } }), { ok: true, etat: 'modifie' });
  assert.deepEqual(await ecrire(pid(41), 'etat', { [P1]: { q: 3, p: 3 } }, { seq: -4 }), { ok: true, etat: 'modifie' });
  l = await lire(pid(41));
  assert.equal(l.nb, 3);
  assert.equal(Number((await valeur(db, `select seq from public.paniers_operationnels where panier_id = $1::uuid`, [pid(41)])).seq), 9);
});

test('refus « plafond » comptés par heure dans system_events, sans bloquer l’écriture (contre-audit Conversion, cas B)', async () => {
  await vider();
  await db.exec(`delete from public.system_events where source = 'paniers-op'`);
  await db.exec(`update public.mesure_paniers_plafonds set articles_par_envoi = 5, nouveaux_par_heure = 1 where boutique_id = 'sc'`);
  await ecrire(pid(42), 'etat', { [P1]: { q: 1, p: 1 } });
  assert.deepEqual(await ecrire(pid(43), 'etat', { [P1]: { q: 1, p: 1 } }), { ok: false, raison: 'plafond' });
  assert.deepEqual(await ecrire(pid(44), 'etat', { [P1]: { q: 1, p: 1 } }), { ok: false, raison: 'plafond' });
  assert.deepEqual(await ecrire(pid(42), 'etat', { [P1]: { q: 9, p: 1 } }), { ok: false, raison: 'plafond' }, 'articles par envoi');
  const ev = (await db.query(`select level, message, context, fingerprint from public.system_events where source = 'paniers-op'`)).rows;
  assert.equal(ev.length, 1, 'une ligne par heure');
  assert.equal(ev[0].level, 'warn');
  assert.equal(ev[0].context.refus, 3);
  assert.equal(ev[0].context.boutique, 'sc');
  assert.match(ev[0].fingerprint, /^paniers-op-plafond-sc-\d{4}-\d\d-\d\dT\d\d$/);
  assert.deepEqual(Object.keys(ev[0].context).sort(), ['boutique', 'heure', 'refus'], 'aucun identifiant de panier au journal');
  // Journal indisponible : l'écriture n'échoue pas pour autant.
  await db.exec(`alter table public.system_events rename to system_events_cache`);
  try {
    assert.deepEqual(await ecrire(pid(45), 'etat', { [P1]: { q: 1, p: 1 } }), { ok: false, raison: 'plafond' });
  } finally {
    await db.exec(`alter table public.system_events_cache rename to system_events`);
  }
  await db.exec(`update public.mesure_paniers_plafonds set articles_par_envoi = 200, nouveaux_par_heure = 200 where boutique_id = 'sc'`);
});

test('ne touche ni aux commandes, ni aux paniers sous accord, ni à la mesure anonyme', async () => {
  await vider();
  const compter = async () => [await nombre(`select count(*) from public.orders`), await nombre(`select count(*) from public.live_carts`),
    await nombre(`select count(*) from public.mesure_paniers_etat`), await nombre(`select count(*) from public.mesure_paniers_heure`)].join(':');
  const avant = await compter();
  await ecrire(pid(27), 'etat', { [P1]: { q: 1, p: 3 } });
  await ecrire(pid(27), 'paiement', { [P1]: { q: 1, p: 3 } });
  await ecrire(pid(27), 'paye');
  await db.query(`select public.paniers_op_purger_v1(null, array[]::text[])`);
  assert.equal(await compter(), avant);
});

test('requêtes invalides : rien n’est écrit', async () => {
  await vider();
  assert.deepEqual(await ecrire(pid(28), 'supprimer_tout', { [P1]: { q: 1, p: 3 } }), { ok: false, raison: 'requete' });
  assert.deepEqual(await ecrire(pid(28), 'etat', { [P1]: { q: 1, p: 3 } }, { boutique: 'Pas-Valide' }), { ok: false, raison: 'requete' });
  assert.equal(await nombre(`select count(*) from public.paniers_operationnels`), 0);
});

test('droits : rôle de service seulement, RLS active', async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const droit of ['select', 'insert', 'update', 'delete']) {
      assert.equal((await valeur(db, `select has_table_privilege($1, 'public.paniers_operationnels', $2) ok`, [role, droit])).ok, false, role + ' ' + droit);
    }
    for (const f of ['public.paniers_op_enregistrer_v1(text, uuid, text, text, jsonb, text[], bigint)', 'public.paniers_op_purger_v1(text, text[])',
      'public.paniers_op_noter_plafond_v1(text)']) {
      assert.equal((await valeur(db, `select has_function_privilege($1, $2, 'execute') ok`, [role, f])).ok, false, role + ' ' + f);
    }
  }
  assert.equal((await valeur(db, `select relrowsecurity ok from pg_class where oid = 'public.paniers_operationnels'::regclass`)).ok, true);
});

test('retour arrière : objets supprimés, autres tables intactes, migration rejouable', async () => {
  await vider();
  await ecrire(pid(29), 'etat', { [P1]: { q: 1, p: 3 } });
  const autres = await nombre(`select count(*) from public.mesure_paniers_plafonds`);
  assert.equal((await valeur(db, `select to_regprocedure('public.paniers_op_enregistrer_v1(text, uuid, text, text, jsonb, text[])') f`)).f, null,
    'ancienne signature retirée');
  await fichier(db, resolve(racine, 'supabase/rollback/20261207050000_paniers_operationnels_down.sql'));
  assert.equal((await valeur(db, `select to_regclass('public.paniers_operationnels') t`)).t, null);
  assert.equal((await valeur(db, `select to_regprocedure('public.paniers_op_purger_v1(text, text[])') f`)).f, null);
  assert.equal((await valeur(db, `select to_regprocedure('public.paniers_op_noter_plafond_v1(text)') f`)).f, null);
  assert.equal(await nombre(`select count(*) from public.mesure_paniers_plafonds`), autres);
  await fichier(db, resolve(racine, 'supabase/migrations/20261207050000_paniers_operationnels.sql'));
  await fichier(db, resolve(racine, 'supabase/migrations/20261207050000_paniers_operationnels.sql'));
  assert.notEqual((await valeur(db, `select to_regclass('public.paniers_operationnels') t`)).t, null);
  // Base où la version précédente est déjà en place (recette) : la colonne seq est ajoutée.
  await db.exec(`alter table public.paniers_operationnels drop column seq`);
  await fichier(db, resolve(racine, 'supabase/migrations/20261207050000_paniers_operationnels.sql'));
  assert.deepEqual(await ecrire(pid(46), 'etat', { [P1]: { q: 1, p: 3 } }, { seq: 2 }), { ok: true, etat: 'cree' });
});
