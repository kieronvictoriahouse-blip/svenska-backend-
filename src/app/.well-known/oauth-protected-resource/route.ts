import { depsOAuth, pointRessource } from '@/lib/mcp/http-oauth';

/* Métadonnées de ressource protégée (RFC 9728), forme sans suffixe. */
export const dynamic = 'force-dynamic';

export async function GET() {
  return pointRessource(depsOAuth());
}
