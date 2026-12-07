import { GET as routeDirection } from '@/app/api/supply/direction/route';
import { faitsCites, statutErreur } from '@/lib/supply/lecture';
import { reconnaitre, repondre } from '@/lib/supply/direction/questions';
import { GET as routeEtatCroissance } from '@/app/api/growth/etat/route';
import { S } from '../schema';
import type { Outil } from '../types';
import { ErreurOutil } from '../types';
import { lu, masquerMontants, statutDeFaits, viaRoute, voirFinance } from './communs';

/* A. Direction générale — lit le tableau de direction du moteur Supply
   (/admin/direction) et sa réponse aux questions, sans rien recalculer. */

export const outilsDirection: Outil[] = [
  {
    nom: 'direction_tableau_du_jour',
    finance: true,
    titre: 'Tableau de direction du jour',
    domaine: 'direction',
    niveau: 1,
    lectureSeule: true,
    description: 'Chiffre d’affaires (veille, mois, mois précédent), contribution, trésorerie disponible prudente, provision de cotisations, budget d’achat, ruptures imminentes, stocks dormants, alertes ouvertes, objectifs mensuels et opportunités. Chaque valeur porte son statut (réel, estimé, manquant) et sa source : c’est le même calcul que l’écran Direction du back-office. À utiliser pour « mon CA aujourd’hui », « ma trésorerie », « suis-je en avance sur mes objectifs », « combien puis-je réinvestir ».',
    entree: S.objet({}),
    async executer(ctx) {
      const d = await viaRoute(ctx, routeDirection, { chemin: '/api/supply/direction' });
      return {
        donnees: d,
        statut_donnees: 'mixte',
        sources: ['supply.faits (moteur Supply)', 'supply.tresorerie_instantanes', 'growth.alerts', 'growth.jobs', 'route /api/supply/direction'],
        avertissements: ['Les objectifs 3 500 / 5 000 / 10 000 / 25 000 € sont lus comme du chiffre d’affaires mensuel : hypothèse du moteur Supply à confirmer par le titulaire.'],
      };
    },
  },
  {
    nom: 'direction_question',
    finance: true,
    titre: 'Question au moteur de direction',
    domaine: 'direction',
    niveau: 1,
    lectureSeule: true,
    description: 'Pose une question en français au moteur Supply (« quel est mon bénéfice ce mois-ci ? », « combien puis-je réinvestir ? », « quelle est ma trésorerie ? »). La réponse cite les faits datés utilisés et dit ce qui manque ; un fait de plus de 36 heures est signalé périmé et n’est pas utilisé. Aucune IA n’est appelée côté serveur ; rien n’est écrit, le texte de la question n’est pas gardé.',
    entree: S.objet({ question: S.texte('Question en langage naturel', 500, { minLength: 3 }) }, ['question']),
    async executer(ctx, a) {
      // Même calcul que repondreQuestion (lecture.ts) : faitsCites + reconnaitre + repondre, pour garder sous la main
      // le statut de chaque fait cité (N3 de Supply : la réponse n'est « réelle » que si tous ses faits le sont).
      const q = String(a.question || '').slice(0, 500);
      if (q.trim().length < 3) throw new ErreurOutil('Question vide.');
      let faits: Awaited<ReturnType<typeof faitsCites>>;
      try { faits = await faitsCites('sc'); } catch (e) {
        if (statutErreur(e) === 500) throw new ErreurOutil('Faits Supply illisibles : pas de réponse (jamais de réponse partielle).', 'indisponible');
        throw e;
      }
      const intention = reconnaitre(q);
      const reponse = repondre(intention, faits, ctx.maintenant);
      const { cites, statut } = statutReponse(reponse, faits);
      return {
        donnees: { intention, reponse, faits_cites: cites.map(f => ({ id: f.id, cle: f.cle, statut: f.statut, source: f.source, maj_le: f.maj_le })) },
        statut_donnees: statut,
        sources: ['supply.faits (version de règle courante)', 'moteur Supply (faitsCites + repondre, comme repondreQuestion)'],
      };
    },
  },
  {
    nom: 'direction_priorites',
    titre: 'Problèmes et priorités du jour',
    domaine: 'direction',
    niveau: 1,
    lectureSeule: true,
    description: 'Assemble les signaux qui demandent une décision aujourd’hui : alertes ouvertes, anomalies Supply ouvertes, tâches automatiques en erreur, actions Growth en attente de validation, commandes payées non expédiées depuis plus de 2 jours, demandes de remplacement (ruptures) ouvertes. Classés par gravité ; l’assistant en tire les cinq actions les plus importantes. Aucun signal n’est inventé : chaque ligne cite sa source.',
    entree: S.objet({ limite: S.entier('Nombre de signaux', 1, 30, 15) }),
    async executer(ctx, a) {
      const growth = ctx.db.schema('growth');
      const supply = ctx.db.schema('supply');
      const ilYa2j = new Date(ctx.maintenant.getTime() - 2 * 86_400_000).toISOString();
      const [alertes, anomalies, jobs, actions, nonExpediees, ruptures] = await Promise.all([
        growth.from('alerts').select('severity, source, message, opened_at').eq('boutique_id', 'sc').is('resolved_at', null).order('opened_at', { ascending: false }).limit(30),
        supply.from('anomalies').select('gravite, type, objet, montant_minor, vue_derniere').eq('boutique_id', 'sc').eq('etat', 'ouverte').order('vue_derniere', { ascending: false }).limit(30),
        growth.from('jobs').select('code, engine, enabled, last_run_at, last_status, last_message').eq('boutique_id', 'sc'),
        growth.from('actions').select('id, engine, action_type, title, status, risk, created_at').eq('boutique_id', 'sc').eq('status', 'proposed').order('created_at', { ascending: false }).limit(30),
        ctx.db.from('orders').select('order_number, status, created_at').in('status', ['paid', 'confirmed', 'preparing', 'partial']).eq('is_test', false).lt('created_at', ilYa2j).order('created_at').limit(30),
        ctx.db.from('order_line_choices').select('id, status, created_at').in('status', ['pending', 'sent']).limit(50),
      ]);
      const poids: Record<string, number> = { critique: 0, haute: 1, attention: 2, moyenne: 2, basse: 3, info: 4 };
      const fin = voirFinance(ctx);
      const signaux: Array<{ gravite: number; type: string; libelle: string; source: string; depuis: string | null }> = [];
      // Sans la portée finance, un montant écrit dans un message d'alerte est masqué.
      for (const x of (lu(alertes, 'alertes') as any[]) || []) signaux.push({ gravite: poids[x.severity] ?? 2, type: 'alerte', libelle: `${x.source} : ${fin ? String(x.message).slice(0, 160) : masquerMontants(String(x.message).slice(0, 160))}`, source: 'growth.alerts', depuis: x.opened_at });
      const listeAnomalies = (anomalies.error ? [] : anomalies.data || []) as any[];
      if (fin) {
        for (const x of listeAnomalies) signaux.push({ gravite: poids[x.gravite] ?? 2, type: 'anomalie', libelle: `${x.type} — ${String(x.objet).slice(0, 120)}${x.montant_minor != null ? ` (${(Number(x.montant_minor) / 100).toFixed(2)} €)` : ''}`, source: 'supply.anomalies', depuis: x.vue_derniere });
      } else if (listeAnomalies.length) {
        // N7 de Supply : sans la portée finance, ni objet ni type (un titre de dépense est déjà un signal financier), seulement le nombre.
        const pire = Math.min(...listeAnomalies.map(x => poids[x.gravite] ?? 2));
        signaux.push({ gravite: pire, type: 'anomalies', libelle: `${listeAnomalies.length} anomalie(s) Supply ouverte(s) — détail réservé à la portée finance (écran Supply → Anomalies).`, source: 'supply.anomalies', depuis: listeAnomalies[0]?.vue_derniere ?? null });
      }
      for (const j of (lu(jobs, 'tâches') as any[]) || []) if (j.enabled && (j.last_status === 'erreur' || j.last_status === 'partiel')) signaux.push({ gravite: j.last_status === 'erreur' ? 1 : 2, type: 'tache_en_erreur', libelle: `${j.code} (${j.engine}) : ${j.last_status} — ${String(j.last_message || '').slice(0, 120)}`, source: 'growth.jobs', depuis: j.last_run_at });
      for (const x of (actions.error ? [] : actions.data || []) as any[]) signaux.push({ gravite: x.risk === 'R3' || x.risk === 'R2' ? 2 : 3, type: 'action_a_valider', libelle: `${x.engine} : ${String(x.title).slice(0, 140)} (${x.action_type}, risque ${x.risk})`, source: 'growth.actions', depuis: x.created_at });
      for (const o of (lu(nonExpediees, 'commandes') as any[]) || []) signaux.push({ gravite: 1, type: 'commande_non_expediee', libelle: `${o.order_number} (${o.status}) depuis le ${String(o.created_at).slice(0, 10)}`, source: 'public.orders', depuis: o.created_at });
      const nbRuptures = ((ruptures.error ? [] : ruptures.data) || []).length;
      if (nbRuptures) signaux.push({ gravite: 1, type: 'remplacements_ouverts', libelle: `${nbRuptures} demande(s) de remplacement d’article en attente`, source: 'public.order_line_choices', depuis: null });
      signaux.sort((x, y) => x.gravite - y.gravite || String(y.depuis || '').localeCompare(String(x.depuis || '')));
      return {
        donnees: { total: signaux.length, signaux: signaux.slice(0, a.limite), echelle_gravite: '0 = critique … 4 = information' },
        statut_donnees: 'reel',
        sources: ['growth.alerts', 'supply.anomalies', 'growth.jobs', 'growth.actions', 'public.orders', 'public.order_line_choices'],
        avertissements: anomalies.error || actions.error ? ['Une source n’a pas pu être lue : la liste peut être incomplète.'] : undefined,
      };
    },
  },
  {
    nom: 'direction_etat_moteurs',
    titre: 'État des moteurs commerciaux',
    domaine: 'direction',
    niveau: 1,
    lectureSeule: true,
    description: 'État de la Growth Machine et des moteurs branchés (niveau d’autonomie, simulation, arrêts, budgets, sources Google, dernières exécutions), tel que l’écran Croissance le montre.',
    entree: S.objet({}),
    async executer(ctx) {
      return { donnees: await viaRoute(ctx, routeEtatCroissance, { chemin: '/api/growth/etat' }), statut_donnees: 'reel', sources: ['growth.engines', 'growth.jobs', 'growth.source_status', 'route /api/growth/etat'] };
    },
  },
];

/**
 * Statut d'une réponse du moteur de direction (M15 de Supply), fonction pure :
 * « réel » seulement si tous les faits cités le sont ; un manquant annoncé, un
 * fait cité introuvable ou aucune donnée citée rend la réponse « manquant » ou « mixte ».
 */
export function statutReponse<F extends { id: unknown; statut: string }>(reponse: { faits?: unknown[]; manquants?: unknown[] }, faits: F[]): { cites: F[]; statut: ReturnType<typeof statutDeFaits> } {
  const parId = new Map(faits.map(f => [String(f.id), f]));
  const demandes = reponse.faits || [];
  const cites = demandes.map(id => parId.get(String(id))).filter(Boolean) as F[];
  const statuts = cites.map(f => f.statut);
  if ((reponse.manquants || []).length || cites.length < demandes.length || !cites.length) statuts.push('manquant');
  return { cites, statut: statutDeFaits(statuts) };
}