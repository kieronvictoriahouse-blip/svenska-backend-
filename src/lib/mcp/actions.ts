/* ═══════════════════════════════════════════════════════════════════
   Actions sensibles en deux étapes

   1. Préparer (outil preparer_*) : l'action est enregistrée, figée
      (trigger mcp.actions_figees), avec ses conséquences, son montant,
      l'état de l'objet au moment de la préparation et une empreinte
      SHA-256 de (type, paramètres, personne, montant, version).
   2. Confirmer : par la MÊME personne, avant expiration, une seule fois
      (mcp.prendre_action, mise à jour conditionnelle). Par défaut depuis
      le back-office (Paramètres → Assistants IA / MCP) ; dans la
      conversation seulement pour les types que le titulaire y autorise,
      jamais pour un remboursement.

   L'exécution réutilise les routes existantes (pont) et vérifie que
   l'objet n'a pas changé depuis la préparation (contrôle de concurrence).
   Tout est coupé tant que le réglage execution.active vaut false.
   ═══════════════════════════════════════════════════════════════════ */
import { empreinteAction } from './crypto';
import type { Acteur, Action, CanalPolitique, ContexteOutil, Magasin, Pont } from './types';
import { ErreurOutil } from './types';

/** `db` : client de lecture (supabaseAdmin en production) pour les contrôles de version ; les écritures passent par le pont. */
export type Executeur = (p: { pont: Pont; action: Action; db: any }) => Promise<unknown>;

export type TypeAction = {
  type: string;
  niveau: 3 | 4;
  titre: string;
  /** Peut être confirmée dans la conversation si le titulaire l'autorise (réglage actions.<type>.conversation). */
  conversationPossible: boolean;
  /** Peut être couverte par une autorisation permanente (D2). Absent = jamais : confirmation à chaque fois. */
  delegation?: { canal: CanalPolitique; categories: readonly string[]; categorie: (params: Record<string, unknown>) => string };
  executeur: Executeur;
};

const types = new Map<string, TypeAction>();

export function declarerTypeAction(t: TypeAction) {
  types.set(t.type, t);
}
export function typeAction(type: string): TypeAction | undefined {
  return types.get(type);
}
export function typesActions(): TypeAction[] {
  return Array.from(types.values());
}

export function lienConfirmation(origine: string | null, id: string): string | null {
  return origine ? `${origine}/admin/mcp?action=${id}` : null;
}

export type Preparation = {
  type: string;
  params: Record<string, unknown>;
  resume: string;
  consequences: string[];
  montantMinor?: number | null;
  devise?: string | null;
  versionObjet?: string | null;
  cleIdempotence?: string | null;
};

export async function preparerAction(ctx: ContexteOutil, p: Preparation) {
  const t = typeAction(p.type);
  if (!t) throw new ErreurOutil('Type d’action inconnu : ' + p.type);
  if (ctx.acteur.niveau < t.niveau) throw new ErreurOutil(`Préparer « ${t.titre} » demande le niveau ${t.niveau}.`, 'refuse');
  if (p.cleIdempotence) {
    const existante = await ctx.magasin.actionParCle(`${ctx.acteur.userId}:${p.cleIdempotence}`);
    // Reprise par un assistant sans la portée finance d'une action préparée avec : présentation réduite (contre-audit Supply I1).
    if (existante) return presenter(ctx, existante, true);
  }
  const minutes = Math.min(60, Math.max(2, Number(ctx.reglages['actions.validite_minutes']) || 15));
  const montant = p.montantMinor ?? null;
  const version = p.versionObjet ?? null;
  // Portée finance vue à la préparation : figée dans les paramètres (donc dans l'empreinte). Un assistant
  // sans cette portée ne lit alors ni le résumé, ni les conséquences, ni le résultat de l'action (I1/I2).
  const params = ctx.acteur.domaines.has('finance') ? { ...p.params, [PORTEE_FINANCE]: true } : p.params;
  let a = await ctx.magasin.creerAction({
    type: t.type, niveau: t.niveau, params,
    empreinte: empreinteAction({ type: t.type, params, userId: ctx.acteur.userId, montantMinor: montant, versionObjet: version }),
    resume: p.resume.slice(0, 1000), consequences: p.consequences.slice(0, 12).map(c => c.slice(0, 300)),
    montant_minor: montant, devise: p.devise ?? (montant !== null ? 'EUR' : null), version_objet: version,
    user_id: ctx.acteur.userId, client_id: ctx.acteur.clientId,
    expire_le: new Date(ctx.maintenant.getTime() + minutes * 60_000).toISOString(),
    cle_idempotence: p.cleIdempotence ? `${ctx.acteur.userId}:${p.cleIdempotence}`.slice(0, 120) : null,
  });
  const delegue = await executerSousPolitique(ctx, t, a);
  if (delegue) { a = delegue.action; return { ...presenter(ctx, a, false), politique: delegue.resume }; }
  return presenter(ctx, a, false);
}

/* Délégation D2 : si une autorisation permanente de la personne couvre ce
   type (et sa catégorie, pour cet assistant), l'action préparée est prise
   et exécutée tout de suite, canal « politique ». Mêmes coupe-circuits
   qu'une confirmation : arrêt d'urgence, execution.active, type actif,
   plus le réglage politiques.actives. Le plafond journalier de
   l'autorisation est compté AVANT l'exécution. */
async function executerSousPolitique(ctx: ContexteOutil, t: TypeAction, a: Action) {
  if (!t.delegation || backOfficeSeulement(a)) return null;
  const r = ctx.reglages;
  if (r['arret_urgence'] === true || r['execution.active'] !== true || r[`actions.${t.type}.active`] === false) return null;
  if (r['politiques.actives'] !== true) return null;   // absent = coupé
  if (ctx.acteur.niveau < t.niveau) return null;
  const categorie = t.delegation.categorie(a.params);
  const maintenant = ctx.maintenant.getTime();
  const candidates = (await ctx.magasin.politiquesActives(ctx.acteur.userId, t.type)).filter(p =>
    p.type_action === t.type && p.user_id === ctx.acteur.userId
    && !p.revoque_le && Date.parse(p.expire_le) > maintenant && p.canal === t.delegation!.canal
    && (p.categories.length === 0 || p.categories.includes(categorie))
    && p.assistants.includes(ctx.acteur.assistant)
    && (a.montant_minor === null || (p.montant_max_minor !== null && a.montant_minor <= p.montant_max_minor)));
  if (!candidates.length) return null;
  // Plafond global par type, toutes autorisations et personnes confondues (MCP-01) : au-delà, l'action attend une confirmation.
  const g = r['politiques.plafond_jour_global'];
  const plafondGlobal = Number.isInteger(g) && (g as number) >= 1 && (g as number) <= 500 ? (g as number) : 20;
  if (!(await ctx.magasin.compter(`polg:${t.type}`, 86_400, plafondGlobal))) return null;
  for (const p of candidates) {
    if (!(await ctx.magasin.compter(`pol:${p.id}`, 86_400, p.plafond_jour))) continue;   // plafond atteint : essayer la suivante
    const prise = await ctx.magasin.prendreAction(a.id, a.empreinte, ctx.acteur.userId, 'politique');
    if (!prise) return null;
    const fin = await executerPrise(ctx.magasin, t, prise, ctx.pont, ctx.db, { politique_id: p.id });
    await ctx.magasin.journaliser({ user_id: ctx.acteur.userId, client_id: ctx.acteur.clientId, methode: 'politique', outil: t.type, niveau: t.niveau, resultat: fin.ok ? 'ok' : 'erreur', duree_ms: null, octets: null, detail: `autorisation ${p.id.slice(0, 8)} (${categorie}) : ${fin.ok ? 'exécutée' : fin.raison}`.slice(0, 300), action_id: a.id });
    return { action: fin.action, resume: { autorisation: p.id, categorie, execute: fin.ok, erreur: fin.ok ? null : fin.raison } };
  }
  return null;
}

/** Exécute une action déjà prise (en_cours) et la termine. */
async function executerPrise(magasin: Magasin, t: TypeAction, prise: Action, pont: Pont, db: any, extra: Record<string, unknown> = {}): Promise<{ ok: true; action: Action } | { ok: false; raison: string; action: Action }> {
  const avecExtra = (x: unknown) => (Object.keys(extra).length ? { ...extra, resultat: x ?? null } : x ?? null);
  try {
    const resultat = await t.executeur({ pont, action: prise, db });
    await magasin.terminerAction(prise.id, 'executee', avecExtra(resultat), null);
    return { ok: true, action: { ...prise, statut: 'executee', resultat: avecExtra(resultat) } };
  } catch (e: any) {
    const raison = String(e?.message || e).slice(0, 500);
    await magasin.terminerAction(prise.id, 'echec', Object.keys(extra).length ? extra : null, raison);
    return { ok: false, raison, action: { ...prise, statut: 'echec', erreur: raison } };
  }
}

export function conversationAutorisee(reglages: Record<string, unknown>, t: TypeAction, a?: Pick<Action, 'params'> | null): boolean {
  return t.conversationPossible && reglages[`actions.${t.type}.conversation`] === true && !backOfficeSeulement(a);
}

/** Paramètre figé (dans l'empreinte) posé à la préparation : cette action-ci ne se confirme
 *  qu'au back-office, quel que soit le réglage du type (contre-audit Conversion L5-B : sans la
 *  portée finance, le contrôle du coût d'achat se fait à la confirmation, hors conversation). */
export const BACK_OFFICE_SEULEMENT = 'back_office_seulement';
export function backOfficeSeulement(a?: Pick<Action, 'params'> | null): boolean {
  return (a?.params as Record<string, unknown> | undefined)?.[BACK_OFFICE_SEULEMENT] === true;
}

/** Marque posée à la préparation quand l'assistant avait la portée finance (dans l'empreinte). */
export const PORTEE_FINANCE = 'portee_finance';
export function financeVue(a?: Pick<Action, 'params'> | null): boolean {
  return (a?.params as Record<string, unknown> | undefined)?.[PORTEE_FINANCE] === true;
}
/** Cette personne-ci, par cet assistant-ci, ne doit rien lire du contenu de l'action (préparée avec la finance, appelant sans). */
export function contenuMasque(acteur: Pick<Acteur, 'domaines'>, a: Pick<Action, 'params'>): boolean {
  return financeVue(a) && !acteur.domaines.has('finance');
}
export const MOTIF_MASQUE = 'Action préparée avec la portée finance : détail, confirmation et suivi depuis le back-office.';

function presenter(ctx: ContexteOutil, a: Action, existante: boolean) {
  const t = typeAction(a.type)!;
  if (contenuMasque(ctx.acteur, a)) {
    // Ni résumé, ni conséquences, ni montant, ni empreinte : rien de ce que la finance a fait écrire.
    return {
      action_id: a.id, type: a.type, titre: t.titre, statut: a.statut, expire_le: a.expire_le, deja_preparee: existante,
      contenu_masque: true,
      confirmation: { back_office: lienConfirmation(ctx.config.origine, a.id), conversation: MOTIF_MASQUE },
    };
  }
  return {
    action_id: a.id,
    empreinte: a.empreinte,
    type: a.type,
    statut: a.statut,
    resume: a.resume,
    consequences: a.consequences,
    montant_eur: a.montant_minor === null ? null : a.montant_minor / 100,
    expire_le: a.expire_le,
    deja_preparee: existante,
    execution_active: ctx.reglages['execution.active'] === true,
    confirmation: {
      back_office: lienConfirmation(ctx.config.origine, a.id),
      conversation: conversationAutorisee(ctx.reglages, t, a)
        ? 'Possible : appeler action_confirmer avec action_id et empreinte, après accord explicite de l’utilisateur.'
        : backOfficeSeulement(a) ? 'Non autorisée pour cette action : le titulaire confirme depuis le back-office (contrôles financiers faits à la confirmation).'
        : 'Non autorisée pour ce type : le titulaire confirme depuis le back-office.',
    },
  };
}

export type ResultatConfirmation = { ok: true; action: Action } | { ok: false; raison: string; code: 'introuvable' | 'refuse' | 'conflit' | 'expiree' | 'coupee' };

/** Confirme puis exécute. `pontPour` fabrique le pont au nom de la personne qui confirme. */
export async function confirmerAction(p: {
  magasin: Magasin; reglages: Record<string, unknown>; id: string; empreinte: string;
  par: Acteur; canal: 'back_office' | 'conversation'; pontPour: (a: Acteur) => Pont; db: any;
}): Promise<ResultatConfirmation> {
  const a = await p.magasin.action(p.id);
  if (!a) return { ok: false, raison: 'Action introuvable', code: 'introuvable' };
  const t = typeAction(a.type);
  if (!t) return { ok: false, raison: 'Type d’action retiré du serveur', code: 'refuse' };
  // Préparée avec la finance, confirmée en conversation par un assistant sans : refus (même si l'empreinte était connue).
  if (p.canal === 'conversation' && contenuMasque(p.par, a)) return { ok: false, raison: MOTIF_MASQUE, code: 'refuse' };
  if (a.statut !== 'en_attente') return { ok: false, raison: `Action déjà ${a.statut}`, code: 'conflit' };
  if (Date.parse(a.expire_le) <= Date.now()) {
    await p.magasin.terminerAction(a.id, 'expiree', null, 'expirée avant confirmation');
    return { ok: false, raison: 'Action expirée : la préparer de nouveau', code: 'expiree' };
  }
  if (p.reglages['arret_urgence'] === true) return { ok: false, raison: 'Arrêt d’urgence actif', code: 'coupee' };
  if (p.reglages['execution.active'] !== true) return { ok: false, raison: 'Exécution coupée par le titulaire (réglage execution.active)', code: 'coupee' };
  if (p.reglages[`actions.${a.type}.active`] === false) return { ok: false, raison: 'Ce type d’action est désactivé', code: 'coupee' };
  if (p.par.userId !== a.user_id) return { ok: false, raison: 'Seule la personne qui a préparé l’action peut la confirmer', code: 'refuse' };
  if (p.par.niveau < t.niveau) return { ok: false, raison: `Niveau ${t.niveau} requis pour confirmer`, code: 'refuse' };
  if (p.canal === 'conversation' && !conversationAutorisee(p.reglages, t, a)) return { ok: false, raison: 'Confirmation dans la conversation non autorisée pour cette action : confirmer depuis le back-office', code: 'refuse' };

  const prise = await p.magasin.prendreAction(a.id, p.empreinte, p.par.userId, p.canal);
  if (!prise) return { ok: false, raison: 'Empreinte différente, action expirée ou déjà prise', code: 'conflit' };
  const fin = await executerPrise(p.magasin, t, prise, p.pontPour(p.par), p.db);
  return fin.ok ? { ok: true, action: fin.action } : { ok: false, raison: 'Échec de l’exécution : ' + fin.raison, code: 'conflit' };
}
