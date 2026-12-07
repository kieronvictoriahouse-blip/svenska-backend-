import { NextRequest } from 'next/server';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { REGLE_VERSION } from '@/lib/supply/commun';
import { supplyDb } from '@/lib/supply/db';
import { faitCite, reconnaitre, repondre } from '@/lib/supply/direction/questions';
import { passerelleAbsente, reformuler } from '@/lib/supply/interfaces/ia';

export const dynamic = 'force-dynamic';

/* Question de direction (S13). Réponse calculée à partir des faits,
   citée et datée ; l'IA (passerelle Growth, absente pour l'instant) ne
   ferait que reformuler. Le texte de la question n'est pas conservé :
   seuls l'intention, les faits cités et les manquants le sont. */
export async function POST(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const c = await corpsJson(req);
  if (estReponse(c)) return c;
  const question = String(c?.question || '').slice(0, 500);
  if (question.trim().length < 3) return reponse({ error: 'question vide' }, 400);
  const intention = reconnaitre(question);
  const { data: faits, error } = await supplyDb().from('faits').select('id, cle, montant_minor, quantite, statut, source, maj_le')
    .eq('boutique_id', g.boutique).eq('regle_version', REGLE_VERSION);
  if (error) return reponse({ error: error.message }, 500);
  const cites = (faits || []).map(faitCite);
  // Un fait de plus de 36 heures est signalé « périmé » et n'entre pas dans la réponse.
  const rep = repondre(intention, cites, new Date());
  const texte = await reformuler(passerelleAbsente, rep.texte, { intention, faits: rep.faits.length });
  await supplyDb().from('questions').insert({
    boutique_id: g.boutique, intention, faits_cites: rep.faits.map(Number).filter(Number.isSafeInteger), manquants: rep.manquants, ia: texte.ia, cout_usd: texte.coutUsd,
  });
  return reponse({ ...rep, texte: texte.texte, ia: texte.ia });
}
