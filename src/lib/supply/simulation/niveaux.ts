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

/**
 * Règles relevées le 6/12/2026 (MASTER_SUPPLY_CHAIN_FINANCE_PLAN.md § 10.5),
 * revérifiées le 7/12/2026 sur les sources officielles (impots.gouv.fr,
 * BOFiP, autoentrepreneur.urssaf.fr, skatteverket.se). Mêmes valeurs que
 * supply.hypotheses_fiscales (309).
 */
export const REGLES_2026: Record<string, RegleFiscale> = {
  // Réformes de la franchise prévues par les LF 2025 et 2026 : non entrées en vigueur (fiche impots.gouv.fr 2026, BOFiP 1/7/2026).
  franchise_tva_seuil: { cle: 'franchise_tva_seuil', valeur: 85000, source: 'impots.gouv.fr, régimes réservés aux petites entreprises 2026 ; BOI-TVA-DECLA-40-10-10-20260701', verifieeLe: '2026-12-07' },
  franchise_tva_majore: { cle: 'franchise_tva_majore', valeur: 93500, source: 'impots.gouv.fr, même fiche 2026 (seuil majoré)', verifieeLe: '2026-12-07' },
  // 188 700 € jusqu'en 2025 ; 203 100 € à partir de 2026. Sortie du régime après deux années consécutives de dépassement.
  micro_plafond_ventes: { cle: 'micro_plafond_ventes', valeur: 203100, source: 'autoentrepreneur.urssaf.fr, « 2026 : modification des seuils »', verifieeLe: '2026-12-07' },
  urssaf_ventes: { cle: 'urssaf_ventes', valeur: 0.123, source: 'autoentrepreneur.urssaf.fr, achat-revente (BIC) 2026', verifieeLe: '2026-12-07' },
  cfp_commercant: { cle: 'cfp_commercant', valeur: 0.001, source: 'service-public.fr F36232', verifieeLe: '2026-12-06' },
  aic_seuil: { cle: 'aic_seuil', valeur: 10000, source: 'CGI art. 256 bis (acquisitions intracommunautaires, régime dérogatoire)', verifieeLe: '2026-12-06', aConfirmer: true },
  ventes_distance_ue: { cle: 'ventes_distance_ue', valeur: 10000, source: 'seuil-ue.ts (ventes à distance dans l’UE)', verifieeLe: '2026-12-06' },
  arbetsgivaravgifter: { cle: 'arbetsgivaravgifter', valeur: 0.3142, source: 'skatteverket.se, arbetsgivaravgifter (taux plein 2026)', verifieeLe: '2026-12-07' },
  // Une page de Skatteverket affiche encore 19,80 % : à confirmer avant toute embauche.
  arbetsgivaravgifter_utlandsk: { cle: 'arbetsgivaravgifter_utlandsk', valeur: 0.188, source: 'skatteverket.se, utländsk arbetsgivare utan fast driftställe : 31,42 % − allmän löneavgift 12,62 % (2026) ; confirmé par le contre-audit du 7/12', verifieeLe: '2026-12-07' },
  skatteavdrag_sans_fskatt: { cle: 'skatteavdrag_sans_fskatt', valeur: 0.30, source: 'skatteverket.se, skatteavdrag med 30 procent', verifieeLe: '2026-12-07' },
  milersattning_sek_km: { cle: 'milersattning_sek_km', valeur: 2.5, source: 'skatteverket.se, belopp och procent 2026 (25 kr/mil, voiture personnelle)', verifieeLe: '2026-12-07' },
  autoliquidation_services_ue: { cle: 'autoliquidation_services_ue', valeur: 0.20, source: 'impots.gouv.fr : en franchise, TVA autoliquidée sur les services achetés dans l’UE', verifieeLe: '2026-12-07' },
};

export type Hypotheses = {
  /** Marchandises SEULES ÷ CA : prix payé en Suède converti en euros, HORS port Suède → France
   *  (compté à part par tauxPortEntrant ; contre-audit N2 du 7/12 : il était compté deux fois).
   *  Attention : le coût du catalogue inclut le port au prorata (règle de prix) ; le diviser par
   *  (1 + tauxPortEntrant) avant de le saisir ici. */
  tauxAchat: number;
  tauxFraisPaiement: number;  // Stripe web mesuré : 2,57 %
  tauxExpedition: number;     // expédition client nette de ce que paie le client, ÷ CA
  tauxEmballage: number;
  chargesFixesMensuelles: number;
  panierMoyen: number;
  valeurTournee: number;      // montant d'achat par tournée
  minutesPreparationCommande: number;
  /** Port Suède → France ÷ valeur des marchandises (mesuré 14,9 % le 11/11/2026). Absent = non modélisé. */
  tauxPortEntrant?: number | null;
  /** Coût fixe d'une tournée : rémunération + kilométrage (S12 acheteuse). Absent = non modélisé. */
  coutFixeTourneeEur?: number | null;
};

export type Simulation = {
  caMensuel: number;
  caAnnuel: number;
  commandesMois: number;
  achatsMois: number;
  tourneesMois: number;
  /** Port entrant + coût fixe des tournées ; null quand aucun des deux n'est fourni. */
  logistiqueEntranteMois: number | null;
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
  const tournees = h.valeurTournee > 0 ? Math.ceil(achats / h.valeurTournee) : 0;
  const port = h.tauxPortEntrant == null ? null : achats * h.tauxPortEntrant;
  const fixeTournees = h.coutFixeTourneeEur == null ? null : tournees * h.coutFixeTourneeEur;
  const logistique = port === null && fixeTournees === null ? null : (port ?? 0) + (fixeTournees ?? 0);
  const marge = ca - achats - variables - urssaf - (logistique ?? 0);
  const nonModelise = [...NON_MODELISE,
    ...(port === null ? ['port Suède → France (fournir tauxPortEntrant)'] : []),
    ...(fixeTournees === null ? ['rémunération et kilométrage des tournées (fournir coutFixeTourneeEur)'] : [])];
  const alertes: Simulation['alertes'] = [];
  if (an > regles.franchise_tva_seuil.valeur) {
    alertes.push({ code: 'tva', regle: 'franchise_tva_seuil',
      message: an > regles.franchise_tva_majore.valeur
        ? 'Franchise de TVA perdue : TVA due sur les ventes, au taux réduit ou à 20 % selon le produit (chocolat, confiserie et produits composés : taux à vérifier produit par produit), prix à revoir'
        : 'Au-dessus du seuil de franchise de TVA, sous le seuil majoré : sortie de franchise l’année suivante' });
  }
  if (an > regles.micro_plafond_ventes.valeur) {
    alertes.push({ code: 'micro', regle: 'micro_plafond_ventes', message: 'Plafond de la micro-entreprise dépassé : sortie du régime après deux années consécutives de dépassement ; structure (EI au réel, EURL, SASU) à étudier' });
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
    tourneesMois: tournees,
    logistiqueEntranteMois: logistique === null ? null : r2(logistique),
    heuresPreparationMois: r2(commandes * h.minutesPreparationCommande / 60),
    urssafMois: r2(urssaf),
    margeContributiveMois: r2(marge),
    resultatMois: r2(marge - h.chargesFixesMensuelles),
    alertes,
    reglesUtilisees: ['urssaf_ventes', 'cfp_commercant', 'franchise_tva_seuil', 'franchise_tva_majore', 'micro_plafond_ventes', 'aic_seuil'],
    nonModelise,
  };
}

/** Chiffre d'affaires mensuel à partir duquel le seuil de franchise de TVA est franchi. */
export const seuilMensuelFranchise = (regles = REGLES_2026) => regles.franchise_tva_seuil.valeur / 12;
