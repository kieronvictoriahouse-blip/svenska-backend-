const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* Supply : calculs branchés sur PIE, cycle des propositions, saisies,
   file hors connexion, registre des tâches. Données FICTIVES, aucune
   base, aucun réseau (Supabase et Stripe remplacés par des doublures). */

const doublures = { '@/lib/supabase': { supabaseAdmin: {} } };
const S = (f) => chargerTs('src/lib/supply/' + f, doublures);
const ana = chargerTs('src/lib/growth/moteurs/pie/analyse.ts', doublures);
const pcom = chargerTs('src/lib/growth/moteurs/pie/commun.ts', doublures);
const cal = S('stock/calcul.ts');
const cand = S('achats/candidats.ts');
const bud = S('achats/budget.ts');
const par = S('parametres.ts');
const tre = S('tresorerie/tresorerie.ts');
const fil = S('inkop/file.ts');
const jet = S('inkop/jeton.ts');
const db = S('db.ts');

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AUJ = '2026-12-06';

function catalogue() {
  const j = (n) => pcom.ajouterJours(AUJ, n);
  const produits = [
    // A : bonne vente, épuisée il y a 20 jours, masquée par le déclencheur de rupture.
    { id: ID(1), nom: 'A', prix: 6, cout: 3, stock: 0, reserve: 0, track_stock: true, is_active: false, tags: ['masque-rupture'], categorie_id: 'c1', pack: 4, bundle: false, created_at: '2026-05-01' },
    // B : en stock, vente lente, en ligne.
    { id: ID(2), nom: 'B', prix: 4, cout: 2, stock: 30, reserve: 0, track_stock: true, is_active: true, tags: [], categorie_id: 'c1', pack: 1, bundle: false, created_at: '2026-05-01' },
    // D : en stock mais retiré à la main il y a 10 jours.
    { id: ID(4), nom: 'D', prix: 5, cout: 2, stock: 8, reserve: 0, track_stock: true, is_active: false, tags: [], categorie_id: 'c1', pack: 1, bundle: false, created_at: '2026-05-01' },
    // Nouveauté de 20 jours.
    { id: ID(5), nom: 'N', prix: 5, cout: 2.5, stock: 1, reserve: 0, track_stock: true, is_active: true, tags: [], categorie_id: 'c1', pack: 1, bundle: false, created_at: j(-20) },
    // Box : hors périmètre stock.
    { id: ID(9), nom: 'Box', prix: 12, cout: 6, stock: 0, reserve: 0, track_stock: true, is_active: true, tags: ['box'], categorie_id: 'c2', pack: 1, bundle: true, created_at: '2026-05-01' },
  ];
  const commandes = [];
  const receptions = [
    { jour: j(-120), lignes: [{ product_id: ID(1), qty: 50 }, { product_id: ID(2), qty: 40 }, { product_id: ID(4), qty: 10 }] },
    { jour: j(-20), lignes: [{ product_id: ID(5), qty: 3 }] },
  ];
  let n = 0;
  for (let i = 120; i >= 1; i--) {
    const lignes = [];
    if (i >= 21 && i % 2 === 0) lignes.push({ product_id: ID(1), qty: 1 });
    if (i % 10 === 0) lignes.push({ product_id: ID(2), qty: 1 });
    if (i === 60) lignes.push({ product_id: ID(4), qty: 2 });
    if (i === 19) lignes.push({ product_id: ID(5), qty: 2 }); // nouveauté : 2 des 3 partent dès le lendemain
    if (lignes.length) commandes.push({ id: 'o' + (n++), jour: j(-i), lignes, client: 'c' + (i % 5) });
  }
  commandes.push({ id: 'box', jour: j(-30), lignes: [{ product_id: ID(9), qty: 1 }] });
  return {
    aujourdhui: AUJ, produits,
    categories: [{ id: 'c1', slug: 'godis', nom: 'Bonbons' }, { id: 'c2', slug: 'box', nom: 'Box' }],
    commandes, receptions, ajustements: [{ jour: j(-50), product_id: ID(2), delta: -1, reason: 'Inventaire : casse' }],
    compositions: { [ID(9)]: [{ product_id: ID(1), qty: 1 }, { product_id: ID(2), qty: 1 }] },
    enRoute: {}, sources: { [ID(1)]: [{ fournisseur_id: 'f1', cout: 2.5, pack: 4, habituel: true, fois: 3 }] },
    fournisseurs: [{ id: 'f1', nom: 'Magasin 1', delai: 7 }], velocites: {}, alertes: {}, lotsDluo: {},
  };
}

// Journal de publication : posé il y a 30 jours (migration 301), puis le masquage de A et le retrait de D.
const publications = {
  [ID(1)]: [{ jour: pcom.ajouterJours(AUJ, -30), actif: true, masqueRupture: false }, { jour: pcom.ajouterJours(AUJ, -20), actif: false, masqueRupture: true }],
  [ID(2)]: [{ jour: pcom.ajouterJours(AUJ, -30), actif: true, masqueRupture: false }],
  [ID(4)]: [{ jour: pcom.ajouterJours(AUJ, -30), actif: true, masqueRupture: false }, { jour: pcom.ajouterJours(AUJ, -10), actif: false, masqueRupture: false }],
};
const lots = {
  [ID(1)]: [{ ref: 'REC-T1#1', jour: pcom.ajouterJours(AUJ, -120), quantite: 50 }],
  [ID(5)]: [{ ref: 'REC-T2#1', jour: pcom.ajouterJours(AUJ, -20), quantite: 3 }],
};

test('mouvements par produit : même rejeu que PIE (ventes 90 j et dernière vente identiques)', () => {
  const d = catalogue();
  const res = ana.analyser(d, pcom.reglagesPie({}));
  const mvt = cal.mouvementsParProduit(d);
  const depuis = pcom.ajouterJours(AUJ, -89);
  for (const a of res.produits) {
    const v = mvt[a.id]?.ventes || {};
    const u90 = Object.entries(v).filter(([jr]) => jr >= depuis).reduce((s, [, q]) => s + q, 0);
    assert.equal(u90, a.unites_90j, 'unités 90 j de ' + a.nom);
    const jours = Object.keys(v).filter(jr => v[jr] > 0).sort();
    assert.equal(jours[jours.length - 1] || null, a.derniere_vente, 'dernière vente de ' + a.nom);
  }
  // La box est développée en sachets : sa vente compte pour A et B.
  assert.equal(mvt[ID(1)].ventes[pcom.ajouterJours(AUJ, -30)], 2);
  assert.equal(mvt[ID(9)], undefined);
});

test('disponibilité : masqué = rupture, retiré à la main = non listé, inconnu avant le journal, demande censurée', () => {
  const d = catalogue();
  const r = cal.calculerDisponibilite(d, publications, lots);
  const iv = (id) => r.intervalles.filter(i => i.product_id === id);
  const j = (n) => pcom.ajouterJours(AUJ, n);
  // A : épuisé, masqué : la fin est en rupture, la demande censurée.
  assert.equal(iv(ID(1)).at(-1).etat, 'out_of_stock');
  assert.equal(r.resumes[ID(1)].censure, true);
  // B : jours sans vente avant le journal → inconnus ; après → disponibles.
  assert.ok(iv(ID(2)).some(i => i.etat === 'unknown' && i.fin < j(-30)));
  assert.ok(!iv(ID(2)).some(i => i.etat === 'unknown' && i.fin >= j(-30)));
  assert.equal(iv(ID(2)).at(-1).etat, 'available');
  // D : retiré à la main avec du stock : non listé, pas une rupture.
  assert.equal(iv(ID(4)).at(-1).etat, 'not_listed');
  assert.equal(r.resumes[ID(4)].etatActuel, 'not_listed');
  // Intervalles contigus, sans chevauchement.
  for (const id of [ID(1), ID(2), ID(4)]) {
    const l = iv(id);
    for (let k = 1; k < l.length; k++) assert.equal(pcom.ajouterJours(l[k - 1].fin, 1), l[k].debut);
  }
  // Box hors périmètre.
  assert.equal(iv(ID(9)).length, 0);
  // Écoulement : le lot de A est vendu en entier ; la nouveauté, 2 sur 3 dès le lendemain.
  const ea = r.ecoulements.find(e => e.product_id === ID(1));
  assert.equal(ea.vendu, 50);
  assert.ok(ea.jalons.find(x => x.pct === 100).jour);
  const en = r.ecoulements.find(e => e.product_id === ID(5));
  assert.equal(en.vendu, 2);
  assert.equal(en.jalons.find(x => x.pct === 50).jour, j(-19));
});

test('scénarios : 5 horizons par produit, prudent ≤ central ≤ optimiste, confiance basse si censurée', () => {
  const d = catalogue();
  const r = pcom.reglagesPie({});
  const res = ana.analyser(d, r);
  const dispo = cal.calculerDisponibilite(d, publications, lots);
  const l = cal.calculerScenarios(res, d, r, dispo.resumes);
  assert.equal(l.length, res.produits.length * 5);
  for (const x of l) {
    assert.ok(x.prudent <= x.central && x.central <= x.optimiste, JSON.stringify(x));
    assert.ok(x.facteur_saison >= 0.5 && x.facteur_saison <= 2);
  }
  assert.ok(l.filter(x => x.product_id === ID(1)).every(x => x.confiance === 'basse' && x.censure));
  assert.equal(cal.lundi('2026-12-06'), '2026-11-30');
  assert.equal(cal.lundi('2026-11-30'), '2026-11-30');
  const vs = cal.ventesSemaine(cal.mouvementsParProduit(d), '2026-11-23');
  assert.equal(vs[ID(2)], 1); // une vente tous les 10 jours : le 26/11
});

test('achats : enveloppes, proposition sous budget, aucun état de commande automatique', () => {
  assert.equal(cand.enveloppeDe({ unites_90j: 10, cree_le: '2026-11-20' }, AUJ), 'tests', 'nouveauté');
  assert.equal(cand.enveloppeDe({ unites_90j: 2, cree_le: '2026-01-01' }, AUJ), 'tests');
  assert.equal(cand.enveloppeDe({ unites_90j: 6, cree_le: '2026-01-01' }, AUJ), 'reassort');
  assert.equal(cand.enveloppeDe({ unites_90j: 4, cree_le: null }, AUJ), 'croissance');
  const d = catalogue();
  const res = ana.analyser(d, pcom.reglagesPie({}), { budget: null });
  const c = cand.candidatsSupply(res.produits, res.aujourdhui);
  assert.ok(c.length >= 1);
  const p = bud.proposer(c, 40, bud.REPARTITION_DEFAUT, 0);
  assert.ok(p.depense <= 40 + 1e-9);
  assert.equal(bud.proposer(c, null, bud.REPARTITION_DEFAUT, 0).statut, 'budget_inconnu');
  assert.equal(bud.proposer(c, 40, bud.REPARTITION_DEFAUT, 575).statut, 'attendre', 'sous le minimum de tournée');
  assert.equal(cand.transitionAutorisee('proposee', 'commandee_manuellement'), false, 'pas de commande sans validation');
  assert.equal(cand.transitionAutorisee('proposee', 'validee_titulaire'), true);
  assert.equal(cand.transitionAutorisee('validee_titulaire', 'commandee_manuellement'), true);
  assert.equal(cand.transitionAutorisee('budget_inconnu', 'validee_titulaire'), false);
  assert.equal(cand.transitionAutorisee('commandee_manuellement', 'abandonnee'), false);
  assert.equal(cand.transitionAutorisee('proposee', 'commande_fournisseur'), false);
});

test('S01 en euros : capital par âge, dormant, péremption de PIE chiffrée, lancement épuisé', () => {
  const val = S('stock/valeur.ts');
  const per = (restants, risque) => ({ restants, premiereDluo: restants[0]?.best_before || null, unitesARisque: risque, dureeVieJours: null });
  const produits = [
    { id: 'p1', nom: 'Kaviar', disponible: 10, cout_achat: 2, jours_depuis_vente: 1, derniere_vente: '2026-12-05', masque: false, peremption: per([{ quantite: 10, best_before: '2027-06-01' }], 0) },
    { id: 'p2', nom: 'Dormant', disponible: 5, cout_achat: 3, jours_depuis_vente: 75, derniere_vente: '2026-09-22', masque: false, peremption: per([{ quantite: 5, best_before: '2026-12-20' }], 4) },
    { id: 'p3', nom: 'Sans coût', disponible: 4, cout_achat: null, jours_depuis_vente: null, derniere_vente: null, masque: true, peremption: per([], 0) },
  ];
  const ec = [
    { product_id: 'p1', lot: 'R1#1', recu: '2026-11-01', quantite: 12, vendu: 12, censure: true, tauxBorneBasseJour: 6, jalons: [{ pct: 100, jour: '2026-11-03', joursExposes: 2 }] },
    { product_id: 'p1', lot: 'R2#1', recu: '2026-11-26', quantite: 8, vendu: 0, censure: false, tauxBorneBasseJour: null, jalons: [] },
    { product_id: 'p1', lot: 'R3#1', recu: '2026-12-04', quantite: 4, vendu: 2, censure: false, tauxBorneBasseJour: null, jalons: [] },
    { product_id: 'p2', lot: 'R0#1', recu: '2026-05-01', quantite: 20, vendu: 15, censure: false, tauxBorneBasseJour: null, jalons: [{ pct: 50, jour: '2026-06-01', joursExposes: 30 }] },
  ];
  const c = val.capitalParAge(produits, ec, AUJ);
  // p1 : 10 unités portées par les lots les plus récents (4 du 4/12, 6 du 26/11) ; p2 : 5 unités du 1/5 (219 jours).
  assert.deepEqual(c.tranches['0_30'], { minor: 2000, unites: 10, unitesSansCout: 0 });
  assert.deepEqual(c.tranches.plus_180, { minor: 1500, unites: 5, unitesSansCout: 0 });
  assert.deepEqual(c.tranches.age_inconnu, { minor: 0, unites: 4, unitesSansCout: 4 }, 'sans coût : compté à part, jamais 0 €');
  assert.deepEqual(c.total, { minor: 3500, unites: 19, unitesSansCout: 4 });
  const d = val.stockDormant(produits, 60);
  assert.deepEqual(d.liste.map(x => [x.id, x.minor]), [['p2', 1500], ['p3', null]], 'jamais vendu, âge inconnu : dormant');
  const ages = val.agePlusAncien(produits, ec, AUJ);
  assert.deepEqual([ages.get('p1'), ages.get('p2'), ages.get('p3')], [10, 219, null]);
  assert.deepEqual(val.stockDormant(produits, 60, new Map([['p3', 10]])).liste.map(x => x.id), ['p2'], 'jamais vendu mais reçu il y a 10 jours : pas dormant');
  const r = val.risquePeremption(produits);
  assert.deepEqual([r.total.minor, r.total.unites, r.liste[0].premiereDluo], [1200, 4, '2026-12-20']);
  assert.equal(r.couvertureDluo, 15 / 19, 'DLUO connue pour 15 unités sur 19 : le reste est inconnu, pas sans risque');
  const l = val.lancementsEpuises(ec, 14);
  assert.deepEqual(l, [{ product_id: 'p1', lot: 'R1#1', recu: '2026-11-01', quantite: 12, epuiseLe: '2026-11-03', joursExposes: 2, plancherJour: 6 }]);
  assert.deepEqual(val.lancementsEpuises(ec, 14, '2026-11-15'), [], 'lancement plus ancien que la fenêtre : ignoré');
});

test('§ 5 (7/12) : un lancement vite épuisé est une opportunité, même avec peu de ventes historiques', () => {
  const a = (id, extra = {}) => ({ id, pack: 6, cout_achat: 2, marge_unit: 1.5, prevision: { moyenne_horizon: 0.8, vmr: 1 }, position: 0,
    quantite: { finale: 0 }, unites_90j: 2, cree_le: '2026-11-20', ...extra });
  const l = cand.lancementsDuFait({ produits: [
    { product_id: 'k1', quantite: 10, joursExposes: 3, plancherJour: 3.33 },
    { product_id: 'k2', quantite: 12, joursExposes: 2, plancherJour: 6 },
    { product_id: 'x', quantite: 0 }, null, 'texte',
  ] });
  assert.deepEqual(Array.from(l.keys()), ['k1', 'k2'], 'entrées invalides ignorées');
  const c = cand.candidatsSupply([a('k1'), a('k2', { position: 4 }), a('n1'), a('n2', { quantite: { finale: 6 } })], AUJ, undefined, l);
  const k1 = c.find(x => x.id === 'k1');
  assert.equal(k1.enveloppe, 'croissance', 'opportunité, pas test, malgré 2 ventes en 90 j et un produit de 17 jours');
  assert.equal(k1.opportunite, 'lancement_epuise');
  assert.equal(k1.qteMax, 12, 'au moins le premier lot (10), au conditionnement de 6 près');
  assert.equal(k1.moyenne, 10, 'demande plancher = le premier lot, pas la moyenne de 90 jours');
  assert.equal(c.find(x => x.id === 'k2'), undefined, 'encore en stock et PIE ne recommande rien : pas candidat');
  assert.equal(c.find(x => x.id === 'n1'), undefined, 'produit ordinaire sans recommandation PIE : inchangé');
  assert.equal(c.find(x => x.id === 'n2').enveloppe, 'tests', 'nouveauté ordinaire : toujours en tests');
  assert.deepEqual(cand.lancementsDuFait(null), new Map());
  const p = bud.proposer(c, 100, bud.REPARTITION_DEFAUT, 0);
  assert.ok(p.choix.some(x => x.id === 'k1' && x.enveloppe === 'croissance'), 'retenu dans l’enveloppe croissance');
});

test('revue Growth L4 : un lancement de saison passée n’est plus reproposé ; en saison, il l’est avec sa saison', () => {
  const val = S('stock/valeur.ts');
  const ev = [
    { code: 'jul', nom: 'Noël suédois', debut: '2026-12-01', pic: '2026-12-24', tags: ['noel'] },
    { code: 'jul', nom: 'Noël suédois', debut: '2027-12-01', pic: '2027-12-24', tags: ['noel'] },
    { code: 'midsommar', nom: 'Midsommar', debut: '2027-06-12', pic: '2027-06-25', tags: ['midsommar'] },
  ];
  assert.deepEqual(val.saisonDe(['noel'], ev, '2026-12-07'), { code: 'jul', nom: 'Noël suédois', pic: '2026-12-24', passee: false }, 'en saison');
  assert.deepEqual(val.saisonDe(['NOEL', 'x'], ev, '2027-01-10'), { code: 'jul', nom: 'Noël suédois', pic: '2026-12-24', passee: true }, 'saison passée depuis moins de 120 jours');
  assert.equal(val.saisonDe(['noel'], ev, '2027-05-10').pic, '2027-12-24', 'loin de toute saison : la prochaine');
  assert.equal(val.saisonDe(['kaviar'], ev, '2026-12-07'), null, 'produit ordinaire');
  assert.equal(val.saisonDe([], ev, '2026-12-07'), null);

  const a = (id) => ({ id, pack: 6, cout_achat: 2, marge_unit: 1.5, prevision: { moyenne_horizon: 0.8, vmr: 1 }, position: 0,
    quantite: { finale: 0 }, unites_90j: 2, cree_le: '2026-11-20' });
  const l = cand.lancementsDuFait({ produits: [
    { product_id: 'julmust', quantite: 24, joursExposes: 5, plancherJour: 4.8, saison: { code: 'jul', nom: 'Noël suédois', pic: '2026-12-24', passee: true } },
    { product_id: 'pepparkakor', quantite: 12, joursExposes: 4, plancherJour: 3, saison: { code: 'jul', nom: 'Noël suédois', pic: '2026-12-24', passee: false } },
    { product_id: 'kaviar', quantite: 10, joursExposes: 3, plancherJour: 3.33, saison: null },
  ] });
  assert.equal(l.get('julmust').saison.passee, true);
  const c = cand.candidatsSupply([a('julmust'), a('pepparkakor'), a('kaviar')], '2027-01-05', undefined, l);
  assert.equal(c.find(x => x.id === 'julmust'), undefined, 'Noël passé : pas de réassort forcé (PIE ne recommande rien)');
  assert.equal(c.find(x => x.id === 'pepparkakor').saison, 'Noël suédois', 'en saison : opportunité, saison dite au titulaire');
  assert.equal(c.find(x => x.id === 'kaviar').opportunite, 'lancement_epuise');
  assert.equal(c.find(x => x.id === 'kaviar').saison, undefined);
});

test('contre-audit Growth (6/12) : réassort sur 3 jours de vente, budget jamais dépassé au centime, semaines exposées', () => {
  // 7 : une seule commande de 6 unités (1 jour de vente) n'est pas une demande prouvée.
  assert.equal(cand.enveloppeDe({ unites_90j: 6, cree_le: '2026-01-01' }, AUJ, 1), 'croissance');
  assert.equal(cand.enveloppeDe({ unites_90j: 6, cree_le: '2026-01-01' }, AUJ, 3), 'reassort');
  const d = catalogue();
  const jv = cal.joursDeVente90(cal.mouvementsParProduit(d), AUJ);
  assert.ok(jv[ID(2)] >= 3, 'B : une vente tous les 10 jours');
  // 2 : des budgets aux centimes impairs ne lèvent jamais d'erreur et ne sont jamais dépassés.
  const res = ana.analyser(d, pcom.reglagesPie({}), { budget: null });
  const c = cand.candidatsSupply(res.produits, res.aujourdhui, jv).map(x => ({ ...x, qteMax: 50 }));
  for (const b of [0.01, 0.07, 9.99, 33.33, 57.01, 100.03, 575.17, 1234.57]) {
    for (const rep of [bud.REPARTITION_DEFAUT, { reassort: 1 / 3, croissance: 1 / 3, tests: 1 / 3 }]) {
      const p = bud.proposer(c, b, rep, 0);
      assert.ok(p.depense <= b + 1e-9, `${b} : ${p.depense}`);
      const somme = Object.values(p.enveloppes).reduce((s, e) => s + e.depense, 0);
      assert.ok(somme <= b + 1e-9);
    }
  }
  // 1 : 0 à 6 jours exposés sur 90 → 0 semaine → confiance basse, jamais le total de semaines PIE.
  const r = pcom.reglagesPie({});
  const resumes = { [ID(2)]: { joursExposes90: 5, joursRupture90: 85, censure: false } };
  const sc = cal.calculerScenarios(ana.analyser(d, r), d, r, resumes).filter(x => x.product_id === ID(2));
  assert.ok(sc.length && sc.every(x => x.confiance === 'basse'), JSON.stringify(sc[0]));
});

test('saisies du titulaire : relevé daté, vieillissement A → B → D, liste fermée de réglages', () => {
  const ok = par.validerParametre('tresorerie.banque_releve', { eur: 1052.49, au: '2026-12-05' }, AUJ);
  assert.deepEqual(ok, { ok: true, valeur: { minor: 105249, au: '2026-12-05', saisi_le: AUJ } });
  assert.equal(par.validerParametre('tresorerie.banque_releve', { eur: 10, au: '2026-12-07' }, AUJ).ok, false, 'date future');
  assert.equal(par.validerParametre('tresorerie.dettes_fournisseurs', { eur: -5, au: AUJ }, AUJ).ok, false);
  assert.equal(par.validerParametre('achats.repartition', { reassort: 0.7, croissance: 0.2, tests: 0.1 }, AUJ).ok, true);
  assert.equal(par.validerParametre('achats.repartition', { reassort: 0.7, croissance: 0.3, tests: 0.1 }, AUJ).ok, false);
  assert.equal(par.validerParametre('autonomie.defaut', 'N2', AUJ).ok, false, 'l’autonomie ne se change pas par cette route');
  assert.equal(par.validerParametre('stripe.ecarts_expliques', { 'SD-0099': 'frais de port offerts' }, AUJ).ok, true);
  const v = (au) => tre.valeurSaisie({ minor: 1000, au }, 'releve_banque', AUJ);
  assert.equal(v('2026-12-05').fiabilite, 'A');
  assert.equal(v('2026-12-01').fiabilite, 'B');
  assert.deepEqual([v('2026-11-20').statut, v('2026-11-20').fiabilite], ['estime', 'D']);
  assert.equal(v('2026-12-08').statut, 'manquant');
  assert.equal(tre.valeurSaisie(null, 'releve_banque', AUJ).statut, 'manquant');
  assert.equal(tre.valeurSaisie({ minor: 10.5, au: AUJ }, 'x', AUJ).statut, 'manquant', 'centimes entiers seulement');
});

test('faits-mesures : compte sans montant (jamais 0 €), manquant sans valeur', () => {
  const m = db.mesure('stock', 'stock.dormants_60j', 7, 'S02', 'B', {}, AUJ);
  const [l] = db.lignesFaits('sc', [m], new Date('2026-12-06T06:00:00Z'));
  assert.equal(l.montant_minor, null);
  assert.equal(l.quantite, 7);
  assert.equal(l.statut, 'reel');
  const [x] = db.lignesFaits('sc', [{ domaine: 'tresorerie', cle: 'tresorerie.disponible_prudent', valeur: { statut: 'manquant', fiabilite: 'M', minor: null, source: 'S07' }, quantite: 3 }], new Date());
  assert.deepEqual([x.montant_minor, x.quantite, x.fiabilite], [null, null, 'M']);
});

test('assistant d’achat : file hors connexion idempotente, saisies conformes aux contraintes', () => {
  const cle = fil.nouvelleCle(n => new Uint8Array(Array.from({ length: n }, (_, i) => i * 7)));
  assert.match(cle, /^[A-Za-z0-9]{20}$/);
  const s1 = { cleClient: 'cle-0001-abcd', type: 'prix', ean: '7310350118250', productId: null, valeur: 27.9, unite: 'sek', saisieLe: '2026-12-06T10:00:00Z' };
  const s2 = { ...s1, cleClient: 'cle-0002-abcd' };
  let f = fil.ajouter(fil.ajouter(fil.ajouter([], s1), s1), s2);
  assert.equal(f.length, 2);
  f = fil.retirerConfirmees(f, ['cle-0001-abcd']);
  assert.deepEqual(f.map(x => x.cleClient), ['cle-0002-abcd'], 'une saisie non confirmée reste dans le téléphone');
  assert.deepEqual(fil.lireFile('{pas du json'), []);
  assert.equal(jet.validerSaisie({ ...s1, unite: 'litres' }).ok, false, 'unité hors contrainte');
  assert.equal(jet.validerSaisie({ ...s1, productId: 'abc' }).ok, false, 'produit hors uuid');
  assert.equal(jet.validerSaisie({ ...s1, productId: ID(1) }).ok, true);
  for (const [type, unite] of Object.entries(fil.UNITE_PAR_TYPE)) {
    // Une substitution porte le produit prévu en plus de l'EAN du remplaçant (313).
    assert.equal(jet.validerSaisie({ ...s1, type, unite, productId: type === 'substitution' ? ID(1) : null }).ok, true, type);
  }
});

test('registre : chaque tâche déclarée a sa fonction, au type Tache de Growth', () => {
  const stripeFactice = { getStripe: () => ({}) };
  // './supabase' : system-events.ts importe le client en relatif ; sans cette doublure, le test exigeait les variables Supabase (contre-revue Growth du 7/12).
  const idx = chargerTs('src/lib/supply/taches/index.ts', { ...doublures, './supabase': doublures['@/lib/supabase'], '@/lib/stripe': stripeFactice });
  assert.deepEqual(idx.verifierRegistre(), []);
  for (const f of Object.values(idx.TACHES_SUPPLY_EXEC)) assert.equal(typeof f, 'function');
  assert.ok(idx.TACHES_SUPPLY_EXEC['supply.prix_fournisseurs'], 'S04 branché');
  const orch = S('interfaces/orchestrateur.ts');
  assert.deepEqual(orch.validerTaches(), []);
  assert.equal(orch.TACHES_SUPPLY.length, Object.keys(idx.TACHES_SUPPLY_EXEC).length);
});

test('S04 prix fournisseurs : tickets validés en kr, relevés de l’assistant, une ligne par clé', () => {
  const p = S('fournisseurs/prix.ts');
  const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
  const tickets = [
    { id: 't1', store: 'Gekås', purchased_at: '2026-11-01', currency: 'SEK', exchange_rate: 1 / 10.8, status: 'validated', lines: [
      { product_id: A, qty: 2, unit_sek: 20 }, { product_id: A, qty: 1, unit_sek: 26 }, // même produit deux fois : moyenne pondérée
      { product_id: B, qty: 1, unit_sek: 30, ignored: true }, { product_id: null, qty: 1, unit_sek: 10 }, { product_id: B, qty: 1, unit_sek: 0 },
    ] },
    { id: 't2', store: 'Willys', purchased_at: '2026-11-05', currency: 'SEK', exchange_rate: '0.0909', status: 'draft', lines: [{ product_id: B, qty: 1, unit_sek: 15 }] },
    { id: 't3', store: null, purchased_at: '2026-11-06', currency: 'SEK', exchange_rate: 12, status: 'validated', lines: JSON.stringify([{ product_id: B, qty: 3, unit_sek: 15.5 }]) },
    { id: 't4', store: 'X', purchased_at: '2026-11-07', currency: 'EUR', exchange_rate: 1, status: 'validated', lines: [{ product_id: B, qty: 1, unit_sek: 2 }] },
  ];
  const saisies = [
    { cle_client: 'abcdefgh12', type: 'prix', product_id: B, valeur: '16.9', unite: 'sek', saisie_le: '2026-12-01T22:30:00Z' },
    { cle_client: 'abcdefgh13', type: 'nouveaute', product_id: null, valeur: 30, unite: 'sek', saisie_le: '2026-12-01T10:00:00Z' },
    { cle_client: 'abcdefgh14', type: 'prix', product_id: B, valeur: 0, unite: 'sek', saisie_le: '2026-12-01T10:00:00Z' },
  ];
  const l = p.lignesPrixFournisseurs(tickets, saisies, pcom.jourDe);
  assert.equal(l.length, 3);
  const t1 = l.find(x => x.source_ref === 't1');
  assert.equal(t1.prix_sek, 22); // (2×20 + 26) / 3
  assert.equal(t1.change_estime, 10.8);
  assert.equal(t1.change_realise, null);
  const t3 = l.find(x => x.source_ref === 't3');
  assert.equal(t3.magasin, 'non précisé');
  assert.equal(t3.change_estime, 10.8, 'taux aberrant (12 € par kr) → règle 10,80');
  const a = l.find(x => x.source === 'assistant');
  assert.equal(a.prix_sek, 16.9);
  assert.equal(a.releve_le, '2026-12-01');
  const comp = p.comparer(p.relevesDeLignes(l));
  const cb = comp.find(c => c.productId === B);
  // Même « magasin » (non précisé) : le relevé le plus récent fait foi.
  assert.equal(cb.dernierPrixSek, 16.9);
  assert.equal(cb.meilleurPrixSek, 16.9);
  assert.equal(cb.releves, 2);
  assert.ok(Math.abs(cb.variation - (16.9 - 15.5) / 15.5) < 1e-9);
  for (const c of S('depenses/depenses.ts').CATEGORIES_DEPENSE) assert.match(c, /^[a-z_]{3,40}$/);
});

test('S07 trésorerie (contre-audit 6/12) : URSSAF comptée une seule fois, creux en fin de journée, ventes prévues avec leurs coûts', () => {
  const tr = S('tresorerie/tresorerie.ts');
  // Cas reproduit par Conversion : banque 1 000 €, commande de 1 000 € le 1/11, taux 12,4 %, aujourd'hui 6/12.
  const prov = tr.provisionUrssaf([{ mois: '2026-11', caMinor: 100000 }, { mois: '2026-12', caMinor: 0 }], 0.124, []).filter(p => p.echeance >= '2026-12-06');
  const provTotal = prov.reduce((s, p) => s + p.resteMinor, 0);
  assert.equal(provTotal, 12400);
  const dispo = 100000 - provTotal;
  const { flux } = tr.fluxProjection({ auj: '2026-12-06', horizonJours: 90, provisions: prov, caJourMinor: 0, commandesWebJour: 0,
    tauxFrais: 0, delaiVersementJours: 3, tauxCotisations: 0.124, ratioCout: null, coutEnvoiCommandeMinor: null });
  const p = Object.fromEntries(tr.projeter(dispo + provTotal, '2026-12-06', flux).map(x => [x.horizon, x]));
  assert.equal(p[7].soldeProbableMinor, 100000, 'avant l’échéance, l’argent est encore là');
  assert.equal(p[30].soldeProbableMinor, 87600, 'J+30 = 876 € (et non 752 €)');
  assert.equal(p[90].soldeCertainMinor, 87600);
  assert.equal(p[90].creuxCertainMinor, 87600);
  assert.equal(p[90].creuxCertainLe, '2026-12-31');
  // Paiement déjà fait : plus rien de dû.
  assert.equal(tr.provisionUrssaf([{ mois: '2026-11', caMinor: 100000 }], 0.124, [{ mois: '2026-11', minor: 12400 }])[0].resteMinor, 0);

  // Creux en fin de journée : une entrée et une sortie du même jour se compensent.
  const memeJour = tr.projeter(1000, '2026-12-06', [
    { date: '2026-12-07', minor: -800, certitude: 'probable', libelle: 'a', source: 't' },
    { date: '2026-12-07', minor: 900, certitude: 'probable', libelle: 'b', source: 't' },
  ], [7])[0];
  assert.equal(memeJour.creuxMinor, 1000);

  // Ventes prévues : cotisations du mois de vente au dernier jour du mois suivant, envoi et réachat hebdomadaires.
  const v = tr.fluxProjection({ auj: '2026-12-06', horizonJours: 90, provisions: [], caJourMinor: 10000, commandesWebJour: 2,
    tauxFrais: 0.025, delaiVersementJours: 3, tauxCotisations: 0.124, ratioCout: 0.5, coutEnvoiCommandeMinor: 492 });
  const urssafDec = v.flux.find(f => f.libelle === 'URSSAF sur ventes prévues 2026-12');
  assert.equal(urssafDec.date, '2027-01-31');
  assert.equal(urssafDec.minor, -Math.round(25 * 10000 * 0.124));
  assert.equal(v.flux.filter(f => f.libelle.startsWith('étiquettes')).length, 12);
  assert.equal(v.flux.find(f => f.libelle.startsWith('étiquettes')).minor, -6888);
  assert.deepEqual(v.limites, []);
  const sans = tr.fluxProjection({ auj: '2026-12-06', horizonJours: 30, provisions: [], caJourMinor: 10000, commandesWebJour: 2,
    tauxFrais: 0, delaiVersementJours: 3, tauxCotisations: 0.124, ratioCout: null, coutEnvoiCommandeMinor: null });
  assert.equal(sans.limites.length, 2, 'réachat et envoi signalés comme non déduits, jamais 0 en silence');

  // Base prudente : un mois de fête n'est pas prolongé.
  assert.deepEqual(tr.caJourPrudent(280000, 450000, 90), { caJourMinor: 5000, base: '90j' });
  assert.deepEqual(tr.caJourPrudent(28000, 450000, 90), { caJourMinor: 1000, base: '28j' });

  // Commande payée puis annulée : à vérifier, jamais « test ».
  const st = S('finance/stripe.ts');
  const c = st.classerStripe([{ id: 'ch_1', date: '2026-12-05', type: 'encaissement', devise: 'EUR', montant: 25, frais: 0.5, commande: 'SD-0357' }], [], [], new Set(['SD-0357']));
  assert.equal(c[0].categorie, 'a_verifier');
  assert.equal(st.classerStripe([{ id: 'ch_2', date: '2026-12-05', type: 'encaissement', devise: 'EUR', montant: 25, frais: 0.5, commande: 'SD-0001' }], [], [])[0].categorie, 'test');

  // Réglages ajoutés : envoi par commande, paiements URSSAF saisis.
  const par = S('parametres.ts');
  assert.deepEqual(par.validerParametre('tresorerie.cout_envoi_commande_eur', 4.92, '2026-12-06'), { ok: true, valeur: 4.92 });
  assert.equal(par.validerParametre('tresorerie.cout_envoi_commande_eur', 4.925, '2026-12-06').ok, false);
  assert.deepEqual(par.validerParametre('cotisations.urssaf_payees', { '2026-11': 123.45 }, '2026-12-06'), { ok: true, valeur: { '2026-11': 123.45 } });
  assert.equal(par.validerParametre('cotisations.urssaf_payees', { '2027-01': 10 }, '2026-12-06').ok, false);
});

test('S11 dépenses : saisie validée au centime, référence stable, refus explicites', () => {
  const dep = S('depenses/depenses.ts');
  const ok = dep.validerDepense({ fournisseur: 'Vercel Inc.', categorie: 'hebergement_domaine', le: '2026-12-01', eur: '20,00', paye_par: 'personnel' }, '2026-12-06');
  assert.equal(ok.ok, true);
  assert.equal(ok.ligne.montant_minor, 2000);
  assert.equal(ok.refFournie, false);
  assert.equal(ok.ligne.ref, 'DEP-2026-12-01-vercel-inc-2000');
  const meme = dep.validerDepense({ fournisseur: 'Vercel  inc', categorie: 'hebergement_domaine', le: '2026-12-01', eur: 20, paye_par: 'personnel' }, '2026-12-06');
  assert.equal(meme.ligne.ref, ok.ligne.ref, 'même saisie → même référence (doublon refusé par la base)');
  const refus = (x) => dep.validerDepense({ fournisseur: 'Gekås', categorie: 'transport_entrant', le: '2026-12-01', eur: 10, paye_par: 'entreprise', ...x }, '2026-12-06');
  assert.equal(refus({ le: '2026-12-07' }).ok, false);
  assert.equal(refus({ le: '2026-02-30' }).ok, false);
  assert.equal(refus({ eur: 0 }).ok, false);
  assert.equal(refus({ eur: '10.005' }).ok, false);
  assert.equal(refus({ categorie: 'divers' }).ok, false);
  assert.equal(refus({ paye_par: 'banque' }).ok, false);
  assert.equal(refus({ ref: 'a b' }).ok, false);
  const avecRef = refus({ ref: 'FAC-2026/12' });
  assert.equal(avecRef.ok, true);
  assert.equal(avecRef.refFournie, true);
  // Abonnement détecté à partir de deux échéances mensuelles, hausse ≥ 10 % signalée.
  const ds = [
    { ref: 'a', fournisseur: 'Anthropic', categorie: 'outils_ia', date: '2026-10-01', minor: 500, payePar: 'personnel', source: 's' },
    { ref: 'b', fournisseur: 'Anthropic', categorie: 'outils_ia', date: '2026-11-01', minor: 600, payePar: 'personnel', source: 's' },
  ];
  assert.equal(dep.abonnements(ds)[0].periodicite, 'mensuel');
  assert.equal(dep.hausses(ds).length, 1);
});
