const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs } = require('./growth/charger-ts.cjs');

/* MIE M2 : calendrier, Wikipedia, profils saisonniers, D3.
   Données fictives, sauf la fixture Wikimedia : réponse réelle de l'API
   Pageviews (article « Kanelbulle », fr.wikipedia, 2 au 22 novembre 2026),
   enregistrée le 6 décembre 2026. Aucun appel réseau pendant les tests. */

/* Doublure Supabase : chaque requête est notée (table, opérations) et
   reçoit la réponse de `repondre`. Aucune base, aucun réseau. */
function fausseBase(repondre) {
  const requetes = [];
  const from = (table) => {
    const q = { table, ops: [] };
    requetes.push(q);
    const p = new Proxy({}, {
      get(_, k) {
        if (k === 'then') return (ok, ko) => Promise.resolve(repondre(q)).then(ok, ko);
        return (...args) => { q.ops.push([k, args]); return p; };
      },
    });
    return p;
  };
  return { requetes, doublures: { '@/lib/supabase': { supabaseAdmin: { schema: () => ({ from, rpc: () => from('rpc') }), from } } } };
}

const vide = fausseBase(() => ({ data: [], error: null }));
const M = (f, d = vide.doublures) => chargerTs('src/lib/growth/marche/' + f, d);
const cal = M('calendrier.ts');
const wiki = M('sources/wikipedia.ts');
const sai = M('saisons.ts');

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'growth', 'fixtures', 'wikimedia-kanelbulle-2026-11.json'), 'utf8'));

test('calendrier : Pâques grégorienne et fêtes calculées', () => {
  const paques = { 2024: '2024-03-31', 2025: '2025-04-20', 2026: '2026-04-05', 2027: '2027-03-28', 2028: '2028-04-16', 2029: '2029-04-01', 2030: '2030-04-21' };
  for (const [a, d] of Object.entries(paques)) assert.equal(cal.paques(Number(a)), d, 'Pâques ' + a);
  const parCode = (a) => Object.fromEntries(cal.evenementsAnnee(a).map(e => [e.code, e]));
  const e26 = parCode(2026), e27 = parCode(2027);
  assert.equal(e26.fettisdagen.date_pic, '2026-02-17');
  assert.equal(e27.fettisdagen.date_pic, '2027-02-09');
  assert.equal(e26.midsommar.date_pic, '2026-06-19');
  assert.equal(e27.midsommar.date_pic, '2027-06-25');
  assert.equal(cal.midsommarafton(2028), '2028-06-23');
  assert.equal(e26.surstromming.date_pic, '2026-08-20');
  assert.equal(e27.surstromming.date_pic, '2027-08-19');
  assert.equal(e27.kraftskiva.date_pic, '2027-08-13');
  assert.equal(e27.kraftskiva.date_debut, '2027-08-01');
  assert.equal(e26.black_friday.date_pic, '2026-11-27');
  assert.equal(e27.black_friday.date_pic, '2027-11-26');
  assert.equal(e26.fete_des_meres.date_pic, '2026-05-31');
  assert.equal(e27.fete_des_meres.date_pic, '2027-05-30');
  assert.equal(cal.feteDesMeres(2012), '2012-06-03', 'Pentecôte le dernier dimanche de mai : premier dimanche de juin');
  assert.equal(cal.feteDesMeres(2023), '2023-06-04');
  assert.equal(e26.lucia.date_pic, '2026-12-13');
  assert.equal(e26.jul.date_debut, '2026-12-01');
  for (const e of [...cal.evenementsAnnee(2026), ...cal.evenementsAnnee(2027)]) {
    assert.ok(e.date_debut <= e.date_pic, e.code);
    assert.ok(e.lead_days >= 0 && e.lead_days <= 180, e.code);
    assert.ok(e.sujets.every(s => /^[a-z0-9]+( [a-z0-9]+)*$/.test(s)), e.code + ' : sujets normalisés');
  }
});

test('calendrier : événements à venir sur 400 jours, à cheval sur deux années', () => {
  const ev = cal.evenementsAVenir('2026-12-07', 400);
  assert.equal(ev[0].code, 'lucia');
  assert.equal(ev[0].year, 2026);
  assert.ok(ev.every(e => e.date_pic >= '2026-12-07' && e.date_pic <= '2028-01-11'));
  assert.ok(ev.some(e => e.code === 'jul' && e.year === 2027), 'Noël 2027 compris');
  assert.ok(!ev.some(e => e.code === 'kanelbullens_dag' && e.year === 2026), 'fête passée exclue');
  const cles = ev.map(e => e.code + e.year);
  assert.equal(new Set(cles).size, cles.length, 'aucun doublon');
});

test('Wikipedia : réglage, URL et User-Agent identifié', async () => {
  const a = wiki.articlesSuivis({ Kanelbulle: 'Kanelbulle', 'kanelbulle ': 'Autre', 'Surströmming': 'Surströmming', vide: '', 'x': 42 });
  assert.deepEqual(a.map(x => x.cle), ['kanelbulle', 'surstromming'], 'normalisé, dédoublonné, valeurs invalides écartées');
  assert.deepEqual(wiki.articlesSuivis(['Kanelbulle']), [], 'un tableau n’est pas un réglage valide');
  assert.equal(wiki.urlPagesVues('Sainte-Lucie', '2026-11-02', '2026-11-22'),
    'https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/fr.wikipedia.org/all-access/user/Sainte-Lucie/daily/2026110200/2026112200');
  assert.ok(wiki.urlPagesVues('Surströmming', '2026-11-02', '2026-11-22').includes('/Surstr%C3%B6mming/'));
  assert.ok(wiki.urlPagesVues('Pain d\'épices', '2026-11-02', '2026-11-22').includes('/Pain_d\'%C3%A9pices/'));
  const appels = [];
  const f = async (url, init) => { appels.push({ url, init }); return { status: 200, ok: true, json: async () => fixture }; };
  const pts = await wiki.lireArticle(f, { cle: 'kanelbulle', article: 'Kanelbulle' }, '2026-11-02', '2026-11-22');
  assert.equal(pts.length, 3);
  assert.match(appels[0].init.headers['User-Agent'], /^SwedishCravingsMIE\/1\.0 \(https:\/\/www\.swedishcravings\.fr/);
  assert.equal(await wiki.lireArticle(async () => ({ status: 404, ok: false, json: async () => ({}) }), { cle: 'x', article: 'X' }, '2026-11-02', '2026-11-22'), null);
  await assert.rejects(wiki.lireArticle(async () => ({ status: 429, ok: false, json: async () => ({}) }), { cle: 'x', article: 'X' }, '2026-11-02', '2026-11-22'), /429/);
});

test('Wikipedia : réponse réelle enregistrée → semaines complètes du lundi au dimanche', () => {
  const suivi = { cle: 'kanelbulle', article: 'Kanelbulle' };
  const pts = wiki.pointsWikipedia(suivi, fixture, '2026-11-02', '2026-11-22');
  assert.equal(fixture.items.length, 21);
  assert.deepEqual(pts.map(p => p.periode_debut), ['2026-11-02', '2026-11-09', '2026-11-16']);
  assert.deepEqual(pts.map(p => p.periode_fin), ['2026-11-08', '2026-11-15', '2026-11-22']);
  const jour = (i) => fixture.items[i].views;
  for (let s = 0; s < 3; s++) {
    let attendu = 0;
    for (let k = 0; k < 7; k++) attendu += jour(s * 7 + k);
    assert.equal(pts[s].valeur, attendu, 'semaine ' + s);
  }
  assert.equal(pts[0].source, 'wikipedia_vues');
  assert.equal(pts[0].mesure, 'pages_vues');
  assert.equal(pts[0].intention, 'culturel');
  assert.equal(pts[0].reference_externe, 'https://fr.wikipedia.org/wiki/Kanelbulle');
  // Un jour sans vue n'est pas écrit par Wikimedia : il compte pour 0.
  const trou = { items: fixture.items.filter((_, i) => i !== 3) };
  assert.equal(wiki.pointsWikipedia(suivi, trou, '2026-11-02', '2026-11-22')[0].valeur, pts[0].valeur - jour(3));
  assert.throws(() => wiki.pointsWikipedia(suivi, fixture, '2026-11-03', '2026-11-22'), /lundi/);
  assert.throws(() => wiki.pointsWikipedia(suivi, { erreur: 1 }, '2026-11-02', '2026-11-22'), /items/);
  assert.throws(() => wiki.pointsWikipedia(suivi, { items: [{ timestamp: '2026110200', views: -1 }] }, '2026-11-02', '2026-11-22'), /illisible/);
});

test('Wikipedia : tâche, premier passage sur 3 ans, article introuvable signalé (doublure)', async () => {
  const b = fausseBase((q) => {
    if (q.table === 'settings') return { data: [{ key: 'mie.wikipedia_articles', value: { kanelbulle: 'Kanelbulle', fika: 'Fika_inexistant' } }], error: null };
    return { data: [], error: null };
  });
  const taches = M('taches.ts', b.doublures);
  const urls = [];
  const tache = taches.creerTacheWikipedia({
    fetch: async (url) => {
      urls.push(url);
      if (url.includes('Fika_inexistant')) return { status: 404, ok: false, json: async () => ({}) };
      return { status: 200, ok: true, json: async () => fixture };
    },
  });
  const r = await tache({ boutique: 'sc', maintenant: new Date('2026-12-07T05:30:00Z'), echeance: Date.now() + 60_000, cursor: null });
  assert.equal(r.statut, 'partiel');
  assert.equal(r.compteurs.articles, 1);
  assert.equal(r.compteurs.introuvables, 1);
  assert.match(r.message, /introuvable : Fika_inexistant/);
  assert.equal(urls.length, 2);
  assert.match(urls[0], /\/daily\/2023120400\/2026112900$/, '156 semaines jusqu’au dimanche de référence (J−3 ou avant)');
  const suppr = b.requetes.filter(q => q.table === 'market_signal_points' && q.ops.some(o => o[0] === 'delete'));
  assert.equal(suppr.length, 1, 'remplacement limité à l’article lu');
  assert.ok(suppr[0].ops.some(o => o[0] === 'in' && o[1][0] === 'sujet_cle' && o[1][1][0] === 'kanelbulle'));
  const statut = b.requetes.filter(q => q.table === 'source_status' && q.ops.some(o => o[0] === 'upsert'));
  assert.equal(statut.at(-1).ops.find(o => o[0] === 'upsert')[1][0].configured, true);
});

/* Séries hebdomadaires synthétiques : base 100, pic de `pic` la semaine ISO `semaine`. */
function serie(source, mesure, lundiFin, semaines, semaine, pic) {
  const points = [];
  for (let k = semaines - 1; k >= 0; k--) {
    const d = cal.ajouterJoursIso(lundiFin, -7 * k);
    points.push({ periode_debut: d, valeur: sai.semaineIso(d) === semaine ? pic : 100 });
  }
  return { source, mesure, points };
}

test('profils saisonniers : pic, années observées, confiance, choix de la source', () => {
  assert.equal(sai.semaineIso('2026-12-07'), 50);
  assert.equal(sai.semaineIso('2026-01-01'), 1);
  assert.equal(sai.semaineIso('2026-12-31'), 52, 'semaine 53 rangée avec la 52');
  assert.equal(sai.lundiDe('2026-11-29'), '2026-11-23');
  const lundiRef = '2026-11-23';
  const p3 = sai.profilSerie(serie('wikipedia_vues', 'pages_vues', lundiRef, 156, 41, 500), lundiRef);
  assert.equal(p3.annees_observees, 3);
  assert.equal(p3.confiance, 'forte');
  assert.equal(p3.semaine_pic, 41);
  assert.ok(p3.coefficient_pic > 2 && p3.coefficient_pic < 4, 'pic lissé sur 3 semaines');
  assert.ok(p3.coefficients[39] < p3.coefficients[40] && p3.coefficients[41] < p3.coefficients[40], 'pic centré');
  assert.equal(p3.coefficients.length, 52);
  const moy = p3.coefficients.reduce((a, x) => a + x, 0) / 52;
  assert.ok(Math.abs(moy - 1) < 0.01, 'moyenne des coefficients = 1');
  const p1 = sai.profilSerie(serie('gsc', 'impressions', lundiRef, 60, 41, 500), lundiRef);
  assert.equal(p1.annees_observees, 1);
  assert.equal(p1.confiance, 'faible');
  assert.equal(sai.profilSerie(serie('gsc', 'impressions', lundiRef, 40, 41, 500), lundiRef), null, 'moins de 52 semaines');
  const plat = sai.profilSerie(serie('gsc', 'impressions', lundiRef, 104, 41, 100), lundiRef);
  assert.ok(plat.coefficients.every(c => Math.abs(c - 1) < 0.001), 'série plate : tout à 1');
  const choix = sai.profilSujet('kanelbulle', [serie('gsc', 'impressions', lundiRef, 60, 41, 500), serie('wikipedia_vues', 'pages_vues', lundiRef, 156, 41, 500)], lundiRef);
  assert.equal(choix.source, 'wikipedia_vues', 'plus d’années observées');
  assert.deepEqual(choix.sources_examinees, ['gsc', 'wikipedia_vues']);
  const egalite = sai.profilSujet('kanelbulle', [serie('wikipedia_vues', 'pages_vues', lundiRef, 60, 41, 500), serie('gsc', 'impressions', lundiRef, 60, 41, 500)], lundiRef);
  assert.equal(egalite.source, 'gsc', 'à égalité, la source la plus fiable');
  assert.equal(sai.profilSujet('x', [serie('paniers_agregats', 'ajouts_panier', lundiRef, 156, 41, 500)], lundiRef), null, 'source non retenue pour la saison');
});

test('profils : semaines Google Trends datées du dimanche, rangées dans leur semaine ISO', () => {
  // Contre-revue Growth du 7/12 : aucun point Trends ne tombait sur un lundi, la source ne donnait jamais de profil.
  const lundiRef = '2026-11-23';
  const s = serie('trends', 'interet', lundiRef, 156, 41, 500);
  const dimanches = { ...s, points: s.points.map(p => ({ ...p, periode_debut: cal.ajouterJoursIso(p.periode_debut, -1) })) };
  assert.equal(sai.lundiDuPoint('2026-11-22'), '2026-11-23', 'dimanche → lundi qui suit');
  assert.equal(sai.lundiDuPoint('2026-11-23'), '2026-11-23', 'lundi inchangé');
  const p = sai.profilSerie(dimanches, lundiRef);
  assert.ok(p, 'profil calculé');
  assert.equal(p.semaine_pic, 41);
  assert.equal(p.annees_observees, 3);
});

test('profils : série clairsemée (Search Console sans semaine vide) → 52 semaines couvertes au moins', () => {
  // Compter les seuls points donnait 40 pour 60 semaines, et la contrainte de 116 faisait échouer toute la détection.
  const lundiRef = '2026-11-23';
  const s = serie('gsc', 'impressions', lundiRef, 60, 41, 500);
  const trous = { ...s, points: s.points.filter((_, i) => i % 3 !== 1) };
  const p = sai.profilSerie(trous, lundiRef);
  assert.ok(p);
  assert.equal(p.semaines_observees, 60, 'de la première semaine connue à la référence');
  assert.ok(p.semaines_observees >= 52, 'contrainte semaines_observees >= 52 de 116');
});

test('réglage Wikipedia : titres exacts des articles, aucune redirection connue', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '116_growth_saisons.sql'), 'utf8');
  const brut = sql.match(/'mie\.wikipedia_articles', '(\{[^']*(?:''[^']*)*\})'/)[1].replace(/''/g, "'");
  const articles = JSON.parse(brut);
  assert.equal(articles.semla, 'Semla (brioche)');
  assert.equal(articles['sainte lucie'], 'Sainte-Lucie (fête)');
  assert.equal(articles.fika, 'Fika (pause café)');
  assert.equal(articles.midsommar, 'Midsummer');
  assert.equal(articles.knackebrod, 'Pain croquant suédois');
  assert.equal(articles.kraftskiva, 'Festin d\'écrevisses');
  // Redirections ou homonymies relevées le 7/12 : leurs vues ne comptent pas l'article visé.
  for (const t of ['Semla', 'Sainte-Lucie', 'Fika', 'Midsommar', 'Knäckebröd', 'Kräftskiva']) assert.ok(!Object.values(articles).includes(t), t);
  assert.ok(Object.keys(articles).length <= 40);
});

const res = (cle, catalog_match, produit_nom = null, product_id = null) => [cle, { cle, type: 'produit', catalog_match, product_id, produit_nom, score: 1, resolu_par: 'regle' }];

test('D3 : pic de profil proche, la montée ne remonte jamais avant la première tournée possible', () => {
  // Contre-revue Growth du 7/12 : la montée remontait jusqu'à aujourd'hui, la dernière tournée tombait
  // dans le passé et l'action disait « vendre le stock en place » pour un pic encore atteignable.
  const jour = '2026-12-07';
  const lundiRef = '2026-11-23';
  const points = [];
  for (let k = 155; k >= 0; k--) {
    const d = cal.ajouterJoursIso(lundiRef, -7 * k);
    const w = sai.semaineIso(d);
    points.push({ periode_debut: d, valeur: w === 1 ? 700 : w === 52 || w === 51 || w === 50 ? 300 : 100 });
  }
  const profil = sai.profilSujet('pepparkakor', [{ source: 'wikipedia_vues', mesure: 'pages_vues', points }], lundiRef);
  const out = sai.detecterSaisons({
    jour, evenements: [], profils: new Map([['pepparkakor', profil]]),
    resolutions: new Map([res('pepparkakor', 'oui', 'Pepparkakor', 'p-pk')]), reglages: sai.REGLAGES_SAISON_DEFAUT, verifieLe: 'x',
  });
  assert.equal(out.length, 1);
  const s = out[0].signals.saison;
  const plancher = cal.ajouterJoursIso(jour, sai.REGLAGES_SAISON_DEFAUT.delaiTourneeJours + 3);
  assert.ok(s.date_debut >= plancher, `début ${s.date_debut} ≥ ${plancher}`);
  assert.ok(s.derniere_tournee >= jour, `dernière tournée ${s.derniere_tournee} pas dans le passé`);
  assert.doesNotMatch(out[0].signals.action_recommandee, /est passée/);
  assert.equal(new Date(s.date_pic + 'T00:00:00Z').getUTCDay(), 1, 'pic un lundi');
});

test('D3 : fêtes dont la préparation a commencé, dates de stock et de tournée', () => {
  const jour = '2026-12-07';
  const evenements = cal.evenementsAVenir(jour, 400);
  const out = sai.detecterSaisons({
    jour, evenements, profils: new Map(), reglages: sai.REGLAGES_SAISON_DEFAUT, verifieLe: '2026-12-07T05:30:00.000Z',
    resolutions: new Map([res('semla', 'epuise', 'Semla Pågen', 'p-semla'), res('mandelmassa', 'oui', 'Mandelmassa', 'p-mm')]),
  });
  const codes = out.map(o => o.signals.saison.code);
  assert.deepEqual(codes, ['lucia', 'jul', 'noel_fr', 'fettisdagen'], 'ordre du pic ; Chandeleur pas encore ouverte');
  const lucia = out[0];
  assert.equal(lucia.type, 'mie.saison');
  assert.equal(lucia.subject_type, 'event');
  assert.equal(lucia.dedupe_key, 'mie:saison lucia 2026');
  assert.equal(lucia.signals.cle, 'saison lucia 2026');
  assert.equal(lucia.signals.saison.date_limite_stock, '2026-11-26');
  assert.equal(lucia.signals.saison.derniere_tournee, '2026-11-05');
  assert.match(lucia.signals.action_recommandee, /est passée, vendre le stock en place/);
  assert.equal(lucia.expires_at, '2026-12-14T00:00:00.000Z');
  const semla = out[3];
  assert.equal(semla.signals.saison.date_debut, '2027-01-12');
  assert.equal(semla.signals.saison.date_limite_stock, '2027-01-09');
  assert.equal(semla.signals.saison.derniere_tournee, '2026-12-19');
  assert.match(semla.signals.action_recommandee, /tournée du 19 décembre au plus tard/);
  assert.match(semla.signals.action_recommandee, /à réapprovisionner : Semla Pågen/);
  assert.equal(semla.signals.saison.produits_au_catalogue, 1);
  assert.equal(semla.signals.demande.niveau, 'inconnu', 'sans profil, la demande n’est pas inventée');
  assert.equal(semla.confidence, 0.4);
  assert.equal(semla.value_90d_eur, 0);
  assert.equal(semla.risk, 'R1');
  // Délai de tournée allongé : la Chandeleur s'ouvre aussi.
  const long = sai.detecterSaisons({ jour, evenements, profils: new Map(), resolutions: new Map(), reglages: { ...sai.REGLAGES_SAISON_DEFAUT, delaiTourneeJours: 40 }, verifieLe: 'x' });
  assert.ok(long.some(o => o.signals.saison.code === 'chandeleur'));
  const borne = sai.detecterSaisons({ jour, evenements, profils: new Map(), resolutions: new Map(), reglages: { ...sai.REGLAGES_SAISON_DEFAUT, maxSaisons: 2 }, verifieLe: 'x' });
  assert.equal(borne.length, 2);
});

test('D3 : pic annoncé par un profil, sujets déjà portés par une fête écartés', () => {
  const jour = '2026-12-07';
  const lundiRef = '2026-11-23';
  // Pic en semaine ISO 3 (mi-janvier 2027), dans les 6 semaines après la prochaine tournée possible.
  const pDaim = sai.profilSujet('daim', [serie('wikipedia_vues', 'pages_vues', lundiRef, 156, 3, 600)], lundiRef);
  const pSemla = sai.profilSujet('semla', [serie('wikipedia_vues', 'pages_vues', lundiRef, 156, 3, 600)], lundiRef);
  const pMarque = sai.profilSujet('swedish cravings', [serie('gsc', 'impressions', lundiRef, 156, 3, 600)], lundiRef);
  const profils = new Map([['daim', pDaim], ['semla', pSemla], ['swedish cravings', pMarque]]);
  const resolutions = new Map([res('daim', 'oui', 'Daim', 'p-daim'), res('semla', 'oui', 'Semla', 'p-semla'), ['swedish cravings', { cle: 'swedish cravings', catalog_match: 'exclu' }]]);
  const evenements = cal.evenementsAVenir(jour, 400);
  const out = sai.detecterSaisons({ jour, evenements, profils, resolutions, reglages: sai.REGLAGES_SAISON_DEFAUT, verifieLe: 'x' });
  const daim = out.find(o => o.signals.cle === 'saison daim');
  assert.ok(daim, 'pic de profil détecté');
  assert.equal(daim.signals.sujet_cle, 'daim');
  assert.equal(daim.subject_type, 'product');
  assert.equal(daim.subject_ref, 'p-daim');
  assert.equal(sai.semaineIso(daim.signals.saison.date_pic), 3);
  assert.equal(daim.signals.demande.niveau, 'fort');
  assert.equal(daim.confidence, 0.8);
  assert.deepEqual(daim.signals.sources, ['wikipedia_vues']);
  assert.ok(!out.some(o => o.signals.cle === 'saison semla'), 'semla est portée par Fettisdagen');
  assert.ok(!out.some(o => o.signals.cle === 'saison swedish cravings'), 'requête de marque exclue');
  const fett = out.find(o => o.signals.saison.code === 'fettisdagen');
  const semla = fett.signals.saison.sujets.find(s => s.cle === 'semla');
  assert.equal(semla.profil.source, 'wikipedia_vues', 'la fête reprend le profil de ses sujets');
});

test('réglages D3 : valeurs bornées, défaut sinon', () => {
  assert.deepEqual(sai.reglagesSaison({}), sai.REGLAGES_SAISON_DEFAUT);
  assert.deepEqual(sai.reglagesSaison({ 'mie.delai_tournee_jours': '30', 'mie.saison_coefficient_pic': 2, 'mie.max_saisons': 5 }), { delaiTourneeJours: 30, coefficientPic: 2, maxSaisons: 5 });
  assert.deepEqual(sai.reglagesSaison({ 'mie.delai_tournee_jours': -1, 'mie.saison_coefficient_pic': 0.5, 'mie.max_saisons': 1000 }), sai.REGLAGES_SAISON_DEFAUT);
});
