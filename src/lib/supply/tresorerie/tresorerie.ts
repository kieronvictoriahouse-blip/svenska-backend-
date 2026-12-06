import { type Valeur, additionner, ajouterJours, estime, manquant, reel, versMinor } from '../commun';

/* ═══════════════════════════════════════════════════════════════
   S07 · TRÉSORERIE (lecture et calcul seulement : aucun paiement)

   Disponible prudent = banque + solde Stripe − provisions (URSSAF…)
                        − dettes échues ou incertaines − réserve.
   Chaque composante garde son statut ; une composante manquante rend le
   total manquant, avec le partiel affiché à côté.

   Projection : flux « certains » (échéances), « probables » (ventes
   prévues, versements Stripe) et « pipeline » (B2B non signé) restent
   séparés. Le pipeline n'entre jamais dans le disponible.
   ═══════════════════════════════════════════════════════════════ */

export type Composante = { libelle: string; valeur: Valeur; signe: 1 | -1 };

export function disponiblePrudent(c: Composante[]) {
  const s = additionner(c.map(x => ({ valeur: x.valeur, signe: x.signe })));
  return { ...s, composantes: c };
}

/**
 * Provision URSSAF d'une micro-entreprise (vente de marchandises) :
 * taux × chiffre d'affaires encaissé du mois, moins ce qui est déjà payé
 * pour ce mois. Déclaration mensuelle : échéance le dernier jour du mois
 * suivant.
 */
export function provisionUrssaf(
  caParMois: Array<{ mois: string; caMinor: number }>,
  taux: number,
  paye: Array<{ mois: string; minor: number }>,
): Array<{ mois: string; dueMinor: number; payeMinor: number; resteMinor: number; echeance: string }> {
  return caParMois.map(m => {
    const due = Math.round(m.caMinor * taux);
    const p = paye.filter(x => x.mois === m.mois).reduce((s, x) => s + x.minor, 0);
    const [a, mo] = m.mois.split('-').map(Number);
    const suivant = new Date(Date.UTC(a, mo + 1, 0)); // dernier jour du mois suivant
    return { mois: m.mois, dueMinor: due, payeMinor: p, resteMinor: Math.max(0, due - p), echeance: suivant.toISOString().slice(0, 10) };
  });
}

export type Flux = { date: string; minor: number; certitude: 'certain' | 'probable' | 'pipeline'; libelle: string; source: string };

export type Projection = {
  horizon: number;
  jusqua: string;
  soldeCertainMinor: number;
  soldeProbableMinor: number;
  pipelineMinor: number;
  /** Point le plus bas du solde certain + probable sur l'horizon, et sa date. */
  creuxMinor: number;
  creuxLe: string;
};

export function projeter(soldeDepartMinor: number, depuis: string, flux: Flux[], horizons = [7, 30, 60, 90]): Projection[] {
  const tries = [...flux].sort((a, b) => a.date.localeCompare(b.date));
  return horizons.map(h => {
    const fin = ajouterJours(depuis, h);
    let certain = soldeDepartMinor, probable = soldeDepartMinor, pipeline = 0;
    let creux = soldeDepartMinor, creuxLe = depuis;
    for (const f of tries) {
      if (f.date <= depuis || f.date > fin) continue;
      if (f.certitude === 'pipeline') { pipeline += f.minor; continue; }
      if (f.certitude === 'certain') certain += f.minor;
      probable += f.minor;
      if (probable < creux) { creux = probable; creuxLe = f.date; }
    }
    return { horizon: h, jusqua: fin, soldeCertainMinor: certain, soldeProbableMinor: probable, pipelineMinor: pipeline, creuxMinor: creux, creuxLe };
  });
}

/** Ventes futures en flux probables : prévision de chiffre d'affaires journalier × (1 − frais), versées selon le délai Stripe observé. */
export function fluxVentesPrevues(depuis: string, jours: number, caJourMinor: number, tauxFrais: number, delaiVersementJours: number): Flux[] {
  const out: Flux[] = [];
  for (let i = 1; i <= jours; i++) {
    out.push({
      date: ajouterJours(depuis, i + delaiVersementJours),
      minor: Math.round(caJourMinor * (1 - tauxFrais)),
      certitude: 'probable',
      libelle: 'ventes prévues (net de frais)',
      source: 'S02 × panier moyen',
    });
  }
  return out;
}

export const eur = versMinor;

/**
 * Saisie du titulaire (solde du relevé, dettes fournisseurs) : réelle (A)
 * jusqu'à 2 jours, réelle (B) jusqu'à `joursFrais`, puis simple hypothèse
 * (D) ; absente, illisible ou datée du futur : manquante.
 */
export function valeurSaisie(p: any, source: string, aujourdhui: string, joursFrais = 7): Valeur {
  if (!p || typeof p !== 'object' || !Number.isSafeInteger(p.minor) || typeof p.au !== 'string' || Number.isNaN(Date.parse(p.au))) return manquant(source);
  const age = Math.round((Date.parse(aujourdhui) - Date.parse(p.au)) / 86_400_000);
  if (age < 0) return manquant(source);
  if (age <= 2) return reel(p.minor, source, 'A', p.au);
  if (age <= joursFrais) return reel(p.minor, source, 'B', p.au);
  return estime(p.minor, source + ' (saisie ancienne)', 'D', p.au);
}
