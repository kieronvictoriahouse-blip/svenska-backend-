import { depsOAuth, pointRessource } from '@/lib/mcp/http-oauth';

/* Métadonnées de ressource protégée (RFC 9728) pour /api/mcp : adresse annoncée dans WWW-Authenticate. */
export const dynamic = 'force-dynamic';

export async function GET() {
  return pointRessource(depsOAuth());
}
