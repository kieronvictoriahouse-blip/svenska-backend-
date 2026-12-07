import { calculerContribution, type EntreeContribution, type MontantJustifie, type PosteContribution } from '@/lib/conversion/contribution';
import { ventiler } from './agregats';

/* ═══════════════════════════════════════════════════════════════
   S06 · ÉCONOMIE PAR LIGNE DE VENTE (supply.economie_lignes)

   Le calcul est celui de Conversion : calculerContribution (contrat C06
   v1). S06 ne fait que lui fournir, commande par commande, les coûts
   dont il a la preuve, puis ventile la contribution AVANT acquisition
   sur les lignes au prorata de la recette (montantPourAxe).

   Règles reprises de Conversion (cohorte-paniers.ts, contributionCohorte,
   non exportée) pour qu'une commande ait la même contribution des deux
   côtés : PMP figé au paiement quand l'instantané existe, transport et
   emballage de la commande, frais Stripe vérifiés sans remboursement,
   coûts justifiés de l'instantané prioritaires. Le test de parité
   (moteur-calcul) compare les deux sur la même commande.

   Ajouts Supply, chacun avec sa source, jamais à 0 par défaut :
   · historique sans instantané : coût catalogue courant (estimé) ; une
     box prend son coût catalogue (somme des articles + emballage, règle
     des box) ; un produit sans coût, le prix de son dernier ticket
     d'achat validé (hors port d'approche) ;
   · frais Stripe lus par S10 (supply.mouvements_stripe) ;
   · cotisations : taux du réglage cotisations.taux × encaissement net ;
   · transport d'une expédition sans coût d'étiquette : médiane des
     étiquettes réelles du même mode de livraison (5 envois au moins) ;
   · emballage, préparation, autres coûts variables (§ 3 du 7/12 : rien
     à ressaisir de ce que la comptabilité contient déjà), dans l'ordre :
     pièce de la commande → forfait saisi par le titulaire, s'il en a
     saisi un (economie.couts_par_commande) → comptabilité Odoo répartie
     par commande → hypothèse provisoire signalée (economie.hypotheses : temps du
     titulaire non compté, comme partout dans le moteur ; aucun autre
     coût variable) → manquant ;
   · acquisition : jamais fournie ici (axe campagne seulement).

   « realized » n'est atteint que si chaque poste est une pièce : un PMP,
   un taux de cotisations ou une répartition restent des estimations.
   La marge CALCULABLE est la contribution non nulle (realized ou
   estimated), chaque poste gardant sa source.
   ═══════════════════════════════════════════════════════════════ */

export type LigneCommandeEco = { productId: string | null; quantite: number; prixUnitaireMinor: number };

export type CommandeEco = {
  id: string;
  numero: string | null;
  jour: string;
  canal: 'web' | 'caisse';
  devise: string;
  totalMinor: number;
  portMinor: number;
  rembourseMinor: number;
  livraison: string | null;
  transportMinor: number | null;
  emballageMinor: number | null;
  /** Frais Stripe : commande vérifiée (balance_stripe) ou mouvements lus par S10. */
  frais: { minor: number; source: string } | null;
  /** Taxe de la facture ; 0 sous franchise en base de TVA ; null inconnue. */
  taxeMinor: number | null;
  lignes: LigneCommandeEco[];
};

export type InstantaneConversion = {
  pmpMarchandisesMinor: number | null;
  pmpCadeauxMinor: number | null;
  coutsJustifies: Partial<Record<PosteContribution, MontantJustifie>>;
};

export type ProduitEco = {
  cout: number | null; lot: boolean; categorieId: string | null; fournisseurId: string | null;
  /** Prix unitaire du dernier ticket d'achat validé, en €, hors port d'approche (supply.prix_fournisseurs). */
  coutTicket?: number | null;
};

export type PosteDeduit = { minor: number; source: string };

export type ReglagesEco = {
  tauxCotisations: number | null;
  preparationMinor: number | null;
  autresVariablesMinor: number | null;
  emballageCaisseMinor: number | null;
  /** Carton, calage, scotch d'une commande expédiée sans coût d'emballage enregistré. */
  emballageWebMinor: number | null;
  /** Postes répartis depuis la comptabilité (agrégats Odoo), avant les forfaits saisis. */
  emballageCompta?: PosteDeduit | null;
  preparationCompta?: PosteDeduit | null;
  autresCompta?: PosteDeduit | null;
  /** Hypothèses provisoires, dernier recours avant « manquant » (paramètre economie.hypotheses). */
  hypotheseTempsTitulaire?: boolean;
  hypotheseAucunAutreVariable?: boolean;
  /** Médiane du coût réel d'étiquette par mode de livraison (5 envois au moins). */
  transportMedian?: Record<string, { minor: number; envois: number }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const manque = (): MontantJustifie => ({ etat: 'missing', minor: null });
const vaut = (minor: number, source: string, etat: 'realized' | 'estimated' = 'realized'): MontantJustifie => ({ etat, minor, source });

/**
 * Coût catalogue des lignes payantes (ou offertes) : manquant dès qu'une ligne n'a aucun coût.
 * Une box (lot) prend son coût catalogue (règle des box : somme des articles + 2,50 € d'emballage) ;
 * un produit sans coût catalogue, le prix de son dernier ticket validé (hors port d'approche).
 */
function coutCatalogue(lignes: LigneCommandeEco[], produits: Map<string, ProduitEco>, offertes: boolean): MontantJustifie {
  const visees = lignes.filter(l => (l.prixUnitaireMinor === 0) === offertes);
  if (!visees.length) return offertes ? vaut(0, 'aucune_ligne_offerte') : manque();
  let total = 0;
  const sources = new Set<string>();
  for (const l of visees) {
    const p = l.productId ? produits.get(l.productId) : undefined;
    if (!p || !(l.quantite > 0)) return manque();
    if (p.cout && p.cout > 0) { total += l.quantite * p.cout; sources.add(p.lot ? 'cout_catalogue_box' : 'cout_catalogue_courant'); continue; }
    if (!p.lot && p.coutTicket && p.coutTicket > 0) { total += l.quantite * p.coutTicket; sources.add('dernier_ticket_hors_port'); continue; }
    return manque();
  }
  return vaut(Math.round(total * 100), Array.from(sources).sort().join('+'), 'estimated');
}

/** Premier poste disponible dans l'ordre donné, sinon manquant. */
const premier = (...choix: Array<MontantJustifie | null | false | undefined>): MontantJustifie =>
  choix.find((x): x is MontantJustifie => !!x) || manque();
const deduit = (d: PosteDeduit | null | undefined) => (d && Number.isFinite(d.minor) && d.minor >= 0 ? vaut(d.minor, d.source, 'estimated') : null);

export function entreeCommande(c: CommandeEco, inst: InstantaneConversion | null, produits: Map<string, ProduitEco>, r: ReglagesEco): EntreeContribution {
  const eur = c.devise === 'EUR';
  const net = c.totalMinor - c.rembourseMinor;
  const couts: Partial<Record<PosteContribution, MontantJustifie>> = {
    creditRetourStock: c.rembourseMinor === 0 ? vaut(0, 'aucun_remboursement', 'estimated') : manque(),
    acquisition: manque(),
  };
  if (eur) {
    couts.marchandises = inst && inst.pmpMarchandisesMinor !== null ? vaut(inst.pmpMarchandisesMinor, 'pmp_fige_au_paiement', 'estimated') : coutCatalogue(c.lignes, produits, false);
    couts.cadeaux = inst && inst.pmpCadeauxMinor !== null ? vaut(inst.pmpCadeauxMinor, 'pmp_fige_au_paiement', 'estimated') : coutCatalogue(c.lignes, produits, true);
    // Comme Conversion : un transport à 0 n'est pas une preuve, sauf retrait ou vente de caisse (aucun envoi).
    // Expédition sans coût d'étiquette : médiane des étiquettes réelles du même mode (estimée).
    const mediane = c.livraison ? r.transportMedian?.[c.livraison] : undefined;
    couts.transport = c.transportMinor ? vaut(c.transportMinor, 'transport_commande')
      : c.livraison === 'pickup' || c.canal === 'caisse' ? vaut(0, 'sans_expedition')
        : mediane && mediane.envois >= 5 ? vaut(mediane.minor, `mediane_etiquettes:${c.livraison}:${mediane.envois}`, 'estimated') : manque();
    const forfaitEmballage = c.canal === 'caisse' ? r.emballageCaisseMinor : r.emballageWebMinor;
    // Un forfait saisi exprime ce que le titulaire sait mieux qu'une répartition des comptes : il passe avant elle.
    couts.emballage = premier(
      c.emballageMinor ? vaut(c.emballageMinor, 'emballage_commande') : null,
      forfaitEmballage !== null ? vaut(forfaitEmballage, c.canal === 'caisse' ? 'forfait_caisse_saisi' : 'forfait_emballage_saisi', 'estimated') : null,
      deduit(r.emballageCompta),
    );
    couts.fraisPaiement = c.frais ? vaut(c.frais.minor, c.frais.source) : manque();
    couts.cotisations = r.tauxCotisations !== null && net >= 0 ? vaut(Math.round(net * r.tauxCotisations), 'taux_cotisations_parametre', 'estimated') : manque();
    couts.preparation = premier(
      r.preparationMinor !== null ? vaut(r.preparationMinor, 'forfait_preparation_saisi', 'estimated') : null,
      deduit(r.preparationCompta),
      r.hypotheseTempsTitulaire ? vaut(0, 'hypothese_temps_titulaire_non_compte', 'estimated') : null,
    );
    couts.autresVariables = premier(
      r.autresVariablesMinor !== null ? vaut(r.autresVariablesMinor, 'forfait_autres_saisi', 'estimated') : null,
      deduit(r.autresCompta),
      r.hypotheseAucunAutreVariable ? vaut(0, 'hypothese_aucun_autre_cout_variable', 'estimated') : null,
    );
  }
  Object.assign(couts, inst?.coutsJustifies || {});
  return {
    devise: c.devise,
    sourceEnregistree: c.canal === 'caisse' ? 'market' : 'web',
    encaissementInitialMinor: c.totalMinor,
    remboursementsAttendusMinor: c.rembourseMinor,
    taxeInitialeMinor: c.taxeMinor,
    couts,
    mouvements: [
      { type: 'capture', etat: 'settled', reference: 'commande:' + c.id, devise: c.devise, minor: c.totalMinor },
      ...(c.rembourseMinor > 0 ? [{ type: 'refund' as const, etat: 'settled' as const, reference: 'remboursement:' + c.id, devise: c.devise, minor: c.rembourseMinor }] : []),
    ],
  };
}

export type LigneEconomie = {
  order_id: string; ligne: number; product_id: string | null; jour: string; canal: 'web' | 'market' | 'unknown';
  recette_minor: number; contribution_minor: number | null; etat: 'realized' | 'estimated' | 'missing';
  postes_manquants: string[]; categorie_id: string | null; fournisseur_id: string | null;
};

/**
 * Lignes d'économie d'une commande : recette nette des remises ventilée
 * sur les lignes, contribution AVANT acquisition ventilée au prorata.
 * Manquante : contribution NULL, jamais 0, avec les postes en cause.
 */
export function lignesEconomie(c: CommandeEco, contribution: ReturnType<typeof calculerContribution>, produits: Map<string, ProduitEco>): LigneEconomie[] {
  if (!c.lignes.length) return [];
  const brutes = c.lignes.map(l => Math.max(0, l.quantite * l.prixUnitaireMinor));
  const recettes = ventiler(Math.max(0, c.totalMinor - c.rembourseMinor - c.portMinor), brutes);
  const avant = contribution.contributionAvantAcquisitionMinor;
  const parts = avant === null ? null : ventiler(avant, brutes);
  const manquants = contribution.couverture.manquants.filter(p => p !== 'acquisition');
  const estimes = contribution.couverture.estimes.filter(p => p !== 'acquisition');
  const etat = avant === null ? 'missing' as const : estimes.length ? 'estimated' as const : 'realized' as const;
  return c.lignes.map((l, i) => {
    const id = l.productId && UUID.test(l.productId) ? l.productId.toLowerCase() : null;
    const p = id ? produits.get(id) : undefined;
    return {
      order_id: c.id, ligne: i + 1, product_id: id, jour: c.jour, canal: contribution.canal,
      recette_minor: recettes[i], contribution_minor: parts ? parts[i] : null, etat,
      postes_manquants: avant === null ? manquants : [], categorie_id: p?.categorieId ?? null, fournisseur_id: p?.fournisseurId ?? null,
    };
  });
}

export type AxeEconomie = 'produit' | 'categorie' | 'fournisseur' | 'canal' | 'mois';

/** Agrégat des lignes déjà ventilées (lecture de supply.economie_lignes) : manquantes comptées à part, jamais à 0. */
export function agregerLignes(lignes: LigneEconomie[], axe: AxeEconomie) {
  const cle = (l: LigneEconomie) => (axe === 'produit' ? l.product_id : axe === 'categorie' ? l.categorie_id : axe === 'fournisseur' ? l.fournisseur_id
    : axe === 'canal' ? l.canal : l.jour.slice(0, 7)) || 'non_renseigne';
  const g = new Map<string, { cle: string; commandes: Set<string>; recetteMinor: number; recetteCouverteMinor: number; contributionMinor: number; lignesSansContribution: number; estimee: boolean }>();
  for (const l of lignes) {
    const k = cle(l);
    let a = g.get(k);
    if (!a) g.set(k, a = { cle: k, commandes: new Set(), recetteMinor: 0, recetteCouverteMinor: 0, contributionMinor: 0, lignesSansContribution: 0, estimee: false });
    a.commandes.add(l.order_id);
    a.recetteMinor += l.recette_minor;
    if (l.contribution_minor === null) { a.lignesSansContribution++; continue; }
    a.contributionMinor += l.contribution_minor;
    a.recetteCouverteMinor += l.recette_minor;
    if (l.etat === 'estimated') a.estimee = true;
  }
  return Array.from(g.values()).map(({ commandes, ...a }) => ({
    ...a, commandes: commandes.size, tauxContribution: a.recetteCouverteMinor > 0 ? a.contributionMinor / a.recetteCouverteMinor : null,
  })).sort((a, b) => b.recetteMinor - a.recetteMinor);
}

/** Résumé d'une période : contribution des commandes couvertes, à part celles qui manquent (jamais comptées à 0). */
export function resumeEconomie(lignes: LigneEconomie[]) {
  const commandes = new Map<string, LigneEconomie[]>();
  for (const l of lignes) commandes.set(l.order_id, [...(commandes.get(l.order_id) || []), l]);
  let couvertes = 0, manquantes = 0, estimees = 0, contributionMinor = 0, recetteMinor = 0, recetteCouverteMinor = 0;
  const postes: Record<string, number> = {};
  for (const ls of Array.from(commandes.values())) {
    const r = ls.reduce((s, l) => s + l.recette_minor, 0);
    recetteMinor += r;
    if (ls[0].etat === 'missing') {
      manquantes++;
      for (const p of ls[0].postes_manquants) postes[p] = (postes[p] || 0) + 1;
      continue;
    }
    couvertes++;
    if (ls[0].etat === 'estimated') estimees++;
    contributionMinor += ls.reduce((s, l) => s + (l.contribution_minor as number), 0);
    recetteCouverteMinor += r;
  }
  return {
    commandes: commandes.size, couvertes, manquantes, estimees, contributionMinor, recetteMinor, recetteCouverteMinor,
    taux: recetteCouverteMinor > 0 ? contributionMinor / recetteCouverteMinor : null,
    postesManquants: Object.entries(postes).sort((a, b) => b[1] - a[1]).map(([poste, commandes]) => ({ poste, commandes })),
  };
}
