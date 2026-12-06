// Paniers en cours, version conforme : écriture publique et lecture admin.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

function loadRoute(relativePath, { modules = {}, env = {} } = {}) {
  const filename = path.join(root, 'src', 'app', 'api', relativePath, 'route.ts');
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, {
    exports,
    require(name) {
      if (name === 'next/server') return { NextResponse: Object.assign(Response, { json: Response.json }) };
      if (!Object.hasOwn(modules, name)) throw new Error(`Dépendance non simulée : ${name}`);
      return modules[name];
    },
    fetch: () => { throw new Error('Réseau interdit dans ce test'); },
    process: { env },
    URL,
    URLSearchParams,
    console: { error() {} },
  }, { filename });
  return exports;
}

function routeEcriture(env = {}) {
  const appels = [];
  const { POST, OPTIONS } = loadRoute('paniers/live', {
    env,
    modules: { '@/lib/supabase': { supabaseAdmin: { rpc: async (nom, args) => { appels.push({ nom, args }); return { error: null }; } } } },
  });
  const envoyer = (corps, origine = 'https://www.swedishcravings.fr') => POST(new Request('http://127.0.0.1/api/paniers/live', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(origine ? { origin: origine } : {}) },
    body: typeof corps === 'string' ? corps : JSON.stringify(corps),
  }));
  return { appels, envoyer, OPTIONS };
}

test('Paniers : compteurs anonymes nettoyés, sans détail', async () => {
  const { appels, envoyer } = routeEcriture();
  const r = await envoyer({ v: 2, evenements: { demarre: true, lignes: [
    { id: 'p1', ajouts: 2 }, { id: 'p2', ajouts: 500, retraits: -3 }, { id: 'id invalide', ajouts: 1 }, { id: 'p3', ajouts: 0 },
  ] } });
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(appels.length, 1);
  assert.equal(appels[0].nom, 'paniers_enregistrer_v1');
  assert.deepEqual(JSON.parse(JSON.stringify(appels[0].args)), {
    p_demarres: 1,
    p_lignes: [{ id: 'p1', ajouts: 2, retraits: 0 }, { id: 'p2', ajouts: 99, retraits: 0 }],
    p_panier: null,
  });
});

test('Paniers : détail nettoyé, total recalculé, chemin de page refusé', async () => {
  const { appels, envoyer } = routeEcriture();
  await envoyer({ v: 2, panier: {
    sid: 'abcdefgh-1234', statut: 'paiement', page_type: '/produit/kex', lang: 'de', mobile: 'oui', page: '/produit/kex',
    items: [{ id: 'p1', qty: 2, name: 'Kex', price: 3.5, photo: 'javascript:alert(1)' }, { id: 'p2', qty: 0, price: 9 }],
    email: 'client@example.invalid',
  } });
  const p = JSON.parse(JSON.stringify(appels[0].args.p_panier));
  assert.deepEqual(p, {
    sid: 'abcdefgh-1234', items: [{ id: 'p1', qty: 2, name: 'Kex', price: 3.5, photo: null }],
    nb: 2, total: 7, page_type: null, lang: null, mobile: null, statut: 'paiement',
  });
});

test('Paniers : panier vidé ou accord retiré → effacement ; statut seul accepté', async () => {
  const { appels, envoyer } = routeEcriture();
  await envoyer({ v: 2, panier: { sid: 'abcdefgh-1234', items: [] } });
  await envoyer({ v: 2, panier: { sid: 'abcdefgh-1234', effacer: true, items: [{ id: 'p1', qty: 1 }] } });
  await envoyer({ v: 2, panier: { sid: 'abcdefgh-1234', statut: 'paye' } });
  await envoyer({ v: 2, panier: { sid: 'abcdefgh-1234', statut: 'livre' } });
  await envoyer({ v: 2, panier: { sid: 'court', items: [{ id: 'p1', qty: 1 }] } });
  assert.deepEqual(JSON.parse(JSON.stringify(appels.map(a => a.args.p_panier))), [
    { sid: 'abcdefgh-1234', effacer: true }, { sid: 'abcdefgh-1234', effacer: true }, { sid: 'abcdefgh-1234', statut: 'paye' },
  ]);
});

test('Paniers : rien n’est écrit hors vitrine autorisée, sans version 2 ou si trop gros', async () => {
  const { appels, envoyer } = routeEcriture({ CONVERSION_CART_ALLOWED_ORIGIN: 'https://sc-recette-vitrine.vercel.app' });
  const corps = { v: 2, evenements: { demarre: true } };
  await envoyer(corps, 'https://evil.example');
  await envoyer(corps, null);
  await envoyer({ evenements: { demarre: true } });
  await envoyer('{ pas du json');
  await envoyer({ v: 2, evenements: { demarre: true }, bourrage: 'x'.repeat(21_000) });
  assert.equal(appels.length, 0);
  await envoyer(corps, 'https://sc-recette-vitrine.vercel.app');
  await envoyer(corps, 'https://swedishcravings.fr');
  assert.equal(appels.length, 2);
});

test('Paniers : CORS limité à l’origine de la vitrine', async () => {
  const { OPTIONS } = routeEcriture();
  const ok = OPTIONS(new Request('http://127.0.0.1/api/paniers/live', { headers: { origin: 'https://www.swedishcravings.fr' } }));
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://www.swedishcravings.fr');
  const ko = OPTIONS(new Request('http://127.0.0.1/api/paniers/live', { headers: { origin: 'https://evil.example' } }));
  assert.notEqual(ko.headers.get('access-control-allow-origin'), 'https://evil.example');
});

test('Paniers : une panne de base ne remonte pas à la vitrine', async () => {
  const { POST } = loadRoute('paniers/live', {
    modules: { '@/lib/supabase': { supabaseAdmin: { rpc: async () => { throw new Error('base indisponible'); } } } },
  });
  const r = await POST(new Request('http://127.0.0.1/api/paniers/live', {
    method: 'POST', headers: { origin: 'https://www.swedishcravings.fr' }, body: JSON.stringify({ v: 2, evenements: { demarre: true } }),
  }));
  assert.equal(r.status, 200);
});

function routeAdmin(donnees, { erreur = null, auth = true } = {}) {
  const lectures = [];
  const from = (table) => {
    const etat = { table, filtres: [] };
    lectures.push(etat);
    const fin = async () => (erreur && table !== 'products' ? { data: null, error: { message: erreur } } : { data: donnees[table] || [], error: null });
    const chaine = {
      select: (c) => { etat.colonnes = c; return chaine; },
      gte: (c, v) => { etat.filtres.push(['gte', c, v]); return chaine; },
      gt: () => chaine, order: () => chaine, limit: fin, in: fin,
      delete: () => assert.fail('la lecture ne supprime rien'),
    };
    return chaine;
  };
  const { GET } = loadRoute('admin/paniers', {
    modules: { '@/lib/supabase': { supabaseAdmin: { from } }, '@/lib/auth': { requireAuth: async () => auth } },
  });
  return { GET, lectures };
}

test('Admin paniers : agrégats sommés, produits en tête nommés, détail sans commande', async () => {
  const u1 = 'e1010000-0000-4000-8000-000000000001';
  const u2 = 'e1010000-0000-4000-8000-000000000002';
  const { GET, lectures } = routeAdmin({
    live_carts: [{ sid: 'abcdefgh-1', statut: 'en_cours', total: '7.00', page_type: 'produit' }],
    paniers_agregats: [
      { produit_id: '', ajouts: 0, retraits: 0, demarres: 3 }, { produit_id: '', ajouts: 0, retraits: 0, demarres: 2 },
      { produit_id: u1, ajouts: 4, retraits: 1, demarres: 0 }, { produit_id: u2, ajouts: 6, retraits: 0, demarres: 0 },
      { produit_id: u1, ajouts: 3, retraits: 0, demarres: 0 },
    ],
    products: [{ id: u1, name_fr: 'Kex', image_url: null }, { id: u2, name_fr: 'Daim', image_url: '/media/daim.webp' }],
  });
  const r = await GET(new Request('http://127.0.0.1/api/admin/paniers?h=500'));
  const d = await r.json();
  assert.equal(d.agregats.demarres, 5);
  assert.equal(d.agregats.ajouts, 13);
  assert.equal(d.agregats.retraits, 1);
  assert.deepEqual(d.agregats.produits.map(p => [p.nom, p.ajouts]), [['Kex', 7], ['Daim', 6]]);
  assert.equal(d.paniers[0].total, 7);
  assert.equal(d.paniers[0].commande, undefined);
  // h borné à 168 : la fenêtre ne dépasse jamais 7 jours.
  const depuis = lectures.find(l => l.table === 'live_carts').filtres[0][2];
  assert.ok(Date.now() - Date.parse(depuis) <= 168 * 3600_000 + 5000);
  assert.ok(!/order_id|page,|\bpage\b(?!_)/.test(lectures.find(l => l.table === 'live_carts').colonnes));
});

test('Admin paniers : migration absente signalée, accès refusé sans session', async () => {
  const { GET } = routeAdmin({}, { erreur: 'column live_carts.statut does not exist' });
  const d = await (await GET(new Request('http://127.0.0.1/api/admin/paniers'))).json();
  assert.equal(d.migration, '20261206190000_paniers_conformes');
  const refus = routeAdmin({}, { auth: false });
  assert.equal((await refus.GET(new Request('http://127.0.0.1/api/admin/paniers'))).status, 401);
});
