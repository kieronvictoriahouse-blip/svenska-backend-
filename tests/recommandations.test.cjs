const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const ts = require('typescript');

const fichier = require.resolve('../src/lib/conversion/recommandations.ts');
const compilation = ts.transpileModule(fs.readFileSync(fichier, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  fileName: fichier,
});
const moduleRecommandations = new Module(fichier, module);
moduleRecommandations._compile(compilation.outputText, fichier);
const { recommanderPanier } = moduleRecommandations.exports;

const estim = minor => ({ etat: 'estimated', minor, source: 'coûts hauts validés de recette' });
const devis = (champs = {}) => ({
  mode: 'mondial_relay', pays: 'FR', devise: 'EUR', status: 'firm',
  totalMinor: 3340, shippingMinor: 490, portBaseMinor: 490, supplementFraisMinor: 0,
  contientFrais: false, expeditionLe: null, ...champs,
});
const franco = (totalMinor = 3200) => devis({ totalMinor, shippingMinor: 0, portBaseMinor: 0 });
const contexte = {
  actif: true, plancherContributionMinor: 500,
  panier: { devis: devis(), contributionBasse: estim(800) },
};
const controles = { ajustements: [], offreEligible: true, colisCompatible: true };
const candidature = (id, champs = {}) => ({
  id, motif: 'recette', pertinence: 3, ajouter: [{ id: 'candidat-sku', quantity: 1 }],
  controles, engagementMinor: 0, devis: franco(), contributionBasse: estim(700),
  ...champs,
});

test('la pertinence et le montant réellement livré priment sur la marge', () => {
  const options = [
    candidature('plus-de-marge', { devis: franco(3250), contributionBasse: estim(1200) }),
    candidature('moins-cher', { pertinence: 2, devis: franco(2900) }),
    candidature('bonne-recette', { devis: franco(3200) }),
  ];
  const recommandations = recommanderPanier(contexte, options);
  assert.deepEqual(recommandations.map(x => x.choix.id), ['bonne-recette', 'plus-de-marge']);
  assert.deepEqual(recommandations, recommanderPanier(contexte, [...options].reverse()));
  assert.equal(recommandations[0].choix.economieLivreeMinor, 140);
  assert.equal(recommandations[0].decisionInterne.deltaContributionBasseMinor, -100);
  assert.equal(recommandations[0].decisionInterne.contributionBasseMinor, 700);
  assert.ok(!JSON.stringify(recommandations[0].choix).includes('contribution'));
  assert.ok(!JSON.stringify(recommandations[0].choix).includes('engagement'));
});

test('le delta négatif seul ne bloque pas, mais un coût inconnu ou une marge sous le plancher bloque', () => {
  const candidats = [
    candidature('au-plancher', { contributionBasse: estim(500) }),
    candidature('sous-plancher', { contributionBasse: estim(499) }),
    candidature('cout-manquant', { contributionBasse: { etat: 'missing', minor: null } }),
    candidature('source-manquante', { contributionBasse: { ...estim(1000), source: ' ' } }),
  ];
  const resultats = recommanderPanier(contexte, candidats);
  assert.deepEqual(resultats.map(x => x.choix.id), ['au-plancher']);
  assert.equal(resultats[0].decisionInterne.deltaContributionBasseMinor, -300);
  assert.deepEqual(recommanderPanier({ ...contexte, plancherContributionMinor: 0 }, [
    candidature('zero', { contributionBasse: estim(0) }),
  ]), []);
});

test('le budget client s’applique au total livré et un ajout plus cher ne promet pas d’économie', () => {
  const supplement = candidature('complement', { devis: franco(3500) });
  assert.deepEqual(recommanderPanier({ ...contexte, budgetClientMinor: 3400 }, [supplement]), []);
  const [rec] = recommanderPanier({ ...contexte, budgetClientMinor: 3500 }, [supplement]);
  assert.equal(rec.choix.economieLivreeMinor, 0);
  assert.equal(rec.choix.surcoutLivreMinor, 160);
  assert.equal(rec.choix.totalLivreMinor, 3500);
});

test('promo ou cadeau existants restent dans le devis : le franco acquis ne fait pas une seconde économie', () => {
  const avecPortOffert = {
    ...contexte,
    panier: { ...contexte.panier, devis: franco(2850) },
  };
  const [rec] = recommanderPanier(avecPortOffert, [
    candidature('cadeau-avec-cout', { devis: franco(2950), contributionBasse: estim(620) }),
  ]);
  assert.equal(rec.choix.economieLivreeMinor, 0);
  assert.equal(rec.choix.portBaseMinor, 0);
  assert.equal(rec.choix.surcoutLivreMinor, 100);
  assert.equal(rec.decisionInterne.deltaContributionBasseMinor, -180);
});

test('frais et franco partiel : le supplément restant est exposé et inclus dans tout gain', () => {
  const panierFrais = devis({
    mode: 'domicile_frais', contientFrais: true, shippingMinor: 1189, supplementFraisMinor: 699, totalMinor: 4039,
  });
  const apres = {
    ...panierFrais, shippingMinor: 699, portBaseMinor: 0, totalMinor: 3800,
  };
  const [rec] = recommanderPanier({ ...contexte, panier: { ...contexte.panier, devis: panierFrais } }, [
    candidature('reste-frais', { devis: apres }),
  ]);
  assert.equal(rec.choix.economieLivreeMinor, 239);
  assert.equal(rec.choix.portBaseMinor, 0);
  assert.equal(rec.choix.supplementFraisMinor, 699);
});

test('un changement implicite de mode, froid, pays, devise ou date ne peut pas être classé', () => {
  const changements = [
    { mode: 'pickup', shippingMinor: 0, portBaseMinor: 0 },
    { mode: 'domicile_frais', contientFrais: true },
    { contientFrais: true }, { pays: 'BE' }, { devise: 'SEK' }, { expeditionLe: '2027-01-15' },
  ];
  for (const [index, changement] of changements.entries()) {
    assert.deepEqual(recommanderPanier(contexte, [
      candidature('incompatible-' + index, { devis: devis(changement) }),
    ]), []);
  }
  const retraitChoisi = devis({ mode: 'pickup', shippingMinor: 0, portBaseMinor: 0, totalMinor: 2850 });
  assert.equal(recommanderPanier({ ...contexte, panier: { ...contexte.panier, devis: retraitChoisi } }, [
    candidature('complement-retrait', { devis: { ...retraitChoisi, totalMinor: 2990 } }),
  ]).length, 1);
});

test('panne, devis estimé, rupture, lot invalide ou colis incompatible ne produisent pas de choix de secours', () => {
  const candidats = [
    candidature('panne', { devis: null }),
    candidature('estimation', { devis: devis({ status: 'estimate' }) }),
    candidature('non-valide', { controles: null }),
    candidature('rupture', { controles: { ...controles, ajustements: [{ demande: 4, max: 1 }] } }),
    candidature('lot', { controles: { ...controles, offreEligible: false } }),
    candidature('colis', { controles: { ...controles, colisCompatible: false } }),
    candidature('mauvaise-ventilation', { devis: devis({ shippingMinor: 120 }) }),
    candidature('trois-ajouts', { ajouter: [{ id: 'a', quantity: 1 }, { id: 'b', quantity: 1 }, { id: 'c', quantity: 1 }] }),
  ];
  assert.deepEqual(recommanderPanier(contexte, candidats), []);
  assert.deepEqual(recommanderPanier({ ...contexte, actif: false }, [candidature('valide')]), []);
  assert.deepEqual(recommanderPanier({
    ...contexte, panier: { ...contexte.panier, devis: devis({ status: 'estimate' }) },
  }, [candidature('valide')]), []);
});

test('l’engagement est fermé par défaut et chaque geste admis exige une réservation avant exposition', () => {
  const geste = candidature('geste', { engagementMinor: 90 });
  assert.deepEqual(recommanderPanier(contexte, [geste]), []);
  const pilote = { autorise: true, budgetRestantMinor: 100, plafondParPanierMinor: 90 };
  const [rec] = recommanderPanier({ ...contexte, pilote }, [geste, candidature('trop-eleve', { engagementMinor: 91 })]);
  assert.equal(rec.choix.id, 'geste');
  assert.equal(rec.decisionInterne.reservationPiloteRequise, true);
  assert.equal(rec.decisionInterne.engagementMinor, 90);
  assert.equal(rec.decisionInterne.contributionBasseMinor, 700);
  assert.deepEqual(recommanderPanier({ ...contexte, pilote: { ...pilote, budgetRestantMinor: 0 } }, [geste]), []);
});

test('un coût initial inconnu ne crée pas de delta fictif et les identifiants contradictoires sont écartés', () => {
  const coutInconnu = { ...contexte, panier: { ...contexte.panier, contributionBasse: { etat: 'missing', minor: null } } };
  const candidats = [candidature('valide'), candidature('doubler'), candidature('doubler', { devis: franco(3000) })];
  const [rec] = recommanderPanier(coutInconnu, candidats);
  assert.equal(rec.choix.id, 'valide');
  assert.equal(rec.decisionInterne.deltaContributionBasseMinor, null);
});
