import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON, VICTORIA, balayable } from './magasin-memoire.mjs';

/* Actions sensibles en deux étapes : préparation (rien ne change),
   confirmation par la même personne, une fois, avant expiration, sur
   l'objet inchangé, seulement si l'exécution est ouverte ; jamais de
   remboursement confirmé dans la conversation. Pont et base factices :
   on compte les écritures envoyées aux routes. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const actions = charger('src/lib/mcp/actions.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');
const admin = charger('src/lib/mcp/administration.ts');

const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const PID = '33333333-3333-4333-8333-333333333333';

function monde(reglages = {}) {
  const m = magasinMemoire({ reglages }); profils(m);
  const produit = { id: PID, name_fr: 'Produit test', price: 4.9, cost_price: 2.1, is_active: true, stock: 12 };
  const ecritures = [];
  const db = { from() { const ch = { _id: null, select: () => ch, eq: (_k, v) => { ch._id = v; return ch; }, in: (_k, vs) => { ch._id = vs.includes(produit.id) ? produit.id : null; return ch; }, limit: () => ch, then: (ok) => ok({ data: ch._id === produit.id ? [{ ...produit }] : [], error: null }) }; return ch; } };
  const pont = {
    async appeler(_h, appel) {
      if ((appel.methode || 'GET') === 'GET') return { statut: 200, json: { product: { ...produit } } };
      ecritures.push(appel); Object.assign(produit, appel.corps); return { statut: 200, json: {} };
    },
  };
  return { m, produit, ecritures, db, pont };
}

function acteur(m, userId, niveau) {
  const p = m.t.profils.get(userId);
  return { userId, libelle: p.libelle, emailMasque: null, clientId: 'c-' + userId.slice(0, 4), assistant: 'claude', niveau, domaines: new Set(p.domaines), outilsInterdits: new Set(), natureJeton: 'acces' };
}

async function appel(w, a, name, args) {
  const reglages = await w.m.reglages();
  const env = { acteur: a, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: w.m, config: C, reglages, pont: w.pont, maintenant: new Date(), db: w.db } };
  const r = await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, env);
  return r.result;
}

test('préparer ne change rien et renvoie résumé, conséquences, empreinte et lien de confirmation', async () => {
  const w = monde();
  const r = await appel(w, acteur(w.m, KIERON, 3), 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 5.5, motif: 'hausse fournisseur' });
  assert.equal(r.isError, false, r.content[0].text);
  const d = r.structuredContent.donnees;
  assert.equal(d.statut, 'en_attente');
  assert.match(d.empreinte, /^[0-9a-f]{64}$/);
  assert.equal(d.montant_eur, 5.5);
  assert.equal(d.execution_active, false);
  assert.match(d.confirmation.back_office, /\/admin\/mcp\?action=/);
  assert.match(d.confirmation.conversation, /Non autorisée/);
  assert.ok(d.consequences.length >= 3);
  assert.equal(w.ecritures.length, 0);
  assert.equal(w.produit.price, 4.9);
});

test('garde-fous métier : prix sous le coût refusé, niveau 2 refusé', async () => {
  const w = monde();
  const sous = await appel(w, acteur(w.m, KIERON, 3), 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 1.5, motif: 'test' });
  assert.equal(sous.isError, true);
  assert.match(sous.content[0].text, /coût d’achat/);
  const v = await appel(w, acteur(w.m, VICTORIA, 2), 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 5.5, motif: 'test' });
  assert.equal(v.isError, true);
  assert.match(v.content[0].text, /Accès refusé/);
  assert.equal(w.m.t.actions.size, 0);
});

test('prix sans la portée finance (L5-B) : rien sur le coût à la préparation, jamais confirmable en conversation, coût contrôlé au back-office', async () => {
  const w = monde({ 'execution.active': true, 'actions.produit.prix.conversation': true });
  const sansFinance = acteur(w.m, KIERON, 3);
  sansFinance.domaines.delete('finance');
  const sous = await appel(w, sansFinance, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 1.5, motif: 'test' });
  const dessus = await appel(w, sansFinance, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 5.5, motif: 'test' });
  for (const r of [sous, dessus]) {
    assert.equal(r.isError, false, r.content[0].text);
    assert.doesNotMatch(balayable(r), /2\.10|coût d’achat connu|marge catalogue ttc/i);
    assert.equal(r.structuredContent.statut_donnees, 'reel');
    assert.match(r.structuredContent.donnees.confirmation.conversation, /Non autorisée pour cette action/);
  }
  const d = sous.structuredContent.donnees;
  const conv = await appel(w, sansFinance, 'action_confirmer', { action_id: d.action_id, empreinte: d.empreinte });
  assert.equal(conv.isError, true);
  assert.match(conv.content[0].text, /non autorisée/i);
  assert.equal((await appel(w, sansFinance, 'action_consulter', { action_id: d.action_id })).structuredContent.donnees.confirmable_ici, false);
  const ko = await actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: d.action_id, empreinte: d.empreinte, par: sansFinance, canal: 'back_office', pontPour: () => w.pont, db: w.db });
  assert.equal(ko.ok, false);
  assert.match(ko.raison, /contrôle du coût d’achat à la confirmation/);
  assert.equal(w.ecritures.length, 0);
  // Avec la portée finance : refus dès la préparation, coût dit.
  const avec = await appel(w, acteur(w.m, KIERON, 3), 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 1.5, motif: 'test 2' });
  assert.equal(avec.isError, true);
  assert.match(avec.content[0].text, /2\.10 €/);
  // Coût inconnu : le statut des données ne le trahit pas sans la portée finance.
  w.produit.cost_price = null;
  const inconnu = await appel(w, sansFinance, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 6.5, motif: 'test 3' });
  assert.equal(inconnu.isError, false, inconnu.content[0].text);
  assert.equal(inconnu.structuredContent.statut_donnees, 'reel');
  assert.equal((await appel(w, acteur(w.m, KIERON, 3), 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 6.9, motif: 'test 4' })).structuredContent.statut_donnees, 'mixte');
  // N29 : coût inconnu ET baisse, sans la portée finance → préparation acceptée (aucun oracle « coût inconnu »),
  // back-office seulement, refusée à la confirmation ; avec la portée finance, refusée dès la préparation.
  const baisse = Math.round((Number(w.produit.price) - 0.4) * 100) / 100;
  const n29 = await appel(w, sansFinance, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: baisse, motif: 'test 5' });
  assert.equal(n29.isError, false, n29.content[0].text);
  assert.doesNotMatch(balayable(n29), /inconnu|coût d’achat connu/i);
  assert.equal(n29.structuredContent.statut_donnees, 'reel');
  const a29 = w.m.t.actions.get(n29.structuredContent.donnees.action_id);
  assert.equal(a29.params.back_office_seulement, true);
  const ko29 = await actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: a29.id, empreinte: a29.empreinte, par: sansFinance, canal: 'back_office', pontPour: () => w.pont, db: w.db });
  assert.equal(ko29.ok, false);
  assert.match(ko29.raison, /contrôle du coût d’achat à la confirmation/);
  const avec29 = await appel(w, acteur(w.m, KIERON, 3), 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: baisse, motif: 'test 6' });
  assert.equal(avec29.isError, true);
  assert.equal(w.ecritures.length, 0);
  // C3 (Supply) : coût 0 = inconnu aussi à la confirmation — une baisse préparée sans finance est refusée, prix inchangé.
  w.produit.cost_price = 0;
  const prixAvant = w.produit.price;
  const c3 = (await appel(w, sansFinance, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: baisse, motif: 'test 7' })).structuredContent.donnees;
  const ko3 = await actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: c3.action_id, empreinte: c3.empreinte, par: sansFinance, canal: 'back_office', pontPour: () => w.pont, db: w.db });
  assert.equal(ko3.ok, false);
  assert.match(ko3.raison, /coût inconnu, baisse refusée/);
  assert.equal(w.produit.price, prixAvant);
  assert.equal(w.ecritures.length, 0);
  // C4 (Supply) : coût inconnu, HAUSSE confirmée au back-office → passe (la promesse « hausse possible » tient).
  const hausse = Math.round((Number(prixAvant) + 0.5) * 100) / 100;
  const c4 = (await appel(w, sansFinance, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: hausse, motif: 'test 8' })).structuredContent.donnees;
  const ok4 = await actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: c4.action_id, empreinte: c4.empreinte, par: sansFinance, canal: 'back_office', pontPour: () => w.pont, db: w.db });
  assert.equal(ok4.ok, true, ok4.raison);
  assert.equal(w.ecritures.length, 1);
});

test('idempotence : même clé → même action, pas de doublon', async () => {
  const w = monde();
  const k = acteur(w.m, KIERON, 3);
  const a1 = (await appel(w, k, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 5.5, motif: 'hausse', cle_idempotence: 'cle-test-0001' })).structuredContent.donnees;
  const a2 = (await appel(w, k, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 5.5, motif: 'hausse', cle_idempotence: 'cle-test-0001' })).structuredContent.donnees;
  assert.equal(a1.action_id, a2.action_id);
  assert.equal(a2.deja_preparee, true);
  assert.equal(w.m.t.actions.size, 1);
});

test('confirmer : exécution coupée par défaut, puis empreinte, personne, canal, expiration contrôlés', async () => {
  const w = monde();
  const k = acteur(w.m, KIERON, 3);
  const d = (await appel(w, k, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 5.5, motif: 'hausse' })).structuredContent.donnees;
  const conf = (par, canal, empreinte = d.empreinte) => w.m.reglages().then(reglages => actions.confirmerAction({ magasin: w.m, reglages, id: d.action_id, empreinte, par, canal, pontPour: () => w.pont, db: w.db }));
  assert.equal((await conf(k, 'back_office')).code, 'coupee');
  w.m.t.reglages.set('execution.active', true);
  assert.equal((await conf(k, 'conversation')).code, 'refuse');                  // type non autorisé en conversation
  assert.equal((await conf({ ...acteur(w.m, VICTORIA, 3) }, 'back_office')).code, 'refuse'); // autre personne
  assert.equal((await conf(k, 'back_office', 'f'.repeat(64))).code, 'conflit');  // empreinte falsifiée
  w.m.t.reglages.set('arret_urgence', true);
  assert.equal((await conf(k, 'back_office')).code, 'coupee');
  w.m.t.reglages.set('arret_urgence', false);
  assert.equal(w.ecritures.length, 0);
  const ok = await conf(k, 'back_office');
  assert.equal(ok.ok, true, ok.raison);
  assert.equal(w.ecritures.length, 1);
  assert.deepEqual(w.ecritures[0].corps, { price: 5.5 });
  assert.equal((await conf(k, 'back_office')).code, 'conflit');                  // pas de seconde exécution
  assert.equal(w.ecritures.length, 1);
  assert.equal(w.m.t.actions.get(d.action_id).statut, 'executee');
  assert.equal(w.m.t.actions.get(d.action_id).canal, 'back_office');
});

test('concurrence : objet modifié entre préparation et confirmation → échec, aucune écriture', async () => {
  const w = monde({ 'execution.active': true });
  const k = acteur(w.m, KIERON, 3);
  const d = (await appel(w, k, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 5.5, motif: 'hausse' })).structuredContent.donnees;
  w.produit.price = 4.5;                                   // quelqu'un a changé le prix entre-temps
  const r = await actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: d.action_id, empreinte: d.empreinte, par: k, canal: 'back_office', pontPour: () => w.pont, db: w.db });
  assert.equal(r.ok, false);
  assert.match(r.raison, /modifiée depuis la préparation/);
  assert.equal(w.ecritures.length, 0);
  assert.equal(w.m.t.actions.get(d.action_id).statut, 'echec');
});

test('expiration et annulation : plus confirmable', async () => {
  const w = monde({ 'execution.active': true });
  const k = acteur(w.m, KIERON, 3);
  const d = (await appel(w, k, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 5.5, motif: 'hausse' })).structuredContent.donnees;
  w.m.t.actions.get(d.action_id).expire_le = new Date(Date.now() - 1000).toISOString();
  const r = await actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: d.action_id, empreinte: d.empreinte, par: k, canal: 'back_office', pontPour: () => w.pont, db: w.db });
  assert.equal(r.code, 'expiree');
  assert.equal(w.m.t.actions.get(d.action_id).statut, 'expiree');
  const d2 = (await appel(w, k, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 5.6, motif: 'hausse' })).structuredContent.donnees;
  assert.equal((await appel(w, k, 'action_annuler', { action_id: d2.action_id })).isError, false);
  const r2 = await actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: d2.action_id, empreinte: d2.empreinte, par: k, canal: 'back_office', pontPour: () => w.pont, db: w.db });
  assert.equal(r2.code, 'conflit');
  assert.equal(w.ecritures.length, 0);
});

test('conversation : seulement si le titulaire l’autorise pour ce type, jamais pour un remboursement', async () => {
  const w = monde({ 'execution.active': true, 'actions.produit.prix.conversation': true });
  const k = acteur(w.m, KIERON, 3);
  const d = (await appel(w, k, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 5.5, motif: 'hausse' })).structuredContent.donnees;
  assert.match(d.confirmation.conversation, /Possible/);
  // Une autre personne ne voit même pas l'action.
  const v = await appel(w, { ...acteur(w.m, VICTORIA, 3), domaines: new Set(['actions']) }, 'action_confirmer', { action_id: d.action_id, empreinte: d.empreinte });
  assert.match(v.content[0].text, /introuvable/);
  const ok = await appel(w, k, 'action_confirmer', { action_id: d.action_id, empreinte: d.empreinte });
  assert.equal(ok.isError, false, ok.content[0].text);
  assert.equal(w.ecritures.length, 1);
  assert.equal(w.m.t.actions.get(d.action_id).canal, 'conversation');
  // Remboursement : jamais, même si le réglage est forcé en base.
  const remb = actions.typeAction('commande.remboursement');
  assert.ok(remb);
  assert.equal(remb.conversationPossible, false);
  assert.equal(actions.conversationAutorisee({ 'actions.commande.remboursement.conversation': true }, remb), false);
});

test('jamais confirmables dans la conversation (Conversion P17/P27) : liste figée, réglage forcé sans effet, refusé au back-office', async () => {
  const JAMAIS = ['commande.remboursement', 'marketing.campagne_programmer', 'marketing.code_promo', 'produit.prix_groupe', 'produit.promotion', 'redaction.publication'];
  assert.deepEqual(actions.typesActions().filter(t => !t.conversationPossible).map(t => t.type).sort(), [...JAMAIS].sort());
  const w = monde();
  const mcp = { from() { const ch = { upsert: () => ch, update: () => ch, eq: () => ch, is: () => ch, select: () => ch, then: (ok) => ok({ data: [{ id: 'x' }], error: null }) }; return ch; } };
  const deps = { magasin: w.m, config: C, mcp, auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } }, db: w.db, outils: OUTILS, administrateurs: ['titulaire@exemple.test'], pontPour: () => w.pont };
  for (const type of JAMAIS) {
    assert.equal(actions.conversationAutorisee({ [`actions.${type}.conversation`]: true }, actions.typeAction(type)), false, type);
    assert.equal((await admin.operation({ id: KIERON, email: 'titulaire@exemple.test' }, { op: 'reglage', cle: `actions.${type}.conversation`, valeur: true }, deps)).status, 400, type);
  }
});

test('back-office : réglages contrôlés, réservé aux administrateurs MCP, arrêt d’urgence dans le sens sûr', async () => {
  const w = monde();
  const ecrits = [];
  const mcp = { from(table) { const ch = { upsert: (v) => { ecrits.push({ table, v }); return ch; }, update: (v) => { ecrits.push({ table, v }); return ch; }, eq: () => ch, is: () => ch, select: () => ch, then: (ok) => ok({ data: [{ id: 'x' }], error: null }) }; return ch; } };
  const deps = { magasin: w.m, config: C, mcp, auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } }, db: w.db, outils: OUTILS, administrateurs: ['titulaire@exemple.test'], pontPour: () => w.pont };
  const titulaire = { id: KIERON, email: 'titulaire@exemple.test' };
  const autre = { id: VICTORIA, email: 'autre@exemple.test' };
  assert.equal((await admin.operation(autre, { op: 'reglage', cle: 'execution.active', valeur: true }, deps)).status, 403);
  assert.equal((await admin.operation(titulaire, { op: 'reglage', cle: 'actions.commande.remboursement.conversation', valeur: true }, deps)).status, 400);
  assert.equal((await admin.operation(titulaire, { op: 'reglage', cle: 'journal.conservation_jours', valeur: 30 }, deps)).status, 400);
  assert.equal((await admin.operation(titulaire, { op: 'reglage', cle: 'service_role', valeur: 'x' }, deps)).status, 400);
  assert.equal((await admin.operation(titulaire, { op: 'reglage', cle: 'actions.produit.prix.conversation', valeur: true }, deps)).status, 200);
  assert.equal((await admin.operation(autre, { op: 'arret_urgence', valeur: true }, deps)).status, 200);   // couper : tout admin
  assert.equal((await admin.operation(autre, { op: 'arret_urgence', valeur: false }, deps)).status, 403);  // relancer : administrateur MCP
  assert.equal((await admin.operation(autre, { op: 'revoquer_connexion', user_id: KIERON, client_id: 'c' }, deps)).status, 403);
  assert.equal((await admin.operation(autre, { op: 'profil', user_id: VICTORIA, libelle: 'V', niveau_max: 4 }, deps)).status, 403);
  assert.equal((await admin.operation(titulaire, { op: 'profil', user_id: 'pas-un-admin', libelle: 'Intrus', niveau_max: 4, actif: true }, deps)).status, 400);
  // Confirmation depuis le back-office : même règle que partout (personne, empreinte, exécution).
  w.m.t.reglages.set('execution.active', true);
  const d = (await appel(w, acteur(w.m, KIERON, 3), 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 5.5, motif: 'hausse' })).structuredContent.donnees;
  assert.equal((await admin.operation(autre, { op: 'confirmer_action', id: d.action_id, empreinte: d.empreinte }, deps)).status, 409);
  assert.equal((await admin.operation(titulaire, { op: 'confirmer_action', id: d.action_id, empreinte: d.empreinte }, deps)).status, 200);
  assert.equal(w.ecritures.length, 1);
  assert.ok(w.m.t.journal.some(l => l.methode === 'admin/confirmer_action' && l.resultat === 'refuse'));
});
