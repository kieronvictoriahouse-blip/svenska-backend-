import type { NouvelleAction, StatutAction } from './types';

/* Cycle de vie d'une action. Toute transition passe par cette table :
   une transition absente est refusée, ce qui empêche par exemple de
   « ré-exécuter » une action close ou de mesurer une action jamais
   exécutée. */
export const TRANSITIONS: Record<StatutAction, StatutAction[]> = {
  proposed:    ['approved', 'rejected', 'expired'],
  approved:    ['scheduled', 'executing', 'rejected', 'expired'],
  scheduled:   ['executing', 'rejected', 'expired'],
  executing:   ['done', 'failed'],
  done:        ['measuring', 'closed', 'rolled_back'],
  measuring:   ['closed', 'rolled_back'],
  closed:      [],
  rejected:    [],
  failed:      [],
  rolled_back: [],
  expired:     [],
};

export const STATUTS_OUVERTS: StatutAction[] = ['proposed', 'approved', 'scheduled', 'executing', 'done', 'measuring'];

export function transitionPermise(de: StatutAction, vers: StatutAction): boolean {
  return (TRANSITIONS[de] || []).includes(vers);
}

/** Contrôle d'une action proposée : les champs du registre sont tous renseignés. */
export function erreursAction(a: NouvelleAction): string[] {
  const e: string[] = [];
  const texte = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  if (!/^[A-Z]{3}$/.test(a.engine || '')) e.push('engine');
  if (!/^[a-z0-9_.]+$/.test(a.action_type || '')) e.push('action_type');
  for (const champ of ['title', 'rationale', 'objective', 'expected_result'] as const) {
    if (!texte(a[champ])) e.push(champ);
  }
  if (!['R0', 'R1', 'R2', 'R3'].includes(a.risk)) e.push('risk');
  if (!(Number.isFinite(a.estimated_cost_eur) && a.estimated_cost_eur >= 0)) e.push('estimated_cost_eur');
  if (!(Number.isFinite(a.confidence) && a.confidence >= 0 && a.confidence <= 1)) e.push('confidence');
  if (typeof a.reversible !== 'boolean') e.push('reversible');
  if (!a.payload || typeof a.payload !== 'object') e.push('payload');
  if (a.measure_method != null && !['A', 'B', 'C', 'D'].includes(a.measure_method)) e.push('measure_method');
  if (a.measure_window_days != null && !(a.measure_window_days > 0)) e.push('measure_window_days');
  return e;
}
