import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { secretServeur } from '@/lib/secret-interne';
import { envoyerCourrielFacture } from '@/lib/conversion/courriel-facture';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const { order_id, secret } = await req.json();

  /* Deux appelants légitimes, deux preuves différentes :
     — le webhook Stripe, qui s'appelle lui-même avec le secret interne
       et n'a pas de session admin ;
     — le back-office, qui envoie une facture à la main avec son jeton.
     Exiger le jeton pour les deux aurait coupé l'envoi automatique. */
  /* Le dépôt est public : l'ancien repli codé en dur était un secret
     public. Même dérivation que l'appelant (webhook Stripe), usage
     'facture-interne' — les deux doivent rester identiques. */
  const interne = typeof secret === 'string' && secret.length > 0 && secret === secretServeur('INTERNAL_SECRET', 'facture-interne');
  if (!interne && !await requireAuth(req)) {
    return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  }
  if (!order_id) {
    return NextResponse.json({ error: 'order_id requis' }, { status: 400 });
  }

  try {
    const resultat = await envoyerCourrielFacture(order_id);
    if (resultat === 'facture_absente') return NextResponse.json({ error: 'Facture introuvable' }, { status: 404 });
    if (resultat === 'adresse_absente') return NextResponse.json({ error: 'Email client manquant' }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (err: any) {
    console.error('[send-invoice-email]', err.message);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
