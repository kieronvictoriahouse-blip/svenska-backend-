import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON } from './magasin-memoire.mjs';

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

function requete(lignes) {
  const filtres = [];
  const ch = {
    select: () => ch, order: () => ch, limit: () => ch,
    eq: (k, v) => { filtres.push(r => r[k] === v); return ch; },
    ilike: (k, v) => { const p = String(v).replace(/%$/, '').toLowerCase(); filtres.push(r => String(r[k]).toLowerCase().startsWith(p)); return ch; },
    then: (ok, ko) => Promise.resolve({ data: lignes().filter(x => filtres.every(f => f(x))), error: null }).then(ok, ko),
  };
  return ch;
}

function monde(reglages = {}, { statut = 'proposee', fournisseurs } = {}) {
  const m = magasinMemoire({ reglages }); profils(m);
  const tables = { contacts: fournisseurs || [{ id: GEKAS, company: 'Gekås Ullared', type: 'supplier', is_active: true }, { id: 'x', company: 'Willys', type: 'supplier', is_active: true }] };
  const appels = [];
  const simulations = [];
  ap.dependances.simulerAchat = async (_b, entree) => {
    simulations.push(entree);
    return { prop: { statut, budget: entree.budget_eur, depense: 123.45, choix: [{ id: 'p1', enveloppe: 'reassort', quantite: 6 }, { id: 'p2', enveloppe: 'tests', quantite: 2 }], exclus: [{ id: 'p3' }], enveloppes: {}, motif: 'ok' }, minimum: 575, noms: {} };
  };
  const pont = {
    async appeler(_h, appel) {
      appels.push(appel);
      if (appel.chemin === '/api/supply/achats' && appel.methode === 'POST') return { statut: 201, json: { ok: true, id: 41, statut: 'proposee', choix: [1, 2] } };
      return { statut: 404, json: {} };
    },
  };
  const db = { from: (t) => requete(() => tables[t] || []), schema: () => ({ from: () => requete(() => []) }) };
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
});

test('proposition d’achat sans la portée finance : ni budget, ni dépense, ni minimum, même dans le résumé', async () => {
  const w = monde();
  const r = await appel(w, acteur(w.m, 3, ['achats', 'stocks', 'commandes']), { budget_eur: 600, motif: 'Essai' });
  assert.equal(r.isError, false, r.content[0].text);
  const d = r.structuredContent.donnees;
  for (const k of ['budget_eur', 'depense_prevue_eur', 'minimum_tournee_eur']) assert.ok(!(k in d), k);
  const action = Array.from(w.m.t.actions.values())[0];
  assert.doesNotMatch(action.resume, /€|123|575/);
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
