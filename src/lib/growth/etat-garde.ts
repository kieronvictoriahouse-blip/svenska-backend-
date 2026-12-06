import { growthDb, verifier } from './db';
import { modeGlobal } from './config';
import type { EtatGarde } from './types';

/* Charge en une fois tout ce que le garde-fou consulte. Les quotas
   comptent les exécutions réelles ET simulées : une politique éprouvée
   en simulation garde le même rythme en production. */
export async function chargerEtatGarde(boutique: string, maintenant: Date = new Date()): Promise<EtatGarde> {
  const db = growthDb();
  const semaine = new Date(maintenant.getTime() - 7 * 86_400_000).toISOString();
  const [arrets, disjoncteurs, moteurs, politiques, budgets, sources, executions] = await Promise.all([
    db.from('kill_switches').select('scope, active, reason').eq('boutique_id', boutique),
    db.from('breakers').select('code, scope, state').eq('boutique_id', boutique),
    db.from('engines').select('code, label, level, max_level, enabled, simulation, paused_reason').eq('boutique_id', boutique),
    db.from('policies').select('*').eq('boutique_id', boutique),
    db.from('budgets').select('id, engine, cap_eur, consumed_eur, committed_eur, hard_stop').eq('boutique_id', boutique),
    db.from('source_status').select('source, configured, last_success_at, freshness_days').eq('boutique_id', boutique),
    db.from('actions').select('policy_id, executed_at').eq('boutique_id', boutique)
      .not('policy_id', 'is', null).gte('executed_at', semaine),
  ]);

  const jour = maintenant.getTime() - 86_400_000;
  const executionsParPolitique: EtatGarde['executionsParPolitique'] = {};
  for (const e of (verifier(executions, 'exécutions') as any[]) || []) {
    const c = (executionsParPolitique[e.policy_id] ||= { jour: 0, semaine: 0 });
    c.semaine += 1;
    if (Date.parse(e.executed_at) >= jour) c.jour += 1;
  }

  const num = (v: any) => Number(v) || 0;
  return {
    modeGlobal: modeGlobal(),
    arrets: (verifier(arrets, 'arrêts') as any[]) || [],
    disjoncteurs: (verifier(disjoncteurs, 'disjoncteurs') as any[]) || [],
    moteurs: (verifier(moteurs, 'moteurs') as any[]) || [],
    politiques: (verifier(politiques, 'politiques') as any[]) || [],
    budgets: ((verifier(budgets, 'budgets') as any[]) || []).map(b => ({
      ...b, cap_eur: num(b.cap_eur), consumed_eur: num(b.consumed_eur), committed_eur: num(b.committed_eur),
    })),
    sources: (verifier(sources, 'sources') as any[]) || [],
    executionsParPolitique,
  };
}
