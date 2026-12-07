const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs, racine } = require('./growth/charger-ts.cjs');

/* Garde-fou de rentabilité des offres (mission finale § 4). Données
   fictives seulement : aucune base, aucun appel réseau. */

const G = chargerTs('src/lib/conversion/garde-fou-rentabilite.ts');
const idA = 'f2200000-0000-4000-8000-000000000001';
const idBox = 'f2200000-0000-4000-8000-0000000000b0';

const sources = (sur = {}) => ({
  devise: 'EUR',
  produits: new Map([
    [idA, { cout: 3, lot: false, categorieId: null, fournisseurId: null }],
    [idBox, { cout: 9, lot: true, categorieId: null, fournisseurId: null }],
  ]),
  reglages: { tauxCotisations: 0.124, preparationMinor: 50, autresVariablesMinor: 10, emballageCaisseMinor: null, emballageWebMinor: 20 },
  franchiseTva: true,
  transport: { mondial_relay: { minor: 520, points: 12 } },
  frais: { fixeMinor: 25, taux: 0.015, points: 40 },
  plancherMinor: 400,
  tauxMin: null,
  ...sur,
});
const retrait = (sur = {}) => ({
  devise: 'EUR', mode: 'pickup', totalMinor: 1100, portMinor: 0,
  lignes: [{ productId: idA, quantite: 1, prixUnitaireMinor: 1200 }], ...sur,
});

test('quantile haut : toujours une valeur observée, jamais interpolée vers le bas', () => {
  assert.equal(G.quantileHaut([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9);
  assert.equal(G.quantileHaut([10, 1, 5], 0.9), 10);
  assert.equal(G.quantileHaut([7], 0.5), 7);
  assert.equal(G.quantileHaut([], 0.9), null);
  assert.equal(G.quantileHaut([1, 2], 0), null);
});

test('frais Stripe : moindres carrés relevés au plus grand écart, jamais sous un frais réel', () => {
  const points = [];
  for (let i = 0; i < 40; i++) {
    const montant = 1500 + i * 137;
    // 1,5 % + 0,25 €, plus quelques cartes hors Europe plus chères.
    const frais = Math.round(25 + montant * (i % 9 === 0 ? 0.0325 : 0.015));
    points.push({ montantMinor: montant, fraisMinor: frais });
  }
  const f = G.ajusterFraisStripe(points);
  assert.ok(f && f.points === 40);
  assert.ok(f.taux > 0.01 && f.taux < 0.03, String(f.taux));
  for (const p of points) assert.ok(f.fixeMinor + f.taux * p.montantMinor >= p.fraisMinor, JSON.stringify(p));
  assert.equal(G.ajusterFraisStripe(points.slice(0, 29)), null, 'moins de 30 ventes : refus');
  const decroissant = points.map((p, i) => ({ montantMinor: p.montantMinor, fraisMinor: 500 - i * 5 }));
  assert.equal(G.ajusterFraisStripe(decroissant), null, 'taux négatif : échantillon faux, refus');
  assert.equal(G.ajusterFraisStripe(points.map(p => ({ ...p, montantMinor: -p.montantMinor }))), null);
});

test('transport par mode : quantile 90 % des coûts réels, au moins 10 envois, retrait ignoré', () => {
  const envois = [];
  for (let i = 1; i <= 12; i++) envois.push({ mode: 'mondial_relay', coutMinor: 400 + i * 10 });
  for (let i = 1; i <= 9; i++) envois.push({ mode: 'domicile_frais', coutMinor: 1200 });
  envois.push({ mode: 'pickup', coutMinor: 999 }, { mode: 'mondial_relay', coutMinor: 0 }, { mode: 'mondial_relay', coutMinor: null }, { mode: null, coutMinor: 300 });
  const t = G.transportParMode(envois);
  assert.deepEqual(t.mondial_relay, { minor: 510, points: 12 });
  assert.equal(t.domicile_frais, undefined, '9 envois : trop peu');
  assert.equal(t.pickup, undefined);
});

test('verdict : offre en retrait au-dessus du plancher, contribution exacte et justifiée', () => {
  const v = G.evaluerRentabilite(retrait(), sources());
  // 1100 − (300 achat + 20 emballage + 50 préparation + 42 Stripe + 136 cotisations + 10 autres) = 542
  assert.equal(v.ok, true);
  assert.equal(v.contributionMinor, 542);
  assert.equal(v.couts.fraisPaiement.etat, 'estimated');
  assert.match(v.couts.fraisPaiement.source, /^frais_stripe_ajustes_40_ventes$/);
  assert.deepEqual(v.couts.transport, { etat: 'realized', minor: 0, source: 'sans_expedition' });
});

test('verdict : refus par défaut dès qu\'un élément manque', () => {
  const motif = (c, s) => { const v = G.evaluerRentabilite(c, s); return v.ok ? 'ok' : v.motif; };
  assert.equal(motif(retrait({ devise: 'SEK' }), sources()), 'devise');
  assert.equal(motif(retrait(), sources({ franchiseTva: false })), 'taxe_inconnue');
  assert.equal(motif(retrait(), sources({ plancherMinor: null })), 'plancher_non_fixe');
  assert.equal(motif(retrait(), sources({ plancherMinor: 543 })), 'sous_plancher');
  assert.equal(motif(retrait(), sources({ plancherMinor: 542 })), 'ok');
  assert.equal(motif(retrait(), sources({ tauxMin: 0.5 })), 'sous_taux');

  const manquants = (c, s) => { const v = G.evaluerRentabilite(c, s); assert.equal(v.ok, false); assert.equal(v.motif, 'couts_manquants'); return v.manquants; };
  assert.deepEqual(manquants(retrait(), sources({ frais: null })), ['fraisPaiement']);
  assert.deepEqual(manquants(retrait(), sources({ produits: new Map() })), ['marchandises']);
  // Box : depuis Supply a2c0872, son coût catalogue (somme des articles + emballage) est lu ;
  // 1100 − (900 + 20 + 50 + 42 + 136 + 10) = −58 → sous le plancher, plus « manquant ».
  const box = G.evaluerRentabilite(retrait({ lignes: [{ productId: idBox, quantite: 1, prixUnitaireMinor: 1200 }] }), sources());
  assert.deepEqual([box.ok, box.motif, box.contributionMinor], [false, 'sous_plancher', -58]);
  assert.deepEqual(manquants(retrait(), sources({ reglages: { ...sources().reglages, preparationMinor: null } })), ['preparation']);
  assert.deepEqual(manquants(retrait(), sources({ reglages: { ...sources().reglages, tauxCotisations: null } })), ['cotisations']);
  // Envoi sans historique de transport pour ce mode : refus.
  assert.deepEqual(manquants(retrait({ mode: 'domicile_frais', totalMinor: 2000, portMinor: 900 }), sources()), ['transport']);
});

test('verdict : un envoi prend le quantile 90 % du transport, marqué estimé', () => {
  const v = G.evaluerRentabilite(retrait({ mode: 'mondial_relay', totalMinor: 1590, portMinor: 490 }), sources());
  assert.equal(v.ok, true);
  assert.deepEqual(v.couts.transport, { etat: 'estimated', minor: 520, source: 'transport_q90_mondial_relay_12_envois' });
  // 1590 − (300 + 520 + 20 + 50 + (25 + 24) + 197 + 10) = 444
  assert.equal(v.contributionMinor, 444);
});

test('commande depuis le devis : lignes au prix payé, total après remise, port facturé', () => {
  const c = G.commandeDepuisDevis({
    currency: 'EUR',
    lines: [{ product_id: idA.toUpperCase(), quantity: 2, unitMinor: 1200 }],
    selected: { mode: 'pickup', totalMinor: 2300, shippingMinor: 0 },
  });
  assert.deepEqual(c, { devise: 'EUR', mode: 'pickup', totalMinor: 2300, portMinor: 0, lignes: [{ productId: idA, quantite: 2, prixUnitaireMinor: 1200 }] });
  assert.equal(G.commandeDepuisDevis({ currency: 'EUR', lines: [], selected: null }), null);
  assert.equal(G.commandeDepuisDevis({ currency: 'EUR', lines: [], selected: { mode: 'pickup', totalMinor: 0, shippingMinor: 0 } }), null);
});

test('réglage du titulaire : absent ou invalide = aucun plancher, donc refus', () => {
  assert.deepEqual(G.lireReglageGardeFou({ plancher_contribution_eur: 4.5, taux_contribution_min: 0.2 }), { plancherMinor: 450, tauxMin: 0.2 });
  assert.deepEqual(G.lireReglageGardeFou(undefined), { plancherMinor: null, tauxMin: null });
  assert.deepEqual(G.lireReglageGardeFou({ plancher_contribution_eur: -1, taux_contribution_min: 1.5 }), { plancherMinor: null, tauxMin: null });
  assert.deepEqual(G.lireReglageGardeFou({ plancher_contribution_eur: '4' }), { plancherMinor: null, tauxMin: null });
});

test('sources : lecture seule des tables de Supply, mêmes réglages, échantillons réels', async () => {
  const lignes = {
    products: [
      { id: idA.toUpperCase(), cost_price: '3.00', bundle_items: null, category_id: null },
      { id: idBox, cost_price: 9, bundle_items: [{ id: idA, qty: 3 }], category_id: null },
    ],
    v_paid_orders: Array.from({ length: 14 }, (_, i) => ({ id: 'o' + i, canal: i === 13 ? 'caisse' : 'web' })),
    orders: Array.from({ length: 14 }, (_, i) => ({ id: 'o' + i, delivery_mode: i < 12 ? 'mondial_relay' : 'pickup', transport_cost_real: i < 12 ? 4 + i / 10 : null })),
    mouvements_stripe: Array.from({ length: 35 }, (_, i) => ({ montant_minor: 2000 + i * 100, frais_minor: Math.round(25 + (2000 + i * 100) * 0.015) })),
    parametres: [
      { cle: 'cotisations.taux', valeur: { urssaf: 0.123, cfp: 0.001 } },
      { cle: 'economie.couts_par_commande', valeur: { preparation_eur: 0.5, autres_variables_eur: 0.1, emballage_web_eur: 0.2 } },
      { cle: 'conversion.garde_fou_rentabilite', valeur: { plancher_contribution_eur: 4 } },
    ],
  };
  const lus = [];
  const table = nom => {
    const filtres = [];
    const b = {
      select(colonnes) { lus.push(nom + ':' + colonnes); return b; },
      eq(c, v) { filtres.push([c, v]); return b; },
      gte() { return b; }, order() { return b; }, range() { return b; },
      in(c, ids) { filtres.push([c, ids]); return b; },
      then(ok, ko) {
        let data = lignes[nom];
        const ids = filtres.find(f => f[0] === 'id' && Array.isArray(f[1]));
        if (ids) data = data.filter(l => ids[1].includes(l.id));
        return Promise.resolve({ data, error: null }).then(ok, ko);
      },
    };
    return b;
  };
  const supabaseAdmin = { from: table, schema: () => ({ from: table }) };
  const toutLire = async (lire) => (await lire(0, 999)).data;
  const verifier = (r) => { if (r.error) throw new Error(r.error); return r.data; };
  const S = chargerTs('src/lib/conversion/garde-fou-sources.ts', {
    '@/lib/supabase': { supabaseAdmin },
    '@/lib/growth/db': { growthDb: () => ({ from: table }), toutLire, verifier },
  });
  const s = await S.chargerSourcesRentabilite('sc', new Date('2026-12-07T12:00:00Z'));
  assert.equal(s.plancherMinor, 400);
  assert.equal(s.franchiseTva, true);
  assert.ok(Math.abs(s.reglages.tauxCotisations - 0.124) < 1e-9);
  assert.equal(s.reglages.preparationMinor, 50);
  // Hypothèses provisoires de S06 (appliquées sauf refus) : jamais pour une offre sans confirmation explicite.
  assert.deepEqual([s.reglages.hypotheseTempsTitulaire, s.reglages.hypotheseAucunAutreVariable], [false, false], 'paramètre absent');
  const hypotheses = async (valeur) => {
    lignes.parametres = lignes.parametres.filter(p => p.cle !== 'economie.hypotheses').concat([{ cle: 'economie.hypotheses', valeur }]);
    const r = (await S.chargerSourcesRentabilite('sc', new Date('2026-12-07T12:00:00Z'))).reglages;
    return [r.hypotheseTempsTitulaire, r.hypotheseAucunAutreVariable];
  };
  assert.deepEqual(await hypotheses({}), [false, false], 'non confirmées');
  assert.deepEqual(await hypotheses({ temps_titulaire_non_compte: 'oui', aucun_autre_cout_variable: 1 }), [false, false], 'true seulement');
  assert.deepEqual(await hypotheses({ temps_titulaire_non_compte: true, aucun_autre_cout_variable: false }), [true, false]);
  assert.deepEqual(await hypotheses({ temps_titulaire_non_compte: true, aucun_autre_cout_variable: true }), [true, true]);
  assert.deepEqual(s.produits.get(idA), { cout: 3, lot: false, categorieId: null, fournisseurId: null });
  assert.equal(s.produits.get(idBox).lot, true);
  // 12 envois en relais à 4,00 … 5,10 € : quantile 90 % = 11ᵉ valeur = 5,00 €.
  assert.deepEqual(s.transport.mondial_relay, { minor: 500, points: 12 });
  assert.ok(s.frais && s.frais.points === 35 && Math.abs(s.frais.taux - 0.015) < 0.001);
  // La vente de caisse n'entre pas dans l'échantillon de transport.
  assert.ok(lus.some(l => l.startsWith('orders:')));
  // Seules des lectures : le module ne contient aucune écriture.
  const src = fs.readFileSync(path.join(racine, 'src/lib/conversion/garde-fou-sources.ts'), 'utf8');
  assert.doesNotMatch(src, /\.(insert|update|upsert|delete|rpc)\(/);
});

test('pilote : le garde-fou juge la commande APRÈS l\'offre, avant toute affectation ou réservation', () => {
  const src = fs.readFileSync(path.join(racine, 'src/app/api/panier/recommandations/pilote/route.ts'), 'utf8');
  const garde = src.indexOf('evaluerRentabilite(hypothese');
  assert.ok(garde > 0);
  assert.ok(src.indexOf('commandeDepuisDevis(scenario.quote)') > 0, 'scénario après offre, pas le panier de départ');
  assert.ok(garde < src.indexOf("action.phase === 'affecter'"));
  assert.ok(garde < src.indexOf('reserverOffreRecette({'));
  assert.match(src, /if \(!verdict \|\| !verdict\.ok\) return etat\('non_eligible'\)/);
  assert.match(src, /contributionBasseMinor: contributionRetenue/);
});
