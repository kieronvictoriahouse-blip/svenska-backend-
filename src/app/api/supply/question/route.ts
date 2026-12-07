import { NextRequest } from 'next/server';
import { demander } from '@/lib/ia';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { supplyDb } from '@/lib/supply/db';
import { reformuler } from '@/lib/supply/interfaces/ia';
import { passerelleCommune } from '@/lib/supply/interfaces/passerelle-commune';
import { repondreQuestion, statutErreur } from '@/lib/supply/lecture';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/* Question de direction (S13). Réponse calculée à partir des faits,
   citée et datée (lib/supply/lecture.ts). La passerelle IA commune
   (Growth) peut seulement la reformuler ; la reformulation est contrôlée
   (aucun chiffre ajouté ni perdu) et, sinon, le texte calculé est rendu.
   `reformuler: false` dans le corps : jamais d'IA (assistant externe,
   par exemple le serveur MCP). Le texte de la question n'est ni conservé
   ni envoyé à l'IA : seuls l'intention, les faits cités et les manquants
   sont gardés. */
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
  const avecIA = intention !== 'inconnue' && c?.reformuler !== false;
  const texte = avecIA
    ? await reformuler(passerelleCommune(demander, g.boutique), rep.texte, { intention, faits: rep.faits.length })
    : { texte: rep.texte, ia: false, coutUsd: 0, motif: intention === 'inconnue' ? 'question non reconnue' : 'reformulation non demandée' };
  await supplyDb().from('questions').insert({
    boutique_id: g.boutique, intention, faits_cites: rep.faits.map(Number).filter(Number.isSafeInteger), manquants: rep.manquants, ia: texte.ia, cout_usd: texte.coutUsd,
  });
  return reponse({ ...rep, texte: texte.texte, texte_calcule: rep.texte, ia: texte.ia, ...(texte.ia ? {} : { ia_motif: texte.motif ?? null }) });
}
