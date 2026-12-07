const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* La VRAIE tâche supply.tresorerie sur une base simulée en mémoire
   (contre-audit Conversion du 7/12, N1 et N3). Données FICTIVES. */

function executer(sc) {
  const ecrits = [];
  const repondre = (q) => {
    const a = (op, champ) => q.ops.some(([k, args]) => k === op && args[0] === champ);
    switch (q.table) {
      case 'growth.v_paid_orders': return { data: sc.payees, error: null };
      case 'supply.mouvements_stripe': return { data: sc.stripe || [], error: null };
      case 'supply.parametres': return { data: [
        { cle: 'cotisations.taux', valeur: { urssaf: 0.123, cfp: 0.001 } },
        { cle: 'tresorerie.banque_releve', valeur: { minor: 100000, au: sc.maintenant.slice(0, 10) } },
        { cle: 'tresorerie.dettes_fournisseurs', valeur: { minor: 0, au: sc.maintenant.slice(0, 10) } },
      ], error: null };
      case 'public.orders':
        if (a('gt', 'refunded_amount')) return { data: sc.remboursees || [], error: null };
        return { data: [], error: null };
      default: return { data: [], error: null };
    }
  };
  const from = (table) => {
    const q = { table, ops: [] };
    const p = new Proxy({}, {
      get(_, k) {
        if (k === 'then') return (ok, ko) => Promise.resolve(repondre(q)).then(ok, ko);
        return (...args) => { q.ops.push([k, args]); if (k === 'upsert' || k === 'insert') ecrits.push({ table, ligne: args[0] }); return p; };
      },
    });
    return p;
  };
  const base = { schema: (s) => ({ from: (t) => from(s + '.' + t) }), from: (t) => from('public.' + t) };
  const { TACHES_SUPPLY_FINANCE } = chargerTs('src/lib/supply/taches/finance.ts', {
    '@/lib/supabase': { supabaseAdmin: base },
    // lib/system-events.ts (via lib/seuil-ue.ts) l'importe en relatif : sans cette doublure, le fichier
    // lancé seul (node --test) créerait un vrai client Supabase et échouerait faute d'URL.
    './supabase': { supabaseAdmin: base },
    '@/lib/odoo/stripe-mouvements': { soldeStripeAu: async () => 0, lireMouvementsStripe: async () => [] },
  });
  return TACHES_SUPPLY_FINANCE['supply.tresorerie']({ boutique: 'sc', maintenant: new Date(sc.maintenant), simulation: false, echeance: Date.now() + 60000, cursor: null })
    .then(r => {
      const inst = ecrits.find(e => e.table === 'supply.tresorerie_instantanes').ligne;
      const flux = ecrits.filter(e => e.table === 'supply.flux_prevus').flatMap(e => e.ligne);
      const urssaf = Object.fromEntries(flux.filter(f => /^URSSAF \d{4}-\d{2}$/.test(f.libelle)).map(f => [f.libelle.slice(7), f.montant_minor]));
      return { r, inst, urssaf, provision: inst.composantes.find(c => /URSSAF/.test(c.libelle)).minor };
    });
}

test('N1 : commande modifiée, remboursement déjà dans orders.total, déduit une seule fois', async () => {
  const { r, provision } = await executer({
    maintenant: '2026-12-06T06:00:00Z',
    payees: [{ id: 2, order_number: 'SD-0002', jour: '2026-11-10', total: 30, canal: 'web' }],
    stripe: [
      { mouvement_id: 'ch_2', jour: '2026-11-10', categorie: 'vente_web', devise: 'EUR', montant_minor: 4000, frais_minor: 0, commande: 'SD-0002', facture: null, type_stripe: 'charge' },
      { mouvement_id: 're_2', jour: '2026-11-12', categorie: 'remboursement', devise: 'EUR', montant_minor: -1000, frais_minor: 0, commande: 'SD-0002', facture: null, type_stripe: 'refund' },
    ],
    remboursees: [{ id: 2, order_number: 'SD-0002', total: 30, refunded_amount: 10, refunds: [{ amount: 10, order_modified: true }], status: 'paid', currency: 'EUR' }],
  });
  assert.equal(r.statut, 'ok');
  assert.equal(provision, 372, '30 € encaissés nets × 12,4 % (et non 20 €)');
});

test('N1 : remboursement non répercuté dans le total, déduit de sa commande', async () => {
  const { provision } = await executer({
    maintenant: '2026-12-06T06:00:00Z',
    payees: [{ id: 4, order_number: 'SD-0004', jour: '2026-11-10', total: 40, canal: 'web' }],
    remboursees: [{ id: 4, order_number: 'SD-0004', total: 40, refunded_amount: 10, refunds: [{ amount: 10, order_modified: false }], status: 'paid', currency: 'EUR' }],
  });
  assert.equal(provision, 372, '40 − 10 = 30 € × 12,4 %');
});

test('N1 : commande annulée puis remboursée, hors assiette avec son remboursement', async () => {
  const { provision } = await executer({
    maintenant: '2026-12-06T06:00:00Z',
    payees: [{ id: 1, order_number: 'SD-0001', jour: '2026-11-05', total: 50, canal: 'web' }],
    stripe: [
      { mouvement_id: 'ch_3', jour: '2026-11-15', categorie: 'a_verifier', devise: 'EUR', montant_minor: 2500, frais_minor: 0, commande: 'SD-0003', facture: null, type_stripe: 'charge' },
      { mouvement_id: 're_3', jour: '2026-11-16', categorie: 'remboursement', devise: 'EUR', montant_minor: -2500, frais_minor: 0, commande: 'SD-0003', facture: null, type_stripe: 'refund' },
    ],
    remboursees: [{ id: 3, order_number: 'SD-0003', total: 25, refunded_amount: 25, refunds: [{ amount: 25 }], status: 'cancelled', currency: 'EUR' }],
  });
  assert.equal(provision, 620, '50 € × 12,4 % (et non 25 €)');
});

test('N1 et N7 : historique daté, commande modifiée, déduit une seule fois au mois du remboursement', async () => {
  const { provision, urssaf } = await executer({
    maintenant: '2026-12-06T06:00:00Z',
    payees: [{ id: 2, order_number: 'SD-0002', jour: '2026-11-10', total: 30, canal: 'web' }],
    remboursees: [{ id: 2, order_number: 'SD-0002', total: 30, refunded_amount: 10,
      refunds: [{ date: '2026-11-12T10:00:00Z', amount: 10, order_modified: true }], status: 'paid', currency: 'EUR' }],
  });
  assert.equal(provision, 372, '40 € encaissés − 10 € rendus en novembre');
  assert.deepEqual(urssaf, { '2026-11': -372 });
});

test('N7 : un remboursement tardif réduit les recettes de SON mois, pas celles de la commande', async () => {
  const { provision, urssaf } = await executer({
    maintenant: '2026-12-06T06:00:00Z',
    payees: [
      { id: 5, order_number: 'SD-0005', jour: '2026-11-20', total: 50, canal: 'web' },
      { id: 6, order_number: 'SD-0006', jour: '2026-12-02', total: 30, canal: 'web' },
    ],
    remboursees: [{ id: 5, order_number: 'SD-0005', total: 50, refunded_amount: 10,
      refunds: [{ date: '2026-12-03T09:00:00Z', amount: 10 }], status: 'paid', currency: 'EUR' }],
  });
  // Novembre : 50 € × 12,4 % = 6,20 € ; décembre : (30 − 10) € × 12,4 % = 2,48 €.
  assert.deepEqual(urssaf, { '2026-11': -620, '2026-12': -248 });
  assert.equal(provision, 868, 'le total ne change pas, seul le mois change');
});

test('N8 : un remboursement le 1/12 à 0 h 30 (heure de Paris) compte en décembre', async () => {
  const { urssaf } = await executer({
    maintenant: '2026-12-06T06:00:00Z',
    payees: [
      { id: 5, order_number: 'SD-0005', jour: '2026-11-20', total: 50, canal: 'web' },
      { id: 6, order_number: 'SD-0006', jour: '2026-12-02', total: 30, canal: 'web' },
    ],
    remboursees: [{ id: 5, order_number: 'SD-0005', total: 50, refunded_amount: 10,
      refunds: [{ date: '2026-11-30T23:30:00.000Z', amount: 10 }], status: 'paid', currency: 'EUR' }],
  });
  assert.deepEqual(urssaf, { '2026-11': -620, '2026-12': -248 });
});

test('N1 : remboursement total, au même mois : assiette nulle', async () => {
  const { provision } = await executer({
    maintenant: '2026-12-06T06:00:00Z',
    payees: [{ id: 7, order_number: 'SD-0007', jour: '2026-11-08', total: 45, canal: 'web' }],
    remboursees: [{ id: 7, order_number: 'SD-0007', total: 45, refunded_amount: 45,
      refunds: [{ date: '2026-11-09T09:00:00Z', amount: 45 }], status: 'refunded', currency: 'EUR' }],
  });
  assert.equal(provision, 0);
});

test('N3 : le jour de l’échéance URSSAF, la projection la retire bien', async () => {
  const { inst } = await executer({
    maintenant: '2026-12-31T06:00:00Z',
    payees: [{ id: 1, order_number: 'SD-0001', jour: '2026-11-01', total: 1000, canal: 'web' }],
  });
  assert.equal(inst.disponible_minor, 87600);
  for (const p of inst.projection) assert.equal(p.soldeCertainMinor, 87600, `J+${p.horizon} certain`);
});

test('Hors échéance : J+30 = 876 € (contre-audit du 6/12 toujours conforme)', async () => {
  const { inst } = await executer({
    maintenant: '2026-12-06T06:00:00Z',
    payees: [{ id: 1, order_number: 'SD-0001', jour: '2026-11-01', total: 1000, canal: 'web' }],
  });
  assert.equal(inst.projection.find(p => p.horizon === 30).soldeCertainMinor, 87600);
});
