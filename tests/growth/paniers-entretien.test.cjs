const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./charger-ts.cjs');

/* Tâche orc.paniers_entretien : appelle l'entretien de la mesure des
   paniers, ouvre ou résout l'alerte Growth des heures anormales, et reste
   silencieuse tant que la migration P1 n'est pas appliquée. Doublures
   seulement : ni base, ni réseau. */

// resultat et erreur : réponse de paniers_mesure_entretien_v1 ; purge : réponse de paniers_op_purger_v1 ;
// journal : réponse de la lecture de system_events (refus « plafond » de la voie opérationnelle).
function doublure({ resultat = {}, erreur = null, purge = { data: 0, error: null }, journal = { data: [], error: null } } = {}) {
  const appels = { rpc: [], alertes: [], journal: [], purges: [] };
  const lectureJournal = (table) => {
    const etat = { table, filtres: [] };
    appels.journal.push(etat);
    const c = {
      select: () => c, limit: () => c,
      // Journal de chaque purge (Paniers en cours, 8/12).
      // (une écriture, pas une lecture : retirée de appels.journal)
      insert: (v) => { appels.journal.splice(appels.journal.indexOf(etat), 1); appels.purges.push(v); return Promise.resolve({ data: null, error: null }); },
      eq: (k, v) => { etat.filtres.push(['eq', k, v]); return c; },
      gte: (k, v) => { etat.filtres.push(['gte', k, v]); return c; },
      then: (ok, ko) => Promise.resolve(journal).then(ok, ko),
    };
    return c;
  };
  const chaine = (table) => {
    const etat = { table, op: 'select', filtres: [] };
    const c = {
      select: () => c, eq: (k, v) => { etat.filtres.push([k, v]); return c; }, is: () => c, limit: () => c,
      insert: (v) => { etat.op = 'insert'; etat.valeur = v; return c; },
      update: (v) => { etat.op = 'update'; etat.valeur = v; return c; },
      single: () => c,
      then: (ok, ko) => {
        appels.alertes.push(etat);
        const data = etat.op === 'insert' ? { id: 'alerte-1' } : etat.op === 'select' ? [] : null;
        return Promise.resolve({ data, error: null }).then(ok, ko);
      },
    };
    return c;
  };
  const supabaseAdmin = {
    rpc: async (nom, args) => {
      appels.rpc.push({ nom, args });
      if (nom === 'paniers_op_purger_v1') return purge;
      return erreur ? { data: null, error: erreur } : { data: resultat, error: null };
    },
    schema: (s) => { assert.equal(s, 'growth'); return { from: chaine }; },
    from: (t) => { assert.equal(t, 'system_events'); return lectureJournal(t); },
  };
  return { appels, doublures: { '@/lib/supabase': { supabaseAdmin } } };
}

const contexte = { boutique: 'sc', maintenant: new Date('2026-12-07T05:30:00Z'), echeance: Date.now() + 60_000 };

test('entretien : appelle la base une fois et rend ses compteurs', async () => {
  const { appels, doublures } = doublure({ resultat: {
    expires: 3, jours_recalcules: 40, heures_purgees: 0, jours_purges: 0, detail_consentement_purge: 2, heures_anormales: [],
  } });
  const { TACHES_PANIERS } = chargerTs('src/lib/growth/jobs/paniers.ts', doublures);
  const r = await TACHES_PANIERS['orc.paniers_entretien'](contexte);
  assert.deepEqual(appels.rpc.map(a => a.nom), ['paniers_mesure_entretien_v1', 'paniers_op_purger_v1']);
  // Sans PANIERS_OP_MODE, la voie est fermée : tous les paniers en direct sont effacés, toutes boutiques.
  assert.deepEqual(appels.rpc[1].args, { p_boutique: null, p_bases: [] });
  assert.equal(r.statut, 'ok');
  assert.deepEqual(r.compteurs, { expires: 3, jours_recalcules: 40, heures_purgees: 0, jours_purges: 0, detail_consentement_purge: 2,
    heures_anormales: 0, paniers_direct_purges: 0, paniers_direct_refus: 0 });
  // Sans anomalie : l'alerte éventuelle est résolue, aucune n'est créée.
  assert.ok(appels.alertes.some(a => a.op === 'update' && a.filtres.some(([k, v]) => k === 'dedupe_key' && v === 'paniers_mesure_anomalie')));
  assert.ok(!appels.alertes.some(a => a.op === 'insert'));
});

test('entretien : heures anormales de la boutique → alerte Growth, celles d’une autre boutique ignorées', async () => {
  const { appels, doublures } = doublure({ resultat: { heures_anormales: [
    { boutique: 'sc', heure: '2026-12-07T02:00:00Z', demarres: 50, mouvements: 0 },
    { boutique: 'se', heure: '2026-12-07T03:00:00Z', demarres: 80, mouvements: 0 },
  ] } });
  const { TACHES_PANIERS } = chargerTs('src/lib/growth/jobs/paniers.ts', doublures);
  const r = await TACHES_PANIERS['orc.paniers_entretien'](contexte);
  assert.equal(r.compteurs.heures_anormales, 1);
  const cree = appels.alertes.find(a => a.op === 'insert');
  assert.equal(cree.valeur.dedupe_key, 'paniers_mesure_anomalie');
  assert.equal(cree.valeur.severity, 'attention');
  assert.equal(cree.valeur.boutique_id, 'sc');
  assert.match(cree.valeur.message, /1 heure\(s\) anormale/);
});

test('entretien : migration absente → ignoré ; autre erreur → échec visible', async () => {
  const absente = doublure({ erreur: { code: 'PGRST202', message: 'Could not find the function public.paniers_mesure_entretien_v1' } });
  const r = await chargerTs('src/lib/growth/jobs/paniers.ts', absente.doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte);
  assert.equal(r.statut, 'ignoré');
  // Aucune alerte ouverte (seule la résolution de l'alerte des refus, sans effet, peut passer).
  assert.ok(!absente.appels.alertes.some(a => a.op === 'insert'));
  assert.ok(!absente.appels.alertes.some(a => a.filtres.some(([k, v]) => k === 'dedupe_key' && v === 'paniers_mesure_anomalie')));

  const panne = doublure({ erreur: { code: '57014', message: 'canceling statement due to statement timeout' } });
  await assert.rejects(chargerTs('src/lib/growth/jobs/paniers.ts', panne.doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte),
    /Entretien des paniers : canceling statement/);

  // Fonction présente mais table absente à l'intérieur : une panne, pas « non installée ».
  const tableAbsente = doublure({ erreur: { code: '42P01', message: 'relation "public.mesure_paniers_etat" does not exist' } });
  await assert.rejects(chargerTs('src/lib/growth/jobs/paniers.ts', tableAbsente.doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte),
    /Entretien des paniers : relation/);
  const autreFonction = doublure({ erreur: { code: '42883', message: 'function public.paniers_mesure_expirer_v1(text, integer) does not exist' } });
  await assert.rejects(chargerTs('src/lib/growth/jobs/paniers.ts', autreFonction.doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte),
    /Entretien des paniers : function public\.paniers_mesure_expirer_v1/);
  const sansMigration = doublure({ erreur: { code: '42883', message: 'function public.paniers_mesure_entretien_v1() does not exist' } });
  assert.equal((await chargerTs('src/lib/growth/jobs/paniers.ts', sansMigration.doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte)).statut, 'ignoré');
});

test('paniers en direct : bases du mode serveur ; voie non installée ignorée ; P1 absente sans effet ; panne visible', async () => {
  const avant = process.env.PANIERS_OP_MODE;
  try {
    for (const [mode, bases] of [['accord', ['accord']], ['tous', ['accord', 'sans_accord']], [' TOUS ', ['accord', 'sans_accord']], ['oui', []]]) {
      process.env.PANIERS_OP_MODE = mode;
      const { appels, doublures } = doublure({ purge: { data: 4, error: null } });
      const r = await chargerTs('src/lib/growth/jobs/paniers.ts', doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte);
      assert.deepEqual(appels.rpc[1].args.p_bases, bases, mode);
      assert.equal(r.compteurs.paniers_direct_purges, 4);
    }
  } finally {
    if (avant === undefined) delete process.env.PANIERS_OP_MODE; else process.env.PANIERS_OP_MODE = avant;
  }
  const absente = doublure({ purge: { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.paniers_op_purger_v1' } } });
  const r = await chargerTs('src/lib/growth/jobs/paniers.ts', absente.doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte);
  assert.equal(r.statut, 'ok');
  assert.ok(!('paniers_direct_purges' in r.compteurs), 'voie non installée : pas de compteur');
  // P1 absente : la durée des paniers en direct s'applique quand même.
  const p1Absente = doublure({ erreur: { code: 'PGRST202', message: 'Could not find the function public.paniers_mesure_entretien_v1' },
    purge: { data: 2, error: null } });
  const ign = await chargerTs('src/lib/growth/jobs/paniers.ts', p1Absente.doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte);
  assert.equal(ign.statut, 'ignoré');
  assert.equal(ign.compteurs.paniers_direct_purges, 2);
  const panne = doublure({ purge: { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } } });
  await assert.rejects(chargerTs('src/lib/growth/jobs/paniers.ts', panne.doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte),
    /Entretien des paniers en direct : canceling/);
});

test('paniers en direct : refus « plafond » sur 24 h → alerte Growth ; aucun refus → alerte résolue ; journal illisible → rien', async () => {
  const journal = { data: [
    { context: { boutique: 'sc', heure: '2026-12-07T02:00:00Z', refus: 140 } },
    { context: { boutique: 'sc', heure: '2026-12-07T03:00:00Z', refus: 60 } },
    { context: { boutique: 'se', heure: '2026-12-07T03:00:00Z', refus: 500 } },
  ], error: null };
  const { appels, doublures } = doublure({ journal });
  const r = await chargerTs('src/lib/growth/jobs/paniers.ts', doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte);
  assert.equal(r.compteurs.paniers_direct_refus, 200, 'les refus d’une autre boutique ne comptent pas');
  assert.deepEqual(appels.journal[0].filtres, [['eq', 'source', 'paniers-op'], ['gte', 'created_at', '2026-12-06T05:30:00.000Z']]);
  const cree = appels.alertes.find(a => a.op === 'insert' && a.valeur.dedupe_key === 'paniers_op_plafond');
  assert.ok(cree, 'alerte ouverte');
  assert.equal(cree.valeur.severity, 'attention');
  assert.match(cree.valeur.message, /200 envoi\(s\) refusé\(s\)/);

  const calme = doublure();
  const r2 = await chargerTs('src/lib/growth/jobs/paniers.ts', calme.doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte);
  assert.equal(r2.compteurs.paniers_direct_refus, 0);
  assert.ok(calme.appels.alertes.some(a => a.op === 'update' && a.filtres.some(([k, v]) => k === 'dedupe_key' && v === 'paniers_op_plafond')));

  const illisible = doublure({ journal: { data: null, error: { code: '42P01', message: 'relation "public.system_events" does not exist' } } });
  const r3 = await chargerTs('src/lib/growth/jobs/paniers.ts', illisible.doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte);
  assert.equal(r3.statut, 'ok');
  assert.ok(!('paniers_direct_refus' in r3.compteurs));
  assert.ok(!illisible.appels.alertes.some(a => a.valeur?.dedupe_key === 'paniers_op_plafond'));

  // Voie non installée : le journal n'est pas lu.
  const absente = doublure({ purge: { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.paniers_op_purger_v1' } } });
  await chargerTs('src/lib/growth/jobs/paniers.ts', absente.doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte);
  assert.equal(absente.appels.journal.length, 0);
});

test('registre : la tâche est connue de l’orchestrateur', () => {
  const { doublures } = doublure();
  const { TACHES } = chargerTs('src/lib/growth/jobs/index.ts', doublures);
  assert.equal(typeof TACHES['orc.paniers_entretien'], 'function');
});

test('paniers en cours : chaque purge est journalisée dans system_events, sans identifiant ni contenu (fiche du 8/12)', async () => {
  const avant = process.env.PANIERS_OP_MODE;
  try {
    process.env.PANIERS_OP_MODE = 'tous';
    const { appels, doublures } = doublure({ purge: { data: 3, error: null } });
    const r = await chargerTs('src/lib/growth/jobs/paniers.ts', doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte);
    assert.equal(r.compteurs.paniers_direct_purges, 3);
    assert.equal(appels.purges.length, 1);
    const l = appels.purges[0];
    assert.equal(l.source, 'paniers-op-purge');
    assert.equal(l.level, 'info');
    assert.equal(l.resolved, true);
    assert.equal(l.fingerprint, 'paniers-op-purge-2026-12-07');
    assert.deepEqual(l.context, { purges: 3, bases: ['accord', 'sans_accord'], portee: 'toutes les boutiques' });
    assert.ok(!/panier_id|lignes|mouvements|[0-9a-f]{8}-[0-9a-f]{4}-/i.test(JSON.stringify(l)));
    // Purge sans effet : le passage est journalisé quand même (0 effacé).
    const zero = doublure({ purge: { data: 0, error: null } });
    await chargerTs('src/lib/growth/jobs/paniers.ts', zero.doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte);
    assert.equal(zero.appels.purges[0].context.purges, 0);
  } finally {
    if (avant === undefined) delete process.env.PANIERS_OP_MODE; else process.env.PANIERS_OP_MODE = avant;
  }
  // Voie non installée : rien à journaliser ; journal en panne : l'entretien continue.
  const absente = doublure({ purge: { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.paniers_op_purger_v1' } } });
  await chargerTs('src/lib/growth/jobs/paniers.ts', absente.doublures).TACHES_PANIERS['orc.paniers_entretien'](contexte);
  assert.equal(absente.appels.purges.length, 0);
});
