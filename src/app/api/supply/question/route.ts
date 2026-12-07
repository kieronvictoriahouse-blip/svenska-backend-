import { NextRequest } from 'next/server';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { supplyDb } from '@/lib/supply/db';
import { passerelleAbsente, reformuler } from '@/lib/supply/interfaces/ia';
import { repondreQuestion, statutErreur } from '@/lib/supply/lecture';

export const dynamic = 'force-dynamic';

/* Question de direction (S13). Réponse calculée à partir des faits,
   citée et datée (lib/supply/lecture.ts) ; l'IA (passerelle Growth,
   absente pour l'instant) ne ferait que reformuler. Le texte de la
   question n'est pas conservé : seuls l'intention, les faits cités et les
   manquants le sont. */
export async function POST(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const c = await corpsJson(req);
  if (estReponse(c)) return c;
  let lu: Awaited<ReturnType<typeof repondreQuestion>>;
  try {
    lu = await repondreQuestion(g.boutique, c?.question, new Date());
  } catch (e: any) {
    const s = statutErreur(e);
    if (s) return reponse({ error: e.message }, s);
    throw e;
  }
  const { intention, reponse: rep } = lu;
  const texte = await reformuler(passerelleAbsente, rep.texte, { intention, faits: rep.faits.length });
  await supplyDb().from('questions').insert({
    boutique_id: g.boutique, intention, faits_cites: rep.faits.map(Number).filter(Number.isSafeInteger), manquants: rep.manquants, ia: texte.ia, cout_usd: texte.coutUsd,
  });
  return reponse({ ...rep, texte: texte.texte, ia: texte.ia });
}
