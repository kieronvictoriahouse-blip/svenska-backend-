import { growthDb } from '@/lib/growth/db';
import { lireReglages } from '@/lib/growth/config';
import type { MotifNonGenere, ReponseReservation, StockageIA } from './types';

/* Stockage de la passerelle dans le schéma growth (migration 113) :
   réglages ia.*, réservation, règlement et refus, toujours par les
   fonctions SQL qui tiennent les règles de budget. */

const rpc = async (nom: string, args: Record<string, unknown>) => {
  const { data, error } = await growthDb().rpc(nom, args);
  if (error) throw new Error(`${nom} : ${error.message}`);
  return data;
};

export const stockageSupabase: StockageIA = {
  async lireReglages(boutique) {
    const tous = await lireReglages(boutique);
    return Object.fromEntries(Object.entries(tous).filter(([k]) => k.startsWith('ia.')));
  },

  async reserver(r): Promise<ReponseReservation> {
    const j = (await rpc('ia_reserver', {
      p_boutique: r.boutique, p_engine: r.engine, p_task: r.tache, p_model: r.modele,
      p_input_tokens_est: r.jetons_entree_est, p_max_tokens: r.max_tokens, p_estimate: r.estimation_usd,
      p_price: { entree_usd_par_mtok: r.tarif.entree_usd_par_mtok, sortie_usd_par_mtok: r.tarif.sortie_usd_par_mtok, verifie_le: r.tarif.verifie_le },
    })) as any;
    if (j?.ok === true && Number.isFinite(Number(j.id))) return { ok: true, id: Number(j.id), reste_usd: Number(j.reste_usd) };
    return { ok: false, motif: (j?.motif || 'erreur_interne') as MotifNonGenere, id: j?.id ?? null };
  },

  async regler(id, r) {
    await rpc('ia_regler', {
      p_id: id, p_status: r.statut, p_input_tokens: r.jetons_entree, p_output_tokens: r.jetons_sortie,
      p_cost: r.cout_usd, p_duration_ms: r.duree_ms,
    });
  },

  async refuser(r) {
    const id = await rpc('ia_refuser', { p_boutique: r.boutique, p_engine: r.engine, p_task: r.tache, p_reason: r.motif, p_model: r.modele ?? null });
    return Number.isFinite(Number(id)) ? Number(id) : null;
  },

  async motifMoteur(r) {
    const m = await rpc('ia_motif_moteur', { p_boutique: r.boutique, p_engine: r.engine, p_task: r.tache });
    return typeof m === 'string' ? m : null;
  },

  async lireCache(r) {
    return (await rpc('ia_cache_lire', { p_boutique: r.boutique, p_cle: r.cle, p_engine: r.engine, p_task: r.tache })) ?? null;
  },

  async ecrireCache(r) {
    await rpc('ia_cache_ecrire', {
      p_boutique: r.boutique, p_cle: r.cle, p_engine: r.engine, p_task: r.tache, p_model: r.modele,
      p_sortie: r.sortie, p_usage_id: r.usage_id, p_jours: r.jours,
    });
  },
};
