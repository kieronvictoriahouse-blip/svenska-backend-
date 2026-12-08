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

/* ── Paramètres réglés par le titulaire (supply.parametres « transport.parametres ») ──
   Mêmes champs et mêmes bornes que l'outil « tournee » de /api/supply/outils.
   Un champ absent garde la valeur du modèle (PARAMS_DEFAUT, chacune avec sa source). */
export const CHAMPS_TOURNEE = ['sekParEur', 'kmAllerRetour', 'sekParKm', 'remunerationSek', 'tarifColisEur', 'kgMaxColis', 'emballageParColisEur', 'coefEmballage', 'kgParEurRepli'] as const;

export function validerParamsTournee(v: unknown): { ok: true; valeur: Partial<Record<typeof CHAMPS_TOURNEE[number], number>> } | { ok: false; erreur: string } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, erreur: `objet attendu, champs possibles : ${CHAMPS_TOURNEE.join(', ')}` };
  const out: Partial<Record<typeof CHAMPS_TOURNEE[number], number>> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!(CHAMPS_TOURNEE as readonly string[]).includes(k)) return { ok: false, erreur: 'champ inconnu : ' + k };
    if (x === null || x === undefined || x === '') continue;           // vide = valeur du modèle, jamais 0
    const n = Number(x);
    if (!Number.isFinite(n) || n < 0 || n > 100_000) return { ok: false, erreur: 'paramètre invalide : ' + k };
    if ((k === 'sekParEur' || k === 'kgMaxColis') && n <= 0) return { ok: false, erreur: k + ' doit être positif' };
    out[k as typeof CHAMPS_TOURNEE[number]] = n;
  }
  return { ok: true, valeur: out };
}

/** Paramètres du modèle, recouverts par ceux réglés par le titulaire (relus et revalidés : une valeur invalide est ignorée). */
export function paramsTournee(regles: unknown): ParamsTournee {
  const v = validerParamsTournee(regles);
  return { ...PARAMS_DEFAUT, ...(v.ok ? v.valeur : {}) };
}

/* ── Type de voyage et mode de transport (correctif opérationnel du 8/12, point 5) ──
   · professionnel : le déplacement est fait pour la boutique, kilométrage compté en entier ;
   · personnel : le déplacement aurait eu lieu de toute façon, kilométrage non compté ;
   · mixte : kilométrage compté à la part professionnelle SAISIE par le titulaire
     (0 < part < 1), jamais supposée : sans part, le coût reste « manquant »
     (partManquante ; coutTournee refuse de le calculer).
   · véhicule : la marchandise rentre dans notre véhicule, ni colis ni emballage de colis ;
   · colis : envoi par transporteur, colis au poids (tarif du modèle).
   La rémunération de la personne qui achète n'en dépend pas : c'est un paramètre
   à part (remunerationSek), « hors transport et kilométrage ». */
export type TypeVoyage = 'professionnel' | 'personnel' | 'mixte';
export type ModeTransport = 'vehicule' | 'colis';
export type Voyage = { type: TypeVoyage; partPro: number | null; transport: ModeTransport };
export const VOYAGE_DEFAUT: Voyage = { type: 'professionnel', partPro: null, transport: 'colis' };

export function validerVoyage(v: any): { ok: true; voyage: Voyage } | { ok: false; erreur: string } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, erreur: 'voyage : objet { type, transport, part_pro? } attendu' };
  const type = String(v.type ?? '');
  if (type !== 'professionnel' && type !== 'personnel' && type !== 'mixte') return { ok: false, erreur: 'type de voyage : professionnel, personnel ou mixte' };
  const transport = String(v.transport ?? '');
  if (transport !== 'vehicule' && transport !== 'colis') return { ok: false, erreur: 'transport : vehicule ou colis' };
  const brut = v.part_pro ?? v.partPro;
  let partPro: number | null = null;
  const vide = brut === null || brut === undefined || brut === '';
  if (type === 'mixte') {
    if (!vide) {
      const n = Number(brut);
      if (typeof brut === 'boolean' || !Number.isFinite(n) || n <= 0 || n >= 1) {
        return { ok: false, erreur: 'voyage mixte : part professionnelle entre 0 et 1 exclus (0,5 = moitié), ou vide si elle n’est pas encore connue' };
      }
      partPro = n;
    }
  } else if (!vide) {
    return { ok: false, erreur: 'part professionnelle : seulement pour un voyage mixte' };
  }
  return { ok: true, voyage: { type, partPro, transport } };
}

/** Voyage mixte dont la part professionnelle n'est pas saisie : coût « manquant », jamais calculé. */
export function partManquante(v: Voyage): boolean {
  return v.type === 'mixte' && (v.partPro === null || !Number.isFinite(v.partPro));
}

export const MOTIF_PART_MANQUANTE = 'Voyage mixte sans part professionnelle saisie : coût manquant (à saisir par le titulaire, jamais supposée).';

/** Part du kilométrage imputée à la boutique. */
export function partKilometrage(v: Voyage): number {
  if (partManquante(v)) throw new Error(MOTIF_PART_MANQUANTE);
  return v.type === 'professionnel' ? 1 : v.type === 'personnel' ? 0 : (v.partPro as number);
}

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
  /** Type de voyage et transport retenus (professionnel + colis quand rien n'est dit : le modèle d'origine). */
  voyage: Voyage;
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export function coutTournee(valeurEur: number, kg: number, p: ParamsTournee = PARAMS_DEFAUT, voyage: Voyage = VOYAGE_DEFAUT): CoutTournee {
  // Dans notre véhicule : ni colis, ni emballage de colis. Le poids reste calculé (information, chargement).
  const colis = voyage.transport === 'vehicule' ? 0 : kg > 0 ? Math.ceil(kg / p.kgMaxColis) : 0;
  const kilometrageEur = p.kmAllerRetour * p.sekParKm / p.sekParEur * partKilometrage(voyage);
  const remunerationEur = p.remunerationSek / p.sekParEur;
  const colisEur = colis * p.tarifColisEur;
  const emballageEur = colis * p.emballageParColisEur;
  const total = kilometrageEur + remunerationEur + colisEur + emballageEur;
  const palette = p.tarifPalette && voyage.transport === 'colis'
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
    voyage,
  };
}

/**
 * Grille de 300 € à 3 000 € (pas de 50 €) au ratio kg/€ de repli, et deux
 * seuils : le minimum (premier montant sous `tauxCible`) et l'optimum
 * local (taux le plus bas de la grille, colis bien remplis).
 */
export function grille(p: ParamsTournee = PARAMS_DEFAUT, tauxCible = 0.30, kgParEur = p.kgParEurRepli, voyage: Voyage = VOYAGE_DEFAUT) {
  const lignes: CoutTournee[] = [];
  for (let v = 300; v <= 3000; v += 50) lignes.push(coutTournee(v, v * kgParEur, p, voyage));
  const minimum = lignes.find(l => l.tauxLogistique <= tauxCible) || null;
  const optimum = lignes.reduce((m, l) => (l.tauxLogistique < m.tauxLogistique ? l : m), lignes[0]);
  return { lignes, minimumEur: minimum ? minimum.valeurEur : null, optimumEur: optimum.valeurEur, tauxCible };
}
