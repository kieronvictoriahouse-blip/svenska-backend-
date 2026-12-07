import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { lirePeriodeSynthese } from '@/lib/conversion/synthese-commandes';
import { PeriodeTropVolumineuse, lireSyntheseConversion } from '@/lib/conversion/synthese-lecture';

export const dynamic = 'force-dynamic';

const ENTETES = { 'Cache-Control': 'private, no-store' };

function accesGrowth(req: NextRequest): boolean {
  const secret = process.env.CONVERSION_GROWTH_READ_TOKEN;
  const header = req.headers.get('authorization');
  if (!secret || secret.length < 32 || !header?.startsWith('Bearer ')) return false;
  const token = Buffer.from(header.slice(7));
  const attendu = Buffer.from(secret);
  return token.length === attendu.length && timingSafeEqual(token, attendu);
}

export async function GET(req: NextRequest) {
  try {
    const growth = accesGrowth(req);
    if (!growth && !await requireAuth(req)) {
      return NextResponse.json({ code: 'UNAUTHORIZED' }, { status: 401, headers: ENTETES });
    }

    const params = new URL(req.url).searchParams;
    const boutiqueDemandee = params.get('boutique') ?? req.headers.get('x-boutique');
    if (boutiqueDemandee !== null && !/^[a-z]{2,8}$/i.test(boutiqueDemandee.trim())) {
      return NextResponse.json({ code: 'INVALID_SHOP' }, { status: 400, headers: ENTETES });
    }
    const boutique = boutiqueDeRequete(req);
    if (growth && boutique !== (process.env.CONVERSION_GROWTH_BOUTIQUE || 'sc')) {
      return NextResponse.json({ code: 'SHOP_FORBIDDEN' }, { status: 403, headers: ENTETES });
    }
    const maintenant = new Date();
    const periode = lirePeriodeSynthese(params, maintenant);
    if (!periode) return NextResponse.json({ code: 'INVALID_PERIOD' }, { status: 400, headers: ENTETES });

    // Lecture et synthèse partagées avec le MCP (src/lib/conversion/synthese-lecture.ts).
    return NextResponse.json(await lireSyntheseConversion(boutique, periode, maintenant), { headers: ENTETES });
  } catch (error) {
    if (error instanceof PeriodeTropVolumineuse) {
      return NextResponse.json({ code: 'PERIOD_TOO_LARGE' }, { status: 422, headers: ENTETES });
    }
    return NextResponse.json({ code: 'CONVERSION_INTELLIGENCE_UNAVAILABLE' }, { status: 503, headers: ENTETES });
  }
}
