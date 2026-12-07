import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON } from './magasin-memoire.mjs';

/* Lot 4 : campagnes e-mail et codes promo. Base, pont et envois
   factices : on compte ce qui serait réellement transmis aux routes
   /api/marketing et /api/email. Aucune campagne ne part pendant les tests :
   l'envoi réel n'est fait que par le cron des campagnes, jamais par le MCP. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const actions = charger('src/lib/mcp/actions.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');
const mk = charger('src/lib/mcp/outils/marketing.ts');

process.env.NEXT_PUBLIC_FRONT_URL = 'https://boutique.exemple.test';
const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const CID = '88888888-8888-4888-8888-000000000001';
const P1 = 'f2200000-0000-4000-8000-000000000001';
const ABONNES = ['a@exemple.test', 'b@exemple.test', 'c@exemple.test'];

function requete(lignes) {
  const filtres = []; let lim = 1000; let tri = null;
  const ch = {
    select: () => ch,
    order: (k, o) => { tri = tri || [k, o?.ascending !== false]; return ch; },
    eq: (k, v) => { filtres.push(r => r[k] === v); return ch; },
    in: (k, vs) => { filtres.push(r => vs.includes(r[k])); return ch; },
    gte: (k, v) => { filtres.push(r => String(r[k]) >= String(v)); return ch; },
    limit: (n) => { lim = n; return ch; },
    rows: () => {
      let r = lignes().filter(x => filtres.every(f => f(x)));
      if (tri) r = r.sort((a, b) => (String(a[tri[0]]) < String(b[tri[0]]) ? -1 : 1) * (tri[1] ? 1 : -1));
      return r.slice(0, lim).map(x => ({ ...x }));
    },
    maybeSingle: () => Promise.resolve({ data: ch.rows()[0] ?? null, error: null }),
    then: (ok, ko) => Promise.resolve({ data: ch.rows(), error: null }).then(ok, ko),
  };
  return ch;
}

function commandesPayees(n, { prix = 12, port = 4.9 } = {}) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ id: `o${i}`, jour: `2026-12-0${(i % 6) + 1}`, canal: 'web', currency: 'EUR', shipping: port, lines: [{ product_id: P1, qty: 2, price: prix }] });
  return out;
}

const sources = (sur = {}) => ({
  devise: 'EUR',
  produits: new Map([[P1, { cout: 3, lot: false, categorieId: null, fournisseurId: null }]]),
  reglages: { tauxCotisations: 0.124, preparationMinor: 50, autresVariablesMinor: 10, emballageCaisseMinor: null, emballageWebMinor: 20 },
  franchiseTva: true,
  transport: { mondial_relay: { minor: 520, points: 12 } },
  frais: { fixeMinor: 25, taux: 0.015, points: 40 },
  plancherMinor: 400,
  tauxMin: null,
  ...sur,
});

function monde(reglages = {}, { payees = commandesPayees(40), src = sources(), mode = 'mondial_relay', produits } = {}) {
  const m = magasinMemoire({ reglages }); profils(m);
  const tables = {
    marketing_campaigns: [],
    promo_codes: [],
    orders: payees.map(o => ({ id: o.id, delivery_mode: typeof mode === 'function' ? mode(o) : mode })),
    products: produits || [{ id: P1, price: 12, is_active: true, category_id: null, discount_type: null, discount_value: null, discount_start: null, discount_end: null }],
    categories: [],
  };
  const growth = { v_paid_orders: payees };
  const envois = [], ecritures = [];
  let n = 0;
  const db = {
    from: (t) => requete(() => tables[t] || []),
    schema: (s) => ({ from: (t) => requete(() => (s === 'mcp' && t === 'actions' ? Array.from(m.t.actions.values()) : s === 'growth' ? growth[t] || [] : [])) }),
  };
  const pont = {
    async appeler(_h, appel) {
      const methode = appel.methode || 'GET';
      if (appel.chemin === '/api/email' && methode === 'GET') return { statut: 200, json: { configured: true, from: 'Boutique <boutique@exemple.test>' } };
      if (appel.chemin === '/api/email') { envois.push(appel.corps); return { statut: 200, json: { success: true } }; }
      if (appel.chemin === '/api/marketing' && methode === 'POST') {
        ecritures.push({ methode, query: appel.query, corps: appel.corps });
        if (appel.query?.tab === 'promo') { const c = { id: 'p' + (++n), ...appel.corps }; tables.promo_codes.push(c); return { statut: 200, json: { code: c } }; }
        const c = { id: CID.slice(0, -1) + String(++n), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), started_at: null, ...appel.corps };
        tables.marketing_campaigns.push(c); return { statut: 200, json: { campaign: c } };
      }
      if (appel.chemin === '/api/marketing' && methode === 'PUT') {
        ecritures.push({ methode, query: appel.query, corps: appel.corps });
        const c = tables.marketing_campaigns.find(x => x.id === appel.query.id);
        Object.assign(c, appel.corps, { updated_at: new Date(Date.now() + 1).toISOString() });
        return { statut: 200, json: { campaign: { ...c } } };
      }
      return { statut: 404, json: {} };
    },
  };
  mk.viderCacheEligibles();
  mk.dependances.destinataires = async () => ABONNES;
  mk.dependances.sourcesRentabilite = async () => src;
  return { m, tables, envois, ecritures, db, pont };
}

function acteur(m, userId, niveau, assistant = 'claude') {
  const p = m.t.profils.get(userId);
  return { userId, libelle: p.libelle, emailMasque: null, clientId: 'c-' + userId.slice(0, 4), assistant, niveau, domaines: new Set(p.domaines), outilsInterdits: new Set(), natureJeton: 'acces' };
}

async function appel(w, a, name, args) {
  const reglages = await w.m.reglages();
  const env = { acteur: a, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: w.m, config: C, reglages, pont: w.pont, maintenant: new Date(), db: w.db } };
  return (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, env)).result;
}

async function confirmer(w, d, canal = 'back_office') {
  return actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: d.action_id, empreinte: d.empreinte, par: acteur(w.m, KIERON, 3), canal, pontPour: () => w.pont, db: w.db });
}

const CAMPAGNE = {
  nom: 'Fika de décembre', objet: 'Le kanelbulle de l’Avent est arrivé', segment: 'newsletter', titre: 'Une fika pour décembre',
  texte: 'Bonjour,\n\nNotre sélection de l’Avent est en ligne : pepparkakor, glögg sans alcool et kanelbullar.\n\nÀ bientôt.',
  bouton_libelle: 'Voir la sélection', bouton_lien: 'https://boutique.exemple.test/noel',
};
const dans = (h) => new Date(Date.now() + h * 3_600_000).toISOString();

async function brouillonTeste(w) {
  const r = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_campagne', CAMPAGNE);
  assert.equal(r.isError, false, r.content[0].text);
  assert.equal((await confirmer(w, r.structuredContent.donnees)).ok, true);
  const id = w.tables.marketing_campaigns.at(-1).id;
  const t = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_test', { campagne_id: id });
  assert.equal(t.isError, false, t.content[0].text);
  const ok = await confirmer(w, t.structuredContent.donnees);
  assert.equal(ok.ok, true, ok.raison);
  return id;
}

test('contenu de campagne : HTML, adresse, téléphone et lien hors boutique refusés ; liens boutique permis', () => {
  for (const t of ['<script>x</script>', 'Écrivez à moi@ailleurs.fr', 'Appelez le +33 6 12 34 56 78', 'Voir https://bit.ly/abc'])
    assert.ok(mk.controleCampagne([t]), t);
  assert.equal(mk.controleCampagne(['Voir https://boutique.exemple.test/noel', '−10 % sur les pepparkakor']), null);
  const html = mk.htmlCampagne({ titre: 'A & B', texte: 'x <y>', bouton_libelle: 'Go', bouton_lien: 'https://boutique.exemple.test/' });
  assert.match(html, /A &amp; B/);
  assert.match(html, /x &lt;y&gt;/);
});

test('éligibles : un nombre, jamais une adresse', async () => {
  const w = monde();
  const r = await appel(w, acteur(w.m, KIERON, 1), 'marketing_eligibles', { segment: 'newsletter' });
  assert.equal(r.isError, false, r.content[0].text);
  assert.equal(r.structuredContent.donnees.eligibles, 3);
  assert.ok(!JSON.stringify(r).includes('@exemple.test'));
});

test('brouillon puis test : rien ne part aux clients ; le test va à l’adresse de la boutique seulement', async () => {
  const w = monde({ 'execution.active': true });
  const id = await brouillonTeste(w);
  const c = w.tables.marketing_campaigns.find(x => x.id === id);
  assert.equal(c.status, 'draft');
  assert.equal(JSON.parse(c.content).html.includes('Une fika pour décembre'), true);
  assert.equal(w.envois.length, 1);
  assert.equal(w.envois[0].type, 'test_campaign');
  assert.equal(w.envois[0].to, 'boutique@exemple.test');
  assert.ok(!ABONNES.some(e => JSON.stringify(w.envois).includes(e)));
});

test('programmation : refusée sans test du contenu exact, puis confirmée depuis le back-office seulement', async () => {
  const w = monde({ 'execution.active': true, 'actions.marketing.campagne_programmer.conversation': true });
  const r0 = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_campagne', CAMPAGNE);
  await confirmer(w, r0.structuredContent.donnees);
  const id = w.tables.marketing_campaigns.at(-1).id;
  const sans = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_programmation', { campagne_id: id, envoi_le: dans(48) });
  assert.equal(sans.isError, true);
  assert.match(sans.content[0].text, /test/);

  const t = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_test', { campagne_id: id });
  await confirmer(w, t.structuredContent.donnees);
  const r = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_programmation', { campagne_id: id, envoi_le: dans(48) });
  assert.equal(r.isError, false, r.content[0].text);
  const d = r.structuredContent.donnees;
  assert.equal(d.statut, 'en_attente');
  assert.ok(d.consequences.some(x => /3 personnes/.test(x)));
  const conv = await confirmer(w, d, 'conversation');
  assert.equal(conv.ok, false, 'jamais confirmable dans la conversation');
  const ok = await confirmer(w, d);
  assert.equal(ok.ok, true, ok.raison);
  const c = w.tables.marketing_campaigns.find(x => x.id === id);
  assert.equal(c.status, 'scheduled');
  assert.equal(w.envois.length, 1, 'seul le test est parti');
});

test('programmation : contenu modifié après le test, date trop proche, autre campagne à moins de 72 h', async () => {
  const w = monde({ 'execution.active': true });
  const id = await brouillonTeste(w);
  const proche = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_programmation', { campagne_id: id, envoi_le: dans(1) });
  assert.equal(proche.isError, true);
  w.tables.marketing_campaigns.push({ id: '88888888-8888-4888-8888-0000000000ff', name: 'Autre', type: 'email', status: 'scheduled', scheduled_at: dans(60), created_at: new Date().toISOString() });
  const voisine = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_programmation', { campagne_id: id, envoi_le: dans(48) });
  assert.equal(voisine.isError, true);
  assert.match(voisine.content[0].text, /72 h/);
  w.tables.marketing_campaigns.pop();
  w.tables.marketing_campaigns.find(x => x.id === id).content = JSON.stringify({ html: '<p>autre texte</p>', design: null });
  const modifie = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_programmation', { campagne_id: id, envoi_le: dans(48) });
  assert.equal(modifie.isError, true);
  assert.match(modifie.content[0].text, /test/);
});

test('programmation : la campagne modifiée entre préparation et confirmation n’est pas programmée', async () => {
  const w = monde({ 'execution.active': true });
  const id = await brouillonTeste(w);
  const r = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_programmation', { campagne_id: id, envoi_le: dans(48) });
  assert.equal(r.isError, false, r.content[0].text);
  w.tables.marketing_campaigns.find(x => x.id === id).updated_at = new Date(Date.now() + 5000).toISOString();
  const ko = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ko.ok, false);
  assert.equal(w.tables.marketing_campaigns.find(x => x.id === id).status, 'draft');
});

test('code promo : garde-fou rejoué sur les commandes récentes, confirmation back-office seulement', async () => {
  const w = monde({ 'execution.active': true, 'actions.marketing.code_promo.conversation': true });
  const auj = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date());
  const fin = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date(Date.now() + 20 * 86_400_000));
  const r = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_code', { code: 'fika10', type: 'percent', valeur: 10, minimum_eur: 20, du: auj, au: fin });
  assert.equal(r.isError, false, r.content[0].text);
  const d = r.structuredContent.donnees;
  assert.equal(d.garde_fou.simulees, 40);
  assert.equal(d.garde_fou.au_dessus, 40);
  assert.equal((await confirmer(w, d, 'conversation')).ok, false);
  const ok = await confirmer(w, d);
  assert.equal(ok.ok, true, ok.raison);
  assert.equal(w.tables.promo_codes[0].code, 'FIKA10');
  assert.equal(w.tables.promo_codes[0].value, 10);
});

test('code promo : refus si plancher non fixé, remise trop forte, échantillon trop petit ou code existant', async () => {
  const auj = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date());
  const fin = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date(Date.now() + 20 * 86_400_000));
  const base = { code: 'FIKA', type: 'percent', valeur: 10, minimum_eur: 0, du: auj, au: fin };
  // Chaque monde remplace les dépendances partagées : le créer juste avant son cas.
  const cas = [
    [() => monde({}, { src: sources({ plancherMinor: null }) }), base, /plancher/],
    [() => monde(), { ...base, valeur: 50 }, /sous le plancher/],
    [() => monde({}, { payees: commandesPayees(29) }), base, /trop peu/],
    [() => monde({}, { src: sources({ produits: new Map() }) }), base, /coûts inconnus/],
  ];
  for (const [creer, args, motif] of cas) {
    const w = creer();
    const r = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_code', args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(r.content[0].text, motif);
    assert.equal(w.m.t.actions.size, 0);
  }
  const w = monde();
  w.tables.promo_codes.push({ id: 'x', code: 'FIKA' });
  const doublon = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_code', base);
  assert.match(doublon.content[0].text, /existe déjà/);
});

test('garde-fou (lot 4, Supply) : prix d’aujourd’hui, produit retiré, retrait sans port, mode inconnu au q90, seuils 30 / 80 % / 0', async () => {
  const auj = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date());
  const fin = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date(Date.now() + 20 * 86_400_000));
  const base = { code: 'FIKA', type: 'percent', valeur: 10, minimum_eur: 0, du: auj, au: fin };
  const P2 = 'f2200000-0000-4000-8000-000000000002';
  const prod = (sur = {}) => ({ id: P1, price: 12, is_active: true, category_id: null, discount_type: null, discount_value: null, discount_start: null, discount_end: null, ...sur });
  const juger = async (w, args = base) => appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_code', args);
  // Référence : accepté.
  assert.equal((await juger(monde())).isError, false);
  // 1. Prix d'aujourd'hui : l'historique dit 12 €, la fiche dit 5 € → refus (l'ancien calcul acceptait).
  let r = await juger(monde({}, { produits: [prod({ price: 5 })] }));
  assert.equal(r.isError, true); assert.match(r.content[0].text, /sous le plancher/);
  // Remise produit en cours prise en compte comme au panier.
  r = await juger(monde({}, { produits: [prod({ discount_type: 'percent', discount_value: 60, discount_start: null, discount_end: '2099-12-31' })] }));
  assert.equal(r.isError, true); assert.match(r.content[0].text, /sous le plancher/);
  // 2. Produit retiré de la vente : commandes écartées → trop peu.
  r = await juger(monde({}, { produits: [prod({ is_active: false })] }));
  assert.equal(r.isError, true); assert.match(r.content[0].text, /trop peu/);
  r = await juger(monde({}, { produits: [] }));
  assert.equal(r.isError, true); assert.match(r.content[0].text, /trop peu/);
  // 3. Livraison offerte : les retraits ne sont pas concernés.
  r = await juger(monde({}, { mode: 'pickup' }), (({ valeur, ...b }) => ({ ...b, type: 'free_shipping' }))(base));
  assert.equal(r.isError, true); assert.match(r.content[0].text, /trop peu/);
  // 4. Mode inconnu : rejoué au mode le plus cher (q90), pas ignoré.
  const cher = sources({ transport: { mondial_relay: { minor: 520, points: 12 }, chronopost: { minor: 2500, points: 12 } } });
  assert.equal((await juger(monde({}, { src: cher }))).isError, false, 'mode connu : accepté');
  r = await juger(monde({}, { src: cher, mode: '' }));
  assert.equal(r.isError, true); assert.match(r.content[0].text, /sous le plancher/);
  assert.equal(mk.modeQ90(cher), 'chronopost');
  assert.equal(mk.modeQ90(sources({ transport: {} })), null);
  // 5. Seuils : 30 jugées (29 → refus), 80 % jugeables, tolérance 0.
  r = await juger(monde({}, { payees: commandesPayees(30) }));
  assert.equal(r.isError, false, '30 commandes jugées suffisent');
  const melange = commandesPayees(40).map((o, i) => (i < 9 ? { ...o, lines: [{ product_id: P2, qty: 2, price: 12 }] } : o));
  r = await juger(monde({}, { payees: melange, produits: [prod(), prod({ id: P2 })] }));
  assert.equal(r.isError, true, '31 jugeables sur 40 : sous 80 %'); assert.match(r.content[0].text, /coûts inconnus/);
  const unePetite = commandesPayees(40).map((o, i) => (i === 0 ? { ...o, lines: [{ product_id: P1, qty: 1, price: 12 }], shipping: 0 } : o));
  r = await juger(monde({}, { payees: unePetite }), { ...base, valeur: 30 });
  assert.equal(r.isError, true, 'une seule sous le plancher suffit'); assert.match(r.content[0].text, /1 commande\(s\) sur 40/);
});

test('garde-fou sans la portée finance (L4-B) : accepté ou refusé, motif générique, aucun nombre', async () => {
  const auj = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date());
  const fin = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date(Date.now() + 20 * 86_400_000));
  const base = { code: 'FIKA', type: 'percent', valeur: 10, minimum_eur: 0, du: auj, au: fin };
  const sansFinance = (m) => { const a = acteur(m, KIERON, 3); a.domaines = new Set([...a.domaines].filter(d => d !== 'finance')); return a; };
  let w = monde();
  let r = await appel(w, sansFinance(w.m), 'marketing_preparer_code', base);
  assert.equal(r.isError, false, r.content[0].text);
  assert.deepEqual(r.structuredContent.donnees.garde_fou, { accepte: true });
  const action = Array.from(w.m.t.actions.values())[0];
  assert.doesNotMatch(JSON.stringify(action.consequences), /\d+ commandes|jugeables|sans coût/);
  assert.doesNotMatch(r.content[0].text, /jugeables|simulees|au_dessus/);
  for (const [creer, args] of [[() => monde(), { ...base, valeur: 50 }], [() => monde({}, { payees: commandesPayees(29) }), base], [() => monde({}, { src: sources({ produits: new Map() }) }), base]]) {
    w = creer();
    r = await appel(w, sansFinance(w.m), 'marketing_preparer_code', args);
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /Garde-fou de rentabilité : refusé/);
    assert.doesNotMatch(r.content[0].text, /\d/, r.content[0].text);
  }
  // Avec la portée finance : le détail chiffré.
  w = monde();
  r = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_code', { ...base, valeur: 50 });
  assert.match(r.content[0].text, /\d+ commande\(s\) sur \d+/);
});

test('aucun type marketing n’est délégable : une autorisation permanente ne les couvre jamais', () => {
  for (const t of ['marketing.campagne_brouillon', 'marketing.campagne_test', 'marketing.campagne_programmer', 'marketing.campagne_deprogrammer', 'marketing.code_promo']) {
    const ty = actions.typeAction(t);
    assert.ok(ty, t);
    assert.equal(ty.delegation, undefined, t);
  }
  assert.equal(actions.typeAction('marketing.campagne_programmer').conversationPossible, false);
  assert.equal(actions.typeAction('marketing.code_promo').conversationPossible, false);
});

test('niveau 1 : lecture des campagnes sans contenu ni destinataire ; pas de préparation', async () => {
  const w = monde();
  w.tables.marketing_campaigns.push({ id: CID, name: 'N', type: 'email', status: 'completed', subject: 'S', content: '<p>secret</p>', target_segment: 'newsletter', sent_count: 10, delivered_count: 9, open_count: 3, click_count: 1, bounced_count: 1, created_at: '2026-12-01T00:00:00Z' });
  const r = await appel(w, acteur(w.m, KIERON, 1), 'marketing_campagnes', {});
  assert.equal(r.isError, false, r.content[0].text);
  assert.equal(r.structuredContent.donnees[0].taux_ouverture, 33.3);
  assert.ok(!JSON.stringify(r).includes('secret'));
  const p = await appel(w, acteur(w.m, KIERON, 1), 'marketing_preparer_campagne', CAMPAGNE);
  assert.equal(p.isError, true);
});
