import { NextRequest, NextResponse } from 'next/server';
import { boutiqueDeRequete } from '@/lib/boutique';
import { verifierPanier } from '@/lib/panier-dispo';

export const dynamic = 'force-dynamic';

/* ═══════════════════════════════════════════════════════════════
   VÉRIFICATION D'UN PANIER — ROUTE PUBLIQUE

   POST { items: [{ id, quantity, variant? }] }  (forme de /api/checkout)
   → { ajustements: [{ index, id, variant?, demande, max, nom }] }

   Appelée par le site à l'affichage du panier (page panier, tiroir) :
   le panier, gardé dans le navigateur, peut contenir un article passé
   en rupture depuis (masqué du site) ou plus de boîtes qu'il n'en reste.
   La règle est celle du checkout (lib/panier-dispo) : un panier recalé
   sur cette réponse est un panier que le paiement acceptera tel quel.

   Rien d'autre que le disponible déjà public (/api/products) et le nom
   des articles demandés. En cas d'erreur, 503 : le site garde alors le
   panier tel quel — le checkout revérifie de toute façon.
   ═══════════════════════════════════════════════════════════════ */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function POST(req: NextRequest) {
  const entetes = { ...CORS, 'Cache-Control': 'no-store' };
  let items: unknown;
  try {
    const brut = await req.text();
    if (brut.length > 20_000) return NextResponse.json({ error: 'Panier trop grand' }, { status: 413, headers: entetes });
    items = JSON.parse(brut || '{}')?.items;
  } catch {
    return NextResponse.json({ error: 'Requête invalide' }, { status: 400, headers: entetes });
  }
  if (!Array.isArray(items)) return NextResponse.json({ error: 'Requête invalide' }, { status: 400, headers: entetes });
  if (items.length > 100) return NextResponse.json({ error: 'Panier trop grand' }, { status: 413, headers: entetes });

  try {
    const ajustements = await verifierPanier(items, boutiqueDeRequete(req));
    return NextResponse.json({ ajustements }, { headers: entetes });
  } catch (e: any) {
    console.error('[panier/verifier]', e?.message || e);
    return NextResponse.json({ error: 'Vérification indisponible' }, { status: 503, headers: entetes });
  }
}
