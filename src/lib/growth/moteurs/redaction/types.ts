/* ═══════════════════════════════════════════════════════════════
   GROWTH · RÉDACTION — CONTRATS (migration 123)

   Calendrier éditorial, brouillons (blog, articles SEO, Instagram,
   Facebook, fiches, corrections SEO, titres Merchant), maillage interne
   et rapport quotidien. Rien n'est publié : tout finit en brouillon que
   le titulaire valide ou rejette.
   ═══════════════════════════════════════════════════════════════ */

export type Canal = 'blog' | 'instagram' | 'facebook';
export type CanalBrouillon = Canal | 'fiche' | 'seo' | 'merchant';
export type Theme = 'evenement' | 'nouveaute' | 'retour' | 'incontournable' | 'usage' | 'recherche' | 'origine';

/** Produit tel que lu dans public.products (champs publics seulement : jamais de coût). */
export type ProduitRed = {
  id: string;
  slug: string | null;
  name_fr: string | null;
  name_en?: string | null;
  name_sv?: string | null;
  subtitle_fr?: string | null;
  desc_fr?: string | null;
  desc_en?: string | null;
  desc_sv?: string | null;
  weight?: string | null;
  origin_fr?: string | null;
  manufacturer?: string | null;
  image_url?: string | null;
  extra_images?: unknown;
  tags?: string[] | null;
  is_active?: boolean | null;
  is_new?: boolean | null;
  is_bestseller?: boolean | null;
  stock?: number | null;
  track_stock?: boolean | null;
  usage_fr?: string | null;
  ingredients_fr?: string | null;
  allergens_fr?: string | null;
  storage_fr?: string | null;
  nutrition?: unknown;
  ean?: string | null;
  bundle_items?: unknown;
  category_id?: string | null;
  /** Adresse (slug) du rayon, lue par jointure : décide « maison » ou « denrée » comme le front. */
  categorie?: string | null;
};

/** Événement du calendrier commercial (growth.calendar_events, tenu par la MIE). */
export type EvenementCal = {
  code: string;
  year: number;
  date_debut: string;
  date_pic: string;
  name_fr: string;
  lead_days: number;
  sujets: string[];
  products_tags: string[];
  content_angles: string[];
};

/** Sujet de recherche proposé par la MIE (recherche sans produit, saison). */
export type SujetRecherche = { requete: string; opportunite_id: string; type: string };

export type Creneau = {
  jour: string;
  canal: Canal;
  theme: Theme;
  titre: string;
  evenement_code: string | null;
  produit_ids: string[];
  angle: string | null;
  sujet_ref: string | null;
  dedupe_key: string;
};

export type Brouillon = {
  engine: 'BLG' | 'CSE' | 'SEO' | 'SHP';
  canal: CanalBrouillon;
  type: string;
  sujet_ref: string | null;
  dedupe_key: string;
  titre: string;
  corps: string;
  langue: 'fr';
  meta: Record<string, unknown>;
  prevu_le: string | null;
};
