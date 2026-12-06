import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';

/* Routes /api/supply : administrateur seulement (sauf l'assistant d'achat,
   qui a son propre jeton). Réponses sans cache. */

export const sansCache = { 'Cache-Control': 'no-store' };

export function reponse(corps: unknown, status = 200) {
  return NextResponse.json(corps, { status, headers: sansCache });
}

export async function garde(req: NextRequest): Promise<{ adminId: string; boutique: string } | NextResponse> {
  const admin = await requireAuth(req);
  if (!admin) return reponse({ error: 'Non autorisé' }, 401);
  return { adminId: admin.id, boutique: boutiqueDeRequete(req) };
}

export async function corpsJson(req: NextRequest): Promise<any | NextResponse> {
  try { return await req.json(); } catch { return reponse({ error: 'JSON invalide' }, 400); }
}

export const estReponse = (x: unknown): x is NextResponse => x instanceof NextResponse;
