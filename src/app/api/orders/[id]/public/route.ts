import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { cleVueCommande, verifierVueCommande } from '@/lib/conversion/vue-commande';

export const dynamic = 'force-dynamic';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Cache-Control': 'no-store',
};
const ETATS_REACHAT = new Set(['paid', 'confirmed', 'preparing', 'partial', 'shipped', 'delivered']);

function lignesReachats(brut: unknown) {
  let lignes = brut;
  if (typeof brut === 'string') {
    try { lignes = JSON.parse(brut); } catch { return []; }
  }
  if (!Array.isArray(lignes)) return [];
  return lignes.flatMap((ligne) => {
    if (!ligne || typeof ligne.product_id !== 'string' || !Number.isSafeInteger(ligne.qty) || ligne.qty <= 0 ||
        typeof ligne.price !== 'number' || ligne.price <= 0 ||
        (ligne.variant !== null && typeof ligne.variant !== 'string')) return [];
    return [{ product_id: ligne.product_id, quantity: ligne.qty, variant: ligne.variant }];
  });
}

/* ═══════════════════════════════════════════════════════════════
   RÉCAPITULATIF DE COMMANDE — ROUTE PUBLIQUE

   Appelée par la page de remerciement du site, sans session : le
   client vient de payer, il n'est pas connecté au back-office.

   `/api/orders/[id]` renvoyait la commande entière — nom, adresse
   postale, email, téléphone, identifiant de session Stripe — à qui
   connaissait l'identifiant. Un UUID n'est pas devinable, mais il
   circule : lien partagé, historique, capture d'écran.

   Cette route ne renvoie que ce que la page affiche réellement. Tout
   ajout ici doit se demander : « est-ce que ça doit être lisible par
   quiconque a l'URL ? »
   ═══════════════════════════════════════════════════════════════ */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const { data, error } = await supabaseAdmin
    .from('orders')
    .select('id, order_number, status, delivery_mode, lines, subtotal, shipping, discount, total, created_at, currency, conversion_attempt_id')
    .eq('id', params.id)
    .maybeSingle();

  if (error) return NextResponse.json({ error: 'Récapitulatif indisponible' }, { status: 500, headers: CORS });
  if (!data) return NextResponse.json({ error: 'Commande introuvable' }, { status: 404, headers: CORS });
  const { currency, conversion_attempt_id, ...reste } = data;
  if (conversion_attempt_id) {
    const cle = cleVueCommande();
    const authorization = req.headers.get('authorization');
    const jeton = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!cle || !verifierVueCommande(cle, params.id, jeton, new Date())) {
      return NextResponse.json({ error: 'Commande introuvable' }, { status: 404, headers: CORS });
    }
  }

  /* La devise n'est renvoyée que hors EUR : pour Swedish Cravings, le
     JSON reste exactement celui d'avant. */
  const order = {
    ...reste,
    ...(currency && currency !== 'EUR' ? { currency } : {}),
    ...(conversion_attempt_id && ETATS_REACHAT.has(reste.status) ? { reorder_lines: lignesReachats(reste.lines) } : {}),
  };
  return NextResponse.json({ order }, { headers: CORS });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}
