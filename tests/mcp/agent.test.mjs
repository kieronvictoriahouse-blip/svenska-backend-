import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON } from './magasin-memoire.mjs';

/* Lot 3 : l'agent serveur. Base factice à filtres (eq, is, gt, gte, lt,
   in, upsert, update) ; actions, autorisations et profils viennent du
   magasin en mémoire. On vérifie : simulation sans effet, initiatives
   seulement sous autorisation « serveur », jamais deux fois, mémoire des
   signaux, un rapport par jour, aucune donnée financière. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const agent = charger('src/lib/mcp/agent/orchestrateur.ts');
const textes = charger('src/lib/mcp/agent/textes.ts');
const sc = charger('src/lib/mcp/outils/service-client.ts');
const jo = charger('src/lib/mcp/agent/jours-ouvres.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');

const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const MAINTENANT = new Date('2026-12-08T06:30:00Z');
// Horloge du processus calée sur MAINTENANT (puis elle avance) : les actions préparées à MAINTENANT
// expirent selon la même horloge qu'à la confirmation (Date.now()). Sinon, ce fichier échoue après 06:45Z le 8/12.
{
  const Vraie = Date; const ecart = MAINTENANT.getTime() - Vraie.now();
  globalThis.Date = class extends Vraie {
    constructor(...a) { if (a.length === 0) super(Vraie.now() + ecart); else super(...a); }
    static now() { return Vraie.now() + ecart; }
  };
}
const ilYa = (j) => new Date(MAINTENANT.getTime() - j * 86_400_000).toISOString();

const SELECTS = [];   // [table, colonnes] : la base factice renvoie toutes les colonnes, les tests vérifient celles demandées
function table(fournir) {
  return {
    from(nom) {
      const filtres = []; let lim = 10_000; let maj = null; let mode = 'select';
      const lignes = () => fournir(nom);
      const ch = {
        select: (s) => { SELECTS.push([nom, String(s)]); return ch; }, order: () => ch,
        eq: (k, v) => { filtres.push(r => r[k] === v); return ch; },
        is: (k, v) => { filtres.push(r => (r[k] ?? null) === v); return ch; },
        gt: (k, v) => { filtres.push(r => String(r[k]) > String(v)); return ch; },
        gte: (k, v) => { filtres.push(r => r[k] != null && String(r[k]) >= String(v)); return ch; },
        lt: (k, v) => { filtres.push(r => r[k] != null && String(r[k]) < String(v)); return ch; },
        in: (k, vs) => { filtres.push(r => vs.includes(r[k])); return ch; },
        not: () => ch,
        limit: (n) => { lim = n; return ch; },
        upsert: (vals, opt) => {
          const cle = opt?.onConflict || 'id'; const t = lignes();
          for (const v of [].concat(vals)) { const i = t.findIndex(r => r[cle] === v[cle]); if (i >= 0) t[i] = { ...t[i], ...v }; else t.push({ ...v }); }
          mode = 'ecrit'; return ch;
        },
        insert: (vals) => { for (const v of [].concat(vals)) lignes().push({ ...v }); mode = 'ecrit'; return ch; },
        update: (v) => { maj = v; mode = 'maj'; return ch; },
        resultat() {
          const t = lignes();
          if (mode === 'maj') { for (const r of t) if (filtres.every(f => f(r))) Object.assign(r, maj); return { data: [], error: null }; }
          if (mode === 'ecrit') return { data: null, error: null };
          return { data: t.filter(r => filtres.every(f => f(r))).slice(0, lim).map(r => ({ ...r })), error: null };
        },
        maybeSingle: () => Promise.resolve({ data: ch.resultat().data?.[0] ?? null, error: null }),
        single: () => Promise.resolve({ data: ch.resultat().data?.[0] ?? null, error: null }),
        then: (ok, ko) => Promise.resolve(ch.resultat()).then(ok, ko),
      };
      return ch;
    },
  };
}

function monde({ reglages = {}, simulation = false, politique = true, commandes } = {}) {
  const m = magasinMemoire({ reglages: { 'execution.active': true, 'politiques.actives': true, ...reglages } }); profils(m);
  if (politique) {
    const p = { id: '77777777-7777-4777-8777-000000000001', type_action: 'client.email_operationnel', categories: ['retard'], user_id: KIERON, assistants: ['serveur'], canal: 'operationnel', plafond_jour: 10, montant_max_minor: null, expire_le: ilYa(-30), note: null, cree_le: ilYa(1), cree_par: 't', revoque_le: null, revoque_par: null };
    m.t.politiques.set(p.id, p);
  }
  const pub = {
    orders: commandes ?? [
      { id: 'o1', order_number: 'SD-0301', status: 'paid', is_test: false, lang: 'fr', created_at: ilYa(5), backorder_at: null, customer_email: 'a@exemple.test' },
      { id: 'o2', order_number: 'SD-0302', status: 'preparing', is_test: false, lang: 'sv', created_at: '2026-12-02T09:00:00Z', backorder_at: null, customer_email: 'b@exemple.test' },   // mercredi : jeu., ven., lun. ouvrés
      { id: 'o3', order_number: 'SD-0303', status: 'paid', is_test: false, lang: 'fr', created_at: ilYa(6), backorder_at: ilYa(2), customer_email: 'c@exemple.test' },   // reliquat : exclu
      { id: 'o4', order_number: 'SD-0304', status: 'paid', is_test: false, lang: 'fr', created_at: ilYa(1), backorder_at: null, customer_email: 'd@exemple.test' },   // trop récent
    ],
    order_line_choices: [],
    inbox_messages: [{ id: '55555555-5555-4555-8555-555555555555', folder: 'INBOX', from_name: 'A B', from_email: 'a@exemple.test', subject: 'SD-0301 ?', preview: '…', sent_at: ilYa(2), answered: false, attachments: [] }],
  };
  const growth = { alerts: [], jobs: [], actions: [{ boutique_id: 'sc', engine: 'RET', action_type: 'email.campagne', title: 'Campagne de Noël', status: 'proposed', risk: 'R2', created_at: ilYa(1) }] };
  const supply = { anomalies: [{ boutique_id: 'sc', etat: 'ouverte', gravite: 'haute', type: 'depense_inconnue', objet: 'Facture fournisseur 4321,99 €', montant_minor: 432199, vue_derniere: ilYa(1) }] };
  const mcpT = { agent_signaux: [], agent_rapports: [] };
  const fournirMcp = (nom) => nom === 'actions' ? [...m.t.actions.values()] : nom === 'politiques' ? [...m.t.politiques.values()] : nom === 'profils' ? [...m.t.profils.values()] : (mcpT[nom] ||= []);
  const schemas = { growth: table(n => (growth[n] ||= [])), supply: table(n => (supply[n] ||= [])), mcp: table(fournirMcp) };
  const db = { ...table(n => (pub[n] ||= [])), schema: (s) => schemas[s] };
  const envoisClients = []; const rapports = [];
  const pont = {
    async appeler(_h, appel) {
      if ((appel.methode || 'GET') === 'GET') { const id = appel.params?.id; return { statut: 200, json: { order: pub.orders.find(o => o.id === id) } }; }
      if (appel.chemin === '/api/inbox/send') { envoisClients.push(appel.corps); return { statut: 200, json: { ok: true } }; }
      return { statut: 404, json: {} };
    },
  };
  const deps = {
    magasin: m, mcp: schemas.mcp, db, config: C, maintenant: MAINTENANT, simulation, administrateurs: ['titulaire@exemple.test', 'associee@exemple.test'],
    pontPour: () => pont, envoyerRapport: async (to, objet, html) => { rapports.push({ to, objet, html }); },
  };
  return { m, pub, mcpT, deps, envoisClients, rapports };
}

test('textes de retard : trois langues, passent le filtre opérationnel', () => {
  for (const l of ['fr', 'en', 'sv', 'de', null]) {
    const t = textes.emailRetard('SD-0301', l);
    assert.match(t.objet, /SD-0301/);
    assert.equal(sc.controleOperationnel(t.texte, t.objet), null, String(l));
  }
});

test('simulation : rapport enregistré, ce qui aurait été fait, rien d’envoyé ni de préparé', async () => {
  const w = monde({ simulation: true });
  const b = await agent.cycleAgent(w.deps);
  assert.equal(b.statut, 'ok', b.message);
  assert.deepEqual([...b.rapport.initiatives.prevues].sort(), ['SD-0301', 'SD-0302']);
  assert.equal(w.envoisClients.length, 0);
  assert.equal(w.m.t.actions.size, 0);
  assert.equal(w.rapports.length, 0);
  assert.equal(w.mcpT.agent_rapports.length, 1);
  assert.equal(w.mcpT.agent_rapports[0].mode, 'simulation');
  assert.ok(w.mcpT.agent_signaux.length >= 3);
});

test('A12 (Conversion) : rapport e-mail — tout texte est échappé, champ par champ', () => {
  const X = (champ) => `<img src=x onerror=alert('${champ}')>&`;
  const rapport = {
    jour: X('jour'), mode: 'reel',
    actions_executees: [{ quand: '2026-12-08T06:00:00Z', quoi: X('quoi'), par: X('par'), statut: X('statut'), detail: X('detail') }],
    resultats: [{ quoi: X('res_quoi'), detail: X('res_detail') }],
    anomalies: [{ gravite: 1, libelle: X('anomalie'), nouveau: false, depuis: '2026-12-07T06:00:00Z' }],
    decisions: [{ quoi: X('decision'), ou: X('ou') }],
    priorites: [{ gravite: 2, libelle: X('priorite') }],
    a_venir: [X('a_venir')],
    initiatives: { autorisees: true, prevues: [X('prevue')], executees: [], en_attente: [], echecs: [], raison: X('raison') },
    sources_en_echec: [X('source')],
  };
  const html = agent.rapportHtml(rapport);
  assert.doesNotMatch(html, /<img/i);
  for (const champ of ['jour', 'quoi', 'par', 'statut', 'detail', 'res_quoi', 'res_detail', 'anomalie', 'decision', 'ou', 'priorite', 'a_venir', 'prevue', 'raison', 'source'])
    assert.ok(html.includes(`&lt;img src=x onerror=alert('${champ}')&gt;&amp;`), `champ ${champ} non échappé`);
});

test('portée finance (Supply I1) : le rapport de l’agent lit les actions comme un lecteur sans finance, quel que soit le préparateur', async () => {
  const w = monde({ simulation: true });
  const h = (n) => new Date(MAINTENANT.getTime() + n * 3_600_000).toISOString();
  const base = { type: 'achats.proposition', niveau: 3, user_id: KIERON, client_id: 'c-claude', empreinte: 'e'.repeat(64), montant_minor: null, devise: null, version_objet: null, consequences: ['Marge attendue 31,4 %'], cle_idempotence: null, cree_le: h(-2), params: {} };
  const ajoute = (id, champs) => w.m.t.actions.set(id, { id, ...base, ...champs });
  ajoute('a1', { statut: 'executee', canal: 'back_office', execute_le: h(-1), expire_le: h(-1), resume: 'Gekås : budget 4 444,44 € (S07), dépense prévue 3 333,33 €, marge visée 31,4 %', erreur: null });
  ajoute('a2', { statut: 'en_attente', execute_le: null, expire_le: h(1), resume: 'Gekås : budget 4 444,44 €, dépense prévue 2 222,22 €', erreur: null });
  ajoute('a3', { statut: 'echec', canal: 'back_office', execute_le: h(-1), expire_le: h(-1), resume: 'Gekås : dépense 1 111,11 €', erreur: 'plafond 4 444,44 € dépassé' });
  ajoute('a4', { statut: 'en_attente', execute_le: null, expire_le: h(1), resume: 'Relance commande SD-0301', erreur: null });
  const b = await agent.cycleAgent(w.deps);
  assert.notEqual(b.statut, 'erreur', b.message);
  const texte = JSON.stringify(b.rapport) + agent.rapportHtml(b.rapport);
  assert.doesNotMatch(texte, /4 444|3 333|2 222|1 111|31,4/);
  // Rien n'est retiré : les actions restent citées, montants et taux remplacés.
  assert.equal(b.rapport.actions_executees.filter(x => /^Gekås : .*\[montant\]/.test(x.quoi)).length, 2);
  assert.ok(b.rapport.actions_executees.some(x => /marge visée \[taux\]/.test(x.quoi)));
  assert.ok(b.rapport.actions_executees.some(x => x.detail === 'plafond [montant] dépassé'));
  assert.equal(b.rapport.decisions.filter(x => /^Gekås : budget \[montant\]/.test(x.quoi)).length, 1);
  assert.ok(b.rapport.decisions.some(x => x.quoi === 'Relance commande SD-0301'), 'une action sans chiffre garde son résumé');
});

test('A2 : profil MCP du titulaire de l’autorisation désactivé → l’agent n’agit plus en son nom (observation par un autre profil actif seulement)', async () => {
  const w = monde();
  w.m.t.profils.get(KIERON).actif = false;
  const b = await agent.cycleAgent(w.deps);
  assert.notEqual(b.statut, 'erreur', b.message);
  assert.equal(w.envoisClients.length, 0);
  assert.equal(w.m.t.actions.size, 0);
  assert.equal((b.rapport?.initiatives.executees || []).length, 0);
});

test('A4 : une autorisation donnée à un autre assistant que « serveur » ne sert jamais à l’agent', async () => {
  const w = monde();
  for (const p of w.m.t.politiques.values()) p.assistants = ['claude', 'chatgpt'];
  const b = await agent.cycleAgent(w.deps);
  assert.notEqual(b.statut, 'erreur', b.message);
  assert.equal(b.rapport.initiatives.autorisees, false);
  assert.equal(w.envoisClients.length, 0);
  assert.equal(w.m.t.actions.size, 0);
});

test('A13 : e-mail déjà préparé que le filtre préalable n’a pas vu (cycle concurrent) → ni renvoyé, ni compté comme exécuté', async () => {
  const w = monde();
  const b1 = await agent.cycleAgent(w.deps);
  assert.deepEqual([...b1.rapport.initiatives.executees].sort(), ['SD-0301', 'SD-0302']);
  // Deuxième cycle dont la lecture du journal des actions ne voit encore rien (course entre deux cycles).
  const from = w.deps.mcp.from;
  w.deps.mcp = { ...w.deps.mcp, from: (n) => from(n === 'actions' ? 'actions_pas_encore_visibles' : n) };
  const b2 = await agent.cycleAgent(w.deps);
  assert.notEqual(b2.statut, 'erreur', b2.message);
  const i = b2.rapport.initiatives;
  assert.deepEqual([i.executees, i.en_attente, i.echecs], [[], [], []], JSON.stringify(i));
  assert.equal(w.envoisClients.length, 2);
});

test('A15 : une autorisation « serveur » qui ne couvre pas la catégorie retard → aucune initiative', async () => {
  const w = monde();
  for (const p of w.m.t.politiques.values()) p.categories = ['suivi'];
  const b = await agent.cycleAgent(w.deps);
  assert.equal(b.statut, 'ok', b.message);
  assert.equal(b.rapport.initiatives.autorisees, false);
  assert.match(b.rapport.initiatives.raison, /Aucune autorisation/);
  assert.equal(w.envoisClients.length, 0);
  assert.equal(w.m.t.actions.size, 0);
});

test('A16 : au plus 25 e-mails de retard par cycle, même si le réglage demande plus', async () => {
  const w = monde({ reglages: { 'agent.envois_max_cycle': 100, 'politiques.plafond_jour_global': 500, 'limite.appels_minute': 1000, 'limite.appels_jour': 5000 } });
  for (const p of w.m.t.politiques.values()) p.plafond_jour = 500;
  const o1 = w.pub.orders.find(o => o.order_number === 'SD-0301');
  for (let i = 0; i < 27; i++) w.pub.orders.push({ ...o1, id: `r${i}`, order_number: `SD-1${String(i).padStart(3, '0')}`, customer_email: `r${i}@exemple.test` });
  const b = await agent.cycleAgent(w.deps);
  assert.equal(b.statut, 'ok', b.message);
  const i = b.rapport.initiatives;
  assert.equal(i.executees.length + i.en_attente.length + i.echecs.length, 25, JSON.stringify(i));
  assert.ok(w.envoisClients.length <= 25);
});

test('A8 (Conversion / Supply) : une commande de test n’est jamais prévenue, même en retard', async () => {
  for (const simulation of [true, false]) {
    const w = monde({ simulation });
    const o1 = w.pub.orders.find(o => o.order_number === 'SD-0301');
    w.pub.orders.push({ ...o1, id: 'o9', order_number: 'SD-0399', is_test: true, customer_email: 'z@exemple.test' });
    const b = await agent.cycleAgent(w.deps);
    assert.equal(b.statut, 'ok', b.message);
    const vues = simulation ? b.rapport.initiatives.prevues : b.rapport.initiatives.executees;
    assert.deepEqual([...vues].sort(), ['SD-0301', 'SD-0302']);
    assert.ok(!w.envoisClients.some(e => e.to === 'z@exemple.test'));
    assert.doesNotMatch(JSON.stringify(b.rapport), /SD-0399/);
  }
});

test('réel, sous autorisation « serveur » : clients prévenus une seule fois, rapport envoyé une seule fois', async () => {
  const w = monde();
  const b = await agent.cycleAgent(w.deps);
  assert.equal(b.statut, 'ok', b.message);
  assert.deepEqual([...b.rapport.initiatives.executees].sort(), ['SD-0301', 'SD-0302']);
  assert.equal(w.envoisClients.length, 2);
  assert.ok(w.envoisClients.some(e => e.to === 'b@exemple.test' && /beställning SD-0302/.test(e.subject)));
  assert.ok([...w.m.t.actions.values()].every(a => a.canal === 'politique' && a.client_id === 'agent_serveur'));
  assert.equal(w.rapports.length, 1);
  assert.deepEqual(w.rapports[0].to, ['titulaire@exemple.test', 'associee@exemple.test']);
  assert.match(w.rapports[0].html, /Clients prévenus d’un retard/);
  assert.match(w.rapports[0].html, /Campagne de Noël/);                  // décision Growth en attente
  // Deuxième passage du même matin : ni e-mail client, ni second rapport.
  const b2 = await agent.cycleAgent(w.deps);
  assert.equal(w.envoisClients.length, 2);
  assert.equal(w.rapports.length, 1);
  assert.match(b2.message, /déjà envoyé/);
});

test('aucune donnée financière dans le rapport de l’agent', async () => {
  const w = monde();
  const b = await agent.cycleAgent(w.deps);
  const txt = JSON.stringify(b.rapport) + w.rapports.map(r => r.html).join('');
  assert.ok(!/4321|4 321|432199/.test(txt), 'montant d’anomalie Supply dans le rapport');
  assert.match(txt, /anomalie\(s\) Supply ouverte\(s\)/);
});

test('sans autorisation « serveur » (ou exécution coupée) : l’agent observe et rend compte, n’agit pas', async () => {
  const w = monde({ politique: false });
  const b = await agent.cycleAgent(w.deps);
  assert.equal(b.rapport.initiatives.autorisees, false);
  assert.match(b.rapport.initiatives.raison, /Aucune autorisation/);
  assert.equal(w.envoisClients.length, 0);
  assert.equal(w.m.t.actions.size, 0);
  const w2 = monde({ reglages: { 'execution.active': false } });
  const b2 = await agent.cycleAgent(w2.deps);
  assert.match(b2.rapport.initiatives.raison, /coupée/);
  assert.equal(w2.envoisClients.length, 0);
});

test('compte admin retiré à la personne qui a donné l’autorisation : plus rien en son nom', async () => {
  const w = monde();
  w.m.t.nonAdmins = new Set([KIERON]);
  const b = await agent.cycleAgent(w.deps);
  assert.equal(w.envoisClients.length, 0);
  assert.ok(b.statut === 'ignoré' || /plus de profil/.test(b.rapport?.initiatives?.raison || ''), b.message);
});

test('arrêt d’urgence : l’agent ne fait rien', async () => {
  const w = monde({ reglages: { arret_urgence: true } });
  const b = await agent.cycleAgent(w.deps);
  assert.equal(b.statut, 'ignoré');
  assert.equal(w.mcpT.agent_rapports.length, 0);
});

test('mémoire : un signal disparu est résolu au cycle suivant et compté dans les résultats', async () => {
  const w = monde({ simulation: true });
  await agent.cycleAgent(w.deps);
  const ouvert = w.mcpT.agent_signaux.find(s => s.cle === 'commande_non_expediee:SD-0301');
  assert.ok(ouvert && !ouvert.resolu_le);
  w.pub.orders.find(o => o.order_number === 'SD-0301').status = 'shipped';
  w.mcpT.agent_rapports.length = 0;   // nouveau jour
  const b = await agent.cycleAgent({ ...w.deps, maintenant: new Date(MAINTENANT.getTime() + 86_400_000) });
  assert.ok(w.mcpT.agent_signaux.find(s => s.cle === 'commande_non_expediee:SD-0301').resolu_le);
  assert.ok(b.rapport.resultats.some(r => /SD-0301/.test(r.detail)));
});

test('jour de Paris pour le rapport', () => {
  assert.equal(agent.jourParis(new Date('2026-12-07T23:30:00Z')), '2026-12-08');
  assert.equal(agent.jourParis(new Date('2026-07-07T21:59:00Z')), '2026-07-07');
});

/* ── Règle de retard (contre-audit Supply) : un cas par règle ─────────── */

test('jours ouvrés : week-end et fériés français ne comptent pas', () => {
  const vendrediSoir = '2026-12-04T19:00:00Z';                        // 20 h à Paris
  assert.equal(jo.enRetard(vendrediSoir, new Date('2026-12-08T06:30:00Z'), 2), false);   // mardi matin : lundi seul écoulé
  assert.equal(jo.enRetard(vendrediSoir, new Date('2026-12-09T06:30:00Z'), 2), true);    // mercredi : lundi + mardi
  const veilleDeNoel = '2026-12-23T10:00:00Z';                         // 24 ouvré, 25 férié, 28 ouvré
  assert.equal(jo.joursOuvresEcoules(veilleDeNoel, new Date('2026-12-28T09:00:00Z')), 1);
  assert.equal(jo.joursOuvresEcoules(veilleDeNoel, new Date('2026-12-29T09:00:00Z')), 2);
  assert.equal(jo.estOuvre('2027-05-17'), false);                      // lundi de Pentecôte 2027
  assert.equal(jo.estOuvre('2026-07-14'), false);
  assert.equal(jo.estOuvre('2026-12-07'), true);
  // Minuit à Paris : une commande du lundi 23 h 30 (UTC) est du mardi.
  assert.equal(jo.joursOuvresEcoules('2026-12-07T23:30:00Z', new Date('2026-12-10T09:00:00Z')), 1);
});

const vieille = (id, extra = {}) => ({ id, order_number: 'SD-' + id.replace(/\D/g, '').padStart(4, '0'), status: 'paid', is_test: false, lang: 'fr', created_at: '2026-12-01T09:00:00Z', backorder_at: null, delivery_mode: 'relay', customer_email: id + '@exemple.test', ...extra });

test('retard : retraits, commandes étiquetées, remplacements en attente et reliquats exclus', async () => {
  const commandes = [
    vieille('o11'),
    vieille('o12', { delivery_mode: 'pickup' }),
    vieille('o13', { tracking_number: 'XY123FR' }),
    vieille('o14', { mondial_relay_label_url: 'https://etiquette.test/1' }),
    vieille('o15', { logspher_shipment_id: 42 }),
    vieille('o16'),
    vieille('o17', { backorder_at: '2026-12-03T09:00:00Z' }),
    vieille('o18', { created_at: '2026-12-04T19:00:00Z' }),            // vendredi soir : pas encore en retard le mardi
  ];
  const w = monde({ simulation: true, commandes });
  w.pub.order_line_choices.push({ order_id: 'o16', status: 'pending' }, { order_id: 'o11', status: 'resolved' });
  const b = await agent.cycleAgent(w.deps);
  assert.deepEqual(b.rapport.initiatives.prevues, ['SD-0011']);
});

test('retard : une commande déjà prévenue ne prend pas de place, la suivante passe (file non affamée)', async () => {
  const commandes = [vieille('o21', { created_at: '2026-11-25T09:00:00Z' }), vieille('o22', { created_at: '2026-11-26T09:00:00Z' }), vieille('o23')];
  const w = monde({ reglages: { 'agent.envois_max_cycle': 1 }, commandes });
  await w.m.creerAction({ type: 'client.email_operationnel', niveau: 3, params: { order_id: 'o21', categorie: 'retard' }, empreinte: 'e', resume: 'r', consequences: [], montant_minor: null, devise: null, version_objet: 'paid', user_id: KIERON, client_id: 'agent_serveur', expire_le: ilYa(-1), cle_idempotence: null });
  [...w.m.t.actions.values()][0].statut = 'executee';
  const b = await agent.cycleAgent(w.deps);
  assert.deepEqual(b.rapport.initiatives.executees, ['SD-0022']);
  assert.equal(w.envoisClients.length, 1);
  assert.equal(w.envoisClients[0].to, 'o22@exemple.test');
});

test('retard : précommande comptée depuis sa date d’expédition annoncée ; sans date, jamais en retard', async () => {
  const pre = (d) => ({ product_id: 'p', quantity: 1, preorder: true, ...(d ? { preorder_ship_date: d } : {}) });
  const commandes = [
    vieille('o31', { lines: [pre('2026-12-18')] }),                                   // expédition dans 10 jours : pas en retard
    vieille('o32', { lines: [pre(null)] }),                                           // précommande sans date : exclue
    vieille('o33', { lines: [pre('2026-12-02')] }),                                   // annoncée mercredi 2 : jeu., ven., lun. ouvrés → en retard
    vieille('o34', { lines: [{ product_id: 'q', quantity: 1 }, pre('2026-12-18')] }), // panier mixte : la date la plus tardive
    vieille('o35', { lines: [{ product_id: 'q', quantity: 1 }] }),                    // commande normale : inchangée
  ];
  const w = monde({ simulation: true, commandes });
  const b = await agent.cycleAgent(w.deps);
  assert.deepEqual(b.rapport.initiatives.prevues, ['SD-0033', 'SD-0035']);
  // R4 : les lignes sont bien demandées à la base (sans elles, une précommande redeviendrait une commande normale).
  assert.ok(SELECTS.some(([t, s]) => t === 'orders' && /\blines\b/.test(s) && /\bcreated_at\b/.test(s)), 'colonne lines lue');
  assert.equal(agent.departRetard({ created_at: 'x', lines: [pre('2026-12-18'), pre('2026-12-20')] }), '2026-12-20T12:00:00Z');
  assert.equal(agent.departRetard({ created_at: 'x', lines: [pre('2026-12-18'), pre(null)] }), null);
  assert.equal(agent.departRetard({ created_at: 'x' }), 'x');
});

test('retard : remplacement « sent » exclu ; seule la catégorie retard compte comme déjà prévenue (R13, R17)', async () => {
  const commandes = [vieille('o41'), vieille('o42'), vieille('o43'), vieille('o44')];
  const w = monde({ simulation: true, commandes });
  w.pub.order_line_choices.push({ order_id: 'o41', status: 'sent' });
  const act = async (order_id, categorie, statut) => {
    const a = await w.m.creerAction({ type: 'client.email_operationnel', niveau: 3, params: { order_id, categorie }, empreinte: 'e' + order_id + categorie, resume: 'r', consequences: [], montant_minor: null, devise: null, version_objet: 'paid', user_id: KIERON, client_id: 'c', expire_le: ilYa(-1), cle_idempotence: null });
    w.m.t.actions.get(a.id).statut = statut;
  };
  await act('o42', 'suivi', 'executee');      // un e-mail de suivi n'est pas un avis de retard
  await act('o43', 'retard', 'annulee');      // un avis annulé n'a pas été envoyé
  await act('o44', 'retard', 'executee');     // déjà prévenue
  const b = await agent.cycleAgent(w.deps);
  assert.deepEqual(b.rapport.initiatives.prevues, ['SD-0042', 'SD-0043']);
});

const enPanne = () => { const ch = new Proxy({}, { get: (_t, k) => k === 'then' ? (ok, ko) => Promise.resolve({ data: null, error: { message: 'panne' } }).then(ok, ko) : () => ch }); return ch; };

test('retard : remplacements ou journal des actions illisibles → rien n’est envoyé (R19, R20)', async () => {
  for (const ou of ['order_line_choices', 'actions']) {
    const w = monde({ commandes: [vieille('o51')] });
    if (ou === 'order_line_choices') { const f = w.deps.db.from; w.deps.db.from = (n) => n === ou ? enPanne() : f(n); }
    else { const f = w.deps.mcp.from; w.deps.mcp = { ...w.deps.mcp, from: (n) => n === ou ? enPanne() : f(n) }; }
    const b = await agent.cycleAgent(w.deps);
    assert.equal(w.envoisClients.length, 0, ou);
    assert.deepEqual(b.rapport.initiatives.executees, [], ou);
    assert.match(String(b.rapport.initiatives.raison), ou === 'actions' ? /Journal des actions illisible/ : /Remplacements illisibles/);
  }
});

test('mémoire : un dossier ouvert à l’échéance passée devient un signal du rapport ; les autres non', () => {
  const ag = charger('src/lib/mcp/agent/orchestrateur.ts');
  const s = ag.signauxDeMemoire([
    { id: 7, sujet: { texte_externe: 'Devis Kube' }, echeance: '2026-12-04', echeance_passee: true },
    { id: 8, sujet: { texte_externe: 'Plus tard' }, echeance: '2026-12-20', echeance_passee: false },
  ]);
  assert.equal(s.length, 1);
  assert.equal(s[0].cle, 'dossier_echu:7');
  assert.equal(s[0].source, 'mcp.memoire');
  assert.match(s[0].libelle, /Devis Kube.*2026-12-04/);
  assert.deepEqual(ag.signauxDeMemoire(undefined), []);
});
test('point 3 (contre-audit Conversion) : réglages et voyages préparés AVEC la finance → le rapport de l’agent ne cite que le titre, aucune valeur', async () => {
  const proto = charger('src/lib/mcp/protocole.ts');
  const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
  const actions = charger('src/lib/mcp/actions.ts');
  const w = monde({ simulation: true });
  const hier = new Date(MAINTENANT.getTime() - 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
  const avantHier = new Date(MAINTENANT.getTime() - 2 * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
  const params = [
    { cle: 'achats.minimum_tournee_eur', valeur: 5129 }, { cle: 'tresorerie.reserve_eur', valeur: 6789 },
    { cle: 'transport.voyages', valeur: { [avantHier]: { type: 'professionnel', transport: 'vehicule' } } },
  ];
  const ecritures = [];
  const pont = { async appeler(_h, a) {
    if (a.chemin === '/api/supply/transport') return { statut: 200, json: { entrant: { tournees: [{ du: hier, magasins: ['GEKAS'] }, { du: avantHier, magasins: ['Willys'] }] } } };
    ecritures.push(a);
    // Une écriture refusée par Supply avec la valeur dans son message : le détail d'erreur ne doit pas la porter.
    if (a.corps?.cle === 'tresorerie.dettes_fournisseurs') return { statut: 400, json: { error: 'dettes 7531,19 € au-dessus du plafond 9876,54 €' } };
    // La route écrit vraiment : la relecture après exécution (8/12) la retrouve.
    const ligne = params.find(p => p.cle === a.corps?.cle);
    if (ligne) ligne.valeur = a.corps.valeur; else if (a.corps?.cle) params.push({ cle: a.corps.cle, valeur: a.corps.valeur });
    return { statut: 200, json: { ok: true, cle: a.corps?.cle, valeur: a.corps?.valeur } };
  } };
  const db = { schema: () => ({ from: () => { const f = []; const ch = { select: () => ch, eq: (k, v) => { f.push(r => r[k] === v || k === 'boutique_id'); return ch; }, maybeSingle: async () => ({ data: params.find(p => f.every(x => x(p))) ?? null, error: null }) }; return ch; } }) };
  const fin = (() => { const p = w.m.t.profils.get(KIERON); return { userId: KIERON, libelle: p.libelle, emailMasque: null, clientId: 'c-k', assistant: 'claude', niveau: 3, domaines: new Set(['direction', 'achats', 'finance', 'actions']), outilsInterdits: new Set(), natureJeton: 'acces' }; })();
  const outil = async (nom, args) => {
    const env = { acteur: fin, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: w.m, config: C, reglages: await w.m.reglages(), pont, maintenant: new Date(), db } };
    const r = (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: nom, arguments: args } }, env)).result;
    assert.equal(r.isError, false, nom + ' : ' + r.content[0].text);
    return r.structuredContent.donnees;
  };
  const saisies = [
    ['tresorerie.banque_releve', { eur: 8642.17, au: hier }], ['tresorerie.dettes_fournisseurs', { eur: 7531.19, au: hier }],
    ['tresorerie.reserve_eur', 6123], ['achats.minimum_tournee_eur', 5773], ['direction.paliers_eur', [4100, 5200, 10300]],
    ['cotisations.urssaf_payees', { '2026-11': 4321.98 }], ['conversion.garde_fou_rentabilite', { plancher_contribution_eur: 3.71 }],
    ['economie.couts_par_commande', { emballage_web_eur: 0.87 }],
  ];
  const preparees = [];
  for (const [cle, valeur] of saisies) preparees.push(await outil('parametres_preparer', { cle, valeur_json: JSON.stringify(valeur), motif: `saisie ${cle} 1357,24 €` }));
  preparees.push(await outil('logistique_preparer_voyage', { jour: avantHier, type: 'mixte', transport: 'vehicule', part_pro: 0.37, motif: 'voyage mixte' }));
  const v2 = await outil('logistique_preparer_voyage', { jour: hier, type: 'mixte', transport: 'colis', part_pro: 0.43, motif: 'voyage mixte 2' });
  // Moitié confirmées (exécutées ou en échec), le reste en attente : les trois listes du rapport sont couvertes.
  for (const d of preparees.filter((_, i) => i % 2 === 1 || i === 0)) await actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: d.action_id, empreinte: d.empreinte, par: fin, canal: 'back_office', pontPour: () => pont, db });
  const statuts = [...w.m.t.actions.values()].map(a => a.statut);
  assert.ok(statuts.includes('executee') && statuts.includes('echec') && statuts.includes('en_attente'), statuts.join(','));
  assert.match([...w.m.t.actions.values()].find(a => a.statut === 'echec').erreur, /7531/, 'l’erreur brute porte bien la valeur');
  const b = await agent.cycleAgent(w.deps);
  assert.notEqual(b.statut, 'erreur', b.message);
  // Horodatages ISO retirés avant la recherche : « …:40.870Z » contiendrait « 0.87 » par hasard.
  const texte = (JSON.stringify(b.rapport) + agent.rapportHtml(b.rapport) + JSON.stringify(w.mcpT.agent_rapports)).replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '');
  for (const x of ['8642', '864217', '7531', '9876', '6123', '6789', '5773', '5129', '4100', '5200', '10300', '4321', '3.71', '3,71', '0.87', '0,87', '0.37', '0,37', '0.43', '0,43', '1357', 'minor', 'plancher', 'emballage', 'mixte', 'colis', '2026-11'])
    assert.ok(!texte.includes(x), `valeur « ${x} » dans le rapport`);
  const titres = [...b.rapport.actions_executees.map(x => x.quoi), ...b.rapport.decisions.map(x => x.quoi)].filter(q => /portée finance/.test(q));
  assert.equal(titres.length, preparees.length + 1, 'chaque action financière reste citée, par son titre');
  assert.ok(b.rapport.actions_executees.some(x => x.statut === 'échec' && x.detail === 'échec (détail visible avec la portée finance)'));
  assert.ok(v2.action_id);
  // Les params ne sont jamais lus pour le rapport.
  assert.ok(!SELECTS.some(([t, s]) => t === 'actions' && /resume/.test(s) && /params/.test(s)), 'params lus avec les résumés');
});
