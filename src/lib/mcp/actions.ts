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
import type { Acteur, Action, ContexteOutil, Magasin, Pont } from './types';
import { ErreurOutil } from './types';

/** `db` : client de lecture (supabaseAdmin en production) pour les contrôles de version ; les écritures passent par le pont. */
export type Executeur = (p: { pont: Pont; action: Action; db: any }) => Promise<unknown>;

export type TypeAction = {
  type: string;
  niveau: 3 | 4;
  titre: string;
  /** Peut être confirmée dans la conversation si le titulaire l'autorise (réglage actions.<type>.conversation). */
  conversationPossible: boolean;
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
    if (existante) return presenter(ctx, existante, true);
  }
  const minutes = Math.min(60, Math.max(2, Number(ctx.reglages['actions.validite_minutes']) || 15));
  const montant = p.montantMinor ?? null;
  const version = p.versionObjet ?? null;
  const a = await ctx.magasin.creerAction({
    type: t.type, niveau: t.niveau, params: p.params,
    empreinte: empreinteAction({ type: t.type, params: p.params, userId: ctx.acteur.userId, montantMinor: montant, versionObjet: version }),
    resume: p.resume.slice(0, 1000), consequences: p.consequences.slice(0, 12).map(c => c.slice(0, 300)),
    montant_minor: montant, devise: p.devise ?? (montant !== null ? 'EUR' : null), version_objet: version,
    user_id: ctx.acteur.userId, client_id: ctx.acteur.clientId,
    expire_le: new Date(ctx.maintenant.getTime() + minutes * 60_000).toISOString(),
    cle_idempotence: p.cleIdempotence ? `${ctx.acteur.userId}:${p.cleIdempotence}`.slice(0, 120) : null,
  });
  return presenter(ctx, a, false);
}

export function conversationAutorisee(reglages: Record<string, unknown>, t: TypeAction): boolean {
  return t.conversationPossible && reglages[`actions.${t.type}.conversation`] === true;
}

function presenter(ctx: ContexteOutil, a: Action, existante: boolean) {
  const t = typeAction(a.type)!;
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
      conversation: conversationAutorisee(ctx.reglages, t)
        ? 'Possible : appeler action_confirmer avec action_id et empreinte, après accord explicite de l’utilisateur.'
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
  if (p.canal === 'conversation' && !conversationAutorisee(p.reglages, t)) return { ok: false, raison: 'Confirmation dans la conversation non autorisée pour ce type : confirmer depuis le back-office', code: 'refuse' };

  const prise = await p.magasin.prendreAction(a.id, p.empreinte, p.par.userId, p.canal);
  if (!prise) return { ok: false, raison: 'Empreinte différente, action expirée ou déjà prise', code: 'conflit' };
  try {
    const resultat = await t.executeur({ pont: p.pontPour(p.par), action: prise, db: p.db });
    await p.magasin.terminerAction(prise.id, 'executee', resultat ?? null, null);
    return { ok: true, action: { ...prise, statut: 'executee', resultat } };
  } catch (e: any) {
    const raison = String(e?.message || e).slice(0, 500);
    await p.magasin.terminerAction(prise.id, 'echec', null, raison);
    return { ok: false, raison: 'Échec de l’exécution : ' + raison, code: 'conflit' };
  }
}
