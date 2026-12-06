const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

const compileBefore = require.extensions['.ts'];
require.extensions['.ts'] = (module, filename) => {
  const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  }).outputText;
  module._compile(js, filename);
};
const {
  creerJetonReprise, empreinteJetonReprise, verifierJetonReprise, assainirPanierReprise,
} = require('../src/lib/conversion/reprise-panier.ts');
const { lireDemandeDevis } = require('../src/lib/conversion/devis-public.ts');
if (compileBefore) require.extensions['.ts'] = compileBefore;
else delete require.extensions['.ts'];

const maintenant = new Date('2026-12-06T15:00:00Z');
const jour = 86_400_000;
const payant = { id: 'B8F8C861-1058-4EC3-A1E8-79A1FE39F7E7', quantity: 2, variant: 'Petit sachet' };
const cadeau = { id: '123', gift: true, offer_id: 'b1389ae1-9af0-46c5-8929-b633226780d9' };

test('jeton opaque aléatoire et empreinte distincte à stocker', () => {
  const a = creerJetonReprise(maintenant, jour);
  const b = creerJetonReprise(maintenant, jour);
  assert.match(a.jeton, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(a.jeton, 'base64url').length, 32);
  assert.notEqual(a.jeton, b.jeton);
  assert.notEqual(a.aStocker.empreinte, b.aStocker.empreinte);
  assert.equal(empreinteJetonReprise(a.jeton), a.aStocker.empreinte);
  assert.equal(a.aStocker.expirationMs - a.aStocker.emissionMs, jour);
  assert.deepEqual(Object.keys(a.aStocker).sort(), ['emissionMs', 'empreinte', 'expirationMs']);
  assert.ok(!JSON.stringify(a.aStocker).includes(a.jeton));
  assert.equal(verifierJetonReprise(a.jeton, b.aStocker, maintenant), false);
});

test('contrôle de l’émission, de l’expiration exacte et de la révocation', () => {
  const { jeton, aStocker } = creerJetonReprise(maintenant, jour);
  assert.equal(verifierJetonReprise(jeton, aStocker, new Date(aStocker.emissionMs - 1)), false);
  assert.equal(verifierJetonReprise(jeton, aStocker, maintenant), true);
  assert.equal(verifierJetonReprise(jeton, aStocker, new Date(aStocker.expirationMs - 1)), true);
  assert.equal(verifierJetonReprise(jeton, aStocker, new Date(aStocker.expirationMs)), false);
  assert.equal(verifierJetonReprise(jeton, aStocker, new Date('invalid')), false);
  assert.equal(verifierJetonReprise(jeton, { ...aStocker, revoque: true }, maintenant), false);
  assert.equal(verifierJetonReprise(jeton, { ...aStocker, expirationMs: aStocker.emissionMs + 31 * jour }, maintenant), false);
  assert.equal(verifierJetonReprise(jeton, { ...aStocker, empreinte: 'emp-valeur-invalide' }, maintenant), false);
  assert.equal(verifierJetonReprise(jeton, null, maintenant), false);
});

test('les durées et jetons mal formés sont refusés avant recherche', () => {
  for (const duree of [0, -1, 0.1, 30 * jour + 1, NaN, Infinity]) assert.equal(creerJetonReprise(maintenant, duree), null);
  assert.ok(creerJetonReprise(maintenant, 30 * jour));
  const { jeton } = creerJetonReprise(maintenant, jour);
  for (const brut of [null, '', jeton + '=', jeton + '\n', jeton.slice(0, -1) + '/', jeton.slice(0, -1) + 'B']) {
    assert.equal(empreinteJetonReprise(brut), null);
  }
});

test('reprise limitée aux articles payants, à la variante, au mode et au pays revalidés', () => {
  const brut = { items: [payant, cadeau, { id: 45, quantity: 1 }], delivery_mode: 'mondial_relay', country: 'fr',
    promo_code: 'OFFRE-FICTIVE', revision: 42 };
  const panier = assainirPanierReprise(brut);
  assert.deepEqual(panier, {
    items: [{ id: payant.id.toLowerCase(), quantity: 2, variant: 'Petit sachet' }, { id: '45', quantity: 1, variant: null }],
    delivery_mode: 'mondial_relay',
    country: 'FR',
  });
  assert.ok(lireDemandeDevis(panier));
  assert.equal(brut.items.length, 3);
  assert.deepEqual(assainirPanierReprise({ items: [payant] }), {
    items: [{ id: payant.id.toLowerCase(), quantity: 2, variant: 'Petit sachet' }], delivery_mode: null, country: null,
  });
});

test('aucun état local imposé ni coordonnée ne traversent le contrat partagé du devis', () => {
  for (const demande of [
    { items: [cadeau] },
    { items: [payant], delivery_mode: 'autre' },
    { items: [payant], country: 'France' },
    { items: [payant], customer_email: 'inutilise@example.test' },
    { items: [payant], relay_point_id: '123' },
    { items: [{ ...payant, price: 0.01 }] },
    { items: [{ ...payant, quantity: 1000 }] },
    { items: Array.from({ length: 101 }, () => payant) },
  ]) {
    assert.equal(assainirPanierReprise(demande), null);
  }
});
