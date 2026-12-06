import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { csvReassort, lireParams } from '@/lib/growth/moteurs/pie/api';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/* Liste de tournée en CSV, par fournisseur puis par rayon (catégorie),
   pour l'imprimer ou l'ouvrir dans un tableur avant le voyage. */
export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const p = lireParams(req.nextUrl.searchParams);
  if (!p.ok) return NextResponse.json({ error: p.erreur }, { status: 400 });
  try {
    const { csv, jour } = await csvReassort(boutiqueDeRequete(req), p.params, p.recalcul);
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="reassort-${jour}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Export impossible' }, { status: 500 });
  }
}
