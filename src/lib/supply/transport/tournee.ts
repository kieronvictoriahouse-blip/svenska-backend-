import { poidsNetGrammes } from '../socle/anomalies';

/* ═══════════════════════════════════════════════════════════════
   S05 · COÛT D'UNE TOURNÉE SUÈDE → FRANCE

   Composantes (paramètres datés, chacun avec sa source) :
   · kilométrage : km aller-retour × indemnité en couronnes par km ;
   · rémunération de la personne qui achète : scénario 500 kr par
     déplacement, hors transport et kilométrage ;
   · colis : ⌈poids ÷ poids max d'un colis⌉ × tarif par colis
     (grille FedEx/UBT : 31,70 € par colis de 29 kg) ;
   · emballage par colis.

   Poids : poids logistique de la base (products.poids_brut_g, une seule
   méthode, décision du titulaire du 07/12/2026) × coefficient
   d'emballage, statut « estimé » tant que rien n'a été pesé. Une ligne qui
   n'a que son texte de poids est lue par poidsNetGrammes (repli). Sans
   poids lisible, on retombe sur un ratio kg par euro de marchandise,
   statut « hypothèse ».
   Palette : calculée seulement si un tarif palette existe ; sinon
   « manquant », jamais inventée.
   ═══════════════════════════════════════════════════════════════ */

export type ParamsTournee = {
  sekParEur: number;
  kmAllerRetour: number;
  sekParKm: number;
  remunerationSek: number;
  tarifColisEur: number;
  kgMaxColis: number;
  emballageParColisEur: number;
  coefEmballage: number;
  kgParEurRepli: number;
  tarifPalette: { eur: number; kgMax: number } | null;
};

export const PARAMS_DEFAUT: ParamsTournee = {
  sekParEur: 10.8,          // règle du titulaire, 11/11/2026
  kmAllerRetour: 130,       // modèle Excel h_Km
  sekParKm: 2.5,            // modèle Excel h_IndemKm (indemnité suédoise 25 kr/mil)
  remunerationSek: 500,     // scénario du brief, hors transport et kilométrage
  tarifColisEur: 31.7,      // grille FedEx/UBT, audit approvisionnement
  kgMaxColis: 29,
  emballageParColisEur: 2,  // hypothèse : carton + calage, à remplacer par le réel
  coefEmballage: 1.15,      // hypothèse : poids emballé = 115 % du poids de la fiche (poids_brut_g : poids indiqué, sans le carton d'expédition)
  kgParEurRepli: 0.12,      // modèle Excel h_KgParEur
  tarifPalette: null,       // aucun devis palette : manquant
};

/** poidsBrutG : products.poids_brut_g (poidsBrutGrammes) ; poidsTexte : lu seulement s'il n'y en a pas. */
export type LignePanier = { quantite: number; poidsBrutG?: number | null; poidsTexte: string | null; valeurEur: number };

/** Poids expédié estimé d'un panier, avec la part pesée par règle et la part au ratio de repli. */
export function poidsPanier(lignes: LignePanier[], p: ParamsTournee = PARAMS_DEFAUT) {
  let kg = 0, kgRepli = 0, valeurRepli = 0;
  for (const l of lignes) {
    const g = l.poidsBrutG && l.poidsBrutG > 0 ? l.poidsBrutG : poidsNetGrammes(l.poidsTexte);
    if (g !== null) kg += l.quantite * g * p.coefEmballage / 1000;
    else { valeurRepli += l.valeurEur; kgRepli += l.valeurEur * p.kgParEurRepli; }
  }
  return { kg: kg + kgRepli, kgRegle: kg, kgRepli, valeurRepliEur: valeurRepli, statut: kgRepli > 0 ? 'hypothese' as const : 'estime' as const };
}

export type CoutTournee = {
  valeurEur: number;
  kg: number;
  colis: number;
  kilometrageEur: number;
  remunerationEur: number;
  colisEur: number;
  emballageEur: number;
  totalEur: number;
  tauxLogistique: number;
  palette: { colisEur: number; paletteEur: number; moinsCher: 'colis' | 'palette' } | 'manquant';
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export function coutTournee(valeurEur: number, kg: number, p: ParamsTournee = PARAMS_DEFAUT): CoutTournee {
  const colis = kg > 0 ? Math.ceil(kg / p.kgMaxColis) : 0;
  const kilometrageEur = p.kmAllerRetour * p.sekParKm / p.sekParEur;
  const remunerationEur = p.remunerationSek / p.sekParEur;
  const colisEur = colis * p.tarifColisEur;
  const emballageEur = colis * p.emballageParColisEur;
  const total = kilometrageEur + remunerationEur + colisEur + emballageEur;
  const palette = p.tarifPalette
    ? (() => {
        const n = Math.ceil(kg / p.tarifPalette!.kgMax) || 0;
        const paletteEur = n * p.tarifPalette!.eur;
        return { colisEur: r2(colisEur), paletteEur: r2(paletteEur), moinsCher: paletteEur < colisEur ? 'palette' as const : 'colis' as const };
      })()
    : 'manquant' as const;
  return {
    valeurEur: r2(valeurEur), kg: r2(kg), colis,
    kilometrageEur: r2(kilometrageEur), remunerationEur: r2(remunerationEur),
    colisEur: r2(colisEur), emballageEur: r2(emballageEur), totalEur: r2(total),
    tauxLogistique: valeurEur > 0 ? total / valeurEur : Infinity,
    palette,
  };
}

/**
 * Grille de 300 € à 3 000 € (pas de 50 €) au ratio kg/€ de repli, et deux
 * seuils : le minimum (premier montant sous `tauxCible`) et l'optimum
 * local (taux le plus bas de la grille, colis bien remplis).
 */
export function grille(p: ParamsTournee = PARAMS_DEFAUT, tauxCible = 0.30, kgParEur = p.kgParEurRepli) {
  const lignes: CoutTournee[] = [];
  for (let v = 300; v <= 3000; v += 50) lignes.push(coutTournee(v, v * kgParEur, p));
  const minimum = lignes.find(l => l.tauxLogistique <= tauxCible) || null;
  const optimum = lignes.reduce((m, l) => (l.tauxLogistique < m.tauxLogistique ? l : m), lignes[0]);
  return { lignes, minimumEur: minimum ? minimum.valeurEur : null, optimumEur: optimum.valeurEur, tauxCible };
}
