import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { base, fichier, migrations, valeur } from './base-pglite.mjs';

/* Paniers P1 (mesure exemptée) et P3 (anonymisation des commandes non
   payées) exécutés dans un vrai PostgreSQL (PGlite) : masquage sous
   3 paniers, plafonds, heures anormales, canal des commandes, séparation
   des données (test statique), puis chaque motif d'exclusion de P3, la
   phrase de confirmation et la revérification au moment d'écrire. */

const db = await base();
after(() => db.close());

test('system_events : absente du snapshot (comme en production), créée par 20261207005900 avant P1', async () => {
  assert.notEqual((await valeur(db, `select to_regclass('public.system_events') t`)).t, null);
  assert.equal((await valeur(db, `select has_table_privilege('anon', 'public.system_events', 'select') ok`)).ok, false);
  // Rejouable par-dessus 048 ou par-dessus elle-même.
  await fichier(db, resolve(migrations, '048_journal_erreurs.sql'));
  await fichier(db, resolve(migrations, '20261207005900_system_events.sql'));
});

const mid = i => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const P1 = 'a1000000-0000-4000-8000-000000000001';
const P2 = 'a1000000-0000-4000-8000-000000000002';
const P3 = 'a1000000-0000-4000-8000-000000000003';

const mesurer = (m, action, lignes = {}) =>
  db.query('select public.paniers_mesurer_v1($1, $2::uuid, $3, $4::jsonb)', ['sc', m, action, JSON.stringify(lignes)]);
const resume = async () => (await valeur(db, `select public.paniers_mesure_resume_v1('sc') r`)).r;
const periode = async (heures = 2) =>
  (await valeur(db, `select public.paniers_mesure_periode_v1('sc', now() - make_interval(hours => $1), true) r`, [heures])).r;
const nombre = async (sql, params) => Number(Object.values(await valeur(db, sql, params))[0]);
const plafonds = (v = {}) => db.query(
  `update public.mesure_paniers_plafonds set nouveaux_par_heure = $1, paniers_max = $2, articles_par_envoi = $3, mouvements_par_heure = $4
   where boutique_id = 'sc'`,
  [v.nouveaux ?? 200, v.max ?? 20000, v.envoi ?? 200, v.mouvements ?? 3000]);
async function vider() {
  await db.exec(`delete from public.mesure_paniers_etat; delete from public.mesure_paniers_heure;
                 delete from public.mesure_paniers_jour; delete from public.system_events;`);
  await plafonds();
}

// ─── P1 : mesure exemptée ───────────────────────────────────────

test('P1 : photographie masquée sous 3 paniers (valeurs, articles, produits, tranches)', async () => {
  await vider();
  await mesurer(mid(1), 'etat', { [P1]: { q: 2, p: 5 } });
  await mesurer(mid(2), 'paiement', { [P1]: { q: 1, p: 5 } });
  let r = await resume();
  assert.equal(r.seuil, 3);
  assert.equal(r.actifs, 2);
  for (const cle of ['actifs_valeur', 'actifs_articles', 'actifs_au_paiement']) assert.equal(r[cle], null, cle);
  assert.deepEqual(r.produits, []);
  assert.equal(r.tranches.moins_20, null);

  await mesurer(mid(3), 'etat', { [P1]: { q: 1, p: 5 }, [P2]: { q: 1, p: 3 } });
  r = await resume();
  assert.equal(r.actifs, 3);
  assert.equal(Number(r.actifs_valeur), 23);
  assert.equal(r.actifs_articles, 5);
  assert.equal(r.actifs_au_paiement, 1);
  assert.equal(r.tranches.moins_20, 3);
  // P1 est dans 3 paniers, P2 dans un seul : P2 n'apparaît pas.
  assert.deepEqual(r.produits, [{ id: P1, quantite: 4, paniers: 3 }]);
});

test('P1 : période d’au moins 24 h ; montants et produits masqués sous 3 paniers démarrés', async () => {
  await vider();
  await mesurer(mid(1), 'etat', { [P1]: { q: 2, p: 5 } });
  await mesurer(mid(2), 'etat', { [P1]: { q: 1, p: 5 } });
  let p = await periode(2);
  assert.ok(Date.now() - Date.parse(p.depuis) >= 24 * 3600_000 - 60_000, 'deux heures demandées, 24 h appliquées');
  assert.equal(p.masque, true);
  assert.equal(p.demarres, 2);
  assert.equal(p.ajouts, 3);
  for (const cle of ['valeur_ajoutee', 'valeur_retiree', 'valeur_payee', 'valeur_abandonnee', 'produits_ajoutes', 'produits_retires']) {
    assert.equal(p[cle], null, cle);
  }
  await mesurer(mid(3), 'etat', { [P1]: { q: 1, p: 5 } });
  await mesurer(mid(3), 'paye');
  p = await periode(2);
  assert.equal(p.masque, false);
  assert.equal(Number(p.valeur_ajoutee), 20);
  assert.equal(p.payes, 1);
  assert.equal(Number(p.valeur_payee), 5);
  assert.deepEqual(p.produits_ajoutes.map(x => [x.produit_id, Number(x.ajouts)]), [[P1, 4]]);
});

test('P1 : chaque point de la série et chaque produit sont masqués sous 3 (scénario du contre-audit)', async () => {
  await vider();
  // 2 paniers démarrés à H-5, 1 seul à H-3 (qui ajoute 4 articles, passe au paiement et paie) :
  // la période compte 3 paniers, mais le point de H-3 ne doit rien dire de ce panier.
  await db.query(`insert into public.mesure_paniers_heure (boutique_id, heure, produit_id, demarres, au_paiement, payes, valeur_payee)
                  values ('sc', date_trunc('hour', now()) - interval '5 hours', '', 2, 0, 0, 0),
                         ('sc', date_trunc('hour', now()) - interval '3 hours', '', 1, 1, 1, 20)`);
  await db.query(`insert into public.mesure_paniers_heure (boutique_id, heure, produit_id, ajouts, valeur_ajoutee)
                  values ('sc', date_trunc('hour', now()) - interval '5 hours', $1, 3, 15),
                         ('sc', date_trunc('hour', now()) - interval '3 hours', $2, 4, 20)`, [P1, P2]);
  const p = await periode(24);
  assert.equal(p.masque, false);
  assert.equal(p.demarres, 3);
  assert.equal(p.serie.length, 2);
  for (const s of p.serie) {
    assert.ok(s.demarres < 3);
    assert.deepEqual([s.ajouts, s.au_paiement, s.payes, s.abandonnes], [null, null, null, null], s.t);
  }
  assert.deepEqual(p.serie.map(s => s.demarres), [2, 1]);
  // P1 (3 ajouts) et P2 (4 ajouts) sont cités ; P3, ajouté une seule fois, ne l'est pas.
  await db.query(`insert into public.mesure_paniers_heure (boutique_id, heure, produit_id, ajouts)
                  values ('sc', date_trunc('hour', now()) - interval '4 hours', $1, 1)`, [P3]);
  const q = await periode(24);
  assert.deepEqual(q.produits_ajoutes.map(x => x.produit_id).sort(), [P1, P2].sort());
  // H-5 passe à 3 paniers, mais H-4 (0) et H-3 (1) masqués ne totalisent qu'un panier :
  // H-5 est masqué à son tour (sinon totaux − H-5 = le panier de H-3).
  await db.query(`update public.mesure_paniers_heure set demarres = 3 where produit_id = '' and heure = date_trunc('hour', now()) - interval '5 hours'`);
  const r = await periode(24);
  assert.equal(r.masque, false);
  for (const s of r.serie) assert.deepEqual([s.ajouts, s.au_paiement, s.payes], [null, null, null], s.t);
});

/* Second contre-audit Conversion : un point masqué se déduisait des totaux
   moins les points visibles. Suppression secondaire. */
const h = n => `date_trunc('hour', now()) - interval '${n} hours'`;
async function serie(points) {
  await vider();
  for (const [heures, demarres, ajouts, au_paiement, payes] of points) {
    await db.query(`insert into public.mesure_paniers_heure (boutique_id, heure, produit_id, demarres, ajouts, au_paiement, payes)
                    values ('sc', ${h(heures)}, '', $1, $2, $3, $4)`, [demarres, ajouts, au_paiement, payes]);
  }
  const p = await periode(24);
  const totaux = { ajouts: 0, au_paiement: 0, payes: 0 };
  for (const [, , a, ap, py] of points) { totaux.ajouts += a; totaux.au_paiement += ap; totaux.payes += py; }
  return { p, totaux, visibles: p.serie.filter(s => s.ajouts !== null).map(s => s.demarres) };
}
/* Ce qu'un lecteur déduit : totaux − points visibles, et le nombre de paniers derrière. */
function groupeMasque({ p, totaux }) {
  const caches = p.serie.filter(s => s.ajouts === null);
  const visibles = p.serie.filter(s => s.ajouts !== null);
  return {
    paniers: caches.reduce((n, s) => n + s.demarres, 0),
    payes: totaux.payes - visibles.reduce((n, s) => n + s.payes, 0),
    points: caches.length,
  };
}

test('P1 : suppression secondaire — scénario du second contre-audit (3 paniers à H-5, 1 seul à H-3 qui paie)', async () => {
  const r = await serie([[5, 3, 0, 0, 0], [3, 1, 4, 1, 1]]);
  assert.equal(r.p.masque, false);
  assert.deepEqual(r.visibles, [], 'H-5 masqué aussi : plus rien à soustraire');
  const g = groupeMasque(r);
  assert.ok(g.paniers >= 3, 'le groupe masqué compte au moins 3 paniers : ' + g.paniers);
});

test('P1 : suppression secondaire — aucun panier démarré dans l’heure masquée, mais un paiement (panier plus ancien)', async () => {
  const r = await serie([[5, 3, 3, 0, 0], [3, 0, 0, 1, 1]]);
  assert.deepEqual(r.visibles, [], 'H-5 masqué : sinon le paiement de H-3 se lirait seul');
  assert.ok(groupeMasque(r).paniers >= 3);
});

test('P1 : suppression secondaire — seul le plus petit point visible part, les autres restent', async () => {
  const r = await serie([[6, 5, 6, 2, 1], [5, 3, 2, 1, 0], [3, 1, 4, 1, 1]]);
  assert.deepEqual(r.visibles, [5], 'le point de 3 paniers part, celui de 5 reste');
  const g = groupeMasque(r);
  assert.equal(g.paniers, 4);
  assert.equal(g.payes, 1, 'ce qu’on déduit porte sur 4 paniers, pas sur 1');
});

test('P1 : suppression secondaire — points masqués déjà ≥ 3 paniers, ou période toute visible : rien de plus', async () => {
  let r = await serie([[6, 2, 1, 0, 0], [4, 1, 2, 1, 1], [2, 3, 3, 1, 0]]);
  assert.deepEqual(r.visibles, [3], 'H-6 + H-4 = 3 paniers masqués : H-2 reste visible');
  r = await serie([[5, 3, 3, 0, 0], [3, 4, 4, 1, 1]]);
  assert.deepEqual(r.visibles.sort(), [3, 4], 'tout visible : inchangé');
  const plein = r.p.serie.find(s => s.demarres === 3);
  assert.deepEqual([plein.ajouts, plein.au_paiement, plein.payes], [3, 0, 0]);
});

test('P1 : plafonds de nouveaux paniers, de paniers suivis et d’articles par envoi', async () => {
  await vider();
  await plafonds({ nouveaux: 2 });
  for (const i of [1, 2, 3]) await mesurer(mid(i), 'etat', { [P1]: { q: 1, p: 1 } });
  assert.equal(await nombre(`select count(*) from public.mesure_paniers_etat`), 2);
  assert.equal(await nombre(`select sum(demarres) from public.mesure_paniers_heure where produit_id = ''`), 2);
  // Un panier déjà suivi continue d'être mesuré.
  await mesurer(mid(1), 'etat', { [P1]: { q: 2, p: 1 } });
  assert.equal(await nombre(`select sum(ajouts) from public.mesure_paniers_heure where produit_id = $1`, [P1]), 3);

  await vider();
  await plafonds({ max: 2 });
  for (const i of [1, 2, 3]) await mesurer(mid(i), 'etat', { [P1]: { q: 1, p: 1 } });
  assert.equal(await nombre(`select count(*) from public.mesure_paniers_etat`), 2);

  await vider();
  await mesurer(mid(1), 'etat', { [P1]: { q: 99, p: 1 }, [P2]: { q: 99, p: 1 }, [P3]: { q: 3, p: 1 } }); // 201
  assert.equal(await nombre(`select count(*) from public.mesure_paniers_etat`), 0);
  assert.equal(await nombre(`select count(*) from public.mesure_paniers_heure`), 0);
  await mesurer(mid(1), 'etat', { [P1]: { q: 99, p: 1 }, [P2]: { q: 99, p: 1 }, [P3]: { q: 2, p: 1 } }); // 200
  assert.equal(await nombre(`select count(*) from public.mesure_paniers_etat`), 1);
});

test('P1 : plafond horaire de mouvements, l’état suit sans gonfler les compteurs', async () => {
  await vider();
  await plafonds({ mouvements: 5 });
  await mesurer(mid(1), 'etat', { [P1]: { q: 3, p: 1 } }); // +3
  await mesurer(mid(1), 'etat', { [P1]: { q: 1, p: 1 } }); // −2 (total 5)
  await mesurer(mid(1), 'etat', { [P1]: { q: 4, p: 1 } }); // au-delà : non compté
  assert.equal(await nombre(`select sum(ajouts + retraits) from public.mesure_paniers_heure where produit_id <> ''`), 5);
  assert.equal(await nombre(`select (lignes -> $1 ->> 'q')::int from public.mesure_paniers_etat`, [P1]), 4);
});

test('P1 : compteurs des pages en cache (v2) sous les mêmes plafonds', async () => {
  await vider();
  await plafonds({ nouveaux: 2 });
  const v2 = (demarres, lignes) => db.query('select public.paniers_mesure_compteurs_v1($1, $2, $3::jsonb)', ['sc', demarres, JSON.stringify(lignes)]);
  for (let i = 0; i < 3; i++) await v2(1, [{ id: P1, ajouts: 1 }]);
  assert.equal(await nombre(`select sum(demarres) from public.mesure_paniers_heure where produit_id = ''`), 2);
  await plafonds();
  await v2(0, [{ id: P1, ajouts: 99 }, { id: P2, ajouts: 99 }, { id: P3, ajouts: 99 }]); // 297 : ignoré
  assert.equal(await nombre(`select sum(ajouts) from public.mesure_paniers_heure where produit_id <> ''`), 2);
});

test('P1 : heure anormale signalée une fois par jour dans system_events', async () => {
  await vider();
  await db.query(`insert into public.mesure_paniers_heure (boutique_id, heure, produit_id, demarres)
                  values ('sc', date_trunc('hour', now()) - interval '3 hours', '', 5)`);
  let e = (await valeur(db, `select public.paniers_mesure_entretien_v1() r`)).r;
  assert.deepEqual(e.heures_anormales, []);
  assert.equal(await nombre(`select count(*) from public.system_events`), 0);

  await db.query(`insert into public.mesure_paniers_heure (boutique_id, heure, produit_id, demarres)
                  values ('sc', date_trunc('hour', now()) - interval '2 hours', '', 50)`);
  e = (await valeur(db, `select public.paniers_mesure_entretien_v1() r`)).r;
  assert.equal(e.heures_anormales.length, 1);
  assert.equal(e.heures_anormales[0].demarres, 50);
  await valeur(db, `select public.paniers_mesure_entretien_v1() r`);
  const ev = (await db.query(`select level, source, fingerprint, order_number from public.system_events`)).rows;
  assert.equal(ev.length, 1);
  assert.equal(ev[0].level, 'warn');
  assert.equal(ev[0].source, 'paniers-mesure');
  assert.match(ev[0].fingerprint, /^paniers-mesure-anomalie-\d{4}-\d{2}-\d{2}$/);
  assert.equal(ev[0].order_number, null);
});

test('P1 : canal des commandes (règle de Conversion), caisse à part, total TTC en euros', async () => {
  await db.exec(`delete from public.orders where order_number like 'CANAL-%'`);
  const tentative = '7e570000-0000-4000-8000-000000000001';
  await db.query(`insert into public.conversion_checkout_attempts (id, boutique_id, cart_id, cart_revision, request_hash, is_test, status, expires_at)
                  values ($1, 'sc', gen_random_uuid(), 'revision-1', repeat('a', 64), false, 'paid', now() + interval '1 hour')`, [tentative]);
  const cmd = (num, extra) => db.query(
    `insert into public.orders (order_number, status, total, is_test, conversion_attempt_id, snipcart_token, notes, currency, total_eur)
     values ($1, 'paid', $2, $3, $4, $5, $6, $7, $8)`,
    [num, extra.total ?? 10, extra.test ?? false, extra.tentative ?? null, extra.snip ?? null, extra.notes ?? null, extra.devise ?? 'EUR', extra.eur ?? null]);
  await cmd('CANAL-WEB-1', { tentative });
  await cmd('CANAL-WEB-2', { snip: 'snip-1' });
  await cmd('CANAL-CAISSE', { notes: '[CAISSE] QR code · 2 articles' });
  await cmd('CANAL-CONFLIT', { snip: 'snip-2', notes: '[CAISSE] Carte sans contact (Tap to Pay)' });
  await cmd('CANAL-RIEN', {});
  await cmd('CANAL-SEK', { devise: 'SEK', total: 200, eur: 18 });
  await cmd('CANAL-TEST', { test: true, snip: 'snip-3' });
  const lignes = (await db.query(`select canal, sum(paiements_commences)::int n, sum(valeur_payee)::numeric v
                                  from public.paniers_commandes_jour_v1 where jour = (now() at time zone 'Europe/Paris')::date
                                  group by 1 order by 1`)).rows;
  const par = Object.fromEntries(lignes.map(l => [l.canal, [l.n, Number(l.v)]]));
  assert.deepEqual(par.web, [2, 20]);
  assert.deepEqual(par.market, [1, 10]);
  assert.deepEqual(par.unknown, [3, 38], 'conflit + aucun marqueur + SEK converti (18 €)');
});

test('P1 : la mesure n’est lue avec aucune commande, aucun détail ni aucune tentative (test statique)', async () => {
  const fonctions = (await db.query(
    `select p.proname, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prosrc like '%mesure_paniers_etat%'`)).rows;
  assert.deepEqual(fonctions.map(f => f.proname).sort(),
    ['paniers_mesure_expirer_v1', 'paniers_mesure_resume_v1', 'paniers_mesurer_v1']);
  for (const f of fonctions) {
    assert.doesNotMatch(f.prosrc, /\b(orders|live_carts|abandoned_carts|customers|invoices)\b|conversion_|customer_|email/i, f.proname);
  }
  const vues = (await db.query(`select viewname from pg_views where definition like '%mesure_paniers%'`)).rows;
  assert.deepEqual(vues, []);
  const colonnes = (await db.query(
    `select table_name, column_name from information_schema.columns
     where table_schema = 'public' and table_name like 'mesure_paniers_%'`)).rows;
  for (const c of colonnes) {
    assert.doesNotMatch(c.column_name, /email|order|customer|^ip|agent|^sid$|lang|page|session|token/, `${c.table_name}.${c.column_name}`);
  }
  for (const f of ['paniers_mesurer_v1(text,uuid,text,jsonb)', 'paniers_mesure_resume_v1(text)', 'paniers_mesure_entretien_v1()',
    'paniers_mesure_compteurs_v1(text,integer,jsonb)', 'commandes_anonymiser_v1(boolean,text,integer,interval)']) {
    assert.equal((await valeur(db, `select has_function_privilege('anon', $1, 'execute') ok`, ['public.' + f])).ok, false, f);
  }
});

// ─── P3 : anonymisation des commandes non payées ────────────────

const ancien = new Date(Date.now() - 125 * 86400_000);
const anonymiser = (args = '') => valeur(db, `select public.commandes_anonymiser_v1(${args}) r`).then(x => x.r);
const PHRASE = 'ANONYMISER LES COMMANDES NON PAYEES';

async function commande(num, extra = {}) {
  const champs = {
    order_number: num, status: 'abandoned', created_at: ancien.toISOString(), is_test: false, total: 12,
    customer_name: 'Client Test', customer_email: `${num.toLowerCase()}@example.com`, customer_phone: '0600000000',
    shipping_address: JSON.stringify({ ligne1: '1 rue de test' }), stripe_session_id: `cs_test_${num}`,
    ...extra,
  };
  const cles = Object.keys(champs);
  const r = await db.query(
    `insert into public.orders (${cles.join(', ')}) values (${cles.map((_, i) => '$' + (i + 1)).join(', ')}) returning id`,
    Object.values(champs));
  return r.rows[0].id;
}
const ligne = async num => (await db.query(`select * from public.orders where order_number = $1`, [num])).rows[0];

test('P3 : chaque motif d’exclusion, simulation sans écriture, phrase exigée, revérification à l’écriture', async () => {
  const avant = await anonymiser();
  assert.equal(avant.mode, 'simulation');

  // À anonymiser.
  const propre1 = await commande('P3-PROPRE-1', { promo_code: 'PARRAIN-TEST', notes: 'Livrer après 18 h', recovery_token: 'secret-reprise' });
  await db.query(`insert into public.promo_codes (code, value, owner_email) values ('PARRAIN-TEST', 5, 'parrain@example.com')`);
  await db.query(`insert into public.abandoned_carts (customer_email, customer_name, order_id) values ('p3-propre-1@example.com', 'Client Test', $1)`, [propre1]);
  await commande('P3-PROPRE-2', { status: 'pending', created_at: new Date(ancien.getTime() + 1000).toISOString(),
    snipcart_token: 'snip-garde', payment_link_url: 'https://pay.example.com/x' });
  const expiree = '7e570000-0000-4000-8000-0000000000e1';
  await db.query(`insert into public.conversion_checkout_attempts (id, boutique_id, cart_id, cart_revision, request_hash, is_test, status, expires_at)
                  values ($1, 'sc', gen_random_uuid(), 'revision-e1', repeat('b', 64), false, 'expired', now() - interval '100 days')`, [expiree]);
  await commande('P3-CONV-EXPIREE', { status: 'cancelled', conversion_attempt_id: expiree, created_at: new Date(ancien.getTime() + 2000).toISOString() });
  // Revérifiée au moment d'écrire : facturée pendant l'exécution (déclencheur ci-dessous).
  const reverif = await commande('P3-REVERIF', { created_at: new Date(ancien.getTime() + 3000).toISOString() });

  // Hors champ.
  await commande('P3-RECENT', { created_at: new Date(Date.now() - 60 * 86400_000).toISOString() });
  await commande('P3-PAYEE', { status: 'paid' });

  // Un cas par motif.
  await commande('P3-FACTURE', { invoice_number: 'F-TEST-1' });
  await commande('P3-PAIEMENT', { stripe_balance_tx: 'txn_test_1' });
  const job = await commande('P3-CONV-JOB');
  await db.query(`insert into public.conversion_payment_jobs (order_id, is_test, paid_at) values ($1, false, now())`, [job]);
  const enCours = '7e570000-0000-4000-8000-0000000000c1';
  await db.query(`insert into public.conversion_checkout_attempts (id, boutique_id, cart_id, cart_revision, request_hash, is_test, status, expires_at)
                  values ($1, 'sc', gen_random_uuid(), 'revision-c1', repeat('c', 64), false, 'reconciliation', now())`, [enCours]);
  await commande('P3-CONV-TENTATIVE', { conversion_attempt_id: enCours });
  await commande('P3-LIEN', { payment_link_sent_at: ancien.toISOString() });
  await commande('P3-LITIGE', { notes: 'Client : CONTESTATION bancaire en cours' });
  await commande('P3-EXPEDITION', { tracking_number: 'XY123' });
  await commande('P3-MESSAGE');
  await db.query(`insert into public.inbox_messages (uid, from_email) values (987654, 'P3-MESSAGE@EXAMPLE.COM')`);
  const parrain = await commande('P3-PARRAINAGE');
  await db.query(`insert into public.referrals (referrer_email, referee_email, order_id) values ('a@example.com', 'b@example.com', $1)`, [parrain]);
  const stock = await commande('P3-STOCK');
  await db.query(`insert into public.stock_movements (order_id, delta, reason) values ($1, -1, 'test')`, [stock]);

  const sim = await anonymiser();
  const d = cle => sim.exclues[cle] - avant.exclues[cle];
  assert.equal(sim.mode, 'simulation');
  assert.equal(sim.candidats - avant.candidats, 14);
  for (const cle of ['facture', 'paiement_ou_remboursement', 'paiement_conversion', 'lien_paiement', 'litige',
    'expedition', 'message_client', 'parrainage', 'mouvement_stock']) {
    assert.equal(d(cle), cle === 'paiement_conversion' ? 2 : 1, cle);
  }
  assert.equal(d('total'), 10);
  assert.equal(sim.a_anonymiser - avant.a_anonymiser, 4);
  assert.equal(sim.codes_nominatifs_retires - avant.codes_nominatifs_retires, 1);
  assert.equal(sim.anciens_rappels_rattaches - avant.anciens_rappels_rattaches, 1);
  assert.equal((await ligne('P3-PROPRE-1')).customer_email, 'p3-propre-1@example.com', 'la simulation n’écrit rien');

  // Délai jamais sous 3 mois ; exécution refusée sans la phrase exacte.
  assert.equal((await anonymiser(`p_delai => interval '1 day'`)).delai, '3 mons');
  await assert.rejects(anonymiser('p_executer => true'), /Phrase de confirmation/);
  await assert.rejects(anonymiser(`p_executer => true, p_confirmation => 'anonymiser'`), /Phrase de confirmation/);
  assert.equal((await ligne('P3-PROPRE-1')).customer_email, 'p3-propre-1@example.com');

  // Pendant l'exécution, la commande P3-REVERIF est facturée juste après la première anonymisation.
  await db.exec(`
    create function pg_temp.facturer() returns trigger language plpgsql as $f$
    begin
      update public.orders set invoice_number = 'F-PENDANT' where order_number = 'P3-REVERIF';
      return new;
    end $f$;
    create trigger facturer_pendant after insert on public.commandes_anonymisation_journal
      for each row execute function pg_temp.facturer();`);
  const ex = await anonymiser(`p_executer => true, p_confirmation => '${PHRASE}'`);
  await db.exec(`drop trigger facturer_pendant on public.commandes_anonymisation_journal`);
  assert.equal(ex.mode, 'execution');
  assert.equal(ex.anonymisees, 3 + (avant.a_anonymiser || 0));
  assert.equal(ex.anciens_rappels_vides, 1);

  const p1 = await ligne('P3-PROPRE-1');
  for (const cle of ['customer_name', 'customer_email', 'customer_phone', 'notes', 'recovery_token', 'promo_code']) assert.equal(p1[cle], null, cle);
  assert.deepEqual(p1.shipping_address, {});
  assert.equal(p1.status, 'abandoned');
  assert.equal(Number(p1.total), 12);
  const p2 = await ligne('P3-PROPRE-2');
  assert.equal(p2.customer_email, null);
  // Preuves gardées, sans identité directe.
  assert.equal(p2.stripe_session_id, 'cs_test_P3-PROPRE-2');
  assert.equal(p2.snipcart_token, 'snip-garde');
  assert.equal(p2.payment_link_url, 'https://pay.example.com/x');
  assert.equal((await ligne('P3-CONV-EXPIREE')).customer_email, null);

  const rv = await ligne('P3-REVERIF');
  assert.equal(rv.customer_email, 'p3-reverif@example.com', 'facturée entre le calcul et l’écriture : intacte');
  assert.equal(await nombre(`select count(*) from public.commandes_anonymisation_journal where order_id = $1`, [reverif]), 0);
  for (const num of ['P3-RECENT', 'P3-PAYEE', 'P3-FACTURE', 'P3-PAIEMENT', 'P3-CONV-JOB', 'P3-CONV-TENTATIVE', 'P3-LIEN',
    'P3-LITIGE', 'P3-EXPEDITION', 'P3-MESSAGE', 'P3-PARRAINAGE', 'P3-STOCK']) {
    assert.notEqual((await ligne(num)).customer_email, null, num);
  }

  const journal = (await db.query(`select order_number, statut, champs from public.commandes_anonymisation_journal where order_number like 'P3-%' order by cree_le`)).rows;
  assert.deepEqual(journal.map(j => j.order_number), ['P3-PROPRE-1', 'P3-PROPRE-2', 'P3-CONV-EXPIREE']);
  assert.ok(journal[0].champs.includes('promo_code'));
  assert.ok(!journal[1].champs.includes('promo_code'));
  assert.doesNotMatch(JSON.stringify(journal), /@|Client Test|rue de test/);
  const rappel = (await db.query(`select customer_email, customer_name from public.abandoned_carts where order_id = $1`, [propre1])).rows[0];
  assert.deepEqual(rappel, { customer_email: '', customer_name: null });

  // Deuxième passage : rien de plus.
  const encore = await anonymiser(`p_executer => true, p_confirmation => '${PHRASE}'`);
  assert.equal(encore.anonymisees, 0);
});

// ─── Orchestrateur, rejeu et retour arrière ─────────────────────

test('Entretien quotidien déclaré à l’orchestrateur (ORC, daily, 40, actif)', async () => {
  const j = await valeur(db, `select engine, cadence, priority, enabled from growth.jobs where boutique_id = 'sc' and code = 'orc.paniers_entretien'`);
  assert.deepEqual(j, { engine: 'ORC', cadence: 'daily', priority: 40, enabled: true });
});

test('Les deux migrations se rejouent, puis le retour arrière les retire sans toucher aux commandes', async () => {
  await fichier(db, resolve(migrations, '20261207010000_paniers_mesure.sql'));
  await fichier(db, resolve(migrations, '20261207020000_commandes_anonymisation.sql'));
  const commandes = await nombre(`select count(*) from public.orders`);
  const journal = await nombre(`select count(*) from public.commandes_anonymisation_journal`);
  assert.ok(journal > 0);

  const rollback = resolve(migrations, '../rollback');
  // La base contient aussi la voie opérationnelle (050000) et l'historique (040000),
  // qui dépendent de P1 : le retour arrière de P1 refuse de passer avant eux.
  await assert.rejects(fichier(db, resolve(rollback, '20261207010000_paniers_mesure_down.sql')),
    /défaire d'abord 20261207050000_paniers_operationnels/);
  await fichier(db, resolve(rollback, '20261207050000_paniers_operationnels_down.sql'));
  await assert.rejects(fichier(db, resolve(rollback, '20261207010000_paniers_mesure_down.sql')),
    /défaire d'abord 20261207040000_paniers_historique/);
  await fichier(db, resolve(rollback, '20261207040000_paniers_historique_down.sql'));
  await fichier(db, resolve(rollback, '20261207020000_commandes_anonymisation_down.sql'));
  await fichier(db, resolve(rollback, '20261207010000_paniers_mesure_down.sql'));
  const restes = (await db.query(
    `select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and (proname like 'paniers_mesure%' or proname = 'paniers_mesurer_v1' or proname like 'commandes_anonymis%')`)).rows;
  assert.deepEqual(restes, []);
  assert.equal((await valeur(db, `select to_regclass('public.mesure_paniers_etat') t`)).t, null);
  assert.equal((await valeur(db, `select to_regclass('public.paniers_commandes_jour_v1') t`)).t, null);
  assert.equal(await nombre(`select count(*) from growth.jobs where code = 'orc.paniers_entretien'`), 0);
  // Le journal (sans donnée personnelle) reste, car une anonymisation ne se défait pas.
  assert.equal(await nombre(`select count(*) from public.commandes_anonymisation_journal`), journal);
  assert.equal(await nombre(`select count(*) from public.orders`), commandes);
  assert.notEqual((await valeur(db, `select to_regclass('public.paniers_agregats') t`)).t, null);

  // Et se réappliquent après le retour arrière, dans l'ordre.
  await fichier(db, resolve(migrations, '20261207010000_paniers_mesure.sql'));
  await fichier(db, resolve(migrations, '20261207020000_commandes_anonymisation.sql'));
  await fichier(db, resolve(migrations, '20261207040000_paniers_historique.sql'));
  await fichier(db, resolve(migrations, '20261207050000_paniers_operationnels.sql'));
  assert.equal((await anonymiser()).mode, 'simulation');
});
