import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { base, fichier, migrations, valeur } from './base-pglite.mjs';

/* Migration 105 (G05) : réservation commune C12 et finalités C09, sur le
   schéma historique réel rejoué dans PGlite. Données fictives. PGlite n'a
   qu'une connexion : la concurrence réelle est testée sur PostgreSQL natif
   (recette commune). Les horaires sont pilotés par les réglages, car le
   contrôle d'horloge de la RPC impose l'heure du serveur. */

const K = (c) => c.repeat(64);            // pseudonymes fictifs
const R = (n) => n.toString(16).padStart(64, '0');

async function regler(db, cle, valeurJson) {
  await db.query(`INSERT INTO growth.settings (boutique_id, key, value, version, updated_by)
    VALUES ('sc', $1, $2::jsonb, (SELECT coalesce(max(version), 0) + 1 FROM growth.settings WHERE boutique_id = 'sc' AND key = $1), 'test')`,
  [cle, JSON.stringify(valeurJson)]);
}
const OUVERT = { par_semaine: 2, par_mois: 6, ecart_heures: 48, heure_min: 0, heure_max: 24, dimanche: true };
const DEFAUT = { par_semaine: 2, par_mois: 6, ecart_heures: 48, heure_min: 8, heure_max: 20, dimanche: false };
const reserver = (db, cle, fin, ref, at = 'now()') =>
  valeur(db, `SELECT public.growth_reserver_sollicitation_v1($1, $2, ${at}, $3) AS r`, [cle, fin, ref]).then(x => x.r);
const confirmer = (db, id, etat) => valeur(db, `SELECT public.growth_confirmer_sollicitation_v1($1, $2) AS ok`, [id, etat]).then(x => x.ok);
const evaluer = (db, cle, fin, at) => valeur(db, `SELECT growth.c12_evaluer($1, $2, $3::timestamptz) AS m`, [cle, fin, at]).then(x => x.m);
const tp = (db, cle, fin, at, ref = null) => db.query(
  `INSERT INTO growth.touchpoints (contact_key, finalite, sent_at, source, request_ref) VALUES ($1, $2, $3::timestamptz, 'test', $4)`, [cle, fin, at, ref]);

test('G05 : réservation C12, finalités et droits', async t => {
  const db = await base();
  t.after(() => db.close());

  await t.test('droits : rien pour anon et authenticated, service seul', async () => {
    for (const role of ['anon', 'authenticated']) {
      const d = await valeur(db, `SELECT
        has_function_privilege($1, 'public.growth_reserver_sollicitation_v1(text,text,timestamptz,text)', 'EXECUTE') AS res,
        has_function_privilege($1, 'public.growth_confirmer_sollicitation_v1(uuid,text)', 'EXECUTE') AS conf,
        has_schema_privilege($1, 'growth', 'USAGE') AS schema`, [role]);
      assert.deepEqual(d, { res: false, conf: false, schema: false }, role);
    }
    const s = await valeur(db, `SELECT has_function_privilege('service_role', 'public.growth_reserver_sollicitation_v1(text,text,timestamptz,text)', 'EXECUTE') AS x`);
    assert.equal(s.x, true);
    await db.exec('SET ROLE anon');
    await assert.rejects(db.query(`SELECT public.growth_reserver_sollicitation_v1('${K('a')}', 'relance_panier_r1', now(), '${R(1)}')`), /permission/);
    await db.exec('RESET ROLE');
    const def = await valeur(db, `SELECT bool_and(prosecdef) AS d, bool_and(array_to_string(proconfig, ',') LIKE '%search_path=growth%') AS sp
      FROM pg_proc WHERE proname IN ('growth_reserver_sollicitation_v1', 'growth_confirmer_sollicitation_v1')`);
    assert.deepEqual(def, { d: true, sp: true });
  });

  await t.test('prise fraîche, rejeu, confirmation', async () => {
    await regler(db, 'contact.plafonds', OUVERT);
    const r = await reserver(db, K('a'), 'relance_panier_r1', R(1));
    assert.equal(r.etat, 'reserved');
    assert.equal(r.acquired, true);
    assert.match(r.reservation_id, /^[0-9a-f-]{36}$/);
    const rejeu = await reserver(db, K('a'), 'relance_panier_r1', R(1));
    assert.deepEqual(rejeu, { etat: 'reserved', acquired: false, reservation_id: null });
    assert.equal(await confirmer(db, r.reservation_id, 'sent'), true);
    assert.equal(await confirmer(db, r.reservation_id, 'sent'), true, 'même état : idempotent');
    assert.equal(await confirmer(db, r.reservation_id, 'released'), false, 'sent est terminal');
    assert.equal(await confirmer(db, r.reservation_id, 'review'), false);
    assert.equal((await reserver(db, K('a'), 'relance_panier_r1', R(1))).etat, 'sent');
    assert.equal(await confirmer(db, '00000000-0000-0000-0000-000000000000', 'sent'), false);
    assert.equal(await confirmer(db, r.reservation_id, 'inconnu'), false);
  });

  await t.test('review puis rapprochement, released non compté', async () => {
    const r = await reserver(db, K('b'), 'relance_panier_r1', R(2));
    assert.equal(await confirmer(db, r.reservation_id, 'review'), true);
    assert.equal(await confirmer(db, r.reservation_id, 'released'), true, 'review → released');
    assert.equal(await confirmer(db, r.reservation_id, 'sent'), false, 'released est terminal');
  });

  await t.test('un refus ne consomme rien et ne grille pas request_ref', async () => {
    await regler(db, 'contact.plafonds', { ...OUVERT, heure_min: 0, heure_max: 0 });
    const avant = await valeur(db, `SELECT count(*)::int AS n FROM growth.contact_reservations`);
    const refus = await reserver(db, K('c'), 'relance_panier_r1', R(3));
    assert.deepEqual(refus, { etat: 'refuse_horaire', acquired: false, reservation_id: null });
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.contact_reservations`)).n, avant.n);
    await regler(db, 'contact.plafonds', OUVERT);
    assert.equal((await reserver(db, K('c'), 'relance_panier_r1', R(3))).acquired, true, 'même référence acquise ensuite');
    const stats = await valeur(db, `SELECT sum((refus ->> 'refuse_horaire')::int)::int AS n FROM growth.email_daily`);
    assert.equal(stats.n, 1);
  });

  await t.test('horloge, entrées, finalité, politique, opposition', async () => {
    assert.equal((await reserver(db, K('d'), 'relance_panier_r1', R(4), "now() - interval '10 minutes'")).etat, 'refuse_horloge');
    assert.equal((await reserver(db, 'pas-un-pseudonyme', 'relance_panier_r1', R(4))).etat, 'refuse_entree');
    assert.equal((await reserver(db, K('d'), 'Inconnue Finalité', R(4))).etat, 'refuse_finalite');
    assert.equal((await reserver(db, K('d'), 'ret.rappel_reassort', R(4))).etat, 'refuse_politique', 'finalité Growth inactive');
    await db.query(`INSERT INTO growth.contact_oppositions (contact_key, source, opposed_at) VALUES ($1, 'test', now())`, [K('d')]);
    assert.equal((await reserver(db, K('d'), 'relance_panier_r1', R(4))).etat, 'refuse_opposition');
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.contact_reservations WHERE request_ref = $1`, [R(4)])).n, 0);
  });

  await t.test('opt-in qualifié pour les finalités Growth', async () => {
    const pol = (await valeur(db, `SELECT growth.reglage('sc', 'contact.politiques') AS v`)).v;
    pol['ret.rappel_reassort'] = { ...pol['ret.rappel_reassort'], actif: true, notice: 'confidentialite-2027-01' };
    await regler(db, 'contact.politiques', pol);
    assert.equal((await reserver(db, K('e'), 'ret.rappel_reassort', R(5))).etat, 'refuse_base', 'sans preuve');
    await db.query(`INSERT INTO growth.contact_consents (contact_key, consentement, base, preuve_ref, notice_version, source, granted_at)
      VALUES ($1, 'email_commercial', 'opt_in', 'preuve-hist-0001', 'historique', 'test', now() - interval '1 day')`, [K('e')]);
    assert.equal((await reserver(db, K('e'), 'ret.rappel_reassort', R(5))).etat, 'refuse_base', 'preuve historique refusée par défaut');
    await db.query(`INSERT INTO growth.contact_consents (contact_key, consentement, base, preuve_ref, notice_version, source, granted_at, withdrawn_at)
      VALUES ($1, 'email_commercial', 'opt_in', 'preuve-retiree-01', 'confidentialite-2027-01', 'test', now() - interval '1 day', now())`, [K('e')]);
    assert.equal((await reserver(db, K('e'), 'ret.rappel_reassort', R(5))).etat, 'refuse_base', 'preuve retirée');
    await db.query(`INSERT INTO growth.contact_consents (contact_key, consentement, base, preuve_ref, notice_version, source, granted_at)
      VALUES ($1, 'email_commercial', 'opt_in', 'preuve-valide-001', 'confidentialite-2027-01', 'test', now() - interval '1 day')`, [K('e')]);
    assert.equal((await reserver(db, K('e'), 'ret.rappel_reassort', R(5))).acquired, true);
  });

  await t.test('plafonds, écart, plage et dimanche à l’heure de Paris', async () => {
    await regler(db, 'contact.plafonds', DEFAUT);
    const f = K('f');
    // 7 jours glissants : lundi 1er et mercredi 3 mars 2027, 10 h Paris (UTC+1).
    await tp(db, f, 'relance_panier_r1', '2027-03-01T09:00:00Z');
    await tp(db, f, 'relance_panier_r1', '2027-03-03T09:00:00Z');
    assert.equal(await evaluer(db, f, 'relance_panier_r1', '2027-03-05T09:00:00Z'), 'refuse_plafond_semaine');
    assert.equal(await evaluer(db, f, 'relance_panier_r1', '2027-03-08T09:30:00Z'), null, 'lundi 1er sorti de la fenêtre');
    // Mois civil : six sollicitations en mars.
    for (const d of ['2027-03-08T09:30:00Z', '2027-03-10T10:00:00Z', '2027-03-16T10:00:00Z', '2027-03-18T10:00:00Z']) await tp(db, f, 'relance_panier_r1', d);
    assert.equal(await evaluer(db, f, 'relance_panier_r1', '2027-03-29T08:00:00Z'), 'refuse_plafond_mois');
    assert.equal(await evaluer(db, f, 'relance_panier_r1', '2027-04-01T08:00:00Z'), null, 'avril : compteur neuf');
    // Plage horaire après le passage à l'heure d'été (dimanche 28 mars 2027).
    const g = K('9');
    assert.equal(await evaluer(db, g, 'relance_panier_r1', '2027-03-26T06:30:00Z'), 'refuse_horaire', '7 h 30 CET');
    assert.equal(await evaluer(db, g, 'relance_panier_r1', '2027-03-29T06:30:00Z'), null, '8 h 30 CEST');
    assert.equal(await evaluer(db, g, 'relance_panier_r1', '2027-03-29T18:30:00Z'), 'refuse_horaire', '20 h 30 CEST');
    assert.equal(await evaluer(db, g, 'relance_panier_r1', '2027-03-28T09:00:00Z'), 'refuse_dimanche');
    // Écart de 48 h, sauf la cadence approuvée R1 → R2.
    const h = K('8');
    await tp(db, h, 'relance_panier_r1', '2027-03-02T09:00:00Z');
    assert.equal(await evaluer(db, h, 'relance_panier_r2', '2027-03-03T09:00:00Z'), null, 'R2 après R1');
    assert.equal(await evaluer(db, h, 'relance_panier_r1', '2027-03-03T09:00:00Z'), 'refuse_ecart');
    // Bord de mois à Paris : 1er mai 00 h 30 CEST = 30 avril 22 h 30 UTC.
    await regler(db, 'contact.plafonds', { ...DEFAUT, par_mois: 1 });
    const m = K('7');
    await tp(db, m, 'relance_panier_r1', '2027-04-30T22:30:00Z');
    assert.equal(await evaluer(db, m, 'relance_panier_r1', '2027-05-04T08:00:00Z'), 'refuse_plafond_mois', 'compté en mai, pas en avril');
    assert.equal(await evaluer(db, m, 'relance_panier_r1', '2027-04-27T08:00:00Z'), null, 'avril libre');
    await regler(db, 'contact.plafonds', DEFAUT);
  });

  await t.test('released non compté, review compté, doublon réservation/point de contact compté une fois', async () => {
    const ins = (cle, etat, at, ref) => db.query(`INSERT INTO growth.contact_reservations (contact_key, finalite, request_ref, etat, attempted_at)
      VALUES ($1, 'relance_panier_r1', $2, $3, $4::timestamptz)`, [cle, ref, etat, at]);
    const a = K('6');
    await ins(a, 'released', '2027-06-01T08:00:00Z', R(100));
    await ins(a, 'released', '2027-06-03T08:00:00Z', R(101));
    assert.equal(await evaluer(db, a, 'relance_panier_r1', '2027-06-04T08:00:00Z'), null);
    const b = K('5');
    await ins(b, 'review', '2027-06-01T08:00:00Z', R(102));
    await ins(b, 'review', '2027-06-03T08:00:00Z', R(103));
    assert.equal(await evaluer(db, b, 'relance_panier_r1', '2027-06-07T08:00:00Z'), 'refuse_plafond_semaine');
    const c = K('4');
    await ins(c, 'sent', '2027-06-01T08:00:00Z', R(104));
    await tp(db, c, 'relance_panier_r1', '2027-06-01T08:00:00Z', R(104));
    assert.equal(await evaluer(db, c, 'relance_panier_r1', '2027-06-04T08:00:00Z'), null, 'une seule sollicitation comptée');
  });

  await t.test('consultation peut_contacter sans écriture', async () => {
    const avant = await valeur(db, `SELECT count(*)::int AS n FROM growth.contact_reservations`);
    const v = await valeur(db, `SELECT growth.peut_contacter($1, 'relance_panier_r1', '2027-03-28T09:00:00Z') AS v`, [K('3')]);
    assert.deepEqual(v.v, { permis: false, motif: 'refuse_dimanche' });
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.contact_reservations`)).n, avant.n);
  });

  await t.test('vues RFM et réachat compilent ; la migration se rejoue', async () => {
    await valeur(db, `SELECT count(*) AS n FROM growth.v_customer_rfm`);
    await valeur(db, `SELECT count(*) AS n FROM growth.v_replenishment_profiles`);
    await fichier(db, resolve(migrations, '105_growth_retention.sql'));
    const n = await valeur(db, `SELECT count(*)::int AS n FROM growth.settings WHERE key = 'contact.politiques' AND updated_by = 'migration'`);
    assert.equal(n.n, 1);
  });
});
