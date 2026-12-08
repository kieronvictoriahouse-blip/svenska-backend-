const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* Correctif du 8/12 (après le point 5), données FICTIVES (numéros et montants
   inventés ; noms d'enseignes publics) :
   1. Un achat en France (euros, fournisseur jamais payé en couronnes) ne compte
      plus comme une tournée en Suède ; un bon Gekås en euros y reste.
   2. Un voyage se saisit à l'avance et se rattache à sa tournée par ses dates
      d'achat (les bons se saisissent souvent après le voyage). */

const re = chargerTs('src/lib/supply/transport/reel.ts', { '@/lib/supabase': { supabaseAdmin: {} } });

const bon = (numero, o = {}) => ({ numero, statut: 'received', fournisseur: 'GEKAS', creeLe: '2026-11-11', sousTotalEur: 100, portEur: null, devise: 'SEK', fournisseurId: null, payeLe: null, ...o });

/* ── 1. Bons d'une tournée en Suède ─────────────────────────────── */
test('tournées en Suède : couronnes, ou fournisseur déjà payé en couronnes ; un achat en France reste à part', () => {
  const bons = [
    bon('A1', { fournisseur: 'GEKAS', fournisseurId: 'f-gekas', creeLe: '2026-05-05' }),
    bon('A2', { fournisseur: 'GEKAS', fournisseurId: 'f-gekas', devise: 'EUR', creeLe: '2026-08-16' }), // même fiche, payé en euros
    bon('A3', { fournisseur: 'Gekås Ullared', devise: 'EUR', creeLe: '2026-08-20' }), // même enseigne, sans fiche
    bon('A4', { fournisseur: 'Normal Valence', fournisseurId: 'f-normal', devise: 'EUR', creeLe: '2026-12-05' }),
    bon('A5', { fournisseur: 'Autre', devise: 'EUR', creeLe: '2026-09-02' }),
    bon('A6', { fournisseur: 'Autre', devise: 'SEK', creeLe: '2026-09-14' }), // « Autre » en couronnes ne rend pas suédois un « Autre » en euros
    bon('A7', { fournisseur: 'ICA', devise: null, creeLe: '2026-10-01' }), // devise inconnue : gardé
    bon('A8', { fournisseur: 'Normal Valence', devise: 'EUR', statut: 'cancelled', creeLe: '2026-12-06' }),
    bon('A9', { fournisseur: 'Varuhuset i Ullared', fournisseurId: 'f-gekas', devise: 'EUR', creeLe: '2026-08-21' }), // même fiche, autre libellé
  ];
  const { suede, horsSuede } = re.bonsSuede(bons);
  assert.deepEqual(suede.map(b => b.numero), ['A1', 'A2', 'A3', 'A6', 'A7', 'A9']);
  assert.deepEqual(horsSuede.map(b => b.numero), ['A4', 'A5', 'A8']);
  assert.deepEqual(re.bonsHorsTournee(bons).map(b => b.numero), ['A4', 'A5'], 'reçus seulement');
  const t = re.tourneesReelles(bons);
  assert.ok(t.every(x => !x.bons.includes('A4') && !x.bons.includes('A5')), 'aucun achat en France dans une tournée');
  assert.ok(t.some(x => x.bons.includes('A2')), 'le bon Gekås en euros reste dans sa tournée');
});

test('tournées : un achat en France saisi le lendemain d’une tournée ne s’y ajoute plus (marchandises et port intacts)', () => {
  const bons = [
    bon('B1', { creeLe: '2026-12-03', sousTotalEur: 300, portEur: 45, payeLe: '2026-11-28' }),
    bon('B2', { fournisseur: 'WILLYS', creeLe: '2026-12-04', sousTotalEur: 100, portEur: 15, payeLe: '2026-12-01' }),
    bon('B3', { fournisseur: 'Normal Valence', devise: 'EUR', creeLe: '2026-12-05', sousTotalEur: 50 }),
  ];
  const t = re.tourneesReelles(bons);
  assert.equal(t.length, 1);
  assert.deepEqual(t[0].bons, ['B1', 'B2']);
  assert.equal(t[0].marchandisesEur, 400);
  assert.ok(Math.abs(t[0].tauxPort - 60 / 400) < 1e-9, 'taux de port sans l’achat en France');
  assert.deepEqual([t[0].du, t[0].au, t[0].achatDu, t[0].achatAu], ['2026-12-03', '2026-12-04', '2026-11-28', '2026-12-01'], 'dates de saisie et dates d’achat');
});

test('S05 et lecture : les deux lecteurs des bons passent par bonAchatLu avec devise, fiche et date de paiement', () => {
  const fs = require('node:fs'), path = require('node:path');
  for (const f of ['src/lib/supply/taches/achats.ts', 'src/lib/supply/lecture.ts']) {
    const src = fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
    assert.match(src, /from\('purchase_orders'\)\.select\('[^']*supplier_id[^']*currency[^']*payment_date[^']*'\)/, f + ' : colonnes lues');
    assert.match(src, /tourneesReelles\((bons\.map\(bonAchatLu\)|lus)\)/, f + ' : bonAchatLu');
  }
});

test('bonAchatLu : colonnes du bon, devise et date de paiement comprises', () => {
  const b = re.bonAchatLu({ number: 'PO-X', status: 'received', supplier_id: 'f1', supplier_name: null, subtotal: '12.5', shipping: null, currency: 'EUR', payment_date: '2026-12-05', created_at: '2026-12-05T10:00:00Z' });
  assert.deepEqual(b, { numero: 'PO-X', statut: 'received', fournisseur: '—', creeLe: '2026-12-05', sousTotalEur: 12.5, portEur: null, devise: 'EUR', fournisseurId: 'f1', payeLe: '2026-12-05' });
  assert.equal(re.bonAchatLu({ number: 'PO-Y', created_at: '2026-12-05T10:00:00Z' }).payeLe, null);
});

/* ── 2. Voyages ─────────────────────────────────────────────────── */
const tournee = (du, au, achatDu, achatAu) => ({ du, au, achatDu, achatAu });

test('voyages : clé de saisie d’abord, puis date de départ jusqu’à 3 jours avant le premier achat ; un voyage par tournée', () => {
  const t = [tournee('2026-11-11', '2026-11-11', '2026-11-01', '2026-11-10'), tournee('2026-10-21', '2026-10-21', '2026-10-10', '2026-10-21')];
  // Saisie (clé d'origine) : inchangé.
  assert.deepEqual(re.rattacherVoyages(t, ['2026-11-11']).parTournee, [{ date: '2026-11-11', rattachement: 'saisie' }, null]);
  // Départ le jour du premier achat, et 3 jours avant : rattachés par les achats.
  assert.deepEqual(re.rattacherVoyages(t, ['2026-11-01', '2026-10-07']).parTournee, [{ date: '2026-11-01', rattachement: 'achats' }, { date: '2026-10-07', rattachement: 'achats' }]);
  // 4 jours avant le premier achat : en attente, jamais rattaché de force.
  const loin = re.rattacherVoyages(t, ['2026-10-06']);
  assert.deepEqual([loin.parTournee, loin.enAttente], [[null, null], ['2026-10-06']]);
  // Deux voyages dans la même tournée : le plus proche du premier achat ; l'autre attend.
  const deux = re.rattacherVoyages(t, ['2026-11-05', '2026-10-31']);
  assert.deepEqual(deux.parTournee[0], { date: '2026-10-31', rattachement: 'achats' });
  assert.deepEqual(deux.enAttente, ['2026-11-05']);
  // La clé de saisie d'une tournée n'est jamais prise par une autre.
  const t2 = [tournee('2026-11-12', '2026-11-12', '2026-11-09', '2026-11-12'), tournee('2026-11-11', '2026-11-11', '2026-11-01', '2026-11-11')];
  assert.deepEqual(re.rattacherVoyages(t2, ['2026-11-11']).parTournee, [null, { date: '2026-11-11', rattachement: 'saisie' }]);
  // Voyage prévu : en attente de ses bons ; dates invalides ignorées.
  assert.deepEqual(re.rattacherVoyages(t, ['2026-12-19', 'x']).enAttente, ['2026-12-19']);
});

test('voyages : un voyage prévu se rattache tout seul quand ses bons arrivent', () => {
  const avant = re.rattacherVoyages([tournee('2026-11-11', '2026-11-11', '2026-11-01', '2026-11-10')], ['2026-12-19']);
  assert.deepEqual(avant.enAttente, ['2026-12-19']);
  const bons = [bon('C1', { creeLe: '2026-12-23', payeLe: '2026-12-19' }), bon('C2', { fournisseur: 'WILLYS', creeLe: '2026-12-23', payeLe: '2026-12-21' })];
  const apres = re.rattacherVoyages(re.tourneesReelles(bons), ['2026-12-19']);
  assert.deepEqual([apres.parTournee, apres.enAttente], [[{ date: '2026-12-19', rattachement: 'achats' }], []]);
});

test('voyageAccepte : prévu jusqu’à 180 jours, récent sans bon 30 jours, sinon une tournée connue', () => {
  const auj = '2026-12-08';
  const t = [tournee('2026-11-11', '2026-11-11', '2026-11-01', '2026-11-10')];
  assert.deepEqual(re.voyageAccepte(t, '2026-12-19', auj), { ok: true, motif: 'prevu' });
  assert.deepEqual(re.voyageAccepte(t, '2027-06-06', auj), { ok: true, motif: 'prevu' });
  assert.equal(re.voyageAccepte(t, '2027-06-07', auj).ok, false);
  assert.deepEqual(re.voyageAccepte(t, '2026-11-11', auj), { ok: true, motif: 'tournee' });
  assert.deepEqual(re.voyageAccepte(t, '2026-10-29', auj), { ok: true, motif: 'tournee' }, '3 jours avant le premier achat');
  assert.deepEqual(re.voyageAccepte(t, '2026-12-01', auj), { ok: true, motif: 'recent' }, 'bons pas encore saisis');
  assert.deepEqual(re.voyageAccepte(t, '2026-11-08', auj), { ok: true, motif: 'tournee' });
  assert.equal(re.voyageAccepte(t, '2026-10-28', auj).ok, false, 'vieille date hors tournée : faute de frappe probable');
  assert.equal(re.voyageAccepte([], '2026-09-01', auj).ok, false);
  for (const d of ['2026-13-01', 'demain', '']) assert.equal(re.voyageAccepte(t, d, auj).ok, false, d);
  // Tournée sans dates d'achat (ancien appelant) : la date de saisie sert de fenêtre.
  assert.equal(re.voyageAccepte([{ du: '2026-11-11', au: '2026-11-11' }], '2026-11-08', auj).ok, true);
});
