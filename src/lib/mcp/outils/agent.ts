import { S } from '../schema';
import type { Outil } from '../types';
import { LIBELLE_DETAIL_ANOMALIES, LIBELLE_DETAIL_ANOMALIES_ANCIEN, lu, masquerMontants, voirFinance } from './communs';

/* Lecture des rapports et de la mémoire de l'agent serveur (lot 3).
   Ces contenus sont construits sans la portée finance ; contre-audit
   Conversion L3-A : sans cette portée, les montants écrits dans les
   textes (rapport, libellés des signaux) sont masqués quand même, et
   les clés financières retirées par le filet commun.
   Correctif point 4 (8/12) : un lecteur qui A la portée finance est
   prévenu que le rapport a été rédigé sans elle, et renvoyé vers les
   outils finance_* ; l'ancienne formulation « réservé à la portée
   finance » lui est relue en renvoi neutre. Sans la portée : inchangé. */

/** Applique f à toutes les chaînes d'un contenu JSON (profondeur bornée). */
function chaines(v: unknown, f: (s: string) => string, profondeur = 0): unknown {
  if (typeof v === 'string') return f(v);
  if (profondeur > 14 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(x => chaines(x, f, profondeur + 1));
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, chaines(x, f, profondeur + 1)]));
}
const sansMontants = (v: unknown) => chaines(v, s => masquerMontants(s) ?? '');
const renvoiNeutre = (v: unknown) => chaines(v, s => s.split(LIBELLE_DETAIL_ANOMALIES_ANCIEN).join(LIBELLE_DETAIL_ANOMALIES));
export const AVERTISSEMENT_RAPPORT_SANS_FINANCE = 'Rapports rédigés par l’agent serveur, qui n’a jamais la portée finance : anomalies et montants financiers n’y sont que comptés ou résumés. Cette connexion a la portée finance : détail par finance_anomalies, finance_faits et finance_rentabilite.';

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
      const fin = voirFinance(ctx);
      const texte = fin ? renvoiNeutre : sansMontants;
      const avertissements = [
        ...(liste.some(r => r.mode === 'simulation') ? ['Rapport en simulation : l’agent n’a rien exécuté lui-même.'] : []),
        ...(fin && liste.length ? [AVERTISSEMENT_RAPPORT_SANS_FINANCE] : []),
      ];
      return {
        donnees: {
          rapports: liste.map(r => ({ jour: r.jour, mode: r.mode, envoye_le: r.envoye_le, contenu: texte(r.contenu) })),
          signaux_suivis: signaux.error ? 'illisible' : texte(signaux.data),
        },
        statut_donnees: liste.length ? 'reel' : 'manquant',
        sources: ['mcp.agent_rapports', 'mcp.agent_signaux'],
        avertissements: avertissements.length ? avertissements : undefined,
      };
    },
  },
];
