import { confirmerAction, contenuMasque, conversationAutorisee, lienConfirmation, MOTIF_MASQUE, typeAction } from '../actions';
import { masquerMontants, voirFinance } from './communs';
import { S } from '../schema';
import type { Action, ContexteOutil, Outil } from '../types';
import { ErreurOutil } from '../types';

/* Actions en deux étapes : consultation, confirmation dans la conversation
   (seulement pour les types que le titulaire y autorise, jamais pour un
   remboursement), annulation, et propositions enregistrées. Chacun ne voit
   que ses propres actions. */

function presenter(ctx: ContexteOutil, a: Action) {
  const t = typeAction(a.type);
  if (contenuMasque(ctx.acteur, a)) {
    // Préparée avec la portée finance, lue sans (contre-audit Supply I2) : ni résumé, ni conséquences, ni montant,
    // ni résultat, ni erreur, ni empreinte. Le back-office montre tout au titulaire.
    return {
      action_id: a.id, type: a.type, titre: t?.titre ?? a.type, statut: a.statut, cree_le: a.cree_le, expire_le: a.expire_le,
      contenu_masque: true, confirmable_ici: false, lien_back_office: lienConfirmation(ctx.config.origine, a.id), motif: MOTIF_MASQUE,
    };
  }
  return {
    action_id: a.id, type: a.type, titre: t?.titre ?? a.type, statut: a.statut, resume: a.resume, consequences: a.consequences,
    montant_eur: a.montant_minor === null ? null : a.montant_minor / 100, cree_le: a.cree_le, expire_le: a.expire_le,
    empreinte: a.statut === 'en_attente' ? a.empreinte : undefined,
    confirmable_ici: !!t && a.statut === 'en_attente' && conversationAutorisee(ctx.reglages, t, a),
    lien_back_office: lienConfirmation(ctx.config.origine, a.id),
    resultat: a.resultat ?? null, erreur: a.erreur ?? null,
  };
}

async function maMienne(ctx: ContexteOutil, id: string): Promise<Action> {
  const a = await ctx.magasin.action(id);
  if (!a || a.user_id !== ctx.acteur.userId) throw new ErreurOutil('Action introuvable', 'introuvable');
  return a;
}

export const outilsActions: Outil[] = [
  {
    nom: 'actions_lister',
    titre: 'Mes actions préparées',
    domaine: 'actions',
    niveau: 2,
    lectureSeule: true,
    description: 'Actions sensibles que vous avez préparées (en attente de confirmation, exécutées, échouées, annulées, expirées), les plus récentes d’abord.',
    entree: S.objet({ statut: S.choix('Statut', ['en_attente', 'en_cours', 'executee', 'echec', 'annulee', 'expiree']), limite: S.entier('Nombre maximum', 1, 50, 20) }),
    async executer(ctx, a) {
      const l = await ctx.magasin.listerActions({ userId: ctx.acteur.userId, statut: a.statut, limite: a.limite });
      return { donnees: l.map(x => presenter(ctx, x)), statut_donnees: 'reel', sources: ['mcp.actions'] };
    },
  },
  {
    nom: 'action_consulter',
    titre: 'Consulter une action préparée',
    domaine: 'actions',
    niveau: 2,
    lectureSeule: true,
    description: 'Détail d’une action préparée : résumé, conséquences, montant, expiration, statut, résultat ou erreur d’exécution, et comment la confirmer.',
    entree: S.objet({ action_id: S.uuid('Action') }, ['action_id']),
    async executer(ctx, a) {
      return { donnees: presenter(ctx, await maMienne(ctx, a.action_id)), statut_donnees: 'reel', sources: ['mcp.actions'] };
    },
  },
  {
    nom: 'action_confirmer',
    titre: 'Confirmer et exécuter une action préparée',
    domaine: 'actions',
    niveau: 3,
    lectureSeule: false,
    destructif: true,
    idempotent: false,
    description: 'Exécute une action préparée, UNIQUEMENT après que l’utilisateur a explicitement dit oui à son résumé dans ce message-ci. Passer l’action_id et l’empreinte reçus à la préparation, sans les modifier. Refusé si le type n’est pas autorisé en conversation (le titulaire confirme alors depuis le back-office), si l’action a expiré, a changé, a déjà été exécutée, ou si l’exécution est coupée. Jamais pour un remboursement.',
    entree: S.objet({
      action_id: S.uuid('Action'),
      empreinte: S.texte('Empreinte renvoyée à la préparation', 64, { pattern: '^[0-9a-f]{64}$' }),
    }, ['action_id', 'empreinte']),
    async executer(ctx, a) {
      const act = await maMienne(ctx, a.action_id);
      if (contenuMasque(ctx.acteur, act)) throw new ErreurOutil('Confirmation refusée à cet assistant. ' + MOTIF_MASQUE, 'refuse');
      const r = await confirmerAction({
        magasin: ctx.magasin, reglages: ctx.reglages, id: a.action_id, empreinte: a.empreinte,
        // ctx.pont est déjà le pont au nom de ctx.acteur (serveur.ts) : la personne qui confirme.
        par: ctx.acteur, canal: 'conversation', pontPour: () => ctx.pont, db: ctx.db,
      });
      if (!r.ok) throw new ErreurOutil(r.raison, r.code === 'introuvable' ? 'introuvable' : r.code === 'conflit' || r.code === 'expiree' ? 'conflit' : 'refuse');
      return { donnees: presenter(ctx, r.action), statut_donnees: 'reel', sources: ['mcp.actions'] };
    },
  },
  {
    nom: 'action_annuler',
    titre: 'Annuler une action préparée',
    domaine: 'actions',
    niveau: 2,
    lectureSeule: false,
    idempotent: true,
    description: 'Annule une action en attente de confirmation. Sans effet sur une action déjà exécutée.',
    entree: S.objet({ action_id: S.uuid('Action') }, ['action_id']),
    async executer(ctx, a) {
      const act = await maMienne(ctx, a.action_id);
      if (act.statut === 'annulee') return { donnees: { action_id: act.id, statut: 'annulee' }, statut_donnees: 'reel', sources: ['mcp.actions'] };
      const fait = act.statut === 'en_attente' && await ctx.magasin.terminerAction(act.id, 'annulee', null, 'annulée par la personne');
      if (!fait) throw new ErreurOutil(`Action ${act.statut} : plus annulable.`, 'conflit');
      return { donnees: { action_id: act.id, statut: 'annulee' }, statut_donnees: 'reel', sources: ['mcp.actions'] };
    },
  },
  {
    nom: 'propositions_lister',
    titre: 'Mes propositions enregistrées',
    domaine: 'actions',
    niveau: 2,
    lectureSeule: true,
    description: 'Contenus et demandes enregistrés par vos assistants (textes de fiche, articles, publications, réponses client, demandes de bascule), avec leur statut de relecture.',
    entree: S.objet({ limite: S.entier('Nombre maximum', 1, 50, 20) }),
    async executer(ctx, a) {
      const l = await ctx.magasin.listerPropositions({ userId: ctx.acteur.userId, limite: a.limite });
      // Titre libre (motif) écrit peut-être par un assistant qui avait la finance : montants masqués sans elle.
      const fin = voirFinance(ctx);
      return { donnees: l.map(p => ({ id: p.id, type: p.type, titre: fin ? p.titre : masquerMontants(p.titre), statut: p.statut, cree_le: p.cree_le })), statut_donnees: 'reel', sources: ['mcp.propositions'] };
    },
  },
];
