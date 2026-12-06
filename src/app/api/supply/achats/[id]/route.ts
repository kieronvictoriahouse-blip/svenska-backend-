import { NextRequest } from 'next/server';
import { transitionAutorisee } from '@/lib/supply/achats/candidats';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { supplyDb } from '@/lib/supply/db';

export const dynamic = 'force-dynamic';

/* Décision du titulaire sur une proposition. « commandee_manuellement »
   enregistre une commande passée PAR LE TITULAIRE, hors du moteur. */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const c = await corpsJson(req);
  if (estReponse(c)) return c;
  const id = Number(params.id);
  const vers = String(c?.statut || '');
  if (!Number.isSafeInteger(id)) return reponse({ error: 'id invalide' }, 400);
  const { data: p, error } = await supplyDb().from('propositions_achat').select('id, statut').eq('boutique_id', g.boutique).eq('id', id).maybeSingle();
  if (error) return reponse({ error: error.message }, 500);
  if (!p) return reponse({ error: 'Proposition introuvable' }, 404);
  if (!transitionAutorisee(p.statut, vers)) return reponse({ error: `Passage ${p.statut} → ${vers} refusé` }, 409);
  const { data, error: e2 } = await supplyDb().from('propositions_achat')
    .update({ statut: vers, decide_par: `titulaire:${g.adminId}`, decide_le: new Date().toISOString(), motif: c?.motif ? String(c.motif).slice(0, 300) : null })
    .eq('id', id).eq('statut', p.statut).select('id, statut, decide_le').maybeSingle();
  if (e2) return reponse({ error: e2.message }, 500);
  if (!data) return reponse({ error: 'La proposition a changé entre-temps' }, 409);
  return reponse({ ok: true, proposition: data });
}
