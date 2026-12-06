import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { jourParis } from '@/lib/growth/cadence';
import { importerConcurrence } from '@/lib/growth/marche/api';
import { LIMITES_CONCURRENCE } from '@/lib/growth/marche/concurrence';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* Import d'observations concurrentes (CSV), déposé par un administrateur.
   Corps JSON : { fichier, contenu }. Aucun appel aux sites concurrents ;
   idempotent par empreinte du fichier ; tout ou rien. */
export async function POST(req: NextRequest) {
  const user = await requireAuth(req);
  if (!user) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const brut = await req.text();
  if (brut.length > LIMITES_CONCURRENCE.octets * 2) return NextResponse.json({ error: 'Fichier trop lourd' }, { status: 413 });
  let corps: any;
  try { corps = JSON.parse(brut); } catch { return NextResponse.json({ error: 'JSON invalide' }, { status: 400 }); }
  if (typeof corps?.contenu !== 'string') return NextResponse.json({ error: 'contenu requis' }, { status: 400 });
  try {
    const r = await importerConcurrence(boutiqueDeRequete(req), corps.contenu,
      typeof corps.fichier === 'string' ? corps.fichier : null, user.email || user.id, jourParis(new Date()));
    return NextResponse.json(r, { status: r.ok ? 200 : 400 });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Import impossible' }, { status: 500 });
  }
}
