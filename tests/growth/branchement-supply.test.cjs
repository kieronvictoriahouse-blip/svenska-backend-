const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs, racine } = require('./charger-ts.cjs');

/* Branchement de Supply dans l'orchestrateur Growth : la migration 106
   déclare exactement les tâches de lignesJobsGrowth(), toutes coupées ;
   le registre les connaît ; PIE exporte la construction des mouvements
   que Supply recopiait. Données fictives, aucune base. */

const doublures = { '@/lib/supabase': { supabaseAdmin: {} } };
const orc = chargerTs('src/lib/supply/interfaces/orchestrateur.ts', doublures);
const ana = chargerTs('src/lib/growth/moteurs/pie/analyse.ts', doublures);
const cal = chargerTs('src/lib/supply/stock/calcul.ts', doublures);
const lire = (f) => fs.readFileSync(path.join(racine, f), 'utf8');

test('migration 106 : moteur SUP coupé, en simulation, et les 10 tâches de Supply coupées', () => {
  const sql = lire('supabase/migrations/106_growth_jobs_supply.sql');
  const moteur = sql.match(/INSERT INTO growth\.engines[\s\S]*?VALUES\s*\(([^;]*?)\)\s*ON CONFLICT/);
  assert.ok(moteur, 'ligne moteur');
  assert.match(moteur[1], /'SUP'.*false, true/, 'enabled = false, simulation = true');

  const lignes = Array.from(sql.matchAll(/\('sc', '(supply\.[a-z_]+)',\s*'([A-Z]{3})',\s*'([^']+)',\s*(\d+),\s*(true|false)\)/g))
    .map(([, code, engine, cadence, priority, enabled]) => ({ code, engine, cadence, priority: Number(priority), enabled: enabled === 'true' }));
  const attendues = orc.lignesJobsGrowth('sc');
  assert.equal(attendues.length, 10);
  assert.equal(lignes.length, attendues.length);
  for (const a of attendues) {
    const l = lignes.find(x => x.code === a.code);
    assert.ok(l, 'tâche absente : ' + a.code);
    assert.deepEqual([l.engine, l.cadence, l.priority], [a.engine, a.cadence, a.priority], a.code);
    assert.equal(l.enabled, false, a.code + ' doit rester coupée');
  }
  assert.deepEqual(orc.validerTaches(), []);

  const retour = lire('supabase/rollback/106_growth_jobs_supply_down.sql');
  assert.match(retour, /DELETE FROM growth\.jobs WHERE boutique_id = 'sc' AND engine = 'SUP'/);
  assert.match(retour, /DELETE FROM growth\.engines WHERE boutique_id = 'sc' AND code = 'SUP'/);
});

test('registre : les tâches Supply sont étalées dans TACHES de l’orchestrateur', () => {
  const index = lire('src/lib/growth/jobs/index.ts');
  assert.match(index, /import \{ TACHES_SUPPLY_EXEC \} from '@\/lib\/supply\/taches';/);
  assert.match(index, /\.\.\.TACHES_SUPPLY_EXEC,/);
  // Codes Supply jamais en collision avec ceux de Growth (préfixe propre).
  for (const l of orc.lignesJobsGrowth()) assert.match(l.code, /^supply\./);
});

test('PIE exporte les mouvements par produit : identiques à la copie de Supply', () => {
  const j = (n) => {
    const d = new Date(Date.UTC(2026, 11, 6) + n * 86400000);
    return d.toISOString().slice(0, 10);
  };
  const P = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const d = {
    receptions: [
      { jour: j(-40), lignes: [{ product_id: P(1), qty: 12 }, { product_id: P(2), qty: '5' }, { product_id: null, qty: 3 }] },
      { jour: j(-10), lignes: [{ product_id: P(1), qty: 0 }] },
    ],
    ajustements: [
      { jour: j(-20), product_id: P(1), delta: -2, reason: 'Inventaire : casse' },
      { jour: j(-15), product_id: P(2), delta: 4, reason: 'Contrôle de stock' },
      { jour: j(-14), product_id: P(2), delta: -1, reason: 'Vente boutique' },
    ],
    commandes: [
      { jour: j(-5), lignes: [{ product_id: P(1), qty: 2 }, { product_id: P(9), qty: 1 }] },
      { jour: j(-5), lignes: [{ product_id: P(2), qty: 1 }] },
    ],
    compositions: { [P(9)]: [{ product_id: P(1), qty: 1 }, { product_id: P(2), qty: 2 }] },
  };
  assert.equal(typeof ana.mouvementsParProduit, 'function');
  assert.deepEqual(ana.mouvementsParProduit(d), cal.mouvementsParProduit(d));
  const m = ana.mouvementsParProduit(d);
  assert.equal(m[P(1)].ventes[j(-5)], 3, 'box développée');
  assert.equal(m[P(2)].ventes[j(-5)], 3);
  assert.equal(m[P(9)], undefined, 'la box n’a pas de stock propre');
});

test('PIE : une réception de ticket qui ne porte que qty_received compte la quantité reçue', () => {
  const src = lire('src/lib/growth/moteurs/pie/donnees.ts');
  assert.match(src, /qty: l\.received_qty \?\? l\.qty_received \?\? l\.qty/);
});
