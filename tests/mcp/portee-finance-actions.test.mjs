import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON, balayable } from './magasin-memoire.mjs';

/* Contre-audit Supply de ddcdd61 (I1/I2) : la portée finance se règle par
   assistant, les actions sont rangées par personne. Un assistant sans finance
   du même titulaire ne reçoit aucun chiffre préparé avec la finance, sur aucun
   chemin ; la clé d'idempotence reste par personne (une seule action réelle) ;
   l'assistant finance garde tout. Le premier test reprend la preuve de Supply. */
const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const actions = charger('src/lib/mcp/actions.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');
const ap = charger('src/lib/mcp/outils/approvisionnement.ts');
const { REGLE_VERSION: REGLE } = charger('src/lib/supply/commun.ts');
const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const GEKAS = '99999999-9999-4999-8999-000000000001';

function requete(lignes) {
  const filtres = [];
  const ch = {
    select: () => ch, order: () => ch, limit: () => ch,
    eq: (k, v) => { filtres.push(r => r[k] === v); return ch; },
    in: (k, vs) => { filtres.push(r => vs.includes(r[k])); return ch; },
    maybeSingle: () => Promise.resolve({ data: lignes().filter(x => filtres.every(f => f(x)))[0] ?? null, error: null }),
    ilike: (k, v) => { const p = String(v).replace(/%$/, '').toLowerCase(); filtres.push(r => String(r[k]).toLowerCase().startsWith(p)); return ch; },
    then: (ok, ko) => Promise.resolve({ data: lignes().filter(x => filtres.every(f => f(x))), error: null }).then(ok, ko),
  };
  return ch;
}
// Chiffres du moteur factice : budget 600 € (S07), dépense 123,45 €. Dates, identifiants et empreintes retirés avant la recherche.
const chiffres = (r) => balayable(r).match(/600|123[.,]45/g);

function monde() {
  const m = magasinMemoire({ reglages: { 'execution.active': true } }); profils(m);
  const tables = { contacts: [{ id: GEKAS, company: 'Gekas Ullared', type: 'supplier', is_active: true }] };
  ap.dependances.simulerAchat = async () => ({ prop: { statut: 'proposee', budget: 600, depense: 123.45, choix: [{ id: 'p1', enveloppe: 'reassort', quantite: 6 }], exclus: [], enveloppes: {}, motif: 'ok' }, minimum: 575, noms: {} });
  const faits = [{ boutique_id: 'sc', cle: 'achats.budget', regle_version: REGLE, montant_minor: 60000, statut: 'ok', maj_le: new Date().toISOString() }];
  const db = { from: (t) => requete(() => tables[t] || []), schema: (s) => ({ from: (t) => requete(() => (s === 'supply' && t === 'faits' ? faits : [])) }) };
  const pont = { appeler: async (_h, a) => (a.chemin === '/api/supply/achats' && a.methode === 'POST' ? { statut: 201, json: { ok: true, id: 41, statut: 'proposee', choix: [1] } } : { statut: 404, json: {} }) };
  const p = m.t.profils.get(KIERON);
  const sans = [...p.domaines].filter(x => x !== 'finance');
  const act = (clientId, assistant, domaines) => ({ userId: KIERON, libelle: p.libelle, emailMasque: null, clientId, assistant, niveau: 3, domaines: new Set(domaines), outilsInterdits: new Set(), natureJeton: 'acces' });
  const CLAUDE = act('c-claude', 'claude', [...sans, 'finance']), CHATGPT = act('c-chatgpt', 'chatgpt', sans);
  const brut = async (a, name, args) => {
    const env = { acteur: a, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: m, config: C, reglages: await m.reglages(), pont, maintenant: new Date(), db } };
    return (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, env)).result;
  };
  const outil = async (a, name, args) => { const r = await brut(a, name, args); assert.equal(r.isError, false, `${name} : ${r.content?.[0]?.text}`); return r; };
  return { m, db, pont, CLAUDE, CHATGPT, outil, brut };
}

test('Supply I1/I2 : un assistant sans finance ne reçoit aucun chiffre préparé avec la finance ; une seule action ; la finance garde tout', async () => {
  const { m, db, pont, CLAUDE, CHATGPT, outil } = monde();
  // 1. Préparation avec la finance : chiffres visibles (aucune capacité retirée).
  const f = await outil(CLAUDE, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Avec finance' });
  assert.ok(chiffres(f), 'l’assistant finance voit budget et dépense');
  const id = f.structuredContent.donnees.action_id;
  // 2. Reprise par la clé d'idempotence (même personne, même jour, même magasin) : même action, sans chiffre.
  const n = await outil(CHATGPT, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Sans finance' });
  assert.equal(n.structuredContent.donnees.action_id, id, 'clé par personne : la même action, jamais une deuxième');
  assert.equal(n.structuredContent.donnees.deja_preparee, true);
  assert.equal(n.structuredContent.donnees.contenu_masque, true);
  for (const k of ['resume', 'consequences', 'empreinte', 'montant_eur']) assert.ok(!(k in n.structuredContent.donnees), k);
  assert.equal(chiffres(n), null, 'I1 : reprise');
  // 3. Lister et consulter sans finance : sans chiffre. Avec la finance : chiffres.
  const l = await outil(CHATGPT, 'actions_lister', {});
  assert.equal(l.structuredContent.donnees.length, 1, 'une seule action');
  assert.equal(chiffres(l), null, 'I2 : actions_lister');
  const c = await outil(CHATGPT, 'action_consulter', { action_id: id });
  assert.equal(chiffres(c), null, 'I2 : action_consulter');
  for (const k of ['resume', 'consequences', 'empreinte', 'resultat', 'erreur', 'montant_eur']) assert.ok(!(k in c.structuredContent.donnees), k);
  assert.equal(c.structuredContent.donnees.confirmable_ici, false);
  assert.match(c.structuredContent.donnees.lien_back_office, /^https:\/\/admin\.exemple\.test\//);
  assert.ok(chiffres(await outil(CLAUDE, 'action_consulter', { action_id: id })), 'l’assistant finance consulte avec les chiffres');
  // 4. Après la confirmation au back-office : résultat consulté sans finance, sans chiffre.
  const ok = await actions.confirmerAction({ magasin: m, reglages: await m.reglages(), id, empreinte: f.structuredContent.donnees.empreinte, par: CLAUDE, canal: 'back_office', pontPour: () => pont, db });
  assert.equal(ok.ok, true, ok.raison);
  assert.equal(chiffres(await outil(CHATGPT, 'action_consulter', { action_id: id })), null, 'I2 : action exécutée consultée');
  assert.equal(chiffres(await outil(CHATGPT, 'actions_lister', { statut: 'executee' })), null, 'I2 : actions exécutées listées');
  assert.ok(chiffres(await outil(CLAUDE, 'actions_lister', { statut: 'executee' })), 'l’assistant finance garde le résultat');
});

test('portée finance : confirmation en conversation refusée à l’assistant sans finance, même avec l’empreinte', async () => {
  const { m, db, pont, CLAUDE, CHATGPT, outil, brut } = monde();
  // Type confirmable en conversation : seul le masquage peut refuser ici.
  m.t.reglages.set('actions.achats.proposition.conversation', true);
  const f = await outil(CLAUDE, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Avec finance' });
  const { action_id, empreinte } = f.structuredContent.donnees;
  const r = await brut(CHATGPT, 'action_confirmer', { action_id, empreinte });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /Confirmation refusée à cet assistant\. .*portée finance/);
  assert.equal(chiffres(r), null);
  // Couche actions seule, même refus.
  const k = await actions.confirmerAction({ magasin: m, reglages: await m.reglages(), id: action_id, empreinte, par: CHATGPT, canal: 'conversation', pontPour: () => pont, db });
  assert.equal(k.ok, false);
  assert.equal(k.code, 'refuse');
  assert.match(k.raison, /^Action préparée avec la portée finance/);
  assert.equal(m.t.actions.get(action_id).statut, 'en_attente');
  // Contrôle : le même type, confirmé en conversation par l'assistant finance, passe.
  const ok = await outil(CLAUDE, 'action_confirmer', { action_id, empreinte });
  assert.equal(ok.structuredContent.donnees.statut, 'executee');
});

test('portée finance : dans l’autre sens (sans finance d’abord, finance ensuite), rien ne change et rien n’est masqué', async () => {
  const { m, CLAUDE, CHATGPT, outil } = monde();
  const n = await outil(CHATGPT, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Sans finance' });
  assert.equal(chiffres(n), null);
  const id = n.structuredContent.donnees.action_id;
  assert.equal(m.t.actions.get(id).params.portee_finance, undefined);
  const f = await outil(CLAUDE, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Avec finance' });
  assert.equal(f.structuredContent.donnees.action_id, id);
  assert.equal(f.structuredContent.donnees.deja_preparee, true);
  assert.ok(!f.structuredContent.donnees.contenu_masque);
  assert.ok(typeof f.structuredContent.donnees.resume === 'string');
  // L'assistant sans finance lit toujours l'action qu'il a préparée (aucun chiffre n'y était).
  const c = await outil(CHATGPT, 'action_consulter', { action_id: id });
  assert.ok(!c.structuredContent.donnees.contenu_masque);
});

test('portée finance : la marque est dans l’empreinte (retirer la marque change l’empreinte)', async () => {
  const { m, CLAUDE, outil } = monde();
  const f = await outil(CLAUDE, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Avec finance' });
  const a = m.t.actions.get(f.structuredContent.donnees.action_id);
  assert.equal(a.params.portee_finance, true);
  const crypto = charger('src/lib/mcp/crypto.ts');
  const { portee_finance, ...sansMarque } = a.params;
  assert.notEqual(crypto.empreinteAction({ type: a.type, params: sansMarque, userId: a.user_id, montantMinor: a.montant_minor, versionObjet: a.version_objet }), a.empreinte);
  assert.equal(crypto.empreinteAction({ type: a.type, params: a.params, userId: a.user_id, montantMinor: a.montant_minor, versionObjet: a.version_objet }), a.empreinte);
});

test('portée finance : titres de propositions — montants masqués sans la finance, gardés avec', async () => {
  const { m, CLAUDE, CHATGPT, outil } = monde();
  await m.creerProposition({ type: 'fiche_textes', titre: 'Kanelbulle — marge visée 4 321,09 € sur la tournée', contenu: {}, user_id: KIERON, client_id: 'c-claude', assistant: 'claude' });
  const sans = await outil(CHATGPT, 'propositions_lister', {});
  assert.doesNotMatch(balayable(sans), /4 321/);
  assert.match(sans.structuredContent.donnees[0].titre, /\[montant\]/);
  const avec = await outil(CLAUDE, 'propositions_lister', {});
  assert.match(avec.structuredContent.donnees[0].titre, /4 321,09 €/);
});