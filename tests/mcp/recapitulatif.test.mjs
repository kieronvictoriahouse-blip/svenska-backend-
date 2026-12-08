import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON, VICTORIA, balayable } from './magasin-memoire.mjs';

/* Récapitulatif groupé (titulaire, 8/12) : « préparer plusieurs modifications de paramètres et les présenter dans
   un récapitulatif unique pour validation, sans perdre la traçabilité individuelle ». Chaque modification reste
   une action mcp.actions (empreinte, statut, résultat, canal) avec sa ligne de journal ; tout est contrôlé avant
   la première exécution ; le premier échec arrête le lot. Base et pont factices, montants fictifs. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const actions = charger('src/lib/mcp/actions.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');

const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const OUVERT = { 'execution.active': true, 'actions.supply.parametre.conversation': true };

function requete(lignes) {
  const filtres = [];
  const ch = {
    select: () => ch, order: () => ch, limit: () => ch,
    eq: (k, v) => { filtres.push(r => r[k] === v); return ch; },
    in: (k, vs) => { filtres.push(r => vs.includes(r[k])); return ch; },
    maybeSingle: () => Promise.resolve({ data: structuredClone(lignes().filter(x => filtres.every(f => f(x)))[0] ?? null), error: null }),
    then: (ok, ko) => Promise.resolve({ data: structuredClone(lignes().filter(x => filtres.every(f => f(x)))), error: null }).then(ok, ko),
  };
  return ch;
}

function monde(reglages = OUVERT) {
  const m = magasinMemoire({ reglages }); profils(m);
  const parametres = [
    { boutique_id: 'sc', cle: 'achats.minimum_tournee_eur', valeur: 500 },
    { boutique_id: 'sc', cle: 'tresorerie.reserve_eur', valeur: 1000 },
    { boutique_id: 'sc', cle: 'tresorerie.cout_envoi_commande_eur', valeur: 4 },
  ];
  const ecritures = [];
  const pont = {
    async appeler(_h, a) {
      ecritures.push(structuredClone(a));
      const l = parametres.find(p => p.cle === a.corps.cle);
      if (l) l.valeur = a.corps.valeur; else parametres.push({ boutique_id: 'sc', cle: a.corps.cle, valeur: a.corps.valeur });
      return { statut: 200, json: { ok: true, cle: a.corps.cle, valeur: a.corps.valeur } };
    },
  };
  const db = { from: () => requete(() => []), schema: () => ({ from: () => requete(() => parametres) }) };
  return { m, parametres, ecritures, pont, db };
}

function acteur(m, { finance = true, userId = KIERON, niveau = 3 } = {}) {
  const p = m.t.profils.get(userId);
  const domaines = new Set(['direction', 'achats', 'actions', ...(finance ? ['finance'] : [])]);
  return { userId, libelle: p.libelle, emailMasque: null, clientId: 'c-' + userId.slice(0, 4), assistant: 'claude', niveau, domaines, outilsInterdits: new Set(), natureJeton: 'acces' };
}

async function appel(w, a, nom, args) {
  const env = { acteur: a, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: w.m, config: C, reglages: await w.m.reglages(), pont: w.pont, maintenant: new Date(), db: w.db } };
  return (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: nom, arguments: args } }, env)).result;
}
const ok = (r) => { assert.equal(r.isError, false, r.content?.[0]?.text); return r.structuredContent.donnees; };

async function troisReglages(w, a = acteur(w.m)) {
  const saisies = [['achats.minimum_tournee_eur', '575'], ['tresorerie.reserve_eur', '1500'], ['tresorerie.cout_envoi_commande_eur', '4.5']];
  const d = [];
  for (const [cle, v] of saisies) d.push(ok(await appel(w, a, 'parametres_preparer', { cle, valeur_json: v, motif: 'Revue du 8/12' })));
  return d;
}

test('récapitulatif : trois réglages préparés un par un → un seul récapitulatif, une action et une empreinte chacun, empreinte_lot', async () => {
  const w = monde();
  const d = await troisReglages(w);
  assert.equal(w.ecritures.length, 0, 'préparer n’écrit rien');
  const r = ok(await appel(w, acteur(w.m), 'actions_recapitulatif', { action_ids: d.map(x => x.action_id) }));
  assert.equal(r.nombre, 3);
  assert.equal(r.confirmables_ici, 3);
  assert.equal(r.ailleurs, 0);
  assert.match(r.empreinte_lot, /^[0-9a-f]{64}$/);
  assert.equal(r.empreinte_lot, actions.empreinteLot(d.map(x => ({ action_id: x.action_id, empreinte: x.empreinte }))));
  assert.deepEqual(r.lot.map(x => x.action_id), d.map(x => x.action_id), 'ordre de présentation conservé');
  assert.deepEqual(r.actions.map(x => x.rang), [1, 2, 3]);
  for (const [i, x] of r.actions.entries()) {
    assert.equal(x.action_id, d[i].action_id);
    assert.equal(x.empreinte, d[i].empreinte, 'chaque action garde sa propre empreinte');
    assert.equal(x.statut, 'en_attente');
    assert.equal(x.confirmable_ici, true);
    assert.equal(x.raison_non_confirmable, null);
    assert.match(x.resume, /Réglage « /);
  }
  assert.match(r.consigne, /oui explicite/);
  assert.equal(w.m.t.actions.size, 3, 'trois actions distinctes en base, aucune action « lot »');
});

test('lot confirmé : trois exécutions dans l’ordre, chacune tracée (statut, canal conversation, résultat relu, journal)', async () => {
  const w = monde();
  const d = await troisReglages(w);
  const r = ok(await appel(w, acteur(w.m), 'actions_recapitulatif', { action_ids: d.map(x => x.action_id) }));
  const l = ok(await appel(w, acteur(w.m), 'actions_confirmer_lot', { empreinte_lot: r.empreinte_lot, lot: r.lot }));
  assert.equal(l.executees, 3);
  assert.equal(l.echec, 0);
  assert.equal(l.non_tentees, 0);
  assert.deepEqual(w.ecritures.map(e => e.corps.cle), ['achats.minimum_tournee_eur', 'tresorerie.reserve_eur', 'tresorerie.cout_envoi_commande_eur']);
  assert.deepEqual(w.parametres.map(p => p.valeur), [575, 1500, 4.5]);
  for (const x of d) {
    const a = w.m.t.actions.get(x.action_id);
    assert.equal(a.statut, 'executee');
    assert.equal(a.canal, 'conversation');
    assert.equal(a.confirme_par, KIERON);
    assert.equal(a.resultat.relu_conforme, true);
  }
  const j = w.m.t.journal.filter(x => x.methode === 'conversation_lot');
  assert.deepEqual(j.map(x => x.action_id), d.map(x => x.action_id), 'une ligne de journal par action, avec son action_id');
  assert.ok(j.every(x => x.resultat === 'ok' && x.outil === 'supply.parametre' && x.detail.startsWith(`lot ${r.empreinte_lot.slice(0, 12)}`)));
  // Rejouer le même lot : tout est déjà exécuté → rien de plus.
  const encore = await appel(w, acteur(w.m), 'actions_confirmer_lot', { empreinte_lot: r.empreinte_lot, lot: r.lot });
  assert.equal(encore.isError, true);
  assert.match(encore.content[0].text, /Rien exécuté/);
  assert.equal(w.ecritures.length, 3);
});

test('lot modifié après le récapitulatif (action retirée, ajoutée ou empreinte changée) → rien exécuté', async () => {
  const w = monde();
  const d = await troisReglages(w);
  const r = ok(await appel(w, acteur(w.m), 'actions_recapitulatif', { action_ids: d.map(x => x.action_id) }));
  const essais = [
    { empreinte_lot: r.empreinte_lot, lot: r.lot.slice(0, 2) },
    { empreinte_lot: r.empreinte_lot, lot: [...r.lot].reverse() .slice(1) },
    { empreinte_lot: 'f'.repeat(64), lot: r.lot },
    { empreinte_lot: r.empreinte_lot, lot: r.lot.map((x, i) => (i === 1 ? { ...x, empreinte: 'a'.repeat(64) } : x)) },
  ];
  for (const e of essais) {
    const x = await appel(w, acteur(w.m), 'actions_confirmer_lot', e);
    assert.equal(x.isError, true);
    assert.match(x.content[0].text, /ne correspond pas au récapitulatif/);
  }
  // Lot recalculé avec une empreinte fausse pour le n° 3 : refusé AVANT d'exécuter les n° 1 et 2.
  const faux = r.lot.map((x, i) => (i === 2 ? { ...x, empreinte: 'a'.repeat(64) } : x));
  const recalcule = await appel(w, acteur(w.m), 'actions_confirmer_lot', { empreinte_lot: actions.empreinteLot(faux), lot: faux });
  assert.equal(recalcule.isError, true);
  assert.match(recalcule.content[0].text, /Rien exécuté : n° 3 \(supply\.parametre\) : Empreinte différente/);
  assert.equal(w.ecritures.length, 0, 'aucune des deux premières n’a été exécutée');
  // L'ordre seul n'est pas une modification du lot (même ensemble) : accepté.
  const inverse = ok(await appel(w, acteur(w.m), 'actions_confirmer_lot', { empreinte_lot: r.empreinte_lot, lot: [...r.lot].reverse() }));
  assert.equal(inverse.executees, 3);
  const doublon = await appel(monde(), acteur(w.m), 'actions_confirmer_lot', { empreinte_lot: r.empreinte_lot, lot: [r.lot[0], r.lot[0]] });
  assert.match(doublon.content[0].text, /deux fois/);
});

test('tout contrôlé avant la première exécution : une seule action non confirmable ici → rien exécuté, tout reste en attente', async () => {
  const w = monde();
  const d = await troisReglages(w);
  const prix = { ...ok(await appel(w, acteur(w.m), 'actions_recapitulatif', { action_ids: d.map(x => x.action_id) })) };
  // Une action expire entre le récapitulatif et le oui.
  w.m.t.actions.get(d[2].action_id).expire_le = new Date(Date.now() - 1000).toISOString();
  const x = await appel(w, acteur(w.m), 'actions_confirmer_lot', { empreinte_lot: prix.empreinte_lot, lot: prix.lot });
  assert.equal(x.isError, true);
  assert.match(x.content[0].text, /^.*Rien exécuté : n° 3 \(supply\.parametre\) : Action expirée/);
  assert.equal(w.ecritures.length, 0);
  assert.ok(d.every(a => w.m.t.actions.get(a.action_id).statut === 'en_attente'));
  // Le titulaire coupe la confirmation en conversation pour ce type : rien non plus.
  const w2 = monde();
  const d2 = await troisReglages(w2);
  const r2 = ok(await appel(w2, acteur(w2.m), 'actions_recapitulatif', { action_ids: d2.map(a => a.action_id) }));
  w2.m.t.reglages.set('actions.supply.parametre.conversation', false);
  const y = await appel(w2, acteur(w2.m), 'actions_confirmer_lot', { empreinte_lot: r2.empreinte_lot, lot: r2.lot });
  assert.match(y.content[0].text, /Rien exécuté : n° 1 .*non autorisée/);
  assert.equal(w2.ecritures.length, 0);
});

test('premier échec pendant l’exécution : le lot s’arrête, les suivantes restent en attente et le disent', async () => {
  const w = monde();
  const d = await troisReglages(w);
  const r = ok(await appel(w, acteur(w.m), 'actions_recapitulatif', { action_ids: d.map(x => x.action_id) }));
  w.parametres[1].valeur = 1200;   // la réserve change depuis l'écran entre le oui et l'exécution du n° 2
  const l = ok(await appel(w, acteur(w.m), 'actions_confirmer_lot', { empreinte_lot: r.empreinte_lot, lot: r.lot }));
  assert.equal(l.executees, 1);
  assert.equal(l.echec, 1);
  assert.equal(l.non_tentees, 1);
  assert.deepEqual(l.resultats.map(x => x.statut), ['executee', 'echec', 'en_attente']);
  assert.match(l.resultats[1].erreur, /a changé depuis la préparation/);
  assert.match(l.resultats[2].note, /non tentée : le lot s’est arrêté sur l’échec du n° 2/);
  assert.deepEqual(w.ecritures.map(e => e.corps.cle), ['achats.minimum_tournee_eur']);
  assert.equal(w.m.t.actions.get(d[2].action_id).statut, 'en_attente', 'le n° 3 reste confirmable plus tard');
  const avert = (await appel(w, acteur(w.m), 'actions_recapitulatif', { action_ids: [d[2].action_id] }));
  assert.equal(ok(avert).confirmables_ici, 1);
});

test('réglages relus avant chaque action (Conversion 8/12) : arrêt d’urgence ou exécution coupée pendant le lot → le lot s’arrête, le reste attend', async () => {
  for (const [cle, valeur] of [['arret_urgence', true], ['execution.active', false]]) {
    const w = monde();
    const d = await troisReglages(w);
    const r = ok(await appel(w, acteur(w.m), 'actions_recapitulatif', { action_ids: d.map(x => x.action_id) }));
    // Le titulaire coupe pendant l'exécution du n° 1 (après son écriture).
    const ecrire = w.pont.appeler;
    w.pont.appeler = async (h, a) => { const x = await ecrire(h, a); w.m.t.reglages.set(cle, valeur); return x; };
    const l = ok(await appel(w, acteur(w.m), 'actions_confirmer_lot', { empreinte_lot: r.empreinte_lot, lot: r.lot }));
    assert.equal(l.executees, 1, cle);
    assert.equal(l.echec, 0);
    assert.equal(l.non_tentees, 2);
    assert.equal(l.coupee_en_cours, true);
    assert.deepEqual(l.resultats.map(x => x.statut), ['executee', 'en_attente', 'en_attente']);
    assert.ok(l.resultats.slice(1).every(x => x.note === 'non tentée : exécution coupée en cours de lot'));
    assert.deepEqual(w.ecritures.map(e => e.corps.cle), ['achats.minimum_tournee_eur'], 'rien écrit après la coupure');
    assert.ok(d.slice(1).every(x => w.m.t.actions.get(x.action_id).statut === 'en_attente'));
  }
  // Réglages illisibles en cours de lot : arrêt (jamais d'exécution sur des réglages périmés).
  const w = monde();
  const d = await troisReglages(w);
  const r = ok(await appel(w, acteur(w.m), 'actions_recapitulatif', { action_ids: d.map(x => x.action_id) }));
  const env = { acteur: acteur(w.m), outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: w.m, config: C, reglages: await w.m.reglages(), pont: w.pont, maintenant: new Date(), db: w.db } };
  w.m.reglages = async () => { throw new Error('base indisponible'); };
  const l = (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'actions_confirmer_lot', arguments: { empreinte_lot: r.empreinte_lot, lot: r.lot } } }, env)).result.structuredContent.donnees;
  assert.equal(l.executees, 0);
  assert.equal(l.non_tentees, 3);
  assert.equal(w.ecritures.length, 0);
  // Un type retiré de la conversation pendant le lot : les réglages frais sont passés à confirmerAction → refusé.
  const w3 = monde();
  const d3 = await troisReglages(w3);
  const r3 = ok(await appel(w3, acteur(w3.m), 'actions_recapitulatif', { action_ids: d3.map(x => x.action_id) }));
  const ecrire3 = w3.pont.appeler;
  w3.pont.appeler = async (h, a) => { const x = await ecrire3(h, a); w3.m.t.reglages.set('actions.supply.parametre.conversation', false); return x; };
  const l3 = ok(await appel(w3, acteur(w3.m), 'actions_confirmer_lot', { empreinte_lot: r3.empreinte_lot, lot: r3.lot }));
  assert.equal(l3.executees, 1);
  assert.deepEqual(w3.ecritures.map(e => e.corps.cle), ['achats.minimum_tournee_eur']);
  assert.match(String(l3.resultats[1].erreur), /non autorisée/);
});

test('types sensibles : jamais dans le lot (back-office), et un lot qui en contiendrait un est refusé', async () => {
  const w = monde({ ...OUVERT, 'actions.produit.prix.conversation': false });
  const d = await troisReglages(w);
  // Une action d'un type non autorisé en conversation (créée directement, comme par produit_preparer_prix).
  const sensible = await w.m.creerAction({ type: 'produit.prix', niveau: 3, params: { product_id: 'x', prix: 9.9 }, empreinte: 'b'.repeat(64), resume: 'Prix', consequences: [], montant_minor: 990, devise: 'EUR', version_objet: null, user_id: KIERON, client_id: 'c', expire_le: new Date(Date.now() + 600_000).toISOString(), cle_idempotence: null });
  const r = ok(await appel(w, acteur(w.m), 'actions_recapitulatif', { action_ids: [...d.map(x => x.action_id), sensible.id] }));
  assert.equal(r.confirmables_ici, 3);
  assert.equal(r.ailleurs, 1);
  const s = r.actions.find(x => x.action_id === sensible.id);
  assert.equal(s.confirmable_ici, false);
  assert.match(s.raison_non_confirmable, /non autorisée/);
  assert.match(s.lien_back_office, /\/admin\/mcp\?action=/);
  assert.ok(!r.lot.some(x => x.action_id === sensible.id));
  const force = [...r.lot, { action_id: sensible.id, empreinte: sensible.empreinte }];
  const x = await appel(w, acteur(w.m), 'actions_confirmer_lot', { empreinte_lot: actions.empreinteLot(force), lot: force });
  assert.equal(x.isError, true);
  assert.match(x.content[0].text, /Rien exécuté : n° 4 \(produit\.prix\) : Confirmation dans la conversation non autorisée/);
  assert.equal(w.ecritures.length, 0);
});

test('portée du lecteur : sans la finance, un récapitulatif de réglages ne montre que les titres et rien n’est confirmable', async () => {
  const w = monde();
  const d = await troisReglages(w);
  const sans = acteur(w.m, { finance: false });
  const r = ok(await appel(w, sans, 'actions_recapitulatif', { action_ids: d.map(x => x.action_id) }));
  assert.equal(r.confirmables_ici, 0);
  assert.equal(r.empreinte_lot, null);
  assert.ok(r.actions.every(x => /détail visible avec la portée finance/.test(x.resume) && x.consequences.length === 0));
  assert.ok(r.actions.every(x => /Portée finance requise/.test(x.raison_non_confirmable)));
  assert.doesNotMatch(balayable(r), /575|1500|1000|500|4\.5/);
  const lot = d.map(x => ({ action_id: x.action_id, empreinte: x.empreinte }));
  const x = await appel(w, sans, 'actions_confirmer_lot', { empreinte_lot: actions.empreinteLot(lot), lot });
  assert.equal(x.isError, true);
  assert.match(x.content[0].text, /Portée finance requise/);
  assert.doesNotMatch(balayable(x.content[0].text), /575|1500|1000/);
  assert.equal(w.ecritures.length, 0);
});

test('exécution coupée, autre personne, niveau 2 : rien', async () => {
  const w = monde({ 'execution.active': false, 'actions.supply.parametre.conversation': true });
  const d = await troisReglages(w);
  const r = ok(await appel(w, acteur(w.m), 'actions_recapitulatif', { action_ids: d.map(x => x.action_id) }));
  assert.equal(r.execution_active, false);
  assert.equal(r.confirmables_ici, 0);
  assert.ok(r.actions.every(x => /execution\.active/.test(x.raison_non_confirmable)));
  const lot = d.map(x => ({ action_id: x.action_id, empreinte: x.empreinte }));
  const coupe = await appel(w, acteur(w.m), 'actions_confirmer_lot', { empreinte_lot: actions.empreinteLot(lot), lot });
  assert.match(coupe.content[0].text, /Exécution coupée/);
  const autre = await appel(w, acteur(w.m, { userId: VICTORIA, finance: false, niveau: 2 }), 'actions_recapitulatif', { action_ids: [d[0].action_id] });
  assert.equal(autre.isError, true);
  assert.match(autre.content[0].text, /introuvable/i);
  const n2 = await appel(w, acteur(w.m, { niveau: 2 }), 'actions_confirmer_lot', { empreinte_lot: actions.empreinteLot(lot), lot });
  assert.equal(n2.isError, true);
  assert.equal(w.ecritures.length, 0);
});
