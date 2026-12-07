/* ═══════════════════════════════════════════════════════════════
   MARKET INTELLIGENCE (MIE, G07) — CONTRATS

   Un adaptateur de source sait lire une source et rien d'autre : il
   produit des points datés, sur l'échelle qu'il déclare. Les détecteurs
   ne comparent jamais deux échelles différentes ; ils travaillent sur
   les fenêtres calculées en base (growth.mie_fenetres).
   Conception : growth-machine/MARKET_INTELLIGENCE_ARCHITECTURE.md.
   ═══════════════════════════════════════════════════════════════ */

export type CodeSource =
  | 'gsc' | 'ga4_recherche_interne' | 'paniers_agregats' | 'suggestions_clients' | 'alertes_stock'
  | 'merchant_insights' | 'wikipedia_vues' | 'trends_manuel' | 'trends_api' | 'planificateur_mots_cles'
  | 'concurrents' | 'nouveautes_suede' | 'fournisseurs' | 'calendrier';

export type Mesure =
  | 'impressions' | 'clics' | 'position' | 'volume_mensuel' | 'interet_relatif' | 'pages_vues'
  | 'rang_meilleures_ventes' | 'demandes' | 'ajouts_panier' | 'prix' | 'presence';

export type Intention = 'culturel' | 'popularite' | 'achat';
export type Granularite = 'jour' | 'semaine' | 'mois';
export type Geo = 'FR' | 'SE' | 'EU';
export type Langue = 'fr' | 'sv' | 'en';

export type Echelle = 'absolue' | 'relative_0_100' | 'rang' | 'compte' | 'prix_eur';

export type PointSignal = {
  source: CodeSource;
  sujet_cle: string;
  sujet_brut: string;
  langue: Langue;
  geo: Geo;
  granularite: Granularite;
  /** Dates Europe/Paris, AAAA-MM-JJ. */
  periode_debut: string;
  periode_fin: string;
  mesure: Mesure;
  valeur: number;
  valeur_basse?: number | null;
  valeur_haute?: number | null;
  intention?: Intention | null;
  reference_externe?: string | null;
};

/** Description d'une source, affichée dans le registre du back-office. */
export type DescriptionSource = {
  code: CodeSource;
  nom: string;
  nature: 'demande_site' | 'demande_marche' | 'demande_exprimee' | 'offre_concurrente' | 'offre_fournisseur' | 'calendrier';
  echelle: Echelle;
  cadence: 'daily' | 'weekly:1' | 'monthly:1' | 'manuel';
  cout: 'gratuit';
  /** Ce que la source mesure, et ce qu'elle ne mesure pas. */
  mesure: string;
};

/** Une ligne de growth.mie_fenetres : une série (source, sujet, mesure, zone). */
export type Fenetre = {
  source: CodeSource;
  sujet_cle: string;
  mesure: Mesure;
  geo: Geo;
  sujet_brut: string;
  intention: Intention | null;
  reference_externe: string | null;
  /** 91 derniers jours : somme, moyenne, nombre de points. */
  s13: number; m13: number | null; n13: number;
  /** 28 derniers jours. */
  d4: number; m_d4: number | null; n_d4: number;
  /** 28 jours précédents. */
  p4: number; m_p4: number | null; n_p4: number;
  /** Mêmes 28 jours, un an plus tôt. */
  a4: number; m_a4: number | null; n_a4: number;
  semaines: number;
  premiere: string | null;
  derniere: string | null;
};

export type ProduitCatalogue = {
  id: string;
  name_fr: string;
  name_sv?: string | null;
  name_en?: string | null;
  manufacturer?: string | null;
  tags?: string[] | null;
  is_active?: boolean | null;
  stock?: number | null;
  track_stock?: boolean | null;
  price?: number | string | null;
  cost_price?: number | string | null;
  slug?: string | null;
  ean?: string | null;
};

export type CorrespondanceCatalogue = 'oui' | 'partiel' | 'non' | 'masque' | 'epuise' | 'exclu' | 'inconnu';

export type Resolution = {
  cle: string;
  type: 'produit' | 'marque' | 'categorie' | 'theme' | 'recette' | 'fete';
  catalog_match: CorrespondanceCatalogue;
  product_id: string | null;
  produit_nom: string | null;
  /** 0–1 : solidité du rapprochement. */
  score: number;
  resolu_par: 'regle' | 'ia' | 'manuel';
};
