import { NextRequest } from 'next/server';
import { depsOAuth, pointJeton } from '@/lib/mcp/http-oauth';

/* Point de jeton : code + PKCE, rafraîchissement avec rotation. */
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  return pointJeton(req, depsOAuth());
}
