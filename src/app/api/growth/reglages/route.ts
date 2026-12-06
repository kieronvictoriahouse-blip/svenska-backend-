import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { appliquerReglage, ReglageInvalide } from '@/lib/growth/admin';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* Croissance : un changement de gouvernance par requête (moteur, arrêt,
   politique, budget, réglage, disjoncteur). Validé, écrit, journalisé. */
export async function POST(req: NextRequest) {
  const user = await requireAuth(req);
  if (!user) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  let demande: any;
  try { demande = await req.json(); } catch { return NextResponse.json({ error: 'JSON invalide' }, { status: 400 }); }
  try {
    await appliquerReglage(boutiqueDeRequete(req), user.email || user.id, demande);
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    if (e instanceof ReglageInvalide) return NextResponse.json({ error: e.message, champs: e.champs }, { status: 400 });
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}
