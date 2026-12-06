const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* S07 / S10 : relevé bancaire et export comptable déposés, classement,
   pseudonymisation, rapprochements. Données FICTIVES (noms inventés),
   aucune base, aucun réseau. */

const doublures = { '@/lib/supabase': { supabaseAdmin: {} } };
const S = (f) => chargerTs('src/lib/supply/' + f, doublures);
const bq = S('finance/banque.ts');
const cp = S('finance/compta.ts');
const imp = S('finance/import.ts');
const par = S('parametres.ts');
const orch = S('interfaces/orchestrateur.ts');

const AUJ = '2026-12-06';

test('CSV : séparateur détecté, guillemets doublés, BOM, lignes vides', () => {
  const t = '﻿a;b;c\r\n"x;1";"dit ""oui""";3\r\n\r\n4;5;6\n';
  assert.deepEqual(bq.lireCsv(t), [['a', 'b', 'c'], ['x;1', 'dit "oui"', '3'], ['4', '5', '6']]);
  assert.deepEqual(bq.lireCsv('a,b\n1,2'), [['a', 'b'], ['1', '2']]);
});

test('montants et dates : formats français, anglais, négatifs entre parenthèses', () => {
  assert.equal(bq.lireMontant('1 234,56'), 1234.56);
  assert.equal(bq.lireMontant('-1,234.56'), -1234.56);
  assert.equal(bq.lireMontant('(12,00)'), -12);
  assert.equal(bq.lireMontant('-53.05'), -53.05);
  assert.equal(bq.lireMontant(''), null);
  assert.equal(bq.lireMontant('abc'), null);
  assert.equal(bq.lireDate('2026-12-05 10:22:31'), '2026-12-05');
  assert.equal(bq.lireDate('05/12/2026'), '2026-12-05');
  assert.equal(bq.lireDate('hier'), null);
});

test('pseudonymisation : aucun nom de personne, poches et Stripe lisibles', () => {
  assert.equal(bq.libelleSur('Sent from Revolut To Jane Testperson'), 'Sent from Revolut To [personne]');
  assert.equal(bq.libelleSur('Gekås kvitto To Bo Exempel'), 'Gekås kvitto To [personne]');
  assert.equal(bq.libelleSur('Tack!  To Bo Exempel'), 'Tack! To [personne]');
  assert.equal(bq.libelleSur('Transfer from Anna Fiktiv'), 'Transfer from [personne]');
  assert.equal(bq.libelleSur('To EUR Pro'), 'To EUR Pro');
  assert.equal(bq.libelleSur('STRIPE Payment from Stripe'), 'STRIPE Payment from Stripe');
  assert.equal(bq.libelleSur('Pro Cashback from plan'), 'Pro Cashback from plan');
  assert.equal(bq.libelleSur('Balance migration to another region or legal entity'), 'Balance migration to another region or legal entity');
  assert.equal(bq.libelleSur('Virement FR76 3000 6000 0112 3456 7890 189'), 'Virement [iban]');
  assert.equal(bq.libelleSur('Remboursement test@example.com'), 'Remboursement [email]');
});

const REVOLUT = [
  'Date started (UTC),Date completed (UTC),ID,Type,State,Description,Reference,Payer,Orig currency,Orig amount,Payment currency,Amount,Total amount,Fee,Balance,Beneficiary IBAN',
  '2026-12-01,2026-12-01,aaa-1,TOPUP,COMPLETED,STRIPE Payment from Stripe,,,EUR,100.00,EUR,100.00,100.00,0.00,300.00,',
  '2026-12-02,2026-12-02,aaa-2,CARD_PAYMENT,COMPLETED,Mpg Upela Sas,,,EUR,-4.76,EUR,-4.76,-4.76,0.00,295.24,',
  '2026-12-02,,aaa-3,CARD_PAYMENT,REVERTED,Mpg Upela Sas,,,EUR,-4.76,EUR,-4.76,-4.76,0.00,,',
  '2026-12-03,2026-12-03,aaa-4,TRANSFER,COMPLETED,Sent from Revolut To Bo Exempel,,,EUR,-20.00,EUR,-20.00,-20.20,0.20,275.04,FR7630006000011234567890189',
].join('\n');

test('relevé Revolut : opérations terminées seulement, frais compris, IBAN écarté, solde du relevé', () => {
  const r = bq.lireReleve(REVOLUT);
  assert.equal(r.format, 'revolut_csv');
  assert.equal(r.lignes.length, 3);
  assert.match(r.rejets[0], /REVERTED/);
  assert.deepEqual(r.lignes.map(l => l.montantMinor), [10000, -476, -2020]);
  assert.equal(r.lignes[2].libelle, 'Sent from Revolut To [personne]');
  assert.ok(!JSON.stringify(r).includes('FR7630006'), 'IBAN jamais gardé');
  assert.equal(r.lignes[0].ref, 'rev:aaa-1');
  assert.equal(bq.ouvertureDeduite(r.lignes), 20000);
  const s = bq.soldeBanque(r.lignes, bq.ouvertureDeduite(r.lignes));
  assert.deepEqual({ minor: s.minor, au: s.au, mode: s.mode, ecart: s.ecartMinor }, { minor: 27504, au: '2026-12-03', mode: 'releve', ecart: 0 });
  assert.deepEqual(bq.releveIncoherent(s), []);
});

test('relevé incohérent : une ligne manquante se voit dans l’écart de solde', () => {
  const r = bq.lireReleve(REVOLUT);
  const sans = r.lignes.filter(l => l.ref !== 'rev:aaa-2');
  const s = bq.soldeBanque(sans, 20000);
  assert.equal(s.ecartMinor, -476);
  assert.equal(bq.releveIncoherent(s)[0].type, 'releve_incoherent');
});

test('lignes de relevé Odoo : solde calculé seulement avec une ouverture, jamais 0 par défaut', () => {
  const t = 'ID;Date;Libellé;Montant;Est rapproché\n483;05/12/2026;Normal Valence;-53,05;Vrai\n467;30/11/2026;STRIPE Payment from Stripe;1450,31;Faux\n';
  const r = bq.lireReleve(t);
  assert.equal(r.format, 'odoo_csv');
  assert.deepEqual(r.lignes.map(l => [l.ref, l.rapprochee]), [['odoo:483', true], ['odoo:467', false]]);
  assert.equal(bq.soldeBanque(r.lignes, null), null);
  const s = bq.soldeBanque(r.lignes, 20760);
  assert.deepEqual([s.minor, s.au, s.mode], [20760 + 145031 - 5305, '2026-12-05', 'calcule']);
  assert.throws(() => bq.lireReleve('x;y\n1;2'), /Format non reconnu/);
});

test('classement : familles par défaut, règle du titulaire prioritaire et citée', () => {
  const l = (libelle, eur) => ({ ref: 'odoo:1', jour: AUJ, montantMinor: Math.round(eur * 100), devise: 'EUR', libelle: bq.libelleSur(libelle), rapprochee: null, soldeApresMinor: null });
  const f = (lib, eur, regles) => bq.classerLigne(l(lib, eur), regles).famille;
  assert.equal(f('STRIPE Payment from Stripe', 50), 'versement_stripe');
  assert.equal(f('Mpg Upela Sas', -4.76), 'etiquette_transport');
  assert.equal(f('La Poste.fr', -9.59), 'etiquette_transport');
  assert.equal(f('Urssaf Ra', -77), 'urssaf');
  assert.equal(f('Normal Valence', -53.05), 'achat_marchandise');
  assert.equal(f('Gekas Ullared', -373.76), 'achat_marchandise');
  assert.equal(f('Gekås kvitto To Bo Exempel', -384.64), 'achat_marchandise');
  assert.equal(f('Bv Store Valence', -19.9), 'fournitures');
  assert.equal(f('Google*ads2741352584', -50), 'marketing');
  assert.equal(f('Pro Cashback from plan', 1.15), 'cashback');
  assert.equal(f('To EUR Personal', -100), 'apport_retrait');
  assert.equal(f('Balance migration to another region or legal entity', 1251.92), 'mouvement_interne');
  assert.equal(f('Sent from Revolut To Bo Exempel', -17.88), 'virement_personne');
  assert.equal(f('Boulangerie du coin', -3), 'autre_sortie');
  assert.equal(f('Boulangerie du coin', 3), 'autre_entree');
  const regles = [{ motif: 'amazon', famille: 'materiel_inconnu' }];
  assert.equal(bq.validerReglesBanque(regles).ok, false, 'famille inconnue refusée');
  const ok = bq.validerReglesBanque([{ motif: 'Amazon', famille: 'fournitures', sens: 'sortie' }, { motif: 'Bo Exempel', famille: 'achat_marchandise' }]);
  assert.equal(ok.ok, true);
  const c = bq.classerLigne(l('Amazon Payments', -16.97), ok.valeur);
  assert.deepEqual([c.famille, c.regle], ['fournitures', 'titulaire : Amazon']);
  assert.equal(bq.validerReglesBanque([{ motif: 'x', famille: 'fournitures' }]).ok, false, 'motif trop court');
});

const ligneC = (ref, jour, libelle, eur, famille) => ({ ref, jour, montantMinor: Math.round(eur * 100), devise: 'EUR', libelle, rapprochee: null, soldeApresMinor: null, famille, regle: 't' });

test('URSSAF : paiement du mois M rattaché au CA de M − 1 ; synthèse mensuelle', () => {
  const ls = [ligneC('a', '2026-11-30', 'Urssaf Ra', -77, 'urssaf'), ligneC('b', '2026-10-31', 'Urssaf Ra', -69, 'urssaf'), ligneC('c', '2026-10-22', 'Urssaf Ra', -54, 'urssaf'),
    ligneC('d', '2026-11-30', 'STRIPE', 1450.31, 'versement_stripe')];
  assert.deepEqual(bq.urssafParPeriode(ls), { '2026-10': 7700, '2026-09': 12300 });
  const r = bq.resumeParMois(ls);
  assert.deepEqual(r.find(x => x.mois === '2026-11' && x.famille === 'versement_stripe'), { mois: '2026-11', famille: 'versement_stripe', lignes: 1, entreesMinor: 145031, sortiesMinor: 0 });
});

test('virements à une personne : groupés par mois, sauf ceux justifiés ; mouvements internes compensés', () => {
  const ls = [ligneC('a', '2026-11-30', 'To [personne]', -17.88, 'virement_personne'), ligneC('b', '2026-11-06', 'To [personne]', -190.4, 'virement_personne'),
    ligneC('c', '2026-10-10', 'To [personne]', -211.99, 'virement_personne'),
    ligneC('m1', '2026-12-02', 'Balance migration', 1251.92, 'mouvement_interne'), ligneC('m2', '2026-12-02', 'Balance migration', -1251.92, 'mouvement_interne')];
  const a = bq.virementsAJustifier(ls, new Set(['c']));
  assert.equal(a.length, 1);
  assert.deepEqual([a[0].cle, a[0].montantMinor, a[0].gravite], ['virement_a_justifier', 20828, 'haute']);
  assert.deepEqual(a[0].preuve.par_mois_minor, ['2026-11:20828'], 'la ligne justifiée sort du compte');
  assert.deepEqual(bq.virementsAJustifier(ls, new Set(['a', 'b', 'c'])), []);
  assert.deepEqual(bq.mouvementsInternesNonNuls(ls), []);
  assert.equal(bq.mouvementsInternesNonNuls(ls.slice(0, 4))[0].montantMinor, 125192);
});

const ECRITURES = [
  'Date;Écriture comptable;Journal;Compte;Partenaire;Libellé;Débit;Crédit;Numéro de correspondance',
  // Ventes
  '30/11/2026;INV/2026/00195;Ventes;707000 Ventes de marchandises;Client Fictif;Commande SC-0300;0,00;60,00;',
  '30/11/2026;INV/2026/00195;Ventes;411100 Clients;Client Fictif;Commande SC-0300;60,00;0,00;A12',
  // Versement Stripe : 512004 → 580001 (transit), jamais lettré avec la banque
  '28/11/2026;STRP/2026/0300;Stripe;580001 Virements internes;;Versement Stripe;1450,31;0,00;',
  '28/11/2026;STRP/2026/0300;Stripe;512004 Stripe;;Versement Stripe;0,00;1450,31;',
  // Banque : reçu Stripe resté en attente (471)
  '30/11/2026;BNK1/2026/00467;Banque;512001 Banque;;STRIPE Payment from Stripe;1450,31;0,00;',
  '30/11/2026;BNK1/2026/00467;Banque;471000 Compte d\'attente;;STRIPE Payment from Stripe;0,00;1450,31;',
  // Banque : Normal Valence passé en charge avec fausse TVA, facture impayée par ailleurs
  '05/12/2026;BNK1/2026/00483;Banque;512001 Banque;;Normal Valence;0,00;53,05;',
  '05/12/2026;BNK1/2026/00483;Banque;606800 Autres achats;;Normal Valence;44,21;0,00;',
  '05/12/2026;BNK1/2026/00483;Banque;445660 TVA déductible;;Normal Valence;8,84;0,00;',
  // Facture d'achat
  '04/12/2026;BILL/2026/12/0001;Achats;607000 Achats de marchandises;Normal Valence;Facture;52,40;0,00;',
  '04/12/2026;BILL/2026/12/0001;Achats;401100 Fournisseurs;Normal Valence;Facture;0,00;52,40;',
  // Une étiquette ancienne restée en attente
  '22/10/2026;BNK1/2026/00413;Banque;512001 Banque;;Mpg Upela Sas;0,00;4,76;',
  '22/10/2026;BNK1/2026/00413;Banque;471000 Compte d\'attente;;Mpg Upela Sas;4,76;0,00;',
].join('\n');

test('export d’écritures Odoo : partenaire jamais lu, comptes et pièces lus, export déséquilibré refusé', () => {
  const r = cp.lireEcritures(ECRITURES);
  assert.equal(r.lignes.length, 13);
  assert.deepEqual(r.rejets, []);
  assert.ok(!JSON.stringify(r).includes('Client Fictif'), 'partenaire écarté');
  assert.equal(new Set(r.lignes.map(l => l.ref)).size, 13, 'refs uniques');
  assert.deepEqual(cp.lireEcritures(ECRITURES).lignes.map(l => l.ref), r.lignes.map(l => l.ref), 'refs stables');
  assert.equal(r.lignes[0].compte, '707000');
  assert.equal(r.lignes[1].lettrage, 'A12');
  const p = imp.preparerImportCompta(ECRITURES);
  assert.deepEqual([p.du, p.au], ['2026-10-22', '2026-12-05']);
  const bancal = ECRITURES.split('\n').slice(0, -1).join('\n');
  assert.throws(() => imp.preparerImportCompta(bancal), /déséquilibré de 4\.76/);
});

test('S10 : les anomalies réelles du 6/12 sont retrouvées sur une copie fictive', () => {
  const lignesCompta = cp.lireEcritures(ECRITURES).lignes;
  const lignesBanque = [
    ligneC('odoo:467', '2026-11-30', 'STRIPE Payment from Stripe', 1450.31, 'versement_stripe'),
    ligneC('odoo:483', '2026-12-05', 'Normal Valence', -53.05, 'achat_marchandise'),
    ligneC('odoo:413', '2026-10-22', 'Mpg Upela Sas', -4.76, 'etiquette_transport'),
    ligneC('odoo:466', '2026-11-30', 'Gekås kvitto To [personne]', -384.64, 'achat_marchandise'),
  ];
  const factures = [
    { ref: 'BILL/2026/12/0001', fournisseur: 'Normal Valence', montantMinor: 5240, date: '2026-12-04', payee: false, etat: 'posted' },
    { ref: 'BILL/2026/11/0009', fournisseur: 'ICA Maxi', montantMinor: 802, date: '2026-11-10', payee: false, etat: 'posted' },
    { ref: 'BILL/2026/11/0010', fournisseur: 'ICA  maxi', montantMinor: 802, date: '2026-11-12', payee: false, etat: 'posted' },
  ];
  // Ticket Gekås en couronnes : 4 100 kr à 1/10,70 ≈ 383,18 € (écart 0,4 %, sous la tolérance de 3 %).
  const pieces = [
    ...factures.map(f => ({ ref: 'facture:' + f.ref, tiers: f.fournisseur, montantMinor: f.montantMinor, date: f.date })),
    { ref: 'ticket:t1', tiers: 'Gekås Ullared', montantMinor: 38318, date: '2026-11-28', tolerance: 0.03 },
  ];
  const r = cp.rapprocher({ au: AUJ, lignesCompta, lignesBanque, soldeReelBanque: { minor: 20760 + 145031 - 5305 - 476, au: '2026-12-05' },
    factures, pieces, franchiseTva: true });
  const types = r.anomalies.map(a => a.type).sort();
  assert.deepEqual(types, ['attente_vieillie', 'doublon_facture_banque', 'facture_en_double', 'justificatif_manquant', 'solde_banque', 'transit_stripe_non_lettre', 'tva_en_franchise']);
  const a = (t) => r.anomalies.find(x => x.type === t);
  assert.equal(a('solde_banque').montantMinor, 20760, 'ouverture jamais passée');
  assert.equal(a('tva_en_franchise').montantMinor, 884);
  assert.equal(a('transit_stripe_non_lettre').montantMinor, 145031);
  assert.equal(a('attente_vieillie').preuve.famille, 'etiquette_transport', 'la ligne de 30 jours et moins n’est pas vieillie');
  assert.deepEqual([a('doublon_facture_banque').preuve.facture, a('doublon_facture_banque').preuve.ligne_banque], ['BILL/2026/12/0001', 'BNK1/2026/00483']);
  assert.equal(a('justificatif_manquant').preuve.famille, 'etiquette_transport', 'Normal Valence a sa facture, Gekås son ticket');
  // Quatre ensembles séparés : le résultat Odoo ne mélange ni banque ni stock.
  assert.deepEqual(r.resultat, { produitsMinor: 6000, chargesMinor: 4421 + 5240, resultatMinor: 6000 - 9661,
    ventesMarchandisesMinor: 6000, achatsMarchandisesMinor: 5240, du: '2026-10-22', au: '2026-12-05' });
  // Hors franchise : pas d'anomalie de TVA.
  const hf = cp.rapprocher({ au: AUJ, lignesCompta, lignesBanque, soldeReelBanque: null, factures: [], pieces: [], franchiseTva: false });
  assert.ok(!hf.anomalies.some(x => x.type === 'tva_en_franchise' || x.type === 'solde_banque'));
});

test('import bancaire préparé : solde, ouverture saisie prioritaire, fichier vide refusé', () => {
  const p = imp.preparerImportBanque(REVOLUT);
  assert.deepEqual([p.format, p.lignes.length, p.du, p.au, p.ouvertureMinor, p.solde.minor, p.anomalies.length], ['revolut_csv', 3, '2026-12-01', '2026-12-03', 20000, 27504, 0]);
  const q = imp.preparerImportBanque(REVOLUT, { ouvertureEur: 190 });
  assert.equal(q.anomalies[0].type, 'releve_incoherent', 'ouverture saisie fausse : écart signalé');
  assert.throws(() => imp.preparerImportBanque('Date completed (UTC),Description,Amount\n'), /vide|Aucune ligne/);
  assert.throws(() => imp.preparerImportBanque(REVOLUT, { ouvertureEur: 'abc' }), /ouverture/);
});

test('réglages S10 : règles de classement, comptes, franchise', () => {
  assert.equal(par.validerParametre('banque.regles', [{ motif: 'Amazon', famille: 'fournitures' }], AUJ).ok, true);
  assert.equal(par.validerParametre('banque.regles', 'amazon', AUJ).ok, false);
  assert.deepEqual(par.validerParametre('compta.comptes', { banque: '512100' }, AUJ), { ok: true, valeur: { banque: '512100' } });
  assert.equal(par.validerParametre('compta.comptes', { banque: '512-100' }, AUJ).ok, false);
  assert.equal(par.validerParametre('fiscal.franchise_tva', false, AUJ).ok, true);
  assert.equal(par.validerParametre('fiscal.franchise_tva', 'non', AUJ).ok, false);
});

test('registre : la tâche S10 est déclarée sans IA, dans la plage 400–499', () => {
  const t = orch.TACHES_SUPPLY.find(x => x.code === 'supply.rapprochement_compta');
  assert.ok(t);
  assert.deepEqual([t.module, t.priorite, t.utiliseIA], ['S10', 435, false]);
  assert.deepEqual(orch.validerTaches(), []);
});
