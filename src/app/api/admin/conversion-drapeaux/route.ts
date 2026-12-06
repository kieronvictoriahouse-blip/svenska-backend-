import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { etatDrapeaux } from '@/lib/conversion/drapeaux';

export const dynamic = 'force-dynamic';

const ENTETES = { 'Cache-Control': 'private, no-store' };

/** Drapeaux du Conversion Engine : présence et décision, jamais de valeur. */
export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ code: 'UNAUTHORIZED' }, { status: 401, headers: ENTETES });
  return NextResponse.json({ ...etatDrapeaux(process.env), lu_le: new Date().toISOString() }, { headers: ENTETES });
}
