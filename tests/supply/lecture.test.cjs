const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* Lectures Supply partagées par les routes et le serveur MCP
   (src/lib/supply/lecture.ts). Données FICTIVES, base simulée. Règles :
   lecture seule, manquant jamais 0, fait périmé écarté, erreurs d'entrée
   (400) et de lecture (500) distinguées, comportement des routes gardé. */

const RACINE = path.join(__dirname, '../..');
const lire = (f) => fs.readFileSync(path.join(RACINE, f), 'utf8');

// Base simulée : chaîne de requête Supabase minimale, appels journalisés.
function fausseBase(tables, erreurs = {}) {
  const appels = [];
  const from = (t) => {
    const q = { mode: 'select', filtres: [], single: false };
    const exec = () => {
      appels.push({ t, mode: q.mode });
      if (erreurs[t]) return { data: null, error: { message: erreurs[t] } };
      const rows = (tables[t] || []).filter(r => q.filtres.every(f => f(r)));
      return { data: q.single ? rows[0] || null : rows, error: null };
    };
    const b = new Proxy({}, {
      get(_, k) {
        if (k === 'then') return (ok, ko) => Promise.resolve().then(exec).then(ok, ko);
        if (k === 'maybeSingle' || k === 'single') return () => { q.single = true; return b; };
        if (['insert', 'update', 'upsert', 'delete', 'rpc'].includes(k)) return () => { q.mode = k; return b; };
        // Un filtre ne s'applique qu'aux lignes qui portent la colonne (fixtures courtes).
        if (k === 'eq') return (c, v) => { q.filtres.push(r => !(c in r) || r[c] === v); return b; };
        if (k === 'in') return (c, vs) => { q.filtres.push(r => !(c in r) || vs.includes(r[c])); return b; };
        return () => b;
      },
    });
    return b;
  };
  return { from, appels };
}

const MAINTENANT = new Date('2026-12-11T07:00:00Z');
const FRAIS = '2026-12-11T05:00:00Z';
const VIEUX = '2026-12-09T05:00:00Z';

function charger({ supply = {}, growth = {}, pub = {}, erreurs = {}, params = {}, produits = [], analyseVue = null } = {}) {
  const s = fausseBase(supply, erreurs), g = fausseBase(growth, erreurs), p = fausseBase(pub, erreurs);
  const doublures = {
    '@/lib/supabase': { supabaseAdmin: { from: p.from } },
    '@/lib/growth/db': { growthDb: () => g, toutLire: async () => [], verifier: (r) => r.data },
    '@/lib/growth/config': { lireReglages: async () => ({}) },
    '@/lib/growth/moteurs/pie/donnees': { chargerDonneesPie: async () => ({ receptions: [], ajustements: [], commandes: [], compositions: [] }) },
    '@/lib/growth/moteurs/pie/analyse': { analyser: (d, r, opts) => { if (analyseVue) analyseVue.push(opts); return { aujourdhui: '2026-12-11', produits }; } },
    './taches/compta': { lireBanque: async () => [] },
    './db': {
      supplyDb: () => s,
      lireParametres: async () => params,
      toutLire: async (fn, nom) => { const r = await fn(0, 999); if (r.error) throw new Error(nom + ' : ' + r.error.message); return r.data; },
    },
  };
  return { l: chargerTs('src/lib/supply/lecture.ts', doublures), s, g, p };
}

const fait = (cle, montant, o = {}) => ({ boutique_id: 'sc', cle, montant_minor: montant, quantite: null, statut: 'reel', fiabilite: 'B', source: 'test', maj_le: FRAIS, ...o });

test('lecture : aucune écriture ni garde dans le module partagé', () => {
  const src = lire('src/lib/supply/lecture.ts');
  assert.doesNotMatch(src, /\.(insert|update|upsert|delete|rpc)\(/, 'lecture seule');
  assert.doesNotMatch(src, /garde\(|requireAuth/, 'l’appelant authentifie');
  assert.doesNotMatch(src, /lignes\s*:\s*banque|banque\.map/, 'aucune ligne bancaire brute rendue');
});

test('lecture : les routes gardent la garde avant toute lecture partagée', () => {
  for (const [f, appel] of [['direction', 'lireDirection('], ['rentabilite', 'lireRentabilite('], ['transport', 'lireTransport('], ['question', 'repondreQuestion('], ['achats', 'lirePropositions('], ['achats', 'simulerAchat(']]) {
    const src = lire(`src/app/api/supply/${f}/route.ts`);
    assert.ok(src.indexOf(appel) > 0, f + ' : ' + appel);
    assert.ok(src.indexOf('garde(req)') < src.indexOf(appel), f + ' : garde avant ' + appel);
  }
});

test('lecture : statut HTTP des erreurs (400 entrée, 500 lecture, autre relancée)', () => {
  const { l } = charger();
  assert.equal(l.statutErreur(new l.ErreurEntree('x')), 400);
  assert.equal(l.statutErreur(new l.ErreurLecture('x')), 500);
  assert.equal(l.statutErreur(new Error('x')), null);
});

test('lireDirection : faits illisibles = erreur ; autre source illisible listée, jamais 0', async () => {
  const ko = charger({ erreurs: { faits: 'panne' } });
  await assert.rejects(ko.l.lireDirection('sc', MAINTENANT), (e) => e instanceof ko.l.ErreurLecture && e.message === 'faits : panne');
  const ok = charger({ supply: { faits: [fait('ventes.ca.mois', 120000, { periode_fin: '2026-12-11' })] }, erreurs: { tresorerie_instantanes: 'panne' } });
  const d = await ok.l.lireDirection('sc', MAINTENANT);
  assert.deepEqual(d.sources_illisibles, ['trésorerie']);
  assert.equal(d.ventes.projection.statut, 'estime');
  assert.ok(ok.s.appels.every(a => a.mode === 'select') && ok.g.appels.every(a => a.mode === 'select'), 'aucune écriture');
});

test('repondreQuestion : question vide refusée, réponse citée sans rien écrire', async () => {
  const { l, s } = charger({ supply: { faits: [{ id: 1, cle: 'tresorerie.disponible_prudent', montant_minor: 50000, quantite: null, statut: 'estime', source: 'S07', maj_le: FRAIS }] } });
  await assert.rejects(l.repondreQuestion('sc', ' a ', MAINTENANT), (e) => e instanceof l.ErreurEntree && e.message === 'question vide');
  const r = await l.repondreQuestion('sc', 'Combien puis-je dépenser ?', MAINTENANT);
  assert.ok(r.intention);
  assert.ok(Array.isArray(r.reponse.faits) && Array.isArray(r.reponse.manquants));
  assert.ok(s.appels.every(a => a.mode === 'select'));
});

test('lirePropositions : limite bornée (entier de 1 à 100), sinon erreur d’entrée', async () => {
  const props = Array.from({ length: 3 }, (_, i) => ({ id: i + 1, boutique_id: 'sc' }));
  const { l } = charger({ supply: { propositions_achat: props, proposition_lignes: [{ proposition_id: 2, product_id: 'p' }] } });
  for (const mauvaise of [0, -1, 101, 2.5, Number.NaN, '20', null]) {
    await assert.rejects(l.lirePropositions('sc', mauvaise), (e) => e instanceof l.ErreurEntree && /limite invalide/.test(e.message), String(mauvaise));
  }
  for (const bonne of [1, 100, undefined]) {
    const r = await l.lirePropositions('sc', bonne);
    assert.equal(r.length, 3);
    assert.deepEqual(r.find(p => p.id === 2).lignes, [{ proposition_id: 2, product_id: 'p' }]);
  }
});

test('simulerAchat : entrées bornées, budget périmé inconnu, filtre fournisseur, aucune écriture', async () => {
  const { l } = charger();
  await assert.rejects(l.simulerAchat('sc', { budget_eur: -1 }, MAINTENANT), (e) => e instanceof l.ErreurEntree && e.message === 'budget invalide');
  await assert.rejects(l.simulerAchat('sc', { budget_eur: 100, minimum_tournee_eur: -5 }, MAINTENANT), (e) => e instanceof l.ErreurEntree && /minimum de tournée/.test(e.message));

  const produit = (id, fournisseur_id, o = {}) => ({ id, nom: 'Produit ' + id, fournisseur_id, pack: 1, cout_achat: 2, marge_unit: 1.5, unites_90j: 12, cree_le: '2026-01-01',
    prevision: { moyenne_horizon: 10, vmr: 1 }, position: 0, quantite: { finale: 10 }, ...o });
  const vus = [];
  const p = charger({ supply: { faits: [fait('achats.budget', 30000, { maj_le: VIEUX })] }, produits: [produit('a', 'F1'), produit('b', 'F2')], analyseVue: vus });
  const perime = await p.l.simulerAchat('sc', {}, MAINTENANT);
  assert.equal(perime.prop.statut, 'budget_inconnu', 'budget de plus de 36 h : inconnu, jamais inventé');
  assert.equal(perime.origine, 'S07 (périmé)');
  assert.equal(perime.prop.budget, null);

  const f = await p.l.simulerAchat('sc', { budget_eur: 1000, minimum_tournee_eur: 0, fournisseur_id: 'F1' }, MAINTENANT);
  assert.equal(vus[vus.length - 1].fournisseur, 'F1', 'coûts et conditionnements du fournisseur demandé');
  assert.deepEqual(f.prop.choix.map(x => x.id), ['a'], 'produit d’un autre fournisseur écarté');
  assert.equal(f.fournisseur, 'F1');
  assert.equal(l.choixLisibles(f)[0].nom, 'Produit a');

  const sous = await p.l.simulerAchat('sc', { budget_eur: 1000 }, MAINTENANT);
  assert.equal(sous.prop.statut, 'attendre', 'sous le minimum de tournée (575 € par défaut)');
  assert.ok(p.s.appels.every(a => a.mode === 'select'), 'le calcul n’écrit rien');
});

test('lireRentabilite : entrées refusées, table absente dite, agrégat sans inventer', async () => {
  const { l } = charger();
  await assert.rejects(l.lireRentabilite('sc', { axe: 'client' }), (e) => e instanceof l.ErreurEntree && e.message === 'axe invalide');
  await assert.rejects(l.lireRentabilite('sc', { du: '11/12/2026' }), (e) => e instanceof l.ErreurEntree && e.message === 'période invalide');
  await assert.rejects(l.lireRentabilite('sc', { canal: 'amazon' }), (e) => e instanceof l.ErreurEntree && e.message === 'canal invalide');
  const absente = charger({ erreurs: { economie_lignes: 'Could not find the table supply.economie_lignes' } });
  assert.deepEqual(await absente.l.lireRentabilite('sc', {}), { disponible: false, note: 'Migration 303 non appliquée' });
  const panne = charger({ erreurs: { economie_lignes: 'délai dépassé' } });
  await assert.rejects(panne.l.lireRentabilite('sc', {}), (e) => e instanceof panne.l.ErreurLecture);
  const ligne = (order_id, contribution_minor, etat) => ({ order_id, ligne: 1, product_id: 'p1', jour: '2026-12-01', canal: 'web', recette_minor: '1000', contribution_minor, etat, postes_manquants: [], categorie_id: null, fournisseur_id: null });
  const ok = charger({ supply: { economie_lignes: [ligne('o1', '300', 'estimee'), ligne('o2', null, 'manquante')] }, pub: { products: [{ id: 'p1', name_fr: 'Produit fictif' }] } });
  const r = await ok.l.lireRentabilite('sc', { axe: 'produit' });
  assert.equal(r.disponible, true);
  assert.equal(r.agregats[0].libelle, 'Produit fictif');
  assert.equal(r.du, null);
});

test('lireTransport : erreur de lecture typée, étiquettes en totaux seulement', async () => {
  const ko = charger({ erreurs: { purchase_orders: 'panne' } });
  // toutLire simulé : l’erreur de la page devient une erreur de lecture.
  await assert.rejects(ko.l.lireTransport('sc', '2026-12-11'), (e) => e instanceof ko.l.ErreurLecture && /panne/.test(e.message));
  const ok = charger();
  const t = await ok.l.lireTransport('sc', '2026-12-11');
  assert.deepEqual(Object.keys(t), ['entrant', 'scenarios', 'sortant']);
  assert.deepEqual(Object.keys(t.sortant), ['mois', 'banque_importee']);
});

test('lireTransport (8/12) : achat en France listé à part, voyage rattaché par les dates d’achat, voyage prévu en attente', async () => {
  const po = (number, o) => ({ number, status: 'received', supplier_id: null, subtotal: 100, shipping: 0, currency: 'SEK', ...o });
  const { l } = charger({
    pub: { purchase_orders: [
      po('PO-T1', { supplier_name: 'Gekås Ullared', supplier_id: 'f-g', payment_date: '2026-11-01', created_at: '2026-11-11T09:00:00Z' }),
      po('PO-T2', { supplier_name: 'Willys Värnamo', payment_date: '2026-11-05', created_at: '2026-11-11T09:05:00Z' }),
      po('PO-T3', { supplier_name: 'Normal Valence', supplier_id: 'f-n', currency: 'EUR', payment_date: '2026-12-05', created_at: '2026-12-05T10:00:00Z' }),
    ] },
    params: { 'transport.voyages': {
      '2026-11-01': { type: 'mixte', transport: 'vehicule', part_pro: 0.5, note: 'Gekås + famille' },
      '2026-12-19': { type: 'professionnel', transport: 'vehicule' },
    } },
  });
  const e = (await l.lireTransport('sc', '2026-12-11')).entrant;
  assert.deepEqual(e.tournees.map(t => t.bons), [['PO-T1', 'PO-T2']], 'Normal Valence hors tournée');
  assert.deepEqual([e.tournees[0].achatDu, e.tournees[0].achatAu], ['2026-11-01', '2026-11-05']);
  assert.deepEqual(e.tournees[0].voyage, { type: 'mixte', transport: 'vehicule', partPro: 0.5, date: '2026-11-01', note: 'Gekås + famille', cout_trajet: 'calculable', rattachement: 'achats' });
  assert.equal(e.voyages_non_classes, 0);
  assert.deepEqual(e.voyages_en_attente, [{ date: '2026-12-19', prevu: true, voyage: { type: 'professionnel', transport: 'vehicule', partPro: null, date: '2026-12-19', note: null, cout_trajet: 'calculable' } }]);
  assert.deepEqual(e.bons_hors_tournee, [{ numero: 'PO-T3', magasin: 'Normal Valence', achete_le: '2026-12-05', devise: 'EUR' }]);
  assert.deepEqual(e.rattachement, { avant_premier_achat_jours: 3, futur_max_jours: 180, passe_sans_bon_jours: 30 });
  assert.doesNotMatch(JSON.stringify(e.bons_hors_tournee), /100|subtotal|montant/, 'bons à part : aucun montant');
});
