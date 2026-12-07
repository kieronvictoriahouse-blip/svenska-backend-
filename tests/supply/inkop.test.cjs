const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* S08 : bilan du déplacement, photo du ticket, nouveaux types de saisie.
   Données FICTIVES. */

const doublures = { '@/lib/supabase': { supabaseAdmin: {} } };
const fil = chargerTs('src/lib/supply/inkop/file.ts', doublures);
const jet = chargerTs('src/lib/supply/inkop/jeton.ts', doublures);
const pho = chargerTs('src/lib/supply/inkop/photo.ts', doublures);

const P = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let i = 0;
const sa = (type, valeur, o = {}) => ({ cleClient: 'cle' + String(++i).padStart(8, '0'), type, ean: null, productId: null, valeur, unite: fil.UNITE_PAR_TYPE[type], saisieLe: `2026-12-06T10:${String(i).padStart(2, '0')}:00Z`, ...o });

test('S08 : bilan du déplacement (priorités, acheté, maximum, colis, rémunération préliminaire)', () => {
  const lignes = [
    { product_id: P(1), quantite: 6, enveloppe: 'tests', prix_max_sek: 30 },
    { product_id: P(2), quantite: 4, enveloppe: 'reassort', prix_max_sek: 25 },
    { product_id: P(3), quantite: 2, enveloppe: 'croissance', prix_max_sek: null },
  ];
  const b = fil.bilanTournee([
    sa('achat', 4, { productId: P(2) }), sa('prix', 27.9, { productId: P(2) }),
    sa('achat', 2, { productId: P(1) }), sa('prix', 29, { productId: P(1) }),
    sa('indisponible', null, { productId: P(3) }), sa('substitution', 31, { productId: P(3), ean: '7310000000001' }),
    sa('colis', 18.5), sa('colis', 31), sa('kilometrage', 130), sa('temps', 240), sa('frais', 40), sa('kvitto', 1250),
  ], lignes);
  assert.deepEqual(b.lignes.map(l => l.product_id), [P(2), P(3), P(1)], 'réassort, croissance, tests');
  assert.deepEqual(b.lignes.map(l => l.statut), ['klar', 'slut', 'delvis']);
  assert.equal(b.lignes[0].auDessusMax, true, '27,90 kr > 25 kr');
  assert.equal(b.lignes[2].auDessusMax, false);
  assert.equal(b.lignes[1].substitutionEan, '7310000000001');
  assert.equal(b.lignes[2].reste, 4);
  assert.deepEqual([b.kg, b.colisSaisis, b.colisMinimum, b.tropLourds], [49.5, 2, 2, 1]);
  assert.deepEqual([b.km, b.minutes, b.fraisSek, b.kvittonSek], [130, 240, 40, 1250]);
  assert.equal(b.kilometrageSek, 325);
  assert.equal(b.totalPreliminaireSek, 500 + 325 + 40, '500 kr + km à part + frais ; le ticket (achats) n’entre pas dans la rémunération');
});

test('S08 : nouveaux types validés (substitution complète, montant requis)', () => {
  assert.equal(jet.validerSaisie(sa('substitution', 31, { productId: P(3), ean: '7310000000001' })).ok, true);
  assert.equal(jet.validerSaisie(sa('substitution', 31, { productId: P(3) })).ok, false);
  assert.equal(jet.validerSaisie(sa('frais', null)).ok, false);
  assert.equal(jet.validerSaisie(sa('kvitto', 100)).ok, true);
  assert.ok(jet.TYPES_313.has('kvitto') && !jet.TYPES_313.has('prix'));
});

test('S08 : photo du ticket lue par ses premiers octets, chemin privé contraint', () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]).toString('base64');
  const r = pho.lirePhoto('data:image/jpeg;base64,' + jpeg);
  assert.equal(r.ok, true);
  assert.equal(r.extension, 'jpg');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]).toString('base64');
  assert.equal(pho.lirePhoto(png).type, 'image/png');
  const pdf = Buffer.from('%PDF-1.7 ceci nest pas une image').toString('base64');
  assert.equal(pho.lirePhoto('data:image/jpeg;base64,' + pdf).ok, false, 'type déclaré ignoré');
  assert.equal(pho.lirePhoto('A'.repeat(4.2 * 1024 * 1024)).ok, false, 'trop lourde');
  assert.equal(pho.lirePhoto('<script>').ok, false);
  assert.equal(pho.cheminPhoto('sc', 'kvitto0001', '2026-12-06T10:00:00Z', 'jpg'), 'sc/2026-12-06/kvitto0001.jpg');
  assert.equal(pho.cheminPhoto('sc', '../../x', '2026-12-06T10:00:00Z', 'jpg'), null);
  assert.equal(pho.cheminPhoto('sc', 'kvitto0001', '2026-12-06T10:00:00Z', 'exe'), null);
});
