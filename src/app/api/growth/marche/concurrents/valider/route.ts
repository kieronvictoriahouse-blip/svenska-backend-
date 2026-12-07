import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { validerConcurrent } from '@/lib/growth/marche/api';

export const dynamic = 'force-dynamic';

/* Le titulaire valide (ou retire) un concurrent de la liste proposée.
   Seuls les concurrents validés comptent dans les détecteurs D4, D7, D8.
   Corps JSON : { code, valide }. Journalisé. */
export async function POST(req: NextRequest) {
  const user = await requireAuth(req);
  if (!user) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  let corps: any;
  try { corps = await req.json(); } catch { return NextResponse.json({ error: 'JSON invalide' }, { status: 400 }); }
  if (typeof corps?.code !== 'string' || typeof corps?.valide !== 'boolean') return NextResponse.json({ error: 'code et valide requis' }, { status: 400 });
  try {
    const r = await validerConcurrent(boutiqueDeRequete(req), corps.code, corps.valide, user.email || user.id);
    return NextResponse.json(r, { status: r.ok ? 200 : 400 });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Validation impossible' }, { status: 500 });
  }
}
