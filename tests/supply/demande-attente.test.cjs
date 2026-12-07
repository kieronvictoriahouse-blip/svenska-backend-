const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* § 4 / plan § 10.4 : demande en attente (alertes « prévenez-moi »).
   Comptes par produit seulement, aucune adresse ; illisible → manquant,
   jamais 0 ; aucune conversion supposée. Données FICTIVES, aucune base,
   aucun réseau. */

const { demandeEnAttente } = chargerTs('src/lib/supply/stock/attente.ts');

const produit = (id, o = {}) => ({ id, nom: 'Produit ' + id, masque: false, disponible: 0, en_route: 0, quantite: { finale: 0 }, ...o });

test('demande en attente : produits sans stock ou masqués, triés, sans route à part, hors suivi à part', () => {
  const analyses = [
    produit('A', { quantite: { finale: 12 }, en_route: 6 }), // nom avant B : seul le départage « en route » le fait passer après
    produit('B', { masque: true }),
    produit('C', { disponible: 5 }),            // du stock : l'envoi des alertes est en cours, pas une attente
    produit('D', { disponible: -1 }),           // tout est réservé
    produit('E'),                               // aucune alerte
    produit('H', { masque: true, disponible: 2 }), // masqué malgré du stock (décalage du déclencheur) : les clients attendent toujours
  ];
  const alertes = { A: 3, B: 3, C: 2, D: 1, H: 1, F: 2, G: 9 };
  // F : produit de la boutique hors suivi PIE (retiré à la main) ; G : produit d'une autre boutique, ignoré.
  const r = demandeEnAttente(analyses, alertes, ['A', 'B', 'C', 'D', 'E', 'F', 'H']);
  assert.deepEqual(r.liste.map(x => x.product_id), ['B', 'A', 'D', 'H'], 'à égalité de demandes, celui que rien ne réapprovisionne d’abord');
  assert.equal(r.demandes, 8);
  assert.equal(r.produits, 4);
  assert.deepEqual(r.sansRoute, { demandes: 5, produits: 3 });
  assert.deepEqual(r.horsSuivi, { demandes: 2, produits: 1 });
  assert.equal(r.liste[1].quantite_pie, 12, 'la quantité PIE est montrée, pas modifiée');
  assert.equal(r.liste[0].masque, true);
  assert.equal(r.liste[1].en_route, 6);
  assert.ok(!JSON.stringify(r).includes('@'), 'aucune adresse');
});

test('demande en attente : comptes illisibles, négatifs ou fractionnaires ne gonflent rien', () => {
  const r = demandeEnAttente([produit('A'), produit('B'), produit('C'), produit('D')], { A: 'x', B: -2, C: 2.7, D: Infinity }, []);
  assert.deepEqual(r.liste.map(x => [x.product_id, x.demandes]), [['C', 2]]);
  assert.equal(r.demandes, 2);
  const vide = demandeEnAttente([produit('A')], {}, ['A']);
  assert.deepEqual([vide.demandes, vide.produits, vide.horsSuivi.demandes], [0, 0, 0], 'lecture réussie sans alerte : 0 mesuré');
});

/* ─── Lecture et fait, sur une base simulée (même doublure que taches-revue-growth) ─── */

function base(repondre) {
  const ecrits = [];
  const requetes = [];
  const from = (table) => {
    const q = { table, ops: [] };
    requetes.push(q);
    const p = new Proxy({}, {
      get(_, k) {
        if (k === 'then') return (ok, ko) => Promise.resolve(repondre(q)).then(ok, ko);
        return (...args) => { q.ops.push([k, args]); if (k === 'upsert' || k === 'insert') ecrits.push({ table, ligne: args[0] }); return p; };
      },
    });
    return p;
  };
  const b = { schema: (s) => ({ from: (t) => from(s + '.' + t) }), from: (t) => from('public.' + t) };
  return { b, ecrits, requetes };
}
const page = (lignes, q) => {
  const r = q.ops.find(([k]) => k === 'range');
  const [de, a] = r ? r[1] : [0, 999];
  return { data: lignes.slice(de, Math.min(a, de + 999) + 1), error: null };
};
const doublures = (b) => ({ '@/lib/supabase': { supabaseAdmin: b }, './supabase': { supabaseAdmin: b } });

test('lecture des alertes : paginée et triée, product_id seul, en attente seulement', async () => {
  // 2 500 alertes fictives : 1 500 sur p1, 1 000 sur p2.
  const lignes = Array.from({ length: 2500 }, (_, i) => ({ product_id: i < 1500 ? 'p1' : 'p2' }));
  const { b, requetes } = base(q => (q.table === 'public.stock_alerts' ? page(lignes, q) : { data: [], error: null }));
  const { lireAlertesEnAttente } = chargerTs('src/lib/supply/taches/stock.ts', doublures(b));
  const r = await lireAlertesEnAttente();
  assert.deepEqual(r, { p1: 1500, p2: 1000 }, 'les trois pages sont lues');
  const lectures = requetes.filter(q => q.table === 'public.stock_alerts');
  assert.equal(lectures.length, 3);
  for (const q of lectures) {
    assert.deepEqual(q.ops.find(([k]) => k === 'select')[1], ['product_id'], 'aucune adresse lue');
    assert.ok(q.ops.some(([k, x]) => k === 'is' && x[0] === 'notified_at' && x[1] === null));
    assert.deepEqual(q.ops.filter(([k]) => k === 'order').map(([, x]) => x[0]), ['product_id', 'id'], 'tri stable entre les pages');
  }
});

test('lecture des alertes : une erreur, même en deuxième page, rend null (jamais un compte partiel ni 0)', async () => {
  const lignes = Array.from({ length: 1500 }, () => ({ product_id: 'p1' }));
  const { b } = base(q => {
    const de = q.ops.find(([k]) => k === 'range')[1][0];
    return de === 0 ? page(lignes, q) : { data: null, error: { message: 'délai dépassé' } };
  });
  const { lireAlertesEnAttente } = chargerTs('src/lib/supply/taches/stock.ts', doublures(b));
  assert.equal(await lireAlertesEnAttente(), null);
});

test('fait stock.demande_en_attente : manquant si illisible, mesure sinon, 20 produits au plus', () => {
  const { b } = base(() => ({ data: [], error: null }));
  const { faitDemandeEnAttente } = chargerTs('src/lib/supply/taches/stock.ts', doublures(b));
  const { lignesFaits } = chargerTs('src/lib/supply/db.ts', doublures(b));
  const maintenant = new Date('2026-12-08T05:00:00Z');

  const [m] = lignesFaits('sc', [faitDemandeEnAttente(null, '2026-12-08')], maintenant);
  assert.equal(m.statut, 'manquant');
  assert.equal(m.quantite, null, 'illisible : ni 0 ni compte');
  assert.equal(m.montant_minor, null);

  const liste = Array.from({ length: 25 }, (_, i) => ({ product_id: 'p' + i, nom: 'Produit ' + i, demandes: 1, masque: false, disponible: 0, en_route: 0, quantite_pie: 0 }));
  const attente = { demandes: 25, produits: 25, sansRoute: { demandes: 25, produits: 25 }, horsSuivi: { demandes: 0, produits: 0 }, liste };
  const [f] = lignesFaits('sc', [faitDemandeEnAttente(attente, '2026-12-08')], maintenant);
  assert.equal(f.cle, 'stock.demande_en_attente');
  assert.equal(f.statut, 'reel');
  assert.equal(f.quantite, 25);
  assert.equal(f.montant_minor, null, 'un compte, pas un montant');
  assert.equal(f.detail.produits.length, 20);
  assert.equal(f.detail.produits_nb, 25);
  assert.deepEqual(f.detail.sans_route, { demandes: 25, produits: 25 });
});

/* ─── Tableau de direction (§ 9) et question « que dois-je acheter » ─── */

const t = chargerTs('src/lib/supply/direction/tableau.ts');
const dir = chargerTs('src/lib/supply/direction/questions.ts');
const MAINTENANT = new Date('2026-12-11T07:00:00Z');
const fait = (cle, o = {}) => ({ cle, montant_minor: null, quantite: null, statut: 'reel', fiabilite: 'B', source: 'test', maj_le: '2026-12-11T05:00:00Z', ...o });
const entree = (faits) => ({ maintenant: MAINTENANT, auj: '2026-12-11', faits, tresorerie: null, anomalies: [], proposition: null, opportunitesMie: [], moteurs: [] });
const detail = {
  produits_nb: 2, sans_route: { demandes: 3, produits: 1 }, hors_suivi: { demandes: 2, produits: 1 },
  produits: [
    { product_id: 'p1', nom: 'Produit A', demandes: 3, masque: true, disponible: 0, en_route: 0, quantite_pie: 0 },
    { product_id: 'p2', nom: 'Produit B', demandes: 2, masque: false, disponible: 0, en_route: 6, quantite_pie: 0 },
  ],
};

test('§ 9 : clients en attente affichés, action seulement pour ce que rien ne réapprovisionne', () => {
  const d = t.construireDirection(entree([fait('stock.demande_en_attente', { quantite: 5, detail })]));
  assert.equal(d.stock.attente.demandes, 5);
  assert.equal(d.stock.attente.horsSuivi, 2);
  assert.deepEqual(d.stock.attente.produits.map(x => [x.nom, x.demandes, x.masque, x.en_route]), [['Produit A', 3, true, 0], ['Produit B', 2, false, 6]]);
  assert.ok(d.actions.some(a => a.texte === '3 demande(s) « prévenez-moi » en attente sur 1 produit(s) sans stock ni réassort en route' && a.ou === 'Supply › Achats'));

  const enRoute = t.construireDirection(entree([fait('stock.demande_en_attente', { quantite: 2, detail: { ...detail, sans_route: { demandes: 0, produits: 0 } } })]));
  assert.ok(!enRoute.actions.some(a => /prévenez-moi/.test(a.texte)), 'tout est en route : pas d’action');
});

test('§ 9 : fait absent, manquant ou périmé → inconnu (null), jamais 0, et aucune action', () => {
  for (const faits of [[], [fait('stock.demande_en_attente', { statut: 'manquant', fiabilite: 'M' })],
    [fait('stock.demande_en_attente', { quantite: 5, detail, maj_le: '2026-12-09T12:00:00Z' })]]) {
    const d = t.construireDirection(entree(faits));
    assert.equal(d.stock.attente.demandes, null);
    assert.equal(d.stock.attente.horsSuivi, null);
    assert.deepEqual(d.stock.attente.produits, []);
    assert.ok(!d.actions.some(a => /prévenez-moi/.test(a.texte)));
  }
});

test('§ 9 : chaque fait que le tableau lit est chargé par lireDirection (sinon il serait toujours « manquant »)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const racine = path.join(__dirname, '../..');
  const tableau = fs.readFileSync(path.join(racine, 'src/lib/supply/direction/tableau.ts'), 'utf8');
  const lecture = fs.readFileSync(path.join(racine, 'src/lib/supply/lecture.ts'), 'utf8');
  const liste = /const FAITS_DIRECTION = \[([\s\S]*?)\];/.exec(lecture);
  assert.ok(liste, 'FAITS_DIRECTION introuvable');
  const charges = new Set([...liste[1].matchAll(/'([a-z_.0-9]+)'/g)].map(m => m[1]));
  const lues = new Set([...tableau.matchAll(/\b[fcq]\('([a-z_.0-9]+)'\)/g)].map(m => m[1]));
  assert.ok(lues.has('stock.demande_en_attente'));
  for (const cle of lues) assert.ok(charges.has(cle), `${cle} est lu par le tableau mais jamais chargé`);
});

test('S13 : « que dois-je acheter » cite la demande en attente, avec son unité', () => {
  assert.ok(dir.FAITS_REQUIS.achats_gekas.includes('stock.demande_en_attente'));
  const r = dir.repondre('achats_gekas', [{ id: 9, cle: 'stock.demande_en_attente', minor: null, quantite: 5, statut: 'reel', source: 'S01', maj_le: '2026-12-11T05:00:00Z' }]);
  assert.match(r.texte, /stock\.demande_en_attente : 5 demande\(s\) « prévenez-moi » en attente sur des produits sans stock/);
  assert.ok(r.faits.includes(9));
});
