const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { createElement } = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');

/* CV2 : registre des drapeaux du Conversion Engine, en lecture seule.
   Environnements fictifs uniquement ; aucune variable réelle n'est lue. */

const src = path.join(__dirname, '..', 'src');
const doublures = {};
const compileBefore = ['.ts', '.tsx'].map((e) => require.extensions[e]);
const originalLoad = Module._load;
const compiler = (module, filename) => {
  const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    fileName: filename,
  }).outputText;
  module._compile(js, filename);
};
for (const e of ['.ts', '.tsx']) require.extensions[e] = compiler;
Module._load = function (name, parent, isMain) {
  if (Object.prototype.hasOwnProperty.call(doublures, name)) return doublures[name];
  if (name.startsWith('@/')) return originalLoad.call(this, path.join(src, name.slice(2)), parent, isMain);
  return originalLoad.call(this, name, parent, isMain);
};
test.after(() => {
  Module._load = originalLoad;
  ['.ts', '.tsx'].forEach((e, i) => { require.extensions[e] = compileBefore[i]; });
});

const { DRAPEAUX, etatDrapeaux } = require('../src/lib/conversion/drapeaux.ts');
const par = (r, code) => r.drapeaux.find((d) => d.code === code);

function fichiersSource(dossier, out = []) {
  for (const e of fs.readdirSync(dossier, { withFileTypes: true })) {
    const p = path.join(dossier, e.name);
    if (e.isDirectory()) fichiersSource(p, out);
    else if (/\.tsx?$/.test(e.name) && !p.endsWith(path.join('conversion', 'drapeaux.ts'))) out.push(p);
  }
  return out;
}
const sources = fichiersSource(src).map((f) => ({ f, texte: fs.readFileSync(f, 'utf8') }));

test('registre aligné sur le code : chaque variable CONVERSION_* lue par le code y figure', () => {
  const lues = new Set();
  for (const { texte } of sources) for (const m of texte.matchAll(/process\.env\.(CONVERSION_[A-Z0-9_]+)/g)) lues.add(m[1]);
  const registre = new Set(DRAPEAUX.flatMap((d) => d.cles.map((c) => c.nom)));
  const absentes = [...lues].filter((n) => !registre.has(n));
  assert.deepEqual(absentes, [], 'variables lues par le code mais absentes du registre');
  const fantomes = [...registre].filter((n) => !lues.has(n));
  assert.deepEqual(fantomes, [], 'variables du registre que le code ne lit pas');
});

test('registre aligné sur le code : la valeur d’activation est celle que le code compare', () => {
  for (const d of DRAPEAUX) for (const c of d.cles.filter((x) => x.role === 'activation')) {
    for (const v of c.valeurs) {
      const direct = new RegExp(`process\\.env\\.${c.nom}\\s*[!=]==\\s*'${v}'`);
      const viaMode = new RegExp(`=\\s*process\\.env\\.${c.nom};[\\s\\S]{0,400}?[!=]==\\s*'${v}'`);
      assert.ok(sources.some(({ texte }) => direct.test(texte) || viaMode.test(texte)), `${c.nom} : comparaison à '${v}' introuvable`);
    }
  }
});

test('environnement vide : tout est coupé, rien à signaler', () => {
  const r = etatDrapeaux({});
  assert.equal(r.environnement, 'local');
  assert.equal(r.production, false);
  assert.equal(r.drapeaux.length, 13);
  assert.deepEqual(r.drapeaux.map((d) => d.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.equal(par(r, 'paniers_conformes').statut, 'sans_drapeau');
  assert.equal(par(r, 'achat_direct').statut, 'vitrine');
  for (const d of r.drapeaux.filter((x) => x.cles.length)) assert.equal(d.statut, 'coupee', d.code);
  assert.equal(r.drapeaux.reduce((n, d) => n + d.alertes.length, 0), 0);
});

test('aucune valeur ne sort : seulement des booléens', () => {
  const env = {
    VERCEL_ENV: 'production',
    CONVERSION_ORDER_VIEW_SECRET: 'VALEUR-SECRETE-1-' + 'x'.repeat(40),
    CONVERSION_GROWTH_READ_TOKEN: 'VALEUR-SECRETE-2-' + 'y'.repeat(40),
    CONVERSION_CATALOGUE_OFFRES: '{"VALEUR-SECRETE-3":1}',
    CONVERSION_CART_ALLOWED_ORIGIN: 'https://VALEUR-SECRETE-4.invalid',
    CONVERSION_CHECKOUT_ATTEMPTS: 'VALEUR-SECRETE-5',
  };
  const json = JSON.stringify(etatDrapeaux(env));
  for (const v of Object.values(env).filter((x) => x !== 'production')) assert.ok(!json.includes(v), 'valeur exposée');
  assert.ok(!json.includes('VALEUR-SECRETE'));
  for (const d of etatDrapeaux(env).drapeaux) for (const c of d.cles) {
    assert.deepEqual(Object.keys(c).sort(), (c.role === 'activation' ? ['conforme', 'enRecette', 'nom', 'present', 'role'] : ['conforme', 'nom', 'present', 'role']));
    assert.equal(typeof c.present, 'boolean');
    assert.equal(typeof c.conforme, 'boolean');
  }
});

test('activation complète, incomplète, et décision NO-GO signalée', () => {
  const secret = 's'.repeat(32);
  let r = etatDrapeaux({ CONVERSION_CHECKOUT_ATTEMPTS: '1' });
  assert.equal(par(r, 'tentatives_checkout').statut, 'partielle');
  assert.ok(par(r, 'tentatives_checkout').alertes.some((a) => a.includes('NO-GO')));
  r = etatDrapeaux({ CONVERSION_CHECKOUT_ATTEMPTS: '1', CONVERSION_ORDER_VIEW_SECRET: secret });
  assert.equal(par(r, 'tentatives_checkout').statut, 'active', 'REQUIRE_ATTEMPT ne compte pas pour dire « active »');
  r = etatDrapeaux({ CONVERSION_CHECKOUT_ATTEMPTS: '1', CONVERSION_ORDER_VIEW_SECRET: 'court' });
  assert.equal(par(r, 'tentatives_checkout').statut, 'partielle');
  assert.ok(par(r, 'tentatives_checkout').alertes.some((a) => a.includes('trop courte')));
  r = etatDrapeaux({ CONVERSION_CHECKOUT_ATTEMPTS: 'true' });
  assert.equal(par(r, 'tentatives_checkout').statut, 'coupee', 'valeur non reconnue = coupé');
  assert.ok(par(r, 'tentatives_checkout').alertes.some((a) => a.includes('sans valeur d’activation reconnue')));
  r = etatDrapeaux({ CONVERSION_CHECKOUT_REQUIRE_ATTEMPT: '1' });
  assert.ok(par(r, 'tentatives_checkout').alertes.some((a) => a.includes('tous les paiements')));
  r = etatDrapeaux({ CONVERSION_GROWTH_READ_TOKEN: secret });
  assert.equal(par(r, 'lecture_growth').statut, 'active');
  assert.deepEqual(par(r, 'lecture_growth').alertes, [], 'GO : pas d’alerte');
  r = etatDrapeaux({ CONVERSION_CATALOGUE_OFFRES: '{pas du json' });
  assert.equal(par(r, 'offres').statut, 'partielle');
  assert.ok(par(r, 'offres').alertes.some((a) => a.includes('JSON')));
  r = etatDrapeaux({ CONVERSION_AFFECTATION_CLE: 'k' });
  assert.equal(par(r, 'offres').statut, 'coupee', 'sans catalogue, pas d’offre');
});

test('recette et mode test : signalés en production seulement', () => {
  const local = etatDrapeaux({ CONVERSION_RECIPE_MODE: '1', CONVERSION_CART_RECOVERY_MODE: 'test' });
  assert.deepEqual(par(local, 'recette').alertes, []);
  assert.equal(par(local, 'reprise_relances').statut, 'coupee');
  assert.ok(!par(local, 'reprise_relances').alertes.some((a) => a.includes('mode test')));
  const prod = etatDrapeaux({ VERCEL_ENV: 'production', CONVERSION_RECIPE_MODE: '1', CONVERSION_CART_RECOVERY_MODE: 'test' });
  assert.ok(par(prod, 'recette').alertes[0].includes('CONVERSION_RECIPE_MODE'));
  assert.ok(par(prod, 'reprise_relances').alertes.some((a) => a.includes('mode test en production')));
});

test('route : 401 sans session admin, booléens avec', async () => {
  let admin = null;
  doublures['@/lib/auth'] = { requireAuth: async () => admin };
  // Base simulée vide : aucun interrupteur, journal vide.
  const vide = { select: () => vide, eq: () => vide, order: () => vide, limit: () => vide, then: (ok, ko) => Promise.resolve({ data: [], error: null }).then(ok, ko) };
  doublures['@/lib/supabase'] = { supabaseAdmin: { from: () => vide } };
  doublures['@/lib/boutique'] = { BOUTIQUE_DEFAUT: 'sc' };
  const { GET } = require('../src/app/api/admin/conversion-drapeaux/route.ts');
  const req = new Request('https://back.invalid/api/admin/conversion-drapeaux');
  let res = await GET(req);
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  admin = { id: 'admin-fictif' };
  res = await GET(req);
  assert.equal(res.status, 200);
  const corps = await res.json();
  assert.equal(corps.drapeaux.length, 13);
  assert.equal(typeof corps.lu_le, 'string');
  assert.equal(corps.interrupteurs.length, 11, 'un interrupteur par fonction, sans « recette » ni les paniers conformes déjà en service');
  assert.ok(!corps.interrupteurs.some((i) => i.code === 'paniers_conformes'));
  assert.ok(corps.interrupteurs.every((i) => i.actif === false && i.effective === false), 'table vide : tout éteint');
  assert.deepEqual(corps.journal, []);
});

test('écran : statut, décision et présence, jamais de valeur', () => {
  const { DrapeauxConversionVue } = require('../src/app/admin/conversion-drapeaux/DrapeauxConversion.tsx');
  const data = { ...etatDrapeaux({ CONVERSION_GROWTH_READ_TOKEN: 'VALEUR-ECRAN-' + 'z'.repeat(40) }), lu_le: '2026-12-06T22:00:00.000Z' };
  const html = renderToStaticMarkup(createElement(DrapeauxConversionVue, { data }));
  assert.ok(!html.includes('VALEUR-ECRAN'));
  assert.ok(html.includes('Allumée'));
  assert.ok(html.includes('NO-GO'));
  assert.ok(html.includes('GO sous conditions'));
  assert.ok(html.includes('Interdit en production'));
  assert.ok(html.includes('conversionDirectPurchase'));
  assert.ok(html.includes('CONVERSION_GROWTH_READ_TOKEN</code> (clé) : présente'));
});
