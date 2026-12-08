import { depsOAuth, pointServeur } from '@/lib/mcp/http-oauth';

/* Métadonnées du serveur d'autorisation (RFC 8414). */
export const dynamic = 'force-dynamic';

export async function GET() {
  return pointServeur(depsOAuth());
}
