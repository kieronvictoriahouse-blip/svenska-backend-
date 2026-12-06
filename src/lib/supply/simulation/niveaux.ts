/* ═══════════════════════════════════════════════════════════════
   S12 · SIMULATIONS DE CHIFFRE D'AFFAIRES MENSUEL

   Calcul déterministe, par niveau de chiffre d'affaires, à partir
   d'hypothèses économiques (mesurées sur l'activité) et de règles
   fiscales DATÉES, chacune avec sa source officielle. Une règle plus
   vieille que 90 jours est signalée « à revérifier ».

   Aucune déclaration, aucun choix de statut : ce sont des scénarios.
   ═══════════════════════════════════════════════════════════════ */

export const NIVEAUX = [1500, 2500, 3500, 5000, 7500, 10000, 15000, 20000, 25000, 50000] as const;

export type RegleFiscale = { cle: string; valeur: number; source: string; verifieeLe: string; aConfirmer?: boolean };

/** Règles relevées le 6/12/2026 (MASTER_SUPPLY_CHAIN_FINANCE_PLAN.md § 10.5). */
export const REGLES_2026: Record<string, RegleFiscale> = {
  // À confirmer tant que la loi de finances 2026 n'a pas été relue (contre-audit du 6/12).
  franchise_tva_seuil: { cle: 'franchise_tva_seuil', valeur: 85000, source: 'service-public.fr (franchise en base de TVA, ventes de marchandises)', verifieeLe: '2026-12-06', aConfirmer: true },
  franchise_tva_majore: { cle: 'franchise_tva_majore', valeur: 93500, source: 'service-public.fr (seuil majoré)', verifieeLe: '2026-12-06', aConfirmer: true },
  micro_plafond_ventes: { cle: 'micro_plafond_ventes', valeur: 188700, source: 'service-public.fr (plafond micro-entreprise, ventes)', verifieeLe: '2026-12-06', aConfirmer: true },
  urssaf_ventes: { cle: 'urssaf_ventes', valeur: 0.123, source: 'service-public.fr F36232', verifieeLe: '2026-12-06' },
  cfp_commercant: { cle: 'cfp_commercant', valeur: 0.001, source: 'service-public.fr F36232', verifieeLe: '2026-12-06' },
  aic_seuil: { cle: 'aic_seuil', valeur: 10000, source: 'CGI art. 256 bis (acquisitions intracommunautaires, régime dérogatoire)', verifieeLe: '2026-12-06', aConfirmer: true },
  ventes_distance_ue: { cle: 'ventes_distance_ue', valeur: 10000, source: 'seuil-ue.ts (ventes à distance dans l’UE)', verifieeLe: '2026-12-06' },
  arbetsgivaravgifter: { cle: 'arbetsgivaravgifter', valeur: 0.3142, source: 'Skatteverket 2026', verifieeLe: '2026-12-06', aConfirmer: true },
};

export type Hypotheses = {
  tauxAchat: number;          // coût des marchandises ÷ CA (transport entrant compris)
  tauxFraisPaiement: number;  // Stripe web mesuré : 2,57 %
  tauxExpedition: number;     // expédition client nette de ce que paie le client, ÷ CA
  tauxEmballage: number;
  chargesFixesMensuelles: number;
  panierMoyen: number;
  valeurTournee: number;      // montant d'achat par tournée
  minutesPreparationCommande: number;
};

export type Simulation = {
  caMensuel: number;
  caAnnuel: number;
  commandesMois: number;
  achatsMois: number;
  tourneesMois: number;
  heuresPreparationMois: number;
  urssafMois: number;
  margeContributiveMois: number;
  resultatMois: number;
  alertes: Array<{ code: string; message: string; regle: string }>;
  reglesUtilisees: string[];
  /** Ce que le résultat ne compte pas (à lire avant toute décision). */
  nonModelise: string[];
};

export const NON_MODELISE = [
  'impôt sur le revenu (versement libératoire ou barème) : résultat avant impôt',
  'TVA sur les ventes après sortie de franchise : signalée, non chiffrée',
];

const r2 = (n: number) => Math.round(n * 100) / 100;

export function simuler(caMensuel: number, h: Hypotheses, regles = REGLES_2026, aujourdhui = '2026-12-06'): Simulation {
  const ca = caMensuel, an = ca * 12;
  const achats = ca * h.tauxAchat;
  const urssaf = ca * (regles.urssaf_ventes.valeur + regles.cfp_commercant.valeur);
  const variables = ca * (h.tauxFraisPaiement + h.tauxExpedition + h.tauxEmballage);
  const marge = ca - achats - variables - urssaf;
  const alertes: Simulation['alertes'] = [];
  if (an > regles.franchise_tva_seuil.valeur) {
    alertes.push({ code: 'tva', regle: 'franchise_tva_seuil',
      message: an > regles.franchise_tva_majore.valeur
        ? 'Franchise de TVA perdue : TVA due sur les ventes, au taux réduit ou à 20 % selon le produit (chocolat, confiserie et produits composés : taux à vérifier produit par produit), prix à revoir'
        : 'Au-dessus du seuil de franchise de TVA, sous le seuil majoré : sortie de franchise l’année suivante' });
  }
  if (an > regles.micro_plafond_ventes.valeur) {
    alertes.push({ code: 'micro', regle: 'micro_plafond_ventes', message: 'Plafond de la micro-entreprise dépassé : changement de structure (EURL, SASU) à étudier' });
  }
  // Scénario seulement : le seuil réel se mesure sur les achats UE cumulés de l'année civile (fait achats.ue_annee, S04).
  if (achats * 12 > regles.aic_seuil.valeur) {
    alertes.push({ code: 'aic', regle: 'aic_seuil', message: 'À ce niveau, achats dans l’UE au-delà de 10 000 € par an : régime de TVA des acquisitions à confirmer auprès du SIE (le suivi réel est le cumul de l’année civile)' });
  }
  for (const r of Object.values(regles)) {
    const age = (Date.parse(aujourdhui) - Date.parse(r.verifieeLe)) / 86_400_000;
    if (age > 90) alertes.push({ code: 'regle_ancienne', regle: r.cle, message: `Règle « ${r.cle} » vérifiée il y a plus de 90 jours` });
    else if (r.aConfirmer && alertes.some(a => a.regle === r.cle)) {
      alertes.push({ code: 'regle_a_confirmer', regle: r.cle, message: `Valeur de « ${r.cle} » à confirmer sur la source officielle` });
    }
  }
  const commandes = h.panierMoyen > 0 ? ca / h.panierMoyen : 0;
  return {
    caMensuel: ca, caAnnuel: an,
    commandesMois: Math.round(commandes),
    achatsMois: r2(achats),
    tourneesMois: h.valeurTournee > 0 ? Math.ceil(achats / h.valeurTournee) : 0,
    heuresPreparationMois: r2(commandes * h.minutesPreparationCommande / 60),
    urssafMois: r2(urssaf),
    margeContributiveMois: r2(marge),
    resultatMois: r2(marge - h.chargesFixesMensuelles),
    alertes,
    reglesUtilisees: ['urssaf_ventes', 'cfp_commercant', 'franchise_tva_seuil', 'franchise_tva_majore', 'micro_plafond_ventes', 'aic_seuil'],
    nonModelise: [...NON_MODELISE],
  };
}

/** Chiffre d'affaires mensuel à partir duquel le seuil de franchise de TVA est franchi. */
export const seuilMensuelFranchise = (regles = REGLES_2026) => regles.franchise_tva_seuil.valeur / 12;
