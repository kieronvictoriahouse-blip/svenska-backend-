import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { lireReglages } from '@/lib/growth/config';
import { demander, variableCleIA } from '@/lib/ia';
import { demandeEssai } from '@/lib/ia/essai';
import { masquerSecrets } from '@/lib/ia/passerelle';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/* Croissance → passerelle IA (administrateur seulement).
   GET  : nom de la variable de clé lue par ce déploiement (jamais sa
          valeur) et état du réglage ia.actif.
   POST : essai de connexion, un seul appel minimal par la passerelle
          (lib/ia/essai.ts), compté dans l'enveloppe Growth et journalisé.
   Ni la clé ni le texte envoyé ne sortent de cette route. */

export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  try {
    const reglages = await lireReglages(boutiqueDeRequete(req));
    return NextResponse.json({ variable_cle: variableCleIA(), actif: reglages['ia.actif'] === true });
  } catch (e: any) {
    return NextResponse.json({ error: masquerSecrets(e?.message || 'Lecture impossible', process.env) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  try {
    const r = await demander(demandeEssai(boutiqueDeRequete(req)));
    if (r.statut === 'genere') {
      return NextResponse.json({ statut: r.statut, modele: r.modele, cout_usd: r.cout_usd, usage_id: r.usage_id, depuis_cache: r.depuis_cache });
    }
    return NextResponse.json({ statut: r.statut, motif: r.motif, detail: r.detail, usage_id: r.usage_id ?? null });
  } catch (e: any) {
    return NextResponse.json({ error: masquerSecrets(e?.message || 'Essai impossible', process.env) }, { status: 500 });
  }
}
