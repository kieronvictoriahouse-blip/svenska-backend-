const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const ts = require('typescript');

const fichier = require.resolve('../src/lib/conversion/contribution.ts');
const compilation = ts.transpileModule(fs.readFileSync(fichier, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  fileName: fichier,
});
const moduleContribution = new Module(fichier, module);
moduleContribution._compile(compilation.outputText, fichier);
const { calculerContribution, classerCanalCommande, rapprocherEncaissement } = moduleContribution.exports;

const mouvement = (reference, type, minor, champs = {}) => ({ reference, type, etat: 'settled', devise: 'EUR', minor, ...champs });
const util = (minor, champs = {}) => ({ etat: 'realized', minor, source: 'fixture', ...champs });
const frais = {
  marchandises: util(2500), cadeaux: util(200), creditRetourStock: util(300), transport: util(700),
  emballage: util(100), preparation: util(150), fraisPaiement: util(350), cotisations: util(900),
  autresVariables: util(100), acquisition: util(400),
};
const ventilationInitiale = { marchandisesHtMinor: 8000, portHtMinor: 1000, taxeMinor: 1000 };
const capture = mouvement('stripe:capture-fixture', 'capture', 10000);
const remboursement = mouvement('stripe:refund-fixture', 'refund', 1000, {
  ventilation: { marchandisesHtMinor: 700, portHtMinor: 200, taxeMinor: 100 },
});
const entree = {
  devise: 'EUR', encaissementInitialMinor: 10000, remboursementsAttendusMinor: 1000,
  ventilationInitiale, mouvements: [capture, remboursement], couts: frais, tentativeWebRattachee: true,
};

test('contribution réalisée en centimes, port et retour de stock comptés une fois, cadeau au coût', () => {
  const snapshot = calculerContribution(entree);
  assert.equal(snapshot.canal, 'web');
  assert.equal(snapshot.etat, 'realized');
  assert.equal(snapshot.financement.encaissesMinor, 10000);
  assert.equal(snapshot.financement.remboursesMinor, 1000);
  assert.equal(snapshot.financement.encaissementNetMinor, 9000);
  assert.equal(snapshot.financement.recetteNetteMinor, 8100);
  assert.deepEqual(snapshot.financement.ventilationNette, { marchandisesHtMinor: 7300, portHtMinor: 800, taxeMinor: 900 });
  assert.equal(snapshot.contributionAvantAcquisitionMinor, 3400);
  assert.equal(snapshot.contributionMinor, 3000);
  assert.equal(snapshot.couverture.renseigne, snapshot.couverture.total);
});

test('les rejeux sont idempotents, les mouvements contradictoires signalés', () => {
  const doublon = calculerContribution({ ...entree, mouvements: [capture, remboursement, capture, remboursement] });
  assert.equal(doublon.contributionMinor, 3000);
  const conflit = calculerContribution({
    ...entree, mouvements: [capture, remboursement, { ...remboursement, minor: 1200 }],
  });
  assert.equal(conflit.contributionMinor, null);
  assert.equal(conflit.financement.motif, 'mouvement_contradictoire');
});

test('on compare le TTC initial, pas le total réécrit après un remboursement partiel', () => {
  const dejaNet = calculerContribution({ ...entree, encaissementInitialMinor: 9000 });
  assert.equal(dejaNet.financement.motif, 'montants_divergents');
  assert.equal(dejaNet.contributionMinor, null);
  const mouvementOmis = calculerContribution({ ...entree, mouvements: [capture] });
  assert.equal(mouvementOmis.financement.motif, 'montants_divergents');
  assert.equal(mouvementOmis.contributionMinor, null);
});

test('frais estimés, coûts essentiels réellement manquants et zéros justifiés', () => {
  const estimation = calculerContribution({ ...entree, couts: { ...frais, transport: util(750, { etat: 'estimated' }) } });
  assert.equal(estimation.etat, 'estimated');
  assert.equal(estimation.contributionMinor, 2950);
  assert.deepEqual(estimation.couverture.estimes, ['transport']);

  const couts = { ...frais };
  delete couts.acquisition;
  const acquisitionManquante = calculerContribution({ ...entree, couts });
  assert.equal(acquisitionManquante.contributionAvantAcquisitionMinor, 3400);
  assert.equal(acquisitionManquante.contributionMinor, null);
  assert.deepEqual(acquisitionManquante.couverture.manquants, ['acquisition']);

  const retrait = calculerContribution({ ...entree, couts: { ...frais, transport: util(0, { source: 'retrait, aucun transport' }) } });
  assert.equal(retrait.etat, 'realized');
  assert.equal(retrait.contributionMinor, 3700);
  const inconnu = calculerContribution({ ...entree, couts: { ...frais, transport: util(0, { source: ' ' }) } });
  assert.equal(inconnu.etat, 'missing');
  assert.equal(inconnu.contributionAvantAcquisitionMinor, null);
});

test('remboursement TTC non ventilé, TVA historique absente et zéro réellement constaté', () => {
  const nonVentile = { ...remboursement, ventilation: undefined };
  const ttcConnu = calculerContribution({ ...entree, mouvements: [capture, nonVentile] });
  assert.equal(ttcConnu.financement.encaissementNetMinor, 9000);
  assert.equal(ttcConnu.financement.recetteNetteMinor, null);
  assert.equal(ttcConnu.contributionMinor, null);

  const franchise = calculerContribution({
    ...entree, mouvements: [capture, nonVentile],
    ventilationInitiale: { marchandisesHtMinor: 9000, portHtMinor: 1000, taxeMinor: 0 },
  });
  assert.equal(franchise.financement.ventilationNette, null);
  assert.equal(franchise.financement.recetteNetteMinor, 9000);
  assert.equal(franchise.contributionMinor, 3900);

  const sansRepartition = rapprocherEncaissement({ ...entree, ventilationInitiale: null });
  assert.equal(sansRepartition.recetteNetteMinor, null);
});

test('ventilation impossible, crédit de retour excessif et remboursement intégral', () => {
  const impossible = mouvement('stripe:refund-fixture', 'refund', 1000, {
    ventilation: { marchandisesHtMinor: 0, portHtMinor: 100, taxeMinor: 9000 },
  });
  assert.equal(rapprocherEncaissement({ ...entree, mouvements: [capture, impossible] }).motif, 'ventilation_invalide');
  const creditExcessif = calculerContribution({ ...entree, couts: { ...frais, creditRetourStock: util(2701) } });
  assert.equal(creditExcessif.contributionMinor, null);
  assert.deepEqual(creditExcessif.couverture.manquants, ['creditRetourStock']);
  const solde = calculerContribution({
    ...entree, remboursementsAttendusMinor: 10000, mouvements: [capture, mouvement('stripe:refund-full', 'refund', 10000)],
  });
  assert.equal(solde.financement.recetteNetteMinor, 0);
  assert.equal(solde.contributionMinor, -5100);
});

test('remboursement en attente, en échec, et devises incompatibles', () => {
  const pending = calculerContribution({
    ...entree, mouvements: [capture, { ...remboursement, etat: 'pending' }],
  });
  assert.equal(pending.financement.etat, 'pending');
  assert.equal(pending.financement.encaissementNetMinor, 10000);
  assert.equal(pending.contributionMinor, null);
  const echec = rapprocherEncaissement({
    ...entree, remboursementsAttendusMinor: 0, mouvements: [capture, { ...remboursement, etat: 'failed' }],
  });
  assert.equal(echec.remboursesMinor, 0);
  const mauvaiseDevise = calculerContribution({
    ...entree, mouvements: [{ ...capture, devise: 'SEK' }, remboursement],
  });
  assert.equal(mauvaiseDevise.financement.motif, 'devise_incompatible');
});

test('les anciens marqueurs de caisse sont distingués des commandes web et des inconnues', () => {
  assert.deepEqual(classerCanalCommande({ sourceEnregistree: 'market' }), { canal: 'market', preuve: 'canal_enregistre' });
  assert.deepEqual(classerCanalCommande({ noteHistorique: '[CAISSE] Carte sans contact (Tap to Pay) · Marché' }), {
    canal: 'market', preuve: 'marqueur_caisse_legacy',
  });
  assert.equal(classerCanalCommande({ noteHistorique: 'Marché [CAISSE] QR code', sourceEnregistree: 'manual' }).canal, 'unknown');
  assert.deepEqual(classerCanalCommande({ tentativeWebRattachee: true, sourceStripeVerifiee: 'caisse' }), {
    canal: 'unknown', preuve: 'conflit',
  });
  assert.equal(classerCanalCommande({ noteHistorique: '[CAISSE] QR code', tentativeWebRattachee: true }).canal, 'web');
});
