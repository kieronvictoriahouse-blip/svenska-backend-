const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./charger-ts.cjs');

/* orc.sante_infra : contrôles purs (aucune base, aucun réseau). */

const { controlesInfra, aRefermer } = chargerTs('src/lib/growth/jobs/infra.ts', {
  '../db': { growthDb: () => ({}), verifier: (x) => x },
  '../config': { lireReglages: async () => ({}), nombre: (r, k, d) => (Number.isFinite(Number(r[k])) ? Number(r[k]) : d) },
  '../etat-garde': { chargerEtatGarde: async () => ({ moteurs: [] }) },
  '../sources': { ouvrirAlerte: async () => 'a', resoudreAlerte: async () => {} },
});

const MAINTENANT = new Date('2026-12-08T06:00:00Z'); // mardi 8/12, 7 h à Paris
const sain = {
  exposees_sans_rls: [], taille_mo: 58, sauvegarde_ok_le: '2026-12-08T02:00:10Z', sauvegarde_echec_le: null,
};
const ko = (controles) => controles.filter(c => c.ko).map(c => c.cle);

test('tout va bien : aucune alerte', () => {
  const jobs = [{ code: 'pie.scores', engine: 'PIE', cadence: 'daily', last_run_at: '2026-12-08T05:30:00Z', last_status: 'ok' }];
  assert.deepEqual(ko(controlesInfra(sain, jobs, new Set(['PIE']), {}, MAINTENANT)), []);
});

test('table exposée, base presque pleine, sauvegarde absente ou en échec', () => {
  assert.deepEqual(ko(controlesInfra({ ...sain, exposees_sans_rls: ['public.x'] }, [], new Set(), {}, MAINTENANT)), ['infra.rls']);
  assert.deepEqual(ko(controlesInfra({ ...sain, taille_mo: 410 }, [], new Set(), {}, MAINTENANT)), ['infra.taille_db']);
  assert.deepEqual(ko(controlesInfra({ ...sain, taille_mo: 410 }, [], new Set(), { 'infra.db_plafond_mo': 8000 }, MAINTENANT)), [], 'plafond relevé (offre payante)');
  assert.deepEqual(ko(controlesInfra({ ...sain, sauvegarde_ok_le: '2026-12-07T02:00:00Z' }, [], new Set(), {}, MAINTENANT)), ['infra.sauvegarde'], '28 h');
  assert.deepEqual(ko(controlesInfra({ ...sain, sauvegarde_ok_le: null }, [], new Set(), {}, MAINTENANT)), ['infra.sauvegarde']);
  const echec = controlesInfra({ ...sain, sauvegarde_echec_le: '2026-12-08T02:30:00Z' }, [], new Set(), {}, MAINTENANT);
  assert.deepEqual(ko(echec), ['infra.sauvegarde']);
  assert.match(echec.find(c => c.cle === 'infra.sauvegarde').message, /a échoué/);
  assert.deepEqual(ko(controlesInfra({ ...sain, sauvegarde_echec_le: '2026-12-07T02:30:00Z' }, [], new Set(), {}, MAINTENANT)), [], 'échec ancien, réussite depuis');
});

test('tâches : erreur, retard au-delà de 26 h ; moteur coupé ignoré ; tâche partielle pas en retard', () => {
  const jobs = [
    { code: 'a.erreur', engine: 'PIE', cadence: 'daily', last_run_at: '2026-12-08T05:30:00Z', last_status: 'erreur' },
    { code: 'a.hier', engine: 'PIE', cadence: 'daily', last_run_at: '2026-12-07T05:30:00Z', last_status: 'ok' },
    { code: 'a.avant_hier', engine: 'PIE', cadence: 'daily', last_run_at: '2026-12-06T05:30:00Z', last_status: 'ok' },
    { code: 'a.jamais', engine: 'PIE', cadence: 'daily', last_run_at: null, last_status: null },
    { code: 'a.hebdo', engine: 'PIE', cadence: 'weekly:1', last_run_at: '2026-12-07T05:30:00Z', last_status: 'ok' },
    { code: 'a.partielle', engine: 'PIE', cadence: 'daily', last_run_at: '2026-12-08T05:30:00Z', last_status: 'partiel', cursor: { page: 3 } },
    { code: 'b.coupe', engine: 'XXX', cadence: 'daily', last_run_at: null, last_status: 'erreur' },
  ];
  assert.deepEqual(ko(controlesInfra(sain, jobs, new Set(['PIE']), {}, MAINTENANT)).sort(), [
    'infra.job_erreur:a.erreur', 'infra.job_retard:a.avant_hier', 'infra.job_retard:a.jamais',
  ]);
});

test('tâche jamais jouée : pas de retard le jour de sa création, retard au-delà de 26 h', () => {
  const jobs = [
    { code: 'n.du_jour', engine: 'PIE', cadence: 'daily', last_run_at: null, last_status: null, created_at: '2026-12-07T13:00:00Z' },
    { code: 'n.ancienne', engine: 'PIE', cadence: 'daily', last_run_at: null, last_status: null, created_at: '2026-12-05T13:00:00Z' },
  ];
  assert.deepEqual(ko(controlesInfra(sain, jobs, new Set(['PIE']), {}, MAINTENANT)), ['infra.job_retard:n.ancienne']);
});

test('alertes de tâches devenues sans objet : refermées, les autres laissées', () => {
  const controlees = new Set(['infra.job_erreur:a.vivante', 'infra.job_retard:a.vivante', 'infra.rls']);
  const ouvertes = [
    { dedupe_key: 'infra.job_erreur:a.vivante' },
    { dedupe_key: 'infra.job_retard:a.coupee' },
    { dedupe_key: 'infra.job_erreur:a.coupee' },
    { dedupe_key: 'infra.job_erreur:a.coupee' },
    { dedupe_key: 'infra.jobX:autre' },
  ];
  assert.deepEqual(aRefermer(ouvertes, controlees).sort(), ['infra.job_erreur:a.coupee', 'infra.job_retard:a.coupee']);
});
