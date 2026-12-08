import { NextRequest } from 'next/server';
import { depsOAuth, pointAutorisation } from '@/lib/mcp/http-oauth';

/* Point d'autorisation OAuth 2.1 : contrôle le client, l'adresse de retour et PKCE, puis envoie vers l'écran de consentement. */
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return pointAutorisation(req, depsOAuth());
}
