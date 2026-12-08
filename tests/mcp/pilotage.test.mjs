import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON } from './magasin-memoire.mjs';

/* Point 3 du titulaire (8/12) : pilotage du back-office depuis l'assistant, toujours préparer → confirmer, par les
   routes existantes seulement. Base et pont factices : on vérifie ce qui serait transmis à chaque route, la relecture
   à la confirmation, la liste blanche des fournisseurs (exigences Conversion) et le cloisonnement finance. Montants
   fictifs. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const actions = charger('src/lib/mcp/actions.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');
const { DRAPEAUX } = charger('src/lib/conversion/drapeaux.ts');
const { CODES_INTERRUPTEUR } = charger('src/lib/conversion/interrupteurs.ts');
const pil = charger('src/lib/mcp/outils/pilotage.ts');

const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const GEKAS = '99999999-9999-4999-8999-000000000001';
const CLIENT = '99999999-9999-4999-8999-000000000002';
const HIER = new Date(Date.now() - 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const AVANT_HIER = new Date(Date.now() - 2 * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const DEMAIN = new Date(Date.now() + 2 * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

const selects = [];
function requete(lignes, table) {
  const filtres = [];
  const ch = {
    select: (cols) => { selects.push(`${table}:${cols}`); return ch; }, order: () => ch, limit: () => ch,
    eq: (k, v) => { filtres.push(r => r[k] === v); return ch; },
    in: (k, vs) => { filtres.push(r => vs.includes(r[k])); return ch; },
    ilike: (k, v) => { const p = String(v).replace(/%$/, '').toLowerCase(); filtres.push(r => String(r[k]).toLowerCase().startsWith(p)); return ch; },
    maybeSingle: () => Promise.resolve({ data: structuredClone(lignes().filter(x => filtres.every(f => f(x)))[0] ?? null), error: null }),
    then: (ok, ko) => Promise.resolve({ data: structuredClone(lignes().filter(x => filtres.every(f => f(x)))), error: null }).then(ok, ko),
  };
  return ch;
}

function monde({ parametres = [], interrupteurs = [], reglages = {} } = {}) {
  const m = magasinMemoire({ reglages: { 'execution.active': true, ...reglages } }); profils(m);
  const tables = {
    contacts: [
      { id: GEKAS, type: 'supplier', company: 'Gekås Ullared', email: 'achat@exemple.test', is_active: true, lang: 'sv', updated_at: '2026-12-01T10:00:00Z', website: null, city: 'Ullared', country: 'Suède', lead_time_days: 3, notes: null, min_order_sek: 1000, free_shipping_sek: 2000 },
      { id: CLIENT, type: 'client', company: 'Client Test', email: 'client@exemple.test', is_active: true, updated_at: '2026-12-01T10:00:00Z' },
    ],
    conversion_interrupteurs: interrupteurs,
  };
  const supply = { parametres: parametres.map(p => ({ boutique_id: 'sc', modifie_par: 'admin:x', modifie_le: '2026-12-07T10:00:00Z', ...p })) };
  const appels = []; const lectures = [];
  // Lecture transport (GET, lecture seule) : tournées commençant hier et avant-hier ; jamais comptée dans les écritures.
  const tournees = [{ du: HIER, au: HIER, bons: ['PO-1'], magasins: ['GEKAS'] }, { du: AVANT_HIER, au: AVANT_HIER, bons: ['PO-0'], magasins: ['Willys'] }];
  // etat.muette : la route répond « ok » sans rien écrire (écriture perdue) — pour la vérification du résultat (8/12).
  const etat = { muette: false };
  const pont = {
    async appeler(_h, appel) {
      if (appel.chemin === '/api/supply/transport') { lectures.push(appel); return { statut: 200, json: { entrant: { tournees } } }; }
      appels.push(structuredClone(appel));
      // Les routes factices écrivent comme les vraies : la relecture après exécution lit ce qu'elles ont écrit.
      if (appel.chemin === '/api/supply/parametres') {
        if (!etat.muette) {
          const ligne = supply.parametres.find(p => p.cle === appel.corps.cle);
          if (ligne) ligne.valeur = structuredClone(appel.corps.valeur);
          else supply.parametres.push({ boutique_id: 'sc', cle: appel.corps.cle, valeur: structuredClone(appel.corps.valeur), modifie_par: 'mcp:x', modifie_le: new Date().toISOString() });
        }
        return { statut: 200, json: { ok: true, cle: appel.corps.cle, valeur: appel.corps.valeur } };
      }
      if (appel.chemin.startsWith('/api/contacts/')) {
        const c = tables.contacts.find(x => x.id === appel.params.id);
        if (c && !etat.muette) Object.assign(c, structuredClone(appel.corps), { updated_at: new Date().toISOString() });
        return { statut: 200, json: { contact: { id: appel.params.id, email: 'achat@exemple.test', min_order_sek: 999 } } };
      }
      if (appel.chemin === '/api/admin/conversion-drapeaux') {
        if (!etat.muette) {
          const i = tables.conversion_interrupteurs.find(x => x.code === appel.corps.code);
          if (i) Object.assign(i, { actif: appel.corps.actif, modifie_le: new Date().toISOString() });
          else tables.conversion_interrupteurs.push({ boutique_id: 'sc', code: appel.corps.code, actif: appel.corps.actif, decision: 'go_conditions', modifie_le: new Date().toISOString() });
        }
        return { statut: 200, json: { ok: true, interrupteur: { code: appel.corps.code, actif: appel.corps.actif } } };
      }
      return { statut: 404, json: {} };
    },
  };
  const db = { from: (t) => requete(() => tables[t] || [], t), schema: (s) => ({ from: (t) => requete(() => (s === 'supply' ? supply[t] || [] : []), `${s}.${t}`) }) };
  return { m, tables, supply, appels, lectures, tournees, db, pont, etat };
}

function acteur(m, domaines, niveau = 3) {
  const p = m.t.profils.get(KIERON);
  return { userId: KIERON, libelle: p.libelle, emailMasque: null, clientId: 'c-k', assistant: 'claude', niveau, domaines: new Set(domaines || p.domaines), outilsInterdits: new Set(), natureJeton: 'acces' };
}
const FIN = ['direction', 'achats', 'finance', 'conversion', 'actions'];
const SANS = ['direction', 'achats', 'conversion', 'actions'];
async function appel(w, a, nom, args) {
  const env = { acteur: a, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: w.m, config: C, reglages: await w.m.reglages(), pont: w.pont, maintenant: new Date(), db: w.db } };
  return (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: nom, arguments: args } }, env)).result;
}
const confirmer = async (w, d, par) => actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: d.action_id, empreinte: d.empreinte, par: par ?? acteur(w.m, FIN), canal: 'back_office', pontPour: () => w.pont, db: w.db });

test('réglage Supply : aperçu avant/après, rien écrit à la préparation, une écriture par la route Supply à la confirmation', async () => {
  const w = monde({ parametres: [{ cle: 'achats.minimum_tournee_eur', valeur: 500 }] });
  const r = await appel(w, acteur(w.m, FIN), 'parametres_preparer', { cle: 'achats.minimum_tournee_eur', valeur_json: '575', motif: 'Seuil de rentabilité de la tournée' });
  assert.equal(r.isError, false, r.content[0].text);
  const d = r.structuredContent.donnees;
  assert.equal(d.avant, 500);
  assert.equal(d.apres, 575);
  assert.equal(w.appels.length, 0);
  const c = await confirmer(w, d);
  assert.equal(c.ok, true, c.raison);
  assert.deepEqual(w.appels, [{ methode: 'POST', chemin: '/api/supply/parametres', corps: { cle: 'achats.minimum_tournee_eur', valeur: 575 } }]);
  assert.deepEqual(c.action.resultat, { cle: 'achats.minimum_tournee_eur', enregistre: true, relu_conforme: true });
  assert.equal(w.supply.parametres[0].valeur, 575, 'relu en base après l’écriture');
});

test('vérification du résultat (8/12) : écriture perdue ou interrupteur resté dans l’autre état → échec explicite, sans valeur', async () => {
  // Réglage : la route répond ok mais rien n'est écrit.
  const w = monde({ parametres: [{ cle: 'achats.minimum_tournee_eur', valeur: 500 }] });
  const d = (await appel(w, acteur(w.m, FIN), 'parametres_preparer', { cle: 'achats.minimum_tournee_eur', valeur_json: '575', motif: 'Seuil' })).structuredContent.donnees;
  w.etat.muette = true;
  const c = await confirmer(w, d);
  assert.equal(c.ok, false);
  assert.match(c.raison, /écrit, mais la relecture diffère .*Supply → Paramètres/);
  assert.doesNotMatch(c.raison, /575|500/);
  assert.equal(w.m.t.actions.get(d.action_id).statut, 'echec');
  // Voyages : même contrôle sur l'objet entier.
  const v = monde();
  const dv = (await appel(v, acteur(v.m, FIN), 'logistique_preparer_voyage', { jour: HIER, type: 'professionnel', transport: 'vehicule', motif: 'Tournée' })).structuredContent.donnees;
  v.etat.muette = true;
  const cv = await confirmer(v, dv);
  assert.equal(cv.ok, false);
  assert.match(cv.raison, /relecture diffère .*voyages/);
  // Interrupteur : relu dans l'état demandé, sinon échec.
  const code = CODES_INTERRUPTEUR[0];
  const i = monde({ interrupteurs: [{ boutique_id: 'sc', code, actif: true, decision: 'go', modifie_le: '2026-12-07T10:00:00Z' }] });
  const di = (await appel(i, acteur(i.m, SANS), 'conversion_preparer_interrupteur', { code, actif: false, motif: 'Pause' })).structuredContent.donnees;
  i.etat.muette = true;
  const ci = await confirmer(i, di, acteur(i.m, SANS));
  assert.equal(ci.ok, false);
  assert.match(ci.raison, /interrupteur relu n’est pas dans l’état demandé/);
  // Fournisseur : la route peut normaliser un texte → écart signalé par le NOM du champ, l'action reste exécutée.
  const f = monde();
  const df = (await appel(f, acteur(f.m, FIN), 'fournisseur_preparer_modification', { nom: 'Gekås', notes: 'Commander le lundi', min_order_sek: 1500, motif: 'Délai' })).structuredContent.donnees;
  f.etat.muette = true;
  const cf = await confirmer(f, df);
  assert.equal(cf.ok, true, cf.raison);
  assert.deepEqual(cf.action.resultat, { fournisseur_id: GEKAS, champs_modifies: ['min_order_sek', 'notes'], relu_conforme: false, champs_relus_differents: ['min_order_sek', 'notes'] });
  assert.doesNotMatch(JSON.stringify(cf.action.resultat), /1500|1000|lundi/);
});

test('pas de double saisie (8/12) : dettes et solde bancaire refusés quand Odoo ou le relevé importé les fournissent déjà', async () => {
  const { REGLE_VERSION } = charger('src/lib/supply/commun.ts');
  const fait = (cle, statut, source, periode_fin) => ({ boutique_id: 'sc', regle_version: REGLE_VERSION, cle, statut, source, periode_fin, maj_le: '2026-12-08T05:45:00Z' });
  const prep = (w, cle, valeur) => appel(w, acteur(w.m, FIN), 'parametres_preparer', { cle, valeur_json: JSON.stringify(valeur), motif: 'Saisie du relevé' });

  // Dettes : Odoo a répondu → la saisie ne serait jamais utilisée.
  const w = monde();
  w.supply.faits = [fait('achats.dettes_fournisseurs', 'reel', 'Odoo (pièces non soldées)', HIER)];
  const d = await prep(w, 'tresorerie.dettes_fournisseurs', { eur: 812.4, au: HIER });
  assert.equal(d.isError, true);
  assert.match(d.content[0].text, /viennent déjà d’Odoo .*secours.*Rien préparé/);
  assert.doesNotMatch(d.content[0].text, /812/);
  // Odoo n'a jamais répondu (fait manquant) ou aucun fait : saisie de secours permise.
  w.supply.faits = [fait('achats.dettes_fournisseurs', 'manquant', 'Odoo : aucun retour du connecteur', null)];
  assert.equal((await prep(w, 'tresorerie.dettes_fournisseurs', { eur: 812.4, au: HIER })).isError, false);
  const w0 = monde();
  assert.equal((await prep(w0, 'tresorerie.dettes_fournisseurs', { eur: 812.4, au: HIER })).isError, false);

  // Banque : journal Odoo daté d'hier → saisie d'hier ou d'avant-hier non retenue ; saisie d'aujourd'hui retenue (note).
  const b = monde();
  b.supply.odoo_agregats = [{ boutique_id: 'sc', cle: 'banque.solde', au: HIER }];
  for (const jour of [HIER, AVANT_HIER]) {
    const r = await prep(b, 'tresorerie.banque_releve', { eur: 2345.6, au: jour });
    assert.equal(r.isError, true, jour);
    assert.match(r.content[0].text, new RegExp(`journal Banque d’Odoo, daté du ${HIER} : une saisie datée du ${jour} ne serait pas retenue`));
    assert.doesNotMatch(r.content[0].text, /2345|2 345/);
  }
  const auj = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
  const ok = await prep(b, 'tresorerie.banque_releve', { eur: 2345.6, au: auj });
  assert.equal(ok.isError, false, ok.content[0].text);
  assert.ok(ok.structuredContent.donnees.consequences.some(c => c.includes(`plus récente que le journal Banque d’Odoo (${HIER})`)));
  // Relevé importé plus récent qu'Odoo : c'est lui qui sert de référence.
  const i = monde();
  i.supply.odoo_agregats = [{ boutique_id: 'sc', cle: 'banque.solde', au: AVANT_HIER }];
  i.supply.faits = [fait('tresorerie.banque_releve', 'reel', 'relevé importé', HIER)];
  assert.match((await prep(i, 'tresorerie.banque_releve', { eur: 10, au: HIER })).content[0].text, /relevé importé, daté du/);
  // Aucune source connectée : la saisie reste le seul moyen.
  assert.equal((await prep(monde(), 'tresorerie.banque_releve', { eur: 10, au: HIER })).isError, false);
  // Source illisible : saisie de secours, dite telle.
  const x = monde();
  const schema = x.db.schema;
  x.db.schema = (s) => ({ from: (t) => (t === 'faits' || t === 'odoo_agregats' ? { select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'x' } }) }), maybeSingle: async () => ({ data: null, error: { message: 'x' } }) }) }) }) } : schema(s).from(t)) });
  const s = await prep(x, 'tresorerie.banque_releve', { eur: 10, au: HIER });
  assert.equal(s.isError, false, s.content[0].text);
  assert.ok(s.structuredContent.donnees.consequences.some(c => /illisibles : saisie de secours/.test(c)));
  // Les autres réglages ne sont pas concernés.
  const r = monde();
  r.supply.faits = [fait('achats.dettes_fournisseurs', 'reel', 'Odoo (pièces non soldées)', HIER)];
  assert.equal((await prep(r, 'tresorerie.reserve_eur', 1500)).isError, false);
});

test('réglage Supply : valeur refusée par validerParametre dès la préparation ; clé hors liste refusée par le schéma', async () => {
  const w = monde();
  const r = await appel(w, acteur(w.m, FIN), 'parametres_preparer', { cle: 'achats.repartition', valeur_json: '{"reassort":0.9,"croissance":0.3,"tests":0.1}', motif: 'Essai' });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /Valeur refusée par Supply : répartition invalide/);
  const h = await appel(w, acteur(w.m, FIN), 'parametres_preparer', { cle: 'stripe.ecarts_expliques', valeur_json: '{}', motif: 'Essai' });
  assert.equal(h.isError, true);
  const j = await appel(w, acteur(w.m, FIN), 'parametres_preparer', { cle: 'tresorerie.reserve_eur', valeur_json: '{nope', motif: 'Essai' });
  assert.match(j.content[0].text, /JSON invalide/);
  assert.equal(w.m.t.actions.size, 0);
});

test('réglage Supply : changé entre la préparation et la confirmation → rien écrit', async () => {
  const w = monde({ parametres: [{ cle: 'tresorerie.reserve_eur', valeur: 1000 }] });
  const d = (await appel(w, acteur(w.m, FIN), 'parametres_preparer', { cle: 'tresorerie.reserve_eur', valeur_json: '1500', motif: 'Réserve de sécurité' })).structuredContent.donnees;
  w.supply.parametres[0].valeur = 1200;   // modifié entre-temps depuis l'écran
  const c = await confirmer(w, d);
  assert.equal(c.ok, false);
  assert.match(c.raison, /a changé depuis la préparation/);
  assert.equal(w.appels.length, 0);
});

test('réglage jamais saisi : « absent » est une version ; saisi entre-temps → refusé', async () => {
  const w = monde();
  const d = (await appel(w, acteur(w.m, FIN), 'parametres_preparer', { cle: 'conversion.garde_fou_rentabilite', valeur_json: '{"plancher_contribution_eur":3.5}', motif: 'Plancher des offres' })).structuredContent.donnees;
  assert.equal(d.avant, null);
  w.supply.parametres.push({ boutique_id: 'sc', cle: 'conversion.garde_fou_rentabilite', valeur: { plancher_contribution_eur: 2 } });
  assert.equal((await confirmer(w, d)).ok, false);
  assert.equal(w.appels.length, 0);
});

test('cloisonnement : sans la portée finance, outils de réglage refusés, action financière réduite à son titre, confirmation refusée', async () => {
  // Confirmation dans la conversation autorisée pour ce type : même ainsi, jamais par un assistant sans la finance.
  const w = monde({ parametres: [{ cle: 'tresorerie.reserve_eur', valeur: 1000 }], reglages: { 'actions.supply.parametre.conversation': true } });
  for (const nom of ['parametres_lire', 'parametres_preparer', 'logistique_preparer_voyage']) {
    const r = await appel(w, acteur(w.m, SANS), nom, nom === 'parametres_lire' ? {} : { cle: 'tresorerie.reserve_eur', valeur_json: '1', motif: 'x', jour: HIER });
    assert.equal(r.isError, true, nom);
    assert.match(r.content[0].text, /[Ff]inance/);
  }
  // Préparée par l'assistant qui a la finance, relue par un assistant de la même personne sans elle.
  const d = (await appel(w, acteur(w.m, FIN), 'parametres_preparer', { cle: 'tresorerie.reserve_eur', valeur_json: '4321', motif: 'Réserve' })).structuredContent.donnees;
  const l = (await appel(w, acteur(w.m, SANS), 'actions_lister', {})).structuredContent.donnees;
  const vue = JSON.stringify(l);
  assert.doesNotMatch(vue, /4321|1000|reserve_eur/);
  assert.match(vue, /détail visible avec la portée finance/);
  assert.equal(l.find(x => x.action_id === d.action_id).confirmable_ici, false);
  const c = await confirmer(w, d, acteur(w.m, SANS));
  assert.equal(c.ok, false);
  assert.match(c.raison, /Portée finance requise/);
  assert.equal(w.appels.length, 0);
  // Avec la finance : tout est visible, et confirmable dans la conversation.
  const lf = (await appel(w, acteur(w.m, FIN), 'actions_lister', {})).structuredContent.donnees;
  assert.match(JSON.stringify(lf), /4321/);
  assert.equal(lf.find(x => x.action_id === d.action_id).confirmable_ici, true);
  // Même valeur que l'enregistrée : rien à préparer.
  const meme = await appel(w, acteur(w.m, FIN), 'parametres_preparer', { cle: 'tresorerie.reserve_eur', valeur_json: '1000', motif: 'Essai' });
  assert.match(meme.content[0].text, /déjà cette valeur/);
});

test('parametres_lire : valeurs enregistrées et réglages absents', async () => {
  const w = monde({ parametres: [{ cle: 'economie.couts_par_commande', valeur: { emballage_web_eur: 0.8 } }, { cle: 'cle.hors.liste', valeur: 1 }] });
  const d = (await appel(w, acteur(w.m, FIN), 'parametres_lire', {})).structuredContent.donnees;
  assert.deepEqual(d.find(x => x.cle === 'economie.couts_par_commande').valeur, { emballage_web_eur: 0.8 });
  assert.equal(d.find(x => x.cle === 'tresorerie.reserve_eur').absent, true);
  assert.ok(!d.some(x => x.cle === 'cle.hors.liste'));
});

test('voyage : l’objet entier est relu, le jour ajouté, les autres voyages conservés ; mixte sans part accepté', async () => {
  const w = monde({ parametres: [{ cle: 'transport.voyages', valeur: { [AVANT_HIER]: { type: 'professionnel', transport: 'vehicule', part_pro: null, note: null } } }] });
  const r = await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: HIER, type: 'mixte', transport: 'vehicule', motif: 'Gekås + visite familiale' });
  assert.equal(r.isError, false, r.content[0].text);
  const c = await confirmer(w, r.structuredContent.donnees);
  assert.equal(c.ok, true, c.raison);
  assert.equal(w.appels.length, 1);
  assert.equal(w.appels[0].corps.cle, 'transport.voyages');
  assert.deepEqual(Object.keys(w.appels[0].corps.valeur).sort(), [AVANT_HIER, HIER].sort());
  assert.deepEqual(w.appels[0].corps.valeur[AVANT_HIER], { type: 'professionnel', transport: 'vehicule', part_pro: null, note: null });
  assert.deepEqual(w.appels[0].corps.valeur[HIER], { type: 'mixte', transport: 'vehicule' });
});

// Jours calendaires à Paris, calculés sur la date (pas en millisecondes) : pas de bascule à minuit ni au changement d'heure.
const AUJ = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const jourPlus = (n) => new Date(Date.parse(AUJ + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

test('voyage (Supply 8/12) : départ prévu accepté jusqu’à J+180, refusé à J+181 ; retrait d’un jour absent refusé ; ajout concurrent → rien écrit', async () => {
  const w = monde();
  const prevu = await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: DEMAIN, type: 'professionnel', transport: 'colis', motif: 'Essai' });
  assert.equal(prevu.isError, false, prevu.content[0].text);
  assert.match(JSON.stringify(prevu.structuredContent.donnees), /Départ prévu : le voyage sera rattaché à la tournée/);
  const limite = await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: jourPlus(180), type: 'professionnel', transport: 'colis', motif: 'Essai' });
  assert.equal(limite.isError, false, limite.content[0].text);
  const f = await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: jourPlus(181), type: 'professionnel', transport: 'colis', motif: 'Essai' });
  assert.equal(f.isError, true);
  assert.match(f.content[0].text, /Voyage refusé par Supply : date de voyage invalide ou à plus de 180 jours/);
  const x = await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: HIER, retirer: true, motif: 'Essai' });
  assert.match(x.content[0].text, /rien à retirer/);
  const d = (await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: HIER, type: 'professionnel', transport: 'colis', motif: 'Essai' })).structuredContent.donnees;
  w.supply.parametres.push({ boutique_id: 'sc', cle: 'transport.voyages', valeur: { [AVANT_HIER]: { type: 'personnel', transport: 'vehicule' } } });
  assert.equal((await confirmer(w, d)).ok, false, 'un voyage ajouté entre-temps ne serait pas écrasé');
  assert.equal(w.appels.length, 0);
});

test('voyage (Supply F3, 8/12) : règle voyageAccepte de Supply ; une date passée de plus de 30 jours hors tournée est refusée avec les tournées connues ; retirer reste permis', async () => {
  const w = monde({ parametres: [{ cle: 'transport.voyages', valeur: { '2026-11-01': { type: 'professionnel', transport: 'vehicule' } } }] });
  w.tournees.splice(1, 1);   // une seule tournée connue : celle qui commence hier
  // Jour de trajet à J−4 avant une tournée de J−1 : dans les 30 jours (bons pas encore rattachés) → accepté.
  const jourTrajet = jourPlus(-4);
  const trajet = await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: jourTrajet, type: 'professionnel', transport: 'vehicule', motif: 'Trajet Gekås' });
  assert.equal(trajet.isError, false, trajet.content[0].text);
  const nActions = w.m.t.actions.size;
  // Plus de 30 jours en arrière, hors de toute tournée → refusé, avec la liste des tournées et le rappel des 180 jours.
  const ancien = jourPlus(-45);
  const ko = await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: ancien, type: 'professionnel', transport: 'vehicule', motif: 'Trajet Gekås' });
  assert.equal(ko.isError, true);
  assert.match(ko.content[0].text, new RegExp(`Voyage du ${ancien} refusé par Supply : aucune tournée à cette date \\(plus de 30 jours\\).*accepté jusqu’à 180 jours.*Tournées connues : ${HIER} \\(GEKAS\\)`));
  assert.equal(w.m.t.actions.size, nActions, 'rien de préparé');
  const ok = await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: HIER, type: 'professionnel', transport: 'vehicule', motif: 'Trajet Gekås' });
  assert.equal(ok.isError, false, ok.content[0].text);
  assert.equal(w.lectures.length, 3, 'la lecture transport passe par la route (GET), sans écriture');
  // Un voyage ancien, hors des tournées lues, se retire quand même (sans relire les tournées).
  const r = await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: '2026-11-01', retirer: true, motif: 'Saisi par erreur' });
  assert.equal(r.isError, false, r.content[0].text);
  assert.equal(w.lectures.length, 3);
  // Aucune tournée : une date récente reste acceptée (bons pas encore saisis), une date ancienne est refusée.
  w.tournees.length = 0;
  const recent = await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: AVANT_HIER, type: 'personnel', transport: 'colis', motif: 'Essai' });
  assert.equal(recent.isError, false, recent.content[0].text);
  assert.match(JSON.stringify(recent.structuredContent.donnees), /Date récente sans bon d’achat encore saisi/);
  const vide = await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: ancien, type: 'personnel', transport: 'colis', motif: 'Essai' });
  assert.match(vide.content[0].text, /aucune tournée enregistrée/);
  w.pont.appeler = async () => ({ statut: 200, json: {} });
  const illisible = await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: AVANT_HIER, type: 'personnel', transport: 'colis', motif: 'Essai' });
  assert.match(illisible.content[0].text, /Tournées illisibles/);
  assert.equal(w.appels.length, 0);
});

test('voyage (Supply F3d, 8/12) : tournée ancienne sur trois jours → sa date de fin et 3 jours avant son premier achat sont acceptés, pas au-delà', async () => {
  const w = monde();
  // Tournée à plus de 30 jours : seule la fenêtre de la tournée peut justifier la date.
  w.tournees.splice(0, w.tournees.length, { du: jourPlus(-50), au: jourPlus(-48), achatDu: jourPlus(-50), achatAu: jourPlus(-48), bons: ['PO-0', 'PO-1'], magasins: ['GEKAS', 'Willys'] });
  for (const j of [-48, -50, -53]) {
    const r = await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: jourPlus(j), type: 'professionnel', transport: 'vehicule', motif: 'Trajet' });
    assert.equal(r.isError, false, `J${j} : ` + r.content[0].text);
    assert.doesNotMatch(JSON.stringify(r.structuredContent.donnees), /Départ prévu|Date récente/, 'rattaché à la tournée, pas de mention d’attente');
  }
  for (const j of [-54, -47]) {
    const r = await appel(w, acteur(w.m, FIN), 'logistique_preparer_voyage', { jour: jourPlus(j), type: 'professionnel', transport: 'vehicule', motif: 'Trajet' });
    assert.equal(r.isError, true, `J${j} doit être refusé`);
    assert.match(r.content[0].text, new RegExp(`Tournées connues : ${jourPlus(-50)} \\(GEKAS, Willys\\)`));
  }
});

/* Sondes Supply A et C (contre-audit métier du point 3) : fiche « GEKAS » sans accent, comme en production. */
function mondeProd(notes = null) {
  const w = monde();
  w.tables.contacts = [{ id: GEKAS, type: 'supplier', company: 'GEKAS', email: 'achat@exemple.test', is_active: true, lang: 'sv', updated_at: '2026-12-01T10:00:00Z', website: null, city: 'Ullared', country: 'Suède', lead_time_days: 3, notes, min_order_sek: 1000, free_shipping_sek: 2000 },
    { id: CLIENT, type: 'client', company: 'Kundtjänst AB', email: 'client@exemple.test', is_active: true, updated_at: '2026-12-01T10:00:00Z' }];
  return w;
}

test('fournisseur (Supply F1, sonde A) : « Gekås » et « gekas » trouvent la fiche « GEKAS » ; un client du même nom n’est jamais pris', async () => {
  for (const nom of ['Gekås', 'gekas', 'GEKÅS']) {
    const w = mondeProd();
    const r = await appel(w, acteur(w.m, FIN), 'fournisseur_preparer_modification', { nom, lead_time_days: 4, motif: 'Délai constaté' });
    assert.equal(r.isError, false, nom + ' : ' + r.content[0].text);
    assert.equal(r.structuredContent.donnees.fournisseur, 'GEKAS');
  }
  const w = mondeProd();
  w.tables.contacts.push({ ...w.tables.contacts[0], id: '99999999-9999-4999-8999-000000000003', company: 'Gekås Falkenberg' });
  // Nom exact (sans accents ni casse) : choisi seul ; début de nom commun à deux fiches : ambigu, jamais de choix silencieux.
  const exact = await appel(w, acteur(w.m, FIN), 'fournisseur_preparer_modification', { nom: 'Gekås', lead_time_days: 4, motif: 'Délai constaté' });
  assert.equal(exact.structuredContent.donnees.fournisseur, 'GEKAS');
  const deux = await appel(w, acteur(w.m, FIN), 'fournisseur_preparer_modification', { nom: 'gek', lead_time_days: 4, motif: 'Délai constaté' });
  assert.match(deux.content[0].text, /Plusieurs fournisseurs correspondent/);
  const aucun = await appel(w, acteur(w.m, FIN), 'fournisseur_preparer_modification', { nom: 'Ikea', lead_time_days: 4, motif: 'Délai constaté' });
  assert.match(aucun.content[0].text, /introuvable/);
  // Les contacts non fournisseurs ne sont même pas candidats à la recherche par nom.
  const client = await appel(w, acteur(w.m, FIN), 'fournisseur_preparer_modification', { nom: 'Kundtjänst', lead_time_days: 4, motif: 'Délai constaté' });
  assert.match(client.content[0].text, /Fournisseur introuvable/);
});

test('fournisseur (Supply F2, sonde C) : sans finance, ancienne et nouvelle notes rendues sans montant ; avec la finance, telles quelles', async () => {
  const w = mondeProd('Franco 2 000 kr, minimum 1 000 kr');
  const r = await appel(w, acteur(w.m, SANS), 'fournisseur_preparer_modification', { nom: 'gekas', notes: 'Livraison le mardi, port 450 kr', motif: 'Note de livraison' });
  assert.equal(r.isError, false, r.content[0].text);
  const texte = JSON.stringify(r.structuredContent) + r.content.map(c => c.text).join('');
  assert.ok(!/2 000 kr|1 000 kr|450 kr/.test(texte), texte.slice(0, 400));
  assert.match(r.structuredContent.donnees.avant.notes, /^Franco .+, minimum .+$/, 'le texte reste, seuls les montants sont masqués');
  const f = await appel(w, acteur(w.m, FIN), 'fournisseur_preparer_modification', { nom: 'gekas', notes: 'Livraison le mardi, port 450 kr', motif: 'Note de livraison' });
  assert.equal(f.structuredContent.donnees.avant.notes, 'Franco 2 000 kr, minimum 1 000 kr');
  assert.equal(f.structuredContent.donnees.apres.notes, 'Livraison le mardi, port 450 kr');
});

test('fournisseur : liste blanche, type vérifié, PUT avec les seuls champs changés, résultat sans valeur', async () => {
  const w = monde();
  const r = await appel(w, acteur(w.m, FIN), 'fournisseur_preparer_modification', { nom: 'Gekås', lead_time_days: 5, notes: 'Commander le lundi', min_order_sek: 1000, motif: 'Délai constaté' });
  assert.equal(r.isError, false, r.content[0].text);
  const d = r.structuredContent.donnees;
  assert.deepEqual(d.apres, { lead_time_days: 5, notes: 'Commander le lundi' }, 'un champ déjà à cette valeur n’est pas renvoyé');
  const c = await confirmer(w, d, acteur(w.m, SANS));
  assert.equal(c.ok, true, c.raison);
  assert.deepEqual(w.appels, [{ methode: 'PUT', chemin: `/api/contacts/${GEKAS}`, params: { id: GEKAS }, corps: { lead_time_days: 5, notes: 'Commander le lundi' } }]);
  assert.deepEqual(c.action.resultat, { fournisseur_id: GEKAS, champs_modifies: ['lead_time_days', 'notes'], relu_conforme: true });
  for (const champ of ['email', 'is_active', 'type', 'lang', 'id', 'created_at']) {
    const x = await appel(w, acteur(w.m, FIN), 'fournisseur_preparer_modification', { fournisseur_id: GEKAS, [champ]: 'x', motif: 'Essai' });
    assert.equal(x.isError, true, champ);
  }
  const cl = await appel(w, acteur(w.m, FIN), 'fournisseur_preparer_modification', { fournisseur_id: CLIENT, notes: 'x', motif: 'Essai' });
  assert.match(cl.content[0].text, /pas un fournisseur/);
});

test('fournisseur : minimum et franco réservés à la finance (lecture et écriture), fiche changée → rien écrit', async () => {
  const w = monde();
  const s = await appel(w, acteur(w.m, SANS), 'fournisseur_preparer_modification', { fournisseur_id: GEKAS, free_shipping_sek: 2500, motif: 'Nouveau franco' });
  assert.match(s.content[0].text, /portée finance requise/);
  selects.length = 0;
  const n = await appel(w, acteur(w.m, SANS), 'fournisseur_preparer_modification', { fournisseur_id: GEKAS, city: 'Falkenberg', motif: 'Déménagement' });
  assert.doesNotMatch(JSON.stringify(n.structuredContent), /1000|2000|min_order|free_shipping/);
  assert.ok(selects.length && selects.every(s => !/min_order|free_shipping|\*/.test(s)), 'sans la finance, minimum et franco ne sont même pas lus : ' + selects.join(' | '));
  const f = (await appel(w, acteur(w.m, FIN), 'fournisseur_preparer_modification', { fournisseur_id: GEKAS, free_shipping_sek: 2500.123, motif: 'Nouveau franco' })).structuredContent.donnees;
  assert.deepEqual(f.avant, { free_shipping_sek: 2000 });
  assert.deepEqual(f.apres, { free_shipping_sek: 2500.12 });
  const vue = JSON.stringify((await appel(w, acteur(w.m, SANS), 'actions_lister', {})).structuredContent.donnees);
  assert.doesNotMatch(vue, /2500|2000/);
  w.tables.contacts[0].updated_at = '2026-12-08T09:00:00Z';
  const c = await confirmer(w, f);
  assert.equal(c.ok, false);
  assert.match(c.raison, /la fiche a changé/);
  assert.equal(w.appels.length, 0);
});

test('fournisseur : redevenu autre chose qu’un fournisseur avant la confirmation → rien écrit', async () => {
  const w = monde();
  const d = (await appel(w, acteur(w.m, FIN), 'fournisseur_preparer_modification', { fournisseur_id: GEKAS, city: 'Falkenberg', motif: 'Déménagement' })).structuredContent.donnees;
  w.tables.contacts[0].type = 'client';
  const c = await confirmer(w, d);
  assert.equal(c.ok, false);
  assert.match(c.raison, /pas un fournisseur/);
  assert.equal(w.appels.length, 0);
});

test('interrupteur commercial : éteindre par la route Conversion ; allumer seulement sous la double clé ; déjà éteint refusé', async () => {
  const code = CODES_INTERRUPTEUR[0];
  const w = monde({ interrupteurs: [{ boutique_id: 'sc', code, actif: true, decision: 'go', modifie_le: '2026-12-07T10:00:00Z' }] });
  const r = await appel(w, acteur(w.m, SANS), 'conversion_preparer_interrupteur', { code, actif: false, motif: 'Pause pendant les fêtes' });
  assert.equal(r.isError, false, r.content[0].text);
  const c = await confirmer(w, r.structuredContent.donnees, acteur(w.m, SANS));
  assert.equal(c.ok, true, c.raison);
  assert.deepEqual(w.appels, [{ methode: 'POST', chemin: '/api/admin/conversion-drapeaux', corps: { code, actif: false, motif: 'Pause pendant les fêtes' } }]);
  const deja = await appel(monde(), acteur(w.m, SANS), 'conversion_preparer_interrupteur', { code, actif: false, motif: 'Essai' });
  assert.match(deja.content[0].text, /Déjà éteint/);
  // Allumer : refusé si la décision n'est pas GO, ou sans clé technique (aucune variable posée dans les tests).
  for (const d of DRAPEAUX.filter(x => CODES_INTERRUPTEUR.includes(x.code))) {
    const a = await appel(monde(), acteur(w.m, SANS), 'conversion_preparer_interrupteur', { code: d.code, actif: true, motif: 'Lancement validé par le titulaire' });
    if (a.isError) assert.match(a.content[0].text, /allumage refusé|Clé technique absente/);
    else assert.equal(d.cles.length === 0 && d.vitrine.length > 0, true, `${d.code} préparé sans clé technique`);
  }
});

test('interrupteur (exigence Conversion A) : allumer une fonction de vitrine n’est jamais annoncé comme une mise en service', async () => {
  const w = monde();
  const r = await appel(w, acteur(w.m, SANS), 'conversion_preparer_interrupteur', { code: 'achat_direct', actif: true, motif: 'Recette 6/6 validée par le titulaire' });
  assert.equal(r.isError, false, r.content[0].text);
  const d = r.structuredContent.donnees;
  assert.match(d.resume, /^Allumer l’interrupteur commercial de .*sans effet visible sur le site tant que la vitrine n’a pas SD_SITE\.conversionDirectPurchase$/);
  assert.ok(d.consequences.some(x => /Ce n’est pas une mise en service/.test(x)));
  assert.ok(d.consequences.some(x => /SD_SITE\.conversionDirectPurchase, posé par un déploiement de la vitrine \(Growth\)/.test(x)));
  assert.doesNotMatch(JSON.stringify(d), /devient active|fonction activée/);
  // Éteindre : pas d'avertissement de vitrine.
  const w2 = monde({ interrupteurs: [{ boutique_id: 'sc', code: 'achat_direct', actif: true, decision: 'go_conditions', modifie_le: '2026-12-07T10:00:00Z' }] });
  const e = (await appel(w2, acteur(w2.m, SANS), 'conversion_preparer_interrupteur', { code: 'achat_direct', actif: false, motif: 'Pause' })).structuredContent.donnees;
  assert.doesNotMatch(e.resume + e.consequences.join(' '), /SD_SITE/);
});

test('interrupteur : changé entre la préparation et la confirmation → rien fait', async () => {
  const code = CODES_INTERRUPTEUR[0];
  const w = monde({ interrupteurs: [{ boutique_id: 'sc', code, actif: true, decision: 'go', modifie_le: '2026-12-07T10:00:00Z' }] });
  const d = (await appel(w, acteur(w.m, SANS), 'conversion_preparer_interrupteur', { code, actif: false, motif: 'Pause' })).structuredContent.donnees;
  w.tables.conversion_interrupteurs[0].modifie_le = '2026-12-08T08:00:00Z';
  assert.equal((await confirmer(w, d, acteur(w.m, SANS))).ok, false);
  assert.equal(w.appels.length, 0);
});

test('fusionVoyages : ajout, remplacement, retrait, objet absent', () => {
  assert.deepEqual(pil.fusionVoyages(undefined, '2026-12-01', { type: 'personnel', transport: 'colis' }), { '2026-12-01': { type: 'personnel', transport: 'colis' } });
  assert.deepEqual(pil.fusionVoyages({ a: 1, b: 2 }, 'a', null), { b: 2 });
  assert.deepEqual(pil.fusionVoyages({ a: 1 }, 'a', { x: 1 }), { a: { x: 1 } });
});
