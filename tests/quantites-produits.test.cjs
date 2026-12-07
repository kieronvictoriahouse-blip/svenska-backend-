const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs, racine } = require('./growth/charger-ts.cjs');

/* Lecture des quantités calculées par la base (migration 20261207200000,
   src/lib/quantites.ts) et leur emploi par la veille. Le calcul lui-même est
   testé sur PGlite : tests/growth/quantites-produits-sql.test.mjs. */

const Q = chargerTs('src/lib/quantites.ts');
const T = chargerTs('src/lib/growth/marche/veille/taches.ts', { '@/lib/supabase': { supabaseAdmin: {} } });

const simple = { quantite_nette: '125', quantite_unite: 'g', quantite_origine: 'fiche', quantite_prix_unitaire: '79', prix_unitaire_motif: null, poids_brut_g: '125', poids_brut_origine: 'fiche' };
const box = { quantite_nette: '1633', quantite_unite: 'g', quantite_origine: 'composition', quantite_prix_unitaire: null, prix_unitaire_motif: 'lot_heterogene', poids_brut_g: '2010', poids_brut_origine: 'fiche' };
const approx = { quantite_nette: null, quantite_unite: null, quantite_origine: null, quantite_prix_unitaire: null, prix_unitaire_motif: 'approximatif', poids_brut_g: '1100', poids_brut_origine: 'fiche' };

test('quantités : nette, base du prix à l’unité (égouttée), poids brut', () => {
  assert.deepEqual(Q.quantiteNette(simple), { quantite: 125, unite: 'g' });
  assert.deepEqual(Q.quantitePrixUnitaire(simple), { quantite: 79, unite: 'g' }, 'conserve : poids égoutté');
  assert.equal(Q.prixUnitaire(3.95, simple), 50);
  assert.equal(Q.poidsBrutGrammes(simple), 125);
});

test('lot de produits différents : poids net de la composition, aucun prix au kilo, poids brut saisi', () => {
  assert.deepEqual(Q.quantiteNette(box), { quantite: 1633, unite: 'g' });
  assert.equal(Q.quantitePrixUnitaire(box), null);
  assert.equal(Q.prixUnitaire(39.9, box), null);
  assert.equal(Q.poidsBrutGrammes(box), 2010, 'la logistique garde le brut');
});

test('poids approximatif, colonnes absentes ou invalides : rien d’inventé', () => {
  assert.equal(Q.quantiteNette(approx), null);
  assert.equal(Q.prixUnitaire(9.9, approx), null);
  assert.equal(Q.poidsBrutGrammes(approx), 1100);
  for (const p of [null, undefined, {}, { quantite_prix_unitaire: '0', quantite_unite: 'g' }, { quantite_prix_unitaire: '200', quantite_unite: 'kg' },
    { quantite_prix_unitaire: 'abc', quantite_unite: 'g' }]) {
    assert.equal(Q.prixUnitaire(4.9, p), null, JSON.stringify(p));
  }
  assert.equal(Q.prixUnitaire(null, simple), null);
  assert.equal(Q.prixUnitaire(0, simple), null);
});

test('veille : la quantité de nos produits vient des colonnes, jamais du texte', () => {
  const ligne = (x) => ({ id: 'p', name_fr: 'Daim 460 g', price: 6.9, cost_price: 3, is_active: true, track_stock: false, stock: 0,
    discount_type: null, discount_value: null, discount_start: null, discount_end: null, categories: null, ...x });
  assert.deepEqual(T.produitVeille(ligne(simple), '2026-12-07').quantite, { quantite: 79, unite: 'g', unites: 1 });
  assert.equal(T.produitVeille(ligne(box), '2026-12-07').quantite, null);
  assert.equal(T.produitVeille(ligne({ weight: '460 g' }), '2026-12-07').quantite, null, 'colonnes absentes : pas de lecture de weight ni du nom');
  const src = fs.readFileSync(path.join(racine, 'src/lib/growth/marche/veille/positionnement.ts'), 'utf8');
  assert.doesNotMatch(src, /lireQuantite/, 'le positionnement ne relit plus aucun texte de nos produits');
});

test('fiche d’un lot : contenu lu côté serveur avec la quantité nette de chaque article, jamais le coût', () => {
  const src = fs.readFileSync(path.join(racine, 'src/app/api/products/[id]/route.ts'), 'utf8');
  const sel = src.match(/const \{ data: sachets \} = await supabaseAdmin\s*\.from\('products'\)\.select\('([^']+)'\)/);
  assert.ok(sel, 'lecture des articles du lot par le rôle serveur');
  const cols = sel[1].split(',').map(s => s.trim());
  assert.deepEqual(cols, ['id', 'name_fr', 'name_sv', 'name_en', 'image_url', 'price', 'weight', 'is_active', 'quantite_nette', 'quantite_unite']);
  assert.ok(!cols.some(c => /cost|reorder|stock_alert/.test(c)));
});
