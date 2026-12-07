import { GET as routeAcquisition } from '@/app/api/growth/acquisition/route';
import { GET as routeActions } from '@/app/api/growth/actions/route';
import { GET as routeAction, POST as routeDecisionAction } from '@/app/api/growth/actions/[id]/route';
import { GET as routeJournal } from '@/app/api/growth/journal/route';
import { GET as routeRedaction } from '@/app/api/growth/redaction/route';
import { GET as routeBrouillon, PATCH as routeDecisionBrouillon } from '@/app/api/growth/redaction/[id]/route';
import { declarerTypeAction, preparerAction } from '../actions';
import { texteExterne } from '../confidentialite';
import { S } from '../schema';
import type { Outil, Pont } from '../types';
import { ErreurOutil } from '../types';
import { viaRoute } from './communs';

/* G. Croissance — lit les écrans de la Growth Machine (acquisition SEO /
   Shopping / GA4, rédaction, file d'actions, journal) par leurs routes.
   Les décisions (approuver une action, valider ou marquer publié un
   brouillon) passent par les mêmes routes, après confirmation : le
   garde-fou Growth s'applique ensuite comme pour un clic à l'écran. */

async function lireJson(pont: Pont, handler: any, chemin: string, id: string) {
  const r = await pont.appeler(handler, { chemin, params: { id } });
  if (r.statut !== 200) throw new Error(String(r.json?.error || 'lecture impossible'));
  return r.json;
}

declarerTypeAction({
  type: 'croissance.decision_action', niveau: 3, titre: 'Approuver ou rejeter une action Growth', conversationPossible: true,
  async executeur({ pont, action }) {
    const p = action.params as { id: string; decision: 'approuver' | 'rejeter'; texte: string | null };
    const a = await lireJson(pont, routeAction, `/api/growth/actions/${p.id}`, p.id);
    const statut = a?.action?.status;
    if (`statut:${statut}` !== action.version_objet) throw new Error('l’action Growth a changé de statut depuis la préparation');
    const r = await pont.appeler(routeDecisionAction, {
      methode: 'POST', chemin: `/api/growth/actions/${p.id}`, params: { id: p.id },
      corps: p.decision === 'approuver' ? { decision: 'approuver', commentaire: p.texte || undefined } : { decision: 'rejeter', motif: p.texte },
    });
    if (r.statut >= 400) throw new Error(String(r.json?.error || 'décision refusée'));
    return { ok: true, note: p.decision === 'approuver' ? 'Approuvée : le garde-fou Growth l’exécute ou la bloque au prochain passage de l’orchestrateur.' : 'Rejetée.' };
  },
});

declarerTypeAction({
  type: 'redaction.decision', niveau: 3, titre: 'Valider, rejeter ou marquer publié un brouillon', conversationPossible: true,
  async executeur({ pont, action }) {
    const p = action.params as { id: string; statut: string; motif: string | null };
    const b = await lireJson(pont, routeBrouillon, `/api/growth/redaction/${p.id}`, p.id);
    if (`statut:${b?.statut}` !== action.version_objet) throw new Error('le brouillon a changé de statut depuis la préparation');
    const r = await pont.appeler(routeDecisionBrouillon, { methode: 'PATCH', chemin: `/api/growth/redaction/${p.id}`, params: { id: p.id }, corps: { statut: p.statut, motif: p.motif ?? undefined } });
    if (r.statut >= 400) throw new Error(String(r.json?.error || 'décision refusée'));
    return { ok: true };
  },
});

const CLE = S.texte('Clé d’idempotence', 60, { pattern: '^[A-Za-z0-9_-]{8,60}$' });

export const outilsCroissance: Outil[] = [
  {
    nom: 'croissance_acquisition',
    titre: 'SEO, Shopping et trafic',
    domaine: 'croissance',
    niveau: 1,
    lectureSeule: true,
    description: 'Écran Acquisition de la Growth Machine : Search Console (requêtes, pages, positions), couverture de l’index et problèmes d’indexation, Google Shopping / Merchant Center (performances, produits refusés, corrections), GA4, propositions SEO et Shopping ouvertes.',
    entree: S.objet({}),
    async executer(ctx) {
      return { donnees: await viaRoute(ctx, routeAcquisition, { chemin: '/api/growth/acquisition' }), statut_donnees: 'reel', sources: ['growth (GSC, Merchant, GA4)', 'route /api/growth/acquisition'], avertissements: ['GA4 ne voit qu’une partie des visites (consentement) : sous-estimation connue.'] };
    },
  },
  {
    nom: 'croissance_redaction',
    titre: 'Calendrier éditorial et brouillons',
    domaine: 'croissance',
    niveau: 1,
    lectureSeule: true,
    description: 'Écran Rédaction : rapport du jour, calendrier éditorial (−7 à +60 jours, par canal : blog, Instagram, Facebook, newsletter), liste des brouillons d’un statut (sans texte), tâches et enveloppe IA de rédaction.',
    entree: S.objet({ statut: S.choix('Statut des brouillons listés', ['brouillon', 'valide', 'rejete', 'publie'], 'brouillon') }),
    async executer(ctx, a) {
      return { donnees: await viaRoute(ctx, routeRedaction, { chemin: '/api/growth/redaction', query: { statut: a.statut } }), statut_donnees: 'reel', sources: ['growth.calendrier_editorial', 'growth.brouillons', 'route /api/growth/redaction'] };
    },
  },
  {
    nom: 'croissance_brouillon',
    titre: 'Lire un brouillon',
    domaine: 'croissance',
    niveau: 1,
    lectureSeule: true,
    description: 'Texte complet d’un brouillon (article, publication réseau social, fiche, campagne) écrit par la Growth Machine, avec son statut.',
    entree: S.objet({ id: S.uuid('Brouillon') }, ['id']),
    async executer(ctx, a) {
      const b = await viaRoute(ctx, routeBrouillon, { chemin: `/api/growth/redaction/${a.id}`, params: { id: a.id } });
      return { donnees: { ...b, corps: b?.corps ? texteExterne(String(b.corps), 20000) : null }, statut_donnees: 'reel', sources: ['growth.brouillons'] };
    },
  },
  {
    nom: 'croissance_actions',
    titre: 'File d’actions Growth',
    domaine: 'croissance',
    niveau: 1,
    lectureSeule: true,
    description: 'Actions proposées ou en cours des moteurs (SEO, SHP, MIE, Rédaction, Conversion…) : type, risque, statut, garde-fou. Filtrer par statut et moteur.',
    entree: S.objet({
      statut: S.choix('Statut', ['ouvertes', 'proposed', 'approved', 'scheduled', 'executing', 'done', 'measuring', 'closed', 'rejected', 'failed', 'rolled_back', 'expired']),
      moteur: S.texte('Code moteur à 3 lettres (SEO, SHP, MIE, RED…)', 3, { pattern: '^[A-Z]{3}$' }),
      limite: S.entier('Nombre maximum', 1, 100, 40),
    }),
    async executer(ctx, a) {
      return { donnees: await viaRoute(ctx, routeActions, { chemin: '/api/growth/actions', query: { statut: a.statut, moteur: a.moteur, limite: a.limite } }), statut_donnees: 'reel', sources: ['growth.actions'] };
    },
  },
  {
    nom: 'croissance_journal',
    titre: 'Journal d’activité Growth',
    domaine: 'croissance',
    niveau: 1,
    lectureSeule: true,
    description: 'Derniers événements de la Growth Machine (exécutions, décisions, blocages du garde-fou), du plus récent au plus ancien.',
    entree: S.objet({ limite: S.entier('Nombre maximum', 1, 100, 40), avant: S.entier('Identifiant à partir duquel paginer', 1, 2_000_000_000) }),
    async executer(ctx, a) {
      return { donnees: await viaRoute(ctx, routeJournal, { chemin: '/api/growth/journal', query: { limite: a.limite, avant: a.avant } }), statut_donnees: 'reel', sources: ['growth.journal'] };
    },
  },
  {
    nom: 'croissance_proposer_contenu',
    titre: 'Proposer un contenu (article, réseau social, campagne)',
    domaine: 'croissance',
    niveau: 2,
    lectureSeule: false,
    description: 'Enregistre un contenu écrit par l’assistant (article de blog, publication Instagram ou Facebook, e-mail de campagne, calendrier) comme proposition à relire dans le back-office. Rien n’est publié ni envoyé ; aucune IA n’est appelée côté serveur.',
    entree: S.objet({
      type: S.choix('Type', ['article', 'instagram', 'facebook', 'campagne_email', 'calendrier', 'optimisation_fiche']),
      titre: S.texte('Titre', 200, { minLength: 3 }),
      contenu: S.texte('Texte (Markdown autorisé)', 20000, { minLength: 10 }),
      date_prevue: S.date('Date de publication envisagée'),
      produits: S.liste('Produits cités', S.uuid('Produit'), 20),
      mots_cles: S.liste('Mots-clés SEO', S.texte('Mot-clé', 80), 20),
    }, ['type', 'titre', 'contenu']),
    async executer(ctx, a) {
      const prop = await ctx.magasin.creerProposition({
        type: `contenu_${a.type}`, titre: a.titre,
        contenu: { texte: a.contenu, date_prevue: a.date_prevue ?? null, produits: a.produits ?? [], mots_cles: a.mots_cles ?? [] },
        user_id: ctx.acteur.userId, client_id: ctx.acteur.clientId,
      });
      return {
        donnees: { proposition_id: prop.id, a_relire: `${ctx.config.origine ?? ''}/admin/mcp?proposition=${prop.id}` },
        statut_donnees: 'sans_objet', sources: ['mcp.propositions'],
        avertissements: ['Proposition seulement : la publication se fait depuis le back-office ou l’outil du réseau social, par une personne.'],
      };
    },
  },
  {
    nom: 'croissance_preparer_decision_action',
    titre: 'Préparer l’approbation ou le rejet d’une action Growth',
    domaine: 'croissance',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare la décision sur une action proposée par un moteur — à confirmer. Approuver n’exécute rien directement : l’action passe ensuite par le garde-fou Growth (budgets, arrêts, simulation), comme depuis l’écran Croissance.',
    entree: S.objet({ id: S.uuid('Action Growth'), decision: S.choix('Décision', ['approuver', 'rejeter']), texte: S.texte('Commentaire (approuver) ou motif (rejeter, obligatoire)', 500), cle_idempotence: CLE }, ['id', 'decision']),
    async executer(ctx, a) {
      if (a.decision === 'rejeter' && !String(a.texte || '').trim()) throw new ErreurOutil('Motif obligatoire pour rejeter.');
      const d = await viaRoute(ctx, routeAction, { chemin: `/api/growth/actions/${a.id}`, params: { id: a.id } });
      const act = d?.action;
      if (act?.status !== 'proposed') throw new ErreurOutil(`Action au statut « ${act?.status} » : rien à décider.`, 'conflit');
      const r = await preparerAction(ctx, {
        type: 'croissance.decision_action', params: { id: a.id, decision: a.decision, texte: a.texte ?? null },
        resume: `${a.decision === 'approuver' ? 'Approuver' : 'Rejeter'} l’action ${act.engine} « ${String(act.title).slice(0, 160)} » (${act.action_type}, risque ${act.risk}).`,
        consequences: a.decision === 'approuver'
          ? ['L’action est soumise au garde-fou Growth au prochain passage ; elle peut encore être bloquée (budget, arrêt, simulation).', `Objectif du moteur : ${String(act.objective ?? 'non précisé').slice(0, 160)} — résultat attendu : ${String(act.expected_result ?? 'non précisé').slice(0, 120)}.`, `${ctx.acteur.domaines.has('finance') ? `Coût estimé : ${Number(act.estimated_cost_eur || 0).toFixed(2)} €` : 'Coût estimé : visible dans le back-office (données financières non accordées à cet assistant)'} ; réversible : ${act.reversible ? 'oui' : 'non'}.`]
          : ['L’action est fermée ; le moteur peut la reproposer plus tard si le signal persiste.'],
        versionObjet: `statut:${act.status}`, cleIdempotence: a.cle_idempotence,
      });
      return { donnees: r, statut_donnees: 'sans_objet', sources: ['growth.actions', 'mcp.actions'] };
    },
  },
  {
    nom: 'redaction_preparer_decision',
    titre: 'Préparer la validation, le rejet ou la publication d’un brouillon',
    domaine: 'croissance',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare un changement de statut d’un brouillon Growth — à confirmer : brouillon → valide ou rejete ; valide → publie (après publication manuelle), brouillon ou rejete. Le serveur ne publie rien lui-même.',
    entree: S.objet({ id: S.uuid('Brouillon'), statut: S.choix('Nouveau statut', ['valide', 'rejete', 'publie', 'brouillon']), motif: S.texte('Motif (obligatoire pour rejeter)', 500), cle_idempotence: CLE }, ['id', 'statut']),
    async executer(ctx, a) {
      const b = await viaRoute(ctx, routeBrouillon, { chemin: `/api/growth/redaction/${a.id}`, params: { id: a.id } });
      if (a.statut === 'rejete' && !String(a.motif || '').trim()) throw new ErreurOutil('Motif obligatoire pour rejeter.');
      const r = await preparerAction(ctx, {
        type: 'redaction.decision', params: { id: a.id, statut: a.statut, motif: a.motif ?? null },
        resume: `Brouillon « ${String(b?.titre ?? '').slice(0, 160)} » (${b?.canal}) : ${b?.statut} → ${a.statut}.`,
        consequences: [a.statut === 'publie' ? 'Le brouillon est marqué publié : à faire seulement s’il a réellement été mis en ligne.' : `Statut ${a.statut} enregistré à votre nom (canal MCP).`],
        versionObjet: `statut:${b?.statut}`, cleIdempotence: a.cle_idempotence,
      });
      return { donnees: r, statut_donnees: 'sans_objet', sources: ['growth.brouillons', 'mcp.actions'] };
    },
  },
];
