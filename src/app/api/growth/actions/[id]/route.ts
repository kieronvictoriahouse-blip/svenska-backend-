import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { lireAction } from '@/lib/growth/admin';
import { approuverAction, rejeterAction } from '@/lib/growth/file';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* Une action, avec son historique complet. */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  if (!UUID.test(params.id)) return NextResponse.json({ error: 'Identifiant invalide' }, { status: 400 });
  try {
    const r = await lireAction(boutiqueDeRequete(req), params.id);
    return r ? NextResponse.json(r) : NextResponse.json({ error: 'Introuvable' }, { status: 404 });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}

/* Décision humaine : { decision: 'approuver', commentaire? } ou
   { decision: 'rejeter', motif }. Approuver n'exécute rien : l'action
   passe au garde-fou au prochain passage de l'orchestrateur. */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireAuth(req);
  if (!user) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  if (!UUID.test(params.id)) return NextResponse.json({ error: 'Identifiant invalide' }, { status: 400 });
  let corps: any;
  try { corps = await req.json(); } catch { return NextResponse.json({ error: 'JSON invalide' }, { status: 400 }); }
  const boutique = boutiqueDeRequete(req);
  const admin = user.email || user.id;
  try {
    let fait: boolean;
    if (corps?.decision === 'approuver') fait = await approuverAction(boutique, params.id, admin, corps.commentaire);
    else if (corps?.decision === 'rejeter') {
      if (typeof corps.motif !== 'string' || !corps.motif.trim()) return NextResponse.json({ error: 'Motif obligatoire' }, { status: 400 });
      fait = await rejeterAction(boutique, params.id, admin, corps.motif);
    } else return NextResponse.json({ error: 'Décision inconnue' }, { status: 400 });
    if (!fait) return NextResponse.json({ error: 'Action déjà traitée entre-temps' }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    const message = String(e?.message || e);
    return NextResponse.json({ error: message }, { status: /Transition interdite/.test(message) ? 409 : 500 });
  }
}
