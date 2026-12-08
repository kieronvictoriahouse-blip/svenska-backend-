import { NextRequest } from 'next/server';
import { depsOAuth, pointRevocation } from '@/lib/mcp/http-oauth';

/* Révocation de jeton (RFC 7009). */
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  return pointRevocation(req, depsOAuth());
}
