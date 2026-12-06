import { NextRequest } from 'next/server';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { supplyDb } from '@/lib/supply/db';

export const dynamic = 'force-dynamic';

const ETATS_TITULAIRE = new Set(['expliquee', 'ignoree', 'corrigee_titulaire', 'ouverte']);

export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const etat = req.nextUrl.searchParams.get('etat');
  let q = supplyDb().from('anomalies').select('*').eq('boutique_id', g.boutique).order('vue_derniere', { ascending: false }).limit(500);
  if (etat) q = q.eq('etat', etat);
  const { data, error } = await q;
  if (error) return reponse({ error: error.message }, 500);
  return reponse({ anomalies: data });
}

/* Le titulaire qualifie une anomalie. Supply ne corrige jamais la source :
   « corrigée » veut dire que le titulaire l'a corrigée lui-même. */
export async function POST(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const c = await corpsJson(req);
  if (estReponse(c)) return c;
  const id = Number(c?.id);
  const etat = String(c?.etat || '');
  const explication = c?.explication == null ? null : String(c.explication).slice(0, 500);
  if (!Number.isSafeInteger(id) || !ETATS_TITULAIRE.has(etat)) return reponse({ error: 'id ou état invalide' }, 400);
  if (etat === 'expliquee' && !explication) return reponse({ error: 'Une explication est requise' }, 400);
  const { data, error } = await supplyDb().from('anomalies').update({ etat, explication })
    .eq('boutique_id', g.boutique).eq('id', id).select('id, etat, explication').maybeSingle();
  if (error) return reponse({ error: error.message }, 500);
  if (!data) return reponse({ error: 'Anomalie introuvable' }, 404);
  return reponse({ ok: true, anomalie: data });
}
