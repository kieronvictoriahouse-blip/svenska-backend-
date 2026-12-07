import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON } from './magasin-memoire.mjs';

/* Justesse métier des outils sur les données Supply (contre-audit Supply) :
   B2 — stocks dormants lus dans les faits du moteur, jamais recalculés ;
   N2 — règle des 36 h (budget, faits, instantané de trésorerie) ;
   N5 — produits sans prévision comptés. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');

const MAINTENANT = new Date('2026-12-07T10:00:00Z');
const FRAIS = '2026-12-07T05:00:00Z';
const VIEUX = '2026-12-05T05:00:00Z';

/** Base factice par table ; filtres eq / in appliqués quand la colonne existe dans la ligne. */
function base(tables, lectures = []) {
  const chaine = (table) => {
    const filtres = [];
    const r = new Proxy(function () {}, {
      get(_c, p) {
        if (p === 'then') return (ok) => {
          const rows = (tables[table] || []).filter(l => filtres.every(f => f(l)));
          return ok({ data: rows, error: null, count: rows.length });
        };
        if (p === 'select') return (cols) => { lectures.push(`${table}:${cols}`); return r; };
        if (p === 'eq') return (k, v) => { filtres.push(l => !(k in l) || l[k] === v); return r; };
        if (p === 'in') return (k, v) => { filtres.push(l => !(k in l) || v.includes(l[k])); return r; };
        return () => r;
      },
      apply() { return r; },
    });
    return r;
  };
  return { from: chaine, schema: () => ({ from: chaine }) };
}

async function appeler(nom, args, db, domaines) {
  const m = magasinMemoire(); profils(m);
  const acteur = { userId: KIERON, libelle: 'Kieron', emailMasque: null, clientId: 'c1', assistant: 'claude', niveau: 2, domaines: new Set(domaines), outilsInterdits: new Set(), natureJeton: 'acces' };
  const e = { acteur, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 200000, contexte: { magasin: m, config: configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' }), reglages: await m.reglages(), pont: null, maintenant: MAINTENANT, db } };
  const r = (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: nom, arguments: args } }, e)).result;
  assert.equal(r.isError, false, r.content[0].text);
  return r.structuredContent;
}

const faitsDormants = (maj) => ({
  faits: [
    { cle: 'stock.dormants_60j', montant_minor: null, quantite: 3, statut: 'reel', fiabilite: 'B', source: 'S02 × PIE', maj_le: maj, detail: {} },
    { cle: 'stock.valeur_dormante_60j', montant_minor: 4321, quantite: 17, statut: 'estime', fiabilite: 'C', source: 'S01 × PIE', maj_le: maj,
      detail: { unites_sans_cout: 2, produits: [{ id: 'p1', nom: 'Kexchoklad', unites: 9, minor: 2700, joursSansVente: 75, masque: false }, { id: 'p2', nom: 'Polly', unites: 8, minor: 1621, joursSansVente: null, masque: true }] } },
  ],
  // Le journal des mouvements n'est plus lu : s'il l'était, ce produit « dormant » sortirait.
  stock_movements: [{ product_id: 'autre' }],
  products: [{ id: 'autre', name_fr: 'Ne doit pas sortir', stock: 50, is_active: true, created_at: '2020-01-01' }],
});

test('B2 : stocks_dormants rend les faits du moteur Supply (même chiffre que Direction), sans recalcul', async () => {
  const lectures = [];
  const d = await appeler('stocks_dormants', {}, base(faitsDormants(FRAIS), lectures), ['stocks', 'finance']);
  assert.equal(d.donnees.nombre, 3);
  assert.equal(d.donnees.unites, 17);
  assert.equal(d.donnees.valeur_eur, 43.21);
  assert.deepEqual(d.donnees.produits.map(p => [p.id, p.unites, p.jours_sans_vente, p.valeur_eur]), [['p1', 9, 75, 27], ['p2', 8, null, 16.21]]);
  assert.equal(d.statut_donnees, 'mixte');
  assert.ok(lectures.every(l => !/stock_movements|products:/.test(l)), lectures.join(' | '));
});

test('B2 : sans la portée finance, ni valeur ni valeur par produit ; fait périmé → manquant', async () => {
  const d = await appeler('stocks_dormants', {}, base(faitsDormants(FRAIS)), ['stocks']);
  assert.equal(d.donnees.nombre, 3);
  assert.ok(!('valeur_eur' in d.donnees));
  assert.ok(d.donnees.produits.every(p => !('valeur_eur' in p)));
  assert.equal(d.statut_donnees, 'reel');
  const v = await appeler('stocks_dormants', {}, base(faitsDormants(VIEUX)), ['stocks', 'finance']);
  assert.equal(v.donnees.nombre, null);
  assert.equal(v.donnees.valeur_eur, null);
  assert.deepEqual(v.donnees.produits, []);
  assert.equal(v.statut_donnees, 'manquant');
});

test('N2 : achats_budget — budget de plus de 36 h « manquant », sans montant', async () => {
  const faits = [
    { cle: 'achats.budget', montant_minor: 50000, statut: 'estime', fiabilite: 'B', source: 'S03', maj_le: VIEUX },
    { cle: 'achats.dettes_fournisseurs', montant_minor: 1000, statut: 'reel', fiabilite: 'A', source: 'odoo', maj_le: FRAIS },
    { cle: 'tresorerie.disponible_prudent', montant_minor: 20000, statut: 'estime', fiabilite: 'B', source: 'S10', maj_le: FRAIS },
    { cle: 'tresorerie.solde_banque', montant_minor: 30000, statut: 'reel', fiabilite: 'A', source: 'banque', maj_le: FRAIS },
    { cle: 'cotisations.provision', montant_minor: 4000, statut: 'estime', fiabilite: 'B', source: 'S11', maj_le: FRAIS },
  ];
  const d = await appeler('achats_budget', {}, base({ faits }), ['achats', 'finance']);
  const budget = d.donnees.find(f => f.cle === 'achats.budget');
  assert.equal(budget.statut, 'manquant');
  assert.equal(budget.montant_eur, null);
  assert.equal(budget.perime, true);
  assert.equal(d.statut_donnees, 'mixte');
  assert.ok(d.avertissements.some(a => /36 h/.test(a)));
});

test('N2 : finance_faits compte un fait périmé comme manquant ; instantané de trésorerie périmé → manquant', async () => {
  const f = await appeler('finance_faits', {}, base({ faits: [{ domaine: 'ventes', cle: 'ventes.mois', montant_minor: 100, statut: 'reel', fiabilite: 'A', source: 'x', maj_le: VIEUX }] }), ['finance']);
  assert.equal(f.donnees[0].perime, true);
  assert.equal(f.statut_donnees, 'manquant');
  const t = await appeler('finance_tresorerie_prevision', {}, base({ tresorerie_instantanes: [{ au: VIEUX, projection: {}, manquants: [] }] }), ['finance']);
  assert.equal(t.statut_donnees, 'manquant');
  assert.equal(t.donnees.perime, true);
  const t2 = await appeler('finance_tresorerie_prevision', {}, base({ tresorerie_instantanes: [{ au: FRAIS, projection: {}, manquants: [] }] }), ['finance']);
  assert.equal(t2.statut_donnees, 'estime');
});

test('N5 : stocks_risques compte les produits suivis sans prévision (risque inconnu, pas nul)', async () => {
  const d = await appeler('stocks_risques', {}, base({
    v_demand_v1: [{ product_id: 'a', central: 30, prudent: 20, optimiste: 40, confiance: 'B', censure: false, calcule_le: FRAIS }, { product_id: 'b', central: 0 }],
    products: [{ id: 'a', name_fr: 'A', stock: 2, is_active: true }, { id: 'b', name_fr: 'B', stock: 5, is_active: true }, { id: 'c', name_fr: 'C', stock: 1, is_active: true }],
  }), ['stocks']);
  assert.equal(d.donnees.produits_suivis, 3);
  assert.equal(d.donnees.sans_prevision, 1);
  assert.equal(d.donnees.demande_prevue_nulle, 1);
  assert.equal(d.donnees.nombre, 1);
  assert.equal(d.statut_donnees, 'mixte');
});

test('B1 : liste Gekås sans la portée finance — produits, EAN, quantités ; ni prix, ni somme, ni budget', async () => {
  // Contrôle statique du montage (simulerAchat lit la vraie base : non exécutable ici).
  const { readFileSync } = await import('node:fs');
  const { racine } = require('../growth/charger-ts.cjs');
  const src = readFileSync(`${racine}/src/lib/mcp/outils/achats.ts`, 'utf8');
  const debut = src.indexOf("nom: 'achats_preparer_liste_gekas'");
  const bloc = src.slice(debut, src.indexOf("nom: 'achats_comparer_fournisseurs'"));
  assert.match(bloc, /const fin = voirFinance\(ctx\)/);
  assert.match(bloc, /\.\.\.\(fin \? \{ senaste_pris_sek/);
  assert.match(bloc, /texteListeGekas\(\{[^}]*\bfin\b/);
  assert.match(bloc, /\.\.\.\(fin \? \{ minimum_tournee_eur/);
  // Le texte suédois lui-même (fonction pure) : budget et somme seulement avec la portée finance.
  const { texteListeGekas } = charger('src/lib/mcp/outils/achats.ts');
  const lignes = [{ enveloppe: 'reassort', avdelning: 'Påfyllning', produkt: 'Kexchoklad', ean: '7310000000001', antal: 4, senaste_pris_sek: 12.5, delsumma_sek: 50 }];
  const sans = texteListeGekas({ magasin: 'Gekås', budgetSek: 8765, lignes: lignes.map(({ senaste_pris_sek, delsumma_sek, ...l }) => l), fin: false, totalSek: 50, sansPrix: 0 });
  assert.doesNotMatch(sans, /8765|8 765|Uppskattad summa|kr\b/);
  const avec = texteListeGekas({ magasin: 'Gekås', budgetSek: 8765, lignes, fin: true, totalSek: 50, sansPrix: 0 });
  assert.match(avec, /8.?765/);
  assert.match(avec, /Uppskattad summa/);
});

test('N9 : les faits Supply sont lus dans la version de règle courante seulement', async () => {
  const { REGLE_VERSION } = charger('src/lib/supply/commun.ts');
  const ancien = { regle_version: 'v0', maj_le: FRAIS, statut: 'reel', fiabilite: 'A', source: 'ancienne règle' };
  const f = await appeler('finance_faits', {}, base({ faits: [
    { ...ancien, domaine: 'ventes', cle: 'ventes.mois', montant_minor: 999999 },
    { regle_version: REGLE_VERSION, domaine: 'ventes', cle: 'ventes.mois', montant_minor: 100, statut: 'reel', fiabilite: 'A', source: 'S05', maj_le: FRAIS },
  ] }), ['finance']);
  assert.deepEqual(f.donnees.map(x => x.montant_eur), [1]);
  const s = await appeler('stocks_dormants', {}, base({ faits: [
    ...faitsDormants(FRAIS).faits.map(x => ({ ...x, regle_version: REGLE_VERSION })),
    { ...ancien, cle: 'stock.dormants_60j', montant_minor: null, quantite: 99, detail: {} },
  ] }), ['stocks']);
  assert.equal(s.donnees.nombre, 3);
});

test('montants dans les textes sans la portée finance : €, kr, SEK, $, USD, k€ ; les autres nombres restent', () => {
  const { masquerMontants } = charger('src/lib/mcp/outils/communs.ts');
  for (const s of ['Écart 575 € sur le mois', 'ca 34,90 kr/st', '1 200 SEK budget', 'API $12.40 ce mois', 'USD 3.5 dépensés', 'US$ 7', '1,2 k€ immobilisés', '€ 45 de port', '20 kr', 'coût 3 dollars'])
    assert.doesNotMatch(masquerMontants(s), /\d/, s);
  for (const s of ['Commande 1234 en retard de 3 jours', 'stock 12 st, 3 lots', 'v2 en place'])
    assert.equal(masquerMontants(s), s);
  assert.equal(masquerMontants(null), null);
});

test('M15 : statut de direction_question — réel seulement si tous les faits cités le sont', () => {
  const { statutReponse } = charger('src/lib/mcp/outils/direction.ts');
  const faits = [{ id: 1, statut: 'reel' }, { id: 2, statut: 'estime' }, { id: 3, statut: 'reel' }];
  assert.equal(statutReponse({ faits: [1, 3] }, faits).statut, 'reel');
  assert.equal(statutReponse({ faits: [1, 2] }, faits).statut, 'mixte');
  assert.equal(statutReponse({ faits: [2] }, faits).statut, 'estime');
  assert.equal(statutReponse({ faits: [1], manquants: ['tresorerie.solde_banque'] }, faits).statut, 'mixte');
  assert.equal(statutReponse({ faits: [1, 99] }, faits).statut, 'mixte', 'fait cité introuvable : jamais « réel »');
  assert.equal(statutReponse({ faits: [] }, faits).statut, 'manquant', 'rien de cité : manquant');
  assert.equal(statutReponse({}, faits).statut, 'manquant');
  assert.deepEqual(statutReponse({ faits: ['3'] }, faits).cites.map(f => f.id), [3]);
});