const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./charger-ts.cjs');

/* Orchestrateur : une tâche de calcul suit le seul réglage de son moteur ;
   le mode global (GROWTH_MODE) ne verrouille que les actions (garde.ts).
   Base simulée en mémoire, aucune connexion. */

function charger({ moteurs, jobs, modeGlobal = 'simulation' }) {
  const mises = [];
  const requete = (table) => {
    const q = {
      _maj: null,
      select() { return q; }, eq() { return q; }, order() { return q; },
      update(v) { q._maj = v; return q; },
      then(ok, ko) {
        if (q._maj) { mises.push({ table, ...q._maj }); return Promise.resolve({ data: null, error: null }).then(ok, ko); }
        return Promise.resolve({ data: table === 'jobs' ? jobs : [], error: null }).then(ok, ko);
      },
    };
    return q;
  };
  const doublures = {
    './db': {
      growthDb: () => ({ from: requete, rpc: async () => ({ data: true, error: null }) }),
      verifier: (r) => { if (r.error) throw r.error; return r.data; },
    },
    './config': { lireReglages: async () => ({}), modeGlobal: () => modeGlobal, nombre: (_r, _k, d) => d },
    './etat-garde': { chargerEtatGarde: async () => ({ moteurs, arrets: [], sources: [] }) },
    './garde': { sourceFraiche: () => 'ok' },
    './journal': { journaliser: async () => {} },
    './jobs': { TACHES: {} },
    '@/lib/system-events': { logSystemEvent: async () => {} },
  };
  return { orc: chargerTs('src/lib/growth/orchestrateur.ts', doublures), mises };
}

const job = (code, engine) => ({ code, engine, cadence: 'daily', last_run_at: null, cursor: null, requires_sources: [], enabled: true });

test('mode global en simulation : la tâche suit son moteur', async () => {
  const vus = {};
  const espion = (code) => async (ctx) => { vus[code] = ctx.simulation; return { statut: 'ok' }; };
  const { orc } = charger({
    moteurs: [
      { code: 'SUP', enabled: true, simulation: false },
      { code: 'PIE', enabled: true, simulation: true },
      { code: 'MIE', enabled: true, simulation: null },
      { code: 'RET', enabled: false, simulation: false },
    ],
    jobs: [job('supply.a', 'SUP'), job('pie.b', 'PIE'), job('mie.c', 'MIE'), job('ret.d', 'RET')],
  });
  const bilan = await orc.passage('sc', { taches: { 'supply.a': espion('supply.a'), 'pie.b': espion('pie.b'), 'mie.c': espion('mie.c'), 'ret.d': espion('ret.d') } });
  assert.equal(bilan.mode, 'simulation', 'le mode global reste affiché tel quel');
  assert.deepEqual(vus, { 'supply.a': false, 'pie.b': true, 'mie.c': true }, 'moteur hors simulation : calcul écrit ; en simulation ou non réglé : rien écrit ; moteur coupé : rien ne tourne');
});

test('simulationDeTache : seul « false » sort de simulation', () => {
  const { orc } = charger({ moteurs: [], jobs: [] });
  assert.equal(orc.simulationDeTache({ simulation: false }), false);
  assert.equal(orc.simulationDeTache({ simulation: true }), true);
  assert.equal(orc.simulationDeTache({ simulation: null }), true);
  assert.equal(orc.simulationDeTache({}), true);
});

test('le garde-fou des actions garde le double verrou', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '../../src/lib/growth/garde.ts'), 'utf8');
  assert.match(src, /etat\.modeGlobal === 'production' && !moteur\.simulation \? 'production' : 'simulation'/);
});
