import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { donneesEcranPie, lireParams } from '@/lib/growth/moteurs/pie/api';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/* Croissance → Produits : scores, prévisions, ventes perdues et dernière
   liste de tournée. `?budget=` (ou « aucun ») et `?fournisseur=`
   recalculent la liste à la volée, sans rien enregistrer. Lecture seule :
   aucune commande fournisseur n'est jamais passée. */
export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const p = lireParams(req.nextUrl.searchParams);
  if (!p.ok) return NextResponse.json({ error: p.erreur }, { status: 400 });
  try {
    return NextResponse.json(await donneesEcranPie(boutiqueDeRequete(req), p.params, p.recalcul));
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Lecture impossible' }, { status: 500 });
  }
}
