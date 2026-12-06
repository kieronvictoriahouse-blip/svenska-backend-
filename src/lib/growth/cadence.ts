/* Échéance des tâches, au calendrier de Paris.

   Une tâche hebdomadaire ou mensuelle est due si elle n'a pas tourné
   depuis sa dernière occurrence : un passage du cron manqué (panne,
   arrêt) est rattrapé au passage suivant au lieu d'attendre une
   semaine ou un mois. */

const FUSEAU = 'Europe/Paris';

/** « AAAA-MM-JJ » à Paris. */
export function jourParis(d: Date): string {
  return new Intl.DateTimeFormat('fr-CA', { timeZone: FUSEAU, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** 1 = lundi … 7 = dimanche, à Paris. */
export function joursemaineParis(d: Date): number {
  const court = new Intl.DateTimeFormat('en-US', { timeZone: FUSEAU, weekday: 'short' }).format(d);
  return ({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 } as Record<string, number>)[court] || 1;
}

function decalerJour(jour: string, jours: number): string {
  const t = Date.parse(jour + 'T12:00:00Z') + jours * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Dernière date (incluse) à laquelle la tâche devait tourner. */
export function derniereOccurrence(cadence: string, maintenant: Date): string {
  const aujourdhui = jourParis(maintenant);
  const hebdo = /^weekly:([1-7])$/.exec(cadence);
  if (hebdo) {
    const ecart = (joursemaineParis(maintenant) - Number(hebdo[1]) + 7) % 7;
    return decalerJour(aujourdhui, -ecart);
  }
  const mensuel = /^monthly:(\d{1,2})$/.exec(cadence);
  if (mensuel) {
    const jourVoulu = Number(mensuel[1]);
    const [a, m, j] = aujourdhui.split('-').map(Number);
    if (j >= jourVoulu) return `${a}-${String(m).padStart(2, '0')}-${String(jourVoulu).padStart(2, '0')}`;
    const pa = m === 1 ? a - 1 : a;
    const pm = m === 1 ? 12 : m - 1;
    return `${pa}-${String(pm).padStart(2, '0')}-${String(jourVoulu).padStart(2, '0')}`;
  }
  return aujourdhui; // daily
}

/** La tâche est-elle due ? Une tâche interrompue (curseur) l'est toujours. */
export function tacheDue(cadence: string, derniereExecution: string | null | undefined, maintenant: Date, curseur?: unknown): boolean {
  if (curseur != null) return true;
  if (!derniereExecution) return true;
  return jourParis(new Date(derniereExecution)) < derniereOccurrence(cadence, maintenant);
}
