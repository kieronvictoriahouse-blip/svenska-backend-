import { NextRequest } from 'next/server';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { executerTache, TACHES_SUPPLY_EXEC } from '@/lib/supply/taches';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/* Exécution MANUELLE d'une tâche Supply depuis le back-office. Ce n'est
   pas un orchestrateur : pas de planification, pas de cron. La
   planification viendra de l'orchestrateur Growth (growth.jobs).
   `simulation: true` calcule sans rien écrire. */
export async function POST(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const corps = await corpsJson(req);
  if (estReponse(corps)) return corps;
  const code = String(corps?.code || '');
  if (!TACHES_SUPPLY_EXEC[code]) return reponse({ error: 'Tâche inconnue' }, 400);
  const debut = Date.now();
  const res = await executerTache(code, g.boutique, { simulation: corps?.simulation === true });
  return reponse({ code, ...res, duree_ms: Date.now() - debut }, res.statut === 'erreur' ? 500 : 200);
}
