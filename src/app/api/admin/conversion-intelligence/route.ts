import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { lirePeriodeSynthese, synthetiserCommandes, type CommandePourSynthese } from '@/lib/conversion/synthese-commandes';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const ENTETES = { 'Cache-Control': 'private, no-store' };
const PAGE = 500;
const LIMITE_COMMANDES = 10_000;
const CHAMPS = 'status,currency,notes,snipcart_token,conversion_attempt_id,total,refunded_amount,montant_regle_devise,stripe_fee_eur,fx_source,stripe_balance_tx';

export async function GET(req: NextRequest) {
  try {
    if (!await requireAuth(req)) {
      return NextResponse.json({ code: 'UNAUTHORIZED' }, { status: 401, headers: ENTETES });
    }

    const params = new URL(req.url).searchParams;
    const boutiqueDemandee = params.get('boutique') ?? req.headers.get('x-boutique');
    if (boutiqueDemandee !== null && !/^[a-z]{2,8}$/i.test(boutiqueDemandee.trim())) {
      return NextResponse.json({ code: 'INVALID_SHOP' }, { status: 400, headers: ENTETES });
    }
    const boutique = boutiqueDeRequete(req);
    const periode = lirePeriodeSynthese(params, new Date());
    if (!periode) return NextResponse.json({ code: 'INVALID_PERIOD' }, { status: 400, headers: ENTETES });

    const commandes: CommandePourSynthese[] = [];
    for (let debut = 0; debut <= LIMITE_COMMANDES; debut += PAGE) {
      // La dernière lecture d'une ligne détecte un résultat tronqué au lieu d'afficher des totaux partiels.
      const taille = Math.min(PAGE, LIMITE_COMMANDES + 1 - debut);
      const { data, error } = await supabaseAdmin.from('orders').select(CHAMPS)
        .eq('boutique_id', boutique).eq('is_test', false).eq('exclude_from_stats', false)
        .gte('created_at', periode.fromInstant).lt('created_at', periode.toInstant)
        .order('created_at', { ascending: true }).order('id', { ascending: true })
        .range(debut, debut + taille - 1);
      if (error || !data) throw new Error('Lecture des commandes indisponible');
      commandes.push(...data as CommandePourSynthese[]);
      if (commandes.length > LIMITE_COMMANDES) {
        return NextResponse.json({ code: 'PERIOD_TOO_LARGE' }, { status: 422, headers: ENTETES });
      }
      if (data.length < taille) break;
    }

    return NextResponse.json({ boutique, periode, ...synthetiserCommandes(commandes) }, { headers: ENTETES });
  } catch {
    return NextResponse.json({ code: 'CONVERSION_INTELLIGENCE_UNAVAILABLE' }, { status: 503, headers: ENTETES });
  }
}
