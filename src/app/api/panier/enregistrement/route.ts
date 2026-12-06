import { NextResponse } from 'next/server';
import { BOUTIQUE_DEFAUT, boutiqueDeRequete, boutiqueStricte } from '@/lib/boutique';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';
const FORMAT_CART_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const TAILLE_MAX = 128;
const ENTETES = { 'Cache-Control': 'no-store', Vary: 'Origin' };

function entetesCors(req: Request) {
  const origine = req.headers.get('origin');
  const autorisee = process.env.CONVERSION_CART_ALLOWED_ORIGIN || 'https://www.swedishcravings.fr';
  return origine === autorisee ? {
    ...ENTETES,
    'Access-Control-Allow-Origin': autorisee,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Boutique',
  } : null;
}

export function OPTIONS(req: Request) {
  const headers = entetesCors(req);
  return new NextResponse(null, { status: headers ? 204 : 403, headers: headers || ENTETES });
}

async function lireCartId(req: Request): Promise<string | null> {
  if (!req.headers.get('content-type')?.toLowerCase().startsWith('application/json') ||
      Number(req.headers.get('content-length')) > TAILLE_MAX || !req.body) return null;
  const reader = req.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let taille = 0;
  let texte = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      taille += value.byteLength;
      if (taille > TAILLE_MAX) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      texte += decoder.decode(value, { stream: true });
    }
    const corps = JSON.parse(texte + decoder.decode());
    if (!corps || Array.isArray(corps) || Object.keys(corps).length !== 1 ||
        typeof corps.cartId !== 'string' || corps.cartId.length !== 36 || !FORMAT_CART_ID.test(corps.cartId)) return null;
    return corps.cartId.toLowerCase();
  } catch {
    void reader.cancel().catch(() => undefined);
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function POST(req: Request) {
  const headers = entetesCors(req);
  if (!headers) return new NextResponse(null, { status: 403, headers: ENTETES });
  const mode = process.env.CONVERSION_CART_REGISTRATION_MODE;
  if (mode !== 'test' && mode !== 'live') return new NextResponse(null, { status: 404, headers });
  if (process.env.CONVERSION_RECIPE_MODE === '1' && mode !== 'test') {
    return new NextResponse(null, { status: 404, headers });
  }
  const cartId = await lireCartId(req);
  const boutiqueBrute = new URL(req.url).searchParams.get('boutique') ?? req.headers.get('x-boutique');
  if (!cartId || (boutiqueBrute !== null && !/^[a-z]{2,8}$/i.test(boutiqueBrute.trim()))) {
    return NextResponse.json({ code: 'INVALID_CART' }, { status: 400, headers });
  }
  const boutique = boutiqueDeRequete(req);
  try {
    if (boutique !== BOUTIQUE_DEFAUT && !(await boutiqueStricte(boutique))?.actif) {
      return NextResponse.json({ code: 'SHOP_UNAVAILABLE' }, { status: 503, headers });
    }
    const { error } = await supabaseAdmin.from('conversion_cart_registry').upsert({
      cart_id: cartId, boutique_id: boutique, is_test: mode === 'test',
    }, { onConflict: 'boutique_id,is_test,cart_id', ignoreDuplicates: true });
    if (error) throw error;
    return new NextResponse(null, { status: 204, headers });
  } catch {
    return NextResponse.json({ code: 'CART_REGISTRATION_UNAVAILABLE' }, { status: 503, headers });
  }
}
