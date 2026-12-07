import type { Tache } from '../types';
import { TACHES_ORC } from './orc';
import { TACHES_INFRA } from './infra';
import { TACHES_SOURCES } from './sources-google';
import { TACHES_PIE } from './pie';
import { TACHES_RET } from './ret';
import { TACHES_PANIERS } from './paniers';
import { TACHES_SEO } from './seo';
import { TACHES_REDACTION } from './redaction';
import { TACHES_MIE } from '../marche/taches';
import { TACHES_VEILLE } from '../marche/veille/taches';
import { TACHES_SUPPLY_EXEC } from '@/lib/supply/taches';
import { TACHES_AGENT } from '@/lib/mcp/agent/taches';

/* Registre des tâches de l'orchestrateur, par code (growth.jobs.code).
   Chaque moteur ajoute UNE ligne d'import et UNE ligne d'étalement ;
   la ligne correspondante de growth.jobs vient de sa migration.
   MIE : deux lignes, car la veille (mie.veille, mie.veille_rapport) importe
   marche/taches ; marche/taches ne doit donc pas l'importer en retour.
   Supply (moteur SUP) : lignes de 106_growth_jobs_supply.sql, désactivées. */
export const TACHES: Record<string, Tache> = {
  ...TACHES_ORC,
  ...TACHES_INFRA,
  ...TACHES_SOURCES,
  ...TACHES_PIE,
  ...TACHES_RET,
  ...TACHES_PANIERS,
  ...TACHES_SEO,
  ...TACHES_REDACTION,
  ...TACHES_MIE,
  ...TACHES_VEILLE,
  ...TACHES_SUPPLY_EXEC,
  ...TACHES_AGENT,   // agent opérationnel MCP (moteur AGT, migration 502, désactivé)
};
