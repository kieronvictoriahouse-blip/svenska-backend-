import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { importerTrends } from '@/lib/growth/marche/api';
import { LIMITES_TRENDS } from '@/lib/growth/marche/sources/trends-csv';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* Import d'un export CSV Google Trends (multiTimeline.csv), déposé par
   un administrateur. Corps JSON : { fichier, contenu }. Aucun appel à
   Google ; idempotent par empreinte du fichier. */
export async function POST(req: NextRequest) {
  const user = await requireAuth(req);
  if (!user) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const brut = await req.text();
  if (brut.length > LIMITES_TRENDS.octets * 2) return NextResponse.json({ error: 'Fichier trop lourd' }, { status: 413 });
  let corps: any;
  try { corps = JSON.parse(brut); } catch { return NextResponse.json({ error: 'JSON invalide' }, { status: 400 }); }
  if (typeof corps?.contenu !== 'string') return NextResponse.json({ error: 'contenu requis' }, { status: 400 });
  try {
    const r = await importerTrends(boutiqueDeRequete(req), corps.contenu,
      typeof corps.fichier === 'string' ? corps.fichier : null, user.email || user.id);
    return NextResponse.json(r, { status: r.ok ? 200 : 400 });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Import impossible' }, { status: 500 });
  }
}
