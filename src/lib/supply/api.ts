import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';

/* Routes /api/supply : administrateur seulement (sauf l'assistant d'achat,
   qui a son propre jeton). Réponses sans cache. */

export const sansCache = { 'Cache-Control': 'no-store' };

export function reponse(corps: unknown, status = 200) {
  return NextResponse.json(corps, { status, headers: sansCache });
}

/* Auteur d'une décision enregistrée par Supply : « titulaire » depuis le
   back-office ; « mcp:<libellé> » quand la requête vient du serveur MCP.
   Le pont MCP appelle les routes avec un utilisateur synthétique dont
   app_metadata.provider vaut 'mcp' (Supabase Auth ne pose jamais cette
   valeur sur un vrai compte) et dont l'e-mail est « mcp:<libellé> ». */
export function auteurDecision(admin: { email?: string | null; app_metadata?: unknown }): string {
  if ((admin.app_metadata as { provider?: unknown } | undefined)?.provider !== 'mcp') return 'titulaire';
  const email = String(admin.email || '');
  return email.startsWith('mcp:') && email.length > 4 ? email.slice(0, 60) : 'mcp:inconnu';
}

export async function garde(req: NextRequest): Promise<{ adminId: string; boutique: string; auteur: string } | NextResponse> {
  const admin = await requireAuth(req);
  if (!admin) return reponse({ error: 'Non autorisé' }, 401);
  return { adminId: admin.id, boutique: boutiqueDeRequete(req), auteur: auteurDecision(admin) };
}

export async function corpsJson(req: NextRequest): Promise<any | NextResponse> {
  try { return await req.json(); } catch { return reponse({ error: 'JSON invalide' }, 400); }
}

export const estReponse = (x: unknown): x is NextResponse => x instanceof NextResponse;
