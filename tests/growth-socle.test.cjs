const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./growth/charger-ts.cjs');

const { peutExecuter, politiqueApplicable } = chargerTs('src/lib/growth/garde.ts');
const { scorePriorite } = chargerTs('src/lib/growth/score.ts');
const { transitionPermise, erreursAction } = chargerTs('src/lib/growth/etats.ts');
const { tacheDue, derniereOccurrence, jourParis } = chargerTs('src/lib/growth/cadence.ts');

const MAINTENANT = new Date('2027-01-20T09:00:00Z'); // mercredi

function etat(sur = {}) {
  return {
    modeGlobal: 'production',
    arrets: [{ scope: 'global', active: false }],
    disjoncteurs: [],
    moteurs: [{ code: 'SEO', level: 3, max_level: 4, enabled: true, simulation: false }],
    politiques: [{
      id: 'P01', code: 'seo.meta_description.fiche', engine: 'SEO', action_type: 'seo.meta_description',
      level_required: 3, constraints: {}, max_per_day: 2, max_per_week: 5, active: true,
      approved_by: 'admin', approved_at: '2027-01-01T00:00:00Z',
      valid_from: '2027-01-01T00:00:00Z', valid_until: '2027-07-01T00:00:00Z',
    }],
    budgets: [{ id: 'ia.mensuel', cap_eur: 0, consumed_eur: 0, committed_eur: 0, hard_stop: true }],
    sources: [{ source: 'gsc', configured: true, last_success_at: '2027-01-19T06:00:00Z', freshness_days: 3 }],
    executionsParPolitique: {},
    ...sur,
  };
}
const demande = (sur = {}) => ({
  engine: 'SEO', action_type: 'seo.meta_description', risk: 'R1', reversible: true,
  estimated_cost_eur: 0, requires_sources: ['gsc'], validee_par_humain: false, ...sur,
});

test('garde-fou : une politique active au bon niveau autorise, en production si rien ne simule', () => {
  const v = peutExecuter(etat(), demande(), MAINTENANT);
  assert.deepEqual(v, { ok: true, mode: 'production', politique: 'P01' });
});

test('garde-fou : la simulation du moteur ou du mode global l’emporte', () => {
  assert.equal(peutExecuter(etat({ modeGlobal: 'simulation' }), demande(), MAINTENANT).mode, 'simulation');
  const moteurs = [{ code: 'SEO', level: 3, max_level: 4, enabled: true, simulation: true }];
  assert.equal(peutExecuter(etat({ moteurs }), demande(), MAINTENANT).mode, 'simulation');
});

test('garde-fou : chaque motif de refus', () => {
  const cas = [
    [etat({ arrets: [{ scope: 'global', active: true }] }), demande(), 'arret_general'],
    [etat({ arrets: [{ scope: 'engine:SEO', active: true }] }), demande(), 'arret_moteur'],
    [etat({ arrets: [{ scope: 'action_type:seo.meta_description', active: true }] }), demande(), 'arret_type'],
    [etat({ disjoncteurs: [{ code: 'clics', scope: 'engine:SEO', state: 'déclenché' }] }), demande(), 'disjoncteur'],
    [etat({ moteurs: [] }), demande(), 'moteur_inconnu'],
    [etat({ moteurs: [{ code: 'SEO', level: 3, max_level: 4, enabled: false, simulation: false }] }), demande(), 'moteur_inactif'],
    [etat({ moteurs: [{ code: 'SEO', level: 1, max_level: 4, enabled: true, simulation: false }] }), demande({ validee_par_humain: true }), 'niveau_insuffisant'],
    [etat({ moteurs: [{ code: 'SEO', level: 2, max_level: 4, enabled: true, simulation: false }] }), demande(), 'niveau_insuffisant'],
    [etat(), demande({ risk: 'R3' }), 'risque_r3'],
    [etat({ politiques: [] }), demande(), 'aucune_politique'],
    [etat(), demande({ reversible: false }), 'non_reversible'],
    [etat({ executionsParPolitique: { P01: { jour: 2, semaine: 2 } } }), demande(), 'quota_jour'],
    [etat({ executionsParPolitique: { P01: { jour: 0, semaine: 5 } } }), demande(), 'quota_semaine'],
    [etat(), demande({ estimated_cost_eur: 1 }), 'budget_absent'],
    [etat(), demande({ estimated_cost_eur: 1, budget_id: 'ia.mensuel' }), 'budget_insuffisant'],
    [etat({ sources: [] }), demande(), 'source_absente'],
    [etat({ sources: [{ source: 'gsc', configured: true, last_success_at: '2027-01-10T06:00:00Z', freshness_days: 3 }] }), demande(), 'source_perimee'],
  ];
  for (const [e, d, motif] of cas) {
    const v = peutExecuter(e, d, MAINTENANT);
    assert.equal(v.ok, false, motif);
    assert.equal(v.motif, motif);
  }
});

test('garde-fou : une politique expirée, non approuvée ou future ne couvre rien', () => {
  const base = etat().politiques[0];
  assert.equal(politiqueApplicable([{ ...base, valid_until: '2027-01-19T00:00:00Z' }], 'SEO', 'seo.meta_description', MAINTENANT), null);
  assert.equal(politiqueApplicable([{ ...base, approved_by: null }], 'SEO', 'seo.meta_description', MAINTENANT), null);
  assert.equal(politiqueApplicable([{ ...base, valid_from: '2027-02-01T00:00:00Z' }], 'SEO', 'seo.meta_description', MAINTENANT), null);
  const v = peutExecuter(etat({ politiques: [{ ...base, valid_until: '2027-01-19T00:00:00Z' }] }), demande(), MAINTENANT);
  assert.equal(v.motif, 'politique_expiree');
});

test('garde-fou : validation humaine, envoi unitaire et budget suffisant', () => {
  // Validée à la main : pas besoin de politique, niveau 2 suffit.
  const n2 = etat({ moteurs: [{ code: 'SEO', level: 2, max_level: 4, enabled: true, simulation: false }], politiques: [] });
  assert.equal(peutExecuter(n2, demande({ validee_par_humain: true }), MAINTENANT).ok, true);
  // R3 validé à la main : permis.
  assert.equal(peutExecuter(etat(), demande({ risk: 'R3', validee_par_humain: true }), MAINTENANT).ok, true);
  // Envoi non réversible nommé par la politique.
  const pol = { ...etat().politiques[0], constraints: { envoi_unitaire_non_reversible: true } };
  assert.equal(peutExecuter(etat({ politiques: [pol] }), demande({ reversible: false }), MAINTENANT).ok, true);
  // Budget approuvé avec un reste suffisant.
  const budgets = [{ id: 'ia.mensuel', cap_eur: 15, consumed_eur: 10, committed_eur: 2, hard_stop: true }];
  assert.equal(peutExecuter(etat({ budgets }), demande({ estimated_cost_eur: 3, budget_id: 'ia.mensuel' }), MAINTENANT).ok, true);
  assert.equal(peutExecuter(etat({ budgets }), demande({ estimated_cost_eur: 3.01, budget_id: 'ia.mensuel' }), MAINTENANT).motif, 'budget_insuffisant');
});

test('score de priorité : valeur × confiance × qualité × risque ÷ max(coût, plancher)', () => {
  assert.equal(scorePriorite({ value_90d_eur: 100, cost_eur: 0, confidence: 0.5, data_quality: 0.8, risk: 'R1' }), 7.2);
  assert.equal(scorePriorite({ value_90d_eur: 100, cost_eur: 20, confidence: 1, data_quality: 1, risk: 'R0' }), 5);
  assert.equal(scorePriorite({ value_90d_eur: -50, confidence: 1, data_quality: 1, risk: 'R0' }), 0);
  assert.equal(scorePriorite({ value_90d_eur: 100, confidence: 3, data_quality: 1, risk: 'R0' }), 20);
});

test('cycle de vie des actions', () => {
  assert.ok(transitionPermise('proposed', 'approved'));
  assert.ok(transitionPermise('executing', 'done'));
  assert.ok(!transitionPermise('proposed', 'done'));
  assert.ok(!transitionPermise('closed', 'executing'));
  assert.ok(!transitionPermise('rejected', 'approved'));
});

test('registre : une action incomplète est refusée', () => {
  const complete = {
    engine: 'SEO', action_type: 'seo.meta_description', title: 't', rationale: 'r', objective: 'o',
    expected_result: 'e', estimated_cost_eur: 0, risk: 'R1', confidence: 0.6, reversible: true, payload: {},
  };
  assert.deepEqual(erreursAction(complete), []);
  assert.deepEqual(erreursAction({ ...complete, rationale: ' ', risk: 'R9', confidence: 2 }), ['rationale', 'risk', 'confidence']);
});

test('réglages du back-office : rien de sensible sans motif écrit', () => {
  const { erreursReglage } = chargerTs('src/lib/growth/reglages.ts');
  const ok = d => assert.deepEqual(erreursReglage(d, MAINTENANT), [], JSON.stringify(d));
  const ko = (d, champs) => assert.deepEqual(erreursReglage(d, MAINTENANT), champs, JSON.stringify(d));

  ok({ type: 'moteur', code: 'SEO', level: 2 });
  ko({ type: 'moteur', code: 'SEO', level: 3 }, ['motif']);
  ko({ type: 'moteur', code: 'SEO', simulation: false }, ['motif']);
  ok({ type: 'moteur', code: 'SEO', simulation: false, motif: 'pilote validé' });
  ko({ type: 'moteur', code: 'seo', level: 5 }, ['code', 'level']);
  ko({ type: 'moteur', code: 'SEO' }, ['rien_a_changer']);

  ok({ type: 'arret', scope: 'global', active: false });
  ko({ type: 'arret', scope: 'global', active: true }, ['motif']);
  ko({ type: 'arret', scope: 'moteur:SEO', active: true, motif: 'test' }, ['scope']);

  ko({ type: 'politique', id: 'P01', active: true, motif: 'ok ok' }, ['valid_until']);
  ko({ type: 'politique', id: 'P01', active: true, valid_until: '2028-06-01T00:00:00Z', motif: 'trop loin' }, ['valid_until']);
  ok({ type: 'politique', id: 'P01', active: true, valid_until: '2027-04-20T00:00:00Z', motif: 'pilote validé' });
  ok({ type: 'politique', id: 'P01', active: false });
  ko({ type: 'politique', id: 'P1', active: false, max_per_day: -1 }, ['id', 'max_per_day']);

  ok({ type: 'budget', id: 'ia.mensuel', cap_eur: 0 });
  ko({ type: 'budget', id: 'ia.mensuel', cap_eur: 15 }, ['motif']);
  ok({ type: 'budget', id: 'ia.mensuel', cap_eur: 15, motif: 'accord du propriétaire' });
  ko({ type: 'budget', id: 'ia.mensuel', cap_eur: 1.234, motif: 'centimes' }, ['cap_eur']);
  for (const cap of [19.99, 0.29, 1.1, 4.35, 1234.56]) ok({ type: 'budget', id: 'ia.mensuel', cap_eur: cap, motif: 'au centime' });

  ok({ type: 'reglage', key: 'file.max_validations_semaine', value: 8 });
  ko({ type: 'reglage', key: 'Clé invalide' }, ['key', 'value']);
  ko({ type: 'disjoncteur', code: 'clics' }, ['motif']);
  ko({ type: 'inconnu' }, ['type']);
});

test('cadence : rattrapage des passages manqués, au calendrier de Paris', () => {
  assert.equal(jourParis(new Date('2027-01-19T23:30:00Z')), '2027-01-20'); // minuit passé à Paris
  assert.equal(derniereOccurrence('weekly:1', MAINTENANT), '2027-01-18');
  assert.equal(derniereOccurrence('monthly:25', MAINTENANT), '2026-12-25');
  assert.ok(tacheDue('daily', null, MAINTENANT));
  assert.ok(!tacheDue('daily', '2027-01-20T05:30:00Z', MAINTENANT));
  assert.ok(tacheDue('daily', '2027-01-19T05:30:00Z', MAINTENANT));
  // Hebdomadaire du lundi manquée lundi : rattrapée mercredi.
  assert.ok(tacheDue('weekly:1', '2027-01-11T05:30:00Z', MAINTENANT));
  assert.ok(!tacheDue('weekly:1', '2027-01-18T05:30:00Z', MAINTENANT));
  // Une tâche interrompue reprend toujours.
  assert.ok(tacheDue('weekly:1', '2027-01-18T05:30:00Z', MAINTENANT, { page: 3 }));
});
