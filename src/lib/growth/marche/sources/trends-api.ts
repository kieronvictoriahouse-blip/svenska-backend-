import { identiteGoogleConfiguree } from '../../connecteurs/google-auth';
import { appelerGoogle, type AccesGoogle } from '../../connecteurs/google-api';
import { cleValide, normaliserSujet } from '../normaliser';
import type { Geo, Granularite, PointSignal } from '../types';

/* ═══════════════════════════════════════════════════════════════
   MIE — CONNECTEUR GOOGLE TRENDS API (source « trends_api », lot M4)

   État : développé et testé sur des réponses SIMULÉES, jamais contre
   Google. L'API est en alpha, sur candidature (envoyée le 6 décembre
   2026) ; sa documentation de référence n'est remise qu'avec l'accès.

   Ce qui est figé ici, et ne changera pas à l'activation :
   - le contrat interne SerieTrends → points « interet_relatif » ;
   - les règles de la source (France, hebdomadaire, 5 ans glissants,
     25 termes au plus, intérêt relatif jamais additionné) ;
   - le chemin d'écriture, le même que l'import CSV (remplacement de la
     série de chaque terme), et donc les mêmes détecteurs.

   Ce qui reste à écrire à réception de la documentation : la fonction
   lireReponseOfficielle(), seul endroit qui connaît le format de
   Google. Tant qu'elle n'est pas écrite et que TRENDS_API_ACTIVE ne
   vaut pas exactement « 1 », la source reste « non configurée » : la
   tâche est ignorée, sans alerte et sans appel réseau.
   ═══════════════════════════════════════════════════════════════ */

type Env = Record<string, string | undefined>;

export const REGLES_TRENDS_API = { termesMax: 25, geo: 'FR' as Geo, granularite: 'semaine' as Granularite, historiqueAns: 5 };

/** Contrat interne : une série par terme, valeurs 0–100 sur une échelle commune au lot. */
export type SerieTrends = {
  terme: string;
  geo: Geo;
  granularite: Granularite;
  points: { debut: string; valeur: number }[];
};

export class SourceTrendsNonConfiguree extends Error {
  nonConfiguree = true as const;
}

/** Variables manquantes, par nom (jamais de valeur). Vide = activable. */
export function manquantsTrendsApi(env: Env): string[] {
  const m: string[] = [];
  if ((env.TRENDS_API_ACTIVE || '').trim() !== '1') m.push('TRENDS_API_ACTIVE');
  if (!/^https:\/\/[a-z0-9.-]+\.googleapis\.com\//.test((env.TRENDS_API_ENDPOINT || '').trim())) m.push('TRENDS_API_ENDPOINT');
  if (!(env.TRENDS_API_SCOPE || '').trim()) m.push('TRENDS_API_SCOPE');
  if (!identiteGoogleConfiguree(env)) m.push('GCP_SERVICE_ACCOUNT_EMAIL (fédération) ou GOOGLE_SA_JSON');
  return m;
}

/** Termes suivis (réglage mie.trends_termes), normalisés, dédoublonnés, bornés. */
export function termesSuivis(reglage: unknown): { brut: string; cle: string }[] {
  const liste = Array.isArray(reglage) ? reglage : [];
  const vus = new Set<string>();
  const out: { brut: string; cle: string }[] = [];
  for (const t of liste) {
    if (typeof t !== 'string') continue;
    const cle = normaliserSujet(t).cle;
    if (!cleValide(cle) || vus.has(cle)) continue;
    vus.add(cle);
    out.push({ brut: t.trim().slice(0, 300), cle });
    if (out.length >= REGLES_TRENDS_API.termesMax) break;
  }
  return out;
}

const finDePeriode = (debut: string, g: Granularite) => {
  if (g === 'jour') return debut;
  const d = new Date(Date.parse(debut + 'T00:00:00Z'));
  if (g === 'mois') return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  return new Date(d.getTime() + 6 * 86_400_000).toISOString().slice(0, 10);
};

/** Contrat interne → points. Refuse tout ce qui sort de l'échelle ou des dates. */
export function pointsDepuisSeries(series: SerieTrends[]): PointSignal[] {
  const out: PointSignal[] = [];
  for (const s of series) {
    const { cle } = normaliserSujet(s.terme);
    if (!cleValide(cle)) throw new Error(`Terme inexploitable : « ${s.terme} »`);
    const dates = new Set<string>();
    for (const p of s.points) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(p.debut) || Number.isNaN(Date.parse(p.debut + 'T00:00:00Z'))) throw new Error(`Date illisible : ${p.debut}`);
      if (!Number.isFinite(p.valeur) || p.valeur < 0 || p.valeur > 100) throw new Error(`Valeur hors de l'échelle 0–100 : ${p.valeur}`);
      if (dates.has(p.debut)) throw new Error(`Date en double : ${p.debut}`);
      dates.add(p.debut);
      out.push({
        source: 'trends_api', sujet_cle: cle, sujet_brut: s.terme.slice(0, 300), langue: 'fr', geo: s.geo, granularite: s.granularite,
        periode_debut: p.debut, periode_fin: finDePeriode(p.debut, s.granularite), mesure: 'interet_relatif', valeur: p.valeur,
        intention: 'popularite',
      });
    }
  }
  return out;
}

/**
 * Format officiel → contrat interne. Inconnu tant que Google n'a pas
 * remis la documentation : la fonction refuse, ce qui garde la source
 * inactive même si quelqu'un posait TRENDS_API_ACTIVE trop tôt.
 */
export function lireReponseOfficielle(_reponse: unknown): SerieTrends[] {
  throw new SourceTrendsNonConfiguree('Format de réponse de l’API Google Trends non encore documenté : mappage à écrire à réception de l’accès');
}

/** Un appel par lot de termes (5 ans glissants, France, hebdomadaire). */
export async function collecterTrendsApi(env: Env, acces: AccesGoogle, termes: { brut: string; cle: string }[]): Promise<PointSignal[]> {
  const manquants = manquantsTrendsApi(env);
  if (manquants.length) throw new SourceTrendsNonConfiguree('Non configurée : ' + manquants.join(', '));
  if (!termes.length) return [];
  const reponse = await appelerGoogle(acces, 'trends', (env.TRENDS_API_ENDPOINT || '').trim(), {
    corps: { termes: termes.map(t => t.brut), geo: REGLES_TRENDS_API.geo, granularite: REGLES_TRENDS_API.granularite, annees: REGLES_TRENDS_API.historiqueAns },
  });
  return pointsDepuisSeries(lireReponseOfficielle(reponse));
}
