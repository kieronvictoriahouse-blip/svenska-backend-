import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, revenirA, valeur } from '../growth/base-pglite.mjs';

/* Migration 500 (schéma mcp) sur une base PGlite éphémère : rien
   d'ouvert par défaut, droits de la clé de service seulement, journal en
   ajout seul, actions figées, prise unique, purge bornée, retour arrière. */

const db = await base();
const U = '55555555-5555-4555-8555-555555555555';
const H = 'a'.repeat(64);

async function refuse(sql, motif) {
  await assert.rejects(db.exec(sql), motif);
}

test('état initial : exécution coupée, aucun profil, réglages présents', async () => {
  const r = await db.query(`SELECT cle, valeur FROM mcp.reglages ORDER BY cle`);
  const reg = Object.fromEntries(r.rows.map(x => [x.cle, x.valeur]));
  assert.equal(reg['execution.active'], false);
  assert.equal(reg['arret_urgence'], false);
  assert.equal(reg['journal.conservation_jours'], 400);
  assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM mcp.profils`)).n, 0);
});

test('droits : anon et authenticated n’ont rien ; service_role sans DELETE sur journal et actions', async () => {
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`);
    await refuse(`SELECT * FROM mcp.reglages`, /permission denied/);
    await refuse(`SELECT * FROM mcp.jetons`, /permission denied/);
    await refuse(`SELECT mcp.compter('x', 60, 10)`, /permission denied/);
    await db.exec(`RESET ROLE`);
  }
  await db.exec(`SET ROLE service_role`);
  await db.exec(`INSERT INTO mcp.journal (methode, resultat) VALUES ('test', 'ok')`);
  await refuse(`DELETE FROM mcp.journal`, /permission denied/);
  await refuse(`UPDATE mcp.journal SET detail = 'x'`, /permission denied/);
  await refuse(`DELETE FROM mcp.actions`, /permission denied/);
  await refuse(`TRUNCATE mcp.journal`, /permission denied/);
  await db.exec(`RESET ROLE`);
  const rls = await db.query(`SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'mcp' AND c.relkind = 'r' AND NOT c.relrowsecurity`);
  assert.deepEqual(rls.rows, []);
});

test('journal en ajout seul, même pour le propriétaire ; purge bornée à 90 jours minimum', async () => {
  await db.exec(`INSERT INTO mcp.journal (le, methode, resultat) VALUES (now() - interval '500 days', 'ancien', 'ok'), (now(), 'recent', 'ok')`);
  await refuse(`UPDATE mcp.journal SET detail = 'x'`, /ajout seul/);
  await refuse(`DELETE FROM mcp.journal`, /ajout seul/);
  await refuse(`TRUNCATE mcp.journal`, /ajout seul/);
  await refuse(`SELECT mcp.purger_journal(30)`, /90 jours/);
  const n = (await valeur(db, `SELECT mcp.purger_journal(400) AS n`)).n;
  assert.equal(n, 1);
  assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM mcp.journal WHERE methode = 'recent'`)).n, 1);
  // Après la purge, le verrou est de nouveau en place.
  await refuse(`DELETE FROM mcp.journal`, /ajout seul/);
});

test('actions : prise unique par empreinte avant expiration, paramètres figés, statut final définitif', async () => {
  await db.exec(`INSERT INTO mcp.profils (user_id, libelle, niveau_max, actif) VALUES ('${U}', 'Test', 3, true)`);
  const a = (await valeur(db, `INSERT INTO mcp.actions (type, niveau, params, empreinte, resume, user_id, client_id, expire_le)
    VALUES ('produit.prix', 3, '{"prix": 5.5}', '${H}', 'r', '${U}', 'c1', now() + interval '10 minutes') RETURNING id`)).id;
  assert.equal((await db.query(`SELECT * FROM mcp.prendre_action($1, $2, $3, 'back_office')`, [a, 'b'.repeat(64), U])).rows.length, 0);
  assert.equal((await db.query(`SELECT * FROM mcp.prendre_action($1, $2, $3, 'back_office')`, [a, H, U])).rows.length, 1);
  assert.equal((await db.query(`SELECT * FROM mcp.prendre_action($1, $2, $3, 'back_office')`, [a, H, U])).rows.length, 0);
  await refuse(`UPDATE mcp.actions SET params = '{"prix": 0.1}' WHERE id = '${a}'`, /figée/);
  await refuse(`UPDATE mcp.actions SET montant_minor = 1 WHERE id = '${a}'`, /figée/);
  await db.exec(`UPDATE mcp.actions SET statut = 'executee' WHERE id = '${a}'`);
  await refuse(`UPDATE mcp.actions SET statut = 'en_attente' WHERE id = '${a}'`, /définitif/);
  const b = (await valeur(db, `INSERT INTO mcp.actions (type, niveau, params, empreinte, resume, user_id, client_id, expire_le)
    VALUES ('produit.prix', 3, '{}', '${H}', 'r', '${U}', 'c1', now() - interval '1 second') RETURNING id`)).id;
  assert.equal((await db.query(`SELECT * FROM mcp.prendre_action($1, $2, $3, 'back_office')`, [b, H, U])).rows.length, 0);
  await refuse(`INSERT INTO mcp.actions (type, niveau, params, empreinte, resume, user_id, client_id, expire_le) VALUES ('x.y', 2, '{}', '${H}', 'r', '${U}', 'c', now())`, /check/i);
});

test('I5 : jamais deux fois la même action réelle — prise refusée si une autre action de même empreinte est en cours ou exécutée depuis moins de 60 min', async () => {
  const ins = async (h, extra = '', cols = '') => (await valeur(db, `INSERT INTO mcp.actions (type, niveau, params, empreinte, resume, user_id, client_id, expire_le${cols})
    VALUES ('achats.proposition', 3, '{}', '${h}', 'r', '${U}', 'c1', now() + interval '10 minutes'${extra}) RETURNING id`)).id;
  const prendre = async (id, h) => (await db.query(`SELECT * FROM mcp.prendre_action($1, $2, $3, 'back_office')`, [id, h, U])).rows.length;
  const H2 = 'c'.repeat(64), H3 = 'd'.repeat(64), H4 = 'e'.repeat(64), H5 = 'f'.repeat(64);
  // Deux actions identiques (deux assistants, deux clés) : la première est prise, la seconde refusée tant que la première est en cours.
  const x1 = await ins(H2), x2 = await ins(H2);
  assert.equal(await prendre(x1, H2), 1);
  assert.equal(await prendre(x2, H2), 0, 'identique en cours : refus');
  // Une empreinte différente passe pendant ce temps.
  const x5 = await ins(H5);
  assert.equal(await prendre(x5, H5), 1, 'empreinte différente : acceptée');
  // Exécutée à l'instant : toujours refusée.
  await db.exec(`UPDATE mcp.actions SET statut = 'executee', execute_le = now() WHERE id = '${x1}'`);
  assert.equal(await prendre(x2, H2), 0, 'identique exécutée il y a moins de 60 min : refus');
  assert.equal((await valeur(db, `SELECT statut FROM mcp.actions WHERE id = '${x2}'`)).statut, 'en_attente', 'la refusée reste en attente, rien d’autre ne bouge');
  // Exécutée il y a 59 min : refus ; il y a 61 min : acceptée (aucune capacité retirée).
  await ins(H4, `, 'executee', now() - interval '59 minutes'`, ', statut, execute_le');
  assert.equal(await prendre(await ins(H4), H4), 0, '59 min : refus');
  await ins(H3, `, 'executee', now() - interval '61 minutes'`, ', statut, execute_le');
  assert.equal(await prendre(await ins(H3), H3), 1, '61 min : acceptée');
  // Une identique en échec ou annulée ne bloque pas.
  const H6 = '1'.repeat(64);
  await ins(H6, `, 'echec', now()`, ', statut, execute_le');
  await ins(H6, `, 'annulee'`, ', statut');
  assert.equal(await prendre(await ins(H6), H6), 1, 'échec ou annulée : acceptée');
  // Restée « en cours » après un arrêt brutal : elle ne bloque ses jumelles que 15 min, et n'est jamais reprise elle-même.
  const H7 = '2'.repeat(64), H8 = '3'.repeat(64);
  const figee = await ins(H7, `, 'en_cours', now() - interval '14 minutes'`, ', statut, confirme_le');
  assert.equal(await prendre(await ins(H7), H7), 0, 'en cours depuis 14 min : refus');
  await ins(H8, `, 'en_cours', now() - interval '16 minutes'`, ', statut, confirme_le');
  assert.equal(await prendre(await ins(H8), H8), 1, 'en cours depuis 16 min : acceptée');
  assert.equal(await prendre(figee, H7), 0, 'l’action figée elle-même n’est jamais reprise');
  // Index de lecture par empreinte présent.
  assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname = 'mcp' AND indexname = 'actions_empreinte_idx'`)).n, 1);
});

test('contraintes : jetons hachés seulement, clés de réglage bornées, compteur atomique', async () => {
  await db.exec(`INSERT INTO mcp.clients (client_id, type, nom) VALUES ('sc_client_test', 'dcr', 'Test')`);
  await refuse(`INSERT INTO mcp.jetons (empreinte, famille, nature, client_id, user_id, scope, resource, expire_le)
    VALUES ('sca_jeton_en_clair', gen_random_uuid(), 'acces', 'sc_client_test', '${U}', 'mcp:lecture', 'r', now())`, /check/i);
  await refuse(`INSERT INTO mcp.reglages (cle, valeur) VALUES ('Mauvaise Clé', 'true')`, /check/i);
  const n = [];
  for (let i = 0; i < 4; i++) n.push((await valeur(db, `SELECT mcp.compter('test:cle', 60, 3) AS ok`)).ok);
  assert.deepEqual(n, [true, true, true, false]);
});

test('retour arrière : le schéma mcp disparaît, rien d’autre ne bouge', async () => {
  const avant = (await valeur(db, `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname <> 'mcp'`)).n;
  await revenirA(db, 499);
  assert.equal((await valeur(db, `SELECT to_regnamespace('mcp') IS NULL AS absent`)).absent, true);
  assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname <> 'mcp'`)).n, avant);
});
