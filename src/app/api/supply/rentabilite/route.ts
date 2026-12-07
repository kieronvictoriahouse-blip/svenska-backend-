import { NextRequest } from 'next/server';
import { estReponse, garde, reponse } from '@/lib/supply/api';
import { lireRentabilite, statutErreur } from '@/lib/supply/lecture';

export const dynamic = 'force-dynamic';

/* S06 · lecture de supply.economie_lignes (calculée chaque jour par
   supply.economie_lignes ; chargement dans lib/supply/lecture.ts, partagé
   avec le serveur MCP). Contribution AVANT acquisition (contrat C06 v1) ;
   une commande sans contribution est comptée à part, jamais à 0. */

export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const p = req.nextUrl.searchParams;
  try {
    return reponse(await lireRentabilite(g.boutique, { axe: p.get('axe'), du: p.get('du'), au: p.get('au'), canal: p.get('canal') }));
  } catch (e: any) {
    const s = statutErreur(e);
    if (s) return reponse({ error: e.message }, s);
    throw e;
  }
}
