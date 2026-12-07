const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* S08 · écarts du contre-audit Conversion du 7/12, sur les VRAIES routes :
   1 lot empoisonné, 2 plafond par acheteur, 5 « tout révoquer », durée par défaut.
   Base en mémoire qui applique les contraintes de 307 et 313 (même message
   que PostgreSQL), données FICTIVES, aucun réseau. */

const P = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const VIOL = (c) => ({ code: '23514', message: `new row for relation "saisies_terrain" violates check constraint "${c}"` });

function regles313(avec313 = true) {
  const types = ['prix', 'indisponible', 'nouveaute', 'achat', 'colis', 'kilometrage', 'temps', ...(avec313 ? ['frais', 'substitution', 'kvitto'] : [])];
  return (t, r) => {
    if (t !== 'saisies_terrain') return null;
    if (!types.includes(r.type)) return VIOL('saisies_terrain_type_check');
    if ((r.type === 'substitution' && (!r.product_id || !r.ean)) || (r.type === 'kvitto' && !r.photo_chemin)
      || (['frais', 'kvitto'].includes(r.type) && (r.valeur == null || r.unite !== 'sek'))) return VIOL('saisies_terrain_313_check');
    return null;
  };
}

/** Client Supabase minimal : select/eq/gte/in/is/maybeSingle, upsert (tout le lot échoue sur une contrainte), update…select. */
function fausseBase(tables, regles, panne = null) {
  const appels = [];
  function requete(t) {
    const q = { t, filtres: [], mode: 'select', opts: {}, single: false, retour: false };
    const b = {
      select(_c, o = {}) { if (q.mode === 'select') q.opts = o; else q.retour = true; return b; },
      eq(c, v) { q.filtres.push(r => r[c] === v); return b; },
      gte(c, v) { q.filtres.push(r => String(r[c]) >= String(v)); return b; },
      in(c, vs) { q.filtres.push(r => vs.includes(r[c])); return b; },
      is(c, v) { q.filtres.push(r => (r[c] ?? null) === v); return b; },
      order() { return b; }, limit() { return b; },
      maybeSingle() { q.single = true; return b; },
      upsert(rows) { q.mode = 'upsert'; q.rows = Array.isArray(rows) ? rows : [rows]; return b; },
      update(v) { q.mode = 'update'; q.val = v; return b; },
      insert(rows) { q.mode = 'insert'; q.rows = Array.isArray(rows) ? rows : [rows]; return b; },
      then(ok, ko) { return Promise.resolve().then(executer).then(ok, ko); },
    };
    function executer() {
      appels.push({ t: q.t, mode: q.mode, n: q.rows ? q.rows.length : null });
      const lignes = tables[t] || (tables[t] = []);
      if (q.mode === 'upsert' || q.mode === 'insert') {
        if (panne) return { error: panne };
        for (const r of q.rows) { const e = regles(t, r); if (e) return { error: e }; }
        for (const r of q.rows) if (!lignes.some(x => x.cle_client !== undefined && x.cle_client === r.cle_client && x.id === r.id))
          lignes.push({ recue_le: new Date().toISOString(), ...r });
        return { error: null };
      }
      const sel = lignes.filter(r => q.filtres.every(f => f(r)));
      if (q.mode === 'update') { for (const r of sel) Object.assign(r, q.val); return { data: q.retour ? sel.map(r => ({ empreinte: r.empreinte })) : null, error: null }; }
      if (q.opts.head) return { count: sel.length, error: null };
      return { data: q.single ? sel[0] || null : sel, error: null };
    }
    return b;
  }
  return { from: requete, appels };
}

function charger({ tables, regles = regles313(), panne = null, acces = { ok: true, charge: { acheteur: 'acheteuse-se' }, boutique: 'sc' } }) {
  const supply = fausseBase(tables, regles, panne);
  const pub = fausseBase(tables, () => null);
  const evenements = [];
  const televersements = [];
  const reponse = (body, status = 200) => ({ status, body });
  const doublures = {
    'next/server': { NextResponse: { json: (body, init = {}) => ({ status: init.status ?? 200, body }) } },
    '@/lib/supabase': { supabaseAdmin: { from: pub.from, storage: { from: () => ({ upload: async (c) => { televersements.push(c); return { error: null }; } }) } } },
    '@/lib/supply/db': { supplyDb: () => supply },
    '@/lib/supply/inkop/acces': { acheteurDeRequete: async () => acces, secretInkop: () => 'x'.repeat(40) },
    '@/lib/system-events': { logSystemEvent: async (e) => { evenements.push(e); } },
    '@/lib/supply/api': {
      garde: async () => ({ boutique: 'sc' }), estReponse: (x) => !!(x && x.status && x.body), reponse,
      corpsJson: async (req) => req.json(),
    },
  };
  const cache = new Map();
  return {
    saisies: chargerTs('src/app/api/supply/inkop/route.ts', doublures, cache),
    kvitto: chargerTs('src/app/api/supply/inkop/kvitto/route.ts', doublures, cache),
    jetons: chargerTs('src/app/api/supply/inkop/jetons/route.ts', doublures, cache),
    evenements, televersements, supply,
  };
}

const requete = (corps, params = {}) => ({
  json: async () => corps, headers: new Headers({ 'content-length': '100' }),
  nextUrl: { searchParams: new URLSearchParams(params) },
});
let n = 0;
const sa = (type, o = {}) => ({ cleClient: 'cle' + String(++n).padStart(8, '0'), type, ean: null, productId: null, valeur: null, unite: null, saisieLe: '2026-12-07T10:00:00Z', ...o });
const catalogue = () => ({ products: [{ id: P(1), boutique_id: 'sc', ean: '7310000000001' }], saisies_terrain: [] });

test('Écart 1 : un remplaçant hors catalogue est refusé seul, avec sa vraie raison ; les frais passent', async () => {
  const tables = catalogue();
  const r = charger({ tables });
  const frais = sa('frais', { valeur: 40, unite: 'sek' });
  const subst = sa('substitution', { productId: P(9), ean: '7310000000009', valeur: 31, unite: 'sek' });
  const prix = sa('prix', { productId: P(1), valeur: 29.9, unite: 'sek' });
  const res = await r.saisies.POST(requete({ saisies: [frais, subst, prix] }));
  assert.equal(res.status, 200);
  assert.equal(res.body.recues, 2);
  assert.deepEqual(res.body.refusees, [{ cleClient: subst.cleClient, erreur: 'substitution : le produit prévu n’est plus au catalogue' }]);
  assert.deepEqual(tables.saisies_terrain.map(s => s.type).sort(), ['frais', 'prix']);
  assert.ok(!JSON.stringify(res.body).includes('migration 313'), 'plus de faux message « migration 313 »');
});

test('Écart 1 : un ticket sans photo par la route des saisies est refusé sans bloquer le reste', async () => {
  const tables = catalogue();
  const r = charger({ tables });
  const k = sa('kvitto', { valeur: 100, unite: 'sek' });
  const f = sa('frais', { valeur: 12, unite: 'sek' });
  const res = await r.saisies.POST(requete({ saisies: [k, f] }));
  assert.equal(res.body.recues, 1);
  assert.equal(res.body.refusees[0].cleClient, k.cleClient);
  assert.match(res.body.refusees[0].erreur, /photo/);
});

test('Écart 1 : contrainte refusée en base → lot rejoué saisie par saisie ; « migration 313 » seulement si le type manque', async () => {
  const tables = catalogue();
  const r = charger({ tables, regles: regles313(false) });
  const prix = sa('prix', { productId: P(1), valeur: 25, unite: 'sek' });
  const frais = sa('frais', { valeur: 40, unite: 'sek' });
  const res = await r.saisies.POST(requete({ saisies: [prix, frais] }));
  assert.equal(res.status, 200);
  assert.equal(res.body.recues, 1, 'le prix passe malgré les frais refusés');
  assert.deepEqual(res.body.refusees, [{ cleClient: frais.cleClient, erreur: 'type pas encore activé (migration 313)' }]);
  assert.deepEqual(tables.saisies_terrain.map(s => s.cle_client), [prix.cleClient]);
});

test('Écart 1 : base indisponible → 500, rien de confirmé, le téléphone renverra', async () => {
  const tables = catalogue();
  const r = charger({ tables, panne: { code: '08006', message: 'connection failure' } });
  const res = await r.saisies.POST(requete({ saisies: [sa('prix', { productId: P(1), valeur: 1, unite: 'sek' })] }));
  assert.equal(res.status, 500);
  assert.equal(tables.saisies_terrain.length, 0);
});

test('Écart 2 : plafond de 2 000 saisies par 24 h et par acheteur ; 429, événement, rien d’écrit', async () => {
  const tables = catalogue();
  const recent = new Date().toISOString();
  for (let i = 0; i < 1990; i++) tables.saisies_terrain.push({ cle_client: 'old' + String(i).padStart(8, '0'), acheteur_id: 'acheteuse-se', type: 'prix', recue_le: recent });
  // Saisies d'un autre acheteur et d'avant-hier : hors du compte.
  for (let i = 0; i < 50; i++) tables.saisies_terrain.push({ cle_client: 'aut' + String(i).padStart(8, '0'), acheteur_id: 'autre', type: 'prix', recue_le: recent });
  for (let i = 0; i < 50; i++) tables.saisies_terrain.push({ cle_client: 'vie' + String(i).padStart(8, '0'), acheteur_id: 'acheteuse-se', type: 'prix', recue_le: '2026-01-01T00:00:00Z' });
  const r = charger({ tables });
  const trop = Array.from({ length: 11 }, () => sa('prix', { productId: P(1), valeur: 1, unite: 'sek' }));
  const res = await r.saisies.POST(requete({ saisies: trop }));
  assert.equal(res.status, 429);
  assert.equal(r.evenements.length, 1);
  assert.equal(r.evenements[0].source, 'supply-inkop');
  assert.equal(r.evenements[0].context.recues_24h, 1990);
  assert.equal(tables.saisies_terrain.length, 2090, 'rien d’écrit');
  const juste = await r.saisies.POST(requete({ saisies: trop.slice(0, 10) }));
  assert.equal(juste.status, 200, '1 990 + 10 = 2 000 : accepté');
  assert.equal(juste.body.recues, 10);
  // Un renvoi des mêmes saisies (doublons) ne compte pas et ne bloque pas.
  const renvoi = await r.saisies.POST(requete({ saisies: trop.slice(0, 10) }));
  assert.equal(renvoi.status, 200);
  assert.equal(renvoi.body.doublons, 10);
});

test('Écart 2 : plafond de 60 tickets par 24 h ; refus avant tout envoi au stockage', async () => {
  const tables = catalogue();
  const recent = new Date().toISOString();
  for (let i = 0; i < 60; i++) tables.saisies_terrain.push({ cle_client: 'kvi' + String(i).padStart(8, '0'), acheteur_id: 'acheteuse-se', type: 'kvitto', recue_le: recent });
  const r = charger({ tables });
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]).toString('base64');
  const res = await r.kvitto.POST(requete({ saisie: { cleClient: 'nouveau0001', valeur: 250, saisieLe: '2026-12-07T10:00:00Z' }, photo: jpeg }));
  assert.equal(res.status, 429);
  assert.equal(r.televersements.length, 0, 'aucune photo stockée');
  assert.equal(r.evenements[0].message, 'Plafond quotidien de tickets atteint');
});

test('Écart 5 : « tout révoquer » d’un acheteur, désactivation au choix, jamais hors de la boutique', async () => {
  const futur = new Date(Date.now() + 5 * 86400000).toISOString();
  const tables = {
    acheteurs: [{ id: 'acheteuse-se', boutique_id: 'sc', actif: true }, { id: 'autre-se', boutique_id: 'sc', actif: true }, { id: 'ailleurs', boutique_id: 'xx', actif: true }],
    jetons_acheteur: [
      { empreinte: 'a'.repeat(64), acheteur_id: 'acheteuse-se', revoque_le: null, expire_le: futur },
      { empreinte: 'b'.repeat(64), acheteur_id: 'acheteuse-se', revoque_le: null, expire_le: futur },
      { empreinte: 'c'.repeat(64), acheteur_id: 'acheteuse-se', revoque_le: '2026-12-01T00:00:00Z', expire_le: futur },
      { empreinte: 'd'.repeat(64), acheteur_id: 'autre-se', revoque_le: null, expire_le: futur },
    ],
  };
  const r = charger({ tables });
  const res = await r.jetons.DELETE(requete(null, { acheteur: 'acheteuse-se' }));
  assert.equal(res.status, 200);
  assert.equal(res.body.revoques, 2);
  assert.equal(tables.jetons_acheteur.find(j => j.empreinte[0] === 'c').revoque_le, '2026-12-01T00:00:00Z', 'déjà révoqué : date gardée');
  assert.equal(tables.jetons_acheteur.find(j => j.empreinte[0] === 'd').revoque_le, null, 'autre acheteur intact');
  assert.equal(tables.acheteurs[0].actif, true, 'pas désactivé sans le demander');
  const des = await r.jetons.DELETE(requete(null, { acheteur: 'acheteuse-se', desactiver: '1' }));
  assert.equal(des.body.desactive, true);
  assert.equal(tables.acheteurs[0].actif, false);
  assert.equal((await r.jetons.DELETE(requete(null, { acheteur: 'ailleurs' }))).status, 404, 'acheteur d’une autre boutique');
  assert.equal((await r.jetons.DELETE(requete(null, { acheteur: 'X;drop' }))).status, 400);
});

test('Durée par défaut : 7 jours (une tournée), 30 au plus', async () => {
  const tables = { acheteurs: [], jetons_acheteur: [] };
  const r = charger({ tables });
  const corps = { acheteur_id: 'acheteuse-se', prenom: 'Test', langue: 'sv', appareil: 'telephone-1' };
  const a = await r.jetons.POST(requete(corps));
  assert.equal(a.status, 201);
  assert.equal(a.body.expire_dans_jours, 7);
  const b = await r.jetons.POST(requete({ ...corps, jours: 90 }));
  assert.equal(b.body.expire_dans_jours, 30);
});

test('Écart 3 : le téléphone oublie jeton et liste sur un 401, garde les saisies non envoyées', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../src/app/inkop/page.tsx'), 'utf8');
  const corps = src.slice(src.indexOf('function glomJeton'), src.indexOf('async function hamta'));
  assert.match(corps, /removeItem\(CLE_JETON\)/);
  assert.match(corps, /removeItem\('sc_inkop_lista'\)/);
  assert.doesNotMatch(corps, /CLE_FILE|CLE_KVITTON/, 'la file non envoyée reste');
  assert.equal((src.match(/status === 401\) \{[^}]*glomJeton\(\)/g) || []).length, 3, 'liste, saisies et tickets');
});
