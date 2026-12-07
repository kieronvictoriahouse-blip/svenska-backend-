const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* S05 : transport réel contre modèle. Données FICTIVES. */

const doublures = { '@/lib/supabase': { supabaseAdmin: {} } };
const re = chargerTs('src/lib/supply/transport/reel.ts', doublures);
const to = chargerTs('src/lib/supply/transport/tournee.ts', doublures);

const bon = (numero, creeLe, sousTotalEur, portEur, statut = 'received', fournisseur = 'Magasin A') => ({ numero, statut, fournisseur, creeLe, sousTotalEur, portEur });

test('S05 : tournées regroupées par saisie, port jamais inventé', () => {
  const t = re.tourneesReelles([
    bon('B1', '2026-11-11', 400, 60), bon('B2', '2026-11-11', 200, 30, 'received', 'Magasin B'), bon('B3', '2026-11-12', 31, 4),
    bon('B4', '2026-10-21', 160, 0), bon('B5', '2026-10-21', 47, null), bon('B6', '2026-06-08', 71, 0, 'cancelled'),
  ]);
  assert.equal(t.length, 2, 'annulé exclu, deux tournées');
  assert.deepEqual(t[0].bons, ['B1', 'B2', 'B3'], 'la plus récente en premier');
  assert.equal(t[0].marchandisesEur, 631);
  assert.equal(t[0].portEur, 94);
  assert.ok(Math.abs(t[0].tauxPort - 94 / 631) < 1e-9);
  assert.deepEqual(t[0].magasins, ['Magasin A', 'Magasin B']);
  assert.equal(t[1].portEur, null, 'aucun port saisi : inconnu, pas 0');
  assert.equal(t[1].tauxPort, null);
  assert.equal(re.ecartModele(t[1]), null);
  // Modèle : 631 € × 0,12 kg/€ = 75,7 kg → 3 colis × 31,70 € = 95,10 € contre 94 € réels.
  const e = re.ecartModele(t[0]);
  assert.deepEqual([e.colisModele, e.portModeleEur, e.ecartEur], [3, 95.1, -1.1]);
});

test('S05 : scénarios 500 kr par déplacement, kilométrage à part, palette manquante', () => {
  const s = re.scenariosTournee([750], to.PARAMS_DEFAUT, 94 / 631);
  assert.equal(s[0].remunerationEur, Math.round((500 / 10.8) * 100) / 100);
  assert.equal(s[0].kilometrageEur, Math.round((130 * 2.5 / 10.8) * 100) / 100);
  assert.equal(s[0].palette, 'manquant');
  assert.equal(s[0].portRecaleEur, Math.round(750 * 94 / 631 * 100) / 100);
  assert.ok(s[0].totalRecaleEur > s[0].portRecaleEur);
  assert.equal(re.scenariosTournee([750])[0].portRecaleEur, null, 'sans taux réel, pas de recalage');
});

test('S05 : étiquettes en banque contre transport des commandes, banque absente = inconnue', () => {
  const cmd = [
    { jour: '2026-11-03', expediee: true, transportMinor: 492 },
    { jour: '2026-11-05', expediee: true, transportMinor: null },
    { jour: '2026-11-06', expediee: false, transportMinor: null },
    { jour: '2026-10-02', expediee: true, transportMinor: 0 },
  ];
  const m = re.etiquettesContreCommandes({ '2026-11': 1500, '2026-09': 300 }, cmd, true);
  assert.deepEqual(m.map(x => x.mois), ['2026-11', '2026-10', '2026-09']);
  assert.deepEqual([m[0].commandesExpediees, m[0].expedieesSansCout, m[0].transportCommandesMinor, m[0].ecartMinor], [2, 1, 492, 1008]);
  assert.equal(m[1].etiquettesBanqueMinor, 0, 'banque importée sans étiquette ce mois : 0 réel');
  const sansBanque = re.etiquettesContreCommandes({}, cmd, false);
  assert.ok(sansBanque.every(x => x.etiquettesBanqueMinor === null && x.ecartMinor === null));
});
