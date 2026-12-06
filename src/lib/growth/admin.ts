import { growthDb, verifier } from './db';
import { ecrireReglage, lireReglages, modeGlobal } from './config';
import { journaliser } from './journal';
import { erreursReglage, type DemandeReglage } from './reglages';
import { STATUTS_OUVERTS } from './etats';

/* ═══════════════════════════════════════════════════════════════
   BACK-OFFICE CROISSANCE : lectures et changements de gouvernance

   Toutes les écritures passent par appliquerReglage, qui valide la
   demande, écrit, puis journalise avant/après dans le journal en ajout
   seul. Aucune de ces fonctions n'exécute d'action : l'exécution reste
   l'affaire de l'orchestrateur et du garde-fou.
   ═══════════════════════════════════════════════════════════════ */

const maintenantIso = () => new Date().toISOString();

/** Vue d'ensemble pour l'écran principal. */
export async function etatCroissance(boutique: string) {
  const db = growthDb();
  const [moteurs, arrets, disjoncteurs, budgets, politiques, sources, taches, alertes, actions, reglages] = await Promise.all([
    db.from('engines').select('code, label, level, max_level, enabled, simulation, paused_reason, updated_by, updated_at').eq('boutique_id', boutique).order('code'),
    db.from('kill_switches').select('scope, active, reason, activated_by, activated_at').eq('boutique_id', boutique).order('scope'),
    db.from('breakers').select('code, scope, state, triggered_at, reason').eq('boutique_id', boutique).order('code'),
    db.from('budgets').select('id, engine, label, period, cap_eur, consumed_eur, committed_eur, approved_by, approved_at, hard_stop').eq('boutique_id', boutique).order('id'),
    db.from('policies').select('id, code, engine, action_type, level_required, constraints, max_per_day, max_per_week, valid_from, valid_until, approved_by, approved_at, active, version').eq('boutique_id', boutique).order('id'),
    db.from('source_status').select('source, configured, last_success_at, last_error, last_error_at, freshness_days, coverage').eq('boutique_id', boutique).order('source'),
    db.from('jobs').select('code, engine, cadence, enabled, last_run_at, last_status, last_message, last_duration_ms').eq('boutique_id', boutique).order('priority').order('code'),
    db.from('alerts').select('*').eq('boutique_id', boutique).is('resolved_at', null).order('opened_at', { ascending: false }).limit(50),
    db.from('actions').select('status').eq('boutique_id', boutique).in('status', STATUTS_OUVERTS),
    lireReglages(boutique),
  ]);
  const parStatut: Record<string, number> = {};
  for (const a of (verifier(actions, 'actions') as any[]) || []) parStatut[a.status] = (parStatut[a.status] || 0) + 1;
  return {
    mode: modeGlobal(),
    moteurs: verifier(moteurs, 'moteurs') || [],
    arrets: verifier(arrets, 'arrêts') || [],
    disjoncteurs: verifier(disjoncteurs, 'disjoncteurs') || [],
    budgets: verifier(budgets, 'budgets') || [],
    politiques: verifier(politiques, 'politiques') || [],
    sources: verifier(sources, 'sources') || [],
    taches: verifier(taches, 'tâches') || [],
    alertes: verifier(alertes, 'alertes') || [],
    actionsOuvertes: parStatut,
    reglages,
  };
}

export async function listerActions(boutique: string, filtre: { statut?: string; moteur?: string; limite?: number } = {}) {
  let q = growthDb().from('actions')
    .select('id, engine, action_type, target_ref, title, rationale, objective, expected_result, estimated_cost_eur, risk, confidence, reversible, status, policy_id, proposed_by, approved_by, approved_at, executed_at, simulated, created_at')
    .eq('boutique_id', boutique).order('created_at', { ascending: false })
    .limit(Math.min(Math.max(filtre.limite || 100, 1), 500));
  if (filtre.statut === 'ouvertes') q = q.in('status', STATUTS_OUVERTS);
  else if (filtre.statut && /^[a-z_]+$/.test(filtre.statut)) q = q.eq('status', filtre.statut);
  if (filtre.moteur && /^[A-Z]{3}$/.test(filtre.moteur)) q = q.eq('engine', filtre.moteur);
  return (verifier(await q, 'actions') as any[]) || [];
}

export async function lireAction(boutique: string, id: string) {
  const [action, evenements] = await Promise.all([
    growthDb().from('actions').select('*').eq('boutique_id', boutique).eq('id', id).maybeSingle(),
    growthDb().from('action_events').select('at, actor, event, details').eq('boutique_id', boutique).eq('action_id', id).order('at'),
  ]);
  const a = verifier(action, 'action');
  if (!a) return null;
  return { action: a, evenements: verifier(evenements, 'journal') || [] };
}

export async function lireJournal(boutique: string, opts: { avant?: number; limite?: number } = {}) {
  let q = growthDb().from('action_events').select('id, at, actor, event, action_id, details')
    .eq('boutique_id', boutique).order('id', { ascending: false })
    .limit(Math.min(Math.max(opts.limite || 100, 1), 500));
  if (opts.avant && Number.isInteger(opts.avant)) q = q.lt('id', opts.avant);
  return (verifier(await q, 'journal') as any[]) || [];
}

export class ReglageInvalide extends Error {
  constructor(public champs: string[]) { super('Réglage invalide : ' + champs.join(', ')); }
}

/** Valide, écrit, journalise. `admin` identifie la personne connectée. */
export async function appliquerReglage(boutique: string, admin: string, d: DemandeReglage): Promise<void> {
  const erreurs = erreursReglage(d);
  if (erreurs.length) throw new ReglageInvalide(erreurs);
  const acteur = `admin:${admin}`;
  const db = growthDb();
  const motif = ('motif' in d && d.motif?.trim()) || null;

  switch (d.type) {
    case 'moteur': {
      const avant = verifier(await db.from('engines').select('level, max_level, enabled, simulation')
        .eq('boutique_id', boutique).eq('code', d.code).maybeSingle(), 'moteur') as any;
      if (!avant) throw new ReglageInvalide(['code']);
      if (d.level !== undefined && d.level > avant.max_level) throw new ReglageInvalide(['level']);
      const champs: Record<string, unknown> = { updated_by: admin, updated_at: maintenantIso() };
      if (d.level !== undefined) champs.level = d.level;
      if (d.enabled !== undefined) { champs.enabled = d.enabled; champs.paused_reason = d.enabled ? null : motif; }
      if (d.simulation !== undefined) champs.simulation = d.simulation;
      verifier(await db.from('engines').update(champs).eq('boutique_id', boutique).eq('code', d.code), 'moteur');
      await journaliser({ boutique, event: 'engine_changed', actor: acteur, details: { moteur: d.code, avant, apres: champs, motif } });
      return;
    }
    case 'arret': {
      verifier(await db.from('kill_switches').upsert({
        boutique_id: boutique, scope: d.scope, active: d.active,
        reason: d.active ? motif : null,
        activated_by: d.active ? admin : null, activated_at: d.active ? maintenantIso() : null,
        updated_at: maintenantIso(),
      }, { onConflict: 'boutique_id,scope' }), 'arrêt');
      await journaliser({ boutique, event: 'kill_switch_changed', actor: acteur, details: { scope: d.scope, active: d.active, motif } });
      return;
    }
    case 'politique': {
      const avant = verifier(await db.from('policies').select('active, valid_until, max_per_day, max_per_week, version')
        .eq('boutique_id', boutique).eq('id', d.id).maybeSingle(), 'politique') as any;
      if (!avant) throw new ReglageInvalide(['id']);
      const champs: Record<string, unknown> = { active: d.active, updated_at: maintenantIso() };
      if (d.max_per_day !== undefined) champs.max_per_day = d.max_per_day;
      if (d.max_per_week !== undefined) champs.max_per_week = d.max_per_week;
      if (d.active) {
        // Toute activation est une nouvelle approbation, datée et versionnée.
        Object.assign(champs, {
          approved_by: admin, approved_at: maintenantIso(), valid_from: maintenantIso(),
          valid_until: new Date(Date.parse(d.valid_until!)).toISOString(), version: (avant.version || 1) + 1,
        });
      }
      verifier(await db.from('policies').update(champs).eq('boutique_id', boutique).eq('id', d.id), 'politique');
      await journaliser({
        boutique, event: d.active ? 'policy_activated' : 'policy_suspended', actor: acteur,
        details: { politique: d.id, avant, apres: champs, motif },
      });
      return;
    }
    case 'budget': {
      const avant = verifier(await db.from('budgets').select('cap_eur, approved_by')
        .eq('boutique_id', boutique).eq('id', d.id).maybeSingle(), 'budget') as any;
      if (!avant) throw new ReglageInvalide(['id']);
      const champs = d.cap_eur > 0
        ? { cap_eur: d.cap_eur, approved_by: admin, approved_at: maintenantIso(), updated_at: maintenantIso() }
        : { cap_eur: 0, approved_by: null, approved_at: null, updated_at: maintenantIso() };
      verifier(await db.from('budgets').update(champs).eq('boutique_id', boutique).eq('id', d.id), 'budget');
      await journaliser({ boutique, event: 'budget_changed', actor: acteur, details: { budget: d.id, avant: Number(avant.cap_eur), apres: d.cap_eur, motif } });
      return;
    }
    case 'reglage': {
      await ecrireReglage(boutique, d.key, d.value, acteur, motif ?? undefined);
      return;
    }
    case 'disjoncteur': {
      const maj = verifier(await db.from('breakers').update({ state: 'armé', reset_by: admin, reset_at: maintenantIso() })
        .eq('boutique_id', boutique).eq('code', d.code).select('code'), 'disjoncteur') as any[];
      if (!maj?.length) throw new ReglageInvalide(['code']);
      await journaliser({ boutique, event: 'breaker_reset', actor: acteur, details: { disjoncteur: d.code, motif } });
      return;
    }
  }
}
