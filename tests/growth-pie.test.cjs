const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./growth/charger-ts.cjs');

/* Moteur PIE (G02) : logique pure, sur données fictives uniquement.
   Aucun accès réseau ni base : lib/lots importe le client Supabase,
   remplacé par une doublure vide. */

const doublures = { '@/lib/supabase': { supabaseAdmin: {} } };
const P = (f) => chargerTs('src/lib/growth/moteurs/pie/' + f, doublures);
const prev = P('prevision.ts');
const rup = P('ruptures.ts');
const qte = P('quantites.ts');
const opt = P('optimisation.ts');
const sco = P('score.ts');
const aff = P('affinites.ts');
const com = P('commun.ts');
const lotsDluo = P('lots-dluo.ts');
const lib = P('libelles.ts');
const ana = P('analyse.ts');

const proche = (a, b, eps = 1e-6, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg || ''} ${a} ≠ ${b}`);

test('Croston et SBA : valeurs calculées à la main', () => {
  const s = [0, 0, 3, 0, 0, 0, 2, 0, 1, 0];
  // z : 3 → 2,9 → 2,71 ; p : 3 → 3,1 → 2,99
  proche(prev.croston(s, 0.1, false), 2.71 / 2.99);
  proche(prev.croston(s, 0.1, true), 0.95 * 2.71 / 2.99);
  assert.equal(prev.croston([0, 0, 0], 0.1), 0);
  // Une seule vente : z = taille, p = rang.
  proche(prev.croston([0, 0, 0, 4], 0.2, false), 1);
  // Lissage simple : niveau initial = moyenne des 4 premières (5), puis 5 + 0,5 × (10 − 5).
  proche(prev.lissageSimple([2, 4, 6, 8, 10], 0.5), 7.5);
});

test('classification ADI / CV² et choix de la méthode', () => {
  const c1 = prev.classer([0, 0, 3, 0, 0, 0, 2, 0, 1, 0]);
  assert.equal(c1.classe, 'intermittent');
  proche(c1.adi, 10 / 3);
  proche(c1.cv2, (2 / 3) / 4);
  assert.equal(prev.classer([5, 6, 5, 6]).classe, 'regulier');
  assert.equal(prev.classer([1, 10, 1, 10]).classe, 'erratique');
  assert.equal(prev.classer([0, 1, 0, 0, 9, 0]).classe, 'sporadique');
  assert.equal(prev.classer([0, 0, 0]).classe, 'sans_demande');
  assert.equal(prev.classer([0, 2, 0, 0]).classe, 'insuffisant');

  assert.equal(prev.prevoirHebdo([0, 0, 3, 0, 0, 0, 2, 0, 1, 0], 0.1).methode, 'sba');
  assert.equal(prev.prevoirHebdo([5, 6, 5, 6, 5, 6], 0.1).methode, 'ses');
  const vide = prev.prevoirHebdo([0, 0, 0, 0, 0], 0.1);
  assert.deepEqual([vide.methode, vide.hebdo, vide.confiance], ['aucune', 0, 0]);
  // Historique trop court : repli sur le taux corrigé, confiance plafonnée.
  const court = prev.prevoirHebdo([1, 0], 0.1, 0.7);
  assert.equal(court.methode, 'moyenne');
  proche(court.hebdo, 0.7);
  assert.ok(court.confiance <= 0.3);
});

test('saisonnalité : Pâques, fenêtres et facteur moyen', () => {
  assert.equal(prev.paques(2026), '2026-04-05');
  assert.equal(prev.paques(2027), '2027-03-28');
  const semla = { code: 'semla', debut: '01-07', fin: { paques: -47 }, facteur: 1.5, tags: ['semla'] };
  assert.ok(prev.dansSaison(semla, '2027-02-09'));   // fettisdagen 2027 = 9 février
  assert.ok(!prev.dansSaison(semla, '2027-02-10'));
  assert.equal(prev.facteurJour('2027-01-20', [semla], ['semla']), 1.5);
  assert.equal(prev.facteurJour('2027-01-20', [semla], ['kaffe']), 1, 'saison réservée aux produits étiquetés');
  // Fenêtre à cheval sur le Nouvel An.
  const hiver = { code: 'h', debut: '12-20', fin: '01-05', facteur: 2, tags: [] };
  assert.ok(prev.dansSaison(hiver, '2027-01-03'));
  assert.ok(prev.dansSaison(hiver, '2026-12-31'));
  // Facteur moyen sur 10 jours dont 5 dans la fenêtre « jul » à 1,15 par défaut.
  proche(prev.facteurMoyen('2026-12-20', 10, com.SAISONS_DEFAUT, []), (5 * 1.15 + 5) / 10, 1e-9);
});

test('loi de la demande : Poisson, binomiale négative, quantiles', () => {
  assert.equal(prev.quantile(2, 1, 0.9).valeur, 4);
  assert.equal(prev.quantile(2, 1, 0.9).loi, 'poisson');
  assert.equal(prev.quantile(10, 1, 0.9).valeur, 14);
  const nb = prev.quantile(2, 3, 0.9);
  assert.equal(nb.loi, 'binomiale_negative');
  assert.ok(nb.valeur >= 4, 'la surdispersion élargit le p90');
  const { p } = prev.masses(3, 2.5, 200);
  proche(p.reduce((s, x) => s + x, 0), 1, 1e-9);
  proche(p.reduce((s, x, k) => s + k * x, 0), 3, 1e-6, 'moyenne conservée');
  const pa = prev.probasAuMoins(2, 1, 5);
  for (let i = 1; i < pa.length; i++) assert.ok(pa[i] <= pa[i - 1], 'P(D ≥ n) décroissante');
  proche(pa[0], 1 - Math.exp(-2));
  assert.equal(prev.quantile(0, 1, 0.9).valeur, 0);
});

test('ruptures : rejeu du stock et épisodes', () => {
  const m = { entrees: { '2026-01-01': 3, '2026-01-10': 5 }, sorties: {}, ventes: { '2026-01-02': 1, '2026-01-03': 2 } };
  assert.equal(rup.debutProduit(m), '2026-01-01');
  const r = rup.rejouer(m, '2026-01-01', '2026-01-12');
  assert.equal(r.fiabilite, 1);
  assert.deepEqual(rup.episodes(r.jours), [{ debut: '2026-01-04', fin: '2026-01-09', jours: 6, en_cours: false }]);
  // Rupture qui dure jusqu'à aujourd'hui.
  const r2 = rup.rejouer({ entrees: { '2026-01-01': 2 }, sorties: {}, ventes: { '2026-01-02': 2 } }, '2026-01-01', '2026-01-06');
  assert.deepEqual(rup.episodes(r2.jours), [{ debut: '2026-01-03', fin: null, jours: 4, en_cours: true }]);
  // Une vente sans stock rejoué : le jour reste disponible, la fiabilité baisse.
  const r3 = rup.rejouer({ entrees: {}, sorties: {}, ventes: { '2026-01-02': 1 } }, '2026-01-01', '2026-01-03');
  assert.equal(r3.jours[1].dispo, true);
  assert.equal(r3.fiabilite, 0);
  // Ajustement d'inventaire négatif : sortie hors vente.
  const r4 = rup.rejouer({ entrees: { '2026-01-01': 2 }, sorties: { '2026-01-02': 2 }, ventes: {} }, '2026-01-01', '2026-01-04');
  assert.deepEqual(rup.episodes(r4.jours).map(e => e.debut), ['2026-01-03']);
});

test('ruptures : réconciliation avec le stock réel', () => {
  const ouvert = [{ debut: '2026-01-03', fin: null, jours: 4, en_cours: true }];
  assert.equal(rup.reconcilier(ouvert, 5, '2026-01-06', '2026-01-02', '2026-01-01').ajuste, 'ecarte');
  assert.deepEqual(rup.reconcilier(ouvert, 5, '2026-01-06', '2026-01-02', '2026-01-01').episodes, []);
  const r = rup.reconcilier([], 0, '2026-01-10', '2026-01-05', '2026-01-01');
  assert.equal(r.ajuste, 'ouvert');
  assert.deepEqual(r.episodes, [{ debut: '2026-01-06', fin: null, jours: 5, en_cours: true }]);
  assert.equal(rup.reconcilier([], 0, '2026-01-10', null, null).episodes.length, 0, 'jamais vendu ni reçu : rien');
});

test('ventes perdues : taux avant rupture × jours × (1 − substitution)', () => {
  // 30 jours en stock avec 15 ventes (0,5 / jour), puis 10 jours de rupture en cours.
  const jours = [];
  for (let i = 0; i < 30; i++) jours.push({ jour: com.ajouterJours('2026-03-01', i), stock: 10, dispo: true, ventes: i % 2 === 0 ? 1 : 0 });
  for (let i = 30; i < 40; i++) jours.push({ jour: com.ajouterJours('2026-03-01', i), stock: 0, dispo: false, ventes: 0 });
  const eps = rup.episodes(jours);
  assert.equal(eps.length, 1);
  const auj = com.ajouterJours('2026-03-01', 39);
  const v = rup.ventesPerdues({ episodes: eps, jours, aujourdhui: auj, fenetre: 90, joursMin: 14, substitution: 0.3, prixHt: 10, margeUnit: 4, repliTauxJour: 0 });
  assert.equal(v.length, 1);
  assert.equal(v[0].source_taux, 'avant_rupture');
  assert.equal(v[0].jours, 10);
  proche(v[0].unites, 3.5);
  proche(v[0].ca_eur, 35);
  proche(v[0].marge_eur, 14);
  assert.equal(v[0].en_cours, true);
  // Coût inconnu : CA perdu oui, marge non.
  assert.equal(rup.ventesPerdues({ episodes: eps, jours, aujourdhui: auj, fenetre: 90, joursMin: 14, substitution: 0.3, prixHt: 10, margeUnit: null, repliTauxJour: 0 })[0].marge_eur, null);
  // Fenêtre plus courte que l'épisode : seuls les jours de la fenêtre comptent.
  proche(rup.ventesPerdues({ episodes: eps, jours, aujourdhui: auj, fenetre: 4, joursMin: 14, substitution: 0, prixHt: 10, margeUnit: 4, repliTauxJour: 0 })[0].unites, 2);
  // Rupture plus longue que la mesure du taux : pas d'extrapolation au-delà des 30 jours mesurés.
  const long = jours.slice(0, 30);
  for (let i = 30; i < 100; i++) long.push({ jour: com.ajouterJours('2026-03-01', i), stock: 0, dispo: false, ventes: 0 });
  const vl = rup.ventesPerdues({ episodes: rup.episodes(long), jours: long, aujourdhui: com.ajouterJours('2026-03-01', 99), fenetre: 90, joursMin: 14, substitution: 0, prixHt: 10, margeUnit: 4, repliTauxJour: 0 });
  assert.equal(vl[0].jours, 70);
  assert.equal(vl[0].jours_mesure, 30);
  assert.equal(vl[0].jours_valorises, 30);
  proche(vl[0].unites, 15, 1e-6, 'jamais plus que les ventes mesurées sur une durée égale');
  // Pas assez de jours disponibles avant, aucun repli : aucune perte inventée.
  const courts = jours.slice(25);
  assert.equal(rup.ventesPerdues({ episodes: rup.episodes(courts), jours: courts, aujourdhui: auj, fenetre: 90, joursMin: 14, substitution: 0.3, prixHt: 10, margeUnit: 4, repliTauxJour: 0 }).length, 0);
  // Série hebdomadaire : semaines de rupture censurées.
  const s = rup.serieHebdo(jours, auj, 6, '2026-03-01');
  assert.equal(s.censurees, 1);
  assert.ok(s.serie.every(x => x >= 0));
});

test('couverture, rotation, conditionnement', () => {
  assert.equal(qte.couverture(5, 3, 0.5), 16);
  assert.equal(qte.couverture(-2, 0, 0.5), 0);
  assert.equal(qte.couverture(5, 0, 0), null);
  assert.equal(qte.rotation(12, 4), 3);
  assert.equal(qte.rotation(12, 0), null);
  // Poisson(10) : p90 = 14 ; position 3 ⇒ besoin 11 ⇒ 2 cartons de 6.
  const q = qte.quantiteACommander({ moyenne: 10, vmr: 1, service: 0.9, position: 3, pack: 6, besoinMin: 0.5, plafond: null });
  assert.deepEqual([q.cible, q.besoin, q.arrondie, q.finale], [14, 11, 12, 12]);
  proche(q.securite, 4);
  assert.ok(q.motifs.some(m => m.code === 'arrondi_pack'));
  // Déjà couvert : rien.
  assert.equal(qte.quantiteACommander({ moyenne: 10, vmr: 1, service: 0.9, position: 20, pack: 6, besoinMin: 0.5, plafond: null }).finale, 0);
  // Sous le minimum utile : rien.
  const petit = qte.quantiteACommander({ moyenne: 0.05, vmr: 1, service: 0.5, position: -0.6, pack: 1, besoinMin: 1, plafond: null });
  assert.equal(petit.finale, 0);
});

test('péremption : lots restants, unités à risque et plafond de commande', () => {
  const auj = '2026-12-06';
  const lots = [
    { quantity: 10, best_before: com.ajouterJours(auj, 20), created_at: com.ajouterJours(auj, -40) + 'T10:00:00Z' },
    { quantity: 10, best_before: com.ajouterJours(auj, 100), created_at: com.ajouterJours(auj, -10) + 'T10:00:00Z' },
  ];
  const p = qte.analyserPeremption(lots, 12, 0.1, auj, 14);
  assert.deepEqual(p.restants.map(l => l.quantite), [2, 10]);
  assert.equal(p.premiereDluo, com.ajouterJours(auj, 20));
  assert.equal(p.dureeVieJours, 60);
  assert.equal(p.unitesARisque, 3); // 1,4 sur le premier lot + 2 sur le second
  // Plafond : vente des unités achetées entre leur mise en rayon (jour 10) et 7 + 60 − 14 = 53.
  assert.equal(qte.plafondPeremption({ dureeVieJours: 60, delaiJours: 7, marge: 14, tauxJour: 0.5, position: 5 }), 21);
  assert.equal(qte.plafondPeremption({ dureeVieJours: null, delaiJours: 7, marge: 14, tauxJour: 0.5, position: 5 }), null);
  const q = qte.quantiteACommander({ moyenne: 10, vmr: 1, service: 0.9, position: 3, pack: 6, besoinMin: 0.5, plafond: 10 });
  assert.equal(q.finale, 6, 'plafonné au carton entier sous le plafond');
  assert.ok(q.motifs.some(m => m.code === 'plafond_peremption'));
});

/** Optimum exact par énumération (petits cas). */
function forceBrute(cands, budget) {
  const options = cands.map(c => {
    const out = [];
    for (let q = 0; q <= c.qteMax; q += c.pack) out.push(q);
    return out;
  });
  const p = cands.map(c => prev.probasAuMoins(c.moyenne, c.vmr, Math.max(0, Math.ceil(c.position)) + c.qteMax));
  const valeur = (i, q) => { let s = 0; for (let j = 1; j <= q; j++) { const k = cands[i].position + j; s += k <= 0 ? 1 : p[i][k - 1]; } return s * cands[i].margeUnit; };
  let best = 0;
  const rec = (i, reste, v) => {
    if (i === cands.length) { best = Math.max(best, v); return; }
    for (const q of options[i]) { const cout = q * cands[i].coutAchat; if (cout <= reste + 1e-9) rec(i + 1, reste - cout, v + valeur(i, q)); }
  };
  rec(0, budget, 0);
  return best;
}

test('tournée sous budget : glouton optimal à coût de carton égal, budget jamais dépassé', () => {
  const cands = [
    { id: 'a', pack: 2, coutAchat: 3, margeUnit: 2, moyenne: 6, vmr: 1, position: 1, qteMax: 8 },
    { id: 'b', pack: 2, coutAchat: 3, margeUnit: 3, moyenne: 2, vmr: 2, position: 0, qteMax: 6 },
    { id: 'c', pack: 2, coutAchat: 3, margeUnit: 1.5, moyenne: 9, vmr: 1, position: 4, qteMax: 10 },
  ];
  for (const budget of [0, 6, 12, 18, 30, 60]) {
    const r = opt.optimiser(cands, budget);
    assert.ok(r.depense <= budget + 1e-9, 'budget respecté');
    const v = r.choix.reduce((s, c) => s + c.margeAttendue, 0);
    proche(v, forceBrute(cands, budget), 0.02, `budget ${budget}`);
  }
  // Coûts différents : budget respecté, écart à l'optimum borné par un carton.
  const mixtes = [
    { id: 'x', pack: 1, coutAchat: 4, margeUnit: 3, moyenne: 3, vmr: 1, position: 0, qteMax: 4 },
    { id: 'y', pack: 3, coutAchat: 1.5, margeUnit: 1, moyenne: 5, vmr: 1.5, position: 0, qteMax: 9 },
    { id: 'z', pack: 2, coutAchat: 2.5, margeUnit: 2.2, moyenne: 1, vmr: 1, position: 0, qteMax: 4 },
  ];
  for (const budget of [5, 9, 14, 20]) {
    const r = opt.optimiser(mixtes, budget);
    assert.ok(r.depense <= budget + 1e-9);
    const v = r.choix.reduce((s, c) => s + c.margeAttendue, 0);
    const maxCarton = Math.max(...mixtes.map(c => c.pack * c.margeUnit));
    assert.ok(v >= forceBrute(mixtes, budget) - maxCarton - 1e-6, `budget ${budget}`);
  }
  // Sans budget : toute la recommandation, même sans coût connu.
  const libre = opt.optimiser([...cands, { id: 'd', pack: 1, coutAchat: null, margeUnit: null, moyenne: 1, vmr: 1, position: 0, qteMax: 2 }], null);
  assert.equal(libre.choix.length, 4);
  assert.deepEqual(libre.choix.map(c => c.quantite), [8, 6, 10, 2]);
  // Avec budget : sans coût, écarté et signalé.
  const avec = opt.optimiser([{ id: 'd', pack: 1, coutAchat: null, margeUnit: null, moyenne: 1, vmr: 1, position: 0, qteMax: 2 }], 100);
  assert.deepEqual(avec.exclus, [{ id: 'd', quantite: 2, motif: 'cout_manquant' }]);
});

test('score : 9 composantes expliquées, données absentes = neutre et qualité réduite', () => {
  const base = { alertes: 0, ageJours: 300, enStock: true, couverture: 40, acheteurs: 4, racheteurs: 1, categorie: 'godis', etiquettes: [], frais: false, retraitSeul: false, precommande: false };
  const s = sco.scorer([
    { ...base, id: 'a', ventes90: 12, margeUnit: 3 },
    { ...base, id: 'b', ventes90: 2, margeUnit: null, enStock: false, couverture: 0 },
    { ...base, id: 'neuf', ventes90: 0, ageJours: 10, margeUnit: 2, acheteurs: 0, racheteurs: 0, frais: true },
  ], { poids: com.POIDS_DEFAUT, couvertureOkJours: 21, poidsImpression: 0.005, saisons: [], aujourdhui: '2026-12-06' });
  const [a, b, neuf] = s;
  for (const x of s) {
    assert.equal(Object.keys(x.composantes).length, 9);
    assert.ok(x.score >= 0 && x.score <= 1);
    for (const c of Object.values(x.composantes)) assert.ok(c.explication && c.explication.code, 'chaque composante a une explication');
  }
  assert.equal(a.composantes.conversion.valeur, null);
  assert.equal(a.composantes.conversion.explication.code, 'source_absente');
  assert.equal(a.composantes.stock.valeur, 1);
  proche(a.data_quality, 0.75, 1e-9, 'Google absent : 25 % des poids non mesurés');
  assert.equal(b.composantes.stock.valeur, 0);
  assert.equal(b.composantes.marge.explication.code, 'marge_inconnue');
  assert.ok(b.data_quality < a.data_quality);
  assert.equal(neuf.composantes.demande.valeur, null);
  assert.equal(neuf.composantes.demande.explication.code, 'demande_neuf');
  assert.equal(neuf.composantes.logistique.valeur, 0.5);
  assert.ok(a.score > b.score);
  // Libellé lisible de chaque explication.
  assert.match(lib.libelleMotif(a.composantes.stock.explication), /Couverture 40 j/);
  assert.match(lib.libelleMotif({ code: 'logistique', frais: true, retrait: false, precommande: false }, 'en'), /Fresh yes/);
  // Contribution C06 : remplace la marge unitaire.
  const c06 = sco.scorer([{ ...base, id: 'a', ventes90: 1, margeUnit: 3, contribution: 1.2 }, { ...base, id: 'b', ventes90: 1, margeUnit: 1 }],
    { poids: com.POIDS_DEFAUT, couvertureOkJours: 21, poidsImpression: 0, saisons: [], aujourdhui: '2026-12-06' });
  assert.equal(c06[0].composantes.marge.explication.code, 'marge_c06');
});

test('associations : support, confiance, lift, seuil minimal', () => {
  const r = aff.affinites([['a', 'b'], ['a', 'b', 'c'], ['a'], ['b', 'c', 'c']], 2);
  assert.equal(r.length, 2, 'a|c vue une seule fois : écartée');
  const ab = r.find(x => x.product_a === 'a' && x.product_b === 'b');
  const bc = r.find(x => x.product_a === 'b' && x.product_b === 'c');
  assert.deepEqual([ab.n_ab, ab.n_a, ab.n_b, ab.commandes], [2, 3, 3, 4]);
  proche(ab.support, 0.5);
  proche(ab.confidence_ab, 0.6667, 1e-4);
  proche(ab.lift, 0.8889, 1e-4);
  proche(bc.confidence_ba, 1);
  proche(bc.lift, 1.3333, 1e-4);
  assert.equal(r[0], bc, 'triées par lift');
});

test('lots avec date de durabilité : validation', () => {
  const ok = lotsDluo.validerLot({ product_id: '00000000-0000-4000-8000-000000000001', quantity: 12, best_before: '2027-03-01' }, '2026-12-06');
  assert.equal(ok.ok, true);
  assert.equal(ok.lot.source, 'admin');
  for (const corps of [
    { product_id: 'x', quantity: 1, best_before: '2027-03-01' },
    { product_id: '00000000-0000-4000-8000-000000000001', quantity: 0, best_before: '2027-03-01' },
    { product_id: '00000000-0000-4000-8000-000000000001', quantity: 1.5, best_before: '2027-03-01' },
    { product_id: '00000000-0000-4000-8000-000000000001', quantity: 1, best_before: '2027-02-30' },
    { product_id: '00000000-0000-4000-8000-000000000001', quantity: 1, best_before: '2040-01-01' },
    { product_id: '00000000-0000-4000-8000-000000000001', quantity: 1, best_before: '2027-03-01', reception_id: 'nope' },
  ]) assert.equal(lotsDluo.validerLot(corps, '2026-12-06').ok, false, JSON.stringify(corps));
});

test('réglages : valeurs neutres, budget null = sans contrainte, bornes', () => {
  const r = com.reglagesPie({});
  assert.equal(r.budgetTournee, null);
  assert.equal(r.substitution, 0.3);
  assert.equal(r.niveauService, 0.9);
  assert.equal(com.reglagesPie({ 'pie.budget_tournee_eur': 120 }).budgetTournee, 120);
  assert.equal(com.reglagesPie({ 'pie.substitution': 7 }).substitution, 1);
  assert.equal(com.reglagesPie({ 'pie.score.poids': { demande: 1 } }).poids.demande, 1);
  assert.equal(com.reglagesPie({ 'pie.score.poids': { demande: 1 } }).poids.marge, 0.15);
});

test('API : paramètres du recalcul validés', () => {
  const api = P('api.ts');
  const ok = api.lireParams(new URLSearchParams('budget=120,5&fournisseur=00000000-0000-4000-8000-000000000001'));
  assert.deepEqual(ok, { ok: true, params: { budget: 120.5, fournisseur: '00000000-0000-4000-8000-000000000001' }, recalcul: true });
  assert.deepEqual(api.lireParams(new URLSearchParams('budget=aucun')).params, { budget: null });
  assert.deepEqual(api.lireParams(new URLSearchParams('')), { ok: true, params: {}, recalcul: false });
  assert.equal(api.lireParams(new URLSearchParams('budget=-3')).ok, false);
  assert.equal(api.lireParams(new URLSearchParams('fournisseur=x')).ok, false);
});

test('tâches PIE enregistrées, sans exécuteur', () => {
  const { TACHES_PIE } = chargerTs('src/lib/growth/jobs/pie.ts', doublures);
  assert.deepEqual(Object.keys(TACHES_PIE).sort(), ['pie.affinites', 'pie.previsions', 'pie.reassort', 'pie.scores']);
  const { EXECUTEURS } = chargerTs('src/lib/growth/jobs/executeurs.ts', doublures);
  assert.ok(!Object.keys(EXECUTEURS).some(k => k.startsWith('pie.')), 'aucune action PIE exécutable');
});

/* ─── Bout en bout sur un petit catalogue fictif ─────────────── */
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function catalogue(auj) {
  const produits = [
    // A : se vendait bien, épuisé depuis 20 jours et masqué par le déclencheur.
    { id: ID(1), nom: 'Produit A', prix: 6, cout: 3, stock: 0, reserve: 0, track_stock: true, is_active: false, tags: ['masque-rupture'], categorie_id: 'c1', pack: 4, bundle: false, created_at: '2026-05-01' },
    // B : en stock, ventes lentes.
    { id: ID(2), nom: 'Produit B', prix: 4, cout: 2, stock: 30, reserve: 0, track_stock: true, is_active: true, tags: [], categorie_id: 'c1', pack: 1, bundle: false, created_at: '2026-05-01' },
    // C : retiré à la main (inactif sans étiquette) : ni perte ni réassort.
    { id: ID(3), nom: 'Produit C', prix: 5, cout: 2, stock: 0, reserve: 0, track_stock: true, is_active: false, tags: [], categorie_id: 'c1', pack: 1, bundle: false, created_at: '2026-05-01' },
    // Box : A + B, ses ventes comptent pour ses sachets.
    { id: ID(9), nom: 'Box', prix: 12, cout: 6, stock: 0, reserve: 0, track_stock: true, is_active: true, tags: ['box'], categorie_id: 'c2', pack: 1, bundle: true, created_at: '2026-05-01' },
  ];
  const commandes = [];
  const receptions = [{ jour: com.ajouterJours(auj, -120), lignes: [{ product_id: ID(1), qty: 50 }, { product_id: ID(2), qty: 40 }, { product_id: ID(3), qty: 5 }] }];
  let n = 0;
  // A : 0,5 / jour pendant 100 jours (tant qu'il en reste), B : 1 tous les 10 jours, C : 1 tous les 5 jours.
  for (let i = 120; i >= 21; i--) {
    const jour = com.ajouterJours(auj, -i);
    const lignes = [];
    if (i % 2 === 0) lignes.push({ product_id: ID(1), qty: 1 });
    if (i % 10 === 0) lignes.push({ product_id: ID(2), qty: 1 });
    if (i % 5 === 0) lignes.push({ product_id: ID(3), qty: 1 });
    if (lignes.length) commandes.push({ id: 'o' + (n++), jour, lignes, client: 'c' + (i % 7) });
  }
  commandes.push({ id: 'box', jour: com.ajouterJours(auj, -21), lignes: [{ product_id: ID(9), qty: 1 }], client: 'c1' });
  return {
    aujourdhui: auj, produits,
    categories: [{ id: 'c1', slug: 'godis', nom: 'Bonbons' }, { id: 'c2', slug: 'box', nom: 'Box' }],
    commandes, receptions, ajustements: [],
    compositions: { [ID(9)]: [{ product_id: ID(1), qty: 1 }, { product_id: ID(2), qty: 1 }] },
    enRoute: {}, sources: { [ID(1)]: [{ fournisseur_id: 'f1', cout: 2.5, pack: 4, habituel: true, fois: 3 }] },
    fournisseurs: [{ id: 'f1', nom: 'Magasin 1', delai: 7 }],
    velocites: {}, alertes: { [ID(1)]: 2 }, lotsDluo: {},
  };
}

test('analyse de bout en bout : pertes, liste de tournée, budget, périmètre', () => {
  const auj = '2026-12-06';
  const d = catalogue(auj);
  const res = ana.analyser(d, com.reglagesPie({}));
  const ids = res.produits.map(p => p.id);
  assert.ok(ids.includes(ID(1)) && ids.includes(ID(2)));
  assert.ok(!ids.includes(ID(3)), 'produit retiré à la main hors périmètre');
  assert.ok(!ids.includes(ID(9)), 'une box n’a pas de stock propre');
  const a = res.produits.find(p => p.id === ID(1));
  assert.ok(a.rupture_en_cours, 'rupture en cours reconnue');
  assert.equal(a.unites_90j, 34 + 1, 'un jour sur deux de J−88 à J−22, plus le sachet de la box');
  const pertes = ana.classementPertes(res.produits);
  assert.equal(pertes[0].product_id, ID(1), 'la meilleure vente épuisée en tête des pertes');
  for (const x of res.produits) {
    for (const v of [x.prevision.taux_jour, x.prevision.moyenne_horizon, x.prix_ht]) assert.ok(Number.isFinite(v), 'aucun NaN');
  }
  // Sans budget : A recommandé, en cartons de 4, au magasin habituel.
  const ligneA = res.reassort.lignes.find(l => l.product_id === ID(1));
  assert.ok(ligneA && ligneA.quantite > 0 && ligneA.quantite % 4 === 0);
  assert.equal(ligneA.fournisseur, 'Magasin 1');
  assert.ok(ligneA.pourquoi.some(m => m.code === 'rupture_en_cours'));
  assert.equal(ligneA.couverture_avant, 0);
  assert.ok(ligneA.couverture_apres > 0);
  // Budget de 10 € : jamais dépassé.
  const serre = ana.analyser(d, com.reglagesPie({}), { budget: 10 });
  assert.ok(serre.reassort.total_eur <= 10);
  assert.ok(serre.reassort.exclus.some(x => x.motif === 'budget'));
  // Filtre fournisseur : seuls ses produits.
  const f1 = ana.analyser(d, com.reglagesPie({}), { fournisseur: 'f1' });
  assert.ok(f1.reassort.lignes.every(l => l.fournisseur_id === 'f1'));
  // Scores et associations présents.
  assert.equal(res.scores.length, res.produits.length);
  assert.ok(['réassort', 'surveiller', 'pousser', 'retirer'].includes(ana.recommandation(a, res.scores[0], auj, '2026-05-01')));
  // Export CSV par fournisseur et rayon.
  const csv = opt.versCsv(res.reassort.lignes, m => lib.libelleMotif(m));
  assert.ok(csv.startsWith('﻿Fournisseur;Rayon;Produit'));
  assert.match(csv, /Magasin 1;Bonbons;Produit A/);

  // Lignes à enregistrer et opportunités (risque R0, clé de déduplication par produit).
  const sor = P('sorties.ts');
  const r = com.reglagesPie({});
  const prevs = sor.lignesPrevisions(res, 'sc');
  assert.equal(prevs.length, res.produits.length);
  assert.ok(prevs.every(x => x.computed_on === auj && ['sba', 'ses', 'moyenne', 'aucune'].includes(x.methode)));
  const pertesLignes = sor.lignesPertes(res, 'sc', r);
  assert.ok(pertesLignes.length >= 1 && pertesLignes.every(x => x.jours > 0 && x.taux_substitution === 0.3));
  assert.equal(sor.agregerPertes(pertesLignes)[0].product_id, ID(1));
  const sc = sor.lignesScores(res, 'sc');
  assert.ok(sc.every(x => x.score >= 0 && x.score <= 1 && x.explanation.composantes.demande));
  assert.equal(sc.find(x => x.product_id === ID(1)).recommendation, 'réassort');
  const liste = sor.listeReassort(res, 'sc', r);
  assert.equal(liste.status, 'brouillon');
  assert.equal(liste.trip_budget_eur, null);
  const opp = sor.opportunitesRupture(res, r);
  assert.equal(opp.length, 1);
  assert.deepEqual([opp[0].engine, opp[0].risk, opp[0].dedupe_key, opp[0].subject_type], ['PIE', 'R0', `pie:rupture:${ID(1)}`, 'product']);
  assert.ok(opp[0].value_90d_eur > 0);
  const affs = sor.lignesAffinites(res, 'sc', r, new Set([ID(1), ID(2), ID(3), ID(9)]));
  assert.ok(affs.every(x => x.product_a < x.product_b && x.window_days === 365));
});

test('stock entré sans réception : repli calendaire, jamais ventes ÷ jours de vente', () => {
  const auj = '2026-12-06';
  const d = catalogue(auj);
  d.receptions = []; // stock saisi à la main : le rejeu ne voit aucune entrée
  const a = ana.analyser(d, com.reglagesPie({})).produits.find(p => p.id === ID(1));
  assert.ok(a.fiabilite_historique < 0.8);
  assert.ok(a.risques.some(m => m.code === 'historique_incomplet'));
  assert.equal(a.rotation_90j, null, 'stock moyen inconnu');
  // A vendait 0,5 / jour ; diviser par les seuls jours de vente donnerait 1 / jour.
  assert.ok(a.prevision.taux_jour > 0.3 && a.prevision.taux_jour < 0.7, `taux ${a.prevision.taux_jour}`);
  assert.ok(a.rupture_en_cours, 'le stock réel nul ouvre la rupture');
  assert.ok(a.pertes.length === 1 && a.pertes[0].taux_jour <= 0.55, 'pertes au taux calendaire');
});
