const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { createElement } = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');

const root = path.join(__dirname, '..', 'src');
const extensions = ['.ts', '.tsx'];
const compileBefore = extensions.map((extension) => require.extensions[extension]);
const originalLoad = Module._load;

const compiler = (module, filename) => {
  const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    fileName: filename,
  }).outputText;
  module._compile(js, filename);
};
for (const extension of extensions) require.extensions[extension] = compiler;
Module._load = function (name, parent, isMain) {
  if (name.startsWith('@/')) return originalLoad.call(this, path.join(root, name.slice(2)), parent, isMain);
  return originalLoad.call(this, name, parent, isMain);
};

const { default: SyntheseConversion, SyntheseConversionVue, urlSyntheseConversion } = require('../src/app/admin/paniers/SyntheseConversion.tsx');
const { default: PaniersEnCours } = require('../src/app/admin/paniers/page.tsx');
const { lirePeriodeSynthese, synthetiserCommandes } = require('../src/lib/conversion/synthese-commandes.ts');
const { synthetiserCohortePaniers } = require('../src/lib/conversion/cohorte-paniers.ts');
Module._load = originalLoad;
extensions.forEach((extension, index) => {
  if (compileBefore[index]) require.extensions[extension] = compileBefore[index];
  else delete require.extensions[extension];
});

const maintenant = new Date('2026-12-06T23:15:00Z');
const commande = {
  status: 'paid',
  currency: 'EUR',
  notes: null,
  snipcart_token: 'fixture-historique',
  total: '12.02',
  refunded_amount: '0',
  montant_regle_devise: '12.02',
  stripe_fee_eur: null,
  fx_source: 'stripe',
  stripe_balance_tx: 'fixture-provenance',
};

test('les trois fenêtres suivent les journées complètes de Paris et le contrat de lecture', () => {
  for (const [jours, from] of [[7, '2026-11-30'], [30, '2026-11-07'], [90, '2026-09-08']]) {
    const url = new URL(urlSyntheseConversion(jours, maintenant), 'http://127.0.0.1');
    assert.equal(url.pathname, '/api/admin/conversion-intelligence');
    const periode = lirePeriodeSynthese(url.searchParams, maintenant);
    assert.equal(periode.from, from);
    assert.equal(periode.to, '2026-12-07');
    assert.equal(periode.toExclusive, true);
  }
});

test('la synthèse conserve les canaux, les devises et la couverture de chaque montant', () => {
  const periode = lirePeriodeSynthese(new URLSearchParams(), maintenant);
  const data = {
    periode, ...synthetiserCommandes([
      { ...commande, snipcart_token: null, conversion_attempt_id: 'fixture-tentative' },
      { ...commande, total: '8.00', stripe_balance_tx: null },
      { ...commande, currency: 'SEK', total: '149.00', fx_source: null },
      { ...commande, currency: null, snipcart_token: null },
    ]),
  };
  const html = renderToStaticMarkup(createElement(SyntheseConversionVue, { data }));
  assert.match(html, /du 7 nov\. 2026 au 7 déc\. 2026, date de fin exclue, heure de Paris/);
  assert.match(html, /<h3>Web<\/h3>/);
  assert.match(html, /Rattachées à une tentative<\/dt><dd>1<\/dd>/);
  assert.match(html, /<h3>Marché<\/h3>/);
  assert.match(html, /<h3>Canal inconnu<\/h3>/);
  assert.match(html, /Payées sans devise renseignée<\/dt><dd>1<\/dd>/);
  assert.match(html, /<h4>EUR<\/h4>/);
  assert.match(html, /<h4>SEK<\/h4>/);
  assert.match(html, /Total TTC enregistré<\/dt><dd>20,02 €/);
  assert.match(html, /Total TTC enregistré<\/dt><dd>149,00/);
  assert.match(html, /Remboursements enregistrés<\/dt><dd>0,00 €/);
  assert.match(html, /Captures Stripe attestées<\/dt><dd>12,02 €<br\/><small>1 sur 2 documentés/);
  assert.match(html, /Captures Stripe attestées<\/dt><dd><small>Non documenté/);
  assert.match(html, /Conversion des paniers historiques et contribution indisponibles/);
  assert.doesNotMatch(html, /fixture-|href=|%|marge|chiffre d’affaires/i);
});

test('une période vide affiche des compteurs nuls sans fabriquer de montants', () => {
  const data = { periode: lirePeriodeSynthese(new URLSearchParams(), maintenant), ...synthetiserCommandes([]) };
  const html = renderToStaticMarkup(createElement(SyntheseConversionVue, { data }));
  assert.equal((html.match(/<dt>Commandes<\/dt><dd>0<\/dd>/g) ?? []).length, 3);
  assert.doesNotMatch(html, /0,00|Total TTC enregistré|Captures Stripe attestées/);
});

test('le panneau rend la cohorte opérationnelle et signale une moyenne non documentée', () => {
  const cohorte = synthetiserCohortePaniers([
    { cart_id: 'registre-interne', cart_created_at: '2026-10-01T10:00:00Z' },
    { cart_id: 'orphelin-interne', cart_created_at: null },
  ], maintenant);
  const data = { periode: lirePeriodeSynthese(new URLSearchParams(), maintenant), ...synthetiserCommandes([]), cohorte, isTest: true };
  const html = renderToStaticMarkup(createElement(SyntheseConversionVue, { data }));
  assert.match(html, /Cohorte des paniers créés/);
  assert.match(html, /Paniers enregistrés<\/dt><dd>1<\/dd>/);
  assert.match(html, /Contribution par panier observé<\/dt><dd>Indisponible<\/dd>/);
  assert.match(html, /Identifiants de panier avec tentative et sans création enregistrée<\/dt><dd>1<\/dd>/);
  assert.match(html, /Données de recette/);
  assert.doesNotMatch(html, /registre-interne|orphelin-interne|0,00/);
});

test('la page de paniers conserve le direct et ajoute un panneau indépendant', () => {
  const html = renderToStaticMarkup(createElement(PaniersEnCours));
  // Écran à quatre niveaux depuis la mesure du 7 décembre (tests/paniers-mesure.test.cjs).
  assert.match(html, /Paniers en direct/);
  assert.match(html, /Valeur des paniers actifs/);
  assert.match(html, /class="pc-list"/);
  assert.match(html, /Synthèse des commandes/);
  assert.match(html, /aria-label="Période de la synthèse"/);
  assert.match(html, /aria-pressed="true">30 jours/);
  assert.match(html, /role="status">Chargement de la synthèse/);
});

test('le style du panneau sort tel quel au rendu serveur (pas d’écart à l’hydratation)', () => {
  const html = renderToStaticMarkup(createElement(SyntheseConversion));
  const style = html.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(style, 'style du panneau présent');
  assert.match(style[1], /\.pc-synthese dl > div/);
  assert.doesNotMatch(style[1], /&gt;|&amp;|&lt;/);
});
