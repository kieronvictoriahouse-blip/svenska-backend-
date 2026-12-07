import { NextRequest } from 'next/server';
import { estReponse, garde, reponse } from '@/lib/supply/api';
import { lireTransport, statutErreur } from '@/lib/supply/lecture';

export const dynamic = 'force-dynamic';

/* S05 · transport réel contre modèle, lu à la demande (lecture seule ;
   chargement dans lib/supply/lecture.ts, partagé avec le serveur MCP) :
   bons d'achat (port des tournées), lignes bancaires importées
   (étiquettes, en totaux mensuels), commandes payées des 12 derniers mois
   (transport saisi). */

export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  try {
    return reponse(await lireTransport(g.boutique, new Date().toISOString().slice(0, 10)));
  } catch (e: any) {
    const s = statutErreur(e);
    if (s) return reponse({ error: e.message }, s);
    throw e;
  }
}
