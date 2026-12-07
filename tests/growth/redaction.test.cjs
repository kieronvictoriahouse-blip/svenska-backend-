const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./charger-ts.cjs');

/* Module rédaction (123) : fonctions pures, sur données fictives (aucune base, aucun réseau). */

const C = chargerTs('src/lib/growth/moteurs/redaction/calendrier.ts');
const M = chargerTs('src/lib/growth/moteurs/redaction/modeles.ts');
const F = chargerTs('src/lib/growth/moteurs/redaction/fiches.ts');
const L = chargerTs('src/lib/growth/moteurs/redaction/maillage.ts');
const R = chargerTs('src/lib/growth/moteurs/redaction/rapport.ts');
const I = chargerTs('src/lib/growth/moteurs/redaction/ia.ts');
const K = chargerTs('src/lib/growth/moteurs/redaction/corrections.ts');
const A = chargerTs('src/lib/growth/moteurs/redaction/api.ts', {
  '@/lib/supabase': { supabaseAdmin: {} },
});
const D = chargerTs('src/lib/growth/moteurs/redaction/donnees.ts', { '@/lib/supabase': { supabaseAdmin: {} } });

const SITE = 'https://www.example.com';
const id = (c) => `${c.repeat(8)}-0000-4000-8000-000000000001`;
const P = (c, x = {}) => ({
  id: id(c), slug: `produit-${c}-${c.repeat(8)}`, name_fr: `Produit fictif ${c.toUpperCase()}`, subtitle_fr: `Sous-titre ${c}`,
  desc_fr: 'Description fictive. '.repeat(20), desc_en: 'Fictional.', desc_sv: 'Fiktiv.', weight: '100 g', origin_fr: 'Suède',
  manufacturer: 'Fabricant fictif', image_url: `${SITE}/${c}.jpg`, extra_images: ['x.jpg'], tags: ['bonbons'], is_active: true,
  is_new: false, is_bestseller: false, stock: 5, track_stock: true, usage_fr: 'À partager à la pause café, avec un café noir.',
  ingredients_fr: 'sucre', allergens_fr: '', storage_fr: 'Au sec.', ean: '7310000000001', bundle_items: null, category_id: 'cat1', ...x,
});

/* ─── Calendrier ─── */

test('jours de la semaine et créneaux selon le rythme', () => {
  assert.equal(C.jourSemaine('2026-12-07'), 1); // lundi
  assert.equal(C.jourSemaine('2026-12-13'), 7);
  const c = C.creneauxVides('2026-12-07', 7, C.RYTHME_DEFAUT);
  assert.deepEqual(c.map(x => `${x.jour}:${x.canal}`), ['2026-12-08:instagram', '2026-12-09:facebook', '2026-12-10:blog', '2026-12-11:instagram']);
  assert.equal(C.creneauxVides('2026-12-07', 500, C.RYTHME_DEFAUT).length <= 120 * 3, true, 'horizon plafonné');
});

test('lireRythme : valeurs invalides écartées, défaut si rien d’utile', () => {
  assert.deepEqual(C.lireRythme({ blog: [4, 4, 9, 'x'], instagram: [1] }), { blog: [4], instagram: [1] });
  assert.deepEqual(C.lireRythme(null), C.RYTHME_DEFAUT);
  assert.deepEqual(C.lireRythme({ autre: [1] }), C.RYTHME_DEFAUT);
});

test('présentable : actif, en stock (si suivi), avec page et photo ; lot détecté', () => {
  assert.equal(C.presentable(P('a')), true);
  assert.equal(C.presentable(P('a', { stock: 0 })), false);
  assert.equal(C.presentable(P('a', { stock: 0, track_stock: false })), true);
  assert.equal(C.presentable(P('a', { image_url: null })), false);
  assert.equal(C.presentable(P('a', { is_active: false })), false);
  assert.equal(C.presentable(P('a', { slug: null })), true, 'sans slug figé, la fiche est en ligne à son adresse calculée');
  assert.equal(C.estLot(P('a', { tags: ['Box'] })), true);
  assert.equal(C.estLot(P('a', { bundle_items: [{ product_id: 'x', qty: 1 }] })), true);
  assert.equal(C.estLot(P('a')), false);
});

const EV = { code: 'lucia', year: 2026, date_debut: '2026-12-10', date_pic: '2026-12-13', name_fr: 'Sainte-Lucie', lead_days: 5, sujets: [], products_tags: ['noel'], content_angles: ['Lussekatter au safran'] };

test('événement actif dans sa fenêtre [début − préavis, pic]', () => {
  assert.equal(C.evenementActif('2026-12-04', [EV]), null);
  assert.equal(C.evenementActif('2026-12-05', [EV])?.code, 'lucia');
  assert.equal(C.evenementActif('2026-12-13', [EV])?.code, 'lucia');
  assert.equal(C.evenementActif('2026-12-14', [EV]), null);
});

test('planifier : événement d’abord, repos des produits, clés stables, rien de réécrit', () => {
  const produits = [P('a', { tags: ['noel'] }), P('b', { is_new: true }), P('c', { is_bestseller: true }), P('d'), P('e', { tags: ['noel'], stock: 0 })];
  const entree = { du: '2026-12-07', horizon: 7, rythme: C.RYTHME_DEFAUT, evenements: [EV], produits, recherches: [{ requete: 'biscottes suédoises', opportunite_id: 'o1', type: 'mie.recherche_sans_produit' }], existants: [], reposJours: 21 };
  const plan = C.planifier(entree);
  assert.deepEqual(plan.map(c => c.dedupe_key), ['cal:instagram:2026-12-08', 'cal:facebook:2026-12-09', 'cal:blog:2026-12-10', 'cal:instagram:2026-12-11']);
  const ig = plan[0];
  assert.equal(ig.theme, 'evenement');
  assert.deepEqual(ig.produit_ids, [id('a')], 'seul produit « noel » vendable (e est épuisé)');
  // Facebook le 9 : a est au repos sur les réseaux, aucun autre produit « noel » → rotation.
  assert.notEqual(plan[1].theme, 'evenement');
  assert.equal(plan[1].produit_ids.includes(id('a')), false);
  // Blog le 10 : l'article du temps fort peut reprendre a, montré sur Instagram le 8.
  assert.equal(plan[2].theme, 'evenement');
  assert.deepEqual(plan[2].produit_ids, [id('a')]);
  // Par famille, un produit n'apparaît qu'une fois sur la semaine (repos 21 j).
  for (const fam of [['blog'], ['instagram', 'facebook']]) {
    const tous = plan.filter(c => fam.includes(c.canal)).flatMap(c => c.produit_ids);
    assert.equal(new Set(tous).size, tous.length, fam.join('+'));
  }
  // Instagram le 11 : a sort du blog et des réseaux, au repos des deux côtés.
  assert.equal(plan[3].produit_ids.includes(id('a')), false);
  // Ré-exécution avec les créneaux posés : rien de nouveau.
  const deja = plan.map(c => ({ dedupe_key: c.dedupe_key, jour: c.jour, produit_ids: c.produit_ids, sujet_ref: c.sujet_ref, evenement_code: c.evenement_code, canal: c.canal }));
  assert.deepEqual(C.planifier({ ...entree, existants: deja }), []);
});

test('planifier : produits du temps fort sans slug figé retenus (cas réel du premier passage)', () => {
  const produits = ['a', 'b', 'c', 'd'].map(c => P(c, { slug: null, tags: ['noel'] }));
  const plan = C.planifier({ du: '2026-12-07', horizon: 7, rythme: C.RYTHME_DEFAUT, evenements: [EV], produits, recherches: [], existants: [], reposJours: 21 });
  const blog = plan.find(c => c.canal === 'blog');
  assert.equal(blog.theme, 'evenement');
  assert.equal(blog.produit_ids.length, 3, 'trois produits « noel », ceux d’Instagram (8) et Facebook (9) compris');
});

/* Repos par famille (contre-audit Conversion, 7/12) : cas réel du second passage.
   Les 7 produits « noel » sont posés sur Instagram, Facebook et le blog du 10/12 ;
   le blog de Noël du 17/12 restait sans produit. */
const JUL = { code: 'jul', year: 2026, date_debut: '2026-12-24', date_pic: '2026-12-25', name_fr: 'Noël', lead_days: 14, sujets: [], products_tags: ['noel'], content_angles: ['Le julbord'] };
const noel = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(c => P(c, { tags: ['noel'] }));
const posesNoel = [
  { dedupe_key: 'cal:instagram:2026-12-08', jour: '2026-12-08', canal: 'instagram', evenement_code: 'lucia', produit_ids: [id('a')] },
  { dedupe_key: 'cal:facebook:2026-12-09', jour: '2026-12-09', canal: 'facebook', evenement_code: 'lucia', produit_ids: [id('b')] },
  { dedupe_key: 'cal:blog:2026-12-10', jour: '2026-12-10', canal: 'blog', evenement_code: 'lucia', produit_ids: [id('c'), id('d'), id('e')] },
  { dedupe_key: 'cal:instagram:2026-12-15', jour: '2026-12-15', canal: 'instagram', evenement_code: 'jul', produit_ids: [id('f')] },
  { dedupe_key: 'cal:facebook:2026-12-16', jour: '2026-12-16', canal: 'facebook', evenement_code: 'jul', produit_ids: [id('g')] },
];

test('planifier : le blog de Noël du 17/12 reprend des produits montrés sur les réseaux, jamais ceux du blog du 10/12', () => {
  const plan = C.planifier({ du: '2026-12-17', horizon: 8, rythme: { blog: [4] }, evenements: [JUL], produits: noel, recherches: [], existants: posesNoel, reposJours: 21 });
  assert.deepEqual(plan.map(c => c.dedupe_key), ['cal:blog:2026-12-17', 'cal:blog:2026-12-24']);
  const [j17, j24] = plan;
  assert.equal(j17.theme, 'evenement'); assert.equal(j17.evenement_code, 'jul');
  assert.ok(j17.produit_ids.length >= 1, 'au moins un produit le 17/12');
  assert.deepEqual(j17.produit_ids, [id('a'), id('b'), id('f')], 'montrés sur les réseaux : permis');
  assert.deepEqual(j24.produit_ids, [id('g')], 'le dernier produit des réseaux encore absent du blog');
  for (const c of plan) for (const x of [id('c'), id('d'), id('e')]) assert.ok(!c.produit_ids.includes(x), 'blog du 10/12 au repos');
});

test('planifier : un produit jamais dans deux articles de blog à moins de 21 jours', () => {
  const produits = ['a', 'b', 'c', 'd'].map(c => P(c, { tags: ['noel'], is_bestseller: true, is_new: true }));
  const plan = C.planifier({ du: '2026-12-01', horizon: 56, rythme: C.RYTHME_DEFAUT, evenements: [EV, JUL], produits, recherches: [], existants: [], reposJours: 21 });
  const blogs = plan.filter(c => c.canal === 'blog');
  assert.ok(blogs.some(c => c.theme === 'evenement' && c.produit_ids.length), 'au moins un article de temps fort avec produits');
  for (const a of blogs) for (const b of blogs) {
    if (a === b) continue;
    const ecart = Math.abs(Date.parse(a.jour) - Date.parse(b.jour)) / 86_400_000;
    if (ecart < 21) assert.deepEqual(a.produit_ids.filter(x => b.produit_ids.includes(x)), [], `${a.jour} / ${b.jour}`);
  }
});

test('planifier : repos des réseaux inchangé (Instagram et Facebook ensemble, blog compris)', () => {
  // Sur les réseaux, un produit déjà montré (réseaux ou blog) reste au repos 21 jours.
  const existants = [
    { dedupe_key: 'cal:instagram:2026-12-08', jour: '2026-12-08', canal: 'instagram', evenement_code: null, produit_ids: [id('a')] },
    { dedupe_key: 'cal:blog:2026-12-10', jour: '2026-12-10', canal: 'blog', evenement_code: 'lucia', produit_ids: [id('b')] },
  ];
  const produits = ['a', 'b', 'c'].map(c => P(c, { tags: ['noel'], is_bestseller: true, is_new: true }));
  // 09/12 → 28/12 : a (08/12) et b (10/12) restent dans leurs 21 jours.
  const plan = C.planifier({ du: '2026-12-09', horizon: 20, rythme: { instagram: [2, 5], facebook: [3] }, evenements: [EV, JUL], produits, recherches: [], existants, reposJours: 21 });
  const montres = plan.flatMap(c => c.produit_ids);
  assert.ok(!montres.includes(id('a')), 'a, montré sur Instagram le 8 : au repos sur Facebook et Instagram');
  assert.ok(!montres.includes(id('b')), 'b, dans le blog du 10 : au repos sur les réseaux');
  assert.equal(montres.filter(x => x === id('c')).length, 1, 'c une seule fois sur 21 jours');
  // Un article de blog hors temps fort ne reprend pas non plus un produit des réseaux.
  const blog = C.planifier({ du: '2027-03-01', horizon: 7, rythme: { blog: [4] }, evenements: [], produits: [P('a', { is_bestseller: true })], recherches: [],
    existants: [{ dedupe_key: 'cal:instagram:2027-02-27', jour: '2027-02-27', canal: 'instagram', evenement_code: null, produit_ids: [id('a')] }], reposJours: 21 });
  assert.deepEqual(blog, []);
});

test('adresse de fiche : slug figé valide, sinon calculée comme le site', () => {
  assert.equal(M.cheminFiche(P('a')), '/produit/produit-a-aaaaaaaa');
  assert.equal(M.cheminFiche(P('a', { slug: null, name_fr: 'Kexchoklad – gaufrette chocolatée' })), '/produit/kexchoklad-gaufrette-chocolatee-aaaaaaaa');
  assert.equal(M.cheminFiche(P('a', { slug: 'Pas Un Slug' })), '/produit/produit-fictif-a-aaaaaaaa');
  assert.equal(M.urlProduit(SITE + '/', P('a', { slug: null })), `${SITE}/produit/produit-fictif-a-aaaaaaaa`);
  assert.equal(M.brouillonFiche(P('a', { slug: null, desc_fr: 'Courte.' })).meta.slug, 'produit-fictif-a-aaaaaaaa');
});

test('planifier : sans événement, le blog prend une recherche une seule fois', () => {
  const produits = [P('a', { is_bestseller: true }), P('b', { is_bestseller: true })];
  const plan = C.planifier({ du: '2027-05-03', horizon: 14, rythme: { blog: [4] }, evenements: [], produits, recherches: [{ requete: 'biscottes suédoises', opportunite_id: 'o1', type: 't' }], existants: [], reposJours: 21 });
  assert.equal(plan.length, 2);
  assert.equal(plan[0].theme, 'recherche');
  assert.equal(plan[0].sujet_ref, 'biscottes suédoises');
  assert.match(plan[0].titre, /biscottes suédoises/);
  assert.notEqual(plan[1].theme, 'recherche', 'sujet déjà pris');
});

/* ─── Modèles ─── */

const PRIX = /\d+[,.]?\d*\s?(€|eur|kr)|prix|promo|réduction|livr(é|aison) (en|sous) \d/i;

test('article de blog : liens internes, aucun prix ni promesse, clé dérivée du créneau', () => {
  const c = { jour: '2026-12-10', canal: 'blog', theme: 'evenement', titre: 'Sainte-Lucie : Lussekatter au safran', evenement_code: 'lucia', produit_ids: [id('a')], angle: null, sujet_ref: null, dedupe_key: 'cal:blog:2026-12-10' };
  const b = M.brouillonBlog(c, [P('a', { price: 4.9 })], EV, SITE);
  assert.equal(b.engine, 'BLG'); assert.equal(b.canal, 'blog'); assert.equal(b.type, 'article_saisonnier');
  assert.equal(b.dedupe_key, 'red:cal:blog:2026-12-10');
  assert.match(b.corps, /\(https:\/\/www\.example\.com\/produit\/produit-a-aaaaaaaa\)/);
  assert.doesNotMatch(b.corps, PRIX);
  assert.ok(b.meta.meta_description.length <= 155 && b.meta.meta_title.length <= 60);
  assert.equal(b.meta.slug, 'sainte-lucie-lussekatter-au-safran');
});

test('lot : ni origine ni poids affichés (poids brut, composition hétérogène)', () => {
  const lot = P('a', { tags: ['box'], weight: '1,8 kg', origin_fr: 'Suède' });
  assert.doesNotMatch(M.paragrapheProduit(lot, SITE), /Format|Origine|1,8 kg/);
  assert.equal(M.titreMerchant, undefined, 'aucun titre Shopping concurrent de titleOf');
  assert.equal(M.propositionSnippet, undefined, 'aucun titre de page concurrent de titreSeo');
});

test('article de temps fort sans produit libre : aucune idée promise, « à compléter »', () => {
  const c = { jour: '2026-12-10', canal: 'blog', theme: 'evenement', titre: 'Sainte-Lucie : Lussekatter au safran', evenement_code: 'lucia', produit_ids: [], angle: null, sujet_ref: null, dedupe_key: 'cal:blog:2026-12-10' };
  const b = M.brouillonBlog(c, [], EV, SITE);
  assert.doesNotMatch(b.corps, /Voici quelques idées/);
  assert.match(b.corps, /_À compléter : produits du temps fort/);
  assert.doesNotMatch(b.meta.meta_description, /idées/);
  assert.match(M.brouillonBlog(c, [P('a')], EV, SITE).corps, /Voici quelques idées/);
});

test('article sur une recherche : aucune affirmation non mesurée', () => {
  const c = { jour: '2026-12-10', canal: 'blog', theme: 'recherche', titre: 'Biscottes suédoises : le guide', evenement_code: null, produit_ids: [], angle: null, sujet_ref: 'biscottes suédoises', dedupe_key: 'cal:blog:2026-12-10' };
  const b = M.brouillonBlog(c, [], null, SITE);
  assert.match(b.corps, /Vous cherchez « biscottes suédoises » \?/);
  assert.doesNotMatch(b.corps, /nombreu|beaucoup de|de plus en plus|tendance/i);
  assert.match(b.corps, /À compléter/);
  assert.equal(b.type, 'article_seo');
});

test('publication Instagram : lien suivi en métadonnée, « lien dans la bio », mots-dièse ≤ 10', () => {
  const c = { jour: '2026-12-08', canal: 'instagram', theme: 'incontournable', titre: 'Un incontournable suédois : Produit fictif A', evenement_code: null, produit_ids: [id('a')], angle: null, sujet_ref: null, dedupe_key: 'cal:instagram:2026-12-08' };
  const b = M.brouillonSocial(c, P('a', { tags: ['bonbons', 'box', 'masque-rupture', 'réglisse salée'] }), null, SITE);
  assert.equal(b.engine, 'CSE');
  assert.match(b.corps, /Lien dans la bio\./);
  assert.match(b.meta.lien, /utm_source=instagram&utm_medium=social&utm_campaign=cal-2026-12-08$/);
  assert.ok(b.meta.hashtags.length <= 10);
  assert.ok(b.meta.hashtags.includes('#reglissesalee'));
  assert.ok(!b.meta.hashtags.some(h => /box|masque/.test(h)), 'tags techniques exclus');
  assert.ok(b.corps.length <= 2200);
});

test('description de fiche : rien d’inventé ; trop peu de matière → aucun brouillon', () => {
  const b = M.brouillonFiche(P('a', { desc_fr: 'Court.' }));
  assert.equal(b.dedupe_key, `fiche:desc:${id('a')}`);
  assert.match(b.corps, /Fabriqué par Fabricant fictif\. Origine : Suède\./);
  assert.equal(M.brouillonFiche({ id: 'x', name_fr: 'X' }), null);
});

/* ─── Fiches ─── */

test('audit de fiche : gravités et règle INCO pour les denrées seulement (rayon, comme le front)', () => {
  const codes = (p) => F.auditerFiche(p, 250).map(d => d.code).sort();
  assert.deepEqual(codes(P('a')), []);
  assert.deepEqual(codes(P('a', { ingredients_fr: '', allergens_fr: '', desc_fr: 'Court.' })), ['composition_absente', 'description_courte']);
  for (const categorie of F.RAYONS_MAISON) {
    assert.deepEqual(codes(P('a', { categorie, ingredients_fr: '', allergens_fr: '', weight: '', origin_fr: '' })), [], `${categorie} : ni composition, ni origine exigées`);
  }
  // Le nom ne décide pas : une denrée nommée comme un objet reste une denrée.
  assert.deepEqual(codes(P('a', { name_fr: 'Serviette fictive', categorie: 'bonbons', ingredients_fr: '', allergens_fr: '', origin_fr: '' })), ['composition_absente', 'origine_absente']);
  assert.equal(F.estDenree(P('a', { categorie: null })), true, 'sans rayon : traité comme denrée (règle la plus stricte)');
  // Le poids n'est pas jugé ici (anomalie produit_sans_poids de Supply).
  assert.deepEqual(codes(P('a', { weight: '' })), []);
  assert.deepEqual(codes(P('a', { tags: ['box'], ingredients_fr: '', allergens_fr: '', ean: '', origin_fr: '' })), [], 'lot : composition sur les fiches des produits');
  assert.deepEqual(F.auditerFiche(P('a', { is_active: false, image_url: null }), 250), []);
  const liste = F.fichesAProposer([P('a'), P('b', { image_url: null }), P('c', { desc_fr: 'x', desc_en: '', desc_sv: '' })], 250);
  assert.deepEqual(liste.map(x => [x.produit.id, x.gravite]), [[id('b'), 3], [id('c'), 4]].sort((x, y) => y[1] - x[1]));
});

/* ─── Maillage ─── */

test('liens internes : même site (www ou non), sans ressources, requête gardée pour /boutique seulement', () => {
  assert.equal(L.cheminInterne('/produit/x/', SITE), '/produit/x');
  assert.equal(L.cheminInterne('https://example.com/faq.html', SITE), '/faq');
  assert.equal(L.cheminInterne('https://autre.fr/x', SITE), null);
  assert.equal(L.cheminInterne('/img/a.webp', SITE), null);
  assert.equal(L.cheminInterne('mailto:x@example.com', SITE), null);
  assert.equal(L.cheminInterne('/boutique?cat=noel', SITE), '/boutique?cat=noel');
  assert.equal(L.cheminInterne('/produit/x?utm_source=a', SITE), '/produit/x');
  const html = `<a href="/produit/a">A</a><a class="x" href='/produit/b'>B</a><a href="/produit/a#avis">A</a><link href="/style.css">`;
  assert.deepEqual(L.liensInternes(html, SITE).sort(), ['/produit/a', '/produit/b']);
  assert.deepEqual(L.adressesSitemap('<urlset><url><loc> https://www.example.com/a?x=1&amp;y=2 </loc></url></urlset>'), ['https://www.example.com/a?x=1&y=2']);
});

test('fiches peu liées : une page ne compte pas pour elle-même ni deux fois', () => {
  const pages = [
    { chemin: '/', liens: ['/produit/a', '/produit/b'] },
    { chemin: '/faq', liens: ['/produit/a', '/produit/a'] },
    { chemin: '/produit/c', liens: ['/produit/c', '/produit/a'] },
  ];
  const r = L.fichesPeuLiees(pages, ['/produit/a', '/produit/b', '/produit/c'], 2);
  assert.deepEqual(r, [{ chemin: '/produit/c', sources: [] }, { chemin: '/produit/b', sources: ['/'] }]);
});

/* ─── Rapport ─── */

test('rapport : alertes et natures', () => {
  const r = R.assemblerRapport({
    jour: '2026-12-08', ventes: { hier: null, sept_jours: null }, opportunites: [], actions_en_attente: 2,
    brouillons: [{ canal: 'blog', a_relire: 1 }, { canal: 'instagram', a_relire: 2 }],
    taches: [{ code: 'seo.fiches', statut: 'erreur', message: 'x', a: null }, { code: 'red.calendrier', statut: 'ok', message: null, a: null }],
    sources: [
      { source: 'gsc', derniere_reussite: '2026-12-01T05:00:00Z', fraicheur_jours: 3, configuree: true },
      { source: 'ga4', derniere_reussite: '2026-12-08T05:00:00Z', fraicheur_jours: 3, configuree: true },
      { source: 'trends', derniere_reussite: null, fraicheur_jours: 7, configuree: false },
    ],
    ia: { depense_mois_usd: 6, plafond_usd: 7, actif: true },
  });
  assert.deepEqual(r.alertes, [
    '1 tâche(s) en erreur : seo.fiches',
    'Source gsc périmée (dernière réussite : 2026-12-01T05:00:00Z)',
    '3 brouillon(s) à relire',
    '2 action(s) en attente de votre décision',
    'Dépense IA à 86 % de l’enveloppe du mois',
  ]);
  assert.deepEqual(r.natures, { ventes: 'manquant', actions_en_attente: 'reel', ia: 'reel' });
});

test('ventes du rapport : web et caisse séparés, nombre et montant sur les seules commandes en euros', () => {
  const v = D.bilanVentes([
    { total: 10.5, currency: 'eur', canal: 'web' }, { total: 20, currency: 'EUR', canal: 'caisse' },
    { total: 5, currency: 'sek', canal: 'web' }, { total: 1.1, canal: null },
  ]);
  assert.deepEqual(v, { commandes: 3, total_eur: 31.6, web: { commandes: 2, total_eur: 11.6 }, caisse: { commandes: 1, total_eur: 20 }, hors_eur: 1 });
  assert.match(D.PERIMETRE_VENTES, /en euros \(web et caisse\)/); assert.match(D.PERIMETRE_VENTES, /remboursements non déduits/);
});

test('sujets de blog : sources de demande publiques seulement', () => {
  const s = (par_source) => D.sourcesPubliques({ demande: { par_source } });
  assert.equal(s({ gsc: 3 }), true);
  assert.equal(s({ gsc: 3, trends_api: 1 }), true);
  assert.equal(s({ gsc: 3, suggestions_clients: 1 }), false, 'une demande de client ne nourrit pas un article');
  for (const k of ['alertes_stock', 'paniers_agregats', 'wikipedia_vues']) assert.equal(s({ [k]: 1 }), false, k);
  assert.equal(s({}), false);
  assert.equal(D.sourcesPubliques(null), false);
});

/* ─── Passerelle IA ─── */

const BROUILLON = { engine: 'BLG', canal: 'blog', type: 'article_produit', sujet_ref: null, dedupe_key: 'red:x', titre: 'Titre fictif', corps: 'Corps', langue: 'fr', meta: {}, prevu_le: null };

test('passerelle coupée : aucun appel, le modèle reste', async () => {
  let appels = 0;
  const r = await I.rediger('sc', BROUILLON, {}, { 'ia.actif': false }, async () => { appels++; throw new Error('ne doit pas être appelé'); });
  assert.equal(appels, 0);
  assert.equal(r.source, 'modele'); assert.equal(r.motif, 'passerelle_inactive'); assert.equal(r.cout_usd, 0);
  assert.equal(r.brouillon, BROUILLON);
});

test('passerelle active : sortie appliquée, gamme bornée, schéma borné', async () => {
  let demande;
  const r = await I.rediger('sc', BROUILLON, { produits: [] }, { 'ia.actif': true, 'red.gamme': 'gpt' }, async (d) => {
    demande = d;
    return { source: 'ia', valeur: { titre: 'Nouveau titre', corps: 'x'.repeat(400), meta_description: 'y'.repeat(60) }, resultat: { statut: 'genere', modele: 'claude-haiku-5-5', cout_usd: 0.004, usage_id: 12 } };
  });
  assert.equal(demande.gamme, 'haiku', 'gamme inconnue → haiku');
  assert.equal(demande.engine, 'BLG'); assert.equal(demande.tache, 'red.blog'); assert.equal(demande.max_tokens, 3000);
  assert.equal(r.source, 'ia'); assert.equal(r.brouillon.titre, 'Nouveau titre'); assert.equal(r.brouillon.meta.meta_description, 'y'.repeat(60));
  assert.equal(r.cout_usd, 0.004); assert.equal(r.usage_id, 12);
  // Chaque chaîne bornée, chaque liste bornée (exigence de la passerelle).
  const verifier = (s) => {
    if (s.type === 'string') assert.ok(Number.isInteger(s.maxLength));
    if (s.type === 'array') { assert.ok(Number.isInteger(s.maxItems)); verifier(s.items); }
    if (s.type === 'object') Object.values(s.properties).forEach(verifier);
  };
  Object.values(I.SCHEMAS).forEach(verifier);
});

test('passerelle active mais refus (budget) : repli sur le modèle, motif gardé', async () => {
  const r = await I.rediger('sc', BROUILLON, {}, { 'ia.actif': true }, async (_d, repli) => ({ source: 'repli', valeur: repli(), resultat: { statut: 'non_genere', motif: 'budget_epuise' } }));
  assert.equal(r.source, 'modele'); assert.equal(r.motif, 'budget_epuise'); assert.equal(r.brouillon, BROUILLON);
});

test('canal sans IA (seo, merchant) : aucune demande', () => {
  assert.equal(I.demandeRedaction('sc', { ...BROUILLON, canal: 'seo' }, {}), null);
  const s = I.appliquerSortie({ ...BROUILLON, canal: 'instagram' }, { legende: ' Légende ', hashtags: ['fika', '#suede'] });
  assert.equal(s.corps, 'Légende\n\n#fika #suede');
});

/* ─── Corrections préparées ─── */

const indexDe = (...ps) => new Map(ps.flatMap(p => [[p.id.toLowerCase(), p], [p.id.slice(0, 8), p]]));

test('mots absents : sans accents, sans mots vides, sous-chaîne acceptée', () => {
  assert.deepEqual(K.motsAbsents('réglisse salée', 'Reglisse salee forte'), []);
  assert.deepEqual(K.motsAbsents('bonbons de la Suède', 'Bonbons acidulés'), ['suede']);
  assert.deepEqual(K.motsAbsents('bonbon fictif', 'Bonbons fictifs'), []);
  assert.deepEqual(K.requetesDe({ requetes: [{ query: ' a  b ' }, 'c', { requete: 'd' }, null] }), ['a b', 'c', 'd']);
});

test('extrait peu cliqué : diagnostic de la fiche, aucun titre proposé ; rien si rien ne manque', () => {
  const a = P('a');
  const index = indexDe(a);
  const o = (x) => ({ id: 'o1', type: 'seo.snippet_ctr', subject_ref: `${SITE}/produit/${a.slug}`, title: 't', signals: { produit_id: a.id, impressions: 900, clics: 2, position: 3.2, periode: { du: '2026-11-01', au: '2026-11-28' }, ...x } });
  const snip = K.brouillonCorrection(o({ requetes: [{ query: 'bonbon fictif' }, 'autre'] }), index, SITE);
  assert.equal(snip.canal, 'seo'); assert.equal(snip.engine, 'SEO'); assert.equal(snip.type, 'snippet');
  assert.equal(snip.dedupe_key, `seo:snippet:${SITE}/produit/${a.slug}`);
  assert.match(snip.corps, /Ce qui manque :\n- la requête « bonbon fictif » : « bonbon » absent du nom et du sous-titre/);
  assert.match(snip.corps, /nom \(name_fr, 16 car\.\) : Produit fictif A/);
  assert.equal(snip.meta.title, undefined); assert.equal(snip.meta.description, undefined);
  assert.deepEqual(snip.meta.requetes, ['bonbon fictif', 'autre']);
  assert.equal(K.brouillonCorrection(o({ requetes: ['produit fictif'] }), index, SITE), null, 'la fiche dit déjà tout');
  assert.match(K.brouillonCorrection(o({ requetes: ['produit fictif'] }), indexDe(P('a', { subtitle_fr: '' })), SITE).corps, /- pas de sous-titre/);
  // Les autres pages ne viennent pas du catalogue : pas de brouillon.
  assert.equal(K.brouillonCorrection({ id: 'o2', type: 'seo.snippet_ctr', subject_ref: `${SITE}/faq`, title: 't', signals: { requetes: ['epicerie scandinave'] } }, index, SITE), null);
});

test('corrections : indexation, fiches Merchant sans titre concurrent, qualité', () => {
  const a = P('a');
  const index = indexDe(a, P('b', { manufacturer: '', weight: '' }));
  const idx = K.brouillonCorrection({ id: 'o3', type: 'seo.indexation', subject_ref: `${SITE}/x`, title: 'Page non indexée : /x', signals: { verdict: 'NEUTRAL', couverture: 'Crawled - currently not indexed', action: 'Enrichir la page.' } }, index, SITE);
  assert.match(idx.corps, /Enrichir la page\./);
  assert.equal(K.brouillonCorrection({ id: 'o4', type: 'shp.sans_clic', subject_ref: a.id, title: 't', signals: { titre_google: 'Produit fictif A', impressions: 300 } }, index, SITE), null, 'fiche complète : rien à préparer');
  const sansSousTitre = P('c', { subtitle_fr: '' });
  assert.equal(K.brouillonCorrection({ id: 'o4b', type: 'shp.sans_clic', subject_ref: sansSousTitre.id, title: 't', signals: {} }, indexDe(sansSousTitre), SITE), null, 'le sous-titre n’entre pas dans le titre Shopping');
  const b = K.brouillonCorrection({ id: 'o5', type: 'shp.sans_clic', subject_ref: id('b'), title: 't', signals: { titre_google: 'Produit fictif B', impressions: 300 } }, index, SITE);
  assert.equal(b.canal, 'merchant'); assert.equal(b.engine, 'SHP'); assert.equal(b.type, 'fiche_merchant');
  assert.equal(b.dedupe_key, `merchant:fiche:${id('b')}`);
  assert.match(b.corps, /fabricant \(manufacturer\) vide/); assert.match(b.corps, /poids \(weight\) vide/);
  assert.equal(b.meta.propose, undefined, 'aucun titre proposé : titleOf (flux) le tire de la fiche');
  const q = K.brouillonCorrection({ id: 'o6', type: 'shp.qualite', subject_ref: 'image_too_small', title: 'Qualité', signals: { code: 'image_too_small', attribut: 'image link', resolution: 'Use larger images', offres: [a.id.slice(0, 8), 'zzzz'] } }, index, SITE);
  assert.match(q.corps, /Produit fictif A/); assert.match(q.corps, /offre zzzz/);
  assert.equal(q.dedupe_key, 'merchant:shp.qualite:image_too_small:image link:2');
  assert.equal(K.brouillonCorrection({ id: 'o7', type: 'shp.masques', subject_ref: null, title: 't', signals: {} }, index, SITE), null);
});

/* ─── Décisions et lectures ─── */

test('transitions : publié est final, rejeté ne revient qu’en brouillon', () => {
  assert.deepEqual(A.TRANSITIONS.publie, []);
  assert.deepEqual(A.TRANSITIONS.rejete, ['brouillon']);
  assert.ok(A.TRANSITIONS.brouillon.includes('valide') && !A.TRANSITIONS.brouillon.includes('publie'), 'on ne publie qu’un brouillon validé');
});

test('catalogue lu sans coût ; angles normalisés', () => {
  assert.doesNotMatch(D.CHAMPS_PRODUIT, /cost|price|reorder|stock_alert/);
  assert.deepEqual(D.anglesTexte(['  Julbord ', { titre: 'Glögg' }, { autre: 1 }, 3]), ['Julbord', 'Glögg']);
  assert.deepEqual(D.anglesTexte(null), []);
});
