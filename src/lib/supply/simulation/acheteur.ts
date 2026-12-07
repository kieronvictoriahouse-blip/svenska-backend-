import { REGLES_2026, type RegleFiscale } from './niveaux';

/* ═══════════════════════════════════════════════════════════════
   S12 · RÉMUNÉRER LA PERSONNE QUI ACHÈTE EN SUÈDE : TROIS FORMULES

   Scénario du brief : 500 kr par déplacement, kilométrage à part.
   Règles datées et sourcées (skatteverket.se, impots.gouv.fr, revues le
   7/12/2026). Aucune déclaration, aucun contrat, aucun paiement : c'est
   un comparatif pour décider, à valider avec un comptable ou Skatteverket.

   · fskatt : la personne facture comme entreprise (F-skatt). Pas de
     cotisations côté boutique ; en franchise de TVA, la TVA française
     sur un service acheté dans l'UE est autoliquidée et NON déductible
     (+20 %), avec un numéro de TVA intracommunautaire.
   · salarie : employeur étranger sans établissement stable en Suède ;
     inscription comme employeur, cotisations patronales au taux des
     employeurs étrangers, retenue d'impôt (30 % sans autre décision),
     déclaration mensuelle. L'indemnité kilométrique jusqu'à 25 kr/mil
     est non imposable et sans cotisations.
   · socialavgiftsavtal : même chose, mais la personne déclare et paie
     elle-même les cotisations (accord) ; la retenue d'impôt reste due
     par l'employeur.
   ═══════════════════════════════════════════════════════════════ */

export type EntreeAcheteur = {
  remunerationSek: number;   // par déplacement
  kmParTournee: number;
  fraisSek: number;          // frais remboursés sur justificatif, par déplacement
  tourneesParMois: number;
  sekParEur: number;
};

export type ModeAcheteur = 'fskatt' | 'salarie' | 'socialavgiftsavtal';

export type ResultatAcheteur = {
  mode: ModeAcheteur;
  coutTourneeSek: number;
  coutTourneeEur: number;
  coutMensuelEur: number;
  /** Net perçu par la personne, avant son impôt final ; null quand il dépend de sa propre entreprise (F-skatt). */
  netTourneeSek: number | null;
  detail: Record<string, number>;
  obligations: string[];
  reglesUtilisees: string[];
  aConfirmer: string[];
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export function comparerAcheteur(e: EntreeAcheteur, regles: Record<string, RegleFiscale> = REGLES_2026): ResultatAcheteur[] {
  const mil = regles.milersattning_sek_km.valeur;
  const kmSek = e.kmParTournee * mil;
  const fin = (mode: ModeAcheteur, coutSek: number, netSek: number | null, detail: Record<string, number>, obligations: string[], utilisees: string[]): ResultatAcheteur => ({
    mode, coutTourneeSek: r2(coutSek), coutTourneeEur: r2(coutSek / e.sekParEur), coutMensuelEur: r2(coutSek / e.sekParEur * e.tourneesParMois),
    netTourneeSek: netSek === null ? null : r2(netSek), detail,
    obligations, reglesUtilisees: utilisees, aConfirmer: utilisees.filter(c => regles[c]?.aConfirmer),
  });

  // F-skatt : facture = rémunération + kilométrage convenu + frais ; TVA française autoliquidée non déductible.
  const facture = e.remunerationSek + kmSek + e.fraisSek;
  const tva = facture * regles.autoliquidation_services_ue.valeur;
  const fskatt = fin('fskatt', facture + tva, null, { factureSek: r2(facture), tvaAutoliquideeSek: r2(tva) }, [
    'Vérifier l’attestation F-skatt de la personne (Skatteverket) avant le premier paiement ; sinon retenue de 30 %',
    'Numéro de TVA intracommunautaire à demander au SIE (sans perdre la franchise)',
    'Autoliquider la TVA française sur chaque facture (déclaration de TVA du mois), sans la déduire',
    'Contrat de prestation : prix par déplacement, kilométrage, frais sur justificatif',
  ], ['milersattning_sek_km', 'autoliquidation_services_ue', 'skatteavdrag_sans_fskatt']);

  // Salarié : cotisations patronales sur le salaire seul ; kilométrage ≤ 25 kr/mil et frais justifiés hors salaire.
  const brut = e.remunerationSek;
  const cotis = brut * regles.arbetsgivaravgifter_utlandsk.valeur;
  const retenue = brut * regles.skatteavdrag_sans_fskatt.valeur;
  const salarie = fin('salarie', brut + cotis + kmSek + e.fraisSek, brut - retenue + kmSek + e.fraisSek,
    { brutSek: brut, cotisationsSek: r2(cotis), retenueImpotSek: r2(retenue), kilometrageSek: r2(kmSek), fraisSek: e.fraisSek }, [
      'Inscription comme employeur étranger auprès de Skatteverket (formulaire SKV 4632 ou e-service)',
      'Déclaration d’employeur mensuelle, retenue d’impôt versée chaque mois',
      'Contrat de travail suédois ; indemnité kilométrique au-delà de 25 kr/mil = salaire imposable',
      'Établissement stable en Suède : une activité limitée aux achats est en principe auxiliaire, à confirmer avec un comptable',
    ], ['arbetsgivaravgifter_utlandsk', 'skatteavdrag_sans_fskatt', 'milersattning_sek_km']);

  // Accord de cotisations : la personne paie elle-même les cotisations ; la retenue d'impôt reste due.
  const avtal = fin('socialavgiftsavtal', brut + kmSek + e.fraisSek, brut - retenue - cotis + kmSek + e.fraisSek,
    { brutSek: brut, cotisationsPayeesParLaPersonneSek: r2(cotis), retenueImpotSek: r2(retenue), kilometrageSek: r2(kmSek), fraisSek: e.fraisSek }, [
      'Accord de cotisations (socialavgiftsavtal) signé et transmis à Skatteverket',
      'La boutique reste tenue de retenir et verser l’impôt sur le salaire',
      'La personne déclare et paie chaque mois les cotisations : net plus faible pour elle',
    ], ['arbetsgivaravgifter_utlandsk', 'skatteavdrag_sans_fskatt', 'milersattning_sek_km']);

  return [fskatt, salarie, avtal];
}
