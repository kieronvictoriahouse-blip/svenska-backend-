import { confirmerAction, conversationAutorisee, empreinteLot, lienConfirmation, refusConfirmation, statutLu, typeAction, vueLecteur } from '../actions';
import { egalConstant } from '../crypto';
import { texteSansFinance, voirFinance } from './communs';
import { S } from '../schema';
import type { Action, ContexteOutil, Outil } from '../types';
import { ErreurOutil } from '../types';

/* Actions en deux étapes : consultation, confirmation dans la conversation
   (seulement pour les types que le titulaire y autorise, jamais pour un
   remboursement), annulation, et propositions enregistrées. Chacun ne voit
   que ses propres actions.

   Récapitulatif groupé (titulaire, 8/12) : plusieurs actions préparées une
   par une (une ligne mcp.actions chacune, avec son empreinte) sont
   présentées ensemble, puis confirmées d'un seul oui. Rien n'est fusionné :
   chaque action garde son statut, son résultat, son canal et sa ligne de
   journal. Tout est contrôlé avant la première exécution ; le premier
   échec arrête le lot. */

const LOT_MAX = 20;
const HEX64 = { pattern: '^[0-9a-f]{64}$' };
function presenter(ctx: ContexteOutil, a: Action) {
  const t = typeAction(a.type);
  // Filtre selon la portée du LECTEUR (I1), jamais celle de qui a préparé : même vue en liste, détail, confirmation.
  const v = vueLecteur(ctx.acteur, a);
  // Note n° 4 (8/12) : échéance passée = expirée, même si la base dit encore « en_attente ».
  const statut = statutLu(a);
  return {
    action_id: a.id, type: a.type, titre: t?.titre ?? a.type, statut, resume: v.resume, consequences: v.consequences,
    montant_eur: a.montant_minor === null ? null : a.montant_minor / 100, cree_le: a.cree_le, expire_le: a.expire_le,
    empreinte: statut === 'en_attente' ? a.empreinte : undefined,
    confirmable_ici: !!t && statut === 'en_attente' && conversationAutorisee(ctx.reglages, t, a) && !(t.finance && !voirFinance(ctx)),
    lien_back_office: lienConfirmation(ctx.config.origine, a.id),
    resultat: v.resultat, erreur: v.erreur,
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
      const limite = Number(a.limite) || 20;
      const uid = ctx.acteur.userId;
      let l: Action[];
      // Note n° 4 (8/12) : le filtre porte sur le statut LU — une action à l'échéance passée est « expiree », plus « en_attente ».
      if (a.statut === 'en_attente') {
        l = (await ctx.magasin.listerActions({ userId: uid, statut: 'en_attente', limite: 50 })).filter(x => statutLu(x) === 'en_attente').slice(0, limite);
      } else if (a.statut === 'expiree') {
        const [marquees, echues] = await Promise.all([
          ctx.magasin.listerActions({ userId: uid, statut: 'expiree', limite }),
          ctx.magasin.listerActions({ userId: uid, statut: 'en_attente', limite: 50 }),
        ]);
        l = [...marquees, ...echues.filter(x => statutLu(x) === 'expiree')].sort((x, y) => (x.cree_le < y.cree_le ? 1 : x.cree_le > y.cree_le ? -1 : 0)).slice(0, limite);
      } else {
        l = await ctx.magasin.listerActions({ userId: uid, statut: a.statut, limite });
      }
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
      await maMienne(ctx, a.action_id);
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
    nom: 'actions_recapitulatif',
    titre: 'Récapitulatif de plusieurs actions préparées',
    domaine: 'actions',
    niveau: 2,
    lectureSeule: true,
    description: 'Présente en un seul récapitulatif plusieurs actions préparées une par une (par exemple plusieurs réglages Supply) : pour chacune son résumé, ses conséquences, son statut, son expiration, son empreinte et si elle se confirme ici ou au back-office ; plus l’empreinte_lot des actions confirmables ici. Chaque action reste distincte et tracée. Montrer le récapitulatif tel quel à l’utilisateur, puis, seulement après son oui explicite à CE récapitulatif, appeler actions_confirmer_lot avec empreinte_lot et la liste lot. Les actions « au back-office » se confirment une par une depuis leur lien.',
    entree: S.objet({ action_ids: S.liste('Actions préparées (action_id), dans l’ordre de présentation', S.uuid('Action'), LOT_MAX, 1) }, ['action_ids']),
    async executer(ctx, a) {
      const ids = a.action_ids as string[];
      if (new Set(ids).size !== ids.length) throw new ErreurOutil('Une action figure deux fois dans la liste.');
      const lues: Action[] = [];
      for (const id of ids) lues.push(await maMienne(ctx, id));
      const n = Date.now();
      const vues = lues.map((x, i) => {
        const t = typeAction(x.type);
        const v = presenter(ctx, x);
        // Même contrôle que la confirmation (expiration, coupe-circuits, portée, réglage du type), sans rien écrire.
        const refus = t ? refusConfirmation(ctx.reglages, x, t, ctx.acteur, 'conversation', n) : { raison: 'Type d’action retiré du serveur', code: 'refuse' as const };
        return { rang: i + 1, ...v, confirmable_ici: !refus, raison_non_confirmable: refus?.raison ?? null };
      });
      const ici = vues.filter(v => v.confirmable_ici);
      const lot = ici.map(v => ({ action_id: v.action_id, empreinte: v.empreinte as string }));
      const expirations = ici.map(v => v.expire_le).sort();
      return {
        donnees: {
          nombre: vues.length,
          confirmables_ici: ici.length,
          ailleurs: vues.length - ici.length,
          execution_active: ctx.reglages['execution.active'] === true,
          expire_le_plus_tot: expirations[0] ?? null,
          empreinte_lot: lot.length ? empreinteLot(lot) : null,
          lot,
          actions: vues,
          consigne: lot.length
            ? `Après un oui explicite de l’utilisateur à ce récapitulatif : actions_confirmer_lot avec empreinte_lot et lot (${lot.length} action(s)), sans les modifier. Avant ${expirations[0]}.`
            : 'Aucune action confirmable ici : voir raison_non_confirmable et le lien du back-office de chaque action.',
        },
        statut_donnees: 'reel',
        sources: ['mcp.actions'],
      };
    },
  },
  {
    nom: 'actions_confirmer_lot',
    titre: 'Confirmer et exécuter le lot d’un récapitulatif',
    domaine: 'actions',
    niveau: 3,
    lectureSeule: false,
    destructif: true,
    idempotent: false,
    description: 'Exécute l’une après l’autre les actions d’un récapitulatif (actions_recapitulatif), UNIQUEMENT après que l’utilisateur a explicitement dit oui à CE récapitulatif dans ce message-ci. Passer empreinte_lot et lot tels que renvoyés, sans les modifier. Tout est contrôlé avant la première exécution : si une seule action n’est pas confirmable ici (type non autorisé en conversation, expirée, changée, déjà prise, exécution coupée), rien n’est exécuté. Pendant l’exécution, le premier échec arrête le lot : les actions suivantes restent en attente. Chaque action garde sa propre trace (statut, résultat, relecture, journal). Jamais pour un remboursement.',
    entree: S.objet({
      empreinte_lot: S.texte('empreinte_lot renvoyée par actions_recapitulatif', 64, HEX64),
      lot: S.liste('lot renvoyé par actions_recapitulatif', S.objet({
        action_id: S.uuid('Action'),
        empreinte: S.texte('Empreinte de l’action', 64, HEX64),
      }, ['action_id', 'empreinte']), LOT_MAX, 1),
    }, ['empreinte_lot', 'lot']),
    async executer(ctx, a) {
      const lot = a.lot as Array<{ action_id: string; empreinte: string }>;
      if (new Set(lot.map(x => x.action_id)).size !== lot.length) throw new ErreurOutil('Une action figure deux fois dans le lot.');
      if (!egalConstant(empreinteLot(lot), String(a.empreinte_lot))) throw new ErreurOutil('Le lot ne correspond pas au récapitulatif présenté : rien exécuté. Refaire actions_recapitulatif et le présenter de nouveau.', 'conflit');
      const fin = voirFinance(ctx);
      const masque = (s: string) => (fin ? s : texteSansFinance(s) ?? '');

      // 1. Tout contrôler avant d'exécuter quoi que ce soit.
      const lues: Action[] = [];
      for (const x of lot) lues.push(await maMienne(ctx, x.action_id));
      const n = Date.now();
      const refus: string[] = [];
      let conflit = false;
      lues.forEach((x, i) => {
        const t = typeAction(x.type);
        const r = !t ? { raison: 'Type d’action retiré du serveur', code: 'refuse' }
          : !egalConstant(x.empreinte, lot[i].empreinte) ? { raison: 'Empreinte différente : l’action a changé depuis le récapitulatif', code: 'conflit' }
          : refusConfirmation(ctx.reglages, x, t, ctx.acteur, 'conversation', n);
        if (r) { refus.push(`n° ${i + 1} (${x.type}) : ${masque(r.raison)}`); if (r.code !== 'refuse' && r.code !== 'coupee') conflit = true; }
      });
      if (refus.length) throw new ErreurOutil(`Rien exécuté : ${refus.join(' ; ')}.`, conflit ? 'conflit' : 'refuse');

      // 2. Exécuter dans l'ordre du récapitulatif ; le premier échec arrête le lot. Les réglages sont RELUS avant chaque
      //    action (Conversion, 8/12) : un arrêt d'urgence ou execution.active coupé pendant le lot arrête le lot aussitôt ;
      //    réglages illisibles = lot arrêté (jamais exécuté sur des réglages périmés).
      const resultats: Array<Record<string, unknown>> = [];
      let arret: number | null = null;
      let coupe: number | null = null;
      let reglagesLot = ctx.reglages;
      for (let i = 0; i < lues.length; i++) {
        const x = lues[i];
        const t = typeAction(x.type)!;
        if (arret !== null) {
          resultats.push({ rang: i + 1, action_id: x.id, type: x.type, statut: 'en_attente', note: `non tentée : le lot s’est arrêté sur l’échec du n° ${arret}` });
          continue;
        }
        if (coupe === null) {
          const frais = await ctx.magasin.reglages().catch(() => null);
          if (!frais || frais['arret_urgence'] === true || frais['execution.active'] !== true) coupe = i + 1;
          else reglagesLot = frais;
        }
        if (coupe !== null) {
          resultats.push({ rang: i + 1, action_id: x.id, type: x.type, statut: 'en_attente', note: 'non tentée : exécution coupée en cours de lot' });
          continue;
        }
        const r = await confirmerAction({
          magasin: ctx.magasin, reglages: reglagesLot, id: x.id, empreinte: lot[i].empreinte,
          par: ctx.acteur, canal: 'conversation', pontPour: () => ctx.pont, db: ctx.db,
        });
        const apres = r.ok ? r.action : (await ctx.magasin.action(x.id)) ?? x;
        await ctx.magasin.journaliser({
          user_id: ctx.acteur.userId, client_id: ctx.acteur.clientId, methode: 'conversation_lot', outil: t.type, niveau: t.niveau,
          resultat: r.ok ? 'ok' : 'erreur', duree_ms: null, octets: null,
          detail: `lot ${String(a.empreinte_lot).slice(0, 12)} · ${i + 1}/${lues.length} : ${r.ok ? 'exécutée' : 'échec'}`, action_id: x.id,
        });
        const v = presenter(ctx, apres);
        resultats.push({ rang: i + 1, action_id: x.id, type: x.type, titre: v.titre, statut: apres.statut, resume: v.resume, resultat: v.resultat, erreur: r.ok ? null : (v.erreur ?? masque(r.raison)) });
        if (!r.ok) arret = i + 1;
      }
      const executees = resultats.filter(r => r.statut === 'executee').length;
      return {
        donnees: { empreinte_lot: a.empreinte_lot, executees, echec: arret === null ? 0 : 1, non_tentees: arret !== null ? lues.length - arret : coupe !== null ? lues.length - coupe + 1 : 0, coupee_en_cours: coupe !== null, resultats },
        statut_donnees: 'reel',
        sources: ['mcp.actions', 'mcp.journal'],
        avertissements: arret !== null ? [`Lot arrêté sur le n° ${arret} : ${executees} action(s) exécutée(s) avant, les suivantes restent en attente (à confirmer une par une ou dans un nouveau récapitulatif).`]
          : coupe !== null ? [`Exécution coupée en cours de lot (arrêt d’urgence ou execution.active) avant le n° ${coupe} : ${executees} action(s) exécutée(s) avant, les suivantes restent en attente.`]
          : undefined,
      };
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
      // Titre libre (motif) écrit peut-être par un assistant qui avait la finance : montants et taux financiers masqués sans elle.
      const fin = voirFinance(ctx);
      return { donnees: l.map(p => ({ id: p.id, type: p.type, titre: fin ? p.titre : texteSansFinance(p.titre), statut: p.statut, cree_le: p.cree_le })), statut_donnees: 'reel', sources: ['mcp.propositions'] };
    },
  },
];
