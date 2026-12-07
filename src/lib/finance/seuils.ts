import { REGLES_2026 } from '@/lib/supply/simulation/niveaux';

/* ═══════════════════════════════════════════════════════════════
   SEUILS DES ÉCRANS DE COMPTABILITÉ, PAR ANNÉE CIVILE

   Micro-entreprise, ventes de marchandises : plafond de chiffre
   d'affaires (CGI art. 50-0) et seuil de la franchise en base de TVA
   (CGI art. 293 B). Ce sont des jauges d'information : aucune
   déclaration, aucune écriture.

   À partir de 2026 : une seule source, les règles datées du moteur
   Supply (REGLES_2026, mêmes valeurs que supply.hypotheses_fiscales,
   migration 309), relevées le 7/12/2026 sur les sources officielles.
   Jusqu'en 2025 : les seuils du barème 2023-2025 (BOI-BAREME-000036),
   que les écrans affichaient déjà. Les seuils sont revus tous les trois
   ans (prochaine révision au 1/1/2029) : à revérifier à ce moment-là.
   ═══════════════════════════════════════════════════════════════ */

export type SeuilsComptables = {
  /** Plafond de chiffre d'affaires micro-entreprise (ventes de marchandises), en euros. */
  plafondMicro: number;
  /** Seuil de base de la franchise de TVA (livraisons de biens), en euros. */
  franchiseTva: number;
};

const BAREME_2023_2025: SeuilsComptables = { plafondMicro: 188_700, franchiseTva: 91_900 };

export function seuilsComptables(annee: number): SeuilsComptables {
  if (Number.isFinite(annee) && annee >= 2026) {
    return {
      plafondMicro: REGLES_2026.micro_plafond_ventes.valeur,
      franchiseTva: REGLES_2026.franchise_tva_seuil.valeur,
    };
  }
  return { ...BAREME_2023_2025 };
}
