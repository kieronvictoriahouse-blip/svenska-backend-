import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON, balayable } from './magasin-memoire.mjs';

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

const SELECTS = [];   // colonnes demandées : la base factice les ignore, les tests les vérifient
function requete(lignes) {
  const filtres = []; let lim = 1000; let tri = null;
  const ch = {
    select: (s) => { SELECTS.push(String(s)); return ch; },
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
  const jourIlYa = (j) => new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date(Date.now() - j * 86_400_000));   // relatif : jamais hors de la fenêtre de 90 jours
  for (let i = 0; i < n; i++) out.push({ id: `o${i}`, jour: jourIlYa((i % 6) + 1), canal: 'web', currency: 'EUR', shipping: port, lines: [{ product_id: P1, qty: 2, price: prix }] });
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

test('garde-fou (Conversion L32) : remises jugées au jour de Paris — produit commencée hier appliquée, catégorie finie hier ignorée', async () => {
  const jourP = (decalageJours) => new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date(Date.now() + decalageJours * 86_400_000));
  const base = { code: 'FIKA', type: 'percent', valeur: 10, minimum_eur: 0, du: jourP(0), au: jourP(20) };
  const prod = (sur = {}) => ({ id: P1, price: 12, is_active: true, discount_type: null, discount_value: null, discount_start: null, discount_end: null, categories: null, ...sur });
  const juger = async (w) => appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_code', base);
  // Remise produit de 60 % commencée hier (jour de Paris), finie dans 20 jours : appliquée → sous le plancher.
  let r = await juger(monde({}, { produits: [prod({ discount_type: 'percent', discount_value: 60, discount_start: jourP(-1), discount_end: jourP(20) })] }));
  assert.equal(r.isError, true, 'remise commencée hier : appliquée'); assert.match(r.content[0].text, /sous le plancher/);
  // Même remise, mais qui ne commence que demain : pas encore appliquée → accepté.
  r = await juger(monde({}, { produits: [prod({ discount_type: 'percent', discount_value: 60, discount_start: jourP(1), discount_end: jourP(20) })] }));
  assert.equal(r.isError, false, r.content[0].text);
  // Remise de catégorie de 60 % finie hier : ignorée → accepté.
  r = await juger(monde({}, { produits: [prod({ categories: { discount_type: 'percent', discount_value: 60, discount_start: jourP(-30), discount_end: jourP(-1) } })] }));
  assert.equal(r.isError, false, r.content[0].text);
  // Contrôle : la même remise de catégorie qui finit aujourd'hui est appliquée.
  r = await juger(monde({}, { produits: [prod({ categories: { discount_type: 'percent', discount_value: 60, discount_start: jourP(-30), discount_end: jourP(0) } })] }));
  assert.equal(r.isError, true, 'remise de catégorie finissant aujourd’hui : appliquée'); assert.match(r.content[0].text, /sous le plancher/);
});

test('garde-fou (Supply, a4d55b0) : variantes au tarif du checkout, mode renseigné sans coût, remise de catégorie, 24–29 jugées sur 30', async () => {
  const auj = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date());
  const fin = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date(Date.now() + 20 * 86_400_000));
  const base = { code: 'FIKA', type: 'percent', valeur: 10, minimum_eur: 0, du: auj, au: fin };
  const P2 = 'f2200000-0000-4000-8000-000000000002';
  const prod = (sur = {}) => ({ id: P1, price: 9, is_active: true, discount_type: null, discount_value: null, discount_start: null, discount_end: null, product_variants: [{ label: 'Petit', price: 5 }, { label: 'Grand', price: 12 }], categories: null, ...sur });
  const juger = async (w) => appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_code', base);
  const avecVariante = (v) => commandesPayees(40).map(o => ({ ...o, lines: [{ product_id: P1, qty: 2, price: 12, variant: v }] }));
  // Produit à 9 € sans variante : accepté. Variante « Petit » à 5 € : refusée (au prix du produit, elle serait passée à tort).
  assert.equal((await juger(monde({}, { payees: avecVariante(undefined), produits: [prod()] }))).isError, false);
  assert.equal((await juger(monde({}, { payees: avecVariante('Grand'), produits: [prod()] }))).isError, false);
  let r = await juger(monde({}, { payees: avecVariante('Petit'), produits: [prod()] }));
  assert.equal(r.isError, true); assert.match(r.content[0].text, /sous le plancher/);
  // Variante disparue : commandes écartées, jamais tarifées au prix du produit.
  r = await juger(monde({}, { payees: avecVariante('Moyen'), produits: [prod()] }));
  assert.equal(r.isError, true); assert.match(r.content[0].text, /trop peu/);
  // Mode renseigné (domicile_frais) absent des coûts de transport : coûts manquants, pas le q90.
  r = await juger(monde({}, { mode: 'domicile_frais' }));
  assert.equal(r.isError, true); assert.match(r.content[0].text, /coûts inconnus/);
  // Colonnes lues comme le checkout : variantes et remise de catégorie embarquées.
  assert.ok(SELECTS.some(s => /product_variants\(label, price\)/.test(s) && /categories\(discount_type, discount_value, discount_start, discount_end\)/.test(s)), 'lecture des produits comme le checkout');
  // G3 : remise de catégorie en cours, lue avec le produit comme au checkout.
  r = await juger(monde({}, { produits: [prod({ price: 12, product_variants: [], categories: { discount_type: 'percent', discount_value: 60, discount_start: null, discount_end: '2099-12-31' } })] }));
  assert.equal(r.isError, true); assert.match(r.content[0].text, /sous le plancher/);
  // G12 : 30 simulées, 24 à 29 jugeables (≥ 80 % mais < 30) → refus.
  for (const sansCout of [1, 6]) {
    const payees = commandesPayees(30).map((o, i) => (i < sansCout ? { ...o, lines: [{ product_id: P2, qty: 2, price: 12 }] } : o));
    r = await juger(monde({}, { payees, produits: [prod({ price: 12, product_variants: [] }), prod({ id: P2, price: 12, product_variants: [] })] }));
    assert.equal(r.isError, true, `${30 - sansCout} jugées sur 30`); assert.match(r.content[0].text, /trop peu de commandes payées jugeables/);
  }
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

// ─── L4-C (Conversion) : un test par mutation survivante ──────────────
const jourP = (n) => new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date(Date.now() + n * 86_400_000));
const CODE = { code: 'FIKA', type: 'percent', valeur: 10, minimum_eur: 0, du: jourP(0), au: jourP(20) };
const P2c = 'f2200000-0000-4000-8000-000000000002';
const prodC = (sur = {}) => ({ id: P1, price: 12, is_active: true, discount_type: null, discount_value: null, discount_start: null, discount_end: null, ...sur });
const jugerC = async (w, args) => appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_code', { ...CODE, ...args });

test('L3 : le garde-fou est rejoué à la confirmation (sources changées entre-temps → rien n’est créé)', async () => {
  const w = monde({ 'execution.active': true });
  const r = await jugerC(w, {});
  assert.equal(r.isError, false, r.content[0].text);
  mk.dependances.sourcesRentabilite = async () => sources({ plancherMinor: 5000 });
  const ko = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ko.ok, false);
  assert.match(ko.raison, /garde-fou de rentabilité : refusé à la confirmation/);
  assert.equal(w.tables.promo_codes.length, 0);
});

test('L4 : les trois seuils à leur limite exacte (30 jugées, 80 % jugeables, tolérance 0)', async () => {
  // 30 jugées : accepté ; 29 : refusé (déjà couvert ci-dessus, rejoué ici pour la limite).
  assert.equal((await jugerC(monde({}, { payees: commandesPayees(30) }), {})).isError, false);
  assert.equal((await jugerC(monde({}, { payees: commandesPayees(29) }), {})).isError, true);
  // 80 % pile (32 sur 40) : accepté ; 31 sur 40 : refusé.
  for (const [sansCout, refuse] of [[8, false], [9, true]]) {
    const payees = commandesPayees(40).map((o, i) => (i < sansCout ? { ...o, lines: [{ product_id: P2c, qty: 2, price: 12 }] } : o));
    const r = await jugerC(monde({}, { payees, produits: [prodC(), prodC({ id: P2c })] }), {});
    assert.equal(r.isError, refuse, `${40 - sansCout} jugeables sur 40`);
  }
  // Tolérance 0 : une seule commande sous le plancher suffit (39 au-dessus).
  const une = commandesPayees(40).map((o, i) => (i === 0 ? { ...o, lines: [{ product_id: P1, qty: 1, price: 12 }], shipping: 0 } : o));
  const r = await jugerC(monde({}, { payees: une }), { valeur: 30 });
  assert.equal(r.isError, true); assert.match(r.content[0].text, /1 commande\(s\) sur 40/);
});

test('L13 : livraison offerte = port à 0 dans le calcul (avec le port gardé, il passerait)', async () => {
  const src = sources({ plancherMinor: 1000 });
  assert.equal((await jugerC(monde({}, { src }), { type: 'percent', valeur: 1 })).isError, false, 'référence : au-dessus avec le port encaissé');
  const w = monde({}, { src });
  const { valeur, ...sansValeur } = CODE;   // livraison offerte : pas de valeur (une clé « undefined » ne passe pas le schéma)
  const r = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_code', { ...sansValeur, type: 'free_shipping' });
  assert.equal(r.isError, true, r.content[0].text); assert.match(r.content[0].text, /sous le plancher/);
});

test('L15 : un montant fixe est déduit (15 € sur 24 € → sous le plancher ; 1 € → accepté)', async () => {
  assert.equal((await jugerC(monde(), { type: 'fixed', valeur: 1 })).isError, false);
  const r = await jugerC(monde(), { type: 'fixed', valeur: 15 });
  assert.equal(r.isError, true); assert.match(r.content[0].text, /sous le plancher/);
});

test('L16, L17 : ventes en caisse et commandes hors euro jamais rejouées', async () => {
  for (const autre of [{ canal: 'caisse' }, { currency: 'SEK' }]) {
    // 40 commandes web en euros jugeables + 40 autres sans coût connu : si elles comptaient, 50 % jugeables → refus.
    const payees = [...commandesPayees(40), ...commandesPayees(40).map((o, i) => ({ ...o, id: 'x' + i, ...autre, lines: [{ product_id: P2c, qty: 2, price: 12 }] }))];
    const r = await jugerC(monde({}, { payees, produits: [prodC(), prodC({ id: P2c })] }), {});
    assert.equal(r.isError, false, JSON.stringify(autre) + ' : ' + r.content[0].text);
  }
});

test('L18, L19, L20 : validité de 60 jours au plus, minimum de commande appliqué, début jamais dans le passé', async () => {
  assert.equal((await jugerC(monde(), { au: jourP(60) })).isError, false);
  let r = await jugerC(monde(), { au: jourP(61) });
  assert.equal(r.isError, true); assert.match(r.content[0].text, /60 jours/);
  r = await jugerC(monde(), { minimum_eur: 30 });                                    // sous-total 24 € : aucune commande concernée
  assert.equal(r.isError, true); assert.match(r.content[0].text, /trop peu de commandes payées concernées/);
  r = await jugerC(monde(), { du: jourP(-1) });
  assert.equal(r.isError, true); assert.match(r.content[0].text, /Dates invalides/);
});

test('L10 : une campagne voisine apparue entre préparation et confirmation bloque la programmation', async () => {
  const w = monde({ 'execution.active': true });
  const id = await brouillonTeste(w);
  const r = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_programmation', { campagne_id: id, envoi_le: dans(48) });
  assert.equal(r.isError, false, r.content[0].text);
  w.tables.marketing_campaigns.push({ id: '88888888-8888-4888-8888-0000000000fe', name: 'Arrivée entre-temps', type: 'email', status: 'scheduled', scheduled_at: dans(50), created_at: new Date().toISOString() });
  const ko = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ko.ok, false); assert.match(ko.raison, /autre campagne/);
  assert.equal(w.tables.marketing_campaigns.find(x => x.id === id).status, 'draft');
});

test('L21 : l’exécuteur refuse une date d’envoi devenue trop proche ou passée', async () => {
  const w = monde({ 'execution.active': true });
  const id = await brouillonTeste(w);
  const r = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_programmation', { campagne_id: id, envoi_le: dans(48) });
  assert.equal(r.isError, false, r.content[0].text);
  // Le temps a passé : la date enregistrée est maintenant dans 10 minutes.
  w.m.t.actions.get(r.structuredContent.donnees.action_id).params.envoi_le = new Date(Date.now() + 10 * 60_000).toISOString();
  const ko = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ko.ok, false); assert.match(ko.raison, /trop proche ou passée/);
  assert.equal(w.tables.marketing_campaigns.find(x => x.id === id).status, 'draft');
});

test('point 2 : programmation disponible 72 h et revérifiée à la confirmation ; le test reste court', async () => {
  const w = monde({ 'execution.active': true });
  const r0 = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_campagne', CAMPAGNE);
  const ecart = (d) => Date.parse(d.expire_le) - Date.now();
  assert.ok(Math.abs(ecart(r0.structuredContent.donnees) - 72 * 3_600_000) < 60_000, 'brouillon : 72 h');
  await confirmer(w, r0.structuredContent.donnees);
  const id = w.tables.marketing_campaigns.at(-1).id;
  const t = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_test', { campagne_id: id });
  assert.ok(Math.abs(ecart(t.structuredContent.donnees) - 15 * 60_000) < 60_000, 'test (envoi réel) : 15 min');
  await confirmer(w, t.structuredContent.donnees);
  const r = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_programmation', { campagne_id: id, envoi_le: dans(96) });
  assert.ok(Math.abs(ecart(r.structuredContent.donnees) - 72 * 3_600_000) < 60_000, 'programmation : 72 h');
  // Deux jours plus tard (toujours valide), la campagne a été modifiée au back-office : refusée, rien de programmé.
  const c = w.tables.marketing_campaigns.find(x => x.id === id);
  c.updated_at = new Date(Date.now() + 1000).toISOString();
  const ko = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ko.ok, false); assert.match(ko.raison, /a changé depuis la préparation/);
  assert.equal(c.status, 'draft');
});

test('L22 : contenu modifié sans changer la date de mise à jour → programmation refusée à la confirmation', async () => {
  const w = monde({ 'execution.active': true });
  const id = await brouillonTeste(w);
  const r = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_programmation', { campagne_id: id, envoi_le: dans(48) });
  w.tables.marketing_campaigns.find(x => x.id === id).content = JSON.stringify({ html: '<p>texte remplacé</p>', design: null });
  const ko = await confirmer(w, r.structuredContent.donnees);
  assert.equal(ko.ok, false); assert.match(ko.raison, /contenu modifié/);
  assert.equal(w.tables.marketing_campaigns.find(x => x.id === id).status, 'draft');
});

test('L25 : le test réussi d’une AUTRE campagne au contenu identique ne vaut pas pour celle-ci', async () => {
  const w = monde({ 'execution.active': true });
  const id = await brouillonTeste(w);
  const jumelle = { ...w.tables.marketing_campaigns.find(x => x.id === id), id: '88888888-8888-4888-8888-0000000000fd' };
  w.tables.marketing_campaigns.push(jumelle);
  const r = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_programmation', { campagne_id: jumelle.id, envoi_le: dans(48) });
  assert.equal(r.isError, true); assert.match(r.content[0].text, /Aucun test réussi/);
});

test('L8 : test préparé puis campagne modifiée → le test n’est pas envoyé', async () => {
  const w = monde({ 'execution.active': true });
  const r0 = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_campagne', CAMPAGNE);
  await confirmer(w, r0.structuredContent.donnees);
  const id = w.tables.marketing_campaigns.at(-1).id;
  const t = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_test', { campagne_id: id });
  w.tables.marketing_campaigns.find(x => x.id === id).subject = 'Objet changé';
  const ko = await confirmer(w, t.structuredContent.donnees);
  assert.equal(ko.ok, false); assert.match(ko.raison, /a changé/);
  assert.equal(w.envois.length, 0);
});

test('L2 : adresse d’expédition de la boutique absente → aucun test envoyé', async () => {
  const w = monde({ 'execution.active': true });
  const r0 = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_campagne', CAMPAGNE);
  await confirmer(w, r0.structuredContent.donnees);
  const id = w.tables.marketing_campaigns.at(-1).id;
  const avant = w.pont.appeler;
  w.pont.appeler = async (h, a) => ((a.methode || 'GET') === 'GET' && a.chemin === '/api/email' ? { statut: 200, json: { configured: false, from: '' } } : avant(h, a));
  const t = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_test', { campagne_id: id });
  const ko = await confirmer(w, t.structuredContent.donnees);
  assert.equal(ko.ok, false); assert.match(ko.raison, /non configurée/);
  assert.equal(w.envois.length, 0);
});

test('erreur 400 de /api/email (adresses permises) : caviardée dans la conversation et dans le détail de l’action', async () => {
  const w = monde({ 'execution.active': true, 'actions.marketing.campagne_test.conversation': true });
  const r0 = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_campagne', CAMPAGNE);
  await confirmer(w, r0.structuredContent.donnees);
  const id = w.tables.marketing_campaigns.at(-1).id;
  const avant = w.pont.appeler;
  w.pont.appeler = async (h, a) => (a.methode === 'POST' && a.chemin === '/api/email'
    ? { statut: 400, json: { error: 'Test limité aux adresses de la boutique : boutique@exemple.test, smtp@exemple.test, imap@exemple.test' } } : avant(h, a));
  const t = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_test', { campagne_id: id });
  const d = t.structuredContent.donnees;
  const conf = await appel(w, acteur(w.m, KIERON, 3), 'action_confirmer', { action_id: d.action_id, empreinte: d.empreinte });
  assert.equal(conf.isError, true);
  assert.match(conf.content[0].text, /Test limité/);
  assert.doesNotMatch(JSON.stringify(conf), /@exemple\.test/);
  const vue = await appel(w, acteur(w.m, KIERON, 3), 'action_consulter', { action_id: d.action_id });
  assert.equal(vue.isError, false, vue.content[0].text);
  assert.doesNotMatch(JSON.stringify(vue), /@exemple\.test/);
});

test('erreur de route avec un montant (Conversion) : masqué sans la portée finance, gardé avec', async () => {
  for (const finance of [true, false]) {
    const w = monde({ 'execution.active': true, 'actions.marketing.campagne_test.conversation': true });
    const qui = acteur(w.m, KIERON, 3);
    if (!finance) qui.domaines.delete('finance');
    else qui.domaines.add('finance');
    const r0 = await appel(w, acteur(w.m, KIERON, 3), 'marketing_preparer_campagne', CAMPAGNE);
    await confirmer(w, r0.structuredContent.donnees);
    const id = w.tables.marketing_campaigns.at(-1).id;
    const avant = w.pont.appeler;
    w.pont.appeler = async (h, a) => (a.methode === 'POST' && a.chemin === '/api/email'
      ? { statut: 400, json: { error: 'Envoi refusé : dépense de 1 250,00 € au-delà du plafond' } } : avant(h, a));
    const d = (await appel(w, qui, 'marketing_preparer_test', { campagne_id: id })).structuredContent.donnees;
    const conf = await appel(w, qui, 'action_confirmer', { action_id: d.action_id, empreinte: d.empreinte });
    assert.equal(conf.isError, true);
    assert.match(conf.content[0].text, /Envoi refusé/);
    if (finance) assert.match(conf.content[0].text, /1 250,00 €/, conf.content[0].text);
    else { assert.doesNotMatch(balayable(conf), /1 250/, conf.content[0].text); assert.match(conf.content[0].text, /\[montant\]/); }
  }
});

// ─── Contre-audit Supply de 1f1266b : lignes offertes, commande mixte ─────
test('V2 : une commande mixte (ligne valide + variante disparue) est écartée EN ENTIER', async () => {
  const produits = [prodC({ product_variants: [{ label: 'Grand', price: 12 }] })];
  const payees = commandesPayees(40).map((o, i) => (i === 0 ? { ...o, lines: [...o.lines, { product_id: P1, qty: 1, price: 12, variant: 'Disparu' }] } : o));
  const r = await jugerC(monde({}, { payees, produits }), {});
  assert.equal(r.isError, false, r.content[0].text);
  const g = r.structuredContent.donnees.garde_fou;
  assert.equal(g.ecartees_non_tarifables, 1);
  assert.equal(g.simulees, 39, 'la commande entière est écartée, pas seulement sa ligne');
});

test('lignes offertes (prix 0 au checkout) : rejouées à 0, jamais au prix de la fiche ; un cadeau retiré de la vente n’écarte pas la commande', async () => {
  const P2 = P2c;
  const srcCadeau = (plancherMinor) => sources({ plancherMinor, produits: new Map([[P1, { cout: 3, lot: false, categorieId: null, fournisseurId: null }], [P2, { cout: 3, lot: false, categorieId: null, fournisseurId: null }]]) });
  const avecCadeau = () => commandesPayees(40).map(o => ({ ...o, lines: [...o.lines, { product_id: P2, qty: 1, price: 0 }] }));
  // Plancher 15 € : avec le cadeau à 0, la commande reste sous le plancher ; tarifé au prix de la fiche (12 €), il passerait.
  let r = await jugerC(monde({}, { payees: avecCadeau(), src: srcCadeau(1500), produits: [prodC(), prodC({ id: P2 })] }), {});
  assert.equal(r.isError, true, 'cadeau gonflant le chiffre d’affaires'); assert.match(r.content[0].text, /sous le plancher/);
  // Cadeau masqué (retiré de la vente) : la commande reste jugée.
  r = await jugerC(monde({}, { payees: avecCadeau(), src: srcCadeau(400), produits: [prodC(), prodC({ id: P2, is_active: false })] }), {});
  assert.equal(r.isError, false, r.content[0].text);
  assert.equal(r.structuredContent.donnees.garde_fou.ecartees_hors_vente, 0);
});

test('G3 (Supply) : le COÛT d’un cadeau compte (plancher le plus haut accepté plus bas avec le cadeau que sans)', async () => {
  const P2 = P2c;
  const src = (plancherMinor) => sources({ plancherMinor, produits: new Map([[P1, { cout: 3, lot: false, categorieId: null, fournisseurId: null }], [P2, { cout: 3, lot: false, categorieId: null, fournisseurId: null }]]) });
  const produits = [prodC(), prodC({ id: P2 })];
  const accepte = async (plancherMinor, cadeau) => {
    const payees = commandesPayees(40).map(o => ({ ...o, lines: cadeau ? [...o.lines, { product_id: P2, qty: 1, price: 0 }] : o.lines }));
    return !(await jugerC(monde({}, { payees, src: src(plancherMinor), produits }), {})).isError;
  };
  const seuil = async (cadeau) => {
    let bas = 1, haut = 50_000;
    assert.equal(await accepte(bas, cadeau), true);
    assert.equal(await accepte(haut, cadeau), false);
    while (haut - bas > 1) { const mil = (bas + haut) >> 1; if (await accepte(mil, cadeau)) bas = mil; else haut = mil; }
    return bas;
  };
  const sans = await seuil(false);
  const avec = await seuil(true);
  // Le cadeau coûte 3 € (et ne rapporte rien) : la contribution baisse d'au moins 2,50 €.
  assert.ok(sans - avec >= 250, `sans cadeau : ${sans} ; avec : ${avec}`);
});