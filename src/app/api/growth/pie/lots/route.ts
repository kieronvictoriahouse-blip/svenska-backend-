import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { supabaseAdmin } from '@/lib/supabase';
import { growthDb } from '@/lib/growth/db';
import { jourDe } from '@/lib/growth/moteurs/pie/commun';
import { validerLot } from '@/lib/growth/moteurs/pie/lots-dluo';

export const dynamic = 'force-dynamic';

/* Ajoute un lot avec sa date de durabilité (growth.stock_lots). C'est
   une donnée, pas une décision : pas d'entrée au journal de gouvernance ;
   la ligne garde son auteur (created_by) et sa date. La saisie depuis le
   back-office viendra avec G02b. */
export async function POST(req: NextRequest) {
  const admin = await requireAuth(req);
  if (!admin) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  let corps: unknown;
  try { corps = await req.json(); } catch { return NextResponse.json({ error: 'JSON invalide' }, { status: 400 }); }
  const v = validerLot(corps, jourDe(new Date()));
  if (!v.ok) return NextResponse.json({ error: v.erreur }, { status: 400 });

  const boutique = boutiqueDeRequete(req);
  const { data: produit, error: e1 } = await supabaseAdmin.from('products').select('id')
    .eq('id', v.lot.product_id).eq('boutique_id', boutique).maybeSingle();
  if (e1) return NextResponse.json({ error: e1.message }, { status: 500 });
  if (!produit) return NextResponse.json({ error: 'Produit introuvable' }, { status: 404 });

  const { data, error } = await growthDb().from('stock_lots')
    .insert({ boutique_id: boutique, ...v.lot, created_by: `admin:${admin.id}` })
    .select('id, product_id, quantity, best_before, reception_id, source, note, created_at').single();
  if (error) return NextResponse.json({ error: error.message }, { status: error.code === '23503' ? 400 : 500 });
  return NextResponse.json({ ok: true, lot: data }, { status: 201 });
}
