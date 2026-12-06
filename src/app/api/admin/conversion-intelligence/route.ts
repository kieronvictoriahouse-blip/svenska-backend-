import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { synthetiserCohortePaniers, type LigneCohorte } from '@/lib/conversion/cohorte-paniers';
import { lirePeriodeSynthese, synthetiserCommandes, type CommandePourSynthese } from '@/lib/conversion/synthese-commandes';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const ENTETES = { 'Cache-Control': 'private, no-store' };
const PAGE = 500;
const LIMITE_COMMANDES = 10_000;
const CHAMPS = 'status,currency,notes,snipcart_token,conversion_attempt_id,total,refunded_amount,montant_regle_devise,stripe_fee_eur,fx_source,stripe_balance_tx';

function accesGrowth(req: NextRequest): boolean {
  const secret = process.env.CONVERSION_GROWTH_READ_TOKEN;
  const header = req.headers.get('authorization');
  if (!secret || secret.length < 32 || !header?.startsWith('Bearer ')) return false;
  const token = Buffer.from(header.slice(7));
  const attendu = Buffer.from(secret);
  return token.length === attendu.length && timingSafeEqual(token, attendu);
}

class PeriodeTropVolumineuse extends Error {}

async function lireCohorte(
  boutique: string, isTest: boolean, periode: { fromInstant: string; toInstant: string },
): Promise<LigneCohorte[] | null> {
  const lignes: LigneCohorte[] = [];
  for (let debut = 0; debut <= LIMITE_COMMANDES; debut += PAGE) {
    const taille = Math.min(PAGE, LIMITE_COMMANDES + 1 - debut);
    const { data, error } = await supabaseAdmin.rpc('conversion_lire_cohorte', {
      p_boutique: boutique, p_is_test: isTest, p_from: periode.fromInstant, p_to: periode.toInstant,
    }).order('cart_id', { ascending: true }).order('attempt_id', { ascending: true }).range(debut, debut + taille - 1);
    if (error?.code === 'PGRST202' || error?.code === '42883') return null;
    if (error || !data) throw new Error('Lecture des paniers indisponible');
    lignes.push(...data as LigneCohorte[]);
    if (lignes.length > LIMITE_COMMANDES) throw new PeriodeTropVolumineuse();
    if (data.length < taille) return lignes;
  }
  return lignes;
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
    const isTest = process.env.CONVERSION_RECIPE_MODE === '1' || process.env.CONVERSION_CART_REGISTRATION_MODE === 'test';

    const commandes: CommandePourSynthese[] = [];
    for (let debut = 0; debut <= LIMITE_COMMANDES; debut += PAGE) {
      // La dernière lecture d'une ligne détecte un résultat tronqué au lieu d'afficher des totaux partiels.
      const taille = Math.min(PAGE, LIMITE_COMMANDES + 1 - debut);
      const { data, error } = await supabaseAdmin.from('orders').select(CHAMPS)
        .eq('boutique_id', boutique).eq('is_test', isTest).eq('exclude_from_stats', false)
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

    const cohorte = await lireCohorte(boutique, isTest, periode);
    let experience = null;
    if (cohorte && process.env.CONVERSION_RECIPE_MODE === '1' && process.env.CONVERSION_OFFRES_RECETTE === '1') {
      const { mesurerExperienceRecette } = await import('@/lib/conversion/synthese-experience');
      experience = await mesurerExperienceRecette(cohorte, boutique, maintenant);
    }
    return NextResponse.json({
      boutique, periode, isTest, ...synthetiserCommandes(commandes),
      cohorte: cohorte === null ? null : synthetiserCohortePaniers(cohorte, maintenant, boutique === 'sc' ? 'EUR' : undefined),
      ...(experience ? { experience } : {}),
    }, { headers: ENTETES });
  } catch (error) {
    if (error instanceof PeriodeTropVolumineuse) {
      return NextResponse.json({ code: 'PERIOD_TOO_LARGE' }, { status: 422, headers: ENTETES });
    }
    return NextResponse.json({ code: 'CONVERSION_INTELLIGENCE_UNAVAILABLE' }, { status: 503, headers: ENTETES });
  }
}
