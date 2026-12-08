const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs, racine } = require('./growth/charger-ts.cjs');

/* Paniers en cours (fiche du titulaire du 8/12/2026) : règles de l'écran,
   route de lecture et outil MCP, sur base simulée. Aucune connexion.
   Contrôle n° 2 de la fiche : la réponse ne porte aucun champ interdit. */

const lib = chargerTs('src/lib/paniers-en-cours.ts');
const MIN = 60_000;
const T0 = Date.parse('2026-12-08T13:00:00Z');   // 14 h 00 à Paris
const il_y_a = (min) => new Date(T0 - min * MIN).toISOString();
const DAIM = 'aaaaaaaa-0000-4000-8000-000000000001';
const KEX = 'aaaaaaaa-0000-4000-8000-000000000002';
const ID_PANIER = 'abcdef12-3456-4789-8abc-def012345678';
const ID_PANIER_2 = '99999999-1111-4222-8333-444444444444';

const op = (o = {}) => ({
  panier_id: ID_PANIER, base: 'sans_accord', seq: 7, paiement_le: null,
  lignes: { [DAIM]: { q: 2, p: 2.9 }, [KEX]: { q: 1, p: 6.6 } }, nb: 3, valeur: 12.4, statut: 'ouvert',
  mouvements: [{ t: il_y_a(20), p: DAIM, d: 3 }, { t: il_y_a(12), p: KEX, d: 1 }, { t: il_y_a(5), p: DAIM, d: -1 }],
  cree_le: il_y_a(20), modifie_le: il_y_a(5), ...o,
});
const FICHES = { [DAIM]: { nom: 'Daim', photo: '/img/daim.jpg' }, [KEX]: { nom: 'Kexchoklad', photo: null } };
const fiche = (id) => FICHES[id] || { nom: null, photo: null };

/* Champs interdits par la fiche, à aucune profondeur de la réponse : identification de la
   personne ou du navigateur, navigation, paiement, commande, identifiant du panier. */
const CLES_INTERDITES = [
  'panier_id', 'pid', 'sid', 'mid', 'id', 'ref', 'visiteur', 'visitor', 'cookie', 'base', 'seq', 'paiement_le', 'mouvements',
  'ip', 'ip_address', 'adresse_ip', 'user_agent', 'ua', 'navigateur', 'appareil', 'mobile', 'device', 'fingerprint', 'empreinte',
  'referrer', 'referer', 'page', 'page_type', 'url', 'lang', 'langue', 'geo', 'geolocalisation', 'latitude', 'longitude', 'ville', 'pays',
  'email', 'customer_email', 'name', 'customer_name', 'nom_client', 'client', 'customer', 'customer_id', 'compte', 'account', 'user_id',
  'stripe_customer', 'stripe_customer_id', 'payment_intent', 'payment_intent_id', 'checkout_session', 'session_id',
  'order_id', 'order_number', 'commande', 'commande_id', 'snipcart_token', 'conversion_attempt_id',
];
function clesProfondes(v, out = new Set()) {
  if (Array.isArray(v)) v.forEach(x => clesProfondes(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); clesProfondes(x, out); }
  return out;
}
function sansChampInterdit(reponse, contexte) {
  const cles = clesProfondes(reponse);
  for (const k of CLES_INTERDITES) assert.ok(!cles.has(k), `${contexte} : champ interdit « ${k} »`);
  const texte = JSON.stringify(reponse);
  for (const id of [ID_PANIER, ID_PANIER_2]) {
    assert.ok(!texte.includes(id) && !texte.includes(id.slice(0, 6)), `${contexte} : identifiant de panier exposé`);
  }
  assert.ok(!/@[a-z0-9-]+\.[a-z]{2,}/i.test(texte), `${contexte} : adresse e-mail`);
  assert.ok(!/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(texte), `${contexte} : adresse IP`);
  assert.ok(!/\b(?:cs|pi|cus)_(?:test|live)?_?[A-Za-z0-9]{8,}/.test(texte), `${contexte} : identifiant Stripe`);
  assert.ok(!/T\d\d:\d\d:(?!00\.000Z)\d\d/.test(texte.replace(/"genere_le":"[^"]*"/, '')), `${contexte} : heure à la seconde`);
}

test('étapes : ouvert, en sommeil après 30 min (définition de « Statistiques paniers »), paiement, vide, converti', () => {
  assert.equal(lib.SOMMEIL_MIN, 30);
  assert.equal(lib.etapeDe('ouvert', il_y_a(29), T0), 'ouvert');
  assert.equal(lib.etapeDe('ouvert', il_y_a(30), T0), 'sommeil');
  assert.equal(lib.etapeDe('paiement', il_y_a(300), T0), 'paiement', 'paiement commencé : prioritaire sur le sommeil');
  assert.equal(lib.etapeDe('vide', il_y_a(1), T0), 'vide');
  assert.equal(lib.etapeDe('converti', il_y_a(1), T0), 'converti');
  assert.equal(lib.etapeDe('ouvert', 'illisible', T0), 'sommeil');
});

test('libellé : « Panier n° 7 du 08/12 », rang de création du jour de Paris, jamais l’identifiant', () => {
  assert.equal(lib.libelle(7, '2026-12-08'), 'Panier n° 7 du 08/12');
  // 23 h 50 à Paris le 7/12 et 0 h 10 à Paris le 8/12 : deux jours distincts.
  const lignes = [
    op({ panier_id: 'c', cree_le: '2026-12-07T23:10:00Z', modifie_le: '2026-12-07T23:15:00Z' }),
    op({ panier_id: 'a', cree_le: '2026-12-07T22:50:00Z', modifie_le: '2026-12-07T22:55:00Z' }),
    op({ panier_id: 'b', cree_le: '2026-12-07T22:40:00Z', modifie_le: '2026-12-08T09:00:00Z' }),
    op({ panier_id: 'd', cree_le: 'illisible' }),
  ];
  const n = lib.numeroter(lignes);
  assert.deepEqual(n.map(x => [x.ligne.panier_id, x.jour, x.numero]),
    [['b', '2026-12-07', 1], ['a', '2026-12-07', 2], ['c', '2026-12-08', 1]]);
});

test('heures arrondies à la minute ; articles, totaux, retraits sans heure ; liste blanche', () => {
  assert.equal(lib.aLaMinute('2026-12-08T13:07:59.999Z'), '2026-12-08T13:07:00.000Z');
  assert.equal(lib.aLaMinute('n’importe quoi'), null);
  const [x] = lib.numeroter([op({ cree_le: '2026-12-08T12:40:31.123Z', modifie_le: '2026-12-08T12:55:42.987Z' })]);
  const p = lib.versPanier(x, fiche, T0);
  assert.deepEqual(Object.keys(p).sort(), ['articles', 'cree_le', 'derniere_activite', 'etape', 'jour', 'libelle', 'nb_articles', 'numero', 'retires', 'total'].sort());
  assert.equal(p.libelle, 'Panier n° 1 du 08/12');
  assert.equal(p.cree_le, '2026-12-08T12:40:00.000Z');
  assert.equal(p.derniere_activite, '2026-12-08T12:55:00.000Z');
  assert.equal(p.etape, 'ouvert');
  assert.deepEqual(p.articles, [
    { nom: 'Daim', quantite: 2, prix_unitaire: 2.9, total_ligne: 5.8, photo: '/img/daim.jpg' },
    { nom: 'Kexchoklad', quantite: 1, prix_unitaire: 6.6, total_ligne: 6.6, photo: null },
  ]);
  assert.equal(p.total, 12.4);
  assert.equal(p.nb_articles, 3);
  assert.deepEqual(p.retires, [{ nom: 'Daim', quantite: 1 }]);
  sansChampInterdit(p, 'panier');
  // Produit retiré du catalogue, panier vidé.
  const [v] = lib.numeroter([op({ statut: 'vide', lignes: {}, nb: 0, valeur: 0,
    mouvements: [{ t: il_y_a(9), p: 'bbbbbbbb-0000-4000-8000-000000000009', d: 2 }, { t: il_y_a(8), p: 'bbbbbbbb-0000-4000-8000-000000000009', d: -2 }] })]);
  const pv = lib.versPanier(v, fiche, T0);
  assert.equal(pv.etape, 'vide');
  assert.deepEqual(pv.articles, []);
  assert.deepEqual(pv.retires, [{ nom: 'Produit retiré du catalogue', quantite: 2 }]);
});

test('vue : badge « actifs maintenant » et valeur ; filtres aujourd’hui / 7 jours et étape ; tri par dernière activité', () => {
  const lignes = [
    op({ panier_id: '1', cree_le: il_y_a(40), modifie_le: il_y_a(2), valeur: 10 }),                       // ouvert, actif
    op({ panier_id: '2', cree_le: il_y_a(60), modifie_le: il_y_a(10), statut: 'paiement', valeur: 20 }),  // paiement, actif
    op({ panier_id: '3', cree_le: il_y_a(90), modifie_le: il_y_a(45), valeur: 30 }),                      // sommeil
    op({ panier_id: '4', cree_le: il_y_a(100), modifie_le: il_y_a(50), statut: 'paiement', valeur: 40 }), // paiement, plus actif
    op({ panier_id: '5', cree_le: il_y_a(3000), modifie_le: il_y_a(2900), statut: 'converti', valeur: 50 }), // il y a 2 jours
    op({ panier_id: '6', cree_le: il_y_a(20), modifie_le: il_y_a(1), statut: 'vide', valeur: 0, nb: 0, lignes: {} }),
  ];
  const v = lib.construire(lignes, fiche, T0, 'aujourdhui', 'tous');
  assert.deepEqual(v.badge, { actifs: 2, valeur: 30 });
  assert.deepEqual(v.compteurs, { ouvert: 1, sommeil: 1, paiement: 2, vide: 1, converti: 0 });
  assert.equal(v.total, 5);
  assert.deepEqual(v.paniers.map(p => p.etape), ['vide', 'ouvert', 'paiement', 'sommeil', 'paiement']);
  const sept = lib.construire(lignes, fiche, T0, '7j', 'converti');
  assert.equal(sept.total, 1);
  assert.equal(sept.paniers[0].etape, 'converti');
  assert.equal(sept.compteurs.converti, 1);
  assert.equal(lib.construire(lignes, fiche, T0, '7j', 'tous', 2).paniers.length, 2, 'limite');
  sansChampInterdit(v, 'vue');
});

/* Base simulée : lecture seule, toute écriture fait échouer le test. */
function baseSimulee(donnees, { erreurRpc = null } = {}) {
  const appels = [];
  const from = (table) => {
    const q = { table, selection: null, filtres: [] };
    const chaine = {
      select(s) { q.selection = s; appels.push(q); return chaine; },
      eq(c, v) { q.filtres.push(['eq', c, v]); return chaine; },
      in(c, v) { q.filtres.push(['in', c, v]); return chaine; },
      order(c, o) { q.ordre = [c, o]; return chaine; }, limit(n) { q.limite = n; return chaine; },
      insert() { throw new Error('écriture interdite : insert ' + table); },
      update() { throw new Error('écriture interdite : update ' + table); },
      upsert() { throw new Error('écriture interdite : upsert ' + table); },
      delete() { throw new Error('écriture interdite : delete ' + table); },
      then(ok, ko) { return Promise.resolve({ data: donnees[table] || [], error: null }).then(ok, ko); },
    };
    return chaine;
  };
  const rpc = async (nom, args) => { appels.push({ rpc: nom, args }); return erreurRpc ? { data: null, error: erreurRpc } : { data: 7, error: null }; };
  return { appels, client: { from, rpc } };
}
function route(donnees, { autorise = true, erreurRpc = null } = {}) {
  const b = baseSimulee(donnees, { erreurRpc });
  const mod = chargerTs('src/app/api/admin/paniers-en-cours/route.ts', {
    '@/lib/supabase': { supabaseAdmin: b.client },
    '@/lib/auth': { requireAuth: async () => autorise },
    '@/lib/boutique': { BOUTIQUE_DEFAUT: 'sc' },
  });
  return { mod, appels: b.appels };
}
const requete = (q = '') => ({ url: `https://admin.example.com/api/admin/paniers-en-cours${q}` });
const maintenant = (min) => new Date(Date.now() - min * MIN).toISOString();
const DONNEES = () => ({
  // La base simulée renvoie même les colonnes que la route ne demande pas : la liste blanche doit tenir seule.
  paniers_operationnels: [
    op({ cree_le: maintenant(30), modifie_le: maintenant(2), customer_email: 'x@example.com', ip: '203.0.113.9', user_agent: 'Mozilla' }),
    op({ panier_id: ID_PANIER_2, base: 'accord', statut: 'converti', cree_le: maintenant(50), modifie_le: maintenant(20) }),
  ],
  products: [{ id: DAIM, name_fr: 'Daim', image_url: '/img/daim.jpg' }, { id: KEX, name_fr: 'Kexchoklad', image_url: null }],
});

test('route : compte administrateur exigé (requireAuth)', async () => {
  const { mod, appels } = route(DONNEES(), { autorise: false });
  const r = await mod.GET(requete());
  assert.equal(r.status, 401);
  assert.equal(appels.length, 0);
});

test('contrôle n° 2 : la réponse ne contient aucun champ interdit, même si la base en renvoie', async () => {
  const avant = process.env.PANIERS_OP_MODE;
  try {
    process.env.PANIERS_OP_MODE = 'tous';
    const { mod, appels } = route(DONNEES());
    for (const q of ['', '?periode=7j', '?periode=7j&etape=converti', '?etape=ouvert&limite=1']) {
      const res = await mod.GET(requete(q));
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      sansChampInterdit(await res.json(), `réponse ${q || '(défaut)'}`);
    }
    const r = await (await mod.GET(requete('?periode=7j'))).json();
    assert.equal(r.mode, 'tous');
    assert.equal(r.conservation_jours, 7);
    assert.equal(r.total, 2);
    assert.deepEqual(r.paniers.map(p => p.etape), ['ouvert', 'converti']);
    assert.ok(r.paniers.every(p => /^Panier n° \d+ du \d\d\/\d\d$/.test(p.libelle)));
    assert.ok(r.paniers.every(p => /^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/.test(p.cree_le) && /:00\.000Z$/.test(p.derniere_activite)), 'heures présentes, à la minute');
    // Colonnes demandées à la base : ni identifiant, ni base de consentement, ni numéro d'envoi.
    const lecture = appels.find(a => a.table === 'paniers_operationnels');
    for (const c of ['panier_id', 'base', 'seq', 'paiement_le', '*']) assert.ok(!lecture.selection.split(/,\s*/).includes(c), `colonne lue : ${c}`);
    assert.deepEqual(lecture.filtres.find(f => f[0] === 'in'), ['in', 'base', ['accord', 'sans_accord']]);
    assert.deepEqual(lecture.ordre, ['cree_le', { ascending: false }]);
    const produits = appels.find(a => a.table === 'products');
    assert.equal(produits.selection, 'id, name_fr, image_url');
    for (const a of appels.filter(x => x.table)) {
      assert.ok(['paniers_operationnels', 'products'].includes(a.table), `aucune autre table lue (ni commandes, ni clients, ni événements) : ${a.table}`);
    }
    assert.deepEqual(appels.filter(a => a.rpc).map(a => a.rpc).filter((v, i, t) => t.indexOf(v) === i), ['paniers_op_conservation_v1']);
    // Paramètres hors liste : valeurs par défaut.
    const d = await (await mod.GET(requete('?periode=30j&etape=tout&limite=99999'))).json();
    assert.equal(d.periode, 'aujourdhui');
    assert.equal(d.etape, 'tous');
  } finally {
    if (avant === undefined) delete process.env.PANIERS_OP_MODE; else process.env.PANIERS_OP_MODE = avant;
  }
});

test('route : mode « accord » → base accord seulement ; voie fermée → rien lu ; migration absente → signalée', async () => {
  const avant = process.env.PANIERS_OP_MODE;
  try {
    process.env.PANIERS_OP_MODE = 'accord';
    let { mod, appels } = route(DONNEES());
    let r = await (await mod.GET(requete())).json();
    assert.equal(r.mode, 'accord');
    assert.deepEqual(appels.find(a => a.table === 'paniers_operationnels').filtres.find(f => f[0] === 'in'), ['in', 'base', ['accord']]);
    delete process.env.PANIERS_OP_MODE;
    ({ mod, appels } = route(DONNEES()));
    r = await (await mod.GET(requete())).json();
    assert.equal(r.mode, 'off');
    assert.deepEqual(r.paniers, []);
    assert.ok(!appels.some(a => a.table === 'paniers_operationnels'), 'voie fermée : rien lu');
    process.env.PANIERS_OP_MODE = 'tous';
    ({ mod } = route(DONNEES(), { erreurRpc: { code: 'PGRST202', message: 'Could not find the function' } }));
    r = await (await mod.GET(requete())).json();
    assert.equal(r.conservation_jours, null);
    assert.match(r.erreurs.join(' '), /20261208200000_paniers_en_cours/);
  } finally {
    if (avant === undefined) delete process.env.PANIERS_OP_MODE; else process.env.PANIERS_OP_MODE = avant;
  }
});

test('écrans existants inchangés : Paniers Live et Statistiques paniers ne lisent que « ouvert » et « paiement »', () => {
  for (const f of ['src/app/api/admin/paniers-live/route.ts', 'src/app/api/admin/paniers/route.ts']) {
    const src = fs.readFileSync(path.join(racine, f), 'utf8');
    assert.match(src, /from\('paniers_operationnels'\)[\s\S]{0,400}\.in\('statut', \['ouvert', 'paiement'\]\)/, f);
  }
});

test('contrôle n° 4 : drapeaux 8 et 9 coupés ; ni e-mail, ni relance, ni commande dans les nouveaux fichiers', () => {
  const { DRAPEAUX } = chargerTs('src/lib/conversion/drapeaux.ts');
  const parCode = Object.fromEntries((DRAPEAUX || []).map(d => [d.code, d]));
  assert.equal(parCode.enregistrement_panier?.n, 8);
  assert.equal(parCode.enregistrement_panier?.decision, 'no_go');
  assert.equal(parCode.reprise_relances?.n, 9);
  assert.equal(parCode.reprise_relances?.decision, 'no_go');
  for (const f of ['src/lib/paniers-en-cours.ts', 'src/app/api/admin/paniers-en-cours/route.ts', 'src/app/admin/paniers-en-cours/page.tsx']) {
    const src = fs.readFileSync(path.join(racine, f), 'utf8');
    for (const interdit of [/mailer|resend|sendMail|envoyerEmail|email-/i, /relance|reprise/i, /from\('orders'\)|order_number|customer/,
      /CONVERSION_CART_(REGISTRATION|RECOVERY)|COMMERCIAL_RECOVERY/, /\.(insert|update|upsert|delete)\(/, /\bcsv\b|download|télécharg|xlsx/i]) {
      assert.ok(!interdit.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), `${f} : ${interdit}`);
    }
  }
});
