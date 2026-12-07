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
  // Facebook le 9 : a est au repos, aucun autre produit « noel » → rotation.
  assert.notEqual(plan[1].theme, 'evenement');
  assert.equal(plan[1].produit_ids.includes(id('a')), false);
  // Blog le 10 : événement sans produit libre, permis pour le blog.
  assert.equal(plan[2].theme, 'evenement');
  assert.deepEqual(plan[2].produit_ids, []);
  // Un produit n'apparaît qu'une fois sur la semaine (repos 21 j).
  const tous = plan.flatMap(c => c.produit_ids);
  assert.equal(new Set(tous).size, tous.length);
  // Ré-exécution avec les créneaux posés : rien de nouveau.
  const deja = plan.map(c => ({ dedupe_key: c.dedupe_key, jour: c.jour, produit_ids: c.produit_ids, sujet_ref: c.sujet_ref, evenement_code: c.evenement_code, canal: c.canal }));
  assert.deepEqual(C.planifier({ ...entree, existants: deja }), []);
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
  assert.doesNotMatch(M.paragrapheProduit(lot, SITE), /Format|Origine/);
  assert.doesNotMatch(M.titreMerchant(lot), /1,8 kg/);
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

test('titre et description de page dans les longueurs Google', () => {
  const s = M.propositionSnippet(P('a', { name_fr: 'Un nom de produit fictif vraiment très long pour dépasser la limite – variante' }));
  assert.ok(s.title.length <= 60, s.title);
  assert.ok(s.description.length <= 155);
  assert.ok(M.titreMerchant(P('a', { name_fr: 'x'.repeat(200) })).length <= 150);
  assert.equal(M.titreMerchant(P('a', { manufacturer: 'Produit' })), 'Produit fictif A – 100 g – Suède', 'marque déjà dans le nom : pas répétée');
});

/* ─── Fiches ─── */

test('audit de fiche : gravités et règle INCO pour les denrées seulement', () => {
  const codes = (p) => F.auditerFiche(p, 250).map(d => d.code).sort();
  assert.deepEqual(codes(P('a')), []);
  assert.deepEqual(codes(P('a', { ingredients_fr: '', allergens_fr: '', desc_fr: 'Court.' })), ['composition_absente', 'description_courte']);
  assert.deepEqual(codes(P('a', { name_fr: 'Serviette fictive', ingredients_fr: '', weight: '', origin_fr: '' })), [], 'objet : ni composition, ni poids, ni origine exigés');
  assert.deepEqual(codes(P('a', { tags: ['box'], ingredients_fr: '', ean: '' })), [], 'lot : composition sur les fiches des produits');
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

test('corrections : extrait, indexation, titre Merchant, fiches Merchant', () => {
  const a = P('a', { manufacturer: 'Marque' });
  const index = new Map([[a.id.toLowerCase(), a], [a.id.slice(0, 8), a]]);
  const snip = K.brouillonCorrection({ id: 'o1', type: 'seo.snippet_ctr', subject_ref: `${SITE}/produit/${a.slug}`, title: 't', signals: { produit_id: a.id, impressions: 900, clics: 2, position: 3.2, requetes: [{ query: 'bonbon fictif' }, 'autre'], periode: { du: '2026-11-01', au: '2026-11-28' } } }, index, index, SITE);
  assert.equal(snip.canal, 'seo'); assert.equal(snip.engine, 'SEO');
  assert.ok(snip.meta.title.length <= 60 && snip.meta.description.length <= 155);
  assert.deepEqual(snip.meta.requetes, ['bonbon fictif', 'autre']);
  const page = K.brouillonCorrection({ id: 'o2', type: 'seo.snippet_ctr', subject_ref: `${SITE}/faq`, title: 't', signals: { requetes: ['epicerie scandinave'] } }, index, index, SITE);
  assert.equal(page.meta.title, 'Epicerie scandinave | Swedish Cravings');
  const idx = K.brouillonCorrection({ id: 'o3', type: 'seo.indexation', subject_ref: `${SITE}/x`, title: 'Page non indexée : /x', signals: { verdict: 'NEUTRAL', couverture: 'Crawled - currently not indexed', action: 'Enrichir la page.' } }, index, index, SITE);
  assert.match(idx.corps, /Enrichir la page\./);
  const titre = K.brouillonCorrection({ id: 'o4', type: 'shp.sans_clic', subject_ref: a.id, title: 't', signals: { titre_google: 'Produit fictif A', impressions: 300 } }, index, index, SITE);
  assert.equal(titre.canal, 'merchant'); assert.equal(titre.engine, 'SHP');
  assert.equal(titre.meta.propose, 'Marque Produit fictif A – 100 g – Suède');
  assert.equal(K.brouillonCorrection({ id: 'o5', type: 'shp.sans_clic', subject_ref: a.id, title: 't', signals: { titre_google: 'Marque Produit fictif A – 100 g – Suède' } }, index, index, SITE), null, 'déjà bon');
  const q = K.brouillonCorrection({ id: 'o6', type: 'shp.qualite', subject_ref: 'image_too_small', title: 'Qualité', signals: { code: 'image_too_small', attribut: 'image link', resolution: 'Use larger images', offres: [a.id.slice(0, 8), 'zzzz'] } }, index, index, SITE);
  assert.match(q.corps, /Produit fictif A/); assert.match(q.corps, /offre zzzz/);
  assert.equal(q.dedupe_key, 'merchant:shp.qualite:image_too_small:image link:2');
  assert.equal(K.brouillonCorrection({ id: 'o7', type: 'shp.masques', subject_ref: null, title: 't', signals: {} }, index, index, SITE), null);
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
