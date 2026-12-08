import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON, balayable } from './magasin-memoire.mjs';

/* Lot 6 : enregistrer une proposition d'achat du moteur Supply. Moteur,
   base et pont factices : on vérifie ce qui serait transmis à
   POST /api/supply/achats, et que rien d'autre n'est écrit. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const actions = charger('src/lib/mcp/actions.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');
const ap = charger('src/lib/mcp/outils/approvisionnement.ts');

const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const GEKAS = '99999999-9999-4999-8999-000000000001';
const { REGLE_VERSION: REGLE } = charger('src/lib/supply/commun.ts');

function requete(lignes) {
  const filtres = [];
  const ch = {
    select: () => ch, order: () => ch, limit: () => ch,
    eq: (k, v) => { filtres.push(r => r[k] === v); return ch; },
    maybeSingle: () => Promise.resolve({ data: lignes().filter(x => filtres.every(f => f(x)))[0] ?? null, error: null }),
    ilike: (k, v) => { const p = String(v).replace(/%$/, '').toLowerCase(); filtres.push(r => String(r[k]).toLowerCase().startsWith(p)); return ch; },
    then: (ok, ko) => Promise.resolve({ data: lignes().filter(x => filtres.every(f => f(x))), error: null }).then(ok, ko),
  };
  return ch;
}

function monde(reglages = {}, { statut = 'proposee', fournisseurs, s07 = { montant_minor: 60000, statut: 'ok', maj_le: new Date().toISOString() } } = {}) {
  const m = magasinMemoire({ reglages }); profils(m);
  const tables = { contacts: fournisseurs || [{ id: GEKAS, company: 'Gekås Ullared', type: 'supplier', is_active: true }, { id: 'x', company: 'Willys', type: 'supplier', is_active: true }] };
  const appels = [];
  const simulations = [];
  ap.dependances.simulerAchat = async (_b, entree) => {
    simulations.push(entree);
    const budget = entree.budget_eur ?? (s07 && s07.statut !== 'manquant' && Date.now() - Date.parse(s07.maj_le) < 36 * 3_600_000 ? s07.montant_minor / 100 : null);
    return { prop: { statut: budget == null ? 'budget_inconnu' : statut, budget, depense: 123.45, choix: [{ id: 'p1', enveloppe: 'reassort', quantite: 6 }, { id: 'p2', enveloppe: 'tests', quantite: 2 }], exclus: [{ id: 'p3' }], enveloppes: {}, motif: 'ok' }, minimum: 575, noms: {} };
  };
  const pont = {
    async appeler(_h, appel) {
      appels.push(appel);
      if (appel.chemin === '/api/supply/achats' && appel.methode === 'POST') return { statut: 201, json: { ok: true, id: 41, statut: 'proposee', choix: [1, 2] } };
      return { statut: 404, json: {} };
    },
  };
  const faits = s07 ? [{ boutique_id: 'sc', cle: 'achats.budget', regle_version: REGLE, ...s07 }] : [];
  const db = { from: (t) => requete(() => tables[t] || []), schema: (s) => ({ from: (t) => requete(() => (s === 'supply' && t === 'faits' ? faits : [])) }) };
  return { m, tables, appels, simulations, db, pont };
}

function acteur(m, niveau, domaines) {
  const p = m.t.profils.get(KIERON);
  return { userId: KIERON, libelle: p.libelle, emailMasque: null, clientId: 'c-k', assistant: 'claude', niveau, domaines: new Set(domaines || p.domaines), outilsInterdits: new Set(), natureJeton: 'acces' };
}
async function appel(w, a, args) {
  const reglages = await w.m.reglages();
  const env = { acteur: a, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: w.m, config: C, reglages, pont: w.pont, maintenant: new Date(), db: w.db } };
  return (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'achats_preparer_proposition', arguments: args } }, env)).result;
}
const confirmer = async (w, d, canal = 'back_office') => actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: d.action_id, empreinte: d.empreinte, par: acteur(w.m, 3), canal, pontPour: () => w.pont, db: w.db });

test('proposition d’achat : aperçu du moteur, une action, enregistrement par la route Supply seulement', async () => {
  const w = monde({ 'execution.active': true });
  const r = await appel(w, acteur(w.m, 3), { budget_eur: 600, magasin: 'Gekås', motif: 'Réassort avant Noël' });
  assert.equal(r.isError, false, r.content[0].text);
  const d = r.structuredContent.donnees;
  assert.equal(d.produits, 2);
  assert.deepEqual(d.par_enveloppe, { reassort: 1, tests: 1 });
  assert.equal(w.appels.length, 0, 'rien n’est écrit à la préparation');
  assert.deepEqual(w.simulations[0], { budget_eur: 600, fournisseur_id: GEKAS });
  assert.equal((await confirmer(w, d, 'conversation')).ok, false, 'conversation non autorisée par défaut');
  const ok = await confirmer(w, d);
  assert.equal(ok.ok, true, ok.raison);
  assert.equal(w.appels.length, 1);
  assert.deepEqual(w.appels[0], { methode: 'POST', chemin: '/api/supply/achats', corps: { budget_eur: 600, fournisseur_id: GEKAS } });
  assert.equal(ok.action.resultat.proposition_id, 41);
});

test('proposition d’achat : « attendre », budget inconnu, magasin introuvable ou ambigu → rien n’est préparé', async () => {
  // Chaque monde remplace le moteur factice partagé : le créer juste avant son cas.
  for (const [creer, args, motif] of [
    [() => monde({}, { statut: 'attendre' }), { budget_eur: 100, motif: 'Essai' }, /attendre/],
    [() => monde({}, { statut: 'budget_inconnu' }), { budget_eur: 100, motif: 'Essai' }, /Budget inconnu/],
    [() => monde(), { budget_eur: 100, magasin: 'Lidl', motif: 'Essai' }, /Aucun fournisseur/],
    [() => monde({}, { fournisseurs: [{ id: 'a', company: 'Gekås A', type: 'supplier', is_active: true }, { id: 'b', company: 'Gekås B', type: 'supplier', is_active: true }] }), { budget_eur: 100, magasin: 'Gekås', motif: 'Essai' }, /Plusieurs/],
  ]) {
    const w = creer();
    const r = await appel(w, acteur(w.m, 3), args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(r.content[0].text, motif);
    assert.equal(w.m.t.actions.size, 0);
  }
});

test('proposition d’achat : idempotente le même jour, 3 par jour au plus, niveau 3 requis, non délégable', async () => {
  const w = monde();
  const a = acteur(w.m, 3);
  const r1 = await appel(w, a, { budget_eur: 600, motif: 'Essai' });
  const r1b = await appel(w, a, { budget_eur: 600, motif: 'Essai' });
  assert.equal(r1b.structuredContent.donnees.action_id, r1.structuredContent.donnees.action_id);
  assert.equal((await appel(w, a, { budget_eur: 700, motif: 'Essai' })).isError, false);
  assert.equal((await appel(w, a, { budget_eur: 800, motif: 'Essai' })).isError, false);
  const r4 = await appel(w, a, { budget_eur: 900, motif: 'Essai' });
  assert.equal(r4.isError, true);
  assert.match(r4.content[0].text, /3 propositions/);
  const bas = await appel(w, acteur(w.m, 2), { budget_eur: 600, motif: 'Essai' });
  assert.equal(bas.isError, true);
  const t = actions.typeAction('achats.proposition');
  assert.equal(t.delegation, undefined);
  // Contre-audit Conversion : le type lui-même exige le niveau 3 (confirmation par un jeton de niveau 2 refusée, rien n'est enregistré).
  const w2 = monde({ 'execution.active': true });
  const d = (await appel(w2, acteur(w2.m, 3), { budget_eur: 600, motif: 'Essai' })).structuredContent.donnees;
  const ko = await actions.confirmerAction({ magasin: w2.m, reglages: await w2.m.reglages(), id: d.action_id, empreinte: d.empreinte, par: acteur(w2.m, 2), canal: 'back_office', pontPour: () => w2.pont, db: w2.db });
  assert.equal(ko.ok, false);
  assert.match(ko.raison, /Niveau 3 requis/);
  assert.equal(w2.appels.filter(x => x.methode === 'POST').length, 0);
});

const SANS_FINANCE = ['achats', 'stocks', 'commandes'];

test('proposition d’achat sans la portée finance (A2) : budget saisi refusé ; sans budget, S07 ; ni budget, ni dépense, ni minimum, nulle part', async () => {
  let w = monde();
  let r = await appel(w, acteur(w.m, 3, SANS_FINANCE), { budget_eur: 600, motif: 'Essai' });
  assert.equal(r.isError, true); assert.match(r.content[0].text, /réservé à la portée finance/);
  assert.equal(w.simulations.length, 0); assert.equal(w.m.t.actions.size, 0);
  w = monde({ 'execution.active': true });
  r = await appel(w, acteur(w.m, 3, SANS_FINANCE), { motif: 'Essai' });
  assert.equal(r.isError, false, r.content[0].text);
  assert.deepEqual(w.simulations[0], {}, 'le moteur prend S07');
  const d = r.structuredContent.donnees;
  for (const k of ['budget_eur', 'origine_budget', 'avis_budget', 'depense_prevue_eur', 'minimum_tournee_eur']) assert.ok(!(k in d), k);
  const action = Array.from(w.m.t.actions.values())[0];
  assert.doesNotMatch(balayable([action.resume, action.consequences, action.params, d, r.content[0].text]), /€|123|575|600/);
  const ok = await confirmer(w, d);
  assert.equal(ok.ok, true, ok.raison);
  assert.deepEqual(w.appels[0].corps, {}, 'la route Supply prend S07 elle aussi');
});

test('proposition d’achat : S07 inconnu ou périmé et aucun budget saisi → budget inconnu, rien n’est préparé', async () => {
  for (const s07 of [null, { montant_minor: null, statut: 'manquant', maj_le: new Date().toISOString() }, { montant_minor: 60000, statut: 'ok', maj_le: new Date(Date.now() - 40 * 3_600_000).toISOString() }]) {
    const w = monde({}, { s07 });
    const r = await appel(w, acteur(w.m, 3), { motif: 'Essai' });
    assert.equal(r.isError, true, JSON.stringify(s07)); assert.match(r.content[0].text, /Budget inconnu.*S07/);
    assert.equal(w.m.t.actions.size, 0);
  }
});

test('proposition d’achat avec la portée finance : budget saisi comparé à S07 (dépassement, S07 inconnu, S07 périmé)', async () => {
  const cas = [
    [{ montant_minor: 50000, statut: 'ok', maj_le: new Date().toISOString() }, 600, /supérieur au budget du mois \(S07 : 500 €\) : dépassement de 100 €/],
    [{ montant_minor: 70000, statut: 'ok', maj_le: new Date().toISOString() }, 600, null],
    [null, 600, /S07\) est inconnu/],
    [{ montant_minor: 50000, statut: 'ok', maj_le: new Date(Date.now() - 40 * 3_600_000).toISOString() }, 600, /S07\) est périmé/],
  ];
  for (const [s07, budget, attendu] of cas) {
    const w = monde({}, { s07 });
    const r = await appel(w, acteur(w.m, 3), { budget_eur: budget, motif: 'Essai' });
    assert.equal(r.isError, false, r.content[0].text);
    const d = r.structuredContent.donnees;
    assert.equal(d.origine_budget, 'saisi');
    const action = Array.from(w.m.t.actions.values())[0];
    if (attendu) { assert.match(d.avis_budget, attendu); assert.ok(action.consequences.some(c => attendu.test(c))); }
    else { assert.ok(!('avis_budget' in d)); assert.ok(!action.consequences.some(c => /Budget saisi/.test(c))); }
    assert.match(action.resume, /\(saisi\)/);
  }
});

test('proposition d’achat : refus de la route Supply → échec, rien d’autre écrit', async () => {
  const w = monde({ 'execution.active': true });
  w.pont.appeler = async (_h, appel) => { w.appels.push(appel); return { statut: 500, json: { error: 'lignes de proposition : erreur' } }; };
  const r = await appel(w, acteur(w.m, 3), { budget_eur: 600, motif: 'Essai' });
  const ko = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ko.ok, false);
  assert.match(ko.raison, /lignes de proposition/);
  assert.equal(w.appels.length, 1);
});

test('proposition d’achat (A6) : une réponse 500 qui porte un identifiant reste un échec', async () => {
  for (const reponse of [{ statut: 500, json: { id: 41, error: 'écriture partielle' } }, { statut: 200, json: { id: 41 } }, { statut: 201, json: { ok: true } }]) {
    const w = monde({ 'execution.active': true });
    w.pont.appeler = async (_h, appel) => { w.appels.push(appel); return reponse; };
    const r = await appel(w, acteur(w.m, 3), { motif: 'Essai' });
    const ko = await confirmer(w, r.structuredContent.donnees);
    assert.equal(ko.ok, false, JSON.stringify(reponse));
    assert.equal(w.appels.length, 1);
  }
});

test('proposition d’achat : le moteur dit « attendre » à la confirmation → le résultat le dit en clair', async () => {
  const w = monde({ 'execution.active': true });
  w.pont.appeler = async (_h, appel) => { w.appels.push(appel); return { statut: 201, json: { ok: true, id: 42, statut: 'attendre', choix: [] } }; };
  const r = await appel(w, acteur(w.m, 3), { motif: 'Essai' });
  const ok = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ok.ok, true, ok.raison);
  assert.match(ok.action.resultat.note, /attendre/);
});