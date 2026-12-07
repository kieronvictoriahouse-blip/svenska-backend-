const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./charger-ts.cjs');

/* Tâches du module rédaction (123) sur doublures : aucune base, aucun
   réseau, aucune IA. Vérifie les corrections du contre-audit : créneau
   annulé quand plus rien n'est présentable (R2), propositions de fiches
   plafonnées et bornées dans le temps, règle « denrée » par rayon (R3),
   corrections sans titre concurrent (R1). */

const SITE = 'https://www.example.com';
const id = (c) => `${c.repeat(8)}-0000-4000-8000-000000000001`;
const P = (c, x = {}) => ({
  id: id(c), slug: `produit-${c}-${c.repeat(8)}`, name_fr: `Produit fictif ${c.toUpperCase()}`, subtitle_fr: `Sous-titre ${c}`,
  desc_fr: 'Description fictive. '.repeat(20), desc_en: 'Fictional.', desc_sv: 'Fiktiv.', weight: '100 g', origin_fr: 'Suède',
  manufacturer: 'Fabricant fictif', image_url: `${SITE}/${c}.jpg`, extra_images: ['x.jpg'], tags: ['bonbons'], is_active: true,
  is_new: false, is_bestseller: false, stock: 5, track_stock: true, ingredients_fr: 'sucre', allergens_fr: '', ean: '7310000000001',
  bundle_items: null, category_id: 'cat1', categorie: 'bonbons', ...x,
});
const EV = { code: 'lucia', year: 2026, date_debut: '2026-12-10', date_pic: '2026-12-13', name_fr: 'Sainte-Lucie', lead_days: 5, sujets: [], products_tags: ['noel'], content_angles: ['Lussekatter au safran'] };
const CR = (n, x) => ({ id: `cr${n}`, jour: '2026-12-10', canal: 'instagram', theme: 'incontournable', titre: `Créneau ${n}`, evenement_code: null, produit_ids: [], angle: null, sujet_ref: null, dedupe_key: `cal:t:${n}`, ...x });

function charger({ reglages = { 'red.site': SITE }, produits = [], creneaux = [], evenements = [], opportunites = [] } = {}) {
  const appels = { annules: [], brouillons: [], liens: [], propositions: [], ia: 0 };
  const donnees = {
    chargerProduits: async () => produits,
    chargerEvenements: async () => evenements,
    chargerRecherches: async () => [],
    chargerCalendrier: async () => [],
    ecrireCreneaux: async (_b, l) => l.length,
    creneauxARediger: async (_b, _du, _au, max) => creneaux.slice(0, max),
    annulerCreneau: async (_b, i) => { appels.annules.push(i); },
    ecrireBrouillon: async (_b, b) => { appels.brouillons.push(b); return { id: `b${appels.brouillons.length}`, nouveau: true }; },
    lierBrouillon: async (_b, cr, b) => { appels.liens.push([cr, b]); },
    brouillonsPresents: async () => new Set(),
    chargerOpportunites: async () => opportunites,
    chargerDonneesRapport: async () => { throw new Error('non utilisé'); },
    ecrireRapport: async () => {},
  };
  const doublures = {
    '@/lib/ia': { demanderOuRepli: async () => { appels.ia++; throw new Error('IA appelée alors que la passerelle est coupée'); } },
    '../config': { lireReglages: async () => reglages },
    '../file': { proposerOpportunite: async (_b, o) => { appels.propositions.push(o); return { id: `o${appels.propositions.length}` }; } },
    '../moteurs/redaction/donnees': donnees,
  };
  return { T: chargerTs('src/lib/growth/jobs/redaction.ts', doublures).TACHES_REDACTION, appels };
}
const ctx = (ms = 120_000) => ({ boutique: 'sc', maintenant: new Date('2026-12-07T05:30:00Z'), echeance: Date.now() + ms });

test('red.brouillons : créneau sans rien de présentable annulé, événement et recherche gardés', async () => {
  const produits = [P('a', { stock: 0 }), P('b', { is_active: false }), P('c'), P('d', { image_url: null })];
  const creneaux = [
    CR(1, { produit_ids: [id('a')] }),                                    // Instagram, produit épuisé → annulé
    CR(2, { canal: 'blog', produit_ids: [id('b')] }),                     // article produit, produit désactivé → annulé
    CR(3, { canal: 'blog', theme: 'evenement', evenement_code: 'lucia', produit_ids: [id('a')] }), // article d'événement : gardé, sans le produit
    CR(4, { canal: 'facebook', produit_ids: [id('d'), id('c')] }),        // d sans photo sort, c reste
  ];
  const { T, appels } = charger({ produits, creneaux, evenements: [EV] });
  const r = await T['red.brouillons'](ctx());
  assert.deepEqual(appels.annules, ['cr1', 'cr2']);
  assert.equal(r.statut, 'ok');
  assert.equal(r.compteurs.annules, 2); assert.equal(r.compteurs.rediges, 2); assert.equal(r.compteurs.modele, 2);
  assert.equal(r.compteurs.motif_passerelle_inactive, 2);
  assert.equal(appels.ia, 0, 'passerelle coupée : aucun appel');
  const [blog, fb] = appels.brouillons;
  assert.equal(blog.canal, 'blog'); assert.doesNotMatch(blog.corps, /Produit fictif A/);
  assert.equal(fb.canal, 'facebook'); assert.match(fb.corps, /\/produit\/produit-c-cccccccc\?/); assert.doesNotMatch(fb.corps, /produit-d|Sous-titre d/);
  assert.deepEqual(appels.liens, [['cr3', 'b1'], ['cr4', 'b2']]);
});

test('red.brouillons : temps épuisé → partiel, rien d’annulé à tort', async () => {
  const { T, appels } = charger({ produits: [P('c')], creneaux: [CR(1, { produit_ids: [id('c')] })] });
  const r = await T['red.brouillons'](ctx(5_000));
  assert.equal(r.statut, 'partiel');
  assert.deepEqual(appels.annules, []); assert.equal(appels.brouillons.length, 0);
});

test('seo.fiches : plafond, plus graves d’abord, rayons « maison » sans exigence de denrée', async () => {
  const produits = [
    ...Array.from({ length: 12 }, (_, i) => P(String.fromCharCode(101 + i), { image_url: null })), // gravité ≥ 3
    P('a', { image_url: null, ingredients_fr: '', allergens_fr: '' }),                             // la plus grave
    P('b', { categorie: 'maison-deco', ingredients_fr: '', allergens_fr: '', origin_fr: '' }),     // objet : rien à proposer
  ];
  const { T, appels } = charger({ produits, reglages: { 'red.site': SITE, 'red.fiches_propositions_max': 5 } });
  const r = await T['seo.fiches'](ctx());
  assert.equal(r.statut, 'ok');
  assert.equal(r.compteurs.a_completer, 13); assert.equal(r.compteurs.proposees, 5);
  assert.equal(appels.propositions.length, 5);
  assert.equal(appels.propositions[0].subject_ref, id('a'));
  assert.ok(!appels.propositions.some(o => o.subject_ref === id('b')));
  assert.ok(appels.propositions.every(o => o.type === 'seo.fiche_incomplete' && o.value_90d_eur === 0 && o.risk === 'R0'));
  assert.ok(!appels.propositions.some(o => /poids/.test(o.title)), 'le poids reste à Supply');
});

test('seo.fiches : une fiche sans slug figé n’est pas « incomplète » et sa page est l’adresse calculée', async () => {
  const sansSlug = P('a', { slug: null, image_url: null });
  const { T, appels } = charger({ produits: [sansSlug, P('b', { slug: null })] });
  const r = await T['seo.fiches'](ctx());
  assert.equal(r.compteurs.a_completer, 1, 'b, complète, ne remonte pas pour son seul slug');
  assert.equal(appels.propositions[0].signals.page, `${SITE}/produit/produit-fictif-a-aaaaaaaa`);
  assert.ok(!appels.propositions[0].signals.defauts.some(d => d.code === 'adresse_absente'));
});

test('red.brouillons : produit sans slug figé gardé, lien vers l’adresse calculée (jamais /produit/null)', async () => {
  const { T, appels } = charger({ produits: [P('c', { slug: null })], creneaux: [CR(1, { produit_ids: [id('c')] })] });
  await T['red.brouillons'](ctx());
  assert.equal(appels.annules.length, 0);
  assert.match(appels.brouillons[0].meta.lien, /\/produit\/produit-fictif-c-cccccccc\?/);
  assert.doesNotMatch(JSON.stringify(appels.brouillons), /produit\/(null|undefined)/);
});

test('seo.maillage : fiche sans slug figé reconnue à son adresse calculée, voisines aussi', async () => {
  const a = P('a', { slug: null });                 // personne ne pointe vers elle
  const b = P('b', { slug: null });                 // liée depuis l’accueil et c
  const c = P('c');                                 // slug figé valide, liée depuis l’accueil et b
  const ca = '/produit/produit-fictif-a-aaaaaaaa', cb = '/produit/produit-fictif-b-bbbbbbbb', cc = '/produit/produit-c-cccccccc';
  const lien = (...cs) => cs.map(x => `<a href="${x}">x</a>`).join('');
  const html = {
    [`${SITE}/sitemap.xml`]: `<urlset>${['/', ca, cb, cc].map(x => `<url><loc>${SITE}${x}</loc></url>`).join('')}</urlset>`,
    [`${SITE}/`]: lien(cb, cc), [`${SITE}${ca}`]: lien('/'), [`${SITE}${cb}`]: lien(cc), [`${SITE}${cc}`]: lien(cb),
  };
  const avant = global.fetch;
  global.fetch = async (url) => (html[String(url)] !== undefined ? { ok: true, text: async () => html[String(url)] } : { ok: false, text: async () => '' });
  try {
    const { T, appels } = charger({ produits: [a, b, c] });
    const r = await T['seo.maillage'](ctx());
    assert.equal(r.statut, 'ok');
    assert.equal(r.compteurs.fiches, 3, 'les trois fiches, slug figé ou non');
    assert.equal(appels.propositions.length, 1);
    const o = appels.propositions[0];
    assert.equal(o.type, 'seo.maillage_faible');
    assert.equal(o.subject_ref, `${SITE}${ca}`);
    assert.deepEqual(o.signals.ajouter_depuis.slice().sort(), [cb, cc].sort());
    assert.doesNotMatch(JSON.stringify(appels.propositions), /produit\/(null|undefined)/);
  } finally { global.fetch = avant; }
});

test('seo.maillage : toutes les fiches peu liées comptées, 40 proposées au plus', async () => {
  // 45 fiches que seul l'accueil cite : toutes sous le seuil de 2 liens entrants.
  const huit = (i) => String(i).padStart(8, '0');
  const produits = Array.from({ length: 45 }, (_, i) => P('a', { id: `${huit(i)}-0000-4000-8000-000000000001`, slug: `fiche-${i}-${huit(i)}` }));
  const chemins = produits.map(p => `/produit/${p.slug}`);
  const html = {
    [`${SITE}/sitemap.xml`]: `<urlset>${['/', ...chemins].map(x => `<url><loc>${SITE}${x}</loc></url>`).join('')}</urlset>`,
    [`${SITE}/`]: chemins.map(x => `<a href="${x}">x</a>`).join(''),
    ...Object.fromEntries(chemins.map(x => [`${SITE}${x}`, '<a href="/">accueil</a>'])),
  };
  const avant = global.fetch;
  global.fetch = async (url) => (html[String(url)] !== undefined ? { ok: true, text: async () => html[String(url)] } : { ok: false, text: async () => '' });
  try {
    const { T, appels } = charger({ produits });
    const r = await T['seo.maillage'](ctx());
    assert.equal(r.statut, 'ok');
    assert.equal(r.compteurs.peu_liees, 45, 'le compte réel, pas le plafond');
    assert.equal(r.compteurs.proposees, 40);
    assert.equal(appels.propositions.length, 40);
    assert.match(r.message, /45 fiche\(s\) sous 2 lien\(s\) entrant\(s\) : 40 sur 45 proposée\(s\)/);
  } finally { global.fetch = avant; }
});

test('seo.fiches : temps épuisé → partiel', async () => {
  const { T, appels } = charger({ produits: [P('a', { image_url: null })] });
  const r = await T['seo.fiches'](ctx(5_000));
  assert.equal(r.statut, 'partiel'); assert.equal(r.compteurs.proposees, 0); assert.equal(appels.propositions.length, 0);
});

test('seo.corrections : seules les fiches qui ont un manque donnent un brouillon, sans titre proposé', async () => {
  const a = P('a');
  const opportunites = [
    { id: 'o1', type: 'seo.snippet_ctr', subject_ref: `${SITE}/produit/${a.slug}`, title: 't', signals: { produit_id: a.id, requetes: ['réglisse salée'] } },
    { id: 'o2', type: 'shp.sans_clic', subject_ref: a.id, title: 't', signals: { titre_google: 'Produit fictif A' } },
    { id: 'o3', type: 'seo.snippet_ctr', subject_ref: `${SITE}/faq`, title: 't', signals: { requetes: ['x'] } },
  ];
  const { T, appels } = charger({ produits: [a], opportunites });
  const r = await T['seo.corrections'](ctx());
  assert.equal(r.compteurs.preparables, 1); assert.equal(r.compteurs.ecrits, 1);
  assert.equal(appels.brouillons[0].type, 'snippet');
  assert.match(appels.brouillons[0].corps, /« reglisse », « salee » absents/);
  assert.equal(appels.brouillons[0].meta.title, undefined);
});
