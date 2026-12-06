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
    assert.equal(jet.validerSaisie({ ...s1, type, unite }).ok, true, type);
  }
});

test('registre : chaque tâche déclarée a sa fonction, au type Tache de Growth', () => {
  const stripeFactice = { getStripe: () => ({}) };
  const idx = chargerTs('src/lib/supply/taches/index.ts', { ...doublures, '@/lib/stripe': stripeFactice });
  assert.deepEqual(idx.verifierRegistre(), []);
  for (const f of Object.values(idx.TACHES_SUPPLY_EXEC)) assert.equal(typeof f, 'function');
});
