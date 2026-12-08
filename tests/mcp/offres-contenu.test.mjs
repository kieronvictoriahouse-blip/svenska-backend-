import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON, balayable } from './magasin-memoire.mjs';

/* Lot 5 : prix groupés, catégorie, promotions produit (garde-fou de
   rentabilité) et publication d'un article validé comme page du site.
   Base et pont factices : on compte les écritures transmises aux routes. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const actions = charger('src/lib/mcp/actions.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');
const mk = charger('src/lib/mcp/outils/marketing.ts');
const oc = charger('src/lib/mcp/outils/offres-contenu.ts');

process.env.NEXT_PUBLIC_FRONT_URL = 'https://boutique.exemple.test';
const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const P1 = 'f2200000-0000-4000-8000-000000000001';
const P2 = 'f2200000-0000-4000-8000-000000000002';
const CAT_A = 'c0000000-0000-4000-8000-00000000000a';
const CAT_B = 'c0000000-0000-4000-8000-00000000000b';
const BR = 'b0000000-0000-4000-8000-000000000001';

function requete(lignes) {
  const filtres = []; let lim = 1000;
  const ch = {
    select: () => ch, order: () => ch,
    eq: (k, v) => { filtres.push(r => r[k] === v); return ch; },
    in: (k, vs) => { filtres.push(r => vs.includes(r[k])); return ch; },
    gte: (k, v) => { filtres.push(r => String(r[k]) >= String(v)); return ch; },
    limit: (n) => { lim = n; return ch; },
    rows: () => lignes().filter(x => filtres.every(f => f(x))).slice(0, lim).map(x => ({ ...x })),
    maybeSingle: () => Promise.resolve({ data: ch.rows()[0] ?? null, error: null }),
    then: (ok, ko) => Promise.resolve({ data: ch.rows(), error: null }).then(ok, ko),
  };
  return ch;
}

const sources = (sur = {}) => ({
  devise: 'EUR',
  produits: new Map([[P1, { cout: 3, lot: false, categorieId: null, fournisseurId: null }], [P2, { cout: 4, lot: false, categorieId: null, fournisseurId: null }]]),
  reglages: { tauxCotisations: 0.124, preparationMinor: 50, autresVariablesMinor: 10, emballageCaisseMinor: null, emballageWebMinor: 20 },
  franchiseTva: true, transport: { mondial_relay: { minor: 520, points: 12 } }, frais: { fixeMinor: 25, taux: 0.015, points: 40 },
  plancherMinor: 400, tauxMin: null, ...sur,
});

function monde(reglages = {}, { src = sources(), brouillon = {}, lignes = null } = {}) {
  const m = magasinMemoire({ reglages }); profils(m);
  const payees = [];
  for (let i = 0; i < 40; i++) payees.push({ id: `o${i}`, jour: new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date(Date.now() - 7 * 86_400_000)), canal: 'web', currency: 'EUR', shipping: 4.9, lines: lignes ? lignes.map(l => ({ ...l })) : [{ product_id: P1, qty: 2, price: 12 }] });
  const tables = {
    products: [
      { id: P1, name_fr: 'Kanelbulle', price: 12, cost_price: 3, category_id: CAT_A, is_active: true, discount_type: null, discount_value: null, discount_start: null, discount_end: null },
      { id: P2, name_fr: 'Daim', price: 10, cost_price: 4, category_id: CAT_A, is_active: true, discount_type: null, discount_value: null, discount_start: null, discount_end: null },
    ],
    categories: [{ id: CAT_A, name_fr: 'Fika', is_active: true, discount_type: null }, { id: CAT_B, name_fr: 'Noël', is_active: true, discount_type: 'percent', discount_value: 10, discount_end: '2099-12-24' }],
    orders: payees.map(o => ({ id: o.id, delivery_mode: 'mondial_relay' })),
    cms_pages: [],
  };
  const br = { id: BR, canal: 'blog', statut: 'valide', titre: 'La fika, un art de vivre', corps: 'Introduction sur la **fika**.\n\n## Les classiques\n- Kanelbulle\n- Kladdkaka\n\nVoir [la boutique](https://boutique.exemple.test/fika).', ...brouillon };
  const ecritures = [];
  const db = {
    from: (t) => requete(() => tables[t] || []),
    schema: (s) => ({ from: (t) => requete(() => (s === 'growth' && t === 'v_paid_orders' ? payees : s === 'mcp' && t === 'actions' ? Array.from(m.t.actions.values()) : [])) }),
  };
  const pont = {
    async appeler(_h, appel) {
      const methode = appel.methode || 'GET';
      if (appel.chemin.startsWith('/api/products/') && methode === 'PUT') {
        ecritures.push({ quoi: 'produit', id: appel.params.id, corps: appel.corps });
        Object.assign(tables.products.find(p => p.id === appel.params.id), appel.corps);
        return { statut: 200, json: { ok: true } };
      }
      if (appel.chemin === `/api/growth/redaction/${BR}` && methode === 'GET') return { statut: 200, json: { ...br } };
      if (appel.chemin === `/api/growth/redaction/${BR}` && methode === 'PATCH') { ecritures.push({ quoi: 'redaction', corps: appel.corps }); br.statut = appel.corps.statut; return { statut: 200, json: { ok: true } }; }
      if (appel.chemin === '/api/pages' && methode === 'POST') { ecritures.push({ quoi: 'page', corps: appel.corps }); tables.cms_pages.push(appel.corps); return { statut: 200, json: { page: appel.corps } }; }
      return { statut: 404, json: {} };
    },
  };
  mk.dependances.sourcesRentabilite = async () => src;
  return { m, tables, ecritures, db, pont, br };
}

function acteur(m, niveau, domaines) {
  const p = m.t.profils.get(KIERON);
  return { userId: KIERON, libelle: p.libelle, emailMasque: null, clientId: 'c-k', assistant: 'claude', niveau, domaines: new Set(domaines || p.domaines), outilsInterdits: new Set(), natureJeton: 'acces' };
}
async function appel(w, a, name, args) {
  const reglages = await w.m.reglages();
  const env = { acteur: a, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: w.m, config: C, reglages, pont: w.pont, maintenant: new Date(), db: w.db } };
  return (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, env)).result;
}
async function confirmer(w, d, canal = 'back_office') {
  return actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: d.action_id, empreinte: d.empreinte, par: acteur(w.m, 3), canal, pontPour: () => w.pont, db: w.db });
}
const jour = (n) => new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date(Date.now() + n * 86_400_000));  // date de Paris, comme les outils

test('prix groupés : une action, back-office seulement, tous les prix appliqués', async () => {
  const w = monde({ 'execution.active': true, 'actions.produit.prix_groupe.conversation': true });
  const r = await appel(w, acteur(w.m, 3), 'produits_preparer_prix_groupes', { lignes: [{ produit_id: P1, nouveau_prix_eur: 12.9 }, { produit_id: P2, nouveau_prix_eur: 9.9 }], motif: 'Arrondi en .90' });
  assert.equal(r.isError, false, r.content[0].text);
  const d = r.structuredContent.donnees;
  assert.equal((await confirmer(w, d, 'conversation')).ok, false);
  const ok = await confirmer(w, d);
  assert.equal(ok.ok, true, ok.raison);
  assert.deepEqual(w.tables.products.map(p => p.price), [12.9, 9.9]);
});

test('prix groupés : sous le coût, variation > 50 %, doublon refusés ; un prix changé entre-temps bloque tout', async () => {
  const w = monde({ 'execution.active': true });
  for (const [lignes, motif] of [
    [[{ produit_id: P1, nouveau_prix_eur: 2.5 }, { produit_id: P2, nouveau_prix_eur: 9.9 }], /coût/],
    [[{ produit_id: P1, nouveau_prix_eur: 25 }, { produit_id: P2, nouveau_prix_eur: 9.9 }], /50 %/],
    [[{ produit_id: P1, nouveau_prix_eur: 12.9 }, { produit_id: P1, nouveau_prix_eur: 11.9 }], /deux fois/],
  ]) {
    const r = await appel(w, acteur(w.m, 3), 'produits_preparer_prix_groupes', { lignes, motif: 'Essai' });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, motif);
  }
  const r = await appel(w, acteur(w.m, 3), 'produits_preparer_prix_groupes', { lignes: [{ produit_id: P1, nouveau_prix_eur: 12.9 }, { produit_id: P2, nouveau_prix_eur: 9.9 }], motif: 'Essai' });
  w.tables.products[1].price = 10.5;
  const ko = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ok(ko), false);
  assert.equal(w.ecritures.length, 0, 'aucun prix modifié');
  function ok(x) { return x.ok; }
});

test('prix groupés sans la portée finance (L5-B) : aucun contrôle de coût à la préparation (pas d’oracle), back-office seulement, coût contrôlé à la confirmation sans montant', async () => {
  const sansFinance = (m) => acteur(m, 3, ['catalogue']);
  const lignes = [{ produit_id: P1, nouveau_prix_eur: 12.9 }, { produit_id: P2, nouveau_prix_eur: 7 }];  // P2 : coût 8 → sous le coût
  // Avec la portée finance : refus immédiat, coût dit.
  let w = monde({ 'execution.active': true, 'actions.produit.prix_groupe.conversation': true });
  w.tables.products[1].cost_price = 8;
  let r = await appel(w, acteur(w.m, 3), 'produits_preparer_prix_groupes', { lignes, motif: 'Essai' });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /8\.00 €/);
  // Sans : la préparation passe et ne dit rien du coût ; même résultat qu'un prix au-dessus du coût.
  w = monde({ 'execution.active': true });
  w.tables.products[1].cost_price = 8;
  r = await appel(w, sansFinance(w.m), 'produits_preparer_prix_groupes', { lignes, motif: 'Essai' });
  assert.equal(r.isError, false, r.content[0].text);
  const d = r.structuredContent.donnees;
  assert.doesNotMatch(balayable(r), /8\.00|coût d’achat connu|sous le coût/);
  assert.match(d.confirmation.conversation, /Non autorisée pour cette action/);
  // Indiscernable d'un prix au-dessus du coût (coût 4) : mêmes résumé et conséquences.
  const w4 = monde({ 'execution.active': true });
  const r4 = await appel(w4, sansFinance(w4.m), 'produits_preparer_prix_groupes', { lignes, motif: 'Essai' });
  assert.deepEqual([r4.structuredContent.donnees.resume, r4.structuredContent.donnees.consequences], [d.resume, d.consequences]);
  const a = w.m.t.actions.get(d.action_id);
  assert.equal(a.params.back_office_seulement, true);
  assert.equal(actions.conversationAutorisee({ 'actions.produit.prix_groupe.conversation': true }, actions.typeAction('produit.prix_groupe'), a), false);
  // Confirmation au back-office : coût contrôlé, refus sans montant, rien d'écrit.
  const ko = await actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: d.action_id, empreinte: d.empreinte, par: sansFinance(w.m), canal: 'back_office', pontPour: () => w.pont, db: w.db });
  assert.equal(ko.ok, false);
  assert.match(ko.raison, /contrôle du coût d’achat à la confirmation/);
  assert.doesNotMatch(ko.raison, /\d/);
  assert.equal(w.ecritures.length, 0);
  // Coût inconnu et baisse : préparée sans finance, refusée à la confirmation.
  w = monde({ 'execution.active': true });
  w.tables.products[1].cost_price = null;
  r = await appel(w, sansFinance(w.m), 'produits_preparer_prix_groupes', { lignes: [{ produit_id: P1, nouveau_prix_eur: 12.9 }, { produit_id: P2, nouveau_prix_eur: 9.5 }], motif: 'Essai' });
  assert.equal(r.isError, false, r.content[0].text);
  const ko2 = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ko2.ok, false);
  assert.match(ko2.raison, /coût inconnu, baisse refusée/);
  assert.equal(w.ecritures.length, 0);
});

test('prix groupés : coût passé au-dessus du nouveau prix entre préparation et confirmation → refus, rien d’écrit (même avec la portée finance)', async () => {
  const w = monde({ 'execution.active': true });
  const r = await appel(w, acteur(w.m, 3), 'produits_preparer_prix_groupes', { lignes: [{ produit_id: P1, nouveau_prix_eur: 12.9 }, { produit_id: P2, nouveau_prix_eur: 9.9 }], motif: 'Essai' });
  assert.equal(r.isError, false, r.content[0].text);
  w.tables.products[1].cost_price = 9.95;
  const ko = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ko.ok, false);
  assert.match(ko.raison, /prix sous le coût/);
  assert.equal(w.ecritures.length, 0);
});

const CAT_C = 'c3300000-0000-4000-8000-000000000003';
const sansRemise = () => ({ id: CAT_C, name_fr: 'Snacks', is_active: true, discount_type: null, discount_value: null, discount_start: null, discount_end: null });

test('catégorie : sans remise d’un côté ni de l’autre, confirmable en conversation si autorisé', async () => {
  const w = monde({ 'execution.active': true, 'actions.produit.categorie.conversation': true });
  w.tables.categories.push(sansRemise());
  const r = await appel(w, acteur(w.m, 3), 'produit_preparer_categorie', { produit_id: P1, categorie_id: CAT_C });
  assert.equal(r.isError, false, r.content[0].text);
  const ok = await confirmer(w, r.structuredContent.donnees, 'conversation');
  assert.equal(ok.ok, true, ok.raison);
  assert.equal(w.tables.products[0].category_id, CAT_C);
});

test('catégorie (Conversion, lot 5) : cible ou source remisée (en cours ou programmée) → refus ; remise ajoutée avant la confirmation → rien ne change', async () => {
  // Cible remisée (en cours).
  let w = monde({ 'execution.active': true });
  let r = await appel(w, acteur(w.m, 3), 'produit_preparer_categorie', { produit_id: P1, categorie_id: CAT_B });
  assert.equal(r.isError, true); assert.match(r.content[0].text, /remise en cours ou programmée/);
  // Cible remisée plus tard (programmée).
  w = monde({ 'execution.active': true });
  w.tables.categories.push({ ...sansRemise(), discount_type: 'percent', discount_value: 20, discount_start: jour(10), discount_end: jour(20) });
  r = await appel(w, acteur(w.m, 3), 'produit_preparer_categorie', { produit_id: P1, categorie_id: CAT_C });
  assert.equal(r.isError, true); assert.match(r.content[0].text, /programmée/);
  // Source remisée : quitter la catégorie change aussi le prix payé.
  w = monde({ 'execution.active': true });
  w.tables.categories.push(sansRemise());
  w.tables.products[0].category_id = CAT_B;
  r = await appel(w, acteur(w.m, 3), 'produit_preparer_categorie', { produit_id: P1, categorie_id: CAT_C });
  assert.equal(r.isError, true); assert.match(r.content[0].text, /Catégorie actuelle/);
  // Remise posée sur la cible entre la préparation et la confirmation.
  w = monde({ 'execution.active': true });
  w.tables.categories.push(sansRemise());
  r = await appel(w, acteur(w.m, 3), 'produit_preparer_categorie', { produit_id: P1, categorie_id: CAT_C });
  assert.equal(r.isError, false, r.content[0].text);
  Object.assign(w.tables.categories[2], { discount_type: 'percent', discount_value: 30, discount_end: jour(5) });
  const ko = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ko.ok, false);
  assert.equal(w.tables.products[0].category_id, CAT_A);
  assert.equal(w.ecritures.length, 0);
});

test('catégorie (Conversion P28) : catégorie cible inconnue → refus « introuvable », rien n’est préparé', async () => {
  const w = monde({ 'execution.active': true });
  const r = await appel(w, acteur(w.m, 3), 'produit_preparer_categorie', { produit_id: P1, categorie_id: 'c9900000-0000-4000-8000-000000000099' });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /Catégorie introuvable/);
  assert.equal(w.m.t.actions.size, 0);
  assert.equal(w.ecritures.length, 0);
});

test('catégorie (Conversion P33) : fiche déplacée ailleurs entre la préparation et la confirmation → refus, rien n’est écrit', async () => {
  // D a exactement les mêmes champs de remise que A : seule la catégorie courante distingue les deux versions.
  const CAT_D = 'c4400000-0000-4000-8000-000000000004';
  const w = monde({ 'execution.active': true });
  w.tables.categories.push(sansRemise(), { id: CAT_D, name_fr: 'Lakrits', is_active: true, discount_type: null });
  const r = await appel(w, acteur(w.m, 3), 'produit_preparer_categorie', { produit_id: P1, categorie_id: CAT_C });
  assert.equal(r.isError, false, r.content[0].text);
  w.tables.products[0].category_id = CAT_D; // déplacée depuis la fiche entre-temps
  const ko = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ko.ok, false);
  assert.match(ko.raison, /catégorie .*a changé/);
  assert.equal(w.tables.products[0].category_id, CAT_D);
  assert.equal(w.ecritures.length, 0);
});

test('prix groupés (Supply) : baisse refusée quand le coût est inconnu ; hausse possible', async () => {
  const w = monde();
  w.tables.products[0].cost_price = null;
  let r = await appel(w, acteur(w.m, 3), 'produits_preparer_prix_groupes', { lignes: [{ produit_id: P1, nouveau_prix_eur: 11.9 }, { produit_id: P2, nouveau_prix_eur: 9.9 }], motif: 'Essai' });
  assert.equal(r.isError, true); assert.match(r.content[0].text, /coût d’achat inconnu, baisse/);
  r = await appel(w, acteur(w.m, 3), 'produits_preparer_prix_groupes', { lignes: [{ produit_id: P1, nouveau_prix_eur: 12.9 }, { produit_id: P2, nouveau_prix_eur: 9.9 }], motif: 'Essai' });
  assert.equal(r.isError, false, r.content[0].text);
});

test('promotion produit : garde-fou rejoué, remise posée, back-office seulement (même si le réglage conversation est forcé)', async () => {
  const w = monde({ 'execution.active': true, 'actions.produit.promotion.conversation': true });
  const r = await appel(w, acteur(w.m, 3), 'produits_preparer_promotion', { produits: [P1], pourcentage: 10, du: jour(0), au: jour(14), motif: 'Semaine de la fika' });
  assert.equal(r.isError, false, r.content[0].text);
  assert.equal(r.structuredContent.donnees.garde_fou.simulees, 40);
  assert.equal((await confirmer(w, r.structuredContent.donnees, 'conversation')).ok, false);
  const ok = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ok.ok, true, ok.raison);
  assert.equal(w.tables.products[0].discount_value, 10);
  assert.equal(w.tables.products[0].discount_type, 'percent');
});

test('promotion produit : refus sous le coût, coût inconnu, remise déjà en cours, plancher non fixé, trop peu de commandes', async () => {
  const base = { produits: [P1], pourcentage: 10, du: jour(0), au: jour(14), motif: 'Essai' };
  const cas = [
    [() => { const w = monde(); w.tables.products[1].cost_price = 8; return w; }, { ...base, pourcentage: 50, produits: [P2] }, /sous le coût/],
    [() => { const w = monde(); w.tables.products[0].cost_price = null; return w; }, base, /coût d’achat inconnu/],
    [() => { const w = monde(); Object.assign(w.tables.products[0], { discount_type: 'percent', discount_value: 5, discount_end: jour(3) }); return w; }, base, /déjà en cours/],
    [() => { const w = monde(); w.tables.products[0].category_id = CAT_B; return w; }, base, /catégorie/],
    [() => monde({}, { src: sources({ plancherMinor: null }) }), base, /plancher/],
    [() => monde(), { ...base, produits: [P2] }, /trop peu/],
    [() => monde(), { ...base, au: jour(60) }, /45 jours/],
  ];
  for (const [creer, args, motif] of cas) {
    const w = creer();
    const r = await appel(w, acteur(w.m, 3), 'produits_preparer_promotion', args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(r.content[0].text, motif);
    assert.equal(w.m.t.actions.size, 0);
  }
});

test('promotion produit sans la portée finance (L4-B) : verdict sans chiffres, à la préparation comme à la confirmation', async () => {
  const sansFinance = (m) => acteur(m, 3, ['catalogue', 'croissance', 'commandes']);
  let w = monde({ 'execution.active': true });
  let r = await appel(w, sansFinance(w.m), 'produits_preparer_promotion', { produits: [P1], pourcentage: 10, du: jour(0), au: jour(14), motif: 'Semaine de la fika' });
  assert.equal(r.isError, false, r.content[0].text);
  assert.deepEqual(r.structuredContent.donnees.garde_fou, { accepte: true });
  assert.doesNotMatch(JSON.stringify(Array.from(w.m.t.actions.values())[0].consequences), /jugeables|sans coût connu/);
  // Le garde-fou rejoué à la confirmation ne rend pas non plus le détail.
  mk.dependances.sourcesRentabilite = async () => sources({ plancherMinor: 5000 });
  const d = r.structuredContent.donnees;
  const ko = await actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: d.action_id, empreinte: d.empreinte, par: sansFinance(w.m), canal: 'back_office', pontPour: () => w.pont, db: w.db });
  assert.equal(ko.ok, false);
  assert.match(ko.raison, /garde-fou de rentabilité : refusé/);
  assert.doesNotMatch(ko.raison, /\d/, ko.raison);
  assert.equal(w.ecritures.length, 0);
  w = monde();
  r = await appel(w, sansFinance(w.m), 'produits_preparer_promotion', { produits: [P1], pourcentage: 50, du: jour(0), au: jour(14), motif: 'Essai' });
  assert.equal(r.isError, true);
  assert.doesNotMatch(r.content[0].text, /\d/, r.content[0].text);
});

test('article : mise en page en sections, liens et gras retirés, texte jamais en HTML', () => {
  const b = oc.blocsArticle('Intro **gras** et [lien](https://x.test).\n\n## Partie 1\n- a\n- b\n\n### Partie 2\nFin.');
  assert.equal(b.length, 3);
  assert.equal(b[0].body_fr, 'Intro gras et lien.');
  assert.equal(b[1].title_fr, 'Partie 1');
  assert.equal(b[1].body_fr, '• a\n• b');
  assert.equal(b[2].title_fr, 'Partie 2');
});

test('publication : article validé → page hors menu puis brouillon « publié », back-office seulement (même si le réglage conversation est forcé)', async () => {
  const w = monde({ 'execution.active': true, 'actions.redaction.publication.conversation': true });
  const r = await appel(w, acteur(w.m, 3), 'redaction_preparer_publication', { brouillon_id: BR, adresse: 'fika-art-de-vivre' });
  assert.equal(r.isError, false, r.content[0].text);
  assert.equal(w.ecritures.length, 0, 'rien publié à la préparation');
  assert.equal((await confirmer(w, r.structuredContent.donnees, 'conversation')).ok, false);
  const ok = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ok.ok, true, ok.raison);
  const page = w.tables.cms_pages[0];
  assert.equal(page.slug, 'fika-art-de-vivre');
  assert.equal(page.show_in_nav, false);
  assert.equal(page.blocks[1].title_fr, 'Les classiques');
  assert.equal(w.br.statut, 'publie');
});

test('publication : refusée si non validé, autre canal, lien externe, adresse prise ou texte changé', async () => {
  const cas = [
    [{ statut: 'brouillon' }, /validé/],
    [{ canal: 'instagram' }, /blog/],
    [{ corps: 'Voir https://concurrent.test/promo pour comparer.' }, /lien|Lien/],
  ];
  for (const [b, motif] of cas) {
    const w = monde({ 'execution.active': true }, { brouillon: b });
    const r = await appel(w, acteur(w.m, 3), 'redaction_preparer_publication', { brouillon_id: BR, adresse: 'article-test' });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, motif);
  }
  const w = monde({ 'execution.active': true });
  w.tables.cms_pages.push({ slug: 'article-test' });
  assert.match((await appel(w, acteur(w.m, 3), 'redaction_preparer_publication', { brouillon_id: BR, adresse: 'article-test' })).content[0].text, /déjà/);
  const w2 = monde({ 'execution.active': true });
  const r = await appel(w2, acteur(w2.m, 3), 'redaction_preparer_publication', { brouillon_id: BR, adresse: 'article-ok' });
  w2.br.corps += '\nAjout après validation.';
  assert.equal((await confirmer(w2, r.structuredContent.donnees)).ok, false);
  assert.equal(w2.tables.cms_pages.length, 0);
});

test('aucun type du lot 5 n’est délégable', () => {
  for (const t of ['produit.prix_groupe', 'produit.categorie', 'produit.promotion', 'redaction.publication']) {
    assert.ok(actions.typeAction(t), t);
    assert.equal(actions.typeAction(t).delegation, undefined, t);
  }
});

test('coût d’achat à 0 = inconnu (Supply) : baisse groupée refusée, hausse permise ; promotion refusée', async () => {
  const w = monde();
  w.tables.products[0].cost_price = 0;
  let r = await appel(w, acteur(w.m, 3), 'produits_preparer_prix_groupes', { lignes: [{ produit_id: P1, nouveau_prix_eur: 11.9 }, { produit_id: P2, nouveau_prix_eur: 9.9 }], motif: 'Essai' });
  assert.equal(r.isError, true); assert.match(r.content[0].text, /coût d’achat inconnu, baisse/);
  r = await appel(w, acteur(w.m, 3), 'produits_preparer_prix_groupes', { lignes: [{ produit_id: P1, nouveau_prix_eur: 12.9 }, { produit_id: P2, nouveau_prix_eur: 9.9 }], motif: 'Essai' });
  assert.equal(r.isError, false, r.content[0].text);
  const w2 = monde();
  w2.tables.products[0].cost_price = 0;
  r = await appel(w2, acteur(w2.m, 3), 'produits_preparer_promotion', { produits: [P1], pourcentage: 10, du: jour(1), au: jour(10), motif: 'Essai' });
  assert.equal(r.isError, true); assert.match(r.content[0].text, /coût d’achat inconnu/);
});
// ─── Contre-audit Conversion du lot 5 : L5-B, P8, P16, P18 ─────
test('promotion sans la portée finance (L5-B) : prix remisé sous le coût non dit à la préparation, back-office seulement, refusé à la confirmation', async () => {
  const args = { produits: [P1], pourcentage: 10, du: jour(0), au: jour(14), motif: 'Essai' };
  let w = monde({ 'execution.active': true });
  w.tables.products[0].cost_price = 11;  // 12 € − 10 % = 10,80 € < 11 €
  assert.match((await appel(w, acteur(w.m, 3), 'produits_preparer_promotion', args)).content[0].text, /sous le coût/);
  w = monde({ 'execution.active': true, 'actions.produit.promotion.conversation': true });
  w.tables.products[0].cost_price = 11;
  const sansFinance = acteur(w.m, 3, ['catalogue', 'croissance', 'commandes']);
  const r = await appel(w, sansFinance, 'produits_preparer_promotion', args);
  assert.equal(r.isError, false, r.content[0].text);
  assert.doesNotMatch(balayable(r), /sous le coût|coût d’achat inconnu|11[.,]00|11 €/);
  const d = r.structuredContent.donnees;
  assert.equal(w.m.t.actions.get(d.action_id).params.back_office_seulement, true);
  const ko = await actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: d.action_id, empreinte: d.empreinte, par: sansFinance, canal: 'back_office', pontPour: () => w.pont, db: w.db });
  assert.equal(ko.ok, false);
  assert.match(ko.raison, /contrôle du coût d’achat à la confirmation/);
  assert.doesNotMatch(ko.raison, /\d/);
  assert.equal(w.ecritures.length, 0);
  // Coût inconnu : même chose (préparée sans rien dire, refusée au back-office).
  const w2 = monde({ 'execution.active': true });
  w2.tables.products[0].cost_price = null;
  const sf2 = acteur(w2.m, 3, ['catalogue', 'croissance', 'commandes']);
  const r2 = await appel(w2, sf2, 'produits_preparer_promotion', args);
  assert.equal(r2.isError, false, r2.content[0].text);
  assert.doesNotMatch(JSON.stringify(r2), /inconnu/);
  const d2 = r2.structuredContent.donnees;
  const ko2 = await actions.confirmerAction({ magasin: w2.m, reglages: await w2.m.reglages(), id: d2.action_id, empreinte: d2.empreinte, par: sf2, canal: 'back_office', pontPour: () => w2.pont, db: w2.db });
  assert.equal(ko2.ok, false);
  assert.match(ko2.raison, /contrôle du coût d’achat à la confirmation/);
  assert.equal(w2.ecritures.length, 0);
});

test('promotion (P8) : prix changé entre préparation et confirmation → refus, rien d’écrit', async () => {
  const w = monde({ 'execution.active': true });
  const r = await appel(w, acteur(w.m, 3), 'produits_preparer_promotion', { produits: [P1], pourcentage: 10, du: jour(0), au: jour(14), motif: 'Essai' });
  assert.equal(r.isError, false, r.content[0].text);
  w.tables.products[0].price = 13;
  const ko = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ko.ok, false);
  assert.match(ko.raison, /prix ou remise modifiés/);
  assert.equal(w.ecritures.length, 0);
});

test('promotion (P16) : début dans le passé refusé (jour de Paris)', async () => {
  const w = monde();
  const r = await appel(w, acteur(w.m, 3), 'produits_preparer_promotion', { produits: [P1], pourcentage: 10, du: jour(-1), au: jour(14), motif: 'Essai' });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /Dates invalides/);
  assert.equal(w.m.t.actions.size, 0);
});

test('promotion (P18) : la remise ne touche que les lignes des produits visés (plancher le plus haut accepté : plus bas si P2 est aussi remisé)', async () => {
  const lignes = [{ product_id: P1, qty: 2, price: 12 }, { product_id: P2, qty: 10, price: 10 }];
  const accepte = async (plancherMinor, produits) => {
    const w = monde({}, { src: sources({ plancherMinor }), lignes });
    return !(await appel(w, acteur(w.m, 3), 'produits_preparer_promotion', { produits, pourcentage: 10, du: jour(0), au: jour(14), motif: 'Essai' })).isError;
  };
  const seuil = async (produits) => {
    let bas = 1, haut = 50_000;
    assert.equal(await accepte(bas, produits), true);
    assert.equal(await accepte(haut, produits), false);
    while (haut - bas > 1) { const mil = (bas + haut) >> 1; if (await accepte(mil, produits)) bas = mil; else haut = mil; }
    return bas;
  };
  const seulP1 = await seuil([P1]);
  const lesDeux = await seuil([P1, P2]);
  assert.ok(seulP1 - lesDeux >= 300, `remise sur P1 seul : ${seulP1} ; sur P1 et P2 : ${lesDeux}`);
});