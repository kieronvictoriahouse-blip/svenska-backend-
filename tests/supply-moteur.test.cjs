const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./growth/charger-ts.cjs');

/* Supply Chain & Financial Engine : logique pure, données FICTIVES
   uniquement (aucune base, aucun réseau). Les cas reprennent la forme
   des constats de l'audit du 6/12/2026 sans en copier les données. */

const S = (f) => chargerTs('src/lib/supply/' + f);
const com = S('commun.ts');
const ano = S('socle/anomalies.ts');
const stp = S('finance/stripe.ts');
const dis = S('stock/disponibilite.ts');
const sce = S('prevision/scenarios.ts');
const ren = S('rentabilite/agregats.ts');
const tre = S('tresorerie/tresorerie.ts');
const dep = S('depenses/depenses.ts');
const bud = S('achats/budget.ts');
const prx = S('fournisseurs/prix.ts');
const tou = S('transport/tournee.ts');
const sim = S('simulation/niveaux.ts');
const ia = S('interfaces/ia.ts');
const orc = S('interfaces/orchestrateur.ts');
const dir = S('direction/questions.ts');
const jet = S('inkop/jeton.ts');

test('commun : centimes exacts, et un manquant n’est jamais 0', () => {
  assert.equal(com.versMinor(0.1 + 0.2), 30);
  assert.equal(com.versMinor(4321.09), 432109);
  assert.equal(com.versMinor(-60.3), -6030);
  const s = com.additionner([
    { valeur: com.reel(10000, 'banque') },
    { valeur: com.estime(500, 'regle', 'C') },
    { valeur: com.manquant('transport_tournee') },
    { valeur: com.reel(2000, 'urssaf', 'B'), signe: -1 },
  ]);
  assert.equal(s.minor, null, 'total refusé quand un terme manque');
  assert.equal(s.partielMinor, 8500);
  assert.equal(s.statut, 'manquant');
  assert.equal(s.fiabilite, 'M');
  assert.deepEqual(s.manquants, ['transport_tournee']);
  const ok = com.additionner([{ valeur: com.reel(100, 'a') }, { valeur: com.estime(50, 'b', 'D') }]);
  assert.deepEqual([ok.minor, ok.statut, ok.fiabilite], [150, 'estime', 'D']);
  assert.throws(() => com.reel(1.5, 'x'), /entier/);
});

test('S00 : TVA déductible en franchise, doublon facture + banque, compte d’attente', () => {
  const tva = ano.tvaEnFranchise([{ compte: '445660', soldeMinor: 1530 }, { compte: '607000', soldeMinor: 99 }], true);
  assert.equal(tva.length, 1);
  assert.equal(tva[0].montantMinor, 1530);
  assert.equal(ano.tvaEnFranchise([{ compte: '445660', soldeMinor: 1530 }], false).length, 0, 'hors franchise : pas d’anomalie');

  const d = ano.doublonsFactureBanque(
    [{ ref: 'BILL/1', fournisseur: 'Épicerie Fictive Valence', montantMinor: 6030, date: '2026-12-01', payee: false },
     { ref: 'BILL/2', fournisseur: 'Autre', montantMinor: 9999, date: '2026-12-01', payee: true }],
    [{ ref: 'BNK/9', contrepartie: 'EPICERIE FICTIVE', montantMinor: -6120, date: '2026-12-05', comptes: ['606800', '445660'] },
     { ref: 'BNK/10', contrepartie: 'Inconnu', montantMinor: -6030, date: '2026-12-05', comptes: ['606800'] }]);
  assert.equal(d.length, 1);
  assert.equal(d[0].preuve.ligne_banque, 'BNK/9', 'même tiers, montant à 2 % ou 1 € près');
  assert.match(d[0].cle, /^doublon_facture_banque:/);

  const att = ano.attenteVieillie([
    { ref: 'a', date: '2026-09-01', montantMinor: 100000, famille: 'versement_stripe' },
    { ref: 'b', date: '2026-10-01', montantMinor: 30300, famille: 'urssaf' },
    { ref: 'c', date: '2026-12-01', montantMinor: 500, famille: 'urssaf' },
  ], '2026-12-06');
  assert.deepEqual(att.map(a => [a.preuve.famille, a.preuve.lignes, a.gravite]).sort(), [['urssaf', 1, 'haute'], ['versement_stripe', 1, 'haute']]);
  assert.equal(ano.soldeBancaire(71230, 89580, '2026-12-05')[0].montantMinor, 18350);
  assert.equal(ano.ecartSources('ca', { source: 'odoo', minor: 100 }, { source: 'supabase', minor: 150 }).length, 0, 'sous la tolérance');
  assert.equal(ano.ecartSources('ca', { source: 'odoo', minor: 432109 }, { source: 'supabase', minor: 438000 })[0].montantMinor, 5891);
});

test('S00 : poids net lisible, produits incomplets, stock sans pièce valorisé sans inventer', () => {
  assert.equal(ano.poidsNetGrammes('155 g'), 155);
  assert.equal(ano.poidsNetGrammes('1,2 kg'), 1200);
  assert.equal(ano.poidsNetGrammes('33 cl'), 330);
  assert.equal(ano.poidsNetGrammes('20 serviettes · 33 × 33 cm'), null);
  // Lots (signalé par Conversion le 7/12) : le poids du lot entier, pas d'une unité.
  assert.equal(ano.poidsNetGrammes('16x22g'), 352);
  assert.equal(ano.poidsNetGrammes('6 x 40 g'), 240);
  assert.equal(ano.poidsNetGrammes('22 g × 16'), 352);
  assert.equal(ano.poidsNetGrammes('2 x 1,5 kg'), 3000);
  assert.equal(ano.poidsNetGrammes('Pack 4 × 33 cl'), 1320);
  assert.equal(ano.poidsNetGrammes('460 g'), 460);
  assert.equal(ano.poidsNetGrammes('240 g (6 × 40 g)'), 240);
  // Contre-audit N5 (7/12) : un mot entre le nombre de pièces et le poids.
  assert.equal(ano.poidsNetGrammes('16 st × 22 g'), 352);
  assert.equal(ano.poidsNetGrammes('3 × 6 × 40 g'), 720);
  assert.equal(ano.poidsNetGrammes('16 sachets de 22 g'), null, 'à vérifier, pas le poids d’une unité');
  assert.equal(ano.poidsNetGrammes('6-pack 40 g'), null);
  assert.equal(ano.poidsNetGrammes('1 st 150 g'), 150, 'une seule pièce : son poids');
  const inc = ano.produitsIncomplets([
    { id: '1', sku: 'A', ean: '7300000000001', actif: true, coutEur: 1, poidsBrutG: 100 },
    { id: '2', sku: null, ean: null, actif: true, coutEur: null, poidsBrutG: null },
    { id: '3', sku: null, ean: null, actif: false, coutEur: null, poidsBrutG: null },
  ]);
  assert.deepEqual(inc.map(a => [a.type, a.preuve.nombre]).sort(),
    [['produit_sans_cout', 1], ['produit_sans_ean', 1], ['produit_sans_poids', 1], ['produit_sans_sku', 1]]);
  // Le poids logistique vient de la base (poids_brut_g) : 0 compte comme absent.
  assert.equal(ano.produitsIncomplets([{ id: '4', sku: 'B', ean: '7300000000002', actif: true, coutEur: 1, poidsBrutG: 0 }])[0].type, 'produit_sans_poids');
  const sp = ano.mouvementsSansPiece([
    { id: 'm1', productId: 'p1', jour: '2026-11-25', delta: 2, categorie: 'autre', reference: null },
    { id: 'm2', productId: 'p2', jour: '2026-11-26', delta: -3, categorie: 'inventaire', reference: null },
    { id: 'm3', productId: 'p3', jour: '2026-11-26', delta: -1, categorie: 'controle', reference: null },
    { id: 'm4', productId: 'p1', jour: '2026-11-27', delta: 5, categorie: 'reception', reference: 'REC-1' },
  ], new Map([['p1', 2.5], ['p2', 1.1], ['p3', null]]));
  const entree = sp.find(a => a.preuve.unites === 2);
  const sortie = sp.find(a => a.preuve.unites === 4);
  assert.equal(entree.montantMinor, 500);
  assert.equal(sortie.montantMinor, 330, 'le produit sans coût n’est pas valorisé à 0 en silence…');
  assert.equal(sortie.preuve.unites_sans_cout, 1, '… il est compté à part');
});

test('S10 : classement Stripe, versement jamais en chiffre d’affaires, rapprochement des ventes web', () => {
  const mv = [
    { id: 'c1', date: '2026-11-14', type: 'encaissement', devise: 'EUR', montant: 25.4, frais: 0.65, commande: 'SD-1' },
    { id: 'c2', date: '2026-11-15', type: 'encaissement', devise: 'EUR', montant: 10, frais: 0.26, commande: 'SD-TEST' },
    { id: 't1', date: '2026-11-20', type: 'encaissement', devise: 'EUR', montant: 6.45, frais: 0.1, commande: null },
    { id: 't2', date: '2026-11-20', type: 'encaissement', devise: 'EUR', montant: 0.5, frais: 0.01, commande: null },
    { id: 't3', date: '2026-11-21', type: 'encaissement', devise: 'EUR', montant: 11.86, frais: 0.2, commande: null },
    { id: 'p1', date: '2026-11-22', type: 'virement', devise: 'EUR', montant: -30, frais: 0, commande: null },
    { id: 'f1', date: '2026-11-22', type: 'frais', devise: 'EUR', montant: -1.3, frais: 0, commande: null },
    { id: 'r1', date: '2026-11-23', type: 'remboursement', devise: 'EUR', montant: -5, frais: 0, commande: 'SD-1' },
  ];
  const ventes = [{ numero: 'SD-1', canal: 'web', totalMinor: 2540 }, { numero: 'SD-2', canal: 'web', totalMinor: 990 }];
  const caisse = [{ numero: 'FAC-9', date: '2026-11-20', totalMinor: 645 }];
  const c = stp.classerStripe(mv, ventes, caisse);
  const cat = Object.fromEntries(c.map(m => [m.id, m.categorie]));
  assert.deepEqual(cat, { c1: 'vente_web', c2: 'test', t1: 'vente_caisse', t2: 'test', t3: 'a_verifier', p1: 'versement', f1: 'frais', r1: 'remboursement' });
  const s = stp.synthese(c);
  assert.equal(s.encaisseVentesMinor, 2540 + 645);
  assert.equal(s.versementsMinor, 3000);
  assert.equal(s.versementsComptesEnCaMinor, 0);
  assert.ok(!Object.is(s.encaisseVentesMinor, s.encaisseVentesMinor + s.versementsMinor));
  assert.equal(s.fraisTotalMinor, 65 + 26 + 10 + 1 + 20 + 130);
  assert.ok(Math.abs(s.tauxFraisWeb - 65 / 2540) < 1e-9);
  const r = stp.rapprocherVentesWeb(c, ventes, {});
  assert.equal(r.rapprochees, 1);
  assert.deepEqual(r.sansEncaissement, ['SD-2']);
  const a = stp.anomaliesStripe(c);
  assert.deepEqual(a.map(x => [x.type, x.montantMinor]).sort(), [['encaissement_inexplique', 1186], ['test_mode_reel', 1050]]);
  // Même entrée, même clé : la détection est idempotente.
  assert.deepEqual(stp.anomaliesStripe(stp.classerStripe(mv, ventes, caisse)).map(x => x.cle), a.map(x => x.cle));
});

test('S01 : intervalles sans chevauchement, publication inconnue, cas « Kaviar »', () => {
  const jours = [
    { jour: '2026-11-11', stock: 4, ventes: 0 },
    { jour: '2026-11-12', stock: 4, ventes: 0 },
    { jour: '2026-11-13', stock: 4, ventes: 0 },
    { jour: '2026-11-14', stock: 4, ventes: 1 },
    { jour: '2026-11-15', stock: 3, ventes: 2 },
    { jour: '2026-11-16', stock: 1, ventes: 0 },
    { jour: '2026-11-17', stock: 1, ventes: 1 },
    { jour: '2026-11-18', stock: 0, ventes: 0 },
  ];
  // Avant le journal 301 : publication inconnue, jamais inventée.
  const sansJournal = dis.intervalles(jours, []);
  assert.deepEqual(sansJournal.map(i => [i.debut, i.fin, i.etat]), [
    ['2026-11-11', '2026-11-13', 'unknown'], ['2026-11-14', '2026-11-15', 'available'],
    ['2026-11-16', '2026-11-16', 'unknown'], ['2026-11-17', '2026-11-17', 'available'], ['2026-11-18', '2026-11-18', 'out_of_stock']]);
  const total = sansJournal.reduce((s, i) => s + i.jours, 0);
  assert.equal(total, jours.length, 'les intervalles couvrent tous les jours, une seule fois');
  // Avec journal : mis en ligne le 13, masqué pour rupture le 18.
  const avec = dis.intervalles(jours, [
    { jour: '2026-11-11', actif: false, masqueRupture: false },
    { jour: '2026-11-13', actif: true, masqueRupture: false },
    { jour: '2026-11-18', actif: false, masqueRupture: true },
  ]);
  assert.deepEqual(avec.map(i => i.etat), ['not_listed', 'available', 'out_of_stock']);
  assert.deepEqual(dis.resumeDisponibilite(avec), { available: 5, out_of_stock: 1, not_listed: 2, unknown: 0 });

  // Épuisement le jour même de la mise en vente : borne basse, censurée.
  const dispo = new Set(['2026-11-20']);
  const e = dis.ecoulement([{ ref: 'L1', jour: '2026-11-20', quantite: 4 }], [{ jour: '2026-11-20', quantite: 4 }], dispo);
  assert.equal(e[0].censure, true);
  assert.equal(e[0].tauxBorneBasseJour, 4);
  // Lot de 2 unités parti le jour même : trop petit pour conclure (seuil 3, contre-revue Growth du 7/12).
  const petit = dis.ecoulement([{ ref: 'L2', jour: '2026-11-20', quantite: 2 }], [{ jour: '2026-11-20', quantite: 2 }], dispo);
  assert.equal(petit[0].censure, false);
  assert.equal(petit[0].tauxBorneBasseJour, null);
  assert.equal(dis.ecoulement([{ ref: 'L3', jour: '2026-11-20', quantite: 3 }], [{ jour: '2026-11-20', quantite: 3 }], dispo)[0].censure, true);
  // Écoulement normal sur deux lots, premier entré premier sorti.
  const dispo2 = new Set(['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-05', '2026-11-08']);
  const e2 = dis.ecoulement(
    [{ ref: 'A', jour: '2026-11-01', quantite: 4 }, { ref: 'B', jour: '2026-11-04', quantite: 4 }],
    [{ jour: '2026-11-02', quantite: 1 }, { jour: '2026-11-03', quantite: 2 }, { jour: '2026-11-05', quantite: 2 }, { jour: '2026-11-08', quantite: 3 }], dispo2);
  assert.deepEqual(e2[0].jalons.map(j => j.jour), ['2026-11-02', '2026-11-03', '2026-11-05', '2026-11-05']);
  assert.deepEqual(e2[1].jalons.map(j => j.jour), ['2026-11-05', '2026-11-08', '2026-11-08', '2026-11-08']);
  assert.equal(e2[0].jalons[3].joursExposes, 4);
  assert.equal(e2[0].censure, false);
  assert.deepEqual(dis.receptionsRetenues([{ ref: 'REC-1', statut: 'done' }, { ref: 'REC-3', statut: 'done' }, { ref: 'REC-4', statut: 'cancelled' }], new Set(['REC-3'])).map(r => r.ref), ['REC-1']);
});

test('S02 : scénarios ordonnés sur la loi PIE, confiance, rétrécissement, erreur', () => {
  const sc = sce.scenarios({ hebdo: 7, vmr: 1.8, classe: 'regulier', semainesExposees: 10, censure: false });
  assert.deepEqual(sc.map(s => s.horizon), [7, 14, 30, 60, 90]);
  for (const s of sc) assert.ok(s.prudent <= s.central && s.central <= s.optimiste, JSON.stringify(s));
  assert.equal(sc[2].moyenne, 30);
  assert.equal(sc[0].confiance, 'haute');
  assert.equal(sce.confiance({ hebdo: 1, vmr: 1, classe: 'regulier', semainesExposees: 10, censure: true }), 'basse');
  assert.equal(sce.confiance({ hebdo: 1, vmr: 1, classe: 'intermittent', semainesExposees: 6, censure: false }), 'moyenne');
  const noel = sce.scenarios({ hebdo: 7, vmr: 1, classe: 'regulier', semainesExposees: 10, censure: false }, () => 5);
  assert.equal(noel[0].facteurSaison, 2, 'indice saisonnier borné à 2');
  assert.equal(sce.scenarios({ hebdo: 0, vmr: 1, classe: 'sans_demande', semainesExposees: 0, censure: false })[4].optimiste, 0);
  assert.ok(Math.abs(sce.tauxRetreci(0, 2, 0.5) - (14 * 0.5) / 16) < 1e-12, 'peu d’exposition : proche de la catégorie');
  assert.ok(Math.abs(sce.tauxRetreci(100, 200, 0.1) - (100 + 1.4) / 214) < 1e-12);
  assert.equal(sce.tauxRetreci(3, 6, null), 0.5);
  const err = sce.erreurs([{ prevu: 10, reel: 8 }, { prevu: 4, reel: 6 }]);
  assert.ok(Math.abs(err.wape - 4 / 14) < 1e-12);
  assert.equal(err.biais, 0);
});

test('S06 : contribution ventilée sans perte, manquant jamais compté 0, transport entrant jamais deux fois', () => {
  assert.deepEqual(ren.ventiler(1001, [1, 1, 1]), [333, 333, 335]);
  assert.equal(ren.ventiler(-500, [300, 700]).reduce((s, x) => s + x, 0), -500);
  // Contrat C06 v1 : contributionAvantAcquisitionMinor pour les axes produit, contributionMinor pour la campagne.
  const contributions = new Map([
    ['C1', { contributionAvantAcquisitionMinor: 800, contributionMinor: 600, etat: 'realized' }],
    ['C2', { contributionAvantAcquisitionMinor: 200, contributionMinor: null, etat: 'missing' }], // acquisition non justifiée
    ['C3', { contributionAvantAcquisitionMinor: 300, contributionMinor: 300, etat: 'estimated' }],
    ['C4', { contributionAvantAcquisitionMinor: null, contributionMinor: null, etat: 'missing' }], // coût manquant
  ]);
  const lignes = [
    { commande: 'C1', productId: 'p1', recetteMinor: 1000, axes: { produit: 'p1', canal: 'web', campagne: 'x' } },
    { commande: 'C1', productId: 'p2', recetteMinor: 1000, axes: { produit: 'p2', canal: 'web', campagne: 'x' } },
    { commande: 'C2', productId: 'p1', recetteMinor: 500, axes: { produit: 'p1', canal: 'web', campagne: 'x' } },
    { commande: 'C3', productId: 'p1', recetteMinor: 1500, axes: { produit: 'p1', canal: 'caisse', campagne: 'x' } },
    { commande: 'C4', productId: 'p1', recetteMinor: 400, axes: { produit: 'p1', canal: 'web', campagne: 'x' } },
  ];
  const parProduit = Object.fromEntries(ren.agreger(lignes, contributions, 'produit').map(a => [a.cle, a]));
  assert.equal(parProduit.p1.recetteMinor, 3400);
  assert.equal(parProduit.p1.contributionMinor, 400 + 200 + 300);
  assert.equal(parProduit.p1.recetteCouverteMinor, 3000);
  assert.equal(parProduit.p1.lignesSansContribution, 1, 'coût manquant : jamais compté 0');
  assert.equal(parProduit.p1.estimee, true);
  assert.equal(parProduit.p1.commandes, 4);
  assert.equal(parProduit.p2.estimee, false);
  const parCanal = Object.fromEntries(ren.agreger(lignes, contributions, 'canal').map(a => [a.cle, a.contributionMinor]));
  assert.deepEqual(parCanal, { web: 1000, caisse: 300 });
  const campagne = ren.agreger(lignes, contributions, 'campagne')[0];
  assert.equal(campagne.contributionMinor, 900, 'la campagne porte l’acquisition');
  assert.equal(campagne.lignesSansContribution, 2);
  assert.deepEqual(ren.doublesTransportEntrant([
    { commande: 'C1', coutAchatInclutTransport: true, transportEntrantMinor: 120 },
    { commande: 'C2', coutAchatInclutTransport: true, transportEntrantMinor: null },
    { commande: 'C3', coutAchatInclutTransport: false, transportEntrantMinor: 120 },
  ]), ['C1']);
});

test('S07 : disponible prudent, URSSAF due le dernier jour du mois suivant, projection séparée du pipeline', () => {
  const d = tre.disponiblePrudent([
    { libelle: 'banque', valeur: com.reel(105249, 'releve'), signe: 1 },
    { libelle: 'stripe', valeur: com.reel(33664, 'stripe'), signe: 1 },
    { libelle: 'urssaf', valeur: com.estime(31868, 'urssaf'), signe: -1 },
  ]);
  assert.equal(d.minor, 107045);
  assert.equal(d.statut, 'estime');
  const sans = tre.disponiblePrudent([{ libelle: 'banque', valeur: com.manquant('banque'), signe: 1 }]);
  assert.equal(sans.minor, null);
  const u = tre.provisionUrssaf([{ mois: '2026-11', caMinor: 221419 }, { mois: '2026-12', caMinor: 37395 }], 0.124, [{ mois: '2026-11', minor: 0 }]);
  assert.equal(u[0].echeance, '2026-12-31');
  assert.equal(u[1].echeance, '2027-01-31');
  assert.equal(u[0].dueMinor, Math.round(221419 * 0.124));
  const p = tre.projeter(100000, '2026-12-06', [
    { date: '2026-12-10', minor: -30000, certitude: 'certain', libelle: 'urssaf', source: 't' },
    { date: '2026-12-12', minor: 5000, certitude: 'probable', libelle: 'ventes', source: 't' },
    { date: '2026-12-20', minor: 240200, certitude: 'pipeline', libelle: 'acompte B2B', source: 't' },
    { date: '2027-02-10', minor: -229300, certitude: 'certain', libelle: 'achats', source: 't' },
  ]);
  assert.deepEqual(p.map(x => [x.horizon, x.soldeCertainMinor, x.soldeProbableMinor, x.pipelineMinor]),
    [[7, 70000, 75000, 0], [30, 70000, 75000, 240200], [60, 70000, 75000, 240200], [90, -159300, -154300, 240200]]);
  assert.equal(p[3].creuxLe, '2027-02-10');
  assert.equal(tre.fluxVentesPrevues('2026-12-06', 3, 10000, 0.0257, 2)[0].date, '2026-12-09');
});

test('S11 : abonnements, hausses, dépenses payées à titre personnel', () => {
  const ds = [
    { ref: 'v1', fournisseur: 'Vercel Inc', categorie: 'hebergement', date: '2026-09-05', minor: 1900, payePar: 'personnel', source: 'déclaré' },
    { ref: 'v2', fournisseur: 'Vercel Inc', categorie: 'hebergement', date: '2026-10-05', minor: 1900, payePar: 'personnel', source: 'déclaré' },
    { ref: 'v3', fournisseur: 'Vercel Inc', categorie: 'hebergement', date: '2026-11-05', minor: 2200, payePar: 'personnel', source: 'déclaré' },
    { ref: 'd1', fournisseur: 'Registrar X', categorie: 'domaine', date: '2025-11-01', minor: 1500, payePar: 'personnel', source: 'déclaré' },
    { ref: 'd2', fournisseur: 'Registrar X', categorie: 'domaine', date: '2026-11-02', minor: 1500, payePar: 'personnel', source: 'déclaré' },
    { ref: 'u1', fournisseur: 'Upela', categorie: 'expedition', date: '2026-11-03', minor: 800, payePar: 'entreprise', source: 'banque' },
  ];
  const ab = dep.abonnements(ds);
  assert.deepEqual(ab.map(a => [a.fournisseur, a.periodicite, a.coutMensuelMinor]), [['Vercel Inc', 'mensuel', 2200], ['Registrar X', 'annuel', 125]]);
  const h = dep.hausses(ds);
  assert.equal(h.length, 1);
  assert.equal(h[0].montantMinor, 300);
  assert.deepEqual(dep.totalParPayeur(ds, '2026-11-01', '2026-11-30'), { entrepriseMinor: 800, personnelMinor: 3700, totalMinor: 4500 });
});

test('S03 : budget sous contrainte, enveloppes PIE, jamais au-delà, « attendre » sous le minimum', () => {
  assert.equal(bud.budgetAchat(1070.45, 300), 770.45);
  assert.equal(bud.budgetAchat(200, 300), 0);
  assert.equal(bud.budgetAchat(null, 300), null);
  assert.deepEqual(bud.validerRepartition({ reassort: 0.5, croissance: 0.5, tests: 0.5 }), bud.REPARTITION_DEFAUT, 'somme ≠ 1 refusée');
  const cand = (id, enveloppe, cout, marge, moyenne) => ({ id, enveloppe, pack: 1, coutAchat: cout, margeUnit: marge, moyenne, vmr: 1, position: 0, qteMax: 40 });
  const candidats = [cand('a', 'reassort', 2, 3, 30), cand('b', 'croissance', 3, 3, 10), cand('c', 'tests', 4, 2, 3), cand('d', 'reassort', null, null, 5)];
  const p = bud.proposer(candidats, 100, bud.REPARTITION_DEFAUT, 50);
  assert.equal(p.statut, 'proposee');
  assert.ok(p.depense <= 100);
  assert.ok(p.enveloppes.tests.depense <= p.enveloppes.tests.budget);
  assert.ok(p.exclus.some(x => x.id === 'd' && x.motif === 'cout_manquant'), 'coût manquant : exclu, jamais acheté à l’aveugle');
  const petit = bud.proposer(candidats, 30, bud.REPARTITION_DEFAUT, 575);
  assert.equal(petit.statut, 'attendre');
  assert.equal(bud.proposer(candidats, null, bud.REPARTITION_DEFAUT, 0).statut, 'budget_inconnu');
});

test('S04 et S05 : change réalisé, coût rendu, tournée de 750 €', () => {
  const realise = prx.changeRealise(3800, 345.2);
  assert.ok(Math.abs(realise - 11.0081) < 1e-3);
  const r = prx.relevesPrix([{ ref: 'T1', magasin: 'Gekås', date: '2026-11-01', totalSek: 3800, debitEur: 345.2,
    lignes: [{ productId: 'p1', quantite: 2, prixUnitaireSek: 21.6 }, { productId: null, quantite: 1, prixUnitaireSek: 9 }, { productId: 'p2', quantite: 1, prixUnitaireSek: 5, ignoree: true }] }]);
  assert.equal(r.length, 1);
  assert.equal(r[0].coutEurEstime, 2);
  assert.ok(r[0].coutEurRealise < r[0].coutEurEstime, 'au change réalisé, le coût est plus bas');
  const cr = prx.coutRendu({ prixSek: 21.6, change: 10.8, partTransportEur: 0.3, partRemunerationEur: null, partEmballageEur: 0.05 });
  assert.equal(cr.totalEur, null);
  assert.deepEqual(cr.manquants, ['remuneration']);

  const t = tou.coutTournee(750, 90);
  assert.equal(t.colis, 4);
  assert.equal(t.remunerationEur, 46.3);
  assert.equal(t.kilometrageEur, 30.09);
  assert.equal(t.palette, 'manquant', 'pas de devis palette : rien d’inventé');
  assert.ok(t.tauxLogistique > 0.25 && t.tauxLogistique < 0.3);
  const g = tou.grille();
  assert.equal(g.lignes[0].valeurEur, 300);
  assert.equal(g.lignes[g.lignes.length - 1].valeurEur, 3000);
  assert.ok(g.minimumEur >= 550 && g.minimumEur <= 650, 'minimum cohérent avec l’audit (≈ 575 €) : ' + g.minimumEur);
  const pp = tou.poidsPanier([{ quantite: 10, poidsTexte: '200 g', valeurEur: 20 }, { quantite: 1, poidsTexte: null, valeurEur: 50 }]);
  assert.ok(Math.abs(pp.kgRegle - 2.3) < 1e-9);
  assert.equal(pp.statut, 'hypothese');
  // Poids de la base d'abord (« 16x22g » = 352 g), le texte seulement sans lui.
  const pb = tou.poidsPanier([{ quantite: 2, poidsBrutG: 352, poidsTexte: '22 g', valeurEur: 6 }, { quantite: 1, poidsBrutG: null, poidsTexte: '200 g', valeurEur: 3 }]);
  assert.ok(Math.abs(pb.kgRegle - (2 * 352 + 200) * 1.15 / 1000) < 1e-9);
  assert.equal(pb.statut, 'estime');
  const pal = tou.coutTournee(2500, 300, { ...tou.PARAMS_DEFAUT, tarifPalette: { eur: 180, kgMax: 500 } });
  assert.equal(pal.palette.moinsCher, 'palette');
});

test('S12 : niveaux de chiffre d’affaires, seuils datés et sourcés', () => {
  const h = { tauxAchat: 0.36, tauxFraisPaiement: 0.0257, tauxExpedition: 0.04, tauxEmballage: 0.02, chargesFixesMensuelles: 130, panierMoyen: 28, valeurTournee: 750, minutesPreparationCommande: 8 };
  const n = sim.NIVEAUX.map(ca => sim.simuler(ca, h));
  assert.equal(n.length, 10);
  const codes = (s) => s.alertes.map(a => a.code);
  assert.ok(!codes(n[2]).includes('tva'), '3 500 €/mois : franchise conservée');
  assert.ok(codes(n[4]).includes('tva'), '7 500 €/mois : franchise dépassée');
  assert.ok(codes(n[8]).includes('micro'), '25 000 €/mois : plafond micro dépassé');
  assert.ok(codes(n[2]).includes('aic'), '3 500 €/mois : 15 120 € d’achats UE par an');
  assert.ok(codes(n[8]).includes('regle_a_confirmer'));
  assert.ok(Math.abs(sim.seuilMensuelFranchise() - 7083.33) < 0.01);
  assert.equal(n[2].urssafMois, 434);
  const vieux = sim.simuler(3500, h, sim.REGLES_2026, '2027-04-01');
  assert.ok(vieux.alertes.some(a => a.code === 'regle_ancienne'));
});

test('S13 : intention reconnue, réponse citant ses faits, manque déclaré ; bloc du matin', () => {
  assert.equal(dir.reconnaitre('Combien dois-je provisionner pour l’URSSAF ?'), 'provision_urssaf');
  assert.equal(dir.reconnaitre('Que dois-je acheter chez Gekås ?'), 'achats_gekas');
  assert.equal(dir.reconnaitre('Combien ai-je réellement gagné ?'), 'gain_reel');
  assert.equal(dir.reconnaitre('Puis-je rémunérer ma belle-mère ?'), 'remunerer_acheteuse');
  assert.equal(dir.reconnaitre('Comment atteindre 25 000 € de chiffre d’affaires mensuel rentable ?'), 'objectif_25k');
  assert.equal(dir.reconnaitre('Quelle heure est-il ?'), 'inconnue');
  const faits = [{ id: 7, cle: 'cotisations.provision', minor: 31868, statut: 'estime', source: 'urssaf', maj_le: '2026-12-06T05:45:00Z' }];
  const r = dir.repondre('provision_urssaf', faits);
  assert.deepEqual(r.faits, [7]);
  assert.match(r.texte, /318,68/);
  const r2 = dir.repondre('investir', faits);
  assert.deepEqual(r2.manquants, ['tresorerie.disponible_prudent', 'achats.budget']);
  assert.match(r2.texte, /incomplète/);
  const b = dir.blocMatin('2026-12-07', new Map(faits.map(f => [f.cle, f])), { anomaliesHautes: 4, anomaliesMoyennes: 6 }, new Date('2026-12-07T05:00:00Z'));
  assert.equal(b.provisionUrssafMinor, 31868);
  assert.equal(b.caVeilleMinor, null);
  assert.ok(b.manquants.includes('ventes.ca.veille'));
  assert.ok(!JSON.stringify(b).includes('@'));
});

test('Interfaces : pas de seconde passerelle IA ni de second orchestrateur, caviardage', async () => {
  const t = ia.caviarder('Virement de FR76 3000 6000 0112 3456 7890 189 par jean.dupont@example.test, tél. 06 12 34 56 78, carte 4242 4242 4242 4242, pi_3Nabcdefgh12345');
  for (const interdit of ['FR76', 'jean.dupont', '06 12', '4242', 'pi_3N']) assert.ok(!t.includes(interdit), interdit + ' : ' + t);
  const d = ia.caviarderDonnees({ client: 'Jean', total: 12, lignes: [{ libelle_bancaire: 'X', montant: 3 }], note: 'mail a@b.fr' });
  assert.deepEqual(d, { total: 12, lignes: [{ montant: 3 }], note: 'mail [EMAIL]' });
  const r = await ia.reformuler(ia.passerelleAbsente, 'Texte calculé', {});
  assert.deepEqual(r, { texte: 'Texte calculé', ia: false, coutUsd: 0, motif: 'passerelle IA commune non livrée' });
  assert.equal(ia.PLAFOND_USD_MOIS, 2);
  assert.deepEqual(orc.validerTaches(), []);
  assert.ok(orc.TACHES_SUPPLY.every(x => !x.utiliseIA), 'aucune tâche planifiée ne dépend de l’IA');
  // Les tâches se branchent sur growth.jobs : même format de cadence, moteur SUP, priorités 400–499.
  const lignes = orc.lignesJobsGrowth('sc');
  assert.equal(lignes.length, orc.TACHES_SUPPLY.length);
  for (const l of lignes) {
    assert.equal(l.engine, 'SUP');
    assert.match(l.engine, /^[A-Z]{3}$/);
    assert.match(l.cadence, /^(daily|weekly:[1-7]|monthly:([1-9]|1[0-9]|2[0-8]))$/);
  }
  assert.ok(orc.validerTaches([{ ...orc.TACHES_SUPPLY[0], cadence: '5 * * * *' }]).some(e => /cadence/.test(e)), 'un cron parallèle est refusé');
});

test('S08 : jeton signé, portée limitée, expiration, révocation ; saisies idempotentes', () => {
  const secret = 'x'.repeat(40);
  const now = new Date('2026-12-06T20:00:00Z');
  const j = jet.emettreJeton(secret, 'acheteuse-1', 'tel-1', now, 90);
  const v = jet.verifierJeton(secret, j, now);
  assert.equal(v.ok, true);
  assert.equal(v.charge.exp - Math.floor(now.getTime() / 1000), 30 * 86400, 'durée plafonnée à 30 jours');
  assert.deepEqual(jet.verifierJeton('y'.repeat(40), j, now), { ok: false, raison: 'signature' });
  assert.deepEqual(jet.verifierJeton(secret, j, new Date('2027-02-01T00:00:00Z')), { ok: false, raison: 'expire' });
  assert.deepEqual(jet.verifierJeton(secret, j, now, new Set([jet.empreinte(j)])), { ok: false, raison: 'revoque' });
  const [corps] = j.split('.');
  const faux = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(corps, 'base64url').toString()), portee: 'admin' })).toString('base64url');
  assert.equal(jet.verifierJeton(secret, faux + '.' + j.split('.')[1], now).ok, false);
  assert.throws(() => jet.emettreJeton('court', 'a-1', 't-1', now), /court/);
  const s1 = jet.validerSaisie({ cleClient: 'abc12345', type: 'prix', ean: '7310000000000', valeur: 21.9, unite: 'sek', saisieLe: '2026-12-06T10:00:00Z' });
  assert.equal(s1.ok, true);
  assert.equal(jet.validerSaisie({ cleClient: 'abc12345', type: 'virement', saisieLe: '2026-12-06' }).ok, false);
  const f = jet.fusionner(new Set(['abc12345']), [s1.saisie, { ...s1.saisie, cleClient: 'zzz99999' }, { ...s1.saisie, cleClient: 'zzz99999' }]);
  assert.deepEqual([f.nouvelles.length, f.doublons], [1, 2]);
});

test('S01 : sans aucune DLUO saisie, le risque de péremption est inconnu, jamais 0 €', () => {
  const val = S('stock/valeur.ts');
  assert.equal(val.peremptionConnue({ unitesStock: 386, unitesAvecDluo: 0 }), false, 'cas réel du 7/12 : 0 % de DLUO');
  assert.equal(val.peremptionConnue({ unitesStock: 386, unitesAvecDluo: 40 }), true, 'couverture partielle : estimation, couverture affichée');
  assert.equal(val.peremptionConnue({ unitesStock: 0, unitesAvecDluo: 0 }), true, 'stock vide : 0 € est exact');
});
