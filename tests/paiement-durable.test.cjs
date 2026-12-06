const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function fixture(steps = {}, tries = 1) {
  const transitions = [];
  const store = { order_id: 'order-fixture', lease_id: 'lease-fixture', steps, tries, is_test: true, paid_at: new Date().toISOString() };
  const sb = { from(table) {
    assert.equal(table, 'conversion_payment_jobs');
    let update;
    const query = {
      update(data) { update = data; return query; },
      eq(field, value) { assert.equal(store[field], value); return query; },
      gt: () => query,
      select: () => query,
      maybeSingle: async () => {
        transitions.push(structuredClone(update));
        Object.assign(store, update);
        return { data: { order_id: store.order_id } };
      },
    };
    return query;
  } };
  const source = readFileSync(join(__dirname, '../src/lib/conversion/paiement-durable.ts'), 'utf8');
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require: () => ({ supabaseAdmin: sb }) });
  return { suivi: new exports.SuiviPaiement(store), store, transitions };
}

test('PR04 : un effet persisté et son résultat ne sont pas recalculés après reprise', async () => {
  const { suivi, store } = fixture({ fidelite: { etat: 'done', valeur: 23 } });
  assert.equal(await suivi.etape('fidelite', async () => { throw new Error('appel inattendu'); }), 23);
  assert.equal(await suivi.etape('facturation', async () => 12), 12);
  assert.equal(await suivi.terminer(), 'done');
  assert.equal(store.steps.facturation.etat, 'done');
});

test('PR04 : une réponse externe ambiguë reste en revue et les autres effets aboutissent', async () => {
  const { suivi, store } = fixture({ confirmation: { etat: 'sending' } });
  let envois = 0;
  await suivi.etape('confirmation', async () => { envois++; }, { externe: true });
  await suivi.etape('comptabilite', async () => undefined);
  assert.equal(await suivi.terminer(), 'review');
  assert.equal(envois, 0);
  assert.equal(store.steps.confirmation.etat, 'review');
  assert.equal(store.steps.comptabilite.etat, 'done');
});

test('PR04 : un effet réconciliable indisponible est automatiquement replanifié', async () => {
  const { suivi, store, transitions } = fixture();
  await suivi.etape('facturation', async () => { throw new Error('fixture'); });
  assert.equal(await suivi.terminer(), 'queued');
  assert.equal(store.last_reason, 'facturation');
  assert.equal(transitions.length, 1);
});
