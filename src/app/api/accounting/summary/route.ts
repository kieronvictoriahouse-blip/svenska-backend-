import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { requireAuth } from '@/lib/auth';
import { toutLire } from '@/lib/finance/tout-lire';
import { seuilsComptables } from '@/lib/finance/seuils';

export const dynamic = 'force-dynamic';

// Plafond micro (Art. 50-0 CGI) et franchise de TVA (Art. 293 B CGI) : seuils de l'année demandée (lib/finance/seuils.ts).
const ABATTEMENT = 0.71;      // abattement forfaitaire BIC marchandises
const TAUX_COTISATIONS = 0.123; // cotisations sociales BIC achat-revente 2025

export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const year = req.nextUrl.searchParams.get('year') || new Date().getFullYear().toString();

  // Année entière : une lecture unique s'arrêtait à 1000 écritures.
  let data: any[];
  try {
    data = await toutLire(() => supabaseAdmin
      .from('accounting_entries')
      .select('id, date, type, amount, category, is_personal')
      .gte('date', `${year}-01-01`)
      .lte('date', `${year}-12-31`)
      .order('id', { ascending: true }));
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }

  // Les mouvements personnels (apport de l'exploitant, prélèvement perso) sont
  // hors CA et hors charges : ils n'entrent ni dans les seuils ni dans les cotisations.
  const entries = (data || []).filter((e: any) => !e.is_personal);

  // Monthly breakdown
  const months: Record<string, { income: number; expense: number }> = {};
  for (let m = 1; m <= 12; m++) {
    months[String(m).padStart(2, '0')] = { income: 0, expense: 0 };
  }
  for (const e of entries) {
    const month = e.date.slice(5, 7);
    if (months[month]) {
      if (e.type === 'income') months[month].income += Number(e.amount);
      else months[month].expense += Number(e.amount);
    }
  }

  // Category breakdown for expenses
  const expensesByCategory: Record<string, number> = {};
  for (const e of entries.filter(e => e.type === 'expense')) {
    expensesByCategory[e.category] = (expensesByCategory[e.category] || 0) + Number(e.amount);
  }

  const totalIncome = entries
    .filter(e => e.type === 'income')
    .reduce((s, e) => s + Number(e.amount), 0);
  const totalExpense = entries
    .filter(e => e.type === 'expense')
    .reduce((s, e) => s + Number(e.amount), 0);

  const resultatBrut = totalIncome - totalExpense;
  const resultatImposable = Math.max(0, totalIncome * (1 - ABATTEMENT));
  const cotisationsEstimees = totalIncome * TAUX_COTISATIONS;
  const { plafondMicro: SEUIL_MICRO, franchiseTva: SEUIL_TVA } = seuilsComptables(Number(year));
  const percentSeuil = Math.min(100, (totalIncome / SEUIL_MICRO) * 100);
  const percentTVA = Math.min(100, (totalIncome / SEUIL_TVA) * 100);

  return NextResponse.json({
    year,
    totalIncome:          Math.round(totalIncome * 100) / 100,
    totalExpense:         Math.round(totalExpense * 100) / 100,
    resultatBrut:         Math.round(resultatBrut * 100) / 100,
    resultatImposable:    Math.round(resultatImposable * 100) / 100,
    cotisationsEstimees:  Math.round(cotisationsEstimees * 100) / 100,
    percentSeuil:         Math.round(percentSeuil * 10) / 10,
    percentTVA:           Math.round(percentTVA * 10) / 10,
    seuilMicro:           SEUIL_MICRO,
    seuilTVA:             SEUIL_TVA,
    abattement:           ABATTEMENT,
    months,
    expensesByCategory,
  });
}
