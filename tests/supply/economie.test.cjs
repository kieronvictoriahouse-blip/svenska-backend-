const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* S06 : économie par ligne sur le calcul C06 de Conversion. Données
   FICTIVES, aucune base, aucun réseau. */

const doublures = { '@/lib/supabase': { supabaseAdmin: {} } };
const eco = chargerTs('src/lib/supply/rentabilite/economie.ts', doublures);
const ag = chargerTs('src/lib/supply/rentabilite/agregats.ts', doublures);
const conv = chargerTs('src/lib/conversion/contribution.ts', doublures);
const coh = chargerTs('src/lib/conversion/cohorte-paniers.ts', doublures);
const par = chargerTs('src/lib/supply/parametres.ts', doublures);

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const produits = new Map([
  [ID(1), { cout: 2.5, lot: false, categorieId: 'c1', fournisseurId: 'f1' }],
  [ID(2), { cout: 1.2, lot: false, categorieId: 'c2', fournisseurId: null }],
  [ID(3), { cout: null, lot: false, categorieId: null, fournisseurId: null }],
  [ID(4), { cout: 9, lot: true, categorieId: null, fournisseurId: null }],
]);
const complets = { tauxCotisations: 0.124, preparationMinor: 50, autresVariablesMinor: 0, emballageCaisseMinor: 10, emballageWebMinor: null };

function commande(o = {}) {
  return {
    id: 'o1', numero: 'SC-0101', jour: '2026-12-01', canal: 'web', devise: 'EUR',
    totalMinor: 2290, portMinor: 490, rembourseMinor: 0, livraison: 'relay',
    transportMinor: 492, emballageMinor: 60, frais: { minor: 57, source: 'balance_stripe' }, taxeMinor: 0,
    lignes: [{ productId: ID(1), quantite: 2, prixUnitaireMinor: 600 }, { productId: ID(2), quantite: 2, prixUnitaireMinor: 300 }],
    ...o,
  };
}

test('S06 : commande complète, contribution avant acquisition ventilée sur les lignes', () => {
  const c = commande();
  const contrib = conv.calculerContribution(eco.entreeCommande(c, null, produits, complets));
  // 2290 − marchandises 740 − transport 492 − emballage 60 − frais 57 − cotisations round(2290×0,124)=284 − préparation 50 − autres 0.
  assert.equal(contrib.contributionAvantAcquisitionMinor, 2290 - 740 - 492 - 60 - 57 - 284 - 50);
  assert.equal(contrib.contributionMinor, null, 'acquisition jamais fournie par S06');
  const ls = eco.lignesEconomie(c, contrib, produits);
  assert.equal(ls.length, 2);
  assert.equal(ls[0].recette_minor + ls[1].recette_minor, 1800, 'recette nette du port');
  assert.equal(ls[0].contribution_minor + ls[1].contribution_minor, contrib.contributionAvantAcquisitionMinor);
  assert.equal(ls[0].etat, 'estimated', 'coût catalogue et forfaits = estimation');
  assert.deepEqual(ls[0].postes_manquants, []);
  assert.equal(ls[0].canal, 'web');
  assert.equal(ls[0].fournisseur_id, 'f1');
});

test('S06 : un coût manquant laisse la contribution NULL (jamais 0), postes cités', () => {
  const sansReglage = { tauxCotisations: 0.124, preparationMinor: null, autresVariablesMinor: null, emballageCaisseMinor: null, emballageWebMinor: null };
  const c = commande({ lignes: [{ productId: ID(3), quantite: 1, prixUnitaireMinor: 1800 }], transportMinor: null });
  const ls = eco.lignesEconomie(c, conv.calculerContribution(eco.entreeCommande(c, null, produits, sansReglage)), produits);
  assert.equal(ls[0].contribution_minor, null);
  assert.equal(ls[0].etat, 'missing');
  for (const p of ['marchandises', 'transport', 'preparation', 'autresVariables']) assert.ok(ls[0].postes_manquants.includes(p), p);
  assert.ok(!ls[0].postes_manquants.includes('acquisition'));
  // Une box (lot) reste manquante, comme chez Conversion.
  const box = commande({ lignes: [{ productId: ID(4), quantite: 1, prixUnitaireMinor: 1800 }] });
  const lb = eco.lignesEconomie(box, conv.calculerContribution(eco.entreeCommande(box, null, produits, complets)), produits);
  assert.ok(lb[0].postes_manquants.includes('marchandises'));
  // Résumé : la commande manquante n'entre pas dans la somme.
  const ok = commande({ id: 'o2' });
  const tout = [...ls, ...eco.lignesEconomie(ok, conv.calculerContribution(eco.entreeCommande(ok, null, produits, complets)), produits)];
  const r = eco.resumeEconomie(tout);
  assert.equal(r.commandes, 2);
  assert.equal(r.manquantes, 1);
  assert.equal(r.couvertes, 1);
  assert.equal(r.postesManquants[0].commandes, 1);
});

test('S06 : vente de caisse sans envoi, remboursement et retrait', () => {
  const caisse = commande({ canal: 'caisse', livraison: null, transportMinor: null, emballageMinor: null, portMinor: 0, totalMinor: 1800 });
  const cc = conv.calculerContribution(eco.entreeCommande(caisse, null, produits, complets));
  assert.equal(cc.canal, 'market');
  assert.equal(cc.couts.transport.minor, 0);
  assert.equal(cc.couts.emballage.source, 'forfait_caisse_saisi');
  assert.notEqual(cc.contributionAvantAcquisitionMinor, null);
  const rembourse = commande({ rembourseMinor: 600 });
  const cr = conv.calculerContribution(eco.entreeCommande(rembourse, null, produits, complets));
  assert.equal(cr.couts.creditRetourStock.etat, 'missing', 'retour stock inconnu après remboursement');
  assert.equal(cr.contributionAvantAcquisitionMinor, null);
  const retrait = commande({ livraison: 'pickup', transportMinor: null });
  assert.equal(conv.calculerContribution(eco.entreeCommande(retrait, null, produits, complets)).couts.transport.source, 'sans_expedition');
  // Commande expédiée sans emballage enregistré : forfait web s'il est saisi, sinon manquant.
  const sansEmb = commande({ emballageMinor: null });
  assert.equal(conv.calculerContribution(eco.entreeCommande(sansEmb, null, produits, complets)).couts.emballage.etat, 'missing');
  const avecForfait = conv.calculerContribution(eco.entreeCommande(sansEmb, null, produits, { ...complets, emballageWebMinor: 80 })).couts.emballage;
  assert.deepEqual([avecForfait.minor, avecForfait.source], [80, 'forfait_emballage_saisi']);
});

test('S06 : parité avec le calcul de Conversion sur une commande avec instantané', () => {
  // Même commande vue par la cohorte de Conversion (contributionCohorte via synthetiserCohortePaniers).
  const justifies = {
    preparation: { etat: 'realized', minor: 50, source: 'test' },
    cotisations: { etat: 'realized', minor: 284, source: 'test' },
    autresVariables: { etat: 'realized', minor: 0, source: 'test' },
    acquisition: { etat: 'realized', minor: 100, source: 'test' },
  };
  const ligne = {
    cart_id: 'k1', cart_created_at: '2026-10-01T10:00:00Z', attempt_id: 'a1', attempt_status: 'paid', order_id: 'o1', order_status: 'paid',
    exclude_from_stats: false, scope_conflict: false, session_rapprochee: true, order_currency: 'EUR', delivery_mode: 'relay',
    refunded_amount: '0', transport_cost_real: '4.92', packaging_cost: '0.60', stripe_fee_eur: '0.57', stripe_fee_verified: true,
    capture_currency: 'EUR', capture_amount: '22.90', taxe_facture: '0', pmp_marchandises_minor: 740, pmp_cadeaux_minor: 0,
    couts_justifies: justifies, remboursements_rapproches: [],
  };
  const cohorte = coh.synthetiserCohortePaniers([ligne], new Date('2026-12-06T00:00:00Z'));
  const inst = { pmpMarchandisesMinor: 740, pmpCadeauxMinor: 0, coutsJustifies: justifies };
  const s06 = conv.calculerContribution(eco.entreeCommande(commande(), inst, produits, { tauxCotisations: null, preparationMinor: null, autresVariablesMinor: null, emballageCaisseMinor: null, emballageWebMinor: null }));
  assert.equal(cohorte.contribution.montantMinor, s06.contributionMinor);
  assert.equal(s06.contributionMinor, 2290 - 740 - 492 - 60 - 57 - 284 - 50 - 100);
  // Le PMP figé de l'instantané l'emporte sur le coût catalogue.
  assert.equal(s06.couts.marchandises.source, 'pmp_fige_au_paiement');
});

test('S06 : réglage des forfaits par commande, agrégat produit avant acquisition', () => {
  assert.deepEqual(par.validerParametre('economie.couts_par_commande', { preparation_eur: 0.5, emballage_caisse_eur: 0.1 }, '2026-12-06'),
    { ok: true, valeur: { preparation_eur: 0.5, emballage_caisse_eur: 0.1 } });
  assert.equal(par.validerParametre('economie.couts_par_commande', { preparation_eur: 0.505 }, '2026-12-06').ok, false);
  assert.equal(par.validerParametre('economie.couts_par_commande', { preparation_eur: -1 }, '2026-12-06').ok, false);
  const c = commande();
  const contrib = conv.calculerContribution(eco.entreeCommande(c, null, produits, complets));
  const ventes = eco.lignesEconomie(c, contrib, produits).map(l => ({ commande: 'o1', productId: l.product_id, recetteMinor: l.recette_minor, axes: { produit: l.product_id } }));
  const a = ag.agreger(ventes, new Map([['o1', contrib]]), 'produit');
  assert.equal(a.reduce((s, x) => s + x.contributionMinor, 0), contrib.contributionAvantAcquisitionMinor);
});
