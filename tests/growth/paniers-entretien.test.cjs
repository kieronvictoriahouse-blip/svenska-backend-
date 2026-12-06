const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./charger-ts.cjs');

/* Tâche orc.paniers_entretien : appelle l'entretien de la mesure des
   paniers, ouvre ou résout l'alerte Growth des heures anormales, et reste
   silencieuse tant que la migration P1 n'est pas appliquée. Doublures
   seulement : ni base, ni réseau. */

function doublure({ resultat = {}, erreur = null } = {}) {
  const appels = { rpc: [], alertes: [] };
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
    rpc: async (nom, args) => { appels.rpc.push({ nom, args }); return erreur ? { data: null, error: erreur } : { data: resultat, error: null }; },
    schema: (s) => { assert.equal(s, 'growth'); return { from: chaine }; },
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
  assert.deepEqual(appels.rpc.map(a => a.nom), ['paniers_mesure_entretien_v1']);
  assert.equal(r.statut, 'ok');
  assert.deepEqual(r.compteurs, { expires: 3, jours_recalcules: 40, heures_purgees: 0, jours_purges: 0, detail_consentement_purge: 2, heures_anormales: 0 });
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
  assert.equal(absente.appels.alertes.length, 0);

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

test('registre : la tâche est connue de l’orchestrateur', () => {
  const { doublures } = doublure();
  const { TACHES } = chargerTs('src/lib/growth/jobs/index.ts', doublures);
  assert.equal(typeof TACHES['orc.paniers_entretien'], 'function');
});
