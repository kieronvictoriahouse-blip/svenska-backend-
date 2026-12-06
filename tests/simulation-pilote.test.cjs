const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

const compileBefore = require.extensions['.ts'];
require.extensions['.ts'] = (module, filename) => {
  const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  }).outputText;
  module._compile(js, filename);
};
const { calculerContribution } = require('../src/lib/conversion/contribution.ts');
const {
  simulerAffectationPilote, simulerEngagementPilote, projeterContributionPilote,
} = require('../src/lib/conversion/simulation-pilote.ts');
if (compileBefore) require.extensions['.ts'] = compileBefore;
else delete require.extensions['.ts'];

const regle = {
  version: 'pilote-fictif.v1',
  devise: 'EUR',
  partTemoinPb: 5000,
  plancherContributionMinor: 500,
  plafondPanierMinor: 150,
  budgetPeriodeMinor: 400,
};
const cleAffectation = Buffer.alloc(32, 42);
const jeton = (n) => 'jeton-synthetique-' + String(n).padStart(6, '0');
const montant = (minor, etat = 'realized') => ({ etat, minor, source: 'fixture' });
function contribution(coutMarchandisesMinor, divers = {}) {
  return calculerContribution({
    devise: 'EUR',
    encaissementInitialMinor: 1000,
    remboursementsAttendusMinor: 0,
    ventilationInitiale: { marchandisesHtMinor: 1000, portHtMinor: 0, taxeMinor: 0 },
    mouvements: [{ reference: 'capture:fixture', type: 'capture', etat: 'settled', devise: 'EUR', minor: 1000 }],
    couts: {
      marchandises: montant(coutMarchandisesMinor), cadeaux: montant(0), creditRetourStock: montant(0),
      transport: montant(0), emballage: montant(0), preparation: montant(0), fraisPaiement: montant(0),
      cotisations: montant(0), autresVariables: montant(0), acquisition: montant(0), ...divers,
    },
  });
}
const offre = {
  affectation: { version: regle.version, bras: 'traitement' },
  eligibiliteConfirmee: true,
  contributionBasseAvecOffre: contribution(300),
  engagementMinor: 75,
  engagePanierMinor: 75,
  engagePeriodeMinor: 325,
};
const hypotheses = {
  tauxTemoinPb: 2000, tauxTraitementPb: 2500,
  sansOffre: contribution(200), avecOffre: contribution(300),
  coutSpecifiqueTraitementParPanierMinor: 0,
};

test('affectation stable pour le même panier, avec présence des deux bras', () => {
  const affectations = Array.from({ length: 256 }, (_, n) =>
    simulerAffectationPilote(regle, { jeton: jeton(n), cleAffectation }));
  const temoins = affectations.filter((item) => item.bras === 'temoin').length;
  assert.ok(temoins > 80 && temoins < 176);
  for (const [n, premiere] of affectations.entries()) {
    assert.deepEqual(simulerAffectationPilote(regle, { jeton: jeton(n), cleAffectation }), premiere);
    assert.deepEqual(Object.keys(premiere).sort(), ['bras', 'version']);
  }
});

test('la première affectation est conservée et une autre version ne réaffecte pas implicitement', () => {
  const entree = { jeton: jeton(1), cleAffectation };
  const affectationExistante = simulerAffectationPilote(regle, entree);
  const replay = { ...entree, cleAffectation: Buffer.alloc(32, 64), affectationExistante };
  assert.deepEqual(simulerAffectationPilote({ ...regle, partTemoinPb: 1 }, replay), affectationExistante);
  assert.equal(simulerAffectationPilote({ ...regle, version: 'pilote-fictif.v2' }, replay), null);
  assert.equal(simulerAffectationPilote({ ...regle, partTemoinPb: 0 }, entree), null);
  assert.equal(simulerAffectationPilote({ ...regle, partTemoinPb: 10_000 }, entree), null);
  assert.equal(simulerAffectationPilote(regle, { ...entree, jeton: 'preuve@example.test' }), null);
  assert.equal(simulerAffectationPilote(regle, { ...entree, cleAffectation: Buffer.alloc(1) }), null);
});

test('les compteurs projetés acceptent le plafond exact et bloquent le premier centime de trop', () => {
  const avant = { ...offre };
  assert.deepEqual(simulerEngagementPilote(regle, offre), {
    etat: 'admissible_en_simulation', engagePanierProjeteMinor: 150, engagePeriodeProjeteMinor: 400,
  });
  assert.deepEqual(offre, avant);
  assert.equal(simulerEngagementPilote(regle, { ...offre, engagePanierMinor: 76 }).motif, 'plafond_panier');
  assert.equal(simulerEngagementPilote(regle, { ...offre, engagePeriodeMinor: 326 }).motif, 'budget_periode');
  assert.equal(simulerEngagementPilote(regle, { ...offre, engagementMinor: 1, engagePanierMinor: 0,
    engagePeriodeMinor: 400 }).motif, 'budget_periode');
  assert.equal(simulerEngagementPilote(regle, { ...offre, engagementMinor: -1 }).motif, 'donnees_invalides');
  assert.equal(simulerEngagementPilote(regle, { ...offre, engagePeriodeMinor: 0 }).motif, 'donnees_invalides');
});

test('le témoin, la perte d’éligibilité et une contribution sous le plancher bloquent le geste', () => {
  assert.equal(simulerEngagementPilote(regle, { ...offre, affectation: { ...offre.affectation, bras: 'temoin' } }).motif, 'hors_traitement');
  assert.equal(simulerEngagementPilote(regle, { ...offre, eligibiliteConfirmee: false }).motif, 'hors_traitement');
  assert.equal(simulerEngagementPilote(regle, { ...offre, contributionBasseAvecOffre: contribution(501) }).motif, 'plancher_contribution');
  assert.equal(simulerEngagementPilote(regle, { ...offre, contributionBasseAvecOffre: contribution(500) }).etat, 'admissible_en_simulation');
  assert.equal(simulerEngagementPilote(regle, { ...offre, contributionBasseAvecOffre: contribution(300, { transport: undefined }) }).motif, 'plancher_contribution');
  assert.equal(simulerEngagementPilote({ ...regle, plancherContributionMinor: 0 }, {
    ...offre, contributionBasseAvecOffre: contribution(1000),
  }).motif, 'plancher_contribution');
});

test('contribution attendue en intention de traiter, scénario spontané et scénario récupéré', () => {
  const resultat = projeterContributionPilote(regle, hypotheses);
  assert.deepEqual(resultat, {
    devise: 'EUR',
    differenceCommandeSpontaneeMinor: -100,
    contributionCommandeRecupereeMinor: 700,
    contributionTemoinParPanierMinor: 160,
    contributionTraitementParPanierMinor: 175,
    differenceParPanierAssigneMinor: 15,
    tauxTraitementEquilibrePb: 2286,
  });
  assert.equal(projeterContributionPilote(regle, { ...hypotheses, tauxTraitementPb: 2100 }).differenceParPanierAssigneMinor, -13);
  assert.equal(projeterContributionPilote(regle, { ...hypotheses, coutSpecifiqueTraitementParPanierMinor: 3 }).differenceParPanierAssigneMinor, 12);
  assert.equal(projeterContributionPilote(regle, { ...hypotheses, coutSpecifiqueTraitementParPanierMinor: 600 }).tauxTraitementEquilibrePb, null);
});

test('projection fermée pour les taux, coûts, devises ou précision non exploitables', () => {
  for (const variation of [
    { tauxTemoinPb: 10_001 },
    { tauxTraitementPb: 20.5 },
    { coutSpecifiqueTraitementParPanierMinor: -1 },
    { sansOffre: contribution(200, { acquisition: undefined }) },
    { avecOffre: { ...hypotheses.avecOffre, devise: 'SEK' } },
    { sansOffre: { ...hypotheses.sansOffre, contributionMinor: Number.MAX_SAFE_INTEGER } },
  ]) {
    assert.equal(projeterContributionPilote(regle, { ...hypotheses, ...variation }), null);
  }
});
