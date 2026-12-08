import { VERSION_CONTRAT, VERSION_SERVEUR } from '../config';
import { caviarder } from '../confidentialite';
import { S } from '../schema';
import type { Outil } from '../types';
import { ErreurOutil } from '../types';
import { lu } from './communs';

/* J. Infrastructure — tâches planifiées (growth.jobs), santé de la base et
   des sauvegardes (growth.sante_infra_v1), erreurs techniques filtrées
   (system_events, sans le contexte libre qui peut contenir des données
   personnelles), version déployée, consommation du serveur MCP lui-même.
   Les bascules (drapeau, tâche manuelle, moteur, budget) ne sont jamais
   exécutées d'ici : elles sont proposées au titulaire, qui les fait depuis
   l'écran concerné. */

export const outilsInfra: Outil[] = [
  {
    nom: 'infra_taches',
    titre: 'Tâches planifiées',
    domaine: 'infra',
    niveau: 1,
    lectureSeule: true,
    description: 'Tâches de l’orchestrateur (tous moteurs) : cadence, activée ou non, dernière exécution, statut (ok, partiel, ignoré, erreur), message et durée. Filtrer sur les tâches en échec.',
    entree: S.objet({ filtre: S.choix('Filtre', ['toutes', 'en_echec', 'desactivees'], 'toutes'), moteur: S.texte('Code moteur à 3 lettres', 3, { pattern: '^[A-Z]{3}$' }) }),
    async executer(ctx, a) {
      let q = ctx.db.schema('growth').from('jobs').select('code, engine, cadence, priority, enabled, last_run_at, last_status, last_message, last_duration_ms, lock_until').eq('boutique_id', 'sc').order('priority');
      if (a.moteur) q = q.eq('engine', a.moteur);
      if (a.filtre === 'en_echec') q = q.in('last_status', ['erreur', 'partiel']);
      if (a.filtre === 'desactivees') q = q.eq('enabled', false);
      const rows = ((lu(await q, 'tâches') as any[]) || []).map(j => ({ ...j, last_message: j.last_message ? caviarder(String(j.last_message)).slice(0, 300) : null }));
      const maintenant = ctx.maintenant.getTime();
      return {
        donnees: { nombre: rows.length, taches: rows, verrouillees: rows.filter(j => j.lock_until && Date.parse(j.lock_until) > maintenant).map(j => j.code) },
        statut_donnees: 'reel', sources: ['growth.jobs'],
      };
    },
  },
  {
    nom: 'infra_sante',
    titre: 'Santé de l’infrastructure',
    domaine: 'infra',
    niveau: 1,
    lectureSeule: true,
    description: 'Contrôle quotidien de l’orchestrateur : taille de la base et plafond, dernière sauvegarde réussie ou échouée, tables ou fonctions exposées par erreur (alerte de sécurité), plus les alertes d’infrastructure ouvertes. Vercel et l’égress Supabase ne sont pas lisibles par API depuis le serveur : signalés manquants.',
    entree: S.objet({}),
    async executer(ctx) {
      const [sante, alertes] = await Promise.all([
        ctx.db.schema('growth').rpc('sante_infra_v1'),
        ctx.db.schema('growth').from('alerts').select('severity, source, message, opened_at').eq('boutique_id', 'sc').is('resolved_at', null).like('source', 'infra%').limit(30),
      ]);
      return {
        donnees: {
          base: sante.error ? null : sante.data,
          alertes_infra: alertes.error ? null : alertes.data,
          non_lisible: ['coûts et quotas Vercel (aucun jeton Vercel côté serveur)', 'égress Supabase (tableau de bord Supabase seulement)'],
        },
        statut_donnees: sante.error ? 'manquant' : 'mixte',
        sources: ['growth.sante_infra_v1', 'growth.alerts'],
        avertissements: sante.error ? ['Contrôle de santé illisible : fonction absente ou non exposée.'] : undefined,
      };
    },
  },
  {
    nom: 'infra_erreurs',
    titre: 'Erreurs techniques récentes',
    domaine: 'infra',
    niveau: 1,
    lectureSeule: true,
    description: 'Journal d’erreurs du back-office (paiement, e-mail, webhook, étiquettes…), regroupé par empreinte : source, niveau, message caviardé, nombre d’occurrences, dernière occurrence, numéro de commande éventuel. Le contexte technique brut n’est jamais renvoyé.',
    entree: S.objet({
      jours: S.entier('Période en jours', 1, 30, 3),
      niveau: S.choix('Niveau minimal', ['error', 'warn', 'info'], 'warn'),
      non_resolues: S.booleen('Seulement les non résolues', true),
      source: S.texte('Source exacte (ex. stripe-webhook)', 60, { pattern: '^[a-z0-9_.:-]+$' }),
    }),
    async executer(ctx, a) {
      const niveaux = a.niveau === 'error' ? ['error'] : a.niveau === 'warn' ? ['error', 'warn'] : ['error', 'warn', 'info'];
      let q = ctx.db.from('system_events').select('created_at, level, source, message, order_number, fingerprint, resolved')
        .gte('created_at', new Date(ctx.maintenant.getTime() - a.jours * 86_400_000).toISOString())
        .in('level', niveaux).order('created_at', { ascending: false }).limit(500);
      if (a.non_resolues) q = q.eq('resolved', false);
      if (a.source) q = q.eq('source', a.source);
      const rows = (lu(await q, 'erreurs') as any[]) || [];
      const groupes = new Map<string, any>();
      for (const e of rows) {
        const cle = e.fingerprint || `${e.source}|${String(e.message).slice(0, 80)}`;
        const g = groupes.get(cle);
        if (g) { g.occurrences++; if (e.order_number && g.commandes.length < 5 && !g.commandes.includes(e.order_number)) g.commandes.push(e.order_number); continue; }
        groupes.set(cle, { source: e.source, niveau: e.level, message: caviarder(String(e.message)).slice(0, 300), occurrences: 1, derniere: e.created_at, resolue: e.resolved, commandes: e.order_number ? [e.order_number] : [] });
      }
      return {
        donnees: { lues: rows.length, tronque: rows.length === 500, groupes: Array.from(groupes.values()).slice(0, 60) },
        statut_donnees: 'reel', sources: ['public.system_events'],
      };
    },
  },
  {
    nom: 'infra_version',
    titre: 'Version déployée',
    domaine: 'infra',
    niveau: 1,
    lectureSeule: true,
    description: 'Version du back-office en cours (commit, environnement Vercel), version du serveur MCP et de son contrat d’outils, état de l’arrêt d’urgence et de l’exécution des actions.',
    entree: S.objet({}),
    async executer(ctx) {
      const sha = process.env.VERCEL_GIT_COMMIT_SHA || null;
      return {
        donnees: {
          back_office: { commit: sha ? sha.slice(0, 12) : null, environnement: process.env.VERCEL_ENV || 'local', region: process.env.VERCEL_REGION || null },
          mcp: { serveur: VERSION_SERVEUR, contrat: VERSION_CONTRAT, ressource: ctx.config.ressource },
          reglages: { arret_urgence: ctx.reglages['arret_urgence'] === true, execution_active: ctx.reglages['execution.active'] === true },
        },
        statut_donnees: 'reel', sources: ['environnement Vercel', 'mcp.reglages'],
      };
    },
  },
  {
    nom: 'infra_usage_mcp',
    titre: 'Consommation du serveur MCP',
    domaine: 'infra',
    niveau: 1,
    lectureSeule: true,
    description: 'Appels au serveur MCP sur N jours : nombre par jour et par outil, refus, erreurs, limites atteintes, volume renvoyé (octets) et durée moyenne. Le serveur n’appelle aucune IA : son coût est celui des fonctions Vercel et des lectures Supabase.',
    entree: S.objet({ jours: S.entier('Période en jours', 1, 31, 7) }),
    async executer(ctx, a) {
      const rows = (lu(await ctx.db.schema('mcp').from('journal').select('le, outil, resultat, octets, duree_ms')
        .gte('le', new Date(ctx.maintenant.getTime() - a.jours * 86_400_000).toISOString()).order('le', { ascending: false }).limit(20000), 'journal') as any[]) || [];
      const parOutil: Record<string, { appels: number; octets: number; ms: number; refus: number; erreurs: number }> = {};
      const parJour: Record<string, number> = {};
      const parResultat: Record<string, number> = {};
      for (const r of rows) {
        const o = (parOutil[r.outil || '(protocole)'] ||= { appels: 0, octets: 0, ms: 0, refus: 0, erreurs: 0 });
        o.appels++; o.octets += Number(r.octets) || 0; o.ms += Number(r.duree_ms) || 0;
        if (r.resultat === 'refuse') o.refus++;
        if (r.resultat === 'erreur') o.erreurs++;
        parJour[String(r.le).slice(0, 10)] = (parJour[String(r.le).slice(0, 10)] || 0) + 1;
        parResultat[r.resultat] = (parResultat[r.resultat] || 0) + 1;
      }
      return {
        donnees: {
          appels: rows.length, tronque: rows.length === 20000, par_jour: parJour, par_resultat: parResultat,
          par_outil: Object.fromEntries(Object.entries(parOutil).map(([k, v]) => [k, { ...v, ms_moyen: Math.round(v.ms / v.appels) }])),
          octets_total: rows.reduce((s, r) => s + (Number(r.octets) || 0), 0),
        },
        statut_donnees: 'reel', sources: ['mcp.journal'],
      };
    },
  },
  {
    nom: 'infra_proposer_bascule',
    titre: 'Proposer une bascule (drapeau, tâche, moteur, budget)',
    domaine: 'infra',
    niveau: 4,
    lectureSeule: false,
    description: 'Prépare, pour le titulaire, une demande d’administration qui ne s’exécute PAS depuis l’assistant : activer / couper un drapeau Conversion, lancer une tâche manuellement, changer le niveau d’autonomie d’un moteur, ouvrir ou relever un budget. La demande apparaît dans Paramètres → Assistants IA / MCP avec le lien de l’écran où le faire.',
    entree: S.objet({
      type: S.choix('Nature', ['drapeau', 'tache_manuelle', 'moteur', 'budget']),
      cible: S.texte('Code visé (drapeau, code de tâche, moteur, enveloppe)', 60, { pattern: '^[A-Za-z0-9_.:-]+$' }),
      souhait: S.texte('Changement demandé (ex. « activer », « lancer maintenant », « niveau 2 », « 50 € / mois »)', 200, { minLength: 2 }),
      motif: S.texte('Pourquoi', 500, { minLength: 5 }),
    }, ['type', 'cible', 'souhait', 'motif']),
    async executer(ctx, a) {
      const ecrans: Record<string, string> = { drapeau: '/admin/conversion-drapeaux',tache_manuelle: '/admin/croissance', moteur: '/admin/croissance', budget: '/admin/croissance' };
      if (!ecrans[a.type]) throw new ErreurOutil('Nature inconnue');
      const prop = await ctx.magasin.creerProposition({
        type: `bascule_${a.type}`, titre: `${a.type} ${a.cible} : ${a.souhait}`.slice(0, 200),
        contenu: { cible: a.cible, souhait: a.souhait, motif: a.motif, ecran: ecrans[a.type] },
        user_id: ctx.acteur.userId, client_id: ctx.acteur.clientId,
      });
      return {
        donnees: { proposition_id: prop.id, a_faire_dans: `${ctx.config.origine ?? ''}${ecrans[a.type]}` },
        statut_donnees: 'sans_objet', sources: ['mcp.propositions'],
        avertissements: ['Rien n’est activé : la bascule se fait par une personne, dans l’écran indiqué, avec ses propres garde-fous.'],
      };
    },
  },
];
