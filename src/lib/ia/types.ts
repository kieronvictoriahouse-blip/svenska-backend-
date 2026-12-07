/* ═══════════════════════════════════════════════════════════════
   PASSERELLE IA COMMUNE — CONTRATS

   Un seul passage vers l'API Anthropic pour Growth, Conversion (MIE
   comprise) et Supply. Un moteur passe une DemandeIA ; la passerelle
   contrôle (données personnelles, tarif, taille), estime, réserve sur
   l'enveloppe de sa machine (en base, verrou pris), appelle, valide la
   sortie contre son schéma et journalise le coût réel.

   Rien ne lève d'erreur vers l'appelant : une demande finit « généré »
   ou « non généré » avec un motif lisible.
   ═══════════════════════════════════════════════════════════════ */

/** Gamme de modèle demandée ; le modèle exact vient du réglage ia.modeles. */
export type GammeModele = 'haiku' | 'sonnet' | 'opus';

/** Sous-ensemble de JSON Schema accepté en sortie structurée et par le validateur local. */
export type SchemaJson = {
  type: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean';
  description?: string;
  properties?: Record<string, SchemaJson>;
  required?: string[];
  additionalProperties?: false;
  items?: SchemaJson;
  enum?: Array<string | number>;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
};

/** Ce qu'un moteur demande. Le texte ne contient que des agrégats, le catalogue et des sources publiques. */
export type DemandeIA = {
  boutique: string;
  /** Moteur appelant (BLG, MIE, SUP…) : il désigne la machine et ses arrêts s'appliquent. */
  engine: string;
  /** Tâche (« blg.article », « mie.synthese »…) : fixe le max_tokens et l'arrêt par type. */
  tache: string;
  gamme: GammeModele;
  systeme: string;
  consigne: string;
  schema: SchemaJson;
  /** Jetons de sortie au plus ; sinon le réglage de la tâche ou le défaut. */
  max_tokens?: number;
  /** Jours de cache de la sortie validée (0 = jamais en cache) ; sinon ia.cache_jours. */
  cache_jours?: number;
};

/** Tarif d'un modèle, en dollars par million de jetons, relevé à une date. */
export type Tarif = {
  entree_usd_par_mtok: number;
  sortie_usd_par_mtok: number;
  verifie_le: string;
  source?: string | null;
};

export type MotifNonGenere =
  // Refus avant toute réservation (aucun appel)
  | 'demande_invalide' | 'schema_invalide' | 'donnee_personnelle' | 'cle_absente' | 'modele_inconnu'
  | 'tarif_absent' | 'tarif_invalide' | 'tarif_perime' | 'demande_trop_longue' | 'sortie_trop_longue'
  // Refus de la réservation (en base)
  | 'max_tokens_absent' | 'estimation_absente' | 'modele_invalide' | 'passerelle_inactive' | 'opus_non_autorise'
  | 'arret' | 'moteur_inconnu' | 'moteur_inactif' | 'niveau_insuffisant' | 'plafond_nul' | 'plafond_atteint'
  | 'budget_insuffisant' | 'cadence_depassee'
  // Après appel
  | 'sortie_invalide' | 'sortie_tronquee' | 'refus_modele' | 'erreur_fournisseur'
  // Imprévu (base indisponible…)
  | 'erreur_interne';

export type ResultatIA =
  /** depuis_cache : sortie validée relue, sans appel ni coût (usage_id de l'appel d'origine). */
  | { statut: 'genere'; sortie: unknown; modele: string; cout_usd: number; usage_id: number | null; depuis_cache: boolean }
  | { statut: 'non_genere'; motif: MotifNonGenere; detail: string; usage_id?: number | null };

/** Résultat avec repli déterministe : la sortie vient de l'IA, du repli, ou de rien. */
export type ResultatAvecRepli<T> =
  | { source: 'ia'; valeur: unknown; resultat: ResultatIA }
  | { source: 'repli'; valeur: T; resultat: ResultatIA };

/* ─── Dépendances injectées (testables sans réseau ni base) ─── */

export type Reservation = {
  boutique: string; engine: string; tache: string; modele: string;
  jetons_entree_est: number; max_tokens: number; estimation_usd: number; tarif: Tarif;
};

export type ReponseReservation =
  | { ok: true; id: number; reste_usd: number }
  | { ok: false; motif: MotifNonGenere; id?: number | null };

export type Reglement = {
  statut: 'ok' | 'invalide' | 'erreur';
  jetons_entree: number;
  jetons_sortie: number;
  cout_usd: number;
  duree_ms: number;
};

export interface StockageIA {
  /** Valeurs courantes des réglages ia.* (clé → valeur JSON). */
  lireReglages(boutique: string): Promise<Record<string, unknown>>;
  reserver(r: Reservation): Promise<ReponseReservation>;
  regler(id: number, r: Reglement): Promise<void>;
  refuser(r: { boutique: string; engine: string; tache: string; motif: MotifNonGenere; modele?: string | null }): Promise<number | null>;
  /** Motif pour lequel ce moteur n'a pas droit à l'IA (hors budget), null s'il y a droit. Sans cette fonction, jamais de partage d'appel en cours. */
  motifMoteur?(r: { boutique: string; engine: string; tache: string }): Promise<string | null>;
  /** Sortie validée gardée pour cette empreinte (null : absente, périmée, ou moteur sans droit à l'IA). */
  lireCache?(r: { boutique: string; cle: string; engine: string; tache: string }): Promise<unknown | null>;
  ecrireCache?(r: { boutique: string; cle: string; engine: string; tache: string; modele: string; sortie: unknown; usage_id: number; jours: number }): Promise<void>;
}

/** Ce que la passerelle utilise du client officiel (@anthropic-ai/sdk) : messages.create. */
export interface ClientMessages {
  messages: {
    create(corps: Record<string, unknown>, options?: { timeout?: number; maxRetries?: number }): Promise<any>;
  };
}

export type DependancesIA = {
  stockage: StockageIA;
  /** Fabrique du client, appelée seulement si une clé existe et que la réservation est accordée. */
  client: (cle: string) => ClientMessages;
  env?: Record<string, string | undefined>;
  maintenant?: () => Date;
};
