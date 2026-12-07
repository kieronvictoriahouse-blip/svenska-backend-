import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { base, fichier, racine, valeur } from './base-pglite.mjs';

/* Import d'un historique anonyme dans la mesure des paniers (P1) :
   une seule fois, empreinte vérifiée, aucune clé individuelle, aucun
   mélange avec la mesure en place, cumuls journaliers recalculés, retrait
   exact, droits réservés au rôle de service, retour arrière. */

const db = await base();
after(() => db.close());

const P1 = 'a1000000-0000-4000-8000-000000000001';
const P2 = 'a1000000-0000-4000-8000-000000000002';
const P3 = 'a1000000-0000-4000-8000-000000000003';
const mid = i => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const nombre = async (sql, params) => Number(Object.values(await valeur(db, sql, params))[0]);

// Heures rondes passées (UTC), sous forme ISO comme le générateur.
const heure = (joursAvant, h) => {
  const d = new Date(Date.now() - joursAvant * 86400_000);
  d.setUTCHours(h, 0, 0, 0);
  return d.toISOString().replace('.000Z', '+00:00');
};
const H1 = heure(5, 9), H2 = heure(5, 15), H3 = heure(4, 10);

const lignesTypes = () => [
  { heure: H1, produit_id: '', demarres: 2, au_paiement: 1, payes: 1, valeur_payee: 12.5 },
  { heure: H1, produit_id: P1, ajouts: 3, valeur_ajoutee: 15 },
  { heure: H1, produit_id: P2, ajouts: 1, valeur_ajoutee: 2.9 },
  { heure: H2, produit_id: '', abandonnes: 1, valeur_abandonnee: 5.4 },
  { heure: H3, produit_id: '', demarres: 1, abandonnes: 1, valeur_abandonnee: 7.25 },
  { heure: H3, produit_id: P3, ajouts: 2, valeur_ajoutee: 7.25 },
];

const empreinte = async lignes =>
  (await valeur(db, `select encode(sha256(convert_to($1::jsonb::text, 'UTF8')), 'hex') e`, [JSON.stringify(lignes)])).e;
const importer = async (id, lignes, emp) =>
  (await valeur(db, `select public.paniers_mesure_importer_v1('sc', $1, 'test', $2::jsonb, $3) r`,
    [id, JSON.stringify(lignes), emp ?? await empreinte(lignes)])).r;
const refus = async (id, lignes, motif, emp) =>
  assert.rejects(() => importer(id, lignes, emp), motif);
const etatMesure = async () => (await db.query(
  `select heure, produit_id, ajouts, retraits, valeur_ajoutee::text, demarres, au_paiement, payes, valeur_payee::text,
          vides, abandonnes, valeur_abandonnee::text
   from public.mesure_paniers_heure order by 1, 2`)).rows;
const etatJours = async () => (await db.query(
  `select jour::text, produit_id, ajouts, demarres, payes, valeur_payee::text, abandonnes, valeur_abandonnee::text
   from public.mesure_paniers_jour order by 1, 2`)).rows;

async function vider() {
  await db.exec(`delete from public.mesure_paniers_etat; delete from public.mesure_paniers_heure;
                 delete from public.mesure_paniers_jour; delete from public.mesure_paniers_imports;
                 delete from public.system_events;`);
}

test('import nominal : heures versées, jours recalculés, registre et journal', async () => {
  await vider();
  const r = await importer('live-carts-test', lignesTypes());
  assert.equal(r.inserees, 6);
  assert.equal(r.totaux.demarres, 3);
  assert.equal(Number(r.totaux.valeur_payee), 12.5);
  assert.equal(r.totaux.produits, 3);
  assert.equal(await nombre(`select count(*) from public.mesure_paniers_heure`), 6);
  const jour5 = new Date(Date.parse(H1)).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
  const l = (await db.query(`select demarres, abandonnes, valeur_abandonnee::text v from public.mesure_paniers_jour
                             where jour = $1::date and produit_id = ''`, [jour5])).rows[0];
  assert.deepEqual([l.demarres, l.abandonnes, Number(l.v)], [2, 1, 5.4]);
  assert.equal(await nombre(`select count(*) from public.mesure_paniers_imports where import_id = 'live-carts-test' and retire_le is null`), 1);
  assert.equal(await nombre(`select count(*) from public.system_events where source = 'paniers-mesure' and level = 'info'`), 1);
  // Lecture pour l'écran : période et totaux, jamais les lignes ; une autre boutique ne voit rien.
  const lus = (await valeur(db, `select public.paniers_mesure_imports_v1('sc') r`)).r;
  assert.deepEqual(lus.map(i => [i.import_id, i.totaux.demarres]), [['live-carts-test', 3]]);
  assert.ok(!('lignes' in lus[0]) && !('empreinte' in lus[0]));
  assert.deepEqual((await valeur(db, `select public.paniers_mesure_imports_v1('se') r`)).r, []);
});

test('une seule fois par identifiant ; empreinte vérifiée', async () => {
  await refus('live-carts-test', lignesTypes(), /déjà passé/);
  const l = lignesTypes();
  const emp = await empreinte(l);
  l[0].demarres = 20;
  await refus('autre-import', l, /empreinte différente/, emp);
});

test('aucune clé individuelle ni ligne non conforme', async () => {
  await vider();
  const cas = [
    [{ heure: H1, produit_id: '', demarres: 1, sid: 'abc' }, /non conforme/],
    [{ heure: H1, produit_id: '', demarres: 1, email: 'x@example.com' }, /non conforme/],
    [{ heure: H1, produit_id: '', demarres: 1, order_id: mid(1) }, /non conforme/],
    // Clé inconnue mais numérique : seul le filtre des clés permises la refuse.
    [{ heure: H1, produit_id: '', demarres: 1, client: 42 }, /non conforme/],
    [{ heure: H1, produit_id: 'pas un id !', ajouts: 1 }, /non conforme/],
    [{ heure: H1.replace('T09:00', 'T09:30'), produit_id: '', demarres: 1 }, /non conforme/],
    [{ heure: H1, produit_id: '', demarres: -1 }, /non conforme/],
    [{ heure: H1, produit_id: '', demarres: '1' }, /non conforme/],
    [{ produit_id: '', demarres: 1 }, /non conforme/],
    [{ heure: H1, produit_id: P1, demarres: 1 }, /ligne produit/],
    [{ heure: H1, produit_id: '', ajouts: 1 }, /ligne produit/],
  ];
  for (const [ligne, motif] of cas) await refus('cas-refus', [ligne], motif);
  await refus('doublon', [{ heure: H1, produit_id: '', demarres: 1 }, { heure: H1, produit_id: '', demarres: 2 }], /en double/);
  const futur = new Date(Date.now() + 2 * 3600_000); futur.setUTCMinutes(0, 0, 0);
  await refus('futur', [{ heure: futur.toISOString(), produit_id: '', demarres: 1 }], /heure en cours ou future/);
  await refus('vide', [], /tableau de 1/);
  assert.equal(await nombre(`select count(*) from public.mesure_paniers_heure`), 0, 'rien n’est écrit après un refus');
  assert.equal(await nombre(`select count(*) from public.mesure_paniers_imports`), 0);
});

test('aucun mélange avec la mesure en place : une heure existante dans la fenêtre fait refuser', async () => {
  await vider();
  await db.query(`select public.paniers_mesure_ajouter_v1('sc', $1::timestamptz, '', '{"demarres": 1}'::jsonb)`, [H2]);
  await refus('chevauchement', lignesTypes(), /déjà des heures/);
  assert.equal(await nombre(`select sum(demarres) from public.mesure_paniers_heure`), 1, 'la mesure en place est intacte');
});

test('cohabitation : nouveaux paniers mesurés après la fenêtre, cumuls = somme, entretien sans effet sur l’import', async () => {
  await vider();
  await importer('live-carts-test', lignesTypes());
  // Un panier réel mesuré maintenant (hors fenêtre).
  await db.query(`select public.paniers_mesurer_v1('sc', $1::uuid, 'etat', $2::jsonb)`, [mid(9), JSON.stringify({ [P1]: { q: 1, p: 5 } })]);
  const avant = await etatJours();
  await db.query(`select public.paniers_mesure_entretien_v1()`);
  const apres = (await etatJours()).filter(j => avant.some(a => a.jour === j.jour && a.produit_id === j.produit_id));
  // Les jours importés sont identiques après l'entretien (recalculés depuis les mêmes heures).
  const importes = new Set((await db.query(`select distinct (heure at time zone 'Europe/Paris')::date::text j
                                            from public.mesure_paniers_heure where heure <= $1::timestamptz`, [H3])).rows.map(r => r.j));
  assert.deepEqual(apres.filter(j => importes.has(j.jour)), avant.filter(j => importes.has(j.jour)));
  assert.equal(await nombre(`select sum(demarres) from public.mesure_paniers_heure`), 4, '3 importés + 1 réel, sans doublon');
});

test('masquage inchangé : sous 3 paniers démarrés, montants et produits masqués sur la période importée', async () => {
  await vider();
  const l = lignesTypes().filter(x => x.heure !== H3);  // 2 paniers démarrés seulement
  await importer('petit-import', l);
  const p = (await valeur(db, `select public.paniers_mesure_periode_v1('sc', $1::timestamptz - interval '1 hour', false) r`, [H1])).r;
  assert.equal(p.masque, true);
  assert.equal(p.demarres, 2);
  assert.equal(p.valeur_ajoutee, null);
  assert.equal(p.produits_ajoutes, null);
});

test('retrait exact : heures importées soustraites, mesure en place intacte, jours recalculés', async () => {
  await vider();
  await db.query(`select public.paniers_mesurer_v1('sc', $1::uuid, 'etat', $2::jsonb)`, [mid(8), JSON.stringify({ [P2]: { q: 2, p: 3 } })]);
  const mesureAvant = await etatMesure();
  await db.query(`select public.paniers_mesure_entretien_v1()`);
  const joursAvant = await etatJours();
  await importer('live-carts-test', lignesTypes());
  assert.notDeepEqual(await etatMesure(), mesureAvant);
  const r = (await valeur(db, `select public.paniers_mesure_retirer_import_v1('sc', 'live-carts-test') r`)).r;
  assert.equal(r.lignes_soustraites, 6);
  assert.deepEqual(await etatMesure(), mesureAvant);
  assert.deepEqual(await etatJours(), joursAvant);
  assert.ok((await valeur(db, `select retire_le from public.mesure_paniers_imports where import_id = 'live-carts-test'`)).retire_le);
  const again = (await valeur(db, `select public.paniers_mesure_retirer_import_v1('sc', 'live-carts-test') r`)).r;
  assert.ok(again.deja_retire_le);
  assert.deepEqual((await valeur(db, `select public.paniers_mesure_imports_v1('sc') r`)).r, [], 'un import retiré n’est plus signalé');
  // Un retrait ne rouvre pas l'identifiant.
  await refus('live-carts-test', lignesTypes(), /déjà passé/);
});

test('ne touche ni aux commandes, ni aux paniers en cours', async () => {
  await vider();
  const avant = await nombre(`select count(*) from public.orders`) + ':' + await nombre(`select count(*) from public.live_carts`);
  await db.query(`select public.paniers_mesurer_v1('sc', $1::uuid, 'etat', $2::jsonb)`, [mid(7), JSON.stringify({ [P1]: { q: 1, p: 5 } })]);
  const etat = await nombre(`select count(*) from public.mesure_paniers_etat`);
  await importer('live-carts-test', lignesTypes());
  await db.query(`select public.paniers_mesure_retirer_import_v1('sc', 'live-carts-test')`);
  assert.equal(await nombre(`select count(*) from public.orders`) + ':' + await nombre(`select count(*) from public.live_carts`), avant);
  assert.equal(await nombre(`select count(*) from public.mesure_paniers_etat`), etat);
});

test('droits : rôle de service seulement', async () => {
  for (const role of ['anon', 'authenticated']) {
    assert.equal((await valeur(db, `select has_table_privilege($1, 'public.mesure_paniers_imports', 'select') ok`, [role])).ok, false);
    for (const f of ['public.paniers_mesure_importer_v1(text, text, text, jsonb, text)',
                     'public.paniers_mesure_retirer_import_v1(text, text)',
                     'public.paniers_mesure_imports_v1(text)',
                     'public.paniers_mesure_recalculer_jours_v1(text, date[])']) {
      assert.equal((await valeur(db, `select has_function_privilege($1, $2, 'execute') ok`, [role, f])).ok, false, role + ' ' + f);
    }
  }
  assert.equal((await valeur(db, `select relrowsecurity ok from pg_class where oid = 'public.mesure_paniers_imports'::regclass`)).ok, true);
});

test('retour arrière : imports actifs retirés, objets supprimés, migration rejouable', async () => {
  await vider();
  await importer('live-carts-test', lignesTypes());
  await fichier(db, resolve(racine, 'supabase/rollback/20261207040000_paniers_historique_down.sql'));
  assert.equal(await nombre(`select count(*) from public.mesure_paniers_heure`), 0);
  assert.equal((await valeur(db, `select to_regclass('public.mesure_paniers_imports') t`)).t, null);
  await fichier(db, resolve(racine, 'supabase/migrations/20261207040000_paniers_historique.sql'));
  await fichier(db, resolve(racine, 'supabase/migrations/20261207040000_paniers_historique.sql'));
  assert.notEqual((await valeur(db, `select to_regclass('public.mesure_paniers_imports') t`)).t, null);
});
