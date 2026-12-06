import type { NouvelleOpportunite } from '../../types';
import { classementPertes, recommandation, type ResultatPie } from './analyse';
import { ajouterJours, arrondi, type ReglagesPie } from './commun';

/* ═══════════════════════════════════════════════════════════════
   PIE — LIGNES À ENREGISTRER ET À AFFICHER

   Les tâches écrivent ces lignes dans growth.* ; l'API renvoie les
   mêmes formes, qu'elle les lise en base ou qu'elle recalcule à la
   volée (budget modifié à l'écran). Une seule mise en forme.
   ═══════════════════════════════════════════════════════════════ */

export function lignesPrevisions(res: ResultatPie, boutique: string) {
  return res.produits.map(a => ({
    boutique_id: boutique, computed_on: res.aujourdhui, product_id: a.id,
    methode: a.prevision.methode, classe: a.prevision.classe,
    adi: a.prevision.adi === null ? null : arrondi(a.prevision.adi, 3),
    cv2: a.prevision.cv2 === null ? null : arrondi(a.prevision.cv2, 3),
    semaines: a.prevision.semaines, hebdo: arrondi(a.prevision.hebdo, 4),
    taux_jour: a.prevision.taux_jour, horizon_jours: a.prevision.horizon_jours,
    facteur_saison: a.prevision.facteur_saison, moyenne_horizon: a.prevision.moyenne_horizon,
    p90_horizon: a.prevision.p90_horizon, loi: a.prevision.loi, vmr: arrondi(a.prevision.vmr, 3),
    confiance: arrondi(a.prevision.confiance, 3),
    disponible: a.disponible, en_route: a.en_route, couverture_jours: a.couverture,
    delai_jours: Math.round(a.delai_jours), rotation_90j: a.rotation_90j, jours_depuis_vente: a.jours_depuis_vente,
    quantite_conseillee: a.quantite.finale,
    details: {
      unites_90j: a.unites_90j, unites_90j_corrigees: a.unites_90j_corrigees, stock_moyen_90j: a.stock_moyen_90j,
      fiabilite_historique: a.fiabilite_historique, ajustement_episode: a.ajustement_episode,
      cible: a.quantite.cible, securite: arrondi(a.quantite.securite, 2), besoin: arrondi(a.quantite.besoin, 2),
      pack: a.pack, fournisseur_id: a.fournisseur_id, marge_unit: a.marge_unit, prix_ht: a.prix_ht,
      peremption: { premiere_dluo: a.peremption.premiereDluo, unites_a_risque: a.peremption.unitesARisque, duree_vie_jours: a.peremption.dureeVieJours },
      rupture_en_cours: a.rupture_en_cours, risques: a.risques, masque: a.masque,
    },
  }));
}

export function lignesPertes(res: ResultatPie, boutique: string, r: ReglagesPie) {
  const out: any[] = [];
  for (const a of res.produits) {
    for (const e of a.pertes) {
      out.push({
        boutique_id: boutique, computed_on: res.aujourdhui, product_id: a.id,
        episode_debut: e.debut, episode_fin: e.fin, en_cours: e.en_cours, jours: e.jours,
        jours_valorises: e.jours_valorises, taux_jour: e.taux_jour, source_taux: e.source_taux, taux_substitution: r.substitution,
        unites: e.unites, ca_perdu_eur: e.ca_eur, marge_perdue_eur: e.marge_eur, cout_manquant: e.marge_eur === null,
      });
    }
  }
  return out;
}

/** Ventes perdues par produit (somme des épisodes), le chiffre d'affaires perdu le plus fort d'abord. */
export function agregerPertes(lignes: Array<{ product_id: string; unites: any; ca_perdu_eur: any; marge_perdue_eur: any; jours: any; en_cours: boolean; cout_manquant: boolean }>) {
  const par: Record<string, { product_id: string; unites: number; ca_eur: number; marge_eur: number | null; jours: number; en_cours: boolean; episodes: number }> = {};
  for (const l of lignes) {
    const x = par[l.product_id] || (par[l.product_id] = { product_id: l.product_id, unites: 0, ca_eur: 0, marge_eur: 0, jours: 0, en_cours: false, episodes: 0 });
    x.unites += Number(l.unites) || 0;
    x.ca_eur += Number(l.ca_perdu_eur) || 0;
    x.marge_eur = l.cout_manquant || x.marge_eur === null ? null : x.marge_eur + (Number(l.marge_perdue_eur) || 0);
    x.jours += Number(l.jours) || 0;
    x.en_cours = x.en_cours || !!l.en_cours;
    x.episodes += 1;
  }
  return Object.keys(par).map(k => par[k])
    .map(x => ({ ...x, unites: arrondi(x.unites, 2), ca_eur: arrondi(x.ca_eur, 2), marge_eur: x.marge_eur === null ? null : arrondi(x.marge_eur, 2) }))
    .sort((a, b) => b.ca_eur - a.ca_eur || (b.marge_eur ?? 0) - (a.marge_eur ?? 0));
}

export function lignesScores(res: ResultatPie, boutique: string) {
  const parId: Record<string, ResultatPie['produits'][number]> = {};
  for (const a of res.produits) parId[a.id] = a;
  return res.scores.map(s => {
    const a = parId[s.id];
    const c = s.composantes;
    return {
      boutique_id: boutique, computed_on: res.aujourdhui, product_id: s.id,
      score: s.score, data_quality: s.data_quality,
      demande: c.demande.valeur, marge: c.marge.valeur, stock: c.stock.valeur, conversion: c.conversion.valeur,
      seo: c.seo.valeur, reachat: c.reachat.valeur, saisonnalite: c.saisonnalite.valeur,
      logistique: c.logistique.valeur, cout_acquisition: c.cout_acquisition.valeur,
      stockout_loss_eur_week: a.perte_semaine.marge_eur ?? 0,
      recommendation: recommandation(a, s, res.aujourdhui, a.cree_le),
      explanation: { composantes: c, perte_semaine: a.perte_semaine },
    };
  });
}

export function listeReassort(res: ResultatPie, boutique: string, r: ReglagesPie, origine: 'auto' | 'manuel' = 'auto') {
  const l = res.reassort;
  return {
    boutique_id: boutique, computed_on: res.aujourdhui, origine,
    trip_budget_eur: l.budget, fournisseur_id: l.fournisseur_id,
    total_eur: l.total_eur, marge_attendue_eur: l.marge_attendue_eur, nb_lignes: l.lignes.length,
    lines: l.lignes, exclus: l.exclus,
    parametres: { niveau_service: r.niveauService, periode_revue_jours: r.periodeRevueJours, substitution: r.substitution, marge_peremption_jours: r.margePeremptionJours },
    status: 'brouillon' as const,
  };
}

export function lignesAffinites(res: ResultatPie, boutique: string, r: ReglagesPie, idsValides: Set<string>) {
  return res.affinites
    .filter(x => idsValides.has(x.product_a) && idsValides.has(x.product_b))
    .map(x => ({ boutique_id: boutique, computed_on: res.aujourdhui, ...x, window_days: r.affinitesFenetreJours }));
}

/**
 * Opportunités : les ruptures en cours qui coûtent le plus, valorisées en
 * marge récupérable sur 90 jours si le produit revient en rayon. Un
 * produit sans coût connu n'est pas proposé (aucune valeur fiable) ; il
 * reste signalé dans la liste de tournée. Risque R0 : rien ne s'exécute.
 */
export function opportunitesRupture(res: ResultatPie, r: ReglagesPie): NouvelleOpportunite[] {
  const parId: Record<string, ResultatPie['produits'][number]> = {};
  for (const a of res.produits) parId[a.id] = a;
  return classementPertes(res.produits)
    .filter(p => p.en_cours && p.marge_eur !== null)
    .map(p => {
      const a = parId[p.product_id];
      const enCours = a.pertes.find(e => e.en_cours);
      // Même plafond que les pertes : pas plus de jours que la mesure du taux.
      const valeur = enCours && a.marge_unit !== null
        ? enCours.taux_jour * Math.min(90, enCours.jours_mesure) * (1 - r.substitution) * a.marge_unit : 0;
      return { p, a, valeur };
    })
    .filter(x => x.valeur > 0)
    .sort((x, y) => y.valeur - x.valeur)
    .slice(0, r.opportunitesMax)
    .map(({ p, a, valeur }) => ({
      engine: 'PIE' as const,
      type: 'pie.rupture',
      subject_type: 'product' as const,
      subject_ref: a.id,
      dedupe_key: `pie:rupture:${a.id}`,
      title: `Rupture : ${a.nom}`,
      signals: {
        jours_rupture: a.rupture_en_cours?.jours ?? null, taux_jour: a.prevision.taux_jour,
        unites_perdues: p.unites, ca_perdu_eur: p.ca_eur, marge_perdue_eur: p.marge_eur,
        hypothese_substitution: r.substitution, quantite_conseillee: a.quantite.finale, fournisseur: a.fournisseur,
      },
      value_90d_eur: arrondi(valeur, 2),
      cost_eur: 0,
      confidence: arrondi(Math.max(0.1, a.prevision.confiance), 3),
      data_quality: arrondi(a.fiabilite_historique >= 0.8 ? 0.9 : 0.5, 3),
      risk: 'R0' as const,
      expires_at: ajouterJours(res.aujourdhui, 14) + 'T00:00:00Z',
    }));
}
