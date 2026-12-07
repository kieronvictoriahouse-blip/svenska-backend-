import { S } from '../schema';
import type { Outil } from '../types';
import { lu } from './communs';

/* Lecture des rapports et de la mémoire de l'agent serveur (lot 3).
   Ces contenus sont construits sans la portée finance : aucun filtre de
   plus n'est nécessaire, le filet commun s'applique quand même. */

export const outilsAgent: Outil[] = [
  {
    nom: 'agent_rapports',
    titre: 'Rapports quotidiens de l’agent opérationnel',
    domaine: 'direction',
    niveau: 1,
    lectureSeule: true,
    description: 'Derniers rapports de l’agent serveur (un par jour) : actions réellement exécutées, résultats, anomalies, décisions en attente, priorités, initiatives prévues ou faites, et si le rapport est une simulation. Plus les signaux qu’il suit encore (depuis quand).',
    entree: S.objet({ jours: S.entier('Nombre de rapports', 1, 7, 1) }),
    async executer(ctx, a) {
      const mcp = ctx.db.schema('mcp');
      const [rapports, signaux] = await Promise.all([
        mcp.from('agent_rapports').select('jour, mode, contenu, envoye_le').order('jour', { ascending: false }).limit(a.jours),
        mcp.from('agent_signaux').select('type, gravite, libelle, source, vu_premiere, vu_derniere').is('resolu_le', null).order('gravite').order('vu_premiere').limit(40),
      ]);
      const liste = (lu(rapports, 'rapports') as any[]) || [];
      return {
        donnees: {
          rapports: liste.map(r => ({ jour: r.jour, mode: r.mode, envoye_le: r.envoye_le, contenu: r.contenu })),
          signaux_suivis: signaux.error ? 'illisible' : signaux.data,
        },
        statut_donnees: liste.length ? 'reel' : 'manquant',
        sources: ['mcp.agent_rapports', 'mcp.agent_signaux'],
        avertissements: liste.some(r => r.mode === 'simulation') ? ['Rapport en simulation : l’agent n’a rien exécuté lui-même.'] : undefined,
      };
    },
  },
];
