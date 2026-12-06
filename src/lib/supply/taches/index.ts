import type { ContexteTache, ResultatTache, Tache } from '@/lib/growth/types';
import { TACHES_SUPPLY } from '../interfaces/orchestrateur';
import { TACHES_SUPPLY_ACHATS } from './achats';
import { TACHES_SUPPLY_COMPTA } from './compta';
import { TACHES_SUPPLY_ECONOMIE } from './economie';
import { TACHES_SUPPLY_FINANCE } from './finance';
import { TACHES_SUPPLY_STOCK } from './stock';

/* Fonctions des tâches Supply, au type Tache de l'orchestrateur Growth.
   Branchement prévu côté Growth (lib/growth/jobs/index.ts) : une ligne
   d'import et « ...TACHES_SUPPLY_EXEC ». En attendant, le back-office les
   lance à la main par /api/supply/taches. */
export const TACHES_SUPPLY_EXEC: Record<string, Tache> = {
  ...TACHES_SUPPLY_STOCK,
  ...TACHES_SUPPLY_FINANCE,
  ...TACHES_SUPPLY_ACHATS,
  ...TACHES_SUPPLY_COMPTA,
  ...TACHES_SUPPLY_ECONOMIE,
};

/** Chaque tâche déclarée a sa fonction, et inversement. */
export function verifierRegistre(): string[] {
  const declarees = new Set(TACHES_SUPPLY.map(t => t.code));
  const codees = new Set(Object.keys(TACHES_SUPPLY_EXEC));
  return [
    ...Array.from(declarees).filter(c => !codees.has(c)).map(c => c + ' : déclarée sans fonction'),
    ...Array.from(codees).filter(c => !declarees.has(c)).map(c => c + ' : fonction non déclarée'),
  ];
}

/** Exécution manuelle depuis le back-office, avec le même contexte que l'orchestrateur. */
export async function executerTache(code: string, boutique: string, opts: { simulation?: boolean; dureeMaxSecondes?: number } = {}): Promise<ResultatTache> {
  const t = TACHES_SUPPLY_EXEC[code];
  if (!t) return { statut: 'erreur', message: 'Tâche inconnue : ' + code };
  const decl = TACHES_SUPPLY.find(x => x.code === code);
  const ctx: ContexteTache = {
    boutique, maintenant: new Date(), cursor: null, simulation: !!opts.simulation,
    echeance: Date.now() + 1000 * Math.min(opts.dureeMaxSecondes ?? decl?.dureeMaxSecondes ?? 60, 280),
  };
  try {
    return await t(ctx);
  } catch (e: any) {
    return { statut: 'erreur', message: String(e?.message || e).slice(0, 500) };
  }
}
