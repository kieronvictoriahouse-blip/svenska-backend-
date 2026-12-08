import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON } from './magasin-memoire.mjs';

/* Note n° 4 du titulaire (recette du 8/12, 14 h) : « les actions expirées s'affichent encore en_attente dans
   actions_lister ». En base, une action n'est marquée « expiree » qu'à une tentative de confirmation ; toute
   lecture doit pourtant la montrer expirée dès son échéance : statut « expiree », sans empreinte, non
   confirmable, hors du filtre « en_attente » et de la liste « à confirmer » du back-office. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const actions = charger('src/lib/mcp/actions.ts');
const admin = charger('src/lib/mcp/administration.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');

const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const REGLAGES = { 'execution.active': true, 'actions.produit.fiche.conversation': true };

const acteur = (m) => { const p = m.t.profils.get(KIERON); return { userId: KIERON, libelle: p.libelle, emailMasque: null, clientId: 'c-k', assistant: 'claude', niveau: 3, domaines: new Set(p.domaines), outilsInterdits: new Set(), natureJeton: 'acces' }; };
async function appel(m, nom, args) {
  const env = { acteur: acteur(m), outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: m, config: C, reglages: await m.reglages(), pont: null, maintenant: new Date(), db: null } };
  const r = (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: nom, arguments: args } }, env)).result;
  assert.equal(r.isError, false, r.content?.[0]?.text);
  return r.structuredContent.donnees;
}
const creer = (m, expireDans, cree) => m.creerAction({ type: 'produit.fiche', niveau: 3, params: { product_id: 'p', champs: { desc_fr: 'x' } }, empreinte: (expireDans > 0 ? 'c' : 'd').repeat(64), resume: 'Textes de fiche', consequences: [], montant_minor: null, devise: null, version_objet: 'v', user_id: KIERON, client_id: 'c-k', expire_le: new Date(Date.now() + expireDans).toISOString(), cle_idempotence: null })
  .then(a => { if (cree) { a.cree_le = cree; m.t.actions.get(a.id).cree_le = cree; } return a; });

test('statutLu : en attente à l’échéance passée → expirée ; les autres statuts ne changent pas', () => {
  const passe = new Date(Date.now() - 1).toISOString(), futur = new Date(Date.now() + 60_000).toISOString();
  assert.equal(actions.statutLu({ statut: 'en_attente', expire_le: passe }), 'expiree');
  assert.equal(actions.statutLu({ statut: 'en_attente', expire_le: futur }), 'en_attente');
  for (const s of ['en_cours', 'executee', 'echec', 'annulee', 'expiree']) assert.equal(actions.statutLu({ statut: s, expire_le: passe }), s);
});

test('actions_lister et action_consulter : l’action échue se lit « expiree », sans empreinte, non confirmable ; filtres sur le statut lu', async () => {
  const m = magasinMemoire({ reglages: REGLAGES }); profils(m);
  const vivante = await creer(m, 600_000, '2026-12-08T13:00:00Z');
  const echue = await creer(m, -60_000, '2026-12-08T14:05:00Z');
  const marquee = await creer(m, -60_000, '2026-12-08T08:20:00Z');
  await m.terminerAction(marquee.id, 'expiree', null, 'expirée avant confirmation');

  const tout = await appel(m, 'actions_lister', {});
  const e = tout.find(x => x.action_id === echue.id);
  assert.equal(e.statut, 'expiree');
  assert.equal(e.empreinte, undefined);
  assert.equal(e.confirmable_ici, false);
  const v = tout.find(x => x.action_id === vivante.id);
  assert.equal(v.statut, 'en_attente');
  assert.equal(v.confirmable_ici, true);
  assert.match(v.empreinte, /^c{64}$/);

  assert.deepEqual((await appel(m, 'actions_lister', { statut: 'en_attente' })).map(x => x.action_id), [vivante.id]);
  assert.deepEqual((await appel(m, 'actions_lister', { statut: 'expiree' })).map(x => x.action_id), [echue.id, marquee.id], 'échue et déjà marquée, les plus récentes d’abord');
  assert.equal((await appel(m, 'action_consulter', { action_id: echue.id })).statut, 'expiree');
  // Rien n'est écrit par une lecture : la base garde « en_attente » jusqu'à une tentative de confirmation.
  assert.equal(m.t.actions.get(echue.id).statut, 'en_attente');
});

test('back-office : l’action échue s’affiche « expiree », sans empreinte, donc hors de la liste « à confirmer »', async () => {
  const m = magasinMemoire(); profils(m);
  const ligne = (id, statut, expire_le) => ({ id, type: 'produit.fiche', niveau: 3, resume: 'Textes', consequences: [], montant_minor: null, user_id: KIERON, client_id: 'c-k', statut, cree_le: '2026-12-08T14:05:00Z', expire_le, confirme_le: null, canal: null, execute_le: null, erreur: null, empreinte: 'e'.repeat(64) });
  const lignes = [ligne('a1', 'en_attente', new Date(Date.now() - 60_000).toISOString()), ligne('a2', 'en_attente', new Date(Date.now() + 600_000).toISOString())];
  const chaine = (data) => { const ch = { select: () => ch, eq: () => ch, is: () => ch, in: () => ch, gt: () => ch, gte: () => ch, order: () => ch, limit: () => ch, then: (ok) => ok({ data: structuredClone(data), error: null }) }; return ch; };
  const vide = chaine([]);
  const mcp = { from: (t) => (t === 'actions' ? chaine(lignes) : vide) };
  const deps = { magasin: m, config: C, mcp, auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } }, db: { from: () => vide }, outils: [], administrateurs: ['titulaire@exemple.test'], pontPour: () => ({}) };
  const e = await admin.etatEcran({ id: KIERON, email: 'titulaire@exemple.test' }, deps);
  const a = (e.json ?? e).actions;
  assert.equal(a.find(x => x.id === 'a1').statut, 'expiree');
  assert.equal(a.find(x => x.id === 'a1').empreinte, undefined);
  assert.equal(a.find(x => x.id === 'a2').statut, 'en_attente');
  assert.match(a.find(x => x.id === 'a2').empreinte, /^e{64}$/);
});
