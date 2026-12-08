import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON } from './magasin-memoire.mjs';

/* Point 2 (titulaire, 8/12) : les actions sensibles gardent une validité courte (minutes) ; les
   brouillons et propositions commerciales restent disponibles plusieurs jours, et leurs données sont
   revérifiées par l'exécuteur à la confirmation. Liste des types « longue » figée ici : en ajouter un
   demande de vérifier que son exécuteur revalide tout et ne dépense, n'envoie ni ne publie rien. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
charger('src/lib/mcp/outils/index.ts');   // déclare tous les types d'action
const actions = charger('src/lib/mcp/actions.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');
const admin = charger('src/lib/mcp/administration.ts');

const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const H = 3_600_000;

const LONGUES = ['achats.proposition', 'marche.transmission', 'marketing.campagne_brouillon', 'marketing.campagne_programmer', 'produit.creation'];
const SENSIBLES = ['commande.remboursement', 'client.email_operationnel', 'stock.ajustement', 'produit.prix', 'produit.prix_groupe', 'produit.promotion',
  'produit.visibilite', 'marketing.code_promo', 'marketing.campagne_test', 'redaction.publication', 'croissance.decision_action'];

test('types à validité longue : exactement la liste vérifiée ; les actions sensibles restent courtes', () => {
  const longues = actions.typesActions().filter(t => t.validite === 'longue' && !t.type.startsWith('test.')).map(t => t.type).sort();
  assert.deepEqual(longues, LONGUES);
  for (const t of SENSIBLES) {
    const d = actions.typeAction(t);
    assert.ok(d, t);
    assert.notEqual(d.validite, 'longue', t);
  }
  for (const t of actions.typesActions()) assert.ok(t.validite === undefined || t.validite === 'courte' || t.validite === 'longue', t.type);
});

test('durée : courte 15 min par défaut (2–60), longue 72 h par défaut (1–168), bornée quel que soit le réglage', () => {
  const courte = { validite: undefined }, longue = { validite: 'longue' };
  assert.equal(actions.dureeValiditeMs(courte, {}), 15 * 60_000);
  assert.equal(actions.dureeValiditeMs({ validite: 'courte' }, { 'actions.validite_longue_heures': 100 }), 15 * 60_000, 'le réglage long ne touche pas les courtes');
  assert.equal(actions.dureeValiditeMs(courte, { 'actions.validite_minutes': 30 }), 30 * 60_000);
  assert.equal(actions.dureeValiditeMs(courte, { 'actions.validite_minutes': 999 }), 60 * 60_000);
  assert.equal(actions.dureeValiditeMs(courte, { 'actions.validite_minutes': 1 }), 2 * 60_000);
  assert.equal(actions.dureeValiditeMs(longue, {}), 72 * H);
  assert.equal(actions.dureeValiditeMs(longue, { 'actions.validite_minutes': 5 }), 72 * H, 'le réglage court ne touche pas les longues');
  assert.equal(actions.dureeValiditeMs(longue, { 'actions.validite_longue_heures': 24 }), 24 * H);
  assert.equal(actions.dureeValiditeMs(longue, { 'actions.validite_longue_heures': 5000 }), 168 * H);
  assert.equal(actions.dureeValiditeMs(longue, { 'actions.validite_longue_heures': -3 }), 1 * H);
  assert.equal(actions.dureeValiditeMs(longue, { 'actions.validite_longue_heures': 'x' }), 72 * H);
  assert.equal(actions.VALIDITE_LONGUE_HEURES_DEFAUT, 72);
});

test('réglage à l’écran : entier 1–168 seulement', async () => {
  const m = magasinMemoire(); profils(m);
  const ecrits = [];
  const mcp = { from(table) { const ch = { upsert: (v) => { ecrits.push({ table, v }); return ch; }, update: () => ch, eq: () => ch, is: () => ch, select: () => ch, then: (ok) => ok({ data: [{ id: 'x' }], error: null }) }; return ch; } };
  const deps = { magasin: m, config: C, mcp, auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } }, db: null, outils: [], administrateurs: ['titulaire@exemple.test'], pontPour: () => ({}) };
  const op = (valeur) => admin.operation({ id: KIERON, email: 'titulaire@exemple.test' }, { op: 'reglage', cle: 'actions.validite_longue_heures', valeur }, deps);
  for (const v of [0, 169, 2.5, '72', true, null]) {
    const r = await op(v);
    assert.equal(r.status, 400, String(v));
    assert.match(JSON.stringify(r.json), /1–168/, String(v));
  }
  assert.equal(ecrits.length, 0);
  for (const v of [1, 96, 168]) assert.equal((await op(v)).status, 200, String(v));
  assert.deepEqual(ecrits.map(e => e.v.valeur), [1, 96, 168]);
  // Le réglage court garde ses bornes : un brouillon ne se règle pas par lui.
  assert.equal((await admin.operation({ id: KIERON, email: 'titulaire@exemple.test' }, { op: 'reglage', cle: 'actions.validite_minutes', valeur: 120 }, deps)).status, 400);
});

declarerTests();

test('écran : chaque type annonce sa validité', async () => {
  const m = magasinMemoire(); profils(m);
  const ch = { select: () => ch, eq: () => ch, is: () => ch, in: () => ch, gt: () => ch, gte: () => ch, order: () => ch, limit: () => ch, then: (ok) => ok({ data: [], error: null }) };
  const deps = { magasin: m, config: C, mcp: { from: () => ch }, auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } }, db: { from: () => ch }, outils: [], administrateurs: ['titulaire@exemple.test'], pontPour: () => ({}) };
  const e = await admin.etatEcran({ id: KIERON, email: 'titulaire@exemple.test' }, deps);
  const types = (e.json ?? e).types_actions;
  assert.ok(Array.isArray(types) && types.length > 10);
  assert.deepEqual(types.filter(t => t.validite === 'longue').map(t => t.type).filter(t => !t.startsWith('test.')).sort(), LONGUES);
  assert.ok(types.every(t => t.validite === 'longue' || t.validite === 'courte'));
});

function declarerTests() {
  actions.declarerTypeAction({ type: 'test.validite_longue', niveau: 3, titre: 'Brouillon de test', conversationPossible: true, validite: 'longue', async executeur() { return { ok: true }; } });
  actions.declarerTypeAction({ type: 'test.validite_courte', niveau: 3, titre: 'Action sensible de test', conversationPossible: true, async executeur() { return { ok: true }; } });

  const acteur = (m) => { const p = m.t.profils.get(KIERON); return { userId: KIERON, libelle: p.libelle, emailMasque: null, clientId: 'c-k', assistant: 'claude', niveau: 3, domaines: new Set(p.domaines), outilsInterdits: new Set(), natureJeton: 'acces' }; };
  const ctx = async (m, maintenant) => ({ acteur: acteur(m), magasin: m, config: C, reglages: await m.reglages(), pont: null, maintenant, db: null });
  const confirmer = async (m, d) => actions.confirmerAction({ magasin: m, reglages: await m.reglages(), id: d.action_id, empreinte: d.empreinte, par: acteur(m), canal: 'back_office', pontPour: () => ({}), db: null });

  test('préparation : échéance selon le type et le réglage ; validité annoncée', async () => {
    const m = magasinMemoire({ reglages: { 'actions.validite_longue_heures': 48 } }); profils(m);
    const t0 = new Date('2026-12-08T09:00:00Z');
    const l = await actions.preparerAction(await ctx(m, t0), { type: 'test.validite_longue', params: { n: 1 }, resume: 'brouillon', consequences: [] });
    const c = await actions.preparerAction(await ctx(m, t0), { type: 'test.validite_courte', params: { n: 1 }, resume: 'sensible', consequences: [] });
    assert.equal(l.expire_le, new Date(t0.getTime() + 48 * H).toISOString());
    assert.equal(c.expire_le, new Date(t0.getTime() + 15 * 60_000).toISOString());
    assert.match(l.validite, /^longue/);
    assert.match(l.validite, /revérifiées à la confirmation/);
    assert.match(c.validite, /^courte/);
  });

  test('confirmée deux jours après : la longue s’exécute, la courte est expirée', async () => {
    const m = magasinMemoire({ reglages: { 'execution.active': true } }); profils(m);
    const avant = new Date(Date.now() - 48 * H);
    const l = await actions.preparerAction(await ctx(m, avant), { type: 'test.validite_longue', params: { n: 2 }, resume: 'brouillon', consequences: [] });
    const c = await actions.preparerAction(await ctx(m, avant), { type: 'test.validite_courte', params: { n: 2 }, resume: 'sensible', consequences: [] });
    const rl = await confirmer(m, l);
    assert.equal(rl.ok, true, rl.raison);
    assert.equal(m.t.actions.get(l.action_id).statut, 'executee');
    const rc = await confirmer(m, c);
    assert.equal(rc.ok, false);
    assert.equal(rc.code, 'expiree');
  });

  test('longue préparée il y a plus de 72 h : expirée aussi (jamais sans fin)', async () => {
    const m = magasinMemoire({ reglages: { 'execution.active': true } }); profils(m);
    const l = await actions.preparerAction(await ctx(m, new Date(Date.now() - 73 * H)), { type: 'test.validite_longue', params: { n: 3 }, resume: 'brouillon', consequences: [] });
    const r = await confirmer(m, l);
    assert.equal(r.code, 'expiree');
  });

  test('une longue encore en attente est rendue telle quelle pendant sa validité (pas de doublon)', async () => {
    const m = magasinMemoire(); profils(m);
    const t0 = new Date(Date.now() - 30 * H);
    const a = await actions.preparerAction(await ctx(m, t0), { type: 'test.validite_longue', params: { n: 4 }, resume: 'brouillon', consequences: [] });
    const b = await actions.preparerAction(await ctx(m, new Date()), { type: 'test.validite_longue', params: { n: 4 }, resume: 'brouillon', consequences: [] });
    assert.equal(b.action_id, a.action_id);
    assert.equal(b.deja_preparee, true);
  });
}
