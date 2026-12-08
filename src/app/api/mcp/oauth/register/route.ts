import { NextRequest } from 'next/server';
import { depsOAuth, pointInscription } from '@/lib/mcp/http-oauth';

/* Inscription dynamique de client OAuth (RFC 7591), adresses de retour limitées aux assistants connus. */
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  return pointInscription(req, depsOAuth());
}
