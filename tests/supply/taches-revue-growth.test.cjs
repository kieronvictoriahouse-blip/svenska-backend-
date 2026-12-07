const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* Contre-revue Growth du 7/12 : les VRAIES tâches supply.erreurs_prevision
   (S02) et supply.bloc_rapport_matin (S13) sur une base simulée en
   mémoire, qui respecte range() comme PostgREST (1 000 lignes au plus par
   page). Données FICTIVES, aucune base, aucun réseau. */

function base(repondre) {
  const ecrits = [];
  const requetes = [];
  const from = (table) => {
    const q = { table, ops: [] };
    requetes.push(q);
    const a = (op, champ) => q.ops.some(([k, args]) => k === op && args[0] === champ);
    const p = new Proxy({}, {
      get(_, k) {
        if (k === 'then') return (ok, ko) => Promise.resolve(repondre(q, a)).then(ok, ko);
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

const doublures = (b) => ({
  '@/lib/supabase': { supabaseAdmin: b },
  './supabase': { supabaseAdmin: b },
  '@/lib/odoo/stripe-mouvements': { soldeStripeAu: async () => 0, lireMouvementsStripe: async () => [] },
});

const ctx = (maintenant) => ({ boutique: 'sc', maintenant: new Date(maintenant), simulation: false, echeance: Date.now() + 60000, cursor: null });

test('S02 erreurs_prevision : WAPE et biais sur TOUTES les paires, au-delà de 1 000 (lecture paginée et triée)', async () => {
  // 2 500 paires mesurées : 1 000 très fausses (prévu 1, réel 2), 1 500 justes (prévu 2, réel 2).
  const paires = Array.from({ length: 2500 }, (_, i) => (i < 1000 ? { prevu: 1, reel: 2 } : { prevu: 2, reel: 2 }));
  const { b, ecrits, requetes } = base((q, a) => {
    if (q.table === 'supply.erreurs_prevision' && a('not', 'reel')) return page(paires, q);
    return { data: [], error: null };
  });
  const { TACHES_SUPPLY_STOCK } = chargerTs('src/lib/supply/taches/stock.ts', doublures(b));
  const r = await TACHES_SUPPLY_STOCK['supply.erreurs_prevision'](ctx('2026-12-07T05:00:00Z'));
  assert.equal(r.statut, 'ok');
  assert.equal(r.compteurs.paires, 2500, 'les trois pages sont lues');
  const wape = ecrits.filter(e => e.table === 'supply.faits').flatMap(e => e.ligne).find(f => f.cle === 'prevision.wape_8s');
  // 1 000 d'écart sur 5 000 unités réelles = 0,2. Une seule page aurait donné 1 000 / 2 000 = 0,5.
  assert.equal(wape.quantite, 0.2);
  assert.equal(wape.detail.n, 2500);
  assert.equal(wape.detail.biais, -0.2);
  const lecture = requetes.filter(q => q.table === 'supply.erreurs_prevision' && q.ops.some(([k, x]) => k === 'not' && x[0] === 'reel'));
  assert.equal(lecture.length, 3, 'pages 0–999, 1000–1999, 2000–2999');
  for (const q of lecture) {
    assert.ok(q.ops.some(([k, x]) => k === 'order' && x[0] === 'semaine'), 'tri stable entre les pages');
    assert.ok(q.ops.some(([k, x]) => k === 'eq' && x[0] === 'horizon_j' && x[1] === 7));
  }
});

test('S13 bloc_rapport_matin : faits de la version courante, périmés au-delà de 36 h, ruptures et dormants jamais 0 par défaut', async () => {
  const { REGLE_VERSION } = chargerTs('src/lib/supply/commun.ts');
  const f = (id, cle, montant_minor, maj_le, quantite = null) => ({ id, cle, montant_minor, quantite, statut: 'reel', source: 'test', maj_le });
  const faits = [
    f(1, 'ventes.ca.mois', 312000, '2026-12-07T05:30:00Z'),
    f(2, 'tresorerie.disponible_prudent', 87600, '2026-12-04T05:30:00Z'), // tâche trésorerie en échec depuis trois jours
    f(3, 'stock.ruptures_imminentes', null, '2026-12-07T05:30:00Z', 4),
  ];
  const { b, ecrits, requetes } = base((q) => {
    if (q.table === 'supply.faits') return page(faits, q);
    return { data: [], error: null };
  });
  const { TACHES_SUPPLY_FINANCE } = chargerTs('src/lib/supply/taches/finance.ts', doublures(b));
  const r = await TACHES_SUPPLY_FINANCE['supply.bloc_rapport_matin'](ctx('2026-12-07T06:00:00Z'));
  assert.equal(r.statut, 'ok');
  const lecture = requetes.find(q => q.table === 'supply.faits');
  assert.ok(lecture.ops.some(([k, x]) => k === 'eq' && x[0] === 'regle_version' && x[1] === REGLE_VERSION), 'une ancienne version de règle ne se mêle pas au bloc');
  const bloc = ecrits.find(e => e.table === 'supply.rapports').ligne.bloc;
  assert.equal(bloc.caMoisMinor, 312000);
  assert.equal(bloc.disponiblePrudentMinor, null);
  assert.deepEqual(bloc.perimes, ['tresorerie.disponible_prudent']);
  assert.ok(bloc.manquants.includes('tresorerie.disponible_prudent'));
  assert.equal(bloc.rupturesImminentes, 4);
  assert.equal(bloc.stocksDormants, null, 'fait absent : inconnu, pas 0');
  assert.ok(bloc.manquants.includes('stock.dormants_60j'));
});
