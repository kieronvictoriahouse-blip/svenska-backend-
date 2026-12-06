import { NextResponse } from 'next/server';
import { BOUTIQUE_DEFAUT, boutiqueDeRequete, boutiqueStricte } from '@/lib/boutique';
import { LIMITE_CORPS_DEVIS } from '@/lib/conversion/devis-public';
import { collecterCourrielRepriseRecette } from '@/lib/conversion/reprise-courriel-recette';
import {
  assainirPanierReprise, creerJetonReprise, empreinteJetonReprise, verifierJetonReprise,
} from '@/lib/conversion/reprise-panier';
import { lireReprise, revoquerReprise, sauvegarderReprise } from '@/lib/conversion/reprise-stockage';

export const dynamic = 'force-dynamic';
const FORMAT_CART_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const DUREE_REPRISE_MS = 7 * 24 * 60 * 60 * 1000;
const ENTETES = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', Vary: 'Origin' };

function entetesCors(req: Request) {
  const origine = process.env.CONVERSION_CART_ALLOWED_ORIGIN || 'https://www.swedishcravings.fr';
  return req.headers.get('origin') === origine ? {
    ...ENTETES,
    'Access-Control-Allow-Origin': origine,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Boutique',
  } : null;
}

export function OPTIONS(req: Request) {
  const headers = entetesCors(req);
  return new NextResponse(null, { status: headers ? 204 : 403, headers: headers || ENTETES });
}

async function lireCorps(req: Request): Promise<Record<string, unknown> | null> {
  if (!req.headers.get('content-type')?.toLowerCase().startsWith('application/json') ||
      Number(req.headers.get('content-length')) > LIMITE_CORPS_DEVIS || !req.body) return null;
  const reader = req.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let taille = 0;
  let texte = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      taille += value.byteLength;
      if (taille > LIMITE_CORPS_DEVIS) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      texte += decoder.decode(value, { stream: true });
    }
    const corps: unknown = JSON.parse(texte + decoder.decode());
    return corps && typeof corps === 'object' && !Array.isArray(corps) ? corps as Record<string, unknown> : null;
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
  const mode = process.env.CONVERSION_CART_RECOVERY_MODE;
  const reponse = (code: string, status: number) => NextResponse.json({ code }, { status, headers });
  const lienIndisponible = () => reponse('RECOVERY_UNAVAILABLE', 404);
  if ((mode !== 'test' && mode !== 'live') || (process.env.CONVERSION_RECIPE_MODE === '1' && mode !== 'test')) {
    return lienIndisponible();
  }
  const boutiqueBrute = new URL(req.url).searchParams.get('boutique') ?? req.headers.get('x-boutique');
  if (boutiqueBrute !== null && !/^[a-z]{2,8}$/i.test(boutiqueBrute.trim())) return reponse('INVALID_RECOVERY_REQUEST', 400);
  const corps = await lireCorps(req);
  if (!corps) return reponse('INVALID_RECOVERY_REQUEST', 400);
  const boutique = boutiqueDeRequete(req);
  const scope = { boutique, isTest: mode === 'test' };
  const { action, ...entree } = corps;
  try {
    if (boutique !== BOUTIQUE_DEFAUT && !(await boutiqueStricte(boutique))?.actif) return lienIndisponible();
    if (action === 'create') {
      if (process.env.CONVERSION_CART_RECOVERY_READ_ONLY === '1') return lienIndisponible();
      const { requested, cartId, ...panierBrut } = entree;
      if (requested !== true || typeof cartId !== 'string' || cartId.length !== 36 || !FORMAT_CART_ID.test(cartId)) {
        return reponse('INVALID_RECOVERY_REQUEST', 400);
      }
      const panier = assainirPanierReprise(panierBrut);
      if (!panier) return reponse('INVALID_RECOVERY_REQUEST', 400);
      const lien = creerJetonReprise(new Date(), DUREE_REPRISE_MS);
      if (!lien) return reponse('RECOVERY_STORAGE_UNAVAILABLE', 503);
      const cree = await sauvegarderReprise(scope, { cartId: cartId.toLowerCase(), panier, ...lien.aStocker });
      if (!cree) return lienIndisponible();
      return NextResponse.json({ token: lien.jeton, expiresAt: new Date(lien.aStocker.expirationMs).toISOString() },
        { status: 201, headers });
    }
    if (action === 'email') {
      if (entree.requested !== true || Object.keys(entree).some((champ) => champ !== 'token' && champ !== 'requested')) {
        return reponse('INVALID_RECOVERY_REQUEST', 400);
      }
      const collecte = await collecterCourrielRepriseRecette({
        ...scope, token: entree.token, origine: headers['Access-Control-Allow-Origin'],
      });
      if (collecte === 'indisponible') return lienIndisponible();
      return new NextResponse(null, { status: collecte === 'en_cours' ? 202 : 204, headers });
    }
    if (action !== 'open' && action !== 'revoke') return reponse('INVALID_RECOVERY_REQUEST', 400);
    if (Object.keys(entree).some((champ) => champ !== 'token')) return reponse('INVALID_RECOVERY_REQUEST', 400);
    const empreinte = empreinteJetonReprise(entree.token);
    if (action === 'revoke') {
      if (empreinte) await revoquerReprise(scope, empreinte);
      return new NextResponse(null, { status: 204, headers });
    }
    if (!empreinte) return lienIndisponible();
    const stocke = await lireReprise(scope, empreinte);
    if (!stocke || !verifierJetonReprise(entree.token, {
      empreinte: stocke.token_hash, emissionMs: Date.parse(stocke.requested_at), expirationMs: Date.parse(stocke.expires_at),
    }, new Date())) return lienIndisponible();
    const panier = assainirPanierReprise(stocke.cart_payload);
    if (!panier) return lienIndisponible();
    return NextResponse.json({ cartId: stocke.cart_id, ...panier }, { headers });
  } catch {
    return reponse('RECOVERY_STORAGE_UNAVAILABLE', 503);
  }
}
