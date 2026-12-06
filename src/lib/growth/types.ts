/* ═══════════════════════════════════════════════════════════════
   GROWTH MACHINE — CONTRATS COMMUNS (G00)

   Types partagés par l'orchestrateur, le garde-fou, la file d'actions
   et tous les moteurs. Un moteur ne parle au reste du système qu'à
   travers ces formes : il propose des opportunités et des actions, il
   enregistre des tâches et, plus tard, des exécuteurs.
   ═══════════════════════════════════════════════════════════════ */

export type CodeMoteur = 'ORC' | 'MIE' | 'SEO' | 'SHP' | 'CSE' | 'BLG' | 'RET' | 'PAR' | 'PIE' | 'PAE';
export type Niveau = 1 | 2 | 3 | 4;
export type Risque = 'R0' | 'R1' | 'R2' | 'R3';

export type StatutAction =
  | 'proposed' | 'approved' | 'scheduled' | 'executing' | 'done'
  | 'measuring' | 'closed' | 'rejected' | 'failed' | 'rolled_back' | 'expired';

export type Moteur = {
  code: string;
  label?: string;
  level: Niveau;
  max_level: Niveau;
  enabled: boolean;
  simulation: boolean;
  paused_reason?: string | null;
};

export type ArretManuel = { scope: string; active: boolean; reason?: string | null };

export type Disjoncteur = { code: string; scope: string; state: 'armé' | 'déclenché' };

export type Politique = {
  id: string;
  code: string;
  engine: string;
  action_type: string;
  level_required: Niveau;
  constraints: Record<string, unknown>;
  budget_id?: string | null;
  max_per_day?: number | null;
  max_per_week?: number | null;
  valid_from?: string | null;
  valid_until?: string | null;
  approved_by?: string | null;
  approved_at?: string | null;
  active: boolean;
};

export type Budget = {
  id: string;
  engine?: string | null;
  cap_eur: number;
  consumed_eur: number;
  committed_eur: number;
  hard_stop: boolean;
};

export type EtatSource = {
  source: string;
  configured: boolean;
  last_success_at?: string | null;
  freshness_days: number;
};

/** Tout ce que le garde-fou doit savoir, chargé une fois par passage. */
export type EtatGarde = {
  modeGlobal: 'simulation' | 'production';
  arrets: ArretManuel[];
  disjoncteurs: Disjoncteur[];
  moteurs: Moteur[];
  politiques: Politique[];
  budgets: Budget[];
  sources: EtatSource[];
  /** Exécutions récentes sous chaque politique (pour les quotas). */
  executionsParPolitique: Record<string, { jour: number; semaine: number }>;
};

/** Ce qu'on demande d'exécuter. */
export type DemandeExecution = {
  engine: string;
  action_type: string;
  risk: Risque;
  reversible: boolean;
  estimated_cost_eur: number;
  budget_id?: string | null;
  requires_sources?: string[];
  /** Validée par un humain (approved_by renseigné), et non par une politique. */
  validee_par_humain: boolean;
};

export type MotifRefus =
  | 'arret_general' | 'arret_moteur' | 'arret_type' | 'disjoncteur'
  | 'moteur_inconnu' | 'moteur_inactif' | 'niveau_insuffisant' | 'risque_r3'
  | 'aucune_politique' | 'politique_expiree' | 'non_reversible'
  | 'quota_jour' | 'quota_semaine' | 'budget_absent' | 'budget_insuffisant'
  | 'source_absente' | 'source_perimee';

export type Verdict =
  | { ok: true; mode: 'simulation' | 'production'; politique?: string }
  | { ok: false; motif: MotifRefus; detail: string };

/** Opportunité proposée par un moteur (avant score et déduplication). */
export type NouvelleOpportunite = {
  engine: CodeMoteur;
  type: string;
  subject_type: 'product' | 'page' | 'query' | 'segment' | 'partner' | 'campaign' | 'event' | 'site';
  subject_ref?: string | null;
  dedupe_key: string;
  title: string;
  signals?: Record<string, unknown>;
  value_90d_eur: number;
  cost_eur?: number;
  confidence: number;
  data_quality: number;
  risk: Risque;
  expires_at?: string | null;
};

/** Action proposée : les 11 champs du registre sont obligatoires ici. */
export type NouvelleAction = {
  engine: CodeMoteur;
  action_type: string;
  opportunity_id?: string | null;
  target_ref?: string | null;
  /** Opportunité, en une phrase lisible. */
  title: string;
  /** Justification. */
  rationale: string;
  /** Objectif. */
  objective: string;
  kpi?: string | null;
  baseline_value?: number | null;
  expected_effect?: number | null;
  min_effect?: number | null;
  measure_window_days?: number | null;
  measure_method?: 'A' | 'B' | 'C' | 'D' | null;
  control_ref?: string | null;
  /** Coût estimé. */
  estimated_cost_eur: number;
  budget_id?: string | null;
  /** Risque. */
  risk: Risque;
  /** Confiance (0–1). */
  confidence: number;
  reversible: boolean;
  requires_sources?: string[];
  /** Résultat attendu, en une phrase. */
  expected_result: string;
  /** Action proposée : le contenu exact de ce qui sera fait. */
  payload: Record<string, unknown>;
};

export type ResultatTache = {
  statut: 'ok' | 'partiel' | 'ignoré' | 'erreur';
  message?: string;
  /** Reprise au prochain passage (tâche longue découpée). */
  cursor?: unknown;
  compteurs?: Record<string, number>;
};

export type ContexteTache = {
  boutique: string;
  maintenant: Date;
  /** Instant au-delà duquel la tâche doit rendre la main (cursor). */
  echeance: number;
  cursor: unknown;
  simulation: boolean;
};

export type Tache = (ctx: ContexteTache) => Promise<ResultatTache>;

/** Un exécuteur applique une action approuvée et sait l'annuler. */
export type Executeur = {
  /** Applique l'action. Doit renvoyer l'état antérieur si l'action est réversible. */
  executer: (action: ActionEnregistree, ctx: { simulation: boolean }) => Promise<{ previous_state?: unknown; detail?: unknown }>;
  annuler?: (action: ActionEnregistree) => Promise<void>;
};

export type ActionEnregistree = NouvelleAction & {
  id: string;
  boutique_id: string;
  status: StatutAction;
  policy_id?: string | null;
  approved_by?: string | null;
  previous_state?: unknown;
  simulated: boolean;
  created_at: string;
};
