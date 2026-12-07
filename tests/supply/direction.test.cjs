const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* S12 (acheteuse en Suède, règles 2026 revérifiées) et S13 (questions,
   bloc du matin). Données FICTIVES. */

const S = (f) => chargerTs('src/lib/supply/' + f);
const sim = S('simulation/niveaux.ts');
const ach = S('simulation/acheteur.ts');
const dir = S('direction/questions.ts');
const fs = require('node:fs');
const path = require('node:path');

const h = { tauxAchat: 0.36, tauxFraisPaiement: 0.0257, tauxExpedition: 0.04, tauxEmballage: 0.02, chargesFixesMensuelles: 130, panierMoyen: 28, valeurTournee: 750, minutesPreparationCommande: 8 };

test('S12 : règles 2026 revérifiées (micro 203 100 €, franchise 85 000 / 93 500 €)', () => {
  assert.equal(sim.REGLES_2026.micro_plafond_ventes.valeur, 203100);
  assert.equal(sim.REGLES_2026.franchise_tva_seuil.valeur, 85000);
  assert.equal(sim.REGLES_2026.franchise_tva_majore.valeur, 93500);
  for (const r of Object.values(sim.REGLES_2026)) {
    assert.match(r.verifieeLe, /^2026-12-0[67]$/, r.cle);
    assert.ok(r.source.length > 10, 'source citée : ' + r.cle);
  }
  // 16 000 €/mois = 192 000 €/an : sous le nouveau plafond (l'ancien 188 700 € aurait alerté).
  const a = sim.simuler(16000, h, sim.REGLES_2026, '2026-12-07');
  assert.ok(!a.alertes.some(x => x.code === 'micro'));
  assert.ok(a.alertes.some(x => x.code === 'tva'));
  assert.ok(!a.alertes.some(x => x.code === 'regle_a_confirmer' && x.regle === 'franchise_tva_seuil'), 'franchise confirmée');
  const b = sim.simuler(17000, h, sim.REGLES_2026, '2026-12-07');
  assert.match(b.alertes.find(x => x.code === 'micro').message, /deux années consécutives/);
});

test('S12 : rémunérer la personne qui achète en Suède, trois formules', () => {
  const e = { remunerationSek: 500, kmParTournee: 130, fraisSek: 0, tourneesParMois: 2, sekParEur: 10 };
  const [fs, sal, avt] = ach.comparerAcheteur(e);
  assert.deepEqual([fs.mode, sal.mode, avt.mode], ['fskatt', 'salarie', 'socialavgiftsavtal']);
  // F-skatt : (500 + 130 × 2,5) × 1,20 de TVA autoliquidée non déductible.
  assert.equal(fs.coutTourneeSek, 990);
  assert.equal(fs.detail.tvaAutoliquideeSek, 165);
  assert.equal(fs.netTourneeSek, null, 'le net dépend de sa propre entreprise');
  assert.equal(fs.coutMensuelEur, 198);
  // Salariée : 500 × 1,188 + 325 de kilométrage (non imposable, sans cotisations).
  assert.equal(sal.coutTourneeSek, 919);
  assert.equal(sal.netTourneeSek, 675, '500 − 30 % + 325');
  assert.equal(sal.coutTourneeEur, 91.9);
  // Accord de cotisations : la boutique paie moins, la personne touche moins.
  assert.equal(avt.coutTourneeSek, 825);
  assert.equal(avt.netTourneeSek, 581);
  // 18,80 % confirmé pour 2026 par le contre-audit du 7/12 (31,42 − 12,62).
  assert.deepEqual(sal.aConfirmer, []);
  assert.deepEqual(fs.aConfirmer, []);
  for (const r of [fs, sal, avt]) assert.ok(r.obligations.length >= 3);
  // Frais remboursés sur justificatif : jamais dans l'assiette des cotisations.
  const [, s2] = ach.comparerAcheteur({ ...e, fraisSek: 100 });
  assert.equal(s2.coutTourneeSek, 1019);
  assert.equal(s2.detail.cotisationsSek, 94);
});

const fait = (id, cle, minor, statut = 'reel', quantite = null) => ({ id, cle, minor, quantite, statut, source: 'test', maj_le: '2026-12-07T05:00:00Z' });

test('S13 : chaque fait demandé est écrit par une tâche du moteur (aucune clé fantôme)', () => {
  const dossier = path.join(__dirname, '../../src/lib/supply/taches');
  const sources = fs.readdirSync(dossier).filter(f => f.endsWith('.ts')).map(f => fs.readFileSync(path.join(dossier, f), 'utf8')).join('\n');
  for (const [intention, cles] of Object.entries(dir.FAITS_REQUIS)) {
    for (const c of cles) assert.ok(sources.includes(`'${c}'`), `${intention} : ${c} n’est écrit par aucune tâche`);
  }
});

test('S13 : nouvelles intentions (transport, banque, stock) et mesures lisibles', () => {
  assert.equal(dir.reconnaitre('Combien me coûte le transport depuis la Suède ?'), 'transport');
  assert.equal(dir.reconnaitre('Où en est le rapprochement bancaire avec Odoo ?'), 'banque_compta');
  assert.equal(dir.reconnaitre('Combien d’argent dort dans le stock ?'), 'stock_immobilise');
  assert.equal(dir.reconnaitre('Que dois-je acheter chez Gekås ?'), 'achats_gekas', 'inchangé');
  assert.equal(dir.reconnaitre('Quels produits arrêter ?'), 'produits_a_arreter');
  const r = dir.repondre('transport', [fait(3, 'transport.entrant.taux_port_reel', null, 'reel', 14.9), fait(4, 'transport.etiquettes_banque.mois', 4295)]);
  assert.match(r.texte, /14,9 % des marchandises/);
  assert.match(r.texte, /42,95/);
  assert.deepEqual(r.manquants, []);
  const s = dir.repondre('stock_immobilise', [fait(5, 'stock.capital_par_age', 412300, 'estime', 380), fait(6, 'stock.lancements_epuises', null, 'manquant')]);
  assert.match(s.texte, /4\s123,00.*380 unités/);
  assert.ok(s.manquants.includes('stock.lancements_epuises'), 'un fait manquant est déclaré, pas lu comme 0');
  assert.ok(s.manquants.includes('stock.valeur_risque_peremption'));
  assert.match(s.texte, /incomplète/);
});

test('S13 : rémunérer l’acheteuse et objectif 25 000 € calculés sans fait stocké', () => {
  const r = dir.repondre('remunerer_acheteuse', [fait(1, 'tresorerie.disponible_prudent', 250000, 'estime')]);
  assert.match(r.texte, /Facture F-skatt : 91,7 €/, '990 kr ÷ 10,8');
  assert.match(r.texte, /Salariée.*85,1 €.*675 kr nets/);
  assert.doesNotMatch(r.texte, /à confirmer/, 'taux employeur étranger confirmé');
  assert.match(r.texte, /comptable ou Skatteverket/);
  assert.deepEqual(r.faits, [1]);
  const o = dir.repondre('objectif_25k', [fait(2, 'ventes.ca.mois_precedent', 312000)]);
  assert.match(o.texte, /203\s?100/);
  assert.match(o.texte, /12,5 % de l’objectif/);
  assert.match(o.texte, /× 8/);
  assert.ok(o.manquants.includes('resultat.contribution.mois'));
});

test('S13 : bloc du matin, champs additifs S01/S05/S06/S10, estimations signalées', () => {
  const faits = [
    fait(1, 'ventes.ca.mois', 312000), fait(2, 'stock.capital_par_age', 412300, 'estime', 380),
    fait(3, 'stock.valeur_dormante_60j', 51000, 'estime', 40), fait(4, 'tresorerie.banque_releve', null, 'manquant'),
    fait(5, 'rentabilite.couverture_commandes', null, 'reel', 0), fait(6, 'transport.entrant.taux_port_reel', null, 'reel', 14.9),
    fait(7, 'compta.resultat_odoo', -12000),
  ];
  const b = dir.blocMatin('2026-12-07', new Map(faits.map(f => [f.cle, f])), { anomaliesHautes: 1, anomaliesMoyennes: 0 }, new Date('2026-12-07T06:00:00Z'));
  assert.equal(b.capitalStockMinor, 412300);
  assert.equal(b.stockDormantMinor, 51000);
  assert.equal(b.soldeBanqueMinor, null, 'relevé non importé : inconnu, pas 0');
  assert.equal(b.couvertureContributionPct, 0, 'une mesure à 0 reste 0');
  assert.equal(b.tauxPortEntrantPct, 14.9);
  assert.equal(b.resultatOdooMinor, -12000);
  assert.ok(b.manquants.includes('tresorerie.banque_releve'));
  assert.ok(b.manquants.includes('stock.lancements_epuises'));
  assert.ok(!b.manquants.includes('rentabilite.couverture_commandes'));
  assert.deepEqual(b.estimes, ['stock.capital_par_age', 'stock.valeur_dormante_60j']);
  assert.equal(b.caMoisMinor, 312000);
  // Champs du contrat v1 toujours présents.
  for (const k of ['jour', 'caVeilleMinor', 'caMoisMinor', 'contributionMoisMinor', 'disponiblePrudentMinor', 'provisionUrssafMinor', 'budgetAchatMinor', 'rupturesImminentes', 'stocksDormants', 'anomaliesOuvertes', 'manquants']) assert.ok(k in b, k);
  assert.deepEqual(dir.faitCite({ id: 9, cle: 'x', montant_minor: '120', quantite: null, statut: 'reel', source: 's', maj_le: 'm' }).minor, 120);
  // Ruptures et dormants absents : inconnus, jamais 0 (contre-revue Growth du 7/12).
  assert.equal(b.rupturesImminentes, null);
  assert.equal(b.stocksDormants, null);
  assert.ok(b.manquants.includes('stock.ruptures_imminentes') && b.manquants.includes('stock.dormants_60j'));
  assert.deepEqual(b.perimes, []);
});

test('S13 : fraîcheur, un fait de plus de 36 h devient « manquant (périmé) » (contre-revue Growth du 7/12)', () => {
  const avec = (id, cle, minor, maj_le, quantite = null) => ({ ...fait(id, cle, minor, 'reel', quantite), maj_le });
  const faits = [
    avec(1, 'ventes.ca.mois', 312000, '2026-12-07T05:00:00Z'),
    avec(2, 'tresorerie.disponible_prudent', 87600, '2026-12-05T05:00:00Z'), // 49 h : tâche en échec depuis deux jours
    avec(3, 'cotisations.provision', 31868, '2026-12-05T19:00:00Z'), // 35 h : encore frais
    avec(4, 'achats.budget', 20000, 'pas une date'),
    avec(5, 'stock.ruptures_imminentes', null, '2026-12-07T05:00:00Z', 0),
    avec(6, 'stock.dormants_60j', null, '2026-12-04T05:00:00Z', 12),
    { ...fait(7, 'ventes.ca.veille', null, 'manquant'), maj_le: '2026-12-01T05:00:00Z' },
  ];
  const b = dir.blocMatin('2026-12-07', new Map(faits.map(f => [f.cle, f])), { anomaliesHautes: 0, anomaliesMoyennes: 0 }, new Date('2026-12-07T06:00:00Z'));
  assert.equal(b.caMoisMinor, 312000);
  assert.equal(b.disponiblePrudentMinor, null, 'dernière valeur non présentée comme celle du jour');
  assert.equal(b.provisionUrssafMinor, 31868);
  assert.equal(b.budgetAchatMinor, null, 'date illisible : périmé');
  assert.equal(b.rupturesImminentes, 0, 'un compte à 0 reste 0');
  assert.equal(b.stocksDormants, null);
  assert.deepEqual(b.perimes, ['tresorerie.disponible_prudent', 'achats.budget', 'stock.dormants_60j']);
  for (const c of b.perimes) assert.ok(b.manquants.includes(c), c);
  assert.ok(b.manquants.includes('ventes.ca.veille') && !b.perimes.includes('ventes.ca.veille'), 'un manquant n’est pas « périmé »');
  assert.ok(dir.estPerime({ maj_le: '2026-12-05T17:59:59Z' }, new Date('2026-12-07T06:00:00Z')));
  assert.ok(!dir.estPerime({ maj_le: '2026-12-05T18:00:00Z' }, new Date('2026-12-07T06:00:00Z')), '36 h pile : encore frais');

  // Réponses : même règle quand l'heure est donnée ; sans heure, comportement inchangé.
  const r = dir.repondre('investir', faits, new Date('2026-12-07T06:00:00Z'));
  assert.deepEqual(r.manquants, ['tresorerie.disponible_prudent (périmé)', 'achats.budget (périmé)']);
  assert.deepEqual(r.faits, []);
  assert.match(r.texte, /disponible_prudent : périmé \(dernier calcul le 2026-12-05, valeur non reprise\)/);
  assert.doesNotMatch(r.texte, /876/);
  const sansHeure = dir.repondre('investir', faits);
  assert.deepEqual(sansHeure.faits, [2, 4]);
  const u = dir.repondre('provision_urssaf', faits, new Date('2026-12-07T06:00:00Z'));
  assert.deepEqual(u.faits, [3]);
  assert.match(u.texte, /318,68/);
});

test('S13 : intention, « me verser » l’emporte sur « stock » (contre-revue Growth du 7/12)', () => {
  assert.equal(dir.reconnaitre('Combien puis-je me verser sans toucher au stock ?'), 'se_verser');
  assert.equal(dir.reconnaitre('Combien d’argent dort dans le stock ?'), 'stock_immobilise');
  assert.equal(dir.reconnaitre('Quels produits arrêter parmi les stocks dormants ?'), 'stock_immobilise');
  assert.equal(dir.reconnaitre('Puis-je rémunérer ma belle-mère ?'), 'remunerer_acheteuse');
  assert.equal(dir.reconnaitre('Quel salaire puis-je me payer ?'), 'se_verser');
  assert.equal(dir.reconnaitre('Que dois-je acheter chez Gekås ?'), 'achats_gekas');
});

test('S12 : port entrant et coût fixe des tournées comptés, ou déclarés « non modélisés »', () => {
  const sans = sim.simuler(5000, h, sim.REGLES_2026, '2026-12-07');
  assert.equal(sans.logistiqueEntranteMois, null);
  assert.ok(sans.nonModelise.some(x => /port Suède/.test(x)) && sans.nonModelise.some(x => /tournées/.test(x)));
  const avec = sim.simuler(5000, { ...h, tauxPortEntrant: 0.149, coutFixeTourneeEur: 76.39 }, sim.REGLES_2026, '2026-12-07');
  // tauxAchat est HORS port (contre-audit N2 du 7/12) : le port n'est compté qu'ici, une fois.
  // 5 000 € × 0,36 = 1 800 € de marchandises → 3 tournées de 750 € ; port 268,20 € + 3 × 76,39 €.
  assert.equal(avec.tourneesMois, 3);
  assert.equal(avec.logistiqueEntranteMois, 497.37);
  assert.equal(Math.round((sans.margeContributiveMois - avec.margeContributiveMois) * 100) / 100, 497.37);
  assert.ok(!avec.nonModelise.some(x => /port Suède|tournées/.test(x)));
});
