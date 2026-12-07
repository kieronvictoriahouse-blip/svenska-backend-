import { jourDe } from '@/lib/growth/moteurs/pie/commun';
import type { ContexteTache, ResultatTache, Tache } from '@/lib/growth/types';
import { supabaseAdmin } from '@/lib/supabase';
import { lignesPrixFournisseurs, type SaisiePrixBrute, type TicketBrut } from '../fournisseurs/prix';
import { ecrireFaits, type FaitNouveau, mesure, supplyDb, toutLire, verifier } from '../db';
import { type BonAchat, ecartModele, tourneesReelles } from '../transport/reel';

/* ═══════════════════════════════════════════════════════════════
   TÂCHE S04 · HISTORIQUE DES PRIX FOURNISSEURS

   Lecture : tickets de caisse validés (public.purchase_tickets) et
   relevés de prix de l'assistant d'achat (supply.saisies_terrain).
   Écriture : supply.prix_fournisseurs seulement (historique, sans
   suppression). Aucun produit, aucun coût, aucune commande n'est touché.
   ═══════════════════════════════════════════════════════════════ */

async function prixFournisseurs(ctx: ContexteTache): Promise<ResultatTache> {
  const [tickets, saisies] = await Promise.all([
    toutLire<TicketBrut>((de, a) => supabaseAdmin.from('purchase_tickets')
      .select('id, store, purchased_at, currency, exchange_rate, status, lines').eq('status', 'validated')
      .order('id').range(de, a), 'tickets de caisse'),
    toutLire<SaisiePrixBrute>((de, a) => supplyDb().from('saisies_terrain')
      .select('cle_client, type, product_id, valeur, unite, saisie_le').eq('boutique_id', ctx.boutique).eq('type', 'prix')
      .order('cle_client').range(de, a), 'relevés de l’assistant'),
  ]);
  const lignes = lignesPrixFournisseurs(tickets, saisies, jourDe).map(l => ({ boutique_id: ctx.boutique, ...l }));
  const compteurs = {
    tickets: tickets.length,
    releves_assistant: saisies.length,
    lignes: lignes.length,
    produits: new Set(lignes.map(l => l.product_id)).size,
  };
  // S05 : port réel de la dernière tournée qui en porte (bons d'achat), rapporté aux marchandises.
  const bons = await toutLire((de, a) => supabaseAdmin.from('purchase_orders').select('number, status, supplier_name, subtotal, shipping, created_at')
    .order('created_at').range(de, a), 'bons d’achat');
  const tournees = tourneesReelles(bons.map((b: any): BonAchat => ({ numero: b.number, statut: b.status, fournisseur: b.supplier_name || '—',
    creeLe: String(b.created_at).slice(0, 10), sousTotalEur: b.subtotal == null ? null : Number(b.subtotal), portEur: b.shipping == null ? null : Number(b.shipping) })));
  const ref = tournees.find(t => t.tauxPort !== null);
  const faits: FaitNouveau[] = ref ? [mesure('transport', 'transport.entrant.taux_port_reel', Math.round((ref.tauxPort as number) * 1000) / 10, 'bons d’achat (port saisi)', 'B',
    { du: ref.du, au: ref.au, bons: ref.bons, marchandises_eur: ref.marchandisesEur, port_eur: ref.portEur, modele: ecartModele(ref), tournees_sans_port: tournees.filter(t => t.portEur === null).length }, ref.au)] : [];
  if (ctx.simulation) return { statut: 'ok', message: 'simulation : rien écrit', compteurs };
  for (let i = 0; i < lignes.length; i += 500) {
    verifier(await supplyDb().from('prix_fournisseurs')
      .upsert(lignes.slice(i, i + 500), { onConflict: 'boutique_id,product_id,magasin,releve_le,source_ref' }), 'prix fournisseurs');
  }
  await ecrireFaits(ctx.boutique, faits, ctx.maintenant);
  return { statut: 'ok', compteurs };
}

export const TACHES_SUPPLY_ACHATS: Record<string, Tache> = {
  'supply.prix_fournisseurs': prixFournisseurs,
};
