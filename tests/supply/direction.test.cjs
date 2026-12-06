const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* S12 (acheteuse en Suède, règles 2026 revérifiées) et S13 (questions,
   bloc du matin). Données FICTIVES. */

const S = (f) => chargerTs('src/lib/supply/' + f);
const sim = S('simulation/niveaux.ts');
const ach = S('simulation/acheteur.ts');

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
  assert.ok(sal.aConfirmer.includes('arbetsgivaravgifter_utlandsk'), 'taux employeur étranger à confirmer');
  assert.deepEqual(fs.aConfirmer, []);
  for (const r of [fs, sal, avt]) assert.ok(r.obligations.length >= 3);
  // Frais remboursés sur justificatif : jamais dans l'assiette des cotisations.
  const [, s2] = ach.comparerAcheteur({ ...e, fraisSek: 100 });
  assert.equal(s2.coutTourneeSek, 1019);
  assert.equal(s2.detail.cotisationsSek, 94);
});
