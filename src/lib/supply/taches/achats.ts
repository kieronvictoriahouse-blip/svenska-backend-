import { jourDe } from '@/lib/growth/moteurs/pie/commun';
import type { ContexteTache, ResultatTache, Tache } from '@/lib/growth/types';
import { supabaseAdmin } from '@/lib/supabase';
import { lignesPrixFournisseurs, type SaisiePrixBrute, type TicketBrut } from '../fournisseurs/prix';
import { supplyDb, toutLire, verifier } from '../db';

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
  if (ctx.simulation) return { statut: 'ok', message: 'simulation : rien écrit', compteurs };
  for (let i = 0; i < lignes.length; i += 500) {
    verifier(await supplyDb().from('prix_fournisseurs')
      .upsert(lignes.slice(i, i + 500), { onConflict: 'boutique_id,product_id,magasin,releve_le,source_ref' }), 'prix fournisseurs');
  }
  return { statut: 'ok', compteurs };
}

export const TACHES_SUPPLY_ACHATS: Record<string, Tache> = {
  'supply.prix_fournisseurs': prixFournisseurs,
};
