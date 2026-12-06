const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const root = path.join(__dirname, '..', 'src');
const compileBefore = require.extensions['.ts'];
const originalLoad = Module._load;

const pid = '12345678-1234-1234-1234-123456789012';
let reads = [];
let missing = false;
let indisponible = false;

const stock = async () => indisponible ? [{ index: 0, id: pid, demande: 1, max: 0 }] : [];
const fakeSupabase = {
  from(table) {
    reads.push(table);
    const query = {
      select(fields) {
        assert.doesNotMatch(fields, /cost_price|owner_email|^\*$/);
        // Le booléen single_use_per_customer n'est pas une donnée client.
        return query;
      },
      eq() { return query; },
      in() { return Promise.resolve({ data: missing ? [] : [produit] }); },
      maybeSingle() { return Promise.resolve({ data: null, error: null }); },
    };
    return query;
  },
};

const produit = {
  id: pid, price: '7.90', frais: true, pickup_only: false, sort_order: 11,
  product_variants: [{ label: 'Grand format', price: '12.90' }],
  discount_type: 'percent', discount_value: 10,
};

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText;
  module._compile(js, filename);
};
Module._load = function (name, parent, isMain) {
  if (name === '@/lib/supabase') return { supabaseAdmin: fakeSupabase };
  if (name === '@/lib/boutique') return {
    BOUTIQUE_DEFAUT: 'sc',
    boutiqueDeRequete: () => 'sc',
    boutiqueStricte: () => { throw new Error('French-default quote looked up a different shop'); },
    configBoutique: async () => ({ free_shipping_threshold: 29 }),
  };
  if (name === '@/lib/panier-dispo') return { verifierPanier: stock };
  if (name.startsWith('@/')) return originalLoad.call(this, path.join(root, name.slice(2)), parent, isMain);
  return originalLoad.call(this, name, parent, isMain);
};

const { calculerTotauxDevis, tariferLigneDevis } = require('../src/lib/conversion/devis.ts');
const { composerDevisPublic, lireDemandeDevis } = require('../src/lib/conversion/devis-public.ts');
const { OPTIONS, POST } = require('../src/app/api/panier/devis/route.ts');
Module._load = originalLoad;
if (compileBefore) require.extensions['.ts'] = compileBefore;
else delete require.extensions['.ts'];

const at = new Date('2026-12-06T11:00:00Z');
const calc = (options = {}) => calculerTotauxDevis({
  mode: 'mondial_relay', pays: 'FR', subtotalMinor: 2499, discountMinor: 0, devise: 'EUR',
  fiche: null, configurationLivraison: null, frais: false, retraitSeulement: false, at, ...options,
});
const quoteFor = (options = {}, promotion = null) => composerDevisPublic({
  demande: lireDemandeDevis({ items: [{ id: pid, quantity: 1 }], ...options }),
  lignes: [tariferLigneDevis(produit, { id: pid, quantity: 1 }, 'EUR', at)],
  boutique: 'sc', devise: 'EUR', fiche: null, configurationLivraison: null, promotion, at,
});
const promocode = (type, options = {}) => ({ is_active: true, type, value: 10, ...options });

test('le franco compare des unités mineures, avant les remises panier et après les remises article', () => {
  const unCentimeAvant = calc({ subtotalMinor: 2899 }).devis;
  assert.equal(unCentimeAvant.shippingMinor, 490);
  assert.equal(unCentimeAvant.manqueFrancoMinor, 1);
  const aSeuil = calc({ subtotalMinor: 2900, discountMinor: 425 }).devis;
  assert.equal(aSeuil.shippingMinor, 0);
  assert.equal(aSeuil.totalMinor, 2475);
  assert.equal(calc({ subtotalMinor: 2901 }).devis.portBaseOffert, true);

  const articles = [7.95, 10.95, 10.1].map((price) =>
    tariferLigneDevis({ id: pid, price }, { id: pid, quantity: 1 }, 'EUR', at));
  assert.equal(articles.reduce((total, ligne) => total + ligne.totalMinor, 0), 2900);
});

test('les articles frais paient le supplément même au franco ou avec un code port offert', () => {
  const frais = { mode: 'domicile_frais', frais: true };
  const court = calc({ ...frais, subtotalMinor: 711 }).devis;
  assert.equal(court.portBaseMinor, 490);
  assert.equal(court.supplementFraisMinor, 699);
  assert.equal(court.totalMinor, 1900);
  assert.equal(calc({ ...frais, codePortOffert: true, subtotalMinor: 711 }).devis.shippingMinor, 699);
  assert.equal(calc({ ...frais, subtotalMinor: 2900 }).devis.shippingMinor, 699);
  assert.equal(calc({ ...frais, mode: 'pickup', pays: 'SE' }).devis.shippingMinor, 0);
  assert.equal(calc({ ...frais, pays: 'SE' }).code, 'COUNTRY_NOT_SERVED');
  assert.equal(calc({ ...frais, mode: 'mondial_relay' }).code, 'FRESH_HOME_ONLY');
  assert.equal(calc({ mode: 'domicile_frais' }).code, 'FRESH_DELIVERY_ONLY');
  assert.equal(calc({ ...frais, retraitSeulement: true }).code, 'PICKUP_ONLY');
});

test('France, relais UE, pays hors barème, autres devises et boutiques non configurées', () => {
  assert.equal(calc({ pays: 'SE', subtotalMinor: 4999 }).devis.shippingMinor, 990);
  assert.equal(calc({ pays: 'SE', subtotalMinor: 5000 }).devis.shippingMinor, 0);
  assert.equal(calc({ pays: 'CH' }).code, 'COUNTRY_NOT_SERVED');
  assert.equal(calc({ mode: 'delivery', pays: 'SE' }).code, 'COUNTRY_NOT_SERVED');
  assert.equal(calc({ mode: 'delivery', pays: 'MC' }).devis.shippingMinor, 490);
  assert.equal(calc({ mode: 'pickup', fiche: { retrait_sur_place: false } }).code, 'PICKUP_UNAVAILABLE');
  assert.equal(calc({ fiche: { livraison_pays: ['SE'], livraison_cout: null } }).code, 'SHIPPING_NOT_CONFIGURED');
  const sek = calc({ devise: 'SEK', pays: 'SE', fiche: { livraison_pays: ['SE'], livraison_cout: '79', livraison_franco: '399' } }).devis;
  assert.equal(sek.shippingMinor, 7900);
  assert.equal(sek.seuilFrancoMinor, 39900);
  const jpy = calc({ devise: 'JPY', pays: 'JP', fiche: { livraison_pays: ['JP'], livraison_cout: 800, livraison_franco: 5000 } }).devis;
  assert.equal(jpy.shippingMinor, 800);
  assert.equal(jpy.seuilFrancoMinor, 5000);
});

test('opérations au jour de Paris et seuil incohérent refusé', () => {
  const configurationLivraison = {
    ship_promo_active: true, ship_promo_from: '2026-12-06', ship_promo_until: '2026-12-06',
    ship_promo_threshold: 20,
  };
  assert.equal(calc({ configurationLivraison, at: new Date('2026-12-05T22:59:59Z') }).devis.shippingMinor, 490);
  assert.equal(calc({ configurationLivraison, at: new Date('2026-12-05T23:00:00Z') }).devis.shippingMinor, 0);
  assert.equal(calc({ configurationLivraison, pays: 'DE' }).devis.shippingMinor, 990);
  assert.equal(calc({ configurationLivraison, at: new Date('2026-12-06T23:00:00Z') }).devis.shippingMinor, 490);
  assert.equal(calc({ subtotalMinor: 0 }).code, 'SUBTOTAL_INVALID');
  assert.equal(calc({ subtotalMinor: 10, mode: 'pickup' }).code, 'MIN_TOTAL');
  assert.equal(calc({ discountMinor: NaN }).code, 'SUBTOTAL_INVALID');
});

test('prix de base, variantes, promotion produit prioritaire, catégorie et fidélité hors promotion', () => {
  const avecCategorie = { ...produit, categories: { discount_type: 'fixed', discount_value: 2 } };
  const variante = tariferLigneDevis(avecCategorie, { id: pid, quantity: 2, variant: 'Grand format' }, 'EUR', at);
  assert.equal(variante.unitMinor, 1161);
  assert.equal(variante.totalMinor, 2322);
  assert.equal(variante.remisableMinor, 0);
  const cat = tariferLigneDevis({ ...avecCategorie, discount_end: '2026-12-05' }, { id: pid, quantity: 1 }, 'EUR', at);
  assert.equal(cat.unitMinor, 590);
  const normal = tariferLigneDevis({ ...produit, discount_type: null }, { id: pid, quantity: 1 }, 'EUR', at);
  assert.equal(normal.remisableMinor, 790);
  assert.equal(tariferLigneDevis(produit, { id: pid, quantity: 1, variant: 'Indisponible' }, 'EUR', at), null);
  assert.equal(tariferLigneDevis(produit, { id: pid, quantity: 1000 }, 'EUR', at), null);
  assert.equal(tariferLigneDevis({ ...produit, price: Infinity }, { id: pid, quantity: 1 }, 'EUR', at), null);
});

test('estimation avec contrainte non confirmée et code personnel qui n’altère pas le prix public', () => {
  const demo = quoteFor({ delivery_mode: 'domicile_frais', country: 'FR', revision: 3 }).quote;
  assert.equal(demo.status, 'estimate');
  assert.equal(demo.revision, 3);
  assert.equal(demo.totalMinor, 1900);
  assert.deepEqual(demo.requires, ['DELIVERY_ADDRESS_REQUIRED']);
  const ferme = quoteFor({ delivery_mode: 'pickup' }).quote;
  assert.equal(ferme.status, 'firm');
  assert.equal(ferme.totalMinor, 711);
  const nonConfirme = quoteFor({ delivery_mode: 'pickup', promo_code: 'PERSO' }, promocode('percent', { kind: 'fidelite' })).quote;
  assert.equal(nonConfirme.totalMinor, 711);
  assert.deepEqual(nonConfirme.requires, ['PROMO_CUSTOMER_VALIDATION']);
  assert.notEqual(nonConfirme.quote_id, ferme.quote_id);
  const publicPort = quoteFor({ delivery_mode: 'domicile_frais', country: 'FR', promo_code: 'GRATUIT' }, promocode('free_shipping')).quote;
  assert.equal(publicPort.shippingMinor, 699);

  const remiseFixe = quoteFor({ delivery_mode: 'pickup', promo_code: '2EUROS' }, promocode('fixed', { value: 2 })).quote;
  assert.equal(remiseFixe.discountMinor, 200);
  assert.equal(remiseFixe.totalMinor, 511);
  const remisePercent = quoteFor({ delivery_mode: 'pickup', promo_code: 'PROMO' }, promocode('percent')).quote;
  assert.equal(remisePercent.discountMinor, 71);
  assert.equal(remisePercent.totalMinor, 640);
  const promoExpiree = quoteFor({ promo_code: 'EXP' }, promocode('percent', { valid_until: '2026-12-05' }));
  assert.deepEqual(promoExpiree, { ok: false, code: 'PROMO_REFUSED', reason: 'expired', minimumMinor: 0 });

  const cadeau = quoteFor({ delivery_mode: 'pickup', items: [{ id: pid, quantity: 1 }, { id: pid, gift: true }] }).quote;
  assert.equal(cadeau.subtotalMinor, 711);
  assert.deepEqual(cadeau.requires, ['GIFT_VALIDATION']);

  const invalide = quoteFor({ delivery_mode: 'mondial_relay', country: 'FR' }).quote;
  assert.equal(invalide.selected, null);
  assert.equal(invalide.totalMinor, null);
  assert.equal(invalide.selection_error, 'FRESH_HOME_ONLY');
  assert.ok(invalide.options.some((option) => option.mode === 'domicile_frais'));
});

test('le contrat refuse prix imposés, coordonnées et identifiants invalides', () => {
  const bon = { items: [{ id: pid, quantity: 1 }], revision: 2 };
  assert.ok(lireDemandeDevis(bon));
  assert.ok(lireDemandeDevis({ items: [{ id: 11, quantity: 1 }] }));
  assert.equal(lireDemandeDevis({ ...bon, customer_email: 'fixture@example.invalid' }), null);
  assert.equal(lireDemandeDevis({ ...bon, revision: '2' }), null);
  assert.equal(lireDemandeDevis({ items: [{ id: pid, quantity: 1, price: 0 }] }), null);
  assert.equal(lireDemandeDevis({ items: [{ id: '123x', quantity: 1 }] }), null);
  assert.equal(lireDemandeDevis({ items: [{ id: pid, gift: true }] }), null);
});

test('route devis validée, statut en rupture et rejeu non mutatif sur catalogue simulé', async () => {
  const req = (body) => new Request('http://127.0.0.1/api/panier/devis', { method: 'POST', body: JSON.stringify(body) });
  const head = OPTIONS();
  assert.equal(head.status, 204);
  const input = { items: [{ id: pid, quantity: 1 }], delivery_mode: 'domicile_frais', country: 'FR' };
  const reponse = await POST(req(input));
  assert.equal(reponse.status, 200);
  assert.equal(reponse.headers.get('cache-control'), 'no-store');
  const premiere = await reponse.json();
  assert.equal(premiere.totalMinor, 1900);
  assert.equal(premiere.lines[0].unitMinor, 711);
  assert.doesNotMatch(JSON.stringify(premiere), /stock|cost_price|sort_order|email/i);
  const suivante = await (await POST(req(input))).json();
  assert.equal(suivante.quote_id, premiere.quote_id);
  assert.deepEqual(reads, ['products', 'products']);

  assert.equal((await POST(req({ ...input, customer_email: 'refus@example.invalid' }))).status, 400);
  const annonceFausse = new Request('http://127.0.0.1/api/panier/devis', {
    method: 'POST',
    headers: { 'content-length': '1' },
    body: JSON.stringify({ ...input, excess: 'é'.repeat(11_000) }),
  });
  assert.equal((await POST(annonceFausse)).status, 413);
  indisponible = true;
  try {
    assert.equal((await POST(req(input))).status, 409);
  } finally { indisponible = false; }
  missing = true;
  try {
    assert.equal((await (await POST(req(input))).json()).code, 'PRODUCTS_NOT_FOUND');
  } finally { missing = false; }
});
