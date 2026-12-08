import type { ConfigMcp, Niveau } from './config';
import type { Schema } from './schema';

/* Types partagés du serveur MCP. Le « magasin » est l'unique accès à la
   base du schéma mcp : une implémentation Supabase en production, une en
   mémoire dans les tests. Les outils, eux, lisent les données métier par
   le pont (routes existantes) ou par des lectures ciblées. */

export const DOMAINES = ['direction', 'commandes', 'catalogue', 'stocks', 'achats', 'finance', 'croissance', 'marche', 'conversion', 'infra', 'actions'] as const;
export type Domaine = typeof DOMAINES[number];

export type Profil = {
  user_id: string; libelle: string; email_masque: string | null; niveau_max: number;
  domaines: string[]; outils_interdits: string[]; actif: boolean;
};

export type Client = {
  client_id: string; type: 'dcr' | 'cimd' | 'jeton_personnel'; nom: string; assistant: 'claude' | 'chatgpt' | 'autre';
  redirect_uris: string[]; niveau_max: number; revoque_le: string | null; secret_empreinte?: string | null; cree_le?: string;
};

export type Demande = {
  id: string; client_id: string; redirect_uri: string; code_challenge: string; scope: string;
  state: string | null; resource: string; expire_le: string; traitee_le: string | null;
};

export type Code = {
  empreinte: string; client_id: string; user_id: string; redirect_uri: string; code_challenge: string;
  scope: string; resource: string; expire_le: string; utilise_le: string | null; famille?: string | null;
};

export type Jeton = {
  empreinte: string; famille: string; nature: 'acces' | 'rafraichissement' | 'personnel'; client_id: string; user_id: string;
  scope: string; resource: string; expire_le: string; revoque_le: string | null; utilise_le: string | null; dernier_usage_le: string | null;
};

export type StatutAction = 'en_attente' | 'en_cours' | 'executee' | 'echec' | 'annulee' | 'expiree';
export type Action = {
  id: string; type: string; niveau: number; params: Record<string, unknown>; empreinte: string; resume: string;
  consequences: string[]; montant_minor: number | null; devise: string | null; version_objet: string | null;
  user_id: string; client_id: string; statut: StatutAction; cree_le: string; expire_le: string;
  confirme_le: string | null; confirme_par: string | null; canal: string | null; execute_le: string | null;
  resultat: unknown; erreur: string | null; cle_idempotence: string | null;
};

export type Proposition = {
  id: string; type: string; titre: string; contenu: unknown; user_id: string; client_id: string; statut: string; cree_le: string;
};

/** Autorisation permanente (délégation D2) : un type d'action exécuté sans
    confirmation unitaire, au nom de la personne qui l'a donnée, dans ses
    bornes. Révocable à tout moment, expire toujours. */
export type CanalPolitique = 'operationnel' | 'commercial';
export type Politique = {
  id: string; type_action: string; categories: string[]; user_id: string; assistants: string[];
  canal: CanalPolitique; plafond_jour: number; montant_max_minor: number | null;
  expire_le: string; note: string | null; cree_le: string; cree_par: string; revoque_le: string | null; revoque_par: string | null;
};

export type LigneJournal = {
  user_id: string | null; client_id: string | null; methode: string; outil: string | null; niveau: number | null;
  resultat: 'ok' | 'refuse' | 'erreur' | 'limite' | 'arret' | 'invalide'; duree_ms: number | null; octets: number | null;
  detail: string | null; action_id?: string | null;
};

export interface Magasin {
  reglages(): Promise<Record<string, unknown>>;
  outilsDesactives(): Promise<Set<string>>;
  profil(userId: string): Promise<Profil | null>;
  /** Le compte Supabase a-t-il ENCORE app_metadata.role = 'admin' ? Lu à chaque appel, jamais en cache. */
  compteAdmin(userId: string): Promise<boolean>;
  client(clientId: string): Promise<Client | null>;
  enregistrerClient(c: Omit<Client, 'revoque_le' | 'cree_le'>): Promise<void>;
  toucherClient(clientId: string): Promise<void>;
  creerDemande(d: Omit<Demande, 'id' | 'traitee_le'>): Promise<string>;
  demande(id: string): Promise<Demande | null>;
  traiterDemande(id: string): Promise<boolean>;
  creerCode(c: Omit<Code, 'utilise_le' | 'famille'>): Promise<void>;
  /** Consomme le code une seule fois ; `deja` = le code avait déjà servi (rejeu). */
  consommerCode(empreinte: string, famille: string): Promise<{ code: Code | null; deja: boolean }>;
  creerJetons(j: Array<Omit<Jeton, 'revoque_le' | 'utilise_le' | 'dernier_usage_le'>>): Promise<void>;
  jeton(empreinte: string): Promise<Jeton | null>;
  consommerRafraichissement(empreinte: string): Promise<boolean>;
  revoquerFamille(famille: string, motif: string): Promise<void>;
  revoquerJeton(empreinte: string, motif: string): Promise<void>;
  toucherJeton(empreinte: string): Promise<void>;
  compter(cle: string, secondes: number, limite: number): Promise<boolean>;
  /** Limites du transport (mcp.consommer_appel) : minute UTC et, si cleJour, journée de Paris, vérifiées
   *  ensemble ; un refus ne consomme rien. Rend les compteurs (après l'appel s'il passe, en l'état sinon). */
  consommerAppel(p: { cleMinute: string; limiteMinute: number; cleJour: string | null; limiteJour: number | null }): Promise<{ refus: 'minute' | 'jour' | null; minute: number; jour: number | null }>;
  journaliser(l: LigneJournal): Promise<void>;
  creerAction(a: Omit<Action, 'id' | 'statut' | 'cree_le' | 'confirme_le' | 'confirme_par' | 'canal' | 'execute_le' | 'resultat' | 'erreur'>): Promise<Action>;
  action(id: string): Promise<Action | null>;
  actionParCle(cle: string): Promise<Action | null>;
  /** Actions de même empreinte (en attente, en cours ou exécutées), les plus récentes d'abord : même action réelle, quel que soit l'assistant (I5). */
  actionsParEmpreinte(empreinte: string): Promise<Action[]>;
  prendreAction(id: string, empreinte: string, par: string, canal: 'back_office' | 'conversation' | 'politique'): Promise<Action | null>;
  /** Autorisations permanentes en vigueur (non révoquées, non expirées) d'une personne pour un type. */
  politiquesActives(userId: string, type: string): Promise<Politique[]>;
  /** Transition conditionnelle : executee/echec depuis en_cours, annulee/expiree depuis en_attente. Faux si l'état a changé. */
  terminerAction(id: string, statut: 'executee' | 'echec' | 'annulee' | 'expiree', resultat: unknown, erreur: string | null): Promise<boolean>;
  listerActions(f: { userId?: string; statut?: string; limite: number }): Promise<Action[]>;
  creerProposition(p: Omit<Proposition, 'id' | 'statut' | 'cree_le'>): Promise<Proposition>;
  listerPropositions(f: { userId?: string; limite: number }): Promise<Proposition[]>;
}

/** Personne + assistant qui appellent, droits effectifs déjà réduits. */
export type Acteur = {
  userId: string;
  libelle: string;
  emailMasque: string | null;
  clientId: string;
  assistant: string;
  niveau: Niveau;
  domaines: Set<string>;
  outilsInterdits: Set<string>;
  natureJeton: Jeton['nature'];
};

export type StatutDonnees = 'reel' | 'estime' | 'mixte' | 'manquant' | 'sans_objet';

export type ResultatOutil = {
  donnees: unknown;
  statut_donnees: StatutDonnees;
  sources: string[];
  avertissements?: string[];
  resume?: string;
};

export type RouteHandler = (req: any, ctx?: any) => Promise<Response>;

export type AppelRoute = {
  methode?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  chemin: string;
  query?: Record<string, string | number | boolean | null | undefined>;
  corps?: unknown;
  params?: Record<string, string>;
};

export interface Pont {
  appeler(handler: RouteHandler, appel: AppelRoute): Promise<{ statut: number; json: any }>;
}

export type ContexteOutil = {
  acteur: Acteur;
  magasin: Magasin;
  config: ConfigMcp;
  reglages: Record<string, unknown>;
  pont: Pont;
  maintenant: Date;
  /** Lectures métier directes (Supabase service) ; remplacé par une doublure en test. */
  db: any;
};

export type Outil = {
  nom: string;
  titre: string;
  description: string;
  domaine: string;
  niveau: 1 | 2 | 3 | 4;
  entree: Schema;
  /** Lecture seule : aucune écriture nulle part. */
  lectureSeule: boolean;
  /** Effet irréversible possible (remboursement, envoi…) : les clients demandent confirmation. */
  destructif?: boolean;
  idempotent?: boolean;
  /** Outil financier par nature (trésorerie, bénéfice, coûts, contribution) : exige EN PLUS le
      domaine finance, présent seulement si la connexion a la portée mcp:finance. */
  finance?: boolean;
  executer(ctx: ContexteOutil, args: Record<string, any>): Promise<ResultatOutil>;
};

export class ErreurOutil extends Error {
  constructor(message: string, public code: 'introuvable' | 'invalide' | 'refuse' | 'indisponible' | 'conflit' = 'invalide') {
    super(message);
  }
}
