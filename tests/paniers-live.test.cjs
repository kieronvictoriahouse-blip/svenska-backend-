const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./growth/charger-ts.cjs');

/* Paniers Live : règles de l'écran et route de lecture, sur base simulée.
   Aucune connexion. */

const lib = chargerTs('src/lib/paniers-live.ts');
const MIN = 60_000;
const T0 = Date.parse('2026-12-07T12:00:00Z');
const il_y_a = (min) => new Date(T0 - min * MIN).toISOString();

const commandeWeb = (o = {}) => ({
  order_number: 'SD-0400', status: 'pending', total: 12.4, currency: 'EUR', total_eur: null,
  lines: [{ qty: 2, name: 'Daim', price: 2.9, image_url: '/img/daim.jpg', product_id: 'p1' }, { qty: 1, name: 'Kexchoklad', price: 6.6 }],
  lang: 'en', created_at: il_y_a(3), notes: null, is_test: false, exclude_from_stats: false,
  conversion_attempt_id: 'a1', snipcart_token: null, ...o,
});

const op = (o = {}) => ({
  panier_id: 'abcdef12-0000-4000-8000-000000000000', base: 'accord',
  lignes: { 'aaaaaaaa-0000-4000-8000-000000000001': { q: 2, p: 2.9 } }, nb: 2, valeur: 5.8, statut: 'ouvert',
  mouvements: [{ t: il_y_a(10), p: 'aaaaaaaa-0000-4000-8000-000000000001', d: 1 }, { t: il_y_a(4), p: 'aaaaaaaa-0000-4000-8000-000000000001', d: 1 }],
  cree_le: il_y_a(10), modifie_le: il_y_a(4), ...o,
});
const fiche = () => ({ nom: 'Daim', photo: '/img/daim.jpg' });

test('états : mêmes seuils que l’ancien écran, puis en sommeil et abandonné', () => {
  const p = (min, extra = {}) => ({ ...lib.depuisOperationnel(op({ modifie_le: il_y_a(min) }), fiche), ...extra });
  assert.equal(lib.etat(p(2), T0).label, 'Actif maintenant');
  assert.equal(lib.etat(p(2), T0).vivant, true);
  assert.equal(lib.etat(p(30), T0).label, 'Actif récemment');
  assert.equal(lib.etat(p(180), T0).label, 'En sommeil');
  assert.equal(lib.etat(p(25 * 60), T0).label, 'Abandonné');
  assert.equal(lib.etat(p(10, { statut: 'paiement' }), T0).label, 'Au paiement');
  assert.equal(lib.etat(p(90, { statut: 'paiement' }), T0).label, 'Paiement abandonné');
  const c = (status) => lib.depuisCommande(commandeWeb({ status }));
  assert.equal(lib.etat(c('pending'), T0).label, 'Au paiement');
  assert.equal(lib.etat(c('paid'), T0).label, 'Payé · SD-0400');
  assert.equal(lib.etat(c('shipped'), T0).label, 'Payé · SD-0400');
  assert.equal(lib.etat(c('abandoned'), T0).label, 'Paiement abandonné');
  assert.equal(lib.etat(c('refunded'), T0).label, 'Remboursé · SD-0400');
});

test('commandes : seulement le web passé par « Payer », sans identité du client', () => {
  assert.equal(lib.depuisCommande(commandeWeb({ is_test: true })), null, 'essai exclu');
  assert.equal(lib.depuisCommande(commandeWeb({ exclude_from_stats: true })), null);
  assert.equal(lib.depuisCommande(commandeWeb({ status: 'cancelled' })), null, 'brouillon annulé exclu');
  assert.equal(lib.depuisCommande(commandeWeb({ conversion_attempt_id: null })), null, 'hors « Payer » exclu');
  assert.equal(lib.depuisCommande(commandeWeb({ notes: '[CAISSE] QR code' })), null, 'caisse exclue');
  const p = lib.depuisCommande(commandeWeb({ customer_name: 'X', customer_email: 'x@example.com', customer_phone: '0600000000' }));
  assert.equal(p.ref, 'SD-0400');
  assert.equal(p.nb, 3);
  assert.equal(p.items[0].price, 2.9, 'prix unitaire gardé');
  assert.equal(p.items[0].photo, '/img/daim.jpg');
  assert.equal(p.lang, 'en');
  const texte = JSON.stringify(p);
  for (const interdit of ['x@example.com', '0600000000', '"X"', 'notes', 'customer']) assert.ok(!texte.includes(interdit), interdit);
  assert.equal(lib.depuisCommande(commandeWeb({ currency: 'SEK', total: 140, total_eur: 12.1 })).total, 12.1, 'hors euro : total converti');
});

test('paniers sous accord : contenu, prix relus, ajouts et retraits', () => {
  const p = lib.depuisOperationnel(op({ mouvements: [{ t: il_y_a(5), p: 'aaaaaaaa-0000-4000-8000-000000000001', d: 2 }, { t: il_y_a(2), p: 'aaaaaaaa-0000-4000-8000-000000000001', d: -1 }, { t: '', p: 'x', d: 1 }] }), fiche);
  assert.equal(p.ref, 'abcdef');
  assert.deepEqual(p.items.map(a => [a.name, a.qty, a.price]), [['Daim', 2, 2.9]]);
  assert.deepEqual(p.mouvements.map(m => m.d), [2, -1], 'mouvement sans heure ignoré');
  assert.equal(p.commande, null, 'aucun lien vers une commande');
});

test('chiffres : un panier sous accord au paiement n’est pas compté deux fois', () => {
  const paniers = [
    lib.depuisOperationnel(op({ modifie_le: il_y_a(2) }), fiche),
    lib.depuisOperationnel(op({ panier_id: 'bbbbbb12-0000-4000-8000-000000000000', statut: 'paiement', valeur: 9, modifie_le: il_y_a(3) }), fiche),
    lib.depuisCommande(commandeWeb({ status: 'pending', total: 9 })),
    lib.depuisCommande(commandeWeb({ order_number: 'SD-0401', status: 'paid', total: 20 })),
    lib.depuisCommande(commandeWeb({ order_number: 'SD-0402', status: 'abandoned', total: 7 })),
  ];
  const k = lib.chiffres(paniers, T0);
  assert.equal(k.actifs, 1);
  assert.equal(k.total, 5);
  assert.equal(k.paiement, 3);
  assert.equal(k.payes, 1);
  assert.equal(k.enJeu, 5.8 + 9 + 7, 'ouvert + commande en attente + abandonnée ; le panier au paiement est déjà sa commande');
});

/* Route : base simulée qui note chaque appel. */
function baseSimulee(donnees) {
  const appels = [];
  const from = (table) => {
    const q = { table, selection: null, filtres: [] };
    const chaine = {
      select(s) { q.selection = s; appels.push(q); return chaine; },
      eq(c, v) { q.filtres.push(['eq', c, v]); return chaine; },
      in(c, v) { q.filtres.push(['in', c, v]); return chaine; },
      gte(c, v) { q.filtres.push(['gte', c, v]); return chaine; },
      gt(c, v) { q.filtres.push(['gt', c, v]); return chaine; },
      neq(c, v) { q.filtres.push(['neq', c, v]); return chaine; },
      order() { return chaine; }, limit() { return chaine; },
      insert() { throw new Error('écriture interdite : insert ' + table); },
      update() { throw new Error('écriture interdite : update ' + table); },
      upsert() { throw new Error('écriture interdite : upsert ' + table); },
      delete() { throw new Error('écriture interdite : delete ' + table); },
      then(ok, ko) { return Promise.resolve({ data: donnees[table] || [], error: null }).then(ok, ko); },
    };
    return chaine;
  };
  const rpc = async (nom) => { appels.push({ rpc: nom }); return { data: { actifs: 4, en_sommeil: 2 }, error: null }; };
  return { appels, client: { from, rpc } };
}

function route(donnees, { autorise = true } = {}) {
  const base = baseSimulee(donnees);
  const mod = chargerTs('src/app/api/admin/paniers-live/route.ts', {
    '@/lib/supabase': { supabaseAdmin: base.client },
    '@/lib/auth': { requireAuth: async () => autorise },
    '@/lib/boutique': { BOUTIQUE_DEFAUT: 'sc' },
  });
  return { mod, appels: base.appels };
}

const requete = (h) => ({ url: `https://admin.example.com/api/admin/paniers-live${h ? `?h=${h}` : ''}` });

test('route : refus sans connexion administrateur', async () => {
  const { mod } = route({}, { autorise: false });
  const r = await mod.GET(requete());
  assert.equal(r.status, 401);
});

test('route : voie sous accord fermée → aucun panier anonyme lu ; commandes sans identité', async () => {
  delete process.env.PANIERS_OP_MODE;
  const { mod, appels } = route({ orders: [commandeWeb()] });
  const r = await (await mod.GET(requete(24))).json();
  assert.equal(r.mode, 'off');
  assert.ok(!appels.some(a => a.table === 'paniers_operationnels'), 'voie fermée : rien lu');
  const commandes = appels.find(a => a.table === 'orders');
  for (const c of ['customer_name', 'customer_email', 'customer_phone', 'shipping_address', 'billing_address', '*']) {
    assert.ok(!commandes.selection.includes(c), `colonne lue : ${c}`);
  }
  assert.deepEqual(appels.filter(a => a.rpc).map(a => a.rpc), ['paniers_mesure_resume_v1'], 'seule fonction appelée : le résumé anonyme');
  assert.equal(r.paniers.length, 1);
  assert.ok(!JSON.stringify(r).includes('notes'), 'notes jamais renvoyées');
  assert.deepEqual(r.anonymes, { ouverts: 4, en_sommeil: 2 });
});

test('route : mode « accord » → seulement la base accord ; période bornée à 2 h, 24 h ou 7 jours', async () => {
  process.env.PANIERS_OP_MODE = 'accord';
  const { mod, appels } = route({
    paniers_operationnels: [
      op({ modifie_le: new Date().toISOString() }),
      op({ panier_id: 'cccccc12-0000-4000-8000-000000000000', statut: 'paiement', modifie_le: new Date().toISOString() }),
    ],
    products: [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', name_fr: 'Daim', image_url: null }],
  });
  const r = await (await mod.GET(requete(9999))).json();
  assert.deepEqual(r.paniers.map(p => p.ref), ['abcdef'], 'panier sous accord au paiement remplacé par sa commande');
  assert.equal(r.mode, 'accord');
  assert.equal(r.heures, 24, 'valeur hors liste → 24 h');
  const ops = appels.find(a => a.table === 'paniers_operationnels');
  assert.deepEqual(ops.filtres.find(f => f[0] === 'in'), ['in', 'base', ['accord']]);
  assert.equal(r.paniers[0].items[0].name, 'Daim');
  const r7 = await (await mod.GET(requete(168))).json();
  assert.equal(r7.heures, 168);
  delete process.env.PANIERS_OP_MODE;
});

test('écran : n’écrit rien et ne parle à aucun moteur', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  for (const f of ['src/app/admin/paniers-live/page.tsx', 'src/app/api/admin/paniers-live/route.ts', 'src/lib/paniers-live.ts']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.doesNotMatch(src, /\.(insert|update|upsert|delete)\(/, f);
    assert.doesNotMatch(src, /growth\.|@\/lib\/(growth|ia|conversion|relance)/, f);
  }
});
