import { growthDb, verifier } from './db';
import { journaliser } from './journal';

/* Mode global : une action réelle (garde.ts) exige GROWTH_MODE=production
   dans l'environnement ET un moteur sorti de simulation. Par défaut, toute
   action est simulée. Les tâches de calcul, elles, suivent le seul réglage
   de leur moteur (orchestrateur.ts, simulationDeTache). */
export function modeGlobal(): 'simulation' | 'production' {
  return process.env.GROWTH_MODE === 'production' ? 'production' : 'simulation';
}

/** Valeur courante de chaque réglage (version la plus haute par clé). */
export async function lireReglages(boutique: string): Promise<Record<string, any>> {
  const lignes = verifier(await growthDb().from('settings')
    .select('key, value, version').eq('boutique_id', boutique)
    .order('key').order('version', { ascending: false }), 'réglages') as any[];
  const out: Record<string, any> = {};
  for (const l of lignes || []) if (!(l.key in out)) out[l.key] = l.value;
  return out;
}

export async function ecrireReglage(boutique: string, key: string, value: unknown, par: string, comment?: string): Promise<number> {
  if (!/^[a-z0-9_.]+$/.test(key)) throw new Error('Clé de réglage invalide');
  const derniere = verifier(await growthDb().from('settings')
    .select('version, value').eq('boutique_id', boutique).eq('key', key)
    .order('version', { ascending: false }).limit(1), 'réglage') as any[];
  const version = (derniere?.[0]?.version || 0) + 1;
  verifier(await growthDb().from('settings').insert({
    boutique_id: boutique, key, value, version, updated_by: par, comment: comment ?? null,
  }), 'réglage');
  await journaliser({
    boutique, event: 'settings_changed', actor: par,
    details: { key, version, avant: derniere?.[0]?.value ?? null, apres: value },
  });
  return version;
}

/** Lecture d'un nombre dans les réglages, avec repli. */
export function nombre(reglages: Record<string, any>, key: string, repli: number): number {
  const v = Number(reglages[key]);
  return Number.isFinite(v) ? v : repli;
}
