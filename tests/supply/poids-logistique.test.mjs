import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { base, valeur } from '../growth/base-pglite.mjs';

/* Poids logistique Supply : colis (logspher), anomalie « produit_sans_poids »
   et tournées lisent products.poids_brut_g, calculé par la base (migration
   20261207200000, une seule méthode, décision du titulaire du 07/12/2026).
   L'ancienne lecture du texte ne sert qu'en repli, jamais 0. Base PGlite
   éphémère, produits FICTIFS. */

const require = createRequire(import.meta.url);
const { chargerTs } = require('../growth/charger-ts.cjs');
const doublures = {
  '@/lib/supabase': { supabaseAdmin: {} },
  '@/lib/conversion/catalogue-offres': { origineTransportOffresRecette: () => null },
};
const lg = chargerTs('src/lib/logspher.ts', doublures);
const ano = chargerTs('src/lib/supply/socle/anomalies.ts', doublures);
const qt = chargerTs('src/lib/quantites.ts', {});

test('colis : poids de la base d’abord, repli sur l’ancienne lecture puis 150 g, jamais 0', () => {
  assert.equal(lg.poidsProduitColis({ weight: '16x22g', poids_brut_g: '352.0' }), 352, 'un lot vaut son poids entier');
  assert.equal(lg.poidsEnGrammes('16x22g'), 22, 'l’ancienne lecture ne comptait qu’une unité');
  assert.equal(lg.poidsProduitColis({ weight: '33 cl', poids_brut_g: 330 }), 330);
  assert.equal(lg.poidsProduitColis({ weight: '2 x 150 g + 1 x 100 g', poids_brut_g: null }), 150, 'ambigu : ancienne lecture en repli');
  assert.equal(lg.poidsProduitColis({ weight: 'paquet', poids_brut_g: null }), 150, 'illisible : 150 g');
  assert.equal(lg.poidsProduitColis({ weight: null, poids_brut_g: null }), 150, 'sans poids : 150 g');
  assert.equal(lg.poidsProduitColis({ weight: '200 g', poids_brut_g: 0 }), 200, '0 n’est pas un poids');
  assert.equal(lg.poidsProduitColis(null), 150);
});

test('base PGlite : la fiche, l’anomalie et le colis lisent le même poids_brut_g', async () => {
  const db = await base();
  const ins = async (nom, weight, extra = {}) => (await valeur(db,
    `INSERT INTO public.products (name_sv, name_fr, name_en, price, weight, tags, bundle_items, is_active)
     VALUES ($1, $1, $1, 4.9, $2, $3, $4::jsonb, true) RETURNING id`,
    [nom, weight, extra.tags || [], extra.lot ? JSON.stringify(extra.lot) : null])).id;
  const lire = (id) => valeur(db, `SELECT id, weight, poids_brut_g FROM public.products WHERE id = $1`, [id]);

  const lot = await ins('Lot fictif', '16x22g');
  const boisson = await ins('Boisson fictive', '33 cl + pant');
  const ambigu = await ins('Ambigu fictif', '2 x 150 g + 1 x 100 g');
  const vide = await ins('Sans poids fictif', null);
  const pack = await ins('Pack fictif', null, { tags: ['box'], lot: [{ product_id: lot, qty: 2 }, { product_id: boisson, qty: 1 }] });

  const lus = await Promise.all([lot, boisson, ambigu, vide, pack].map(lire));
  assert.deepEqual(lus.map(p => lg.poidsProduitColis(p)), [352, 330, 150, 150, 2 * 352 + 330],
    'pack sans poids : somme de ses composants');

  const inc = ano.produitsIncomplets(lus.map(p => ({ id: p.id, sku: null, ean: 'E', actif: true, coutEur: 1, poidsBrutG: qt.poidsBrutGrammes(p) })));
  const sansPoids = inc.find(a => a.type === 'produit_sans_poids');
  assert.equal(sansPoids.preuve.nombre, 2, 'ambigu et sans poids signalés, rien d’autre');
  assert.deepEqual([...sansPoids.preuve.produits].sort(), [ambigu, vide].sort());

  // La fiche change : le colis suit, sans saisie à la main.
  await db.query(`UPDATE public.products SET weight = '20x22g' WHERE id = $1`, [lot]);
  assert.equal(lg.poidsProduitColis(await lire(lot)), 440);
  assert.equal(lg.poidsProduitColis(await lire(pack)), 2 * 440 + 330, 'le pack est recalculé');
});
