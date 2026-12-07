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
  // La voie v2 n'utilise ni les prix ni d'autre boutique (voir paniers-mesure.test.cjs pour v3).
  const tous = {
    '@/lib/boutique': { BOUTIQUE_DEFAUT: 'sc' },
    '@/lib/product-price': { effectiveUnitPrice: () => assert.fail('prix inutile en v2'), resolveDiscount: () => ({}) },
    ...modules,
  };
  vm.runInNewContext(code, {
    exports,
    require(name) {
      if (name === 'next/server') return { NextResponse: Object.assign(Response, { json: Response.json }) };
      if (!Object.hasOwn(tous, name)) throw new Error(`Dépendance non simulée : ${name}`);
      return tous[name];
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
  // Depuis la mesure du 7 décembre : les compteurs v2 vont aux tables par boutique.
  assert.equal(appels[0].nom, 'paniers_mesure_compteurs_v1');
  assert.deepEqual(JSON.parse(JSON.stringify(appels[0].args)), {
    p_boutique: 'sc',
    p_demarres: 1,
    p_lignes: [{ id: 'p1', ajouts: 2, retraits: 0 }, { id: 'p2', ajouts: 99, retraits: 0 }],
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

// Lecture admin : voir tests/paniers-mesure.test.cjs (quatre niveaux depuis le 7 décembre).
