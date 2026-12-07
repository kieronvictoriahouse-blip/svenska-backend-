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
  // Une box sans coût catalogue reste manquante ; avec son coût (règle des box), elle est estimée (§ 3, 7/12).
  const boxes = new Map([...produits, [ID(5), { cout: null, lot: true, categorieId: null, fournisseurId: null, coutTicket: 4 }]]);
  const box = commande({ lignes: [{ productId: ID(5), quantite: 1, prixUnitaireMinor: 1800 }] });
  const lb = eco.lignesEconomie(box, conv.calculerContribution(eco.entreeCommande(box, null, boxes, complets)), boxes);
  assert.ok(lb[0].postes_manquants.includes('marchandises'), 'un ticket ne vaut pas pour une box');
  const boxCoutee = commande({ lignes: [{ productId: ID(4), quantite: 1, prixUnitaireMinor: 1800 }] });
  const mb = conv.calculerContribution(eco.entreeCommande(boxCoutee, null, produits, complets)).couts.marchandises;
  assert.deepEqual([mb.etat, mb.minor, mb.source], ['estimated', 900, 'cout_catalogue_box']);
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

test('§ 3 : postes tirés de la comptabilité, avant le forfait, puis hypothèses, sinon manquant', () => {
  const sansReglage = { tauxCotisations: 0.124, preparationMinor: null, autresVariablesMinor: null, emballageCaisseMinor: null, emballageWebMinor: null };
  const c = commande({ emballageMinor: null });
  const brut = conv.calculerContribution(eco.entreeCommande(c, null, produits, sansReglage));
  for (const p of ['emballage', 'preparation', 'autresVariables']) assert.equal(brut.couts[p].etat, 'missing', p);
  // Hypothèses seules : préparation et autres à 0 signalés ; l'emballage d'un envoi reste manquant.
  const hyp = conv.calculerContribution(eco.entreeCommande(c, null, produits, { ...sansReglage, hypotheseTempsTitulaire: true, hypotheseAucunAutreVariable: true }));
  assert.deepEqual([hyp.couts.preparation.minor, hyp.couts.preparation.source, hyp.couts.preparation.etat], [0, 'hypothese_temps_titulaire_non_compte', 'estimated']);
  assert.equal(hyp.couts.autresVariables.source, 'hypothese_aucun_autre_cout_variable');
  assert.equal(hyp.couts.emballage.etat, 'missing');
  // Comptabilité : sans forfait saisi, elle passe avant les hypothèses ; la pièce de la commande passe avant tout.
  const compta = { ...sansReglage, hypotheseTempsTitulaire: true,
    emballageCompta: { minor: 31, source: 'odoo_emballages_par_commande_tous_canaux:2026-05→2026-12' },
    preparationCompta: { minor: 0, source: 'odoo_aucune_charge_de_personnel:2026-05→2026-12' },
    autresCompta: { minor: 0, source: 'odoo_aucun_autre_compte_variable:2026-05→2026-12' } };
  const cc = conv.calculerContribution(eco.entreeCommande(c, null, produits, compta));
  assert.deepEqual([cc.couts.emballage.minor, cc.couts.emballage.etat], [31, 'estimated']);
  assert.equal(cc.couts.preparation.source, 'odoo_aucune_charge_de_personnel:2026-05→2026-12');
  assert.notEqual(cc.contributionAvantAcquisitionMinor, null);
  assert.equal(eco.lignesEconomie(c, cc, produits)[0].etat, 'estimated', 'une répartition reste une estimation');
  const avecPiece = conv.calculerContribution(eco.entreeCommande(commande(), null, produits, compta)).couts.emballage;
  assert.deepEqual([avecPiece.minor, avecPiece.etat, avecPiece.source], [60, 'realized', 'emballage_commande']);
  // Un forfait saisi par le titulaire passe avant la répartition des comptes.
  const forfaits = conv.calculerContribution(eco.entreeCommande(c, null, produits, { ...compta, preparationMinor: 50, emballageWebMinor: 80 })).couts;
  assert.deepEqual([forfaits.emballage.source, forfaits.preparation.minor], ['forfait_emballage_saisi', 50]);
  // Transport : médiane du même mode (5 envois au moins), jamais pour un autre mode.
  const sansEtiquette = commande({ transportMinor: null, livraison: 'mondial_relay' });
  const med = { mondial_relay: { minor: 397, envois: 30 }, domicile_frais: { minor: 1200, envois: 2 } };
  const t1 = conv.calculerContribution(eco.entreeCommande(sansEtiquette, null, produits, { ...compta, transportMedian: med })).couts.transport;
  assert.deepEqual([t1.minor, t1.etat, t1.source], [397, 'estimated', 'mediane_etiquettes:mondial_relay:30']);
  const frais = commande({ transportMinor: null, livraison: 'domicile_frais' });
  assert.equal(conv.calculerContribution(eco.entreeCommande(frais, null, produits, { ...compta, transportMedian: med })).couts.transport.etat, 'missing', 'moins de 5 envois');
  // Produit sans coût catalogue : dernier ticket (hors port), estimé.
  const tick = new Map([...produits, [ID(3), { cout: null, lot: false, categorieId: null, fournisseurId: null, coutTicket: 1.85 }]]);
  const mt = conv.calculerContribution(eco.entreeCommande(commande({ lignes: [{ productId: ID(3), quantite: 2, prixUnitaireMinor: 900 }] }), null, tick, compta)).couts.marchandises;
  assert.deepEqual([mt.minor, mt.source], [370, 'dernier_ticket_hors_port']);
});

test('§ 3 : répartition comptable, médianes, derniers tickets, 12 mois, réglage des hypothèses', () => {
  const src = chargerTs('src/lib/supply/finance/sources.ts', doublures);
  const tache = chargerTs('src/lib/supply/taches/economie.ts', { ...doublures, '@/lib/growth/db': { growthDb: () => ({}) }, '../db': {}, './compta': { lireAgregatsOdoo: async () => [] } });
  const A = (cle, eur, recu = '2026-12-07T14:00:00Z') => ({ cle, montant_minor: Math.round(eur * 100), au: '2026-12-07', libelle: null, recu_le: recu });
  // Montants fictifs : aucun chiffre réel dans le dépôt (public).
  const agregats = [A('charges:2026-08:606800', 2.1), A('charges:2026-12:606800', 37.9), A('charges:2026-12:606400', 12),
    A('charges:2026-11:607000', 500), A('charges:2026-11:627800', 40), A('charges:2025-11:606800', 99)];
  const mois = tache.douzeMois('2026-12-07');
  assert.equal(mois.length, 12);
  assert.deepEqual([mois[0], mois[11]], ['2026-01', '2026-12']);
  const cmds = { '2026-08': 10, '2026-11': 40, '2026-12': 9, '2026-10': 30 };
  // 606800 non confirmé (N3 : il peut porter un réassort) : aucun compte d'emballage, donc rien de déduit, jamais 0.
  const r0 = src.postesComptables(agregats, cmds, mois);
  assert.equal(r0.emballage, null, '606800 jamais compté en emballage d’office');
  assert.deepEqual(r0.detail.comptes_emballages, []);
  assert.equal(r0.preparation.minor, 0, 'les autres postes restent déduits');
  const r = src.postesComptables(agregats, cmds, mois, ['606800']);
  assert.deepEqual(r.detail.mois, ['2026-08', '2026-11', '2026-12'], 'mois couverts par Odoo, hors fenêtre exclus');
  assert.equal(r.detail.commandes, 59, 'octobre sans agrégat Odoo : non compté');
  assert.equal(r.emballage.minor, Math.round(4000 / 59), '606800 confirmé seul : 606400 est une fourniture fixe');
  assert.equal(r.emballage.source, 'odoo_emballages_par_commande_tous_canaux:2026-08→2026-12', 'hypothèse de répartition écrite dans la source');
  assert.deepEqual(r.detail.comptes_emballages, ['606800']);
  assert.equal(r.preparation.minor, 0);
  assert.match(r.preparation.source, /^odoo_aucune_charge_de_personnel/);
  // 6026 compte d'office (emballages par définition du plan comptable).
  assert.equal(src.postesComptables([...agregats, A('charges:2026-11:602600', 11)], cmds, mois).emballage.minor, Math.round(1100 / 59));
  assert.equal(src.postesComptables([], { '2026-12': 9 }, mois).emballage, null, 'sans Odoo : rien de déduit');
  // Familles : fournitures testées avant achats ; 606800 reste en achats, 6026 en emballages.
  assert.deepEqual(['606400', '606800', '607000', '602600', '641100', '646000'].map(src.familleCompte),
    ['fournitures', 'achats', 'achats', 'emballages', 'remuneration', 'cotisations']);
  assert.deepEqual(tache.comptesEmballages({ 'economie.comptes_emballages': ['606800', 'x', 6068] }), ['606800']);
  assert.deepEqual(tache.comptesEmballages({}), []);
  assert.deepEqual(par.validerParametre('economie.comptes_emballages', ['606800', '606800'], '2026-12-07'), { ok: true, valeur: ['606800'] });
  assert.deepEqual(par.validerParametre('economie.comptes_emballages', [], '2026-12-07'), { ok: true, valeur: [] });
  for (const mauvais of ['606800', ['707000'], ['6068 00'], [606800]]) {
    assert.equal(par.validerParametre('economie.comptes_emballages', mauvais, '2026-12-07').ok, false, JSON.stringify(mauvais));
  }
  assert.deepEqual(tache.medianesTransport([{ mode: 'relay', minor: 397 }, { mode: 'relay', minor: 436 }, { mode: 'relay', minor: 397 }, { mode: 'pickup', minor: 100 }, { mode: 'relay', minor: null }]),
    { relay: { minor: 397, envois: 3 } });
  const t = tache.derniersPrixTicket([
    { product_id: 'p', releve_le: '2026-11-01', prix_sek: 20, change_estime: 10.8, source: 'ticket' },
    { product_id: 'p', releve_le: '2026-12-01', prix_sek: 21.6, change_estime: 10.8, source: 'ticket' },
    { product_id: 'q', releve_le: '2026-12-01', prix_sek: 30, change_estime: 10.8, source: 'assistant' },
  ]);
  assert.deepEqual(Array.from(t.entries()), [['p', 2]]);
  const reg = tache.reglagesEconomie({});
  assert.deepEqual([reg.hypotheseTempsTitulaire, reg.hypotheseAucunAutreVariable], [true, true]);
  assert.equal(tache.reglagesEconomie({ 'economie.hypotheses': { temps_titulaire_non_compte: false } }).hypotheseTempsTitulaire, false);
  assert.deepEqual(par.validerParametre('economie.hypotheses', { temps_titulaire_non_compte: false }, '2026-12-07'), { ok: true, valeur: { temps_titulaire_non_compte: false } });
  assert.equal(par.validerParametre('economie.hypotheses', { temps_titulaire_non_compte: 'non' }, '2026-12-07').ok, false);
});

test('frais de paiement : vente web par numéro de commande, vente de caisse par sa facture (public.invoices)', () => {
  const tache = chargerTs('src/lib/supply/taches/economie.ts', { ...doublures, '@/lib/growth/db': { growthDb: () => ({}) }, '../db': {}, './compta': { lireAgregatsOdoo: async () => [] } });
  const frais = new Map([['commande:SD-0001', 45], ['facture:FAC-2026-0001', 12], ['facture:FAC-2026-0002', 7]]);
  assert.equal(tache.fraisLus('SD-0001', [], frais), 45, 'web');
  // Caisse : orders.invoice_number vide, le numéro vient de public.invoices.
  assert.equal(tache.fraisLus(null, [null, 'FAC-2026-0001'], frais), 12, 'caisse');
  assert.equal(tache.fraisLus('POS-1', [undefined, 'FAC-2026-0001', 'FAC-2026-0001'], frais), 12, 'une facture vue deux fois : comptée une fois');
  assert.equal(tache.fraisLus(null, ['FAC-2026-0001', 'FAC-2026-0002'], frais), 19, 'deux paiements, deux factures');
  assert.equal(tache.fraisLus('SD-0001', ['FAC-2026-0002'], frais), 45, 'le numéro de commande prime');
  assert.equal(tache.fraisLus(null, ['FAC-2026-0099', ''], frais), null, 'aucun mouvement : manquant, jamais 0');
  assert.equal(tache.fraisLus(null, [], new Map()), null);
});

test('réglage du plancher des offres (garde-fou Conversion § 4) : bornes de la lecture, rien par défaut', () => {
  const v = (x) => par.validerParametre('conversion.garde_fou_rentabilite', x, '2026-12-07');
  assert.deepEqual(v({ plancher_contribution_eur: 4.5 }), { ok: true, valeur: { plancher_contribution_eur: 4.5 } });
  assert.deepEqual(v({ plancher_contribution_eur: 4.5, taux_contribution_min: 0.25 }), { ok: true, valeur: { plancher_contribution_eur: 4.5, taux_contribution_min: 0.25 } });
  assert.deepEqual(v({ plancher_contribution_eur: 4.5, taux_contribution_min: '' }).valeur, { plancher_contribution_eur: 4.5 }, 'taux vide : absent');
  for (const mauvais of [null, 'x', [], {}, { plancher_contribution_eur: 0 }, { plancher_contribution_eur: -1 }, { plancher_contribution_eur: 1000 },
    { plancher_contribution_eur: 4.505 }, { plancher_contribution_eur: 4.5, taux_contribution_min: 1 }, { plancher_contribution_eur: 4.5, taux_contribution_min: 0 }]) {
    assert.equal(v(mauvais).ok, false, JSON.stringify(mauvais));
  }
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
