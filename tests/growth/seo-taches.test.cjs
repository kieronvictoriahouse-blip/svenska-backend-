const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./charger-ts.cjs');

/* seo.detecteurs et shp.diagnostics : sources trop anciennes ignorées,
   propositions passées à la file. Doublures : ni base ni réseau. */

function charger(etat) {
  const proposees = [];
  const donnees = {
    ajouterJours: (j, n) => new Date(Date.parse(j + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10),
    dernierJour: async (_b, table) => etat.dernier[table] ?? null,
    chargerGsc: async () => etat.gsc,
    chargerInspections: async () => [],
    chargerGa4: async () => [{ channel_group: 'Organic Search', sessions: 100, purchase_revenue: 50 }],
    chargerProduitsSeo: async () => [],
    chargerMerchant: async () => etat.merchant,
    chargerPerf: async () => [],
    chargerContribution: async () => etat.contribution ?? { lignes: 0, recette_minor: 0, contribution_minor: 0 },
    chargerMieOuvertes: async () => new Map(),
    termesMarque: () => ['swedish cravings'],
  };
  const { TACHES_SEO } = chargerTs('src/lib/growth/jobs/seo.ts', {
    '../config': { lireReglages: async () => ({}) },
    '../file': { proposerOpportunite: async (_b, o) => { proposees.push(o); return 'id'; } },
    '../moteurs/seo/donnees': donnees,
  });
  return { TACHES_SEO, proposees };
}

const ctx = { boutique: 'sc', maintenant: new Date('2026-12-07T05:30:00Z'), echeance: Date.now() + 60_000, cursor: null, simulation: true };

test('Search Console trop ancienne ou vide : tâche ignorée, rien proposé', async () => {
  for (const au of [null, '2026-11-25']) {
    const { TACHES_SEO, proposees } = charger({ dernier: { gsc_daily: au }, gsc: [], merchant: { jour: null, produits: [] } });
    const r = await TACHES_SEO['seo.detecteurs'](ctx);
    assert.equal(r.statut, 'ignoré');
    assert.match(r.message, /trop ancienne/);
    assert.equal(proposees.length, 0);
  }
});

test('Search Console fraîche : fenêtre de 28 jours, propositions passées à la file', async () => {
  const gsc = [{ page: 'https://www.example.com/p', query: 'bonbon', clicks: 0, impressions: 400, position: 2 }];
  const { TACHES_SEO, proposees } = charger({ dernier: { gsc_daily: '2026-12-05' }, gsc, merchant: { jour: null, produits: [] } });
  const r = await TACHES_SEO['seo.detecteurs'](ctx);
  assert.equal(r.statut, 'ok');
  assert.equal(r.message, 'Search Console du 2026-11-08 au 2026-12-05');
  assert.equal(r.compteurs.opportunites, 1);
  assert.equal(proposees[0].type, 'seo.snippet_ctr');
  assert.equal(proposees[0].signals.valeur.statut, 'manquante', 'aucune vente web réalisée chez Supply : contribution inconnue');
  assert.equal(r.compteurs.lignes_supply, 0);
  assert.equal(r.compteurs.valeur_connue, 0);
  assert.equal(r.compteurs.collisions_prefixe, 0);
});

test('contribution Supply suffisante : valeur estimée sur le taux réel', async () => {
  const gsc = [{ page: 'https://www.example.com/p', query: 'bonbon', clicks: 0, impressions: 400, position: 2 }];
  const { TACHES_SEO, proposees } = charger({ dernier: { gsc_daily: '2026-12-05' }, gsc, merchant: { jour: null, produits: [] },
    contribution: { lignes: 50, recette_minor: 20000, contribution_minor: 5000 } });
  const r = await TACHES_SEO['seo.detecteurs'](ctx);
  assert.equal(r.compteurs.valeur_connue, 1);
  assert.equal(proposees[0].signals.valeur.statut, 'estimée');
  assert.equal(proposees[0].signals.valeur.taux_contribution, 0.25);
});

test('Merchant : instantané trop ancien ignoré ; instantané du jour diagnostiqué', async () => {
  let t = charger({ dernier: {}, gsc: [], merchant: { jour: '2026-12-01', produits: [] } });
  assert.equal((await t.TACHES_SEO['shp.diagnostics'](ctx)).statut, 'ignoré');
  t = charger({
    dernier: { merchant_perf_daily: '2026-12-05' }, gsc: [],
    merchant: { jour: '2026-12-07', produits: [{ offer_id: 'x1', title: 'X', price: null, availability: 'IN_STOCK', status_free_listings: 'disapproved', status_shopping_ads: 'disapproved',
      issues: [{ code: 'item_missing_required_attribute', severity: 'DISAPPROVED', reportingContext: 'FREE_LISTINGS', attribute: 'price' }] }] },
  });
  const r = await t.TACHES_SEO['shp.diagnostics'](ctx);
  assert.equal(r.statut, 'ok');
  assert.equal(r.message, 'Merchant du 2026-12-07, performances du 2026-11-08 au 2026-12-05');
  assert.deepEqual(t.proposees.map(o => o.dedupe_key), ['shp.refus:item_missing_required_attribute:price']);
});

test('registre : les deux tâches sont inscrites à l’orchestrateur', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../src/lib/growth/jobs/index.ts'), 'utf8');
  assert.match(src, /import \{ TACHES_SEO \} from '\.\/seo'/);
  assert.match(src, /\.\.\.TACHES_SEO,/);
});
