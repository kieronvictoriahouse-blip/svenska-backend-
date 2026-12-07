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

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
