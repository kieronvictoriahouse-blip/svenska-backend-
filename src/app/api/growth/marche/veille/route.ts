import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import {
  ajouterCible, autoriserCollecte, deciderCandidat, donneesEcranVeille, enregistrerVerdict, lireRapport, retirerCible,
} from '@/lib/growth/marche/veille/api';
import { calculerPositions, genererRapport } from '@/lib/growth/marche/veille/taches';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/* Croissance → Veille concurrentielle.
   GET : données de l'écran ; ?semaine=AAAA-MM-JJ : un rapport hebdomadaire.
   POST { action } : décisions du titulaire (journalisées) ou recalcul.
   - autoriser { code, autoriser }      lecture automatique d'un concurrent
   - verdict   { code, verdict, note }   conditions d'utilisation relues
   - cible     { competitor_code, url, product_id?, sujet_cle? }
   - retirer_cible { id }
   - candidat  { domaine, decision: ajoute | ignore }
   - positions : recalcul sans collecte (aucun appel externe)
   - rapport   : rapport de la semaine écoulée, régénéré
   Aucune action ne modifie nos prix. */

export async function GET(req: NextRequest) {
  const user = await requireAuth(req);
  if (!user) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const b = boutiqueDeRequete(req);
  try {
    const semaine = req.nextUrl.searchParams.get('semaine');
    if (semaine) {
      const r = await lireRapport(b, semaine);
      return r ? NextResponse.json(r) : NextResponse.json({ error: 'Rapport introuvable' }, { status: 404 });
    }
    return NextResponse.json(await donneesEcranVeille(b));
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Lecture impossible' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const user = await requireAuth(req);
  if (!user) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  let c: any;
  try { c = await req.json(); } catch { return NextResponse.json({ error: 'JSON invalide' }, { status: 400 }); }
  const b = boutiqueDeRequete(req);
  const admin = user.email || user.id;
  const repondre = (r: { ok: boolean }) => NextResponse.json(r, { status: r.ok ? 200 : 400 });
  try {
    switch (c?.action) {
      case 'autoriser':
        if (typeof c.code !== 'string' || typeof c.autoriser !== 'boolean') return NextResponse.json({ error: 'code et autoriser requis' }, { status: 400 });
        return repondre(await autoriserCollecte(b, c.code, c.autoriser, admin));
      case 'verdict':
        if (typeof c.code !== 'string' || typeof c.verdict !== 'string') return NextResponse.json({ error: 'code et verdict requis' }, { status: 400 });
        return repondre(await enregistrerVerdict(b, c.code, c.verdict, typeof c.note === 'string' ? c.note : null, admin));
      case 'cible':
        return repondre(await ajouterCible(b, { competitor_code: String(c.competitor_code || ''), url: String(c.url || ''), product_id: c.product_id || null, sujet_cle: c.sujet_cle || null }, admin));
      case 'retirer_cible':
        return repondre(await retirerCible(b, Number(c.id), admin));
      case 'candidat':
        return repondre(await deciderCandidat(b, String(c.domaine || ''), c.decision, admin));
      case 'positions':
        return NextResponse.json({ ok: true, ...(await calculerPositions(b, new Date())) });
      case 'rapport':
        return NextResponse.json({ ok: true, ...(await genererRapport(b, new Date())) });
      default:
        return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
    }
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Action impossible' }, { status: 500 });
  }
}
