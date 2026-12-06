import { growthDb, verifier } from './db';

/* Journal d'activité : en ajout seul (déclencheur en base). C'est
   l'explication lisible de chaque décision du système. Une écriture
   ratée est une erreur : on ne continue pas une action non tracée. */

export type EvenementJournal =
  | 'proposed' | 'edited' | 'approved' | 'rejected' | 'scheduled' | 'executed' | 'failed'
  | 'rolled_back' | 'measured' | 'decided' | 'expired' | 'blocked_by_guard'
  | 'settings_changed' | 'engine_changed' | 'policy_activated' | 'policy_suspended'
  | 'budget_changed' | 'kill_switch_changed' | 'breaker_triggered' | 'breaker_reset' | 'job_failed';

/** 'system', 'agent', 'admin:<id>', 'policy:<id>' ou 'job:<code>'. */
export type Acteur = string;

export async function journaliser(e: {
  boutique: string;
  event: EvenementJournal;
  actor: Acteur;
  action_id?: string | null;
  details?: Record<string, unknown>;
}): Promise<void> {
  verifier(await growthDb().from('action_events').insert({
    boutique_id: e.boutique,
    action_id: e.action_id ?? null,
    actor: e.actor,
    event: e.event,
    details: e.details ?? {},
  }), 'journal');
}
