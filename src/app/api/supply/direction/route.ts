import { NextRequest } from 'next/server';
import { estReponse, garde, reponse } from '@/lib/supply/api';
import { lireDirection, statutErreur } from '@/lib/supply/lecture';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* Tableau de bord de direction (mission du 7/12, § 9) : lecture seule,
   assemblée des faits du moteur (lib/supply/lecture.ts, partagée avec le
   serveur MCP). Une source illisible n'empêche pas la lecture du reste :
   elle est dite « manquante », jamais 0. */

export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  try {
    return reponse(await lireDirection(g.boutique, new Date()));
  } catch (e: any) {
    const s = statutErreur(e);
    if (s) return reponse({ error: e.message }, s);
    throw e;
  }
}
