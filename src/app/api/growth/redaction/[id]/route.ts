import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { deciderBrouillon, lireBrouillon } from '@/lib/growth/moteurs/redaction/api';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* Un brouillon, avec son texte complet. */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  if (!UUID.test(params.id)) return NextResponse.json({ error: 'Identifiant invalide' }, { status: 400 });
  try {
    const b = await lireBrouillon(boutiqueDeRequete(req), params.id);
    return b ? NextResponse.json(b) : NextResponse.json({ error: 'Introuvable' }, { status: 404 });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}

/* Décision du titulaire : { statut: 'valide' | 'rejete' (motif) | 'publie' | 'brouillon' }
   et/ou correction { titre, corps } tant que c'est un brouillon. Rien n'est publié ici. */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireAuth(req);
  if (!user) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  if (!UUID.test(params.id)) return NextResponse.json({ error: 'Identifiant invalide' }, { status: 400 });
  let corps: any;
  try { corps = await req.json(); } catch { return NextResponse.json({ error: 'JSON invalide' }, { status: 400 }); }
  if (!corps || typeof corps !== 'object') return NextResponse.json({ error: 'Corps invalide' }, { status: 400 });
  const pris = ['statut', 'motif', 'titre', 'corps'].filter(k => corps[k] !== undefined && typeof corps[k] !== 'string');
  if (pris.length) return NextResponse.json({ error: `Champs invalides : ${pris.join(', ')}` }, { status: 400 });
  try {
    const r = await deciderBrouillon(boutiqueDeRequete(req), params.id,
      { statut: corps.statut, motif: corps.motif, titre: corps.titre, corps: corps.corps }, user.email || user.id);
    if (r === 'ok') return NextResponse.json({ ok: true });
    if (r === 'introuvable') return NextResponse.json({ error: 'Introuvable' }, { status: 404 });
    if (r === 'conflit') return NextResponse.json({ error: 'Brouillon modifié entre-temps : rechargez' }, { status: 409 });
    return NextResponse.json({ error: r }, { status: /Transition interdite/.test(r) ? 409 : 400 });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}
