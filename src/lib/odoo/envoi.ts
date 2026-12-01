import { supabaseAdmin } from '@/lib/supabase';
import { generateInvoicePdf } from '@/lib/invoice-pdf';
import { sendEmail } from '@/lib/email-send';
import { getWlConfig } from '@/lib/mailer';
import { logSystemEvent } from '@/lib/system-events';
import { toutLire } from '@/lib/finance/tout-lire';
import { lireConfigOdoo, type ConfigOdoo } from './config';
import { montantPieceAchat, pieceAchatDeTicket, pdfPieceAchat } from './piece-achat';

/* ═══════════════════════════════════════════════════════════════
   ENVOI DES PIÈCES VERS ODOO (back-office → Odoo)

   Une pièce = un e-mail = une seule pièce jointe : le PDF Factur-X.
   Odoo crée une écriture par pièce jointe reçue sur l'adresse d'un
   journal ; deux fichiers donneraient deux factures.

   Chaque pièce est d'abord RÉSERVÉE dans odoo_envois (statut en_cours)
   puis envoyée : le cron et le bouton du back-office peuvent tourner en
   même temps sans envoyer deux fois la même. Une réservation restée en
   cours plus de 30 min (fonction coupée) est reprise ; une pièce en
   erreur est retentée jusqu'à 5 fois, puis signalée.
   ═══════════════════════════════════════════════════════════════ */

export type TypePiece = 'facture' | 'avoir' | 'achat';
export type Piece = { type: TypePiece; id: string; numero: string; date: string; montant: number };

const MAX_TENTATIVES = 5;
const BLOCAGE_MS = 30 * 60 * 1000;

/* Statuts de facture qui ne partent pas : brouillon (commande manuelle
   pas encore payée — elle partira une fois émise) et annulée (commande
   de test). Une facture remboursée reste une facture émise. */
const NON_EMISES = new Set(['draft', 'cancelled']);

const LIBELLE: Record<TypePiece, string> = { facture: 'Facture', avoir: 'Avoir', achat: "Pièce d'achat" };

type Envoi = { id: string; type_piece: TypePiece; piece_id: string; statut: string; tentatives: number; updated_at: string };

async function lireEnvois(): Promise<Map<string, Envoi>> {
  const rows = await toutLire<Envoi>(() => supabaseAdmin.from('odoo_envois')
    .select('id, type_piece, piece_id, statut, tentatives, updated_at').order('id'));
  return new Map(rows.map(r => [`${r.type_piece}:${r.piece_id}`, r]));
}

const aFaire = (e: Envoi | undefined) => {
  if (!e) return true;
  if (e.statut === 'envoye') return false;
  if (e.statut === 'erreur') return e.tentatives < MAX_TENTATIVES;
  return Date.now() - new Date(e.updated_at).getTime() > BLOCAGE_MS;
};

/** Toutes les pièces émises depuis la date de départ et pas encore dans Odoo. */
export async function piecesEnAttente(cfg: ConfigOdoo): Promise<Piece[]> {
  const envois = await lireEnvois();
  const pieces: Piece[] = [];

  if (cfg.aliasVentes) {
    const factures = await toutLire<any>(() => supabaseAdmin.from('invoices')
      .select('id, number, date, status, total_ttc').gte('date', cfg.depuis)
      .order('date', { ascending: true }).order('number', { ascending: true }));
    for (const f of factures) {
      if (NON_EMISES.has(f.status) || !f.number) continue;
      const type: TypePiece = f.status === 'avoir' || Number(f.total_ttc) < 0 ? 'avoir' : 'facture';
      if (!aFaire(envois.get(`${type}:${f.id}`))) continue;
      pieces.push({ type, id: f.id, numero: f.number, date: f.date, montant: Math.abs(Number(f.total_ttc) || 0) });
    }
  }

  if (cfg.aliasAchats) {
    const tickets = await toutLire<any>(() => supabaseAdmin.from('purchase_tickets')
      .select('id, purchased_at, status, purchase_order_id, created_at, lines, currency, exchange_rate').eq('status', 'validated')
      .not('purchase_order_id', 'is', null).order('created_at', { ascending: true }).order('id'));
    const recents = tickets.filter(t => String(t.purchased_at || t.created_at || '').slice(0, 10) >= cfg.depuis);
    const ids = recents.map(t => t.purchase_order_id);
    const numeros = new Map<string, any>();
    for (let i = 0; i < ids.length; i += 200) {
      const { data } = await supabaseAdmin.from('purchase_orders').select('id, number').in('id', ids.slice(i, i + 200));
      for (const po of data || []) numeros.set(po.id, po);
    }
    for (const t of recents) {
      if (!aFaire(envois.get(`achat:${t.id}`))) continue;
      const po = numeros.get(t.purchase_order_id);
      if (!po?.number) continue;
      pieces.push({ type: 'achat', id: t.id, numero: po.number, date: String(t.purchased_at || t.created_at).slice(0, 10), montant: montantPieceAchat(t) });
    }
  }

  /* Ordre chronologique ; le même jour, la facture avant son avoir. */
  const rang: Record<TypePiece, number> = { facture: 0, avoir: 1, achat: 2 };
  return pieces.sort((a, b) => a.date.localeCompare(b.date) || rang[a.type] - rang[b.type] || a.numero.localeCompare(b.numero));
}

/** Réserve la pièce ; null si un autre envoi la tient déjà. */
async function reserver(p: Piece): Promise<{ id: string; tentatives: number } | null> {
  const { data: existant } = await supabaseAdmin.from('odoo_envois')
    .select('id, statut, tentatives, updated_at').eq('type_piece', p.type).eq('piece_id', p.id).maybeSingle();
  const maintenant = new Date().toISOString();
  const champs = { numero: p.numero, date_piece: p.date, montant: p.montant, statut: 'en_cours', updated_at: maintenant };
  if (!existant) {
    const { data, error } = await supabaseAdmin.from('odoo_envois')
      .insert({ type_piece: p.type, piece_id: p.id, ...champs, tentatives: 1 }).select('id, tentatives').single();
    return error ? null : data;
  }
  if (!aFaire(existant as Envoi)) return null;
  /* Mise à jour conditionnée à la date lue : si un autre envoi l'a
     réservée entre-temps, rien n'est mis à jour et on passe. */
  const { data } = await supabaseAdmin.from('odoo_envois')
    .update({ ...champs, tentatives: (existant.tentatives || 0) + 1 })
    .eq('id', existant.id).eq('updated_at', existant.updated_at).select('id, tentatives');
  return data?.[0] || null;
}

async function pieceJointe(p: Piece, wl: Record<string, any>): Promise<{ filename: string; content: Buffer }> {
  if (p.type !== 'achat') {
    const { buffer } = await generateInvoicePdf(p.id);
    return { filename: `${p.type}-${p.numero}.pdf`, content: buffer };
  }
  const { data: ticket, error } = await supabaseAdmin.from('purchase_tickets').select('*').eq('id', p.id).single();
  if (error || !ticket) throw new Error('Ticket introuvable');
  const piece = pieceAchatDeTicket(ticket, p.numero, wl);
  return { filename: `achat-${p.numero}.pdf`, content: await pdfPieceAchat(piece) };
}

/** 'envoye', 'pris' (un autre envoi la tient) ou le message d'erreur. */
async function envoyerPiece(p: Piece, cfg: ConfigOdoo, wl: Record<string, any>, from: string): Promise<'envoye' | 'pris' | { erreur: string }> {
  const resa = await reserver(p);
  if (!resa) return 'pris';
  try {
    const pj = await pieceJointe(p, wl);
    const destinataire = p.type === 'achat' ? cfg.aliasAchats : cfg.aliasVentes;
    await sendEmail({
      from,
      to: destinataire,
      subject: `${LIBELLE[p.type]} ${p.numero}`,
      html: `<p>${LIBELLE[p.type]} ${p.numero} du ${p.date}, envoyée automatiquement par le back-office pour la comptabilité.</p>`,
      attachments: [pj],
    }, wl);
    await supabaseAdmin.from('odoo_envois').update({
      statut: 'envoye', envoye_le: new Date().toISOString(), derniere_erreur: null, updated_at: new Date().toISOString(),
    }).eq('id', resa.id);
    return 'envoye';
  } catch (e: any) {
    const message = String(e?.message || e).slice(0, 500);
    await supabaseAdmin.from('odoo_envois').update({
      statut: 'erreur', derniere_erreur: message, updated_at: new Date().toISOString(),
    }).eq('id', resa.id);
    if (resa.tentatives >= MAX_TENTATIVES) {
      await logSystemEvent({ source: 'odoo-envoi', message: `${LIBELLE[p.type]} ${p.numero} non envoyée à Odoo après ${MAX_TENTATIVES} essais`, context: { erreur: message, piece: p.id } });
    }
    return { erreur: message };
  }
}

export type BilanLot = {
  actif: boolean;
  envoyes: number;
  erreurs: { numero: string; message: string }[];
  restants: number;
  message?: string;
};

/** Envoie au plus `limite` pièces, dans le temps imparti. */
export async function envoyerLot(limite = 15, budgetMs = 45000): Promise<BilanLot> {
  const debut = Date.now();
  const cfg = await lireConfigOdoo();
  if (!cfg.actif) return { actif: false, envoyes: 0, erreurs: [], restants: 0, message: 'Connecteur Odoo désactivé' };
  if (!cfg.aliasVentes && !cfg.aliasAchats) return { actif: true, envoyes: 0, erreurs: [], restants: 0, message: 'Aucune adresse d’import Odoo renseignée' };

  const wl = await getWlConfig();
  const from = wl.smtp_from || process.env.SMTP_FROM || process.env.RESEND_FROM || '';
  if (!from) return { actif: true, envoyes: 0, erreurs: [], restants: 0, message: 'Aucune adresse d’expédition e-mail configurée' };

  const pieces = await piecesEnAttente(cfg);
  let envoyes = 0;
  const erreurs: BilanLot['erreurs'] = [];
  let traitees = 0;
  for (const p of pieces) {
    if (traitees >= limite || Date.now() - debut > budgetMs) break;
    traitees++;
    const r = await envoyerPiece(p, cfg, wl, from);
    if (r === 'envoye') envoyes++;
    else if (r !== 'pris') erreurs.push({ numero: p.numero, message: r.erreur });
  }
  return { actif: true, envoyes, erreurs, restants: Math.max(0, pieces.length - traitees) };
}
