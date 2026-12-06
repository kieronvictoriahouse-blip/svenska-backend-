import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { listerActions } from '@/lib/growth/admin';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* Croissance : file d'actions. ?statut=ouvertes|proposed|…  ?moteur=SEO  ?limite=100 */
export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const q = req.nextUrl.searchParams;
  try {
    const actions = await listerActions(boutiqueDeRequete(req), {
      statut: q.get('statut') || undefined,
      moteur: q.get('moteur') || undefined,
      limite: Number(q.get('limite')) || undefined,
    });
    return NextResponse.json({ actions });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}
