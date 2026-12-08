import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON } from './magasin-memoire.mjs';

/* Sonde Growth I2 + I5 (contre-audit du correctif MCP df9be2a, borne « en cours » Growth) : une même action
   réelle ne s'exécute jamais deux fois entre deux assistants de la même
   personne, avec la même clé, des clés différentes ou sans clé. Une
   action différente passe toujours. Pont factice : on compte les POST. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const actions = charger('src/lib/mcp/actions.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');

const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const PID = '33333333-3333-4333-8333-333333333333';

function monde(reglages = {}) {
  const m = magasinMemoire({ reglages: { 'execution.active': true, ...reglages } }); profils(m);
  const produit = { id: PID, name_fr: 'Produit test', price: 4.9, cost_price: 2.1, is_active: true, stock: 12, track_stock: true, bundle_items: null };
  const ecritures = [];
  const db = { from() { const ch = { _id: null, select: () => ch, eq: (_k, v) => { ch._id = v; return ch; }, in: (_k, vs) => { ch._id = vs.includes(produit.id) ? produit.id : null; return ch; }, limit: () => ch, order: () => ch, maybeSingle: () => ch, then: (ok) => ok({ data: ch._id === produit.id ? [{ ...produit }] : [], error: null }) }; return ch; }, schema() { return this; } };
  const pont = {
    async appeler(_h, appel) {
      if ((appel.methode || 'GET') === 'GET') return { statut: 200, json: { product: { ...produit } } };
      ecritures.push(appel);
      const it = appel.corps?.items?.[0];
      if (it) { if (typeof it.delta === 'number') produit.stock += it.delta; if (typeof it.counted === 'number') produit.stock = it.counted; return { statut: 200, json: { ok: true, applied: [it] } }; }
      Object.assign(produit, appel.corps); return { statut: 200, json: {} };
    },
  };
  return { m, produit, ecritures, db, pont };
}

function acteur(m, assistant, finance) {
  const p = m.t.profils.get(KIERON);
  const d = new Set(p.domaines); if (!finance) d.delete('finance');
  return { userId: KIERON, libelle: p.libelle, emailMasque: null, clientId: 'client-' + assistant, assistant, niveau: 3, domaines: d, outilsInterdits: new Set(), natureJeton: 'acces' };
}

async function appel(w, a, name, args) {
  const reglages = await w.m.reglages();
  const env = { acteur: a, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: w.m, config: C, reglages, pont: w.pont, maintenant: new Date(), db: w.db } };
  return (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, env)).result;
}

async function confirmerBO(w, a, d) {
  return actions.confirmerAction({ magasin: w.m, reglages: await w.m.reglages(), id: d.action_id, empreinte: d.empreinte, par: a, canal: 'back_office', pontPour: () => w.pont, db: w.db });
}

const variation = (cle) => ({ produit_id: PID, mode: 'variation', valeur: 5, note: 'retour fournisseur', ...(cle ? { cle_idempotence: cle } : {}) });

test('I2 : même clé depuis deux assistants → une ligne, même action, reprise sans finance', async () => {
  const w = monde();
  const A = acteur(w.m, 'claude', true), B = acteur(w.m, 'chatgpt', false);
  const ra = await appel(w, A, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 5.5, motif: 'hausse', cle_idempotence: 'cle-sonde-0001' });
  const rb = await appel(w, B, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 5.5, motif: 'hausse', cle_idempotence: 'cle-sonde-0001' });
  assert.equal(ra.isError, false, ra.content[0].text);
  assert.equal(rb.isError, false, rb.content[0].text);
  assert.equal(rb.structuredContent.donnees.action_id, ra.structuredContent.donnees.action_id);
  assert.equal(rb.structuredContent.donnees.deja_preparee, true);
  assert.equal(w.m.t.actions.size, 1);
  // Sans finance : ni coût (2,10) ni taux de marge (57,1 % / 61,8 %) ; avec la finance, les taux restent lisibles.
  assert.doesNotMatch(JSON.stringify(rb), /2[.,]10|57[.,]1|61[.,]8/);
  assert.match(JSON.stringify(ra), /57[.,]1/);
  assert.match(JSON.stringify(ra), /61[.,]8/);
});

for (const ordre of [['claude', 'chatgpt'], ['chatgpt', 'claude']]) {
  test(`I2 : confirmations ${ordre.join(' puis ')} → une seule exécution, la seconde en conflit`, async () => {
    const w = monde();
    const A = acteur(w.m, 'claude', true), B = acteur(w.m, 'chatgpt', false);
    const par = { claude: A, chatgpt: B };
    const d = (await appel(w, A, 'stock_preparer_ajustement', variation('cle-sonde-0002'))).structuredContent.donnees;
    await appel(w, B, 'stock_preparer_ajustement', variation('cle-sonde-0002'));
    const r1 = await confirmerBO(w, par[ordre[0]], d);
    const r2 = await confirmerBO(w, par[ordre[1]], d);
    assert.equal(r1.ok, true, r1.raison);
    assert.equal(r2.ok, false);
    assert.equal(r2.code, 'conflit');
    assert.equal(w.ecritures.length, 1);
    assert.equal(w.produit.stock, 17);
  });
}

test('I2 : deux confirmations simultanées → une seule exécution', async () => {
  const w = monde();
  const A = acteur(w.m, 'claude', true), B = acteur(w.m, 'chatgpt', false);
  const d = (await appel(w, A, 'stock_preparer_ajustement', variation('cle-sonde-0003'))).structuredContent.donnees;
  const rs = await Promise.all([confirmerBO(w, A, d), confirmerBO(w, B, d)]);
  assert.equal(rs.filter(r => r.ok).length, 1);
  assert.equal(w.ecritures.length, 1);
});

for (const cles of [['cle-sonde-A001', 'cle-sonde-B001'], [null, null]]) {
  test(`I5 : même variation préparée par deux assistants (${cles[0] ? 'clés différentes' : 'sans clé'}) → une seule exécution`, async () => {
    const w = monde();
    const A = acteur(w.m, 'claude', true), B = acteur(w.m, 'chatgpt', false);
    const ra = await appel(w, A, 'stock_preparer_ajustement', variation(cles[0]));
    const rb = await appel(w, B, 'stock_preparer_ajustement', variation(cles[1]));
    assert.equal(ra.isError, false, ra.content[0].text);
    assert.equal(rb.isError, false, rb.content[0].text);
    const da = ra.structuredContent.donnees, db_ = rb.structuredContent.donnees;
    const r1 = await confirmerBO(w, A, da);
    const r2 = await confirmerBO(w, B, db_);
    assert.equal([r1, r2].filter(r => r.ok).length, 1, JSON.stringify([r1, r2]));
    assert.equal(w.ecritures.length, 1);
    assert.equal(w.produit.stock, 17);
    // Aucun montant dans un refus.
    for (const r of [r1, r2]) if (!r.ok) assert.doesNotMatch(r.raison, /\d+[.,]\d{2}\s*€|€/);
  });
}

test('I5 : simultané sans clé → une seule exécution', async () => {
  const w = monde();
  const A = acteur(w.m, 'claude', true), B = acteur(w.m, 'chatgpt', false);
  const [ra, rb] = await Promise.all([appel(w, A, 'stock_preparer_ajustement', variation(null)), appel(w, B, 'stock_preparer_ajustement', variation(null))]);
  const rs = await Promise.all([confirmerBO(w, A, ra.structuredContent.donnees), confirmerBO(w, B, rb.structuredContent.donnees)]);
  assert.equal(rs.filter(r => r.ok).length, 1);
  assert.equal(w.ecritures.length, 1);
});

test('I5 n’ôte rien : deux variations différentes passent, et la même après exécution (stock changé) passe aussi', async () => {
  const w = monde();
  const A = acteur(w.m, 'claude', true), B = acteur(w.m, 'chatgpt', false);
  const d1 = (await appel(w, A, 'stock_preparer_ajustement', variation(null))).structuredContent.donnees;
  const d2 = (await appel(w, B, 'stock_preparer_ajustement', { ...variation(null), valeur: 3 })).structuredContent.donnees;
  assert.notEqual(d1.action_id, d2.action_id);
  assert.equal((await confirmerBO(w, A, d1)).ok, true);
  assert.equal((await confirmerBO(w, B, d2)).ok, true);
  assert.equal(w.ecritures.length, 2);
  assert.equal(w.produit.stock, 20);
  const d3 = (await appel(w, B, 'stock_preparer_ajustement', variation(null))).structuredContent.donnees;
  assert.equal((await confirmerBO(w, B, d3)).ok, true, 'même intention, objet changé : nouvelle action légitime');
  assert.equal(w.produit.stock, 25);
});

test('I3 : l’assistant sans finance garde lister, consulter, annuler', async () => {
  const w = monde();
  const A = acteur(w.m, 'claude', true), B = acteur(w.m, 'chatgpt', false);
  const d = (await appel(w, A, 'produit_preparer_prix', { produit_id: PID, nouveau_prix_eur: 5.5, motif: 'hausse', cle_idempotence: 'cle-sonde-0004' })).structuredContent.donnees;
  const l = await appel(w, B, 'actions_lister', {});
  assert.equal(l.isError, false, l.content[0].text);
  assert.ok(JSON.stringify(l).includes(d.action_id));
  const c = await appel(w, B, 'action_consulter', { action_id: d.action_id });
  assert.equal(c.isError, false, c.content[0].text);
  assert.doesNotMatch(JSON.stringify(c), /2[.,]10|57[.,]1|61[.,]8/);
  const noms = OUTILS.map(o => o.nom);
  if (noms.includes('action_annuler')) {
    const an = await appel(w, B, 'action_annuler', { action_id: d.action_id });
    assert.equal(an.isError, false, an.content[0].text);
  }
});

test('I5 fenêtre de 60 min (réplique mémoire) : jumelle exécutée il y a 59 min → prise refusée ; 61 min → prise acceptée', async () => {
  const w = monde();
  const A = acteur(w.m, 'claude', true), B = acteur(w.m, 'chatgpt', false);
  const d1 = (await appel(w, A, 'stock_preparer_ajustement', variation(null))).structuredContent.donnees;
  assert.equal((await confirmerBO(w, A, d1)).ok, true);
  const jumelle = await w.m.creerAction({ ...w.m.t.actions.get(d1.action_id), cle_idempotence: null, expire_le: new Date(Date.now() + 10 * 60_000).toISOString() });
  for (const [min, attendu] of [[59, false], [61, true]]) {
    w.m.t.actions.get(d1.action_id).execute_le = new Date(Date.now() - min * 60_000).toISOString();
    const prise = await w.m.prendreAction(jumelle.id, jumelle.empreinte, B.userId, 'back_office');
    assert.equal(!!prise, attendu, `${min} min`);
  }
});

test('I5 côté base : verrou sur l’empreinte puis refus si jumelle en cours ou exécutée < 60 min, avant toute mise à jour', async () => {
  const fs = await import('node:fs');
  const sql = fs.readFileSync(new URL('../../supabase/migrations/500_mcp_socle.sql', import.meta.url), 'utf8');
  const f = sql.slice(sql.indexOf('CREATE FUNCTION mcp.prendre_action'), sql.indexOf('END $$;', sql.indexOf('CREATE FUNCTION mcp.prendre_action')));
  const iVerrou = f.indexOf('pg_advisory_xact_lock(hashtextextended(p_empreinte'), iRefus = f.indexOf("interval '60 minutes'"), iMaj = f.indexOf('UPDATE mcp.actions');
  assert.ok(iVerrou > 0 && iRefus > iVerrou && iMaj > iRefus, f);
  assert.match(f, /id <> p_id/);
  assert.match(f, /\(statut = 'en_cours' AND confirme_le > now\(\) - interval '15 minutes'\)\s+OR \(statut = 'executee' AND execute_le > now\(\) - interval '60 minutes'\)/);
  assert.doesNotMatch(f, /SECURITY DEFINER/i);
});
test('I5 borne « en cours » (préparation) : figée depuis 14 min → rendue telle quelle ; depuis 16 min → nouvelle action, exécutable une fois', async () => {
  for (const [min, libre] of [[14, false], [16, true]]) {
    const w = monde();
    const A = acteur(w.m, 'claude', true), B = acteur(w.m, 'chatgpt', false);
    const d1 = (await appel(w, A, 'stock_preparer_ajustement', variation(null))).structuredContent.donnees;
    assert.ok(await w.m.prendreAction(d1.action_id, d1.empreinte, A.userId, 'back_office'), 'prise (puis arrêt brutal simulé : jamais terminée)');
    w.m.t.actions.get(d1.action_id).confirme_le = new Date(Date.now() - min * 60_000).toISOString();
    const d2 = (await appel(w, B, 'stock_preparer_ajustement', variation(null))).structuredContent.donnees;
    assert.equal(d2.action_id !== d1.action_id, libre, `${min} min`);
    if (libre) {
      assert.equal((await confirmerBO(w, B, d2)).ok, true);
      assert.equal(w.ecritures.length, 1);
      assert.equal(w.m.t.actions.get(d1.action_id).statut, 'en_cours', 'la figée n’est jamais reprise');
    }
  }
});