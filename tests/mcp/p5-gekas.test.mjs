import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

/* Correctif opérationnel du 8/12, point 5 : l'appel Claude du 8/12 à 07:18
   (« Aucun fournisseur actif dont le nom commence par « Gekås » ») rejoué
   sur des données FICTIVES. Moteur Supply et base factices. */

const require = createRequire(import.meta.url);
const path = require('node:path');
const { chargerTs, racine } = require('../growth/charger-ts.cjs');
const { supabaseDouble } = require('./outillage.cjs');

const GEKAS = '99999999-9999-4999-8999-0000000000a1';
const P = ['11111111-1111-4111-8111-000000000001', '11111111-1111-4111-8111-000000000002', '11111111-1111-4111-8111-000000000003'];

function base(tables) {
  const chaine = (t) => {
    const filtres = [];
    const r = new Proxy(function () {}, {
      get(_c, p) {
        if (p === 'then') return (ok) => ok({ data: (tables[t] || []).filter(l => filtres.every(f => f(l))), error: null });
        if (p === 'eq') return (k, v) => { filtres.push(l => !(k in l) || l[k] === v); return r; };
        if (p === 'in') return (k, v) => { filtres.push(l => !(k in l) || v.includes(l[k])); return r; };
        // ilike reproduit Postgres : casse ignorée, accents NON ignorés (la cause de l'erreur du 8/12).
        if (p === 'ilike') return (k, v) => { const q = String(v).replace(/%$/, '').toLowerCase(); filtres.push(l => String(l[k]).toLowerCase().startsWith(q)); return r; };
        return () => r;
      },
      apply() { return r; },
    });
    return r;
  };
  return { from: chaine, schema: () => ({ from: chaine }) };
}

let reglages = {};
function outil(entrees, nomOutil = 'achats_preparer_liste_gekas') {
  const lecture = {
    entrees,
    async simulerAchat(_b, e) {
      entrees.push(e);
      return { prop: { statut: 'proposee', choix: P.map((id, i) => ({ id, enveloppe: 'reassort', quantite: i + 1, cout: 1, margeAttendue: 1 })), exclus: [], motif: 'ok' }, minimum: 575, noms: {}, opportunites: [], saisonDe: new Map() };
    },
    choixLisibles: (s) => s.prop.choix,
    statutErreur: () => null,
  };
  // Cache neuf, client Supabase doublé quel que soit le chemin d'import (comme outillage.cjs).
  const cache = new Map([[path.join(racine, 'src', 'lib', 'supabase.ts'), { exports: supabaseDouble }]]);
  const m = chargerTs('src/lib/mcp/outils/achats.ts', {
    '@/lib/supabase': supabaseDouble,
    '@/lib/supply/lecture': lecture,
    '@/lib/supply/db': { lireParametres: async () => reglages, supplyDb: () => supabaseDouble.supabaseAdmin.schema('supply') },
  }, cache);
  return m.outilsAchats.find(o => o.nom === nomOutil);
}

const TABLES = {
  contacts: [
    { id: 'c-coop', company: 'COOP', type: 'supplier', is_active: true },
    { id: GEKAS, company: 'GEKAS', type: 'supplier', is_active: true },
    { id: 'c-ica', company: 'ICA SUPERMARKET', type: 'supplier', is_active: true },
    { id: 'c-willys', company: 'WILLYS', type: 'supplier', is_active: true },
  ],
  products: P.map((id, i) => ({ id, name_sv: `Vara ${i + 1}`, name_fr: `Produit ${i + 1}`, ean: null })),
  prix_fournisseurs: [ // du plus récent au plus ancien
    { boutique_id: 'sc', product_id: P[0], magasin: 'Gekås Ullared', prix_sek: 21.5, releve_le: '2026-11-10' },
    { boutique_id: 'sc', product_id: P[1], magasin: 'ICA Maxi · Malmö', prix_sek: 9.5, releve_le: '2026-11-09' },
    { boutique_id: 'sc', product_id: P[1], magasin: 'GEKAS', prix_sek: 12, releve_le: '2026-10-01' },
    { boutique_id: 'sc', product_id: P[2], magasin: 'Willys Värnamo Gröndal', prix_sek: 30, releve_le: '2026-11-05' },
  ],
};
const ctx = (domaines) => ({ acteur: { domaines: new Set(domaines) }, db: base(TABLES), maintenant: new Date('2026-12-08T08:00:00Z') });

test('P5 MCP : « Gekås » trouve la fiche GEKAS, et les prix relevés « Gekås Ullared » / « GEKAS » remontent', async () => {
  const entrees = [];
  const o = outil(entrees);
  for (const magasin of ['Gekås', 'gekas', 'Gekås Ullared', undefined]) {
    const r = await o.executer(ctx(['achats', 'finance']), { budget_sek: 5000, ...(magasin ? { magasin } : {}) });
    assert.equal(r.donnees.fournisseur, 'GEKAS', String(magasin));
    assert.equal(entrees.at(-1).fournisseur_id, GEKAS);
    const prix = r.donnees.lignes.map(l => l.senaste_pris_sek);
    // P1 : ticket « Gekås Ullared » ; P2 : le ticket ICA Maxi (plus récent) est ignoré, le ticket « GEKAS » compte ; P3 : Willys seulement.
    assert.deepEqual(prix, [21.5, 12, null]);
    assert.equal(r.donnees.lignes_sans_prix, 1);
    assert.equal(r.donnees.total_estime_sek, Math.round(21.5 * 1 + 12 * 2));
  }
});

test('P5 MCP : sans portée finance, la liste Gekås reste sans prix ni somme', async () => {
  const r = await outil([]).executer(ctx(['achats']), { budget_sek: 5000 });
  assert.equal(r.donnees.fournisseur, 'GEKAS');
  for (const l of r.donnees.lignes) assert.ok(!('senaste_pris_sek' in l) && !('delsumma_sek' in l), JSON.stringify(l));
  assert.ok(!('total_estime_sek' in r.donnees));
  assert.doesNotMatch(r.donnees.liste_suedois, /kr/);
});

test('P5 MCP : magasin inconnu ou ambigu — refus, jamais de choix silencieux', async () => {
  const o = outil([]);
  await assert.rejects(o.executer(ctx(['achats']), { budget_sek: 5000, magasin: 'Lidl' }), /Aucun fournisseur actif/);
  const deux = { ...TABLES, contacts: [...TABLES.contacts, { id: 'c-g2', company: 'Gekås Outlet', type: 'supplier', is_active: true }] };
  await assert.rejects(o.executer({ ...ctx(['achats']), db: base(deux) }, { budget_sek: 5000, magasin: 'Gek' }), /Plusieurs fournisseurs/);
});

test('P5 MCP : simulation de tournée — voyage mixte sans part = coût manquant, personnel sans kilométrage, réglages du titulaire lus', async () => {
  const o = outil([], 'achats_simuler_tournee');
  reglages = {};
  const mixte = await o.executer(ctx(['achats', 'finance']), { valeur_eur: 750, kg: 90, voyage: { type: 'mixte', transport: 'colis' } });
  assert.equal(mixte.donnees.cout, 'manquant');
  assert.equal(mixte.donnees.grille, null);
  assert.equal(mixte.statut_donnees, 'manquant');
  assert.match(mixte.avertissements[0], /part professionnelle/);
  const pro = await o.executer(ctx(['achats', 'finance']), { valeur_eur: 750, kg: 90 });
  const perso = await o.executer(ctx(['achats', 'finance']), { valeur_eur: 750, kg: 90, voyage: { type: 'personnel', transport: 'vehicule' } });
  assert.equal(perso.donnees.cout.kilometrageEur, 0);
  assert.equal(perso.donnees.cout.colisEur, 0);
  assert.equal(perso.donnees.cout.remunerationEur, pro.donnees.cout.remunerationEur);
  await assert.rejects(o.executer(ctx(['achats']), { valeur_eur: 750, voyage: { type: 'personnel', transport: 'colis', part_pro: 0.5 } }), /seulement pour un voyage mixte/);
  // Réglage du titulaire (transport.parametres) : lu ; absent = modèle d'origine.
  reglages = { 'transport.parametres': { kmAllerRetour: 260 } };
  const regle = await o.executer(ctx(['achats', 'finance']), { valeur_eur: 750, kg: 90 });
  assert.equal(regle.donnees.params.kmAllerRetour, 260);
  assert.equal(regle.donnees.cout.kilometrageEur, Math.round(260 * 2.5 / 10.8 * 100) / 100);
  reglages = {};
});
