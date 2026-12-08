// Paniers : mesure exemptée (v3), compteurs v2 des pages en cache, lecture admin à quatre niveaux.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

function transpile(file) {
  return ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

// Module pur de src/lib (aucune dépendance), chargé tel quel.
function libPure(nom) {
  const exports = {};
  vm.runInNewContext(transpile(path.join(root, 'src', 'lib', `${nom}.ts`)), { exports, Date, Math, Number, String }, { filename: nom });
  return exports;
}
const PRIX = libPure('product-price');
const BOUTIQUE = {
  BOUTIQUE_DEFAUT: 'sc',
  codeBoutique: (b) => (/^[a-z]{2,8}$/.test(String(b ?? '').trim().toLowerCase()) ? String(b).trim().toLowerCase() : 'sc'),
};

function loadRoute(relativePath, { modules = {}, env = {}, DateSimulee = Date } = {}) {
  const filename = path.join(root, 'src', 'app', 'api', relativePath, 'route.ts');
  const exports = {};
  const tous = { '@/lib/boutique': BOUTIQUE, '@/lib/product-price': PRIX, ...modules };
  vm.runInNewContext(transpile(filename), {
    exports,
    require(name) {
      if (name === 'next/server') return { NextResponse: Object.assign(Response, { json: Response.json }) };
      if (!Object.hasOwn(tous, name)) throw new Error(`Dépendance non simulée : ${name}`);
      return tous[name];
    },
    fetch: () => { throw new Error('Réseau interdit dans ce test'); },
    process: { env },
    URL, URLSearchParams, Date: DateSimulee, Promise,
    console: { error() {} },
  }, { filename });
  return exports;
}

/** Date dont now() est figé (le reste se comporte comme Date). */
function dateFigee(iso) {
  const t = Date.parse(iso);
  return class extends Date { static now() { return t; } };
}

const U1 = 'e1010000-0000-4000-8000-000000000001';
const U2 = 'e1010000-0000-4000-8000-000000000002';
const U3 = 'e1010000-0000-4000-8000-000000000003';
const MID = '5c0ffee0-1234-4abc-8def-0123456789ab';

function routeEcriture({ produits = [], catalogueKo = false, DateSimulee, env = {} } = {}) {
  const appels = [];
  const lectures = [];
  const from = (table) => {
    const etat = { table, filtres: [] };
    lectures.push(etat);
    const chaine = {
      select: (c) => { etat.colonnes = c; return chaine; },
      in: (c, v) => { etat.filtres.push(['in', c, v]); return chaine; },
      eq: (c, v) => { etat.filtres.push(['eq', c, v]); return chaine; },
      then: (ok, ko) => Promise.resolve(catalogueKo ? { data: null, error: { message: 'panne' } }
        : { data: produits.filter(p => etat.filtres.find(f => f[0] === 'in')[2].includes(p.id)), error: null }).then(ok, ko),
    };
    return chaine;
  };
  const rpc = async (nom, args) => { appels.push({ nom, args: JSON.parse(JSON.stringify(args)) }); return { error: null }; };
  const { POST } = loadRoute('paniers/live', { modules: { '@/lib/supabase': { supabaseAdmin: { rpc, from } } }, DateSimulee, env });
  const envoyer = (corps, origine = 'https://www.swedishcravings.fr') => POST(new Request('http://127.0.0.1/api/paniers/live', {
    method: 'POST', headers: { 'Content-Type': 'text/plain', ...(origine ? { origin: origine } : {}) },
    body: typeof corps === 'string' ? corps : JSON.stringify(corps),
  }));
  return { appels, lectures, envoyer };
}

test('Mesure v3 : quantités seules reçues, prix relus au catalogue avec remises', async () => {
  const { appels, lectures, envoyer } = routeEcriture({ produits: [
    { id: U1, price: 4.9, discount_type: null, categories: { discount_type: 'percent', discount_value: 10, discount_start: null, discount_end: null } },
    { id: U2, price: 10, discount_type: 'fixed', discount_value: 2, discount_start: null, discount_end: null, categories: null },
  ] });
  const r = await envoyer({ v: 3, mesure: { mid: MID.toUpperCase(), action: 'etat', lignes: {
    [U1]: 2, [U2]: 500, [U3]: 1, 'id invalide': 1, p4: 0,
  } }, prix: { [U1]: 0.01 } });
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(appels.length, 1);
  assert.equal(appels[0].nom, 'paniers_mesurer_v1');
  assert.deepEqual(appels[0].args, {
    p_boutique: 'sc', p_mid: MID, p_action: 'etat',
    // U1 : −10 % de la catégorie ; U2 : −2 € sur la fiche, quantité plafonnée à 99 ; U3 absent du catalogue : ignoré.
    p_lignes: { [U1]: { q: 2, p: 4.41 }, [U2]: { q: 99, p: 8 } },
  });
  const cat = lectures.find(l => l.table === 'products');
  assert.deepEqual(cat.filtres.filter(f => f[0] === 'eq'), [['eq', 'is_active', true], ['eq', 'boutique_id', 'sc']]);
});

test('Mesure v3 : paiement, payé, effacer ; identifiant non aléatoire refusé', async () => {
  const { appels, envoyer } = routeEcriture({ produits: [{ id: U1, price: 3, categories: null }] });
  await envoyer({ v: 3, mesure: { mid: MID, action: 'paiement', lignes: { [U1]: 1 } } });
  await envoyer({ v: 3, mesure: { mid: MID, action: 'paye', lignes: { [U1]: 5 } } });
  await envoyer({ v: 3, mesure: { mid: MID, action: 'effacer' } });
  await envoyer({ v: 3, mesure: { mid: 'abcdefgh-1234', action: 'etat', lignes: { [U1]: 1 } } });
  await envoyer({ v: 3, mesure: { mid: '5c0ffee0-1234-1abc-8def-0123456789ab', action: 'etat' } });
  await envoyer({ v: 3, mesure: { mid: MID, action: 'supprimer_tout' } });
  assert.deepEqual(appels.map(a => [a.args.p_action, a.args.p_lignes]), [
    ['paiement', { [U1]: { q: 1, p: 3 } }], ['paye', {}], ['effacer', {}],
  ]);
});

test('Mesure v3 : une panne du catalogue n’écrit rien et ne remonte pas', async () => {
  const { appels, envoyer } = routeEcriture({ catalogueKo: true });
  const r = await envoyer({ v: 3, mesure: { mid: MID, action: 'etat', lignes: { [U1]: 1 } } });
  assert.equal(r.status, 200);
  assert.equal(appels.length, 0);
});

test('Mesure v3 et détail sous accord : deux voies séparées, le détail ne compte rien', async () => {
  const { appels, envoyer } = routeEcriture({ produits: [{ id: U1, price: 3, categories: null }] });
  await envoyer({ v: 3, mesure: { mid: MID, action: 'etat', lignes: { [U1]: 1 } } });
  await envoyer({ v: 3, panier: { sid: 'abcdefgh-1234', items: [{ id: U1, qty: 1, name: 'Kex', price: 3 }] } });
  assert.deepEqual(appels.map(a => a.nom), ['paniers_mesurer_v1', 'paniers_enregistrer_v1']);
  const detail = appels.find(a => a.nom === 'paniers_enregistrer_v1').args;
  assert.equal(detail.p_demarres, 0);
  assert.deepEqual(detail.p_lignes, []);
  // Aucun identifiant de mesure dans le détail, aucun sid dans la mesure.
  assert.ok(!JSON.stringify(detail).includes(MID));
  assert.ok(!JSON.stringify(appels.find(a => a.nom === 'paniers_mesurer_v1').args).includes('abcdefgh-1234'));
});

test('Mesure et détail dans le même corps : forgé (la vitrine ne le fait jamais), rien n’est écrit', async () => {
  const { appels, envoyer } = routeEcriture({ produits: [{ id: U1, price: 3, categories: null }] });
  await envoyer({ v: 3, mesure: { mid: MID, action: 'etat', lignes: { [U1]: 1 } },
    panier: { sid: 'abcdefgh-1234', items: [{ id: U1, qty: 1, name: 'Kex', price: 3 }] } });
  assert.equal(appels.length, 0);
});

test('Plus de 200 articles par envoi : ignoré, en v3 comme en v2', async () => {
  const ids = Array.from({ length: 3 }, (_, i) => `e1010000-0000-4000-8000-00000000001${i}`);
  const { appels, envoyer } = routeEcriture({ produits: ids.map(id => ({ id, price: 1, categories: null })) });
  await envoyer({ v: 3, mesure: { mid: MID, action: 'etat', lignes: Object.fromEntries(ids.map(id => [id, 99])) } }); // 297
  await envoyer({ v: 2, evenements: { demarre: true, lignes: ids.map(id => ({ id, ajouts: 99 })) } }); // 297
  assert.equal(appels.length, 0);
  // À la limite (200 tout juste), l'envoi passe.
  await envoyer({ v: 3, mesure: { mid: MID, action: 'etat', lignes: { [ids[0]]: 99, [ids[1]]: 99, [ids[2]]: 2 } } });
  assert.equal(appels.length, 1);
});

test('Pages en cache (v2) : comptées jusqu’au 23 décembre seulement', async () => {
  const corps = { v: 2, evenements: { demarre: true, lignes: [{ id: U1, ajouts: 1 }] } };
  const avant = routeEcriture({ DateSimulee: dateFigee('2026-12-23T23:59:00+01:00') });
  await avant.envoyer(corps);
  assert.equal(avant.appels.length, 1);
  const apres = routeEcriture({ DateSimulee: dateFigee('2026-12-24T00:00:00+01:00') });
  await apres.envoyer(corps);
  assert.equal(apres.appels.length, 0);
});

test('Pages en cache (v2) : compteurs sans valeur vers les nouvelles tables', async () => {
  const { appels, envoyer } = routeEcriture({ DateSimulee: dateFigee('2026-12-10T12:00:00+01:00') });
  await envoyer({ v: 2, evenements: { demarre: true, lignes: [{ id: U1, ajouts: 2 }, { id: U2, ajouts: 500, retraits: -3 }, { id: 'x y', ajouts: 1 }] } });
  assert.deepEqual(appels, [{ nom: 'paniers_mesure_compteurs_v1', args: {
    p_boutique: 'sc', p_demarres: 1, p_lignes: [{ id: U1, ajouts: 2, retraits: 0 }, { id: U2, ajouts: 99, retraits: 0 }],
  } }]);
});

test('Hors vitrine, sans version connue ou trop gros : rien n’est écrit', async () => {
  const { appels, envoyer } = routeEcriture({ produits: [{ id: U1, price: 3, categories: null }] });
  const corps = { v: 3, mesure: { mid: MID, action: 'etat', lignes: { [U1]: 1 } } };
  await envoyer(corps, 'https://evil.example');
  await envoyer(corps, null);
  await envoyer({ ...corps, v: 4 });
  await envoyer({ ...corps, bourrage: 'x'.repeat(21_000) });
  assert.equal(appels.length, 0);
});

// ─── Voie opérationnelle (paniers en direct) ────────────────────

const PID = '0b0b0b0b-1234-4abc-8def-0123456789ab';

test('Voie op fermée (PANIERS_OP_MODE absent) : aucun prix lu, la base efface ce panier s’il existe', async () => {
  const { appels, lectures, envoyer } = routeEcriture({ produits: [{ id: U1, price: 3, categories: null }] });
  await envoyer({ v: 3, op: { pid: PID, base: 'accord', action: 'etat', lignes: { [U1]: 2 } } });
  assert.deepEqual(appels, [{ nom: 'paniers_op_enregistrer_v1', args: {
    p_boutique: 'sc', p_panier: PID, p_base: 'accord', p_action: 'etat', p_lignes: {}, p_bases: [], p_seq: null } }]);
  assert.ok(!lectures.some(l => l.table === 'products'));
});

test('Mode « accord » : panier sous accord gardé au prix du catalogue ; sans accord refusé sans lecture du catalogue', async () => {
  const { appels, lectures, envoyer } = routeEcriture({ env: { PANIERS_OP_MODE: 'accord' },
    produits: [{ id: U1, price: 4.9, discount_type: null, categories: { discount_type: 'percent', discount_value: 10 } }] });
  await envoyer({ v: 3, op: { pid: PID.toUpperCase(), base: 'accord', action: 'paiement', lignes: { [U1]: 2, 'x y': 1 }, prix: { [U1]: 0.01 }, seq: 7 } });
  assert.deepEqual(appels[0].args, { p_boutique: 'sc', p_panier: PID, p_base: 'accord', p_action: 'paiement',
    p_lignes: { [U1]: { q: 2, p: 4.41 } }, p_bases: ['accord'], p_seq: 7 });
  const lus = lectures.filter(l => l.table === 'products').length;
  await envoyer({ v: 3, op: { pid: PID, base: 'sans_accord', action: 'etat', lignes: { [U1]: 1 } } });
  assert.deepEqual(appels[1].args.p_lignes, {});
  assert.deepEqual(appels[1].args.p_bases, ['accord']);
  assert.equal(lectures.filter(l => l.table === 'products').length, lus, 'base refusée : catalogue non lu');
});

test('Mode « tous » : panier sans accord gardé ; payé et effacé partent sans lignes', async () => {
  const { appels, envoyer } = routeEcriture({ env: { PANIERS_OP_MODE: ' Tous ' }, produits: [{ id: U1, price: 3, categories: null }] });
  await envoyer({ v: 3, op: { pid: PID, base: 'sans_accord', action: 'etat', lignes: { [U1]: 1 } } });
  await envoyer({ v: 3, op: { pid: PID, action: 'paye', lignes: { [U1]: 1 } } });
  await envoyer({ v: 3, op: { pid: PID, action: 'effacer' } });
  assert.deepEqual(appels.map(a => [a.args.p_base, a.args.p_action, a.args.p_lignes, a.args.p_bases]), [
    ['sans_accord', 'etat', { [U1]: { q: 1, p: 3 } }, ['accord', 'sans_accord']],
    [null, 'paye', {}, ['accord', 'sans_accord']],
    [null, 'effacer', {}, ['accord', 'sans_accord']],
  ]);
});

test('Voie op : jamais avec une autre voie dans le même corps ; identifiant non aléatoire, action inconnue ou trop d’articles refusés', async () => {
  const { appels, envoyer } = routeEcriture({ env: { PANIERS_OP_MODE: 'tous' }, produits: [{ id: U1, price: 3, categories: null }] });
  const op = { pid: PID, base: 'accord', action: 'etat', lignes: { [U1]: 1 } };
  await envoyer({ v: 3, op, mesure: { mid: MID, action: 'etat', lignes: { [U1]: 1 } } });
  await envoyer({ v: 3, op, panier: { sid: 'abcdefgh-1234', items: [{ id: U1, qty: 1 }] } });
  await envoyer({ v: 3, op: { ...op, pid: MID.replace('-4abc', '-1abc') } });
  await envoyer({ v: 3, op: { ...op, pid: 'abcdefgh-1234' } });
  await envoyer({ v: 3, op: { ...op, action: 'supprimer_tout' } });
  await envoyer({ v: 3, op: { ...op, lignes: { [U1]: 99, [U2]: 99, [U3]: 3 } } });
  await envoyer({ v: 2, op });
  assert.equal(appels.length, 0);
});

test('Voie op : numéro d’envoi transmis s’il est un entier de 1 à 2³¹ − 1, sinon absent (l’état reste appliqué)', async () => {
  const { appels, envoyer } = routeEcriture({ env: { PANIERS_OP_MODE: 'accord' }, produits: [{ id: U1, price: 3, categories: null }] });
  for (const seq of [1, 2_147_483_647, 0, -1, 1.5, '3', 2_147_483_648, null]) {
    await envoyer({ v: 3, op: { pid: PID, base: 'accord', action: 'etat', lignes: { [U1]: 1 }, seq } });
  }
  assert.deepEqual(appels.map(a => a.args.p_seq), [1, 2_147_483_647, null, null, null, null, null, null]);
});

test('Voie op : articles tous sortis du catalogue actif (rupture masquée) = rien d’écrit, pas un vidage (R1 Supply 8/12)', async () => {
  // U1 est actif, U2 et U3 ne le sont plus (masquer_ruptures les passe is_active = false).
  const { appels, envoyer } = routeEcriture({ env: { PANIERS_OP_MODE: 'accord' }, produits: [{ id: U1, price: 3, categories: null }] });
  await envoyer({ v: 3, op: { pid: PID, base: 'accord', action: 'etat', lignes: { [U2]: 1, [U3]: 2 }, seq: 2 } });
  await envoyer({ v: 3, op: { pid: PID, base: 'accord', action: 'paiement', lignes: { [U2]: 1 }, seq: 3 } });
  assert.equal(appels.length, 0, 'aucun appel : la base garderait sinon le panier « vide » pour de bon');
  // Panier mêlé : seul l'article actif part.
  await envoyer({ v: 3, op: { pid: PID, base: 'accord', action: 'etat', lignes: { [U1]: 1, [U2]: 1 }, seq: 4 } });
  // Vrai vidage (la vitrine envoie des lignes vides) : il part, la base classe « vide ».
  await envoyer({ v: 3, op: { pid: PID, base: 'accord', action: 'etat', lignes: {}, seq: 5 } });
  assert.deepEqual(appels.map(a => [a.args.p_action, a.args.p_lignes, a.args.p_seq]), [
    ['etat', { [U1]: { q: 1, p: 3 } }, 4],
    ['etat', {}, 5],
  ]);
});

// ─── Lecture admin ──────────────────────────────────────────────

function routeAdmin({ rpc = {}, tables = {}, erreurs = {}, auth = true, env = {} } = {}) {
  const lectures = [];
  const appels = [];
  const from = (table) => {
    const etat = { table, filtres: [] };
    lectures.push(etat);
    const fin = () => Promise.resolve(erreurs[table] ? { data: null, error: { message: erreurs[table] } } : { data: tables[table] || [], error: null });
    const chaine = {
      select: (c) => { etat.colonnes = c; return chaine; },
      eq: (c, v) => { etat.filtres.push(['eq', c, v]); return chaine; },
      gte: (c, v) => { etat.filtres.push(['gte', c, v]); return chaine; },
      gt: (c, v) => { etat.filtres.push(['gt', c, v]); return chaine; },
      neq: (c, v) => { etat.filtres.push(['neq', c, v]); return chaine; },
      in: (c, v) => { etat.filtres.push(['in', c, v]); return chaine; },
      order: () => chaine, limit: () => chaine,
      then: (ok, ko) => fin().then(ok, ko),
      delete: () => assert.fail('la lecture ne supprime rien'),
      update: () => assert.fail('la lecture ne modifie rien'),
    };
    return chaine;
  };
  const rpcFn = async (nom, args) => {
    appels.push({ nom, args });
    return erreurs[nom] ? { data: null, error: { message: erreurs[nom] } } : { data: rpc[nom] ?? null, error: null };
  };
  const { GET } = loadRoute('admin/paniers', {
    modules: { '@/lib/supabase': { supabaseAdmin: { from, rpc: rpcFn } }, '@/lib/auth': { requireAuth: async () => auth } },
    env,
  });
  return { GET, lectures, appels };
}

const RESUME = { actifs: 2, actifs_valeur: '31.40', actifs_articles: 5, actifs_au_paiement: 1, en_sommeil: 4,
  en_sommeil_valeur: 80, en_sommeil_au_paiement: 2, tranches: { moins_20: null, '20_40': 4 },
  produits: [{ id: U2, quantite: 3, paniers: 3 }, { id: U1, quantite: 6, paniers: 4 }] };
const PERIODE = { demarres: 9, ajouts: 20, retraits: 3, valeur_ajoutee: 88.5, valeur_retiree: 9, au_paiement: 4,
  payes: 2, valeur_payee: 41, vides: 1, abandonnes: 1, valeur_abandonnee: 12, masque: false, seuil: 3,
  produits_ajoutes: [{ produit_id: U1, ajouts: 12, valeur_ajoutee: 50 }], produits_retires: [{ produit_id: U2, retraits: 3, valeur_retiree: 9 }],
  serie: [{ t: '2026-12-07T01', demarres: 9, ajouts: 20, au_paiement: 4, payes: 2, abandonnes: 1 }] };

test('Admin : quatre niveaux, totaux de la base, noms de produits, commandes en chiffres seulement', async () => {
  const { GET, lectures, appels } = routeAdmin({
    rpc: { paniers_mesure_resume_v1: RESUME, paniers_mesure_periode_v1: PERIODE },
    tables: {
      paniers_commandes_jour_v1: [
        { jour: '2026-12-06', canal: 'web', paiements_commences: 1, payes: 1, abandonnes: 0, en_attente: 0, valeur_commencee: '20.00', valeur_payee: '20.00' },
        { jour: '2026-12-06', canal: 'unknown', paiements_commences: 2, payes: 1, abandonnes: 1, en_attente: 0, valeur_commencee: '40.00', valeur_payee: '21.00' },
        { jour: '2026-12-07', canal: 'unknown', paiements_commences: 1, payes: 0, abandonnes: 0, en_attente: 1, valeur_commencee: '20.00', valeur_payee: '0' },
      ],
      live_carts: [{ sid: 'abcdefgh-1', statut: 'en_cours', total: '7.00', nb: 2, items: [] }],
      products: [{ id: U1, name_fr: 'Kex', image_url: null }, { id: U2, name_fr: 'Daim', image_url: '/media/daim.webp' }],
    },
  });
  const d = await (await GET(new Request('http://127.0.0.1/api/admin/paniers?h=24'))).json();
  assert.equal(d.seuil, 3);
  assert.equal(d.maintenant.actifs_valeur, 31.4);
  assert.deepEqual(d.maintenant.produits.map(p => [p.nom, p.quantite]), [['Kex', 6], ['Daim', 3]]);
  assert.ok(d.maintenant.produits.every(p => !('quantite_active' in p)));
  assert.equal(d.maintenant.tranches.moins_20, null);
  assert.equal(d.periode.produits_ajoutes[0].nom, 'Kex');
  assert.equal(d.periode.produits_retires[0].nom, 'Daim');
  // Payés vus sur la page de confirmation : nommés comme tels, pas comme des commandes.
  assert.equal(d.periode.payes_confirmation, 2);
  assert.equal(d.periode.valeur_payee_confirmation, 41);
  assert.equal(d.periode.payes, undefined);
  // Sous 30 jours, les abandons (comptés à 30 jours) ne sont pas donnés.
  assert.equal(d.periode.abandonnes, null);
  assert.equal(d.periode.valeur_abandonnee, null);
  assert.equal(d.commandes.paiements_commences, 4);
  assert.equal(d.commandes.valeur_payee, 41);
  assert.equal(d.commandes.web_rattachees, 1);
  assert.equal(d.commandes.non_payees, undefined);
  assert.equal(d.paniers[0].total, 7);
  // Série horaire jusqu'à 48 h, boutique par défaut, caisse exclue, aucune commande lue ici.
  assert.equal(appels.find(a => a.nom === 'paniers_mesure_periode_v1').args.p_par_heure, true);
  assert.equal(appels.find(a => a.nom === 'paniers_mesure_resume_v1').args.p_boutique, 'sc');
  assert.ok(!lectures.some(l => l.table === 'orders'), 'aucune lecture de orders sur cet écran');
  const vue = lectures.find(l => l.table === 'paniers_commandes_jour_v1');
  assert.ok(vue.filtres.some(f => f[0] === 'neq' && f[1] === 'canal' && f[2] === 'market'));
  assert.ok(vue.filtres.some(f => f[0] === 'eq' && f[1] === 'boutique_id' && f[2] === 'sc'));
  assert.ok(!/order_id/.test(lectures.find(l => l.table === 'live_carts').colonnes));
});

test('Admin : valeurs masquées par la base sous 3 paniers restent nulles (jamais 0)', async () => {
  const { GET } = routeAdmin({
    rpc: {
      paniers_mesure_resume_v1: { actifs: 2, actifs_valeur: null, actifs_articles: null, actifs_au_paiement: null, en_sommeil: 0,
        en_sommeil_valeur: null, en_sommeil_au_paiement: null, tranches: {}, produits: [] },
      paniers_mesure_periode_v1: { demarres: 2, ajouts: 3, retraits: 0, valeur_ajoutee: null, valeur_retiree: null, au_paiement: 1,
        payes: 1, valeur_payee: null, vides: 0, abandonnes: 0, valeur_abandonnee: null, masque: true,
        produits_ajoutes: null, produits_retires: null,
        serie: [{ t: '2026-12-07T03', demarres: 1, ajouts: null, au_paiement: null, payes: null, abandonnes: null }] },
    },
  });
  const d = await (await GET(new Request('http://127.0.0.1/api/admin/paniers?h=720'))).json();
  assert.equal(d.maintenant.actifs, 2);
  for (const cle of ['actifs_valeur', 'actifs_articles', 'actifs_au_paiement', 'en_sommeil_valeur', 'en_sommeil_au_paiement']) {
    assert.equal(d.maintenant[cle], null, cle);
  }
  assert.equal(d.periode.masque, true);
  assert.equal(d.periode.valeur_ajoutee, null);
  assert.equal(d.periode.valeur_payee_confirmation, null);
  assert.equal(d.periode.produits_ajoutes, null);
  assert.equal(d.periode.produits_retires, null);
  // Point de série d'un seul panier : son détail reste nul, jamais 0.
  assert.deepEqual(d.periode.serie, [{ t: '2026-12-07T03', demarres: 1, ajouts: null, au_paiement: null, payes: null }]);
  // 30 jours : les abandons sont donnés (0 ici), leur valeur reste masquée.
  assert.equal(d.periode.abandonnes, 0);
  assert.equal(d.periode.valeur_abandonnee, null);
});

test('Admin : période de 24 h à 90 jours, détail sous accord à 7 jours, série par jour au-delà de 48 h', async () => {
  const { GET, lectures, appels } = routeAdmin({ rpc: { paniers_mesure_resume_v1: {}, paniers_mesure_periode_v1: {} } });
  const d = await (await GET(new Request('http://127.0.0.1/api/admin/paniers?h=99999'))).json();
  assert.equal(d.heures, 2160);
  assert.equal(appels.find(a => a.nom === 'paniers_mesure_periode_v1').args.p_par_heure, false);
  const detail = lectures.find(l => l.table === 'live_carts').filtres.find(f => f[0] === 'gte')[2];
  assert.ok(Date.now() - Date.parse(detail) <= 168 * 3600_000 + 5000);
  // Moins de 24 h n'est pas proposé : 2 h deviendrait un rapprochement trop fin.
  const court = routeAdmin({ rpc: { paniers_mesure_resume_v1: {}, paniers_mesure_periode_v1: {} } });
  const c = await (await court.GET(new Request('http://127.0.0.1/api/admin/paniers?h=2'))).json();
  assert.equal(c.heures, 24);
  const depuis = court.appels.find(a => a.nom === 'paniers_mesure_periode_v1').args.p_depuis;
  assert.ok(Date.now() - Date.parse(depuis) >= 24 * 3600_000 - 5000);
});

test('Admin : autre boutique sans détail sous accord ; migration absente signalée ; accès refusé sans session', async () => {
  const autre = routeAdmin({ rpc: { paniers_mesure_resume_v1: {}, paniers_mesure_periode_v1: {} } });
  const d = await (await autre.GET(new Request('http://127.0.0.1/api/admin/paniers?boutique=se'))).json();
  assert.deepEqual(d.paniers, []);
  assert.ok(!autre.lectures.some(l => l.table === 'live_carts'));
  assert.equal(autre.appels[0].args.p_boutique, 'se');

  const sans = routeAdmin({ erreurs: { paniers_mesure_resume_v1: 'function does not exist' } });
  const m = await (await sans.GET(new Request('http://127.0.0.1/api/admin/paniers'))).json();
  assert.match(m.migration, /20261207010000_paniers_mesure/);

  const refus = routeAdmin({ auth: false });
  assert.equal((await refus.GET(new Request('http://127.0.0.1/api/admin/paniers'))).status, 401);
});

const OP = {
  panier_id: PID, base: 'accord', lignes: { [U2]: { q: 1, p: 8 }, [U1]: { q: 2, p: 4.41 } }, nb: 3, valeur: '16.82',
  statut: 'paiement', cree_le: '2026-12-07T09:00:00Z', modifie_le: '2026-12-07T09:20:00Z', paiement_le: '2026-12-07T09:20:00Z',
  mouvements: [{ t: '2026-12-07T09:00:00Z', p: U1, d: 3 }, { t: '2026-12-07T09:05:00Z', p: U1, d: -1 }, { t: '2026-12-07T09:06:00Z', p: U2, d: 1 }],
};

test('Admin, paniers en direct : voie fermée = rien lu dans la table opérationnelle ; l’ancien détail sous accord reste montré', async () => {
  const { GET, lectures } = routeAdmin({ rpc: { paniers_mesure_resume_v1: {}, paniers_mesure_periode_v1: {} }, tables: {
    live_carts: [{ sid: 'abcdefgh-1', statut: 'en_cours', total: '7.00', nb: 2, created_at: '2026-12-07T08:00:00Z', updated_at: '2026-12-07T08:30:00Z',
      items: [{ id: U1, qty: 2, name: 'Kex', price: 3.5, photo: '/media/kex.webp' }] }],
    paniers_operationnels: [OP],
  } });
  const d = await (await GET(new Request('http://127.0.0.1/api/admin/paniers'))).json();
  assert.ok(!lectures.some(l => l.table === 'paniers_operationnels'));
  assert.equal(d.direct.mode, 'off');
  assert.equal(d.direct.migration, null);
  assert.deepEqual(d.direct.paniers, [{ ref: 'abcdef', source: 'accord_v1', base: 'accord',
    lignes: [{ id: U1, nom: 'Kex', photo: '/media/kex.webp', q: 2, p: 3.5 }], nb: 2, valeur: 7, statut: 'ouvert',
    cree_le: '2026-12-07T08:00:00Z', modifie_le: '2026-12-07T08:30:00Z', paiement_le: null, mouvements: null }]);
  // Sans page, langue ni appareil dans la nouvelle présentation.
  assert.ok(!/page_type|lang|mobile/.test(JSON.stringify(d.direct)));
});

test('Admin, paniers en direct : mode « accord » ; bases filtrées, 7 jours, noms et photos, mouvements, ordre par modification', async () => {
  const { GET, lectures } = routeAdmin({ env: { PANIERS_OP_MODE: 'accord' }, rpc: {
    paniers_mesure_resume_v1: {}, paniers_mesure_periode_v1: {},
    paniers_mesure_imports_v1: [{ import_id: 'x', debut: '2026-11-30T10:00:00Z', fin: '2026-12-06T19:00:00Z', totaux: { demarres: 52, jours: 7 }, lignes: [1] }],
  }, tables: {
    live_carts: [{ sid: 'ancien-1', statut: 'paye', total: '5', nb: 1, created_at: '2026-12-06T08:00:00Z', updated_at: '2026-12-06T08:30:00Z', items: [] }],
    paniers_operationnels: [OP],
    products: [{ id: U1, name_fr: 'Kex', image_url: null }, { id: U2, name_fr: 'Daim', image_url: '/media/daim.webp' }],
  } });
  const d = await (await GET(new Request('http://127.0.0.1/api/admin/paniers?h=720'))).json();
  const op = lectures.find(l => l.table === 'paniers_operationnels');
  assert.ok(op.filtres.some(f => f[0] === 'in' && f[1] === 'base' && JSON.stringify(f[2]) === '["accord"]'));
  assert.ok(op.filtres.some(f => f[0] === 'eq' && f[1] === 'boutique_id' && f[2] === 'sc'));
  const depuis = op.filtres.find(f => f[0] === 'gte')[2];
  assert.ok(Math.abs(Date.now() - Date.parse(depuis) - 168 * 3600_000) < 5000, '7 jours, quelle que soit la période des statistiques');
  assert.ok(!/ip|agent|page|lang|mobile|order|email/.test(op.colonnes));
  assert.equal(d.direct.mode, 'accord');
  assert.deepEqual(d.direct.paniers.map(p => [p.source, p.statut]), [['operationnel', 'paiement'], ['accord_v1', 'paye']]);
  const p = d.direct.paniers[0];
  assert.equal(p.ref, PID.slice(0, 6));
  assert.ok(!JSON.stringify(d).includes(PID), 'l’identifiant complet ne sort pas');
  assert.deepEqual(p.lignes, [{ id: U2, nom: 'Daim', photo: '/media/daim.webp', q: 1, p: 8 }, { id: U1, nom: 'Kex', photo: null, q: 2, p: 4.41 }]);
  assert.equal(p.valeur, 16.82);
  assert.deepEqual(p.mouvements.map(m => [m.nom, m.d]), [['Kex', 3], ['Kex', -1], ['Daim', 1]]);
  assert.deepEqual(d.historique, [{ debut: '2026-11-30T10:00:00Z', fin: '2026-12-06T19:00:00Z', demarres: 52, jours: 7 }]);
});

test('Admin, paniers en direct : table absente signalée sans casser l’écran ; autre boutique jamais lue', async () => {
  const absente = routeAdmin({ env: { PANIERS_OP_MODE: 'tous' }, rpc: { paniers_mesure_resume_v1: { actifs: 1 }, paniers_mesure_periode_v1: {} },
    erreurs: { paniers_operationnels: 'relation does not exist' } });
  const d = await (await absente.GET(new Request('http://127.0.0.1/api/admin/paniers'))).json();
  assert.equal(d.direct.migration, '20261207050000_paniers_operationnels');
  assert.equal(d.direct.mode, 'tous');
  assert.equal(d.maintenant.actifs, 1);
  const autre = routeAdmin({ env: { PANIERS_OP_MODE: 'tous' }, rpc: { paniers_mesure_resume_v1: {}, paniers_mesure_periode_v1: {} } });
  const e = await (await autre.GET(new Request('http://127.0.0.1/api/admin/paniers?boutique=se'))).json();
  assert.ok(!autre.lectures.some(l => l.table === 'paniers_operationnels' || l.table === 'live_carts'));
  assert.equal(e.direct.mode, 'off');
});
