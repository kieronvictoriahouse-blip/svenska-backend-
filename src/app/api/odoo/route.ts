import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { ecrireConfigOdoo, genererJetonRetour, lireConfigOdoo } from '@/lib/odoo/config';
import { piecesEnAttente } from '@/lib/odoo/envoi';
import { adminOuConnecteur } from '@/lib/odoo/acces';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* Comptabilité → Odoo : réglages, état des envois, retour d'Odoo
   (pièces confirmées, anomalies, factures fournisseurs reçues). */

// Lecture : l'admin, ou la tâche Claude qui suit la reprise des pièces.
export async function GET(req: NextRequest) {
  if (!await adminOuConnecteur(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  try {
    const cfg = await lireConfigOdoo();
    const [attente, { data: envois }, { data: fournisseurs }, { data: annulees }] = await Promise.all([
      piecesEnAttente(cfg).catch(() => []),
      supabaseAdmin.from('odoo_envois')
        .select('type_piece, piece_id, numero, date_piece, montant, statut, tentatives, derniere_erreur, envoye_le, odoo_id, odoo_numero, odoo_etat, odoo_paiement, odoo_anomalie, odoo_vu_le')
        .order('date_piece', { ascending: false }).order('numero', { ascending: false }).limit(2000),
      supabaseAdmin.from('odoo_factures_fournisseurs').select('*')
        .order('date_facture', { ascending: false }).limit(100),
      /* Factures passées en test APRÈS leur envoi : Odoo les garde, il
         faut les annuler là-bas aussi. */
      supabaseAdmin.from('invoices').select('id, number').eq('status', 'cancelled').limit(500),
    ]);
    const liste = envois || [];
    const envoyees = new Set(liste.filter(e => e.statut === 'envoye').map(e => e.piece_id));
    const compte = (f: (e: any) => boolean) => liste.filter(f).length;
    return NextResponse.json({
      config: {
        actif: cfg.actif, aliasVentes: cfg.aliasVentes, aliasAchats: cfg.aliasAchats, aliasStripe: cfg.aliasStripe,
        depuis: cfg.depuis, url: cfg.url, jetonRetour: cfg.jetonRetour, dernierRetour: cfg.dernierRetour,
      },
      compteurs: {
        enAttente: attente.length,
        envoyees: compte(e => e.statut === 'envoye'),
        erreurs: compte(e => e.statut === 'erreur'),
        confirmees: compte(e => e.odoo_etat === 'posted'),
        brouillons: compte(e => e.statut === 'envoye' && e.odoo_id && e.odoo_etat === 'draft'),
        introuvables: compte(e => e.statut === 'envoye' && e.odoo_vu_le && !e.odoo_id),
        anomalies: compte(e => !!e.odoo_anomalie),
      },
      prochaines: attente.slice(0, 10),
      erreurs: liste.filter(e => e.statut === 'erreur').slice(0, 20),
      anomalies: liste.filter(e => e.odoo_anomalie).slice(0, 50),
      recentes: liste.filter(e => e.statut === 'envoye').slice(0, 30),
      annuleesApresEnvoi: (annulees || []).filter(f => envoyees.has(f.id)).map(f => f.number),
      fournisseurs: fournisseurs || [],
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || String(e) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  try {
    switch (body?.action) {
      case 'config': {
        await ecrireConfigOdoo({
          aliasVentes: typeof body.aliasVentes === 'string' ? body.aliasVentes : undefined,
          aliasAchats: typeof body.aliasAchats === 'string' ? body.aliasAchats : undefined,
          aliasStripe: typeof body.aliasStripe === 'string' ? body.aliasStripe : undefined,
          depuis: typeof body.depuis === 'string' ? body.depuis : undefined,
          actif: typeof body.actif === 'boolean' ? body.actif : undefined,
          url: typeof body.url === 'string' ? body.url : undefined,
        });
        return NextResponse.json({ ok: true });
      }
      case 'jeton': {
        /* Montré une seule fois : il remplace le précédent, que la tâche
           Claude ne pourra plus utiliser. */
        return NextResponse.json({ ok: true, jeton: await genererJetonRetour() });
      }
      case 'renvoyer': {
        // Remet une pièce dans la file : elle repartira au prochain envoi.
        const { type_piece, piece_id } = body;
        if (!['facture', 'avoir', 'achat'].includes(type_piece) || typeof piece_id !== 'string') {
          return NextResponse.json({ error: 'Pièce invalide' }, { status: 400 });
        }
        const { error } = await supabaseAdmin.from('odoo_envois')
          .update({ statut: 'erreur', tentatives: 0, derniere_erreur: 'Renvoi demandé', odoo_id: null, odoo_etat: null, odoo_anomalie: null, updated_at: new Date().toISOString() })
          .eq('type_piece', type_piece).eq('piece_id', piece_id);
        if (error) throw new Error(error.message);
        return NextResponse.json({ ok: true });
      }
      default:
        return NextResponse.json({ error: 'Action inconnue' }, { status: 400 });
    }
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || String(e) }, { status: 400 });
  }
}
