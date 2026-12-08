import { estPerime } from '@/lib/supply/direction/questions';
import { nettoyer } from '../confidentialite';
import type { AppelRoute, ContexteOutil, RouteHandler } from '../types';
import { ErreurOutil } from '../types';

/* Aides communes aux outils : appel de route par le pont avec erreurs
   traduites, lectures paginées bornées, dates de Paris. */

export async function viaRoute(ctx: ContexteOutil, handler: RouteHandler, appel: AppelRoute): Promise<any> {
  const { statut, json } = await ctx.pont.appeler(handler, appel);
  if (statut === 401 || statut === 403) throw new ErreurOutil('Accès refusé par la route ' + appel.chemin, 'refuse');
  if (statut === 404) throw new ErreurOutil(String(json?.error || 'Introuvable'), 'introuvable');
  if (statut === 409) throw new ErreurOutil(String(json?.error || 'Conflit'), 'conflit');
  if (statut >= 400 && statut < 500) throw new ErreurOutil(String(json?.error || json?.code || 'Requête refusée'), 'invalide');
  if (statut >= 500) throw new ErreurOutil('Source indisponible (' + appel.chemin + ') : ' + String(json?.error || statut).slice(0, 200), 'indisponible');
  return nettoyer(json);
}

export function jourParis(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

export function ajouterJours(jour: string, n: number): string {
  const d = new Date(jour + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const euros = (minor: unknown): number | null =>
  minor === null || minor === undefined || minor === '' || !Number.isFinite(Number(minor)) ? null : Math.round(Number(minor)) / 100;

export const arrondi = (n: unknown, d = 2): number | null =>
  n === null || n === undefined || n === '' || !Number.isFinite(Number(n)) ? null : Math.round(Number(n) * 10 ** d) / 10 ** d;

/** Vérifie une réponse PostgREST. */
export function lu<T>(r: { data: T; error: { message: string } | null }, quoi: string): T {
  if (r.error) throw new ErreurOutil(`Lecture impossible (${quoi}) : ${r.error.message}`.slice(0, 300), 'indisponible');
  return r.data;
}

/** Statut agrégé d'une liste de faits Supply (reel/estime/manquant). */
export function statutDeFaits(statuts: Array<string | null | undefined>): 'reel' | 'estime' | 'mixte' | 'manquant' {
  const s = new Set(statuts.filter(Boolean));
  if (!s.size) return 'manquant';
  if (s.size === 1) {
    const v = Array.from(s)[0];
    return v === 'reel' ? 'reel' : v === 'estime' ? 'estime' : v === 'manquant' ? 'manquant' : 'mixte';
  }
  return 'mixte';
}

/* Fraîcheur des faits Supply : même règle que le moteur (estPerime, 36 h).
   Un fait périmé est présenté « manquant », jamais comme une valeur du jour. */
export function statutFait(f: { statut?: string | null; maj_le?: string | null }, maintenant: Date): string | null {
  if (!f.statut || f.statut === 'manquant') return f.statut ?? null;
  return !f.maj_le || estPerime({ maj_le: f.maj_le }, maintenant) ? 'manquant' : f.statut;
}
export const perime = (maj_le: string | null | undefined, maintenant: Date): boolean => !maj_le || estPerime({ maj_le }, maintenant);

/** La personne a-t-elle la portée finance pour cet appel ? (même règle que voirCouts du catalogue) */
export const voirFinance = (ctx: ContexteOutil): boolean => ctx.acteur.domaines.has('finance');

/** Renvoi vers le détail des anomalies Supply, neutre : le même texte est stocké par l'agent serveur (jamais la
 *  portée finance) et relu par des assistants qui l'ont ou non (correctif point 4 du 8/12). */
export const LIBELLE_DETAIL_ANOMALIES = 'détail : outil finance_anomalies ou écran Supply → Anomalies';
/** Ancienne formulation (rapports écrits jusqu'au 8/12), lue par un assistant qui a la finance comme un masquage. */
export const LIBELLE_DETAIL_ANOMALIES_ANCIEN = 'détail réservé à la portée finance (écran Supply → Anomalies)';

/* Montants écrits dans un texte (« 575 € », « ca 34,90 kr/st », « 1 200 SEK », « $12 », « 1,2 k€ ») :
   remplacés quand la portée finance manque — le filet par nom de clé ne lit pas les textes. */
const DEVISE = '(?:€|\\$|eur\\b|euros?\\b|kr\\b|sek\\b|kronor\\b|usd\\b|dollars?\\b|:-)';
const NOMBRE = '[-+−]?\\d(?:[\\d\\u00a0\\u202f.,]|\\s(?=\\d))*';
const MONTANT_TEXTE = new RegExp(`${NOMBRE}\\s?(?:[km]\\s?)?${DEVISE}|(?:US\\$|\\$|€|\\b(?:usd|eur|sek)\\b)\\s?${NOMBRE}(?:\\s?[km]\\b)?`, 'gi');

export function masquerMontants(s: unknown): string | null {
  return typeof s === 'string' ? s.replace(MONTANT_TEXTE, '[montant]') : null;
}

/* Texte lu sans la portée finance : montants masqués, et taux qui suivent un mot financier
   (« Marge catalogue TTC : 31,4 % → 28,0 % », « contribution 12 % ») masqués aussi. Un taux de
   remise (« −10 % ») reste lisible : c'est un prix de vente, pas une donnée financière. */
const TAUX_FINANCE = /((?:marge|margin|contribution|rentabilit|co[uû]t|cost|b[ée]n[ée]fice|plancher|budget|d[ée]pense|tr[ée]sorerie)[^.;\n]{0,80}?)[-+−]?\d+(?:[.,]\d+)?\s?%/gi;
export function texteSansFinance(s: unknown): string | null {
  const m = masquerMontants(s);
  if (m === null) return null;
  let t: string = m;
  for (let i = 0; i < 6; i++) { const u: string = t.replace(TAUX_FINANCE, '$1[taux]'); if (u === t) break; t = u; }
  return t;
}

export const UUID_RE =/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
