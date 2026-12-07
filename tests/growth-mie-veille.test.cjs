const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs, racine } = require('./growth/charger-ts.cjs');

/* MIE : veille concurrentielle (migration 118). Données fictives et
   réponses SIMULÉES uniquement : aucun site concurrent ni aucune API
   Google n'est appelé. */

const supabaseVide = { '@/lib/supabase': { supabaseAdmin: {} } };
const Q = chargerTs('src/lib/growth/marche/veille/quantite.ts');
const R = chargerTs('src/lib/growth/marche/veille/robots.ts');
const O = chargerTs('src/lib/growth/marche/veille/offre.ts');
const S = chargerTs('src/lib/growth/marche/veille/sites.ts');
const M = chargerTs('src/lib/growth/marche/veille/merchant.ts');
const P = chargerTs('src/lib/growth/marche/veille/positionnement.ts', supabaseVide);
const RA = chargerTs('src/lib/growth/marche/veille/rapport.ts', supabaseVide);

/* ─── Quantités et prix au kilo ───────────────────────────────── */

test('quantité nette : lots, unités, virgules, noms de produit', () => {
  assert.deepEqual(Q.lireQuantite('16x22g'), { quantite: 352, unite: 'g', unites: 16 }, 'un lot compte en entier');
  assert.deepEqual(Q.lireQuantite('22 g × 16'), { quantite: 352, unite: 'g', unites: 16 });
  assert.deepEqual(Q.lireQuantite('1,2 kg'), { quantite: 1200, unite: 'g', unites: 1 });
  assert.deepEqual(Q.lireQuantite('6 x 33 cl'), { quantite: 1980, unite: 'ml', unites: 6 });
  assert.deepEqual(Q.lireQuantite('Daim 460 g'), { quantite: 460, unite: 'g', unites: 1 });
  assert.deepEqual(Q.lireQuantite('Box 200 g'), { quantite: 200, unite: 'g', unites: 1 }, '« box » n’est pas un lot');
  assert.deepEqual(Q.lireQuantite('Saft 1 l'), { quantite: 1000, unite: 'ml', unites: 1 });
  assert.equal(Q.lireQuantite('Marabou 2 pièces'), null);
  assert.equal(Q.lireQuantite('2000 kg'), null, 'au-delà de 100 kg : rejeté');
  assert.equal(Q.lireQuantite(null), null);
  assert.equal(Q.prixAuKiloLitre(4.6, Q.lireQuantite('460 g')), 10);
  assert.equal(Q.prixAuKiloLitre(4.6, null), null);
});

/* ─── robots.txt ──────────────────────────────────────────────── */

test('robots.txt : groupe nommé, règle la plus longue, Allow à égalité, motifs, délai', () => {
  const txt = [
    'User-agent: *', 'Disallow: /checkout', 'Disallow: /*.json$', 'Allow: /checkout/aide', 'Crawl-delay: 12', '',
    'User-agent: ClaudeBot', 'Disallow: /',
  ].join('\n');
  const r = R.lireRobots(txt, 'MIE-Veille/1.0');
  assert.equal(r.autorise('/p/daim'), true);
  assert.equal(r.autorise('/checkout/panier'), false);
  assert.equal(r.autorise('/checkout/aide'), true, 'règle Allow plus longue');
  assert.equal(r.autorise('/api/x.json'), false, 'motif * et $');
  assert.equal(r.autorise('/api/x.json?v=1'), true);
  assert.equal(r.delaiS, 12);
  assert.match(r.resume, /groupe \*.*délai 12 s/);
  assert.equal(R.lireRobots(txt, 'ClaudeBot/1.0').autorise('/p/daim'), false, 'groupe nommé prioritaire');
  assert.equal(R.lireRobots('User-agent: *\nDisallow: /a\nAllow: /a', 'x').autorise('/a'), true, 'égalité : Allow');
  assert.equal(R.lireRobots('User-agent: *\nDisallow:', 'x').autorise('/tout'), true, 'Disallow vide');
  assert.equal(R.robotsDepuisStatut(404, '', 'x').autorise('/p'), true, '4xx : tout est permis');
  const panne = R.robotsDepuisStatut(503, '', 'x');
  assert.equal(panne.lisible, false);
  assert.equal(panne.autorise('/p'), false, '5xx : rien n’est lu');
});

test('robots.txt : groupe retenu sur le jeton produit seul, quel que soit le reste de l’en-tête', () => {
  const ua = S.AGENT_DEFAUT;
  assert.match(ua, /^MIE-Veille\/1\.0 \(\+https:\/\/www\.swedishcravings\.fr\/contact\.html\)$/, 'robot déclaré, avec contact');
  const piege = 'User-agent: *\nDisallow: /prive\n\nUser-agent: https\nUser-agent: www\nUser-agent: contact\nDisallow: /';
  assert.equal(R.lireRobots(piege, ua).autorise('/p/daim'), true, 'l’adresse de contact ne fait pas retenir « https », « www » ni « contact »');
  assert.equal(R.lireRobots(piege, ua).autorise('/prive'), false, 'groupe « * » appliqué');
  const nomme = 'User-agent: *\nAllow: /\n\nUser-agent: mie-veille\nDisallow: /p/';
  assert.equal(R.lireRobots(nomme, ua).autorise('/p/daim'), false, 'groupe nommé MIE-Veille, casse ignorée');
  assert.equal(R.lireRobots('User-agent: MIE-Veille/2.0\nDisallow: /', ua).autorise('/x'), false, 'version ignorée des deux côtés');
  assert.equal(R.lireRobots('User-agent: MIE\nDisallow: /\n\nUser-agent: *\nAllow: /', ua).autorise('/x'), true, 'un préfixe n’est pas notre jeton');
});

/* ─── Données structurées d'une page produit ──────────────────── */

const jsonld = (o) => `<html><head><script type="application/ld+json">${JSON.stringify(o)}</script></head><body></body></html>`;

test('offre : JSON-LD Product, @graph, AggregateOffer, prix barré, disponibilité, poids', () => {
  const a = O.lireOffre(jsonld({
    '@context': 'https://schema.org', '@type': 'Product', name: 'Daim 460 g', gtin13: '7310511211232',
    weight: { '@type': 'QuantitativeValue', value: 0.46, unitCode: 'KGM' },
    offers: { '@type': 'Offer', price: '5.60', priceCurrency: 'EUR', availability: 'https://schema.org/InStock',
      priceSpecification: [{ '@type': 'UnitPriceSpecification', priceType: 'https://schema.org/StrikethroughPrice', price: 6.5 }] },
  }));
  assert.deepEqual(a, { nom: 'Daim 460 g', gtin: '7310511211232', prix: 5.6, devise: 'EUR', prixBarre: 6.5, disponible: true, quantite: { quantite: 460, unite: 'g', unites: 1 } });
  const b = O.lireOffre(jsonld({ '@graph': [{ '@type': 'WebPage' }, { '@type': ['Product'], name: 'Kexchoklad 6x40g',
    offers: { '@type': 'AggregateOffer', lowPrice: '49', priceCurrency: 'SEK', availability: 'OutOfStock' } }] }));
  assert.equal(b.prix, 49);
  assert.equal(b.devise, 'SEK');
  assert.equal(b.disponible, false);
  assert.deepEqual(b.quantite, { quantite: 240, unite: 'g', unites: 6 });
  const meta = '<meta property="og:title" content="Salmiak &amp; co 100 g"><meta property="product:price:amount" content="3,20"><meta property="product:price:currency" content="EUR">';
  const c = O.lireOffre(meta);
  assert.equal(c.nom, 'Salmiak & co 100 g');
  assert.equal(c.prix, 3.2);
  assert.equal(c.disponible, null);
  assert.equal(O.lireOffre('<script type="application/ld+json">{pas du json</script>'), null, 'JSON invalide ignoré');
  assert.equal(O.lireOffre('<html></html>'), null);
});

/* ─── Collecte des pages suivies (fetch et horloge simulés) ───── */

function site(pages) {
  const appels = [];
  let t = 1_000_000;
  const attentes = [];
  const reponse = (status, corps = '', entetes = {}) => ({
    status, headers: { get: (k) => entetes[k.toLowerCase()] ?? null }, text: async () => corps,
  });
  return {
    appels, attentes,
    dep: {
      maintenant: () => t,
      attendre: async (ms) => { attentes.push(ms); t += ms; },
      fetch: async (url, init) => {
        appels.push({ url, agent: init.headers['user-agent'], redirect: init.redirect });
        t += 100;
        const p = pages[url];
        if (!p) return reponse(404);
        if (p.erreur) throw new Error(p.erreur);
        return reponse(p.status ?? 200, p.corps ?? '', p.entetes ?? {});
      },
    },
  };
}

const PAGE_DAIM = jsonld({ '@type': 'Product', name: 'Daim 460 g', offers: { price: 5.6, priceCurrency: 'EUR', availability: 'InStock' } });
const PAGES = {
  'https://onfos.de/robots.txt': { corps: 'User-agent: *\nDisallow: /checkout\nCrawl-delay: 12\nUser-agent: ClaudeBot\nDisallow: /' },
  'https://onfos.de/p/daim': { corps: PAGE_DAIM },
  'https://onfos.de/p/redir': { status: 301, entetes: { location: 'https://ailleurs.example/p' } },
  'https://onfos.de/p/interne': { status: 301, entetes: { location: '/p/daim' } },
  'https://onfos.de/p/sek': { corps: jsonld({ '@type': 'Product', name: 'Kexchoklad', offers: { price: 49, priceCurrency: 'SEK' } }) },
  'https://onfos.de/p/usd': { corps: jsonld({ '@type': 'Product', name: 'Daim', offers: { price: 5, priceCurrency: 'USD' } }) },
  'https://onfos.de/p/vide': { corps: '<html>rien</html>' },
  'https://onfos.de/p/panne': { erreur: 'connexion refusée' },
};
const cible = (id, url, product_id = null) => ({ id, competitor_code: 'onfos', url, product_id, sujet_cle: null });
const ONFOS = [{ code: 'onfos', domaine: 'onfos.de', delai_entre_pages_s: 10 }];

test('collecte : robots.txt, délai, domaine, redirections, devises, agent déclaré', async () => {
  const s = site(PAGES);
  const cibles = [
    cible(1, 'https://onfos.de/p/daim', 'pid-1'), cible(2, 'https://onfos.de/checkout/x'), cible(3, 'https://ailleurs.example/p'),
    cible(4, 'https://onfos.de/p/redir'), cible(5, 'https://onfos.de/p/sek'), cible(6, 'https://onfos.de/p/usd'),
    cible(7, 'https://onfos.de/p/vide'), cible(8, 'https://onfos.de/p/interne'), cible(9, 'https://onfos.de/p/panne'),
  ];
  const r = await S.collecterSites(s.dep, ONFOS, cibles, { jour: '2026-12-07', finAvant: Infinity, pagesMax: 30, tauxSek: 0.0926 });
  const etat = Object.fromEntries(r.etats.map(e => [e.id, e.statut]));
  assert.deepEqual(etat, { 1: 'ok', 2: 'robots', 3: 'hors_domaine', 4: 'hors_domaine', 5: 'ok', 6: 'sans_donnees', 7: 'sans_donnees', 8: 'ok', 9: 'erreur' });
  assert.ok(s.appels.every(a => a.agent === S.AGENT_DEFAUT && a.redirect === 'manual'), 'robot déclaré avec contact, redirections contrôlées');
  assert.ok(!s.appels.some(a => a.url.startsWith('https://ailleurs.example')), 'jamais hors du domaine');
  assert.ok(!s.appels.some(a => a.url.includes('/checkout')), 'chemin interdit jamais demandé');
  assert.equal(s.appels[0].url, 'https://onfos.de/robots.txt', 'robots.txt lu en premier');
  assert.ok(s.attentes.length >= 5 && s.attentes.every(ms => ms >= 11_800), 'Crawl-delay de 12 s respecté entre deux pages');
  const daim = r.observations.find(o => o.url === 'https://onfos.de/p/daim');
  assert.equal(daim.product_id, 'pid-1');
  assert.equal(daim.prix_eur, 5.6);
  assert.equal(daim.origine, 'auto');
  assert.equal(daim.quantite_nette, 460);
  assert.equal(r.observations.find(o => o.url === 'https://onfos.de/p/sek').prix_eur, 4.54, '49 kr × 0,0926');
  assert.match(r.robots.onfos.resume, /délai 12 s/);
});

test('collecte : plafond de pages et échéance → pages reportées, robots injoignable → rien', async () => {
  const s = site(PAGES);
  const cibles = [cible(1, 'https://onfos.de/p/daim'), cible(5, 'https://onfos.de/p/sek'), cible(7, 'https://onfos.de/p/vide')];
  const r = await S.collecterSites(s.dep, ONFOS, cibles, { jour: '2026-12-07', finAvant: Infinity, pagesMax: 1, tauxSek: 0.0926 });
  assert.equal(r.etats.length, 1);
  assert.equal(r.restantes, 2);
  const s2 = site(PAGES);
  const r2 = await S.collecterSites(s2.dep, ONFOS, cibles, { jour: '2026-12-07', finAvant: 1_000_000 + 20_000, pagesMax: 30, tauxSek: 0.0926 });
  assert.equal(r2.etats.length, 1, 'robots.txt, 12 s, une page, puis l’attente suivante dépasserait l’échéance');
  assert.equal(r2.restantes, 2);
  const s4 = site(PAGES);
  const r4 = await S.collecterSites(s4.dep, ONFOS, cibles, { jour: '2026-12-07', finAvant: 1_000_000 + 5_000, pagesMax: 30, tauxSek: 0.0926 });
  assert.equal(r4.etats.length, 0, 'le délai compte aussi après la lecture de robots.txt');
  assert.equal(r4.restantes, 3);
  const s3 = site({ ...PAGES, 'https://onfos.de/robots.txt': { status: 503 } });
  const r3 = await S.collecterSites(s3.dep, ONFOS, cibles, { jour: '2026-12-07', finAvant: Infinity, pagesMax: 30, tauxSek: 0.0926 });
  assert.ok(r3.etats.every(e => e.statut === 'robots'), 'robots.txt en erreur : aucune page lue');
  assert.equal(s3.appels.length, 1);
  assert.equal(S.hoteAutorise('http://onfos.de/p', 'onfos.de'), false, 'https seulement');
  assert.equal(S.hoteAutorise('https://onfos.de.evil.example/p', 'onfos.de'), false);
  assert.equal(S.hoteAutorise('https://shop.onfos.de/p', 'onfos.de'), true);
});

/* ─── Google Merchant (réponses simulées au format documenté) ─── */

function google(reponses) {
  const corps = [];
  const fetch = async (url, init) => {
    const b = JSON.parse(init.body);
    corps.push({ url, ...b, auth: init.headers?.Authorization || init.headers?.authorization });
    const vue = /FROM (\w+)/.exec(b.query)[1];
    const pages = reponses[vue] || [{}];
    const page = pages[b.pageToken ? Number(b.pageToken) : 0];
    return { ok: true, status: 200, text: async () => JSON.stringify(page) };
  };
  return { corps, acces: { fetch, token: 'jeton-test', attendre: async () => {} } };
}
const UUID1 = '0b3f6a52-9c1e-4c55-9d7a-1f2e3d4c5b6a';
const UUID2 = '1c4a7b63-ad2f-4d66-8e8b-2a3f4e5d6c7b';
const micros = (eur, devise = 'EUR') => ({ amountMicros: String(Math.round(eur * 1e6)), currencyCode: devise });

test('Merchant : prix de référence et prix suggérés par produit, pagination, devise', async () => {
  const g = google({
    price_competitiveness_product_view: [
      { results: [{ priceCompetitivenessProductView: { offerId: UUID1, title: 'Daim 460 g', price: micros(6.9), benchmarkPrice: micros(5.45) } }], nextPageToken: '1' },
      { results: [
        { priceCompetitivenessProductView: { offerId: UUID2, title: 'Kex', price: micros(3.9), benchmarkPrice: micros(40, 'SEK') } },
        { priceCompetitivenessProductView: { offerId: 'sku-123', title: 'Hors catalogue', price: micros(2) } },
      ] },
    ],
    price_insights_product_view: [{ results: [{ priceInsightsProductView: { offerId: UUID1, suggestedPrice: micros(5.9),
      predictedClicksChangeFraction: 0.12, predictedConversionsChangeFraction: 0.08, effectiveness: 'HIGH' } }] }],
  });
  const refs = await M.lireReferencesPrix(g.acces, '123456');
  assert.equal(refs.length, 2, 'offre hors catalogue (non UUID) ignorée');
  const daim = refs.find(r => r.product_id === UUID1);
  assert.equal(daim.reference, 5.45);
  assert.equal(daim.suggere, 5.9);
  assert.equal(daim.effets.clics, 0.12);
  assert.equal(refs.find(r => r.product_id === UUID2).reference, null, 'référence en SEK écartée');
  assert.equal(g.corps.filter(c => /price_competitiveness/.test(c.query)).length, 2, 'deux pages lues');
  assert.ok(g.corps.every(c => c.url.endsWith('/accounts/123456/reports:search')));
});

test('Merchant : domaines concurrents vus (découverte), le nôtre exclu', async () => {
  const g = google({
    competitive_visibility_competitor_view: [{ results: [
      { competitiveVisibilityCompetitorView: { date: { year: 2026, month: 12, day: 1 }, domain: 'www.Sweetsbysvea.com', isYourDomain: false, rank: 2, pageOverlapRate: 0.4, relativeVisibility: 0.8 } },
      { competitiveVisibilityCompetitorView: { date: { year: 2026, month: 12, day: 2 }, domain: 'sweetsbysvea.com', isYourDomain: false, rank: 3, pageOverlapRate: 0.2 } },
      { competitiveVisibilityCompetitorView: { date: { year: 2026, month: 12, day: 2 }, domain: 'swedishcravings.fr', isYourDomain: true } },
      { competitiveVisibilityCompetitorView: { date: { year: 2026, month: 12, day: 2 }, domain: 'pas un domaine' } },
    ] }],
  });
  const d = await M.lireDomainesConcurrents(g.acces, '123456', '2026-11-09', '2026-12-06', [422]);
  assert.deepEqual(d.map(x => x.domaine), ['sweetsbysvea.com']);
  assert.equal(d[0].jours, 2);
  assert.equal(d[0].rang_moyen, 2.5);
  assert.match(g.corps[0].query, /report_category_id = 422/);
  assert.throws(() => M.requeteVisibilite("2026-01-01' OR 1=1 --", '2026-01-02', 422), /invalide/);
  assert.throws(() => M.requeteVisibilite('2026-01-01', '2026-01-02', 4.2), /invalide/);
});

/* ─── Positionnement (reprend et étend l'ancien D8) ───────────── */

const JOUR = '2026-12-07';
const prod = (x = {}) => ({ id: 'p1', nom: 'Daim', prix: 6.9, prix_base: 6.9, cout: 3, quantite: null, en_stock: true, ...x });
const rel = (code, x = {}) => ({
  competitor_code: code, competitor_nom: code.toUpperCase(), role: 'concurrent', valide: true, actif: true, type: 'produit',
  product_id: 'p1', observe_le: '2026-12-01', prix_eur: 5, prix_barre_eur: null, disponible: true,
  quantite_nette: null, unite_nette: null, frais_livraison_eur: null, seuil_livraison_eur: null, origine: 'manuel', url: null, ...x,
});
const entree = (produits, releves, x = {}) => ({
  jour: JOUR, verifieLe: '2026-12-07T05:30:00.000Z', produits, releves, livraisons: new Map(), economie: new Map(), google: new Map(),
  port: { cout: 4.9, franco: 29 }, reglages: P.REGLAGES_VEILLE_DEFAUT, ...x,
});
const un = (e) => { const r = P.positionner(e); assert.equal(r.length, 1); return r[0]; };

test('baisse : au-dessus du médian, x,90, au-dessus du plancher de marge, R2 jamais appliquée (ex-D8)', () => {
  const releves = [rel('a', { prix_eur: 5.2 }), rel('b', { prix_eur: 5.6 }), rel('c', { role: 'reference_prix', prix_eur: 5.4 })];
  const r = un(entree([prod()], releves, { economie: new Map([['p1', { unites: 30, lignes_c06: 0, lignes_realisees: 0, recette_minor: 0, contribution_minor: 0 }]]) }));
  const x = r.position;
  assert.equal(x.base_comparaison, 'prix_article', 'frais de port inconnus : prix de l’article');
  assert.equal(x.details.median, 5.4);
  assert.equal(x.position, 'plus_cher');
  assert.equal(x.recommandation, 'baisse_possible');
  assert.equal(x.prix_propose_eur, 4.9);
  assert.equal(x.marge_source, 'estimee_cout_achat');
  assert.equal(x.details.marge_apres_eur, 1.9);
  assert.equal(x.effet_90j_eur, -60, '−2 € × 30 unités à volume constant');
  assert.equal(x.seuil_volume_pct, 105.3, 'volume à gagner : 2 ÷ 1,90');
  const o = r.opportunites.find(o => o.type === 'mie.ecart_prix');
  assert.equal(o.risk, 'R2', 'changement de prix : décision du titulaire');
  assert.equal(o.signals.rentabilite.marge_unitaire_eur, 1.9);
  assert.equal(o.signals.prix.sens, 'baisse');
  assert.equal(o.value_90d_eur, 0, 'aucune valeur positive inventée pour une baisse');
  assert.match(o.signals.action_recommandee, /jamais appliquée seule/);
  assert.equal(o.subject_type, 'product');
  assert.equal(o.confidence, 0.8);
  // Plancher : coût 4 ÷ (1 − 25 %) = 5,33 > 4,90 → pas de baisse, motif expliqué.
  const plancher = un(entree([prod({ cout: 4 })], releves)).position;
  assert.equal(plancher.recommandation, 'maintenir');
  assert.match(plancher.details.motifs.join(), /plancher de marge/);
  // Écart sous le seuil de 15 % : rien.
  assert.equal(un(entree([prod({ prix: 6.1, prix_base: 6.1 })], releves)).position.recommandation, 'maintenir');
  // Coût inconnu : pas de proposition (marge impossible à vérifier).
  const inconnu = un(entree([prod({ cout: null })], releves)).position;
  assert.equal(inconnu.recommandation, 'maintenir');
  assert.equal(inconnu.marge_source, 'inconnue');
});

test('promotion : prime le même jour pour la position, jamais pour une baisse', () => {
  const promoMemeJour = [rel('a', { prix_eur: 6.5 }), rel('a', { type: 'promotion', prix_eur: 5, prix_barre_eur: 6.5 }), rel('b', { prix_eur: 5 })];
  const x = un(entree([prod()], promoMemeJour)).position;
  assert.equal(x.details.median, 5, 'la promotion du jour est le prix payé ce jour-là');
  assert.equal(x.details.median_habituel, 5.75, 'prix habituel : le prix barré');
  // Concurrents tous en promotion temporaire : l'ancien D8 alignait à 4,90 ; la veille maintient.
  const promos = [rel('a', { type: 'promotion', prix_eur: 5, prix_barre_eur: 6.9 }), rel('b', { type: 'promotion', prix_eur: 5, prix_barre_eur: 6.9 }), rel('c', { prix_eur: 6.9 })];
  const y = un(entree([prod()], promos)).position;
  assert.equal(y.position, 'plus_cher');
  assert.equal(y.recommandation, 'maintenir', 'jamais d’alignement sur une promotion temporaire');
  // Promotion sans prix barré : son prix habituel est inconnu, elle ne compte pas pour la baisse.
  const sansBarre = un(entree([prod()], [rel('a', { type: 'promotion', prix_eur: 4 }), rel('b', { prix_eur: 6.9 })])).position;
  assert.equal(sansBarre.details.median_habituel, 6.9);
});

test('hausse : nettement moins cher, deux relevés au moins, un cran x,90, toujours sous le médian', () => {
  const releves = [rel('a', { prix_eur: 6 }), rel('b', { prix_eur: 6.2 }), rel('c', { prix_eur: 6.4 })];
  const eco = new Map([['p1', { unites: 30, lignes_c06: 0, lignes_realisees: 0, recette_minor: 0, contribution_minor: 0 }]]);
  const r = un(entree([prod({ prix: 4.9, prix_base: 4.9, cout: 2 })], releves, { economie: eco }));
  const x = r.position;
  assert.equal(x.position, 'moins_cher');
  assert.equal(x.ecart_median_pct, -21);
  assert.equal(x.recommandation, 'hausse_possible');
  assert.equal(x.prix_propose_eur, 5.9, '8 % ne suffit pas pour un cran : x,90 suivant, sous le médian moins 3 %');
  assert.equal(x.effet_90j_eur, 30);
  assert.equal(x.seuil_volume_pct, 25.6, 'rentable tant que le volume baisse de moins de 1 ÷ (2,90 + 1)');
  const o = r.opportunites.find(o => o.type === 'mie.ecart_prix');
  assert.equal(o.value_90d_eur, 30);
  assert.equal(o.signals.prix.sens, 'hausse');
  assert.equal(o.risk, 'R2');
  // Le cran dépasserait le médian moins 3 % (5,82) : rien.
  assert.equal(un(entree([prod({ prix: 4.9, prix_base: 4.9, cout: 2 })], [rel('a', { prix_eur: 6 }), rel('b', { prix_eur: 6 })])).position.recommandation, 'maintenir');
  // Un seul relevé : pas de hausse.
  assert.equal(un(entree([prod({ prix: 4.9, prix_base: 4.9, cout: 2 })], [rel('a', { prix_eur: 6.4 })])).position.recommandation, 'maintenir');
  // Prix élevé : plafond de 8 %.
  const cher = un(entree([prod({ prix: 19.9, prix_base: 19.9, cout: 9 })], [rel('a', { prix_eur: 26 }), rel('b', { prix_eur: 27 })])).position;
  assert.equal(cher.prix_propose_eur, 20.9, '19,90 × 1,08 = 21,49 → 20,90');
});

test('bases de comparaison : prix livré, prix au kilo ; marge réelle C06', () => {
  const livraisons = new Map([['a', { frais: 5.9, seuil: 49 }], ['b', { frais: 4.5, seuil: null }]]);
  const x = un(entree([prod({ prix: 5.9, prix_base: 5.9 })], [rel('a', { prix_eur: 5.5 }), rel('b', { prix_eur: 6 })], { livraisons })).position;
  assert.equal(x.base_comparaison, 'prix_livre');
  assert.equal(x.notre_livre_eur, 10.8, '5,90 + 4,90 sous le franco de 29 €');
  assert.equal(x.livre_min_eur, 10.5);
  assert.equal(x.livre_max_eur, 11.4);
  assert.equal(x.rang, 2);
  // Formats différents : comparaison au kilo.
  const releves200g = [rel('a', { prix_eur: 3, quantite_nette: 200, unite_nette: 'g' }), rel('b', { prix_eur: 3.2, quantite_nette: 200, unite_nette: 'g' })];
  const kilo = un(entree([prod({ quantite: { quantite: 460, unite: 'g', unites: 1 }, prix: 6.9, prix_base: 6.9 })], releves200g)).position;
  assert.equal(kilo.base_comparaison, 'prix_au_kilo');
  // Une seule méthode : la quantité vient de la base, jamais du nom (« Daim 460 g » seul ne donne rien).
  assert.notEqual(un(entree([prod({ nom: 'Daim 460 g' })], releves200g)).position.base_comparaison, 'prix_au_kilo');
  assert.equal(kilo.notre_prix_kg_l, 15);
  assert.equal(kilo.prix_kg_l_median, 15.5);
  assert.equal(kilo.position, 'dans_le_marche');
  // Marge réelle : taux de contribution C06 sur au moins 5 lignes réalisées.
  const eco = new Map([['p1', { unites: 12, lignes_c06: 6, lignes_realisees: 6, recette_minor: 10000, contribution_minor: 3000 }]]);
  const reel = un(entree([prod()], [rel('a')], { economie: eco })).position;
  assert.equal(reel.marge_source, 'reelle_c06');
  assert.equal(reel.marge_unitaire_eur, 2.07);
  // v2 (121) : une seule ligne à contribution estimée suffit à ne plus dire « réelle ».
  const estime = new Map([['p1', { unites: 12, lignes_c06: 6, lignes_realisees: 5, recette_minor: 10000, contribution_minor: 3000 }]]);
  const est = un(entree([prod()], [rel('a')], { economie: estime })).position;
  assert.equal(est.marge_source, 'estimee_c06', 'lignes estimées : marge C06 estimée, jamais « réelle »');
  assert.equal(est.marge_unitaire_eur, 2.07, 'même taux C06, seule l’origine change');
  const sansReel = new Map([['p1', { unites: 12, lignes_c06: 6, lignes_realisees: 0, recette_minor: 10000, contribution_minor: 3000 }]]);
  assert.equal(un(entree([prod()], [rel('a')], { economie: sansReel })).position.marge_source, 'estimee_c06');
  const peu = new Map([['p1', { unites: 2, lignes_c06: 2, lignes_realisees: 2, recette_minor: 1000, contribution_minor: 300 }]]);
  assert.equal(un(entree([prod()], [rel('a')], { economie: peu })).position.marge_source, 'estimee_cout_achat', 'moins de 5 lignes : estimée');
});

test('ruptures concurrentes → Supply et Growth ; avantage prix avec précaution légale ; filtres', () => {
  const releves = [rel('a', { disponible: false }), rel('b', { disponible: false }), rel('c', { prix_eur: 6.9 })];
  const r = un(entree([prod()], releves));
  assert.equal(r.position.recommandation, 'differenciation');
  const types = r.opportunites.map(o => o.type).sort();
  assert.deepEqual(types, ['mie.exclusivite', 'mie.rupture_concurrents']);
  const rupture = r.opportunites.find(o => o.type === 'mie.rupture_concurrents');
  assert.equal(rupture.signals.catalogue.product_id, 'p1', 'produit lisible par le contrat M7');
  assert.equal(rupture.dedupe_key, 'mie:rupture daim');
  const excl = r.opportunites.find(o => o.type === 'mie.exclusivite');
  assert.ok(excl.signals.marketing.canaux.length, 'contrat marketing : canaux');
  assert.match(excl.signals.action_recommandee, /Ne pas baisser le prix/);
  // Moins cher livré, deux relevés : argument marketing, avec précaution.
  const livraisons = new Map([['a', { frais: 6.9, seuil: null }], ['b', { frais: 6.9, seuil: null }]]);
  const av = un(entree([prod({ prix: 4.9, prix_base: 4.9, cout: 2 })], [rel('a', { prix_eur: 4.9 }), rel('b', { prix_eur: 5.2 })], { livraisons }));
  const avantage = av.opportunites.find(o => o.type === 'mie.avantage_prix');
  assert.ok(avantage);
  assert.match(avantage.signals.action_recommandee, /L122-1/);
  // Filtres : concurrent non validé, enseigne suédoise, relevé trop ancien.
  assert.equal(P.positionner(entree([prod()], [rel('a', { valide: false }), rel('s', { role: 'enseigne_suedoise' }), rel('v', { observe_le: '2026-10-01' })])).length, 0);
});

test('alertes : une promotion concurrente devient une opportunité marketing, sans alignement', () => {
  const ev = (evenement, x = {}) => ({ competitor_code: 'onfos', competitor_nom: 'Onfos', sujet_cle: 'daim', product_id: 'p1', libelle: 'Daim', observe_le: JOUR, evenement, prix_avant: 6.5, prix_apres: 5, variation_pct: -23.1, url: null, ...x });
  const autres = ['changement_prix', 'fin_promotion', 'rupture', 'retour_stock', 'nouvelle_reference'].map(e => ev(e));
  const out = P.alertesEvenements(JOUR, '2026-12-07T05:30:00Z', [ev('debut_promotion'), ...autres, ev('debut_promotion', { product_id: null }), ev('debut_promotion', { product_id: 'p9' })], new Map([['p1', prod()]]));
  assert.equal(out.length, 1);
  assert.equal(out[0].type, 'mie.promo_concurrente');
  assert.equal(out[0].value_90d_eur, 0);
  assert.match(out[0].signals.action_recommandee, /Ne pas aligner notre prix/);
});

test('réglages de la veille : défauts et bornes', () => {
  assert.deepEqual(P.reglagesVeille({}), P.REGLAGES_VEILLE_DEFAUT);
  assert.equal(P.reglagesVeille({ 'mie.veille_hausse_max_pct': 90 }).hausseMaxPct, 8, 'hors bornes : défaut');
  assert.equal(P.reglagesVeille({ 'mie.d8_ecart_pct': '20' }).baisseEcartPct, 20, 'ancien réglage D8 repris');
});

/* ─── Rapport hebdomadaire ────────────────────────────────────── */

test('rapport : synthèse chiffrée, tableaux, précautions, cellules neutralisées, taille bornée', () => {
  const pos = (x) => ({ ...un(entree([prod(x.p || {})], x.r, x.e || {})).position, nom: x.nom });
  const releves = [rel('a', { prix_eur: 6 }), rel('b', { prix_eur: 6.2 }), rel('c', { prix_eur: 6.4 })];
  const eco = { economie: new Map([['p1', { unites: 30, lignes_c06: 0, lignes_realisees: 0, recette_minor: 0, contribution_minor: 0 }]]) };
  const positions = [
    pos({ nom: 'Daim | 460 g', p: { prix: 4.9, prix_base: 4.9, cout: 2 }, r: releves, e: eco }),
    pos({ nom: 'Kex', r: [rel('a', { prix_eur: 5.2 }), rel('b', { prix_eur: 5.6 })], e: eco }),
  ];
  const { contenu, texte } = RA.construireRapport({
    semaine: '2026-11-30', au: '2026-12-06', jourPositions: JOUR, positions, evenements: [],
    candidats: [{ domaine: 'exemple-bonbons.fr', source: 'merchant_visibilite', vues: 2, premiere_vue: '2026-11-30', derniere_vue: '2026-12-07', indicateurs: {} }],
    sources: [{ source: 'veille_sites', configured: false, last_success_at: null, last_error: 'Aucun concurrent autorisé', last_error_at: null }],
    cibles: [], transmis: { supply: 1, marketing: 2 }, genereLe: '2026-12-07T06:00:00.000Z',
  });
  assert.equal(contenu.synthese.hausses, 1);
  assert.equal(contenu.synthese.baisses, 1);
  assert.equal(contenu.synthese.potentiel_hausses_90j_eur, 30);
  assert.match(texte, /^# Veille concurrentielle : semaine du 30\/11\/2026 au 06\/12\/2026/);
  assert.match(texte, /\*\*\+30,00 €\*\* sur 90 jours à volume constant/);
  assert.match(texte, /\| Daim \/ 460 g \|/, 'barre verticale neutralisée dans une cellule');
  assert.match(texte, /exemple-bonbons\.fr/);
  assert.match(texte, /Aucun prix n’est modifié automatiquement/);
  assert.match(texte, /L122-1/);
  // Origine de la marge dans les tableaux : coût d'achat ici, distincte de la C06 estimée.
  assert.match(texte, /\| Daim \/ 460 g \|.*\(estimée coût d’achat\)/);
  assert.match(texte, /\| Kex \|.*\(estimée coût d’achat\)/, 'baisses : marge après, avec son origine');
  assert.match(texte, /temps du titulaire non compté/);
  const c06 = { economie: new Map([['p1', { unites: 30, lignes_c06: 6, lignes_realisees: 2, recette_minor: 10000, contribution_minor: 3000 }]]) };
  const estC06 = RA.construireRapport({ semaine: '2026-11-30', au: '2026-12-06', jourPositions: JOUR, evenements: [], candidats: [], sources: [], cibles: [],
    transmis: { supply: 0, marketing: 0 }, genereLe: '2026-12-07T06:00:00.000Z',
    positions: [pos({ nom: 'Daim', p: { prix: 4.9, prix_base: 4.9, cout: 2 }, r: releves, e: c06 })] });
  assert.equal(estC06.contenu.synthese.marge_estimee_c06, 1);
  assert.match(estC06.texte, /1 en marge C06 estimée/);
  const enorme =RA.construireRapport({ semaine: '2026-11-30', au: '2026-12-06', jourPositions: JOUR, positions: Array(4000).fill(positions[1]),
    evenements: [], candidats: [], sources: [], cibles: Array(4000).fill({ competitor_code: 'x', url: 'https://x.example/' + 'a'.repeat(100), dernier_statut: 'erreur', dernier_message: 'b'.repeat(200) }),
    transmis: { supply: 0, marketing: 0 }, genereLe: '2026-12-07T06:00:00.000Z' });
  assert.ok(enorme.texte.length <= 60_000, 'contrainte de la table : 60 000 caractères');
});

test('rapport : assortiments et frais de livraison des concurrents, forme d’avant sans eux, section illisible signalée', () => {
  const base = { semaine: '2026-11-30', au: '2026-12-06', jourPositions: null, positions: [], evenements: [], candidats: [], sources: [], cibles: [],
    transmis: { supply: 0, marketing: 0 }, genereLe: '2026-12-07T06:00:00.000Z' };
  const avant = RA.construireRapport(base);
  assert.ok(!('assortiments' in avant.contenu) && !('livraisons' in avant.contenu), 'sans les nouvelles entrées : contenu inchangé');
  assert.doesNotMatch(avant.texte, /Assortiments concurrents|Frais de livraison comparés/);

  // FICTIF : références, frais, seuils et port inventés pour le test, jamais
  // relevés chez ces enseignes ni lus sur notre règle de port.
  const a = (code, x) => ({ competitor_code: code, competitor_nom: code[0].toUpperCase() + code.slice(1), pays: 'FR', references_90j: 0, en_commun: 0,
    absents_ici: 0, nouveautes: 0, en_rupture: 0, en_promotion: 0, derniere_observation: null, ...x });
  const l = (code, x) => ({ competitor_code: code, competitor_nom: code[0].toUpperCase() + code.slice(1), pays: 'FR', livre_en_france: 'oui',
    frais_livraison_eur: null, seuil_livraison_eur: null, observe_le: '2026-12-05', ...x });
  const { contenu, texte } = RA.construireRapport({ ...base,
    assortiments: [a('mathem', { pays: 'SE' }), a('candyrock', { references_90j: 2, en_commun: 1, absents_ici: 1, nouveautes: 1, en_rupture: 1, en_promotion: 1, derniere_observation: '2026-12-05' }),
      a('candymix', { references_90j: 5, en_commun: 5 })],
    livraisons: [l('scandmarkt', { pays: 'DE', frais_livraison_eur: 9.9, seuil_livraison_eur: 80 }), l('ica', { pays: 'SE', livre_en_france: 'non' }),
      l('capalus', { pays: 'NL', livre_en_france: 'a_confirmer', frais_livraison_eur: 7.5 }), l('karamell', { frais_livraison_eur: 3.9, seuil_livraison_eur: 49 })],
    port: { cout: 4.9, franco: 29 },
  });
  assert.deepEqual(contenu.assortiments.map(x => x.competitor_code), ['candyrock', 'candymix'], 'concurrent sans relevé écarté ; absentes ici d’abord');
  assert.deepEqual(contenu.livraisons.map(x => [x.competitor_code, x.ecart_port_eur]), [['karamell', -1], ['capalus', 2.6], ['scandmarkt', 5]], 'sans frais connus : écarté ; port le moins cher d’abord');
  assert.deepEqual(contenu.port, { cout: 4.9, franco: 29 });
  assert.equal(contenu.synthese.concurrents_assortiment, 2);
  assert.equal(contenu.synthese.port_moins_cher_que_nous, 1);
  assert.match(texte, /## Assortiments concurrents \(90 derniers jours\)/);
  assert.match(texte, /\| Candyrock \| FR \| 2 \| 1 \| 1 \| 1 \| 1 \| 1 \| 05\/12\/2026 \|/);
  assert.match(texte, /« Absentes ici »/);
  assert.match(texte, /Chez nous \(France\) : 4,90 €, offerte dès 29,00 €\./);
  assert.match(texte, /\| Capalus \| NL \| à confirmer \| 7,50 € \| — \| \+2,60 € \| 05\/12\/2026 \|/);
  assert.match(texte, /une opération ponctuelle de sa part/);

  const sansPort = RA.construireRapport({ ...base, livraisons: [l('karamell', { frais_livraison_eur: 3.9 })], port: null, indisponibles: ['assortiments concurrents'] });
  assert.equal(sansPort.contenu.livraisons[0].ecart_port_eur, null);
  assert.equal(sansPort.contenu.synthese.port_moins_cher_que_nous, null);
  assert.match(sansPort.texte, /écarts non calculés/);
  assert.match(sansPort.texte, /Sections non lues cette semaine \(base indisponible\) : assortiments concurrents\./);
  assert.deepEqual(sansPort.contenu.sections_indisponibles, ['assortiments concurrents']);
});

/* ─── Tâche quotidienne et rapport : base simulée (Proxy) ────── */

function fausseBase(repondre) {
  const requetes = [];
  const fabrique = (schema) => (table, ops = []) => {
    const q = { schema, table, ops: [...ops] };
    requetes.push(q);
    const p = new Proxy({}, {
      get(_, k) {
        if (k === 'then') return (ok, ko) => Promise.resolve(repondre(q)).then(ok, ko);
        return (...args) => { q.ops.push([k, args]); return p; };
      },
    });
    return p;
  };
  const growth = fabrique('growth');
  const pub = fabrique('public');
  const supabaseAdmin = { schema: () => ({ from: (t) => growth(t), rpc: (nom, args) => growth('rpc:' + nom, [['rpc', [nom, args]]]) }), from: (t) => pub(t) };
  return { requetes, doublures: { '@/lib/supabase': { supabaseAdmin } } };
}
const fait = (q, op) => q.ops.some(([k]) => k === op);
const arg = (q, op) => q.ops.find(([k]) => k === op)?.[1];
const ECRITURES = ['insert', 'update', 'upsert', 'delete'];

const PA = '0b3f6a52-9c1e-4c55-9d7a-1f2e3d4c5b6a';
const PB = '1c4a7b63-ad2f-4d66-8e8b-2a3f4e5d6c7b';
// Colonnes calculées par la base (migration 20261207200000) ; numeric revient en texte de PostgREST.
const QTE = (g) => (g === null
  ? { quantite_nette: null, quantite_unite: null, quantite_origine: null, quantite_prix_unitaire: null, prix_unitaire_motif: 'sans_poids', poids_brut_g: null, poids_brut_origine: null }
  : { quantite_nette: String(g), quantite_unite: 'g', quantite_origine: 'fiche', quantite_prix_unitaire: String(g), prix_unitaire_motif: null, poids_brut_g: String(g), poids_brut_origine: 'fiche' });
const PRODUITS_DB = [
  { id: PA, name_fr: 'Daim 460 g', name_sv: null, name_en: null, manufacturer: null, tags: [], is_active: true, stock: 10, track_stock: true, price: 6.9, cost_price: 3, slug: 'daim', ...QTE(460), discount_type: null, discount_value: null, discount_start: null, discount_end: null, categories: null },
  { id: PB, name_fr: 'Kexchoklad', name_sv: null, name_en: null, manufacturer: null, tags: [], is_active: true, stock: 5, track_stock: true, price: 4.9, cost_price: 2, slug: 'kex', ...QTE(null), discount_type: null, discount_value: null, discount_start: null, discount_end: null, categories: null },
];
const ligneV = (code, product_id, prix, x = {}) => ({ competitor_code: code, competitor_nom: code.toUpperCase(), role: 'concurrent', valide: true, actif: true, observe_le: '2026-12-05', type: 'produit', sujet_cle: null, libelle: null, prix_eur: prix, prix_barre_eur: null, disponible: true, seuil_livraison_eur: null, frais_livraison_eur: null, url: null, origine: 'manuel', product_id, quantite_nette: null, unite_nette: null, ...x });
const RELEVES_DB = [
  ligneV('a', PA, 5.2), ligneV('b', PA, 5.6), ligneV('c', PA, 5.4, { role: 'reference_prix' }),
  ligneV('a', PB, 6), ligneV('b', PB, 6.2), ligneV('c', PB, 6.4),
];
const concurrentDb = (code, x = {}) => ({ code, nom: code, role: 'concurrent', domaine: null, valide: true, actif: true, collecte_auto_statut: 'non_evaluee', cgu_verdict: 'a_relire', auto_autorise_par: null, auto_autorise_le: null, delai_entre_pages_s: 10, ...x });
const autorise = { collecte_auto_statut: 'autorisee', cgu_verdict: 'auto_possible', auto_autorise_par: 'admin-test', auto_autorise_le: '2026-12-01T10:00:00Z' };

function scenarioTache({ concurrents = [concurrentDb('a'), concurrentDb('nordic', { domaine: 'nordic.example' })], cibles = [], cassees = [] } = {}) {
  let n = 0;
  return fausseBase((q) => {
    const cle = `${q.schema}.${q.table}`;
    if (cassees.includes(cle)) return { data: null, error: { message: 'panne simulée' } };
    if (ECRITURES.some(op => fait(q, op))) return q.table === 'opportunities' && fait(q, 'insert') ? { data: { id: 'opp-' + (++n) }, error: null } : { data: null, error: null };
    switch (cle) {
      case 'public.products': return { data: PRODUITS_DB, error: null };
      case 'public.white_label_config': return { data: { free_shipping_threshold: 29 }, error: null };
      case 'growth.competitors': return { data: concurrents, error: null };
      case 'growth.v_concurrence_derniere': return { data: RELEVES_DB, error: null };
      case 'growth.rpc:mie_veille_economie_v2': return { data: [{ product_id: PA, unites: 30, lignes_c06: 0, lignes_realisees: 0, recette_minor: 0, contribution_minor: 0 }, { product_id: PB, unites: 30, lignes_c06: 0, lignes_realisees: 0, recette_minor: 0, contribution_minor: 0 }], error: null };
      case 'growth.v_concurrence_evenements_v1': return { data: [{ competitor_code: 'a', competitor_nom: 'A', sujet_cle: 'daim', product_id: PA, libelle: 'Daim', observe_le: '2026-12-06', evenement: 'debut_promotion', prix_avant: 6.5, prix_apres: 5, variation_pct: -23.1, url: null }], error: null };
      case 'growth.competitor_cibles': return { data: cibles, error: null };
      default: return { data: [], error: null };
    }
  });
}
const LUNDI = new Date('2026-12-07T05:30:00Z');
const chargerTaches = (b) => chargerTs('src/lib/growth/marche/veille/taches.ts', b.doublures);
const ecritesPublic = (b) => b.requetes.filter(q => q.schema === 'public' && ECRITURES.some(op => fait(q, op)));
const sourcesEcrites = (b) => Object.fromEntries(b.requetes.filter(q => q.table === 'source_status' && fait(q, 'upsert')).map(q => [arg(q, 'upsert')[0].source, arg(q, 'upsert')[0]]));

test('collecte automatique : le code revérifie toutes les conditions de la contrainte en base', () => {
  const T = chargerTs('src/lib/growth/marche/veille/taches.ts', supabaseVide);
  const ok = concurrentDb('onfos', { domaine: 'onfos.de', ...autorise });
  assert.equal(T.autoriseAuto(ok), true);
  for (const [champ, valeur] of [['valide', false], ['actif', false], ['collecte_auto_statut', 'non_evaluee'], ['cgu_verdict', 'manuel_seul'],
    ['cgu_verdict', 'interdit'], ['auto_autorise_par', null], ['auto_autorise_le', null]]) {
    assert.equal(T.autoriseAuto({ ...ok, [champ]: valeur }), false, `${champ} = ${valeur}`);
  }
});

test('tâche quotidienne sans collecte autorisée : positions et propositions depuis les relevés, aucune écriture sur nos prix', async () => {
  const b = scenarioTache();
  const T = chargerTaches(b);
  const r = await T.creerTacheVeille({ env: {}, fetchSite: async () => { throw new Error('aucun site ne doit être lu'); } })({ boutique: 'sc', maintenant: LUNDI, echeance: Date.now() + 60_000, cursor: null, simulation: false });
  assert.equal(r.statut, 'ok');
  assert.match(r.message, /Google Shopping : non autorisé ; Sites : aucun concurrent autorisé/);
  assert.equal(r.compteurs.positions, 2);
  assert.equal(r.compteurs.baisses, 1);
  assert.equal(r.compteurs.hausses, 1);
  assert.equal(r.compteurs.alertes_promo, 1);
  assert.deepEqual(ecritesPublic(b), [], 'aucune écriture dans le schéma public (prix compris)');
  const s = sourcesEcrites(b);
  assert.equal(s.merchant_concurrence.configured, false);
  assert.equal(s.veille_sites.configured, false);
  assert.ok(!b.requetes.some(q => q.table === 'competitor_observations'), 'rien de collecté, rien d’écrit');
  const pos = b.requetes.filter(q => q.table === 'concurrence_positions');
  assert.deepEqual(arg(pos[0], 'eq'), ['boutique_id', 'sc'], 'positions du jour remplacées');
  assert.ok(pos[0].ops.some(([k, v]) => k === 'eq' && v[0] === 'jour' && v[1] === '2026-12-07'));
  const lignes = arg(pos.find(q => fait(q, 'insert')), 'insert')[0];
  assert.equal(lignes.length, 2);
  const daim = lignes.find(l => l.product_id === PA);
  assert.equal(daim.recommandation, 'baisse_possible');
  assert.equal(daim.prix_propose_eur, 4.9);
  assert.equal(lignes.find(l => l.product_id === PB).prix_propose_eur, 5.9);
  assert.ok(pos.some(q => fait(q, 'delete') && q.ops.some(([k, v]) => k === 'lt' && v[1] === '2025-11-02')), 'purge au-delà de 400 jours');
  const opps = b.requetes.filter(q => q.table === 'opportunities' && fait(q, 'insert')).map(q => arg(q, 'insert')[0]);
  assert.deepEqual(opps.map(o => o.type).sort(), ['mie.ecart_prix', 'mie.ecart_prix', 'mie.promo_concurrente']);
  assert.ok(opps.filter(o => o.type === 'mie.ecart_prix').every(o => o.risk === 'R2'));
  const eco = b.requetes.find(q => q.table === 'rpc:mie_veille_economie_v2');
  assert.deepEqual(eco.ops[0][1], ['mie_veille_economie_v2', { p_boutique: 'sc', p_jours: 90 }]);
});

test('tâche quotidienne avec collecte autorisée : Google Shopping, découverte, pages suivies, robots', async () => {
  const concurrents = [
    concurrentDb('google_shopping', { role: 'reference_prix', ...autorise }),
    concurrentDb('onfos', { domaine: 'onfos.de', ...autorise }),
    concurrentDb('nordic', { domaine: 'nordic.example' }),
  ];
  const cibles = [
    { id: 1, competitor_code: 'onfos', url: 'https://onfos.de/p/daim', product_id: PA, sujet_cle: null, derniere_collecte_le: null },
    { id: 2, competitor_code: 'onfos', url: 'https://onfos.de/p/sek', product_id: null, sujet_cle: null, derniere_collecte_le: '2026-12-07T04:00:00Z' },
    { id: 3, competitor_code: 'nordic', url: 'https://nordic.example/p/x', product_id: null, sujet_cle: null, derniere_collecte_le: null },
  ];
  const b = scenarioTache({ concurrents, cibles });
  const T = chargerTaches(b);
  const g = google({
    price_competitiveness_product_view: [{ results: [{ priceCompetitivenessProductView: { offerId: PA, title: 'Daim 460 g', price: micros(6.9), benchmarkPrice: micros(5.45) } }] }],
    competitive_visibility_competitor_view: [{ results: [
      { competitiveVisibilityCompetitorView: { date: { year: 2026, month: 12, day: 1 }, domain: 'sweetsbysvea.com', isYourDomain: false, rank: 2 } },
      { competitiveVisibilityCompetitorView: { date: { year: 2026, month: 12, day: 1 }, domain: 'shop.onfos.de', isYourDomain: false, rank: 1 } },
    ] }],
  });
  const s = site(PAGES);
  const jetons = [];
  const r = await T.creerTacheVeille({
    env: { GOOGLE_SA_JSON: '{"simule":true}', MERCHANT_ACCOUNT_ID: 'accounts/123456' },
    fetchGoogle: g.acces.fetch, jeton: async (portees) => { jetons.push(portees); return 'jeton-test'; },
    fetchSite: s.dep.fetch, horloge: s.dep.maintenant, attendre: s.dep.attendre,
  })({ boutique: 'sc', maintenant: LUNDI, echeance: Infinity, cursor: null, simulation: false });
  assert.equal(r.statut, 'ok', r.message);
  assert.equal(jetons.length, 1);
  assert.ok(g.corps.every(c => c.url.includes('/accounts/123456/') && c.auth === 'Bearer jeton-test'));
  assert.ok(g.corps.some(c => /competitive_visibility/.test(c.query)), 'découverte le lundi');
  const obs = b.requetes.filter(q => q.table === 'competitor_observations' && fait(q, 'upsert')).flatMap(q => arg(q, 'upsert')[0]);
  const ref = obs.find(o => o.origine === 'merchant');
  assert.deepEqual([ref.competitor_code, ref.prix_eur, ref.product_id], ['google_shopping', 5.45, PA]);
  const page = obs.find(o => o.origine === 'auto');
  assert.deepEqual([page.boutique_id, page.competitor_code, page.prix_eur, page.product_id], ['sc', 'onfos', 5.6, PA]);
  assert.equal(obs.length, 2, 'page déjà lue aujourd’hui et concurrent non autorisé : pas relus');
  assert.ok(!s.appels.some(a => a.url.includes('nordic.example')), 'jamais un site non autorisé');
  assert.ok(!s.appels.some(a => a.url.endsWith('/p/sek')), 'page déjà lue aujourd’hui');
  const cand = b.requetes.find(q => q.table === 'competitor_candidates' && fait(q, 'upsert'));
  assert.deepEqual(arg(cand, 'upsert')[0].map(c => [c.domaine, c.statut, c.vues]), [['sweetsbysvea.com', 'nouveau', 1]], 'sous-domaine d’un concurrent connu écarté');
  assert.ok(!b.requetes.some(q => q.table === 'competitors' && fait(q, 'insert')), 'un candidat n’est jamais ajouté seul');
  const majCible = b.requetes.filter(q => q.table === 'competitor_cibles' && fait(q, 'update'));
  assert.equal(majCible.length, 1);
  assert.equal(arg(majCible[0], 'update')[0].dernier_statut, 'ok');
  const robots = b.requetes.find(q => q.table === 'competitors' && fait(q, 'update'));
  assert.match(arg(robots, 'update')[0].robots_resume, /délai 12 s/);
  const src = sourcesEcrites(b);
  assert.equal(src.merchant_concurrence.configured, true);
  assert.equal(src.merchant_concurrence.last_error, null);
  assert.equal(src.veille_sites.coverage.pages_lues, 1);
  assert.deepEqual(ecritesPublic(b), []);
  const daim = arg(b.requetes.find(q => q.table === 'concurrence_positions' && fait(q, 'insert')), 'insert')[0].find(l => l.product_id === PA);
  assert.equal(daim.details.google?.reference, 5.45, 'référence Google transmise au positionnement');
});

test('tâche quotidienne : panne d’une étape, échéance dépassée, curseur d’un autre jour', async () => {
  const concurrents = [concurrentDb('onfos', { domaine: 'onfos.de', ...autorise })];
  const panne = scenarioTache({ concurrents, cassees: ['growth.competitor_cibles'] });
  const r = await chargerTaches(panne).creerTacheVeille({ env: {} })({ boutique: 'sc', maintenant: LUNDI, echeance: Infinity, cursor: null, simulation: false });
  assert.equal(r.statut, 'partiel');
  assert.match(r.message, /Sites : cibles : panne simulée/);
  assert.equal(r.compteurs.positions, 2, 'le positionnement est calculé malgré la panne des sites');
  assert.equal(sourcesEcrites(panne).veille_sites.configured, true);
  const tard = scenarioTache();
  const r2 = await chargerTaches(tard).creerTacheVeille({ env: {}, horloge: () => 2_000 })({ boutique: 'sc', maintenant: LUNDI, echeance: 1_000, cursor: { jour: '2026-12-07', faites: ['merchant'] }, simulation: false });
  assert.equal(r2.statut, 'partiel');
  assert.deepEqual(r2.cursor, { jour: '2026-12-07', faites: ['merchant'] });
  assert.ok(!tard.requetes.some(q => q.table === 'source_status'), 'étape faite non rejouée, étape suivante non commencée');
  const veille = scenarioTache();
  const r3 = await chargerTaches(veille).creerTacheVeille({ env: {} })({ boutique: 'sc', maintenant: LUNDI, echeance: Infinity, cursor: { jour: '2026-12-06', faites: ['merchant', 'sites', 'positions'] }, simulation: false });
  assert.equal(r3.compteurs.positions, 2, 'curseur de la veille ignoré : tout est refait');
});

test('rapport hebdomadaire : semaine écoulée, noms produits, comptes transmis, enregistré une fois par semaine', async () => {
  const positionsDb = P.positionner(entree([prod({ id: PA, nom: 'x' })], [rel('a', { product_id: PA, prix_eur: 5.2 }), rel('b', { product_id: PA, prix_eur: 5.6 })])).map(c => ({ boutique_id: 'sc', jour: JOUR, ...c.position }));
  const b = fausseBase((q) => {
    if (fait(q, 'upsert')) return { data: null, error: null };
    if (q.table === 'concurrence_positions' && arg(q, 'limit')) return { data: [{ jour: JOUR }], error: null };
    if (q.table === 'concurrence_positions') return { data: positionsDb, error: null };
    if (q.table === 'products') return { data: [{ id: PA, name_fr: 'Daim 460 g' }], error: null };
    if (q.table === 'opportunities') return { data: null, count: q.ops.some(([k, v]) => k === 'in' && v[1].includes('mie.rupture_concurrents')) ? 3 : 4, error: null };
    return { data: [], error: null };
  });
  assert.equal(chargerTaches(b).lundiPrecedent('2026-12-07'), '2026-11-30');
  assert.equal(chargerTaches(b).lundiPrecedent('2026-12-09'), '2026-11-30');
  const r = await chargerTaches(b).genererRapport('sc', LUNDI);
  assert.deepEqual(r, { semaine: '2026-11-30', positions: 1, evenements: 0, caracteres: r.caracteres });
  const up = b.requetes.find(q => q.table === 'rapports_concurrence');
  const [ligne, opts] = arg(up, 'upsert');
  assert.equal(opts.onConflict, 'boutique_id,semaine');
  assert.equal(ligne.semaine, '2026-11-30');
  assert.deepEqual(ligne.contenu.transmis, { supply: 3, marketing: 4 });
  assert.match(ligne.texte, /Daim 460 g/);
  assert.deepEqual(ecritesPublic(b), []);
  const vues = b.requetes.filter(q => /^v_concurrence_(assortiment|livraison)_v1$/.test(q.table));
  assert.equal(vues.length, 2, 'assortiments et frais lus sur les vues 119');
  for (const q of vues) {
    assert.ok(q.ops.some(([k, v]) => k === 'eq' && v[0] === 'valide' && v[1] === true), `${q.table} : concurrents validés seulement`);
    assert.ok(q.ops.some(([k, v]) => k === 'eq' && v[0] === 'actif' && v[1] === true), `${q.table} : concurrents actifs seulement`);
  }
  assert.deepEqual(ligne.contenu.assortiments, []);
  assert.deepEqual(ligne.contenu.livraisons, []);
  assert.ok(ligne.contenu.port && ligne.contenu.port.cout > 0, 'notre port lu sur la règle du back-office');

  // Vue absente (119 non appliquée) : le rapport part quand même, la section est signalée.
  const b2 = fausseBase((q) => {
    if (fait(q, 'upsert')) return { data: null, error: null };
    if (q.table === 'v_concurrence_assortiment_v1') return { data: null, error: { message: 'relation does not exist' } };
    return { data: [], error: null };
  });
  await chargerTaches(b2).genererRapport('sc', LUNDI);
  const l2 = arg(b2.requetes.find(q => q.table === 'rapports_concurrence'), 'upsert')[0];
  assert.deepEqual(l2.contenu.sections_indisponibles, ['assortiments concurrents']);
  assert.ok(!('assortiments' in l2.contenu));
  assert.deepEqual(l2.contenu.livraisons, []);

  // Règle de port illisible (configBoutique lève) : rapport enregistré, écarts non calculés (contre-audit Supply).
  const b3 = fausseBase((q) => {
    if (fait(q, 'upsert')) return { data: null, error: null };
    if (q.table === 'white_label_config') return { data: null, error: { message: 'panne simulée' } };
    return { data: [], error: null };
  });
  await chargerTaches(b3).genererRapport('sc', LUNDI);
  const l3 = arg(b3.requetes.find(q => q.table === 'rapports_concurrence'), 'upsert')[0];
  assert.deepEqual(l3.contenu.sections_indisponibles, ['règle de port']);
  assert.equal(l3.contenu.port, null, 'sans règle lue : aucun port supposé');
  assert.deepEqual(l3.contenu.livraisons, []);
});

/* ─── Aucune écriture sur nos prix ───────────────────────────── */

test('statique : la veille ne modifie jamais public.products', () => {
  const fichiers = [];
  const parcourir = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) parcourir(p); else if (/\.(ts|tsx)$/.test(e.name)) fichiers.push(p);
  });
  ['src/lib/growth/marche/veille', 'src/app/api/growth/marche/veille', 'src/app/admin/croissance/veille'].forEach(d => parcourir(path.join(racine, d)));
  assert.ok(fichiers.length >= 9);
  for (const f of fichiers) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/from\(\s*['"]products['"]\s*\)/g)) {
      const suite = src.slice(m.index, m.index + 400).split(/;\s*\n|\n\s*\n/)[0];
      assert.ok(/^from\(\s*['"]products['"]\s*\)\s*\.select\(/.test(suite), `${path.relative(racine, f)} : lecture seule de products`);
      assert.ok(!/\.(insert|update|upsert|delete)\(/.test(suite), `${path.relative(racine, f)} : aucune écriture sur products`);
    }
    assert.ok(!/rpc\(\s*['"][^'"]*(prix|price)[^'"]*['"]/i.test(src), `${path.relative(racine, f)} : aucune fonction de prix appelée`);
  }
});
