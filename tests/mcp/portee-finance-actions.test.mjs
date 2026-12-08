import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON, balayable } from './magasin-memoire.mjs';

/* Contre-audit Supply de ddcdd61 et consigne du titulaire (I1–I5).
   La portée finance se règle par assistant, les actions sont rangées par personne.
   I1 : toute lecture d'une action (reprise par clé ou par empreinte, liste, détail,
        confirmation, propositions) est filtrée selon la portée du LECTEUR.
   I2 : la clé d'idempotence reste par personne : une seule ligne, une seule exécution.
   I3 : aucune capacité retirée : sans finance, on liste, consulte, annule et confirme.
   I4 : la preuve de Supply (fuite sur ddcdd61) est le premier test.
   I5 : jamais deux fois la même action réelle, quels que soient l'assistant et la clé. */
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
const PRODUIT = '99999999-9999-4999-8999-000000000002';
const OID = '44444444-4444-4444-8444-444444444444';
const CLIENT = 'cliente.test@exemple.test';

function requete(lignes) {
  const filtres = [];
  const ch = {
    select: () => ch, order: () => ch, limit: () => ch, gte: () => ch,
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

/* Monde : un titulaire, deux assistants (Claude avec la finance, ChatGPT sans), une horloge réglable. */
function monde(reglages = {}) {
  const horloge = { t: null };
  const maintenant = () => (horloge.t ? new Date(horloge.t) : new Date());
  const m = magasinMemoire({ reglages: { 'execution.active': true, ...reglages }, horloge: maintenant }); profils(m);
  const tables = {
    contacts: [{ id: GEKAS, company: 'Gekas Ullared', type: 'supplier', is_active: true }],
    orders: [{ id: OID, order_number: 'SD-0240', status: 'preparing', is_test: false, customer_name: 'Anna Svensson', customer_email: CLIENT, lang: 'fr', created_at: '2026-12-01T10:00:00Z' }],
  };
  ap.dependances.simulerAchat = async () => ({ prop: { statut: 'proposee', budget: 600, depense: 123.45, choix: [{ id: 'p1', enveloppe: 'reassort', quantite: 6 }], exclus: [], enveloppes: {}, motif: 'ok' }, minimum: 575, noms: {} });
  const faits = [{ boutique_id: 'sc', cle: 'achats.budget', regle_version: REGLE, montant_minor: 60000, statut: 'ok', maj_le: new Date().toISOString() }];
  const db = { from: (t) => requete(() => tables[t] || []), schema: (s) => ({ from: (t) => requete(() => (s === 'supply' && t === 'faits' ? faits : [])) }) };
  const appels = { achats: 0, stock: 0, mails: 0 };
  let retenir = null;   // promesse qui retient l'exécution (action restée « en cours »)
  const pont = {
    async appeler(_h, a) {
      const methode = a.methode || 'GET';
      if (methode === 'GET' && String(a.chemin).startsWith('/api/orders/')) return { statut: 200, json: { order: { ...tables.orders[0] } } };
      if (methode !== 'POST') return { statut: 404, json: {} };
      if (retenir) await retenir;
      if (a.chemin === '/api/supply/achats') { appels.achats++; return { statut: 201, json: { ok: true, id: 41, statut: 'proposee', choix: [1] } }; }
      if (a.chemin === '/api/stock/movement') { appels.stock++; return { statut: 200, json: { ok: true, applied: [{ product_id: PRODUIT }] } }; }
      if (a.chemin === '/api/inbox/send') { appels.mails++; return { statut: 200, json: { ok: true } }; }
      return { statut: 404, json: {} };
    },
  };
  const p = m.t.profils.get(KIERON);
  const sans = [...p.domaines].filter(x => x !== 'finance');
  const act = (clientId, assistant, domaines) => ({ userId: KIERON, libelle: p.libelle, emailMasque: null, clientId, assistant, niveau: 3, domaines: new Set(domaines), outilsInterdits: new Set(), natureJeton: 'acces' });
  const CLAUDE = act('c-claude', 'claude', [...sans, 'finance']), CHATGPT = act('c-chatgpt', 'chatgpt', sans);
  const ctx = async (a) => ({ acteur: a, magasin: m, config: C, reglages: await m.reglages(), pont, maintenant: maintenant(), db });
  const brut = async (a, name, args) => {
    const env = { acteur: a, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: await ctx(a) };
    return (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, env)).result;
  };
  const outil = async (a, name, args) => { const r = await brut(a, name, args); assert.equal(r.isError, false, `${name} : ${r.content?.[0]?.text}`); return r; };
  const backOffice = async (a, d) => actions.confirmerAction({ magasin: m, reglages: await m.reglages(), id: d.action_id, empreinte: d.empreinte, par: a, canal: 'back_office', pontPour: () => pont, db });
  const regler = (iso) => { horloge.t = iso; };
  const retenue = () => { let lacher; retenir = new Promise(r => { lacher = r; }); return () => { retenir = null; lacher(); }; };
  return { m, db, pont, appels, CLAUDE, CHATGPT, ctx, outil, brut, backOffice, regler, retenue };
}

// Instant UTC d'une heure de Paris, dans `jours` jours (CET ou CEST selon la date).
function paris(jours, hhmm) {
  const j = new Date(Date.now() + jours * 86_400_000).toISOString().slice(0, 10);
  const f = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const [h, mn] = hhmm.split(':').map(Number);
  for (const dec of [1, 2]) {
    const d = new Date(`${j}T00:00:00Z`); d.setUTCHours(h - dec, mn);
    if (f.format(d) === hhmm) return d;
  }
  throw new Error('heure de Paris introuvable');
}
const plus = (d, minutes) => new Date(d.getTime() + minutes * 60_000);

test('I4 — preuve Supply : un assistant sans finance ne reçoit aucun chiffre préparé avec la finance, sur aucun chemin ; une seule action ; la finance garde tout', async () => {
  const { m, CLAUDE, CHATGPT, outil, backOffice } = monde();
  // 1. Préparation avec la finance : chiffres visibles (aucune capacité retirée).
  const f = await outil(CLAUDE, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Avec finance' });
  assert.ok(chiffres(f), 'l’assistant finance voit budget et dépense');
  const id = f.structuredContent.donnees.action_id;
  // 2. Reprise par la clé d'idempotence (même personne, même jour, même magasin) : même action, filtrée pour le lecteur.
  const n = await outil(CHATGPT, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Sans finance' });
  assert.equal(n.structuredContent.donnees.action_id, id, 'clé par personne : la même action, jamais une deuxième');
  assert.equal(n.structuredContent.donnees.deja_preparee, true);
  assert.equal(chiffres(n), null, 'I1 : reprise par la clé');
  assert.match(n.structuredContent.donnees.resume, /budget \[montant\].*dépense prévue \[montant\]/, 'I3 : le résumé reste lisible, montants masqués');
  assert.equal(m.t.actions.size, 1);
  // 3. Lister et consulter sans finance : sans chiffre. Avec la finance : chiffres.
  const l = await outil(CHATGPT, 'actions_lister', {});
  assert.equal(l.structuredContent.donnees.length, 1, 'une seule action');
  assert.equal(chiffres(l), null, 'I1 : actions_lister');
  const c = await outil(CHATGPT, 'action_consulter', { action_id: id });
  assert.equal(chiffres(c), null, 'I1 : action_consulter');
  assert.match(c.structuredContent.donnees.lien_back_office, /^https:\/\/admin\.exemple\.test\//);
  assert.ok(chiffres(await outil(CLAUDE, 'action_consulter', { action_id: id })), 'l’assistant finance consulte avec les chiffres');
  // 4. Après la confirmation au back-office : résultat consulté sans finance, sans chiffre.
  const ok = await backOffice(CLAUDE, f.structuredContent.donnees);
  assert.equal(ok.ok, true, ok.raison);
  assert.equal(chiffres(await outil(CHATGPT, 'action_consulter', { action_id: id })), null, 'I1 : action exécutée consultée');
  assert.equal(chiffres(await outil(CHATGPT, 'actions_lister', { statut: 'executee' })), null, 'I1 : actions exécutées listées');
  assert.ok(chiffres(await outil(CLAUDE, 'actions_lister', { statut: 'executee' })), 'l’assistant finance garde le résultat');
});

test('I1 — le résultat et l’erreur sont filtrés en profondeur pour le lecteur sans finance (clés financières retirées, textes masqués)', async () => {
  const { m, CLAUDE, CHATGPT, outil } = monde();
  const x = await m.creerAction({ type: 'achats.proposition', niveau: 3, params: {}, empreinte: 'a'.repeat(64), resume: 'Gekås : dépense 4 321,09 €, marge visée 31,4 %', consequences: ['Coût d’achat 2 222,22 €'], montant_minor: null, devise: null, version_objet: null, user_id: KIERON, client_id: 'c-claude', expire_le: new Date(Date.now() + 600_000).toISOString(), cle_idempotence: null });
  Object.assign(m.t.actions.get(x.id), { statut: 'echec', resultat: { cout_eur: 3333.33, lignes: [{ nom: 'Daim', note: 'payé 1 111,11 €' }] }, erreur: 'budget 5 555,55 € dépassé' });
  const sans = await outil(CHATGPT, 'action_consulter', { action_id: x.id });
  assert.doesNotMatch(balayable(sans), /4 321|31,4|2 222|3333|1 111|5 555/);
  const d = sans.structuredContent.donnees;
  assert.equal(d.erreur, 'budget [montant] dépassé');
  assert.equal(d.resultat.lignes[0].note, 'payé [montant]');
  assert.ok(!('cout_eur' in d.resultat));
  assert.match(d.resume, /marge visée \[taux\]/);
  const avec = await outil(CLAUDE, 'action_consulter', { action_id: x.id });
  assert.match(balayable(avec), /4 321,09 €.*31,4 %/);
  assert.equal(avec.structuredContent.donnees.resultat.cout_eur, 3333.33);
  // Couche actions seule (sans le filet du protocole) : même filtre.
  const v = actions.vueLecteur(CHATGPT, m.t.actions.get(x.id));
  assert.ok(!('cout_eur' in v.resultat), 'clé financière retirée dès la couche actions');
  assert.equal(v.resultat.lignes[0].note, 'payé [montant]');
  assert.equal(actions.vueLecteur(CLAUDE, m.t.actions.get(x.id)).resultat.cout_eur, 3333.33);
});

test('I2 — même clé de A puis de B : une seule ligne, B reçoit l’existante filtrée ; confirmation A puis B (et l’inverse) : une seule exécution, la seconde en conflit', async () => {
  for (const [premier, second] of [['CLAUDE', 'CHATGPT'], ['CHATGPT', 'CLAUDE']]) {
    const w = monde({ 'actions.stock.ajustement.conversation': true });
    const P = { type: 'stock.ajustement', params: { product_id: PRODUIT, mode: 'variation', valeur: 2, note: 'Recomptage' }, resume: 'Stock Daim +2 (coût d’achat 1 234,56 €)', consequences: [] };
    const a = await actions.preparerAction(await w.ctx(w.CLAUDE), { ...P, cleIdempotence: 'cle-commune-1' });
    const b = await actions.preparerAction(await w.ctx(w.CHATGPT), { ...P, cleIdempotence: 'cle-commune-1' });
    assert.equal(b.action_id, a.action_id);
    assert.equal(b.deja_preparee, true);
    assert.doesNotMatch(balayable(b), /1 234/, 'B reçoit l’existante filtrée');
    assert.match(balayable(a), /1 234,56 €/, 'A garde le chiffre');
    assert.equal(w.m.t.actions.size, 1);
    const r1 = await w.outil(w[premier], 'action_confirmer', { action_id: a.action_id, empreinte: a.empreinte });
    assert.equal(r1.structuredContent.donnees.statut, 'executee');
    const r2 = await w.brut(w[second], 'action_confirmer', { action_id: a.action_id, empreinte: a.empreinte });
    assert.equal(r2.isError, true);
    assert.match(r2.content[0].text, /déjà executee/);
    assert.equal(w.appels.stock, 1, `${premier} puis ${second} : une seule exécution`);
    // Rejeu de la même clé après l'exécution, depuis l'autre assistant : l'action exécutée est rendue, aucune nouvelle ligne.
    const rejeu = await actions.preparerAction(await w.ctx(w[second]), { ...P, cleIdempotence: 'cle-commune-1' });
    assert.equal(rejeu.action_id, a.action_id);
    assert.equal(rejeu.statut, 'executee');
    assert.equal(w.m.t.actions.size, 1, 'clé par personne, pas par assistant');
  }
});

test('I3 — sans la finance, aucune capacité retirée : lister, consulter, annuler, confirmer en conversation (montants masqués)', async () => {
  const w = monde({ 'actions.achats.proposition.conversation': true });
  const f = await w.outil(w.CLAUDE, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Avec finance' });
  const { action_id, empreinte } = f.structuredContent.donnees;
  const c = await w.outil(w.CHATGPT, 'action_consulter', { action_id });
  assert.equal(c.structuredContent.donnees.confirmable_ici, true);
  assert.equal(c.structuredContent.donnees.empreinte, empreinte);
  const ok = await w.outil(w.CHATGPT, 'action_confirmer', { action_id, empreinte });
  assert.equal(ok.structuredContent.donnees.statut, 'executee');
  assert.equal(chiffres(ok), null, 'confirmation : réponse filtrée');
  assert.equal(w.appels.achats, 1);
  // Annuler : une autre action (autre magasin → autre empreinte).
  const g = await w.outil(w.CLAUDE, 'achats_preparer_proposition', { motif: 'Tous magasins' });
  const an = await w.outil(w.CHATGPT, 'action_annuler', { action_id: g.structuredContent.donnees.action_id });
  assert.equal(an.structuredContent.donnees.statut, 'annulee');
});

test('I5 — D2 : A (finance, clé k1) et B (sans finance, clé k2) préparent le même e-mail sous autorisation : un seul envoi ; de même sans clé', async () => {
  for (const cles of [['k1-email-x', 'k2-email-x'], [null, null]]) {
    const w = monde({ 'politiques.actives': true });
    w.m.t.politiques.set('p1', { id: '77777777-7777-4777-8777-000000000001', type_action: 'client.email_operationnel', categories: [], user_id: KIERON, assistants: ['claude', 'chatgpt'], canal: 'operationnel', plafond_jour: 5, montant_max_minor: null, expire_le: new Date(Date.now() + 86_400_000).toISOString(), note: null, cree_le: new Date().toISOString(), cree_par: 'test', revoque_le: null, revoque_par: null });
    const P = { type: 'client.email_operationnel', params: { order_id: OID, numero: 'SD-0240', categorie: 'retard', objet: 'Votre commande SD-0240', texte: 'Bonjour Anna,\n\nVotre commande part demain, avec un jour de retard.', inbox_id: null }, resume: 'E-mail retard SD-0240', consequences: [], versionObjet: 'preparing' };
    const a = await actions.preparerAction(await w.ctx(w.CLAUDE), { ...P, cleIdempotence: cles[0] });
    assert.equal(a.statut, 'executee', 'A : envoyé sous autorisation — ' + JSON.stringify(a.politique));
    const b = await actions.preparerAction(await w.ctx(w.CHATGPT), { ...P, cleIdempotence: cles[1] });
    assert.equal(w.appels.mails, 1, `un seul envoi (clés ${cles.join('/')})`);
    assert.notEqual(b.statut, 'executee');
    assert.equal(b.identique_recente.action_id, a.action_id);
    // Même confirmée à la main, la seconde ne part pas dans l'heure.
    if (b.statut === 'en_attente') {
      const r = await w.backOffice(w.CHATGPT, b);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'conflit');
    }
    assert.equal(w.appels.mails, 1);
  }
});

test('I5 — deux variations de stock identiques préparées en parallèle par A et B : une seule exécution, la seconde confirmation en conflit (aussi pendant que la première est en cours)', async () => {
  const w = monde({ 'actions.stock.ajustement.conversation': true });
  const P = { type: 'stock.ajustement', params: { product_id: PRODUIT, mode: 'variation', valeur: -3, note: 'Casse' }, resume: 'Stock Daim −3', consequences: [] };
  // Préparations simultanées : aucune ne voit encore l'autre, deux lignes de même empreinte.
  const [a, b] = await Promise.all([actions.preparerAction(await w.ctx(w.CLAUDE), { ...P, cleIdempotence: 'k1-stock-x' }), actions.preparerAction(await w.ctx(w.CHATGPT), { ...P, cleIdempotence: 'k2-stock-x' })]);
  assert.equal(a.empreinte, b.empreinte);
  const deux = a.action_id !== b.action_id;
  // En cours : la première est retenue pendant l'exécution, la seconde est refusée.
  const lacher = w.retenue();
  const r1 = w.outil(w.CLAUDE, 'action_confirmer', { action_id: a.action_id, empreinte: a.empreinte });
  await new Promise(r => setImmediate(r));
  if (deux) {
    const pendant = await w.brut(w.CHATGPT, 'action_confirmer', { action_id: b.action_id, empreinte: b.empreinte });
    assert.equal(pendant.isError, true);
    assert.match(pendant.content[0].text, /identique en cours ou exécutée il y a moins de 60 minutes/);
    assert.doesNotMatch(pendant.content[0].text, /\d+[.,]\d{2}\s?€/);
  }
  lacher();
  assert.equal((await r1).structuredContent.donnees.statut, 'executee');
  // Après : toujours refusée.
  const apres = await w.brut(w.CHATGPT, 'action_confirmer', { action_id: b.action_id, empreinte: b.empreinte });
  assert.equal(apres.isError, true);
  assert.equal(w.appels.stock, 1);
  // Préparée après coup : l'existante en cours ou en attente est rendue telle quelle.
  const w2 = monde();
  const x = await actions.preparerAction(await w2.ctx(w2.CLAUDE), { ...P, cleIdempotence: 'k1-stock-y' });
  const y = await actions.preparerAction(await w2.ctx(w2.CHATGPT), { ...P, cleIdempotence: 'k2-stock-y' });
  assert.equal(y.action_id, x.action_id);
  assert.equal(y.deja_preparee, true);
  assert.equal(w2.m.t.actions.size, 1);
});

test('I5 Supply 1 — préparée et confirmée à 23:50 (Paris), même préparation à 00:05 le lendemain (nouvelle clé, même empreinte) : refusée, un seul POST, aucun montant dans le refus', async () => {
  const w = monde();
  const t0 = paris(2, '23:50');
  w.regler(t0.toISOString());
  const f = await w.outil(w.CLAUDE, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Soir' });
  assert.equal((await w.backOffice(w.CLAUDE, f.structuredContent.donnees)).ok, true);
  w.regler(plus(t0, 15).toISOString());
  for (const qui of [w.CLAUDE, w.CHATGPT]) {
    const n = await w.outil(qui, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Lendemain' });
    const d = n.structuredContent.donnees;
    assert.equal(d.empreinte, f.structuredContent.donnees.empreinte, 'même empreinte');
    if (d.statut === 'en_attente') {
      assert.ok(d.identique_recente, 'prévenu à la préparation');
      const r = await w.backOffice(qui, d);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'conflit');
      assert.match(r.raison, /exécutée il y a moins de 60 minutes/);
      assert.doesNotMatch(r.raison, /€|\d+[.,]\d|\d{3}|budget|dépense/i, 'aucun montant dans le refus');
    }
  }
  assert.equal(w.appels.achats, 1);
});

test('I5 Supply 2 — deux actions identiques en attente confirmées l’une après l’autre au back-office : la seconde refusée, un POST ; de même quand la première est encore en cours', async () => {
  for (const enCours of [false, true]) {
    const w = monde();
    const base = { type: 'achats.proposition', niveau: 3, params: { budget_eur: null, fournisseur_id: GEKAS }, resume: 'Proposition', consequences: [], montant_minor: null, devise: null, version_objet: null, user_id: KIERON, expire_le: new Date(Date.now() + 600_000).toISOString(), cle_idempotence: null };
    const crypto = charger('src/lib/mcp/crypto.ts');
    const h = crypto.empreinteAction({ type: base.type, params: base.params, userId: KIERON, montantMinor: null, versionObjet: null });
    const x1 = await w.m.creerAction({ ...base, empreinte: h, client_id: 'c-claude' });
    const x2 = await w.m.creerAction({ ...base, empreinte: h, client_id: 'c-chatgpt' });
    const lacher = enCours ? w.retenue() : null;
    const p1 = w.backOffice(w.CLAUDE, { action_id: x1.id, empreinte: h });
    if (enCours) await new Promise(r => setImmediate(r));
    else assert.equal((await p1).ok, true);
    const r2 = await w.backOffice(w.CHATGPT, { action_id: x2.id, empreinte: h });
    assert.equal(r2.ok, false, enCours ? 'première en cours' : 'première exécutée');
    assert.equal(r2.code, 'conflit');
    if (lacher) { lacher(); assert.equal((await p1).ok, true); }
    assert.equal(w.appels.achats, 1);
    assert.equal(w.m.t.actions.get(x2.id).statut, 'en_attente', 'la refusée reste en attente : rien d’autre ne bouge');
  }
});

test('I5 Supply 3 — aucune capacité retirée : 61 min plus tard, ou le lendemain hors fenêtre, une nouvelle proposition identique passe', async () => {
  for (const ecart of [61, 24 * 60]) {
    const w = monde();
    const t0 = paris(2, '23:50');
    w.regler(t0.toISOString());
    const f = await w.outil(w.CLAUDE, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Soir' });
    assert.equal((await w.backOffice(w.CLAUDE, f.structuredContent.donnees)).ok, true);
    // Tentative refusée dans la fenêtre (00:05), puis nouvelle préparation hors fenêtre.
    w.regler(plus(t0, 15).toISOString());
    const refusee = await w.outil(w.CHATGPT, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Trop tôt' });
    assert.equal((await w.backOffice(w.CHATGPT, refusee.structuredContent.donnees)).ok, false);
    w.regler(plus(t0, ecart).toISOString());
    const n = await w.outil(w.CHATGPT, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Hors fenêtre' });
    const d = n.structuredContent.donnees;
    assert.ok(!d.identique_recente);
    const r = await w.backOffice(w.CHATGPT, d);
    assert.equal(r.ok, true, `${ecart} min : ${r.raison}`);
    assert.equal(w.appels.achats, 2);
  }
});

test('I5 Supply 4 — le message de refus ne contient aucun montant (ni budget ni dépense), pour un lecteur avec ou sans finance', async () => {
  const w = monde({ 'actions.achats.proposition.conversation': true });
  const f = await w.outil(w.CLAUDE, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Soir' });
  await w.outil(w.CLAUDE, 'action_confirmer', { action_id: f.structuredContent.donnees.action_id, empreinte: f.structuredContent.donnees.empreinte });
  // Deuxième ligne identique (préparée en parallèle) : refusée à la prise.
  const a = w.m.t.actions.get(f.structuredContent.donnees.action_id);
  const x = await w.m.creerAction({ ...a, statut: undefined, cle_idempotence: null, expire_le: new Date(Date.now() + 600_000).toISOString() });
  for (const qui of [w.CLAUDE, w.CHATGPT]) {
    const r = await w.brut(qui, 'action_confirmer', { action_id: x.id, empreinte: x.empreinte });
    assert.equal(r.isError, true);
    assert.equal(chiffres(r), null);
    assert.doesNotMatch(r.content[0].text, /€|\d+[.,]\d/);
  }
  assert.equal(w.appels.achats, 1);
});

test('portée finance : dans l’autre sens (sans finance d’abord, finance ensuite), une seule action, rien de perdu', async () => {
  const { m, CLAUDE, CHATGPT, outil } = monde();
  const n = await outil(CHATGPT, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Sans finance' });
  assert.equal(chiffres(n), null);
  const id = n.structuredContent.donnees.action_id;
  const f = await outil(CLAUDE, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Avec finance' });
  assert.equal(f.structuredContent.donnees.action_id, id);
  assert.equal(f.structuredContent.donnees.deja_preparee, true);
  assert.ok(chiffres(f), 'la finance garde ses chiffres du moteur');
  assert.equal(m.t.actions.size, 1);
});

test('clé d’une action expirée : une nouvelle préparation n’est pas bloquée jusqu’au lendemain', async () => {
  const w = monde();
  const f = await w.outil(w.CLAUDE, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Matin' });
  const a = w.m.t.actions.get(f.structuredContent.donnees.action_id);
  a.statut = 'expiree';
  const n = await w.outil(w.CLAUDE, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Midi' });
  assert.notEqual(n.structuredContent.donnees.action_id, a.id);
  assert.equal(n.structuredContent.donnees.statut, 'en_attente');
  // Le rejeu suivant retrouve la nouvelle par l'empreinte, sans troisième ligne.
  const r = await w.outil(w.CLAUDE, 'achats_preparer_proposition', { magasin: 'Gekas', motif: 'Midi bis' });
  assert.equal(r.structuredContent.donnees.action_id, n.structuredContent.donnees.action_id);
  assert.equal(w.m.t.actions.size, 2);
});

test('portée finance : titres de propositions — montants et taux financiers masqués sans la finance, gardés avec', async () => {
  const { m, CLAUDE, CHATGPT, outil } = monde();
  await m.creerProposition({ type: 'fiche_textes', titre: 'Kanelbulle — marge visée 4 321,09 € sur la tournée, contribution 12 %', contenu: {}, user_id: KIERON, client_id: 'c-claude', assistant: 'claude' });
  const sans = await outil(CHATGPT, 'propositions_lister', {});
  assert.doesNotMatch(balayable(sans), /4 321|12 %/);
  assert.match(sans.structuredContent.donnees[0].titre, /\[montant\].*\[taux\]/);
  const avec = await outil(CLAUDE, 'propositions_lister', {});
  assert.match(avec.structuredContent.donnees[0].titre, /4 321,09 €.*12 %/);
});
