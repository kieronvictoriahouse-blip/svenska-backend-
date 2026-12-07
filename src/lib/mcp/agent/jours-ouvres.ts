import { paques } from '@/lib/growth/marche/calendrier';

/* Jours ouvrés français (Supply, règle de retard) : le site promet
   « expédié sous 24 à 48 h ouvrées ». Samedi, dimanche et les 11 jours
   fériés légaux ne comptent pas. Dates au fuseau de Paris. */

const jourParis = (d: Date) => new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const plus = (iso: string, n: number) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

export function feriesFrance(annee: number): Set<string> {
  const p = paques(annee);
  return new Set([
    `${annee}-01-01`, plus(p, 1), `${annee}-05-01`, `${annee}-05-08`, plus(p, 39), plus(p, 50),
    `${annee}-07-14`, `${annee}-08-15`, `${annee}-11-01`, `${annee}-11-11`, `${annee}-12-25`,
  ]);
}

export function estOuvre(iso: string): boolean {
  const j = new Date(iso + 'T12:00:00Z').getUTCDay();
  return j !== 0 && j !== 6 && !feriesFrance(Number(iso.slice(0, 4))).has(iso);
}

/** Jours ouvrés entièrement écoulés depuis la commande (le jour de commande ne compte pas, aujourd'hui non plus). */
export function joursOuvresEcoules(creeLe: string | Date, maintenant: Date): number {
  const debut = jourParis(new Date(creeLe));
  const fin = jourParis(maintenant);
  let n = 0;
  for (let j = plus(debut, 1); j < fin && n < 60; j = plus(j, 1)) if (estOuvre(j)) n++;
  return n;
}

/** En retard : le délai promis (N jours ouvrés après le jour de commande) est entièrement passé. */
export const enRetard = (creeLe: string | Date, maintenant: Date, joursOuvres: number) => joursOuvresEcoules(creeLe, maintenant) >= joursOuvres;
