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
import { empreinte as sha256, empreinteAction } from './crypto';
import { retirerFinance } from './confidentialite';
import { texteSansFinance } from './outils/communs';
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
  /** Point 2 (titulaire) : « longue » = brouillon ou proposition commerciale, disponible plusieurs jours
   *  (réglage actions.validite_longue_heures). Réservé aux types dont l'EXÉCUTEUR revalide tout à la
   *  confirmation (état, version, contenu, date, stocks, garde-fous) et qui ne dépensent rien, n'envoient
   *  rien à un client et ne publient rien. Absent = courte (actions.validite_minutes) : actions sensibles. */
  validite?: 'courte' | 'longue';
  /** Action sur un réglage financier (pilotage du 8/12) : préparée et confirmée seulement avec la portée finance ;
   *  un lecteur sans elle n'en voit que le titre (ses valeurs ne sont pas toutes des montants que le masque reconnaît). */
  finance?: boolean;
  executeur: Executeur;
};

export const VALIDITE_LONGUE_HEURES_DEFAUT = 72;

/** Durée de validité d'une action préparée de ce type, en millisecondes, bornée quel que soit le réglage. */
export function dureeValiditeMs(t: Pick<TypeAction, 'validite'>, reglages: Record<string, unknown>): number {
  if (t.validite === 'longue') return Math.min(168, Math.max(1, Number(reglages['actions.validite_longue_heures']) || VALIDITE_LONGUE_HEURES_DEFAUT)) * 3_600_000;
  return Math.min(60, Math.max(2, Number(reglages['actions.validite_minutes']) || 15)) * 60_000;
}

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
  if (t.finance && !ctx.acteur.domaines.has('finance')) throw new ErreurOutil(`Préparer « ${t.titre} » demande la portée finance.`, 'refuse');
  // Clé d'idempotence PAR PERSONNE (jamais par assistant) : la même clé, d'où qu'elle vienne, rend la même action.
  // La présentation est filtrée selon la portée du LECTEUR (contre-audit Supply I1/I2), jamais celle du préparateur.
  // Une action de même clé expirée, annulée ou échouée ne bloque pas une nouvelle préparation (sinon : coincé jusqu'au
  // lendemain) ; la nouvelle ligne part alors sans clé, l'empreinte ci-dessous suffit à dédoublonner les rejeux.
  const validiteMs = dureeValiditeMs(t, ctx.reglages);
  const montant = p.montantMinor ?? null;
  const version = p.versionObjet ?? null;
  const params = p.params;
  const empreinte = empreinteAction({ type: t.type, params, userId: ctx.acteur.userId, montantMinor: montant, versionObjet: version });
  const n = ctx.maintenant.getTime();
  // I5 (titulaire) : la même intention, préparée par deux assistants avec des clés différentes ou sans clé, a la même
  // empreinte. Une action identique encore en attente (non expirée) ou en cours est rendue telle quelle : aucune
  // deuxième ligne, donc aucune deuxième exécution sous autorisation permanente.
  const jumelles = await ctx.magasin.actionsParEmpreinte(empreinte);
  // Identique exécutée il y a moins de 60 minutes : une action en attente se prépare ou se rend (rien n'est retiré) mais
  // la prise la refusera jusqu'à la fin de la fenêtre ; on le dit tout de suite, sans aucun montant.
  const avis = (a: Action) => {
    const r = a.statut === 'en_attente' && jumelles.find(x => x.id !== a.id && x.statut === 'executee' && !!x.execute_le && Date.parse(x.execute_le) > n - 60 * 60_000);
    return r ? { identique_recente: { action_id: r.id, execute_le: r.execute_le, note: 'Une action identique a été exécutée il y a moins de 60 minutes : celle-ci ne pourra pas être exécutée avant la fin de ce délai.' } } : {};
  };
  let cle = p.cleIdempotence ? `${ctx.acteur.userId}:${p.cleIdempotence}`.slice(0, 120) : null;
  if (cle) {
    const existante = await ctx.magasin.actionParCle(cle);
    const morte = existante && (['expiree', 'annulee', 'echec'].includes(existante.statut)
      || (existante.statut === 'en_attente' && Date.parse(existante.expire_le) <= n));
    if (existante && !morte) return { ...presenter(ctx, existante, true), ...avis(existante) };
    if (morte) cle = null;
  }
  // « En cours » depuis plus de 15 min = arrêt brutal (délai dépassé, redéploiement) : elle ne bloque plus ses jumelles,
  // comme dans mcp.prendre_action ; elle-même n'est jamais reprise.
  const vivante = jumelles.find(x => (x.statut === 'en_cours' && !!x.confirme_le && Date.parse(x.confirme_le) > n - 15 * 60_000)
    || (x.statut === 'en_attente' && Date.parse(x.expire_le) > n));
  if (vivante) return { ...presenter(ctx, vivante, true), ...avis(vivante) };
  let a = await ctx.magasin.creerAction({
    type: t.type, niveau: t.niveau, params,
    empreinte,
    resume: p.resume.slice(0, 1000), consequences: p.consequences.slice(0, 12).map(c => c.slice(0, 300)),
    montant_minor: montant, devise: p.devise ?? (montant !== null ? 'EUR' : null), version_objet: version,
    user_id: ctx.acteur.userId, client_id: ctx.acteur.clientId,
    expire_le: new Date(ctx.maintenant.getTime() + validiteMs).toISOString(),
    cle_idempotence: cle,
  });
  const delegue = await executerSousPolitique(ctx, t, a);
  if (delegue) { a = delegue.action; return { ...presenter(ctx, a, false), ...avis(a), politique: delegue.resume }; }
  return { ...presenter(ctx, a, false), ...avis(a) };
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

/** Note n° 4 du titulaire (8/12) : une action en attente dont l'échéance est passée EST expirée, même tant qu'aucune
 *  tentative de confirmation ne l'a marquée en base. Toute lecture (assistant, back-office) l'affiche « expiree ». */
export function statutLu(a: Pick<Action, 'statut' | 'expire_le'>, maintenantMs = Date.now()): Action['statut'] {
  return a.statut === 'en_attente' && Date.parse(a.expire_le) <= maintenantMs ? 'expiree' : a.statut;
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

/* Lecture d'une action selon la portée du LECTEUR (contre-audit Supply I1/I2, consigne du titulaire) :
   les actions sont rangées par personne, la portée finance se règle par assistant. Sans la finance,
   toute lecture (reprise, liste, détail, confirmation) passe par le même filtre qu'une réponse neuve :
   montants et taux financiers masqués dans les textes, clés financières retirées du résultat (en
   profondeur), textes du résultat masqués aussi. Rien d'autre ne change : mêmes outils, mêmes droits. */
export function vueLecteur(acteur: Pick<Acteur, 'domaines'>, a: Pick<Action, 'resume' | 'consequences' | 'resultat' | 'erreur'> & { type?: string }) {
  if (acteur.domaines.has('finance')) return { resume: a.resume, consequences: a.consequences, resultat: a.resultat ?? null, erreur: a.erreur ?? null };
  // Type financier : rien que le titre, ni valeurs, ni conséquences, ni résultat, ni texte d'erreur.
  const t = a.type ? typeAction(a.type) : undefined;
  if (t?.finance) return { resume: `${t.titre} (détail visible avec la portée finance)`, consequences: [], resultat: null, erreur: a.erreur ? 'échec (détail visible avec la portée finance)' : null };
  const profond = (v: unknown, n = 0): unknown =>
    typeof v === 'string' ? texteSansFinance(v)
    : n > 12 || v === null || typeof v !== 'object' ? v
    : Array.isArray(v) ? v.map(x => profond(x, n + 1))
    : Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, profond(x, n + 1)]));
  return {
    resume: texteSansFinance(a.resume) ?? '',
    consequences: (a.consequences || []).map(c => texteSansFinance(c) ?? ''),
    resultat: profond(retirerFinance(a.resultat ?? null)),
    erreur: a.erreur ? texteSansFinance(a.erreur) : null,
  };
}

function presenter(ctx: ContexteOutil, a: Action, existante: boolean) {
  const t = typeAction(a.type)!;
  const v = vueLecteur(ctx.acteur, a);
  return {
    action_id: a.id,
    empreinte: a.empreinte,
    type: a.type,
    statut: a.statut,
    resume: v.resume,
    consequences: v.consequences,
    montant_eur: a.montant_minor === null ? null : a.montant_minor / 100,
    expire_le: a.expire_le,
    validite: t.validite === 'longue'
      ? 'longue : brouillon ou proposition, disponible plusieurs jours ; données revérifiées à la confirmation (refusée si elles ont changé)'
      : 'courte : action sensible, à confirmer rapidement',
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
export type RefusConfirmation = { raison: string; code: 'refuse' | 'conflit' | 'expiree' | 'coupee' };

/** Contrôles d'une confirmation, dans l'ordre, SANS rien écrire : ceux de confirmerAction, réutilisés par le
 *  lot (récapitulatif groupé du 8/12) pour tout vérifier avant la première exécution. */
export function refusConfirmation(reglages: Record<string, unknown>, a: Action, t: TypeAction, par: Acteur, canal: 'back_office' | 'conversation', maintenantMs: number): RefusConfirmation | null {
  if (a.statut !== 'en_attente') return { raison: `Action déjà ${a.statut}`, code: 'conflit' };
  if (Date.parse(a.expire_le) <= maintenantMs) return { raison: 'Action expirée : la préparer de nouveau', code: 'expiree' };
  if (reglages['arret_urgence'] === true) return { raison: 'Arrêt d’urgence actif', code: 'coupee' };
  if (reglages['execution.active'] !== true) return { raison: 'Exécution coupée par le titulaire (réglage execution.active)', code: 'coupee' };
  if (reglages[`actions.${a.type}.active`] === false) return { raison: 'Ce type d’action est désactivé', code: 'coupee' };
  if (par.userId !== a.user_id) return { raison: 'Seule la personne qui a préparé l’action peut la confirmer', code: 'refuse' };
  if (par.niveau < t.niveau) return { raison: `Niveau ${t.niveau} requis pour confirmer`, code: 'refuse' };
  if (t.finance && !par.domaines.has('finance')) return { raison: 'Portée finance requise pour confirmer cette action', code: 'refuse' };
  if (canal === 'conversation' && !conversationAutorisee(reglages, t, a)) return { raison: 'Confirmation dans la conversation non autorisée pour cette action : confirmer depuis le back-office', code: 'refuse' };
  return null;
}

/** Empreinte d'un lot (récapitulatif groupé) : les paires action/empreinte, triées — l'ordre de présentation n'y entre pas. */
export function empreinteLot(paires: ReadonlyArray<{ action_id: string; empreinte: string }>): string {
  return sha256(paires.map(p => `${p.action_id}:${p.empreinte}`).sort().join('\n'));
}

/** Confirme puis exécute. `pontPour` fabrique le pont au nom de la personne qui confirme. */
export async function confirmerAction(p: {
  magasin: Magasin; reglages: Record<string, unknown>; id: string; empreinte: string;
  par: Acteur; canal: 'back_office' | 'conversation'; pontPour: (a: Acteur) => Pont; db: any;
}): Promise<ResultatConfirmation> {
  const a = await p.magasin.action(p.id);
  if (!a) return { ok: false, raison: 'Action introuvable', code: 'introuvable' };
  const t = typeAction(a.type);
  if (!t) return { ok: false, raison: 'Type d’action retiré du serveur', code: 'refuse' };
  const refus = refusConfirmation(p.reglages, a, t, p.par, p.canal, Date.now());
  if (refus) {
    if (refus.code === 'expiree') await p.magasin.terminerAction(a.id, 'expiree', null, 'expirée avant confirmation');
    return { ok: false, ...refus };
  }

  const prise = await p.magasin.prendreAction(a.id, p.empreinte, p.par.userId, p.canal);
  // I5 : mcp.prendre_action refuse aussi quand une action IDENTIQUE (même empreinte) est en cours ou a été exécutée
  // il y a moins de 60 minutes (verrou sur l'empreinte) : jamais deux fois la même action réelle.
  if (!prise) return { ok: false, raison: 'Non exécutée : empreinte différente, action expirée ou déjà prise, ou action identique en cours ou exécutée il y a moins de 60 minutes', code: 'conflit' };
  const fin = await executerPrise(p.magasin, t, prise, p.pontPour(p.par), p.db);
  return fin.ok ? { ok: true, action: fin.action } : { ok: false, raison: 'Échec de l’exécution : ' + fin.raison, code: 'conflit' };
}
