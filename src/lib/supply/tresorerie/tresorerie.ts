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
  /** Point le plus bas du solde certain + probable, en fin de journée, et sa date. */
  creuxMinor: number;
  creuxLe: string;
  /** Point le plus bas avec les seuls flux certains (échéances), en fin de journée. */
  creuxCertainMinor: number;
  creuxCertainLe: string;
};

/**
 * Solde de départ : la trésorerie AVANT les provisions datées. Une
 * provision (URSSAF) est déjà dans le « disponible prudent » ; la
 * projection la retire à son échéance, une seule fois.
 * Contre-audit du 6/12 : la déduire au départ ET à l'échéance la
 * comptait deux fois (J+30 à 752 € au lieu de 876 €).
 */
export function projeter(soldeDepartMinor: number, depuis: string, flux: Flux[], horizons = [7, 30, 60, 90]): Projection[] {
  // Fin de journée : tous les flux d'un même jour sont nets avant de chercher le creux.
  const parJour = new Map<string, { certain: number; probable: number; pipeline: number }>();
  for (const f of flux) {
    const j = parJour.get(f.date) || { certain: 0, probable: 0, pipeline: 0 };
    j[f.certitude] += f.minor;
    parJour.set(f.date, j);
  }
  const jours = Array.from(parJour.keys()).sort();
  return horizons.map(h => {
    const fin = ajouterJours(depuis, h);
    let certain = soldeDepartMinor, probable = soldeDepartMinor, pipeline = 0;
    let creux = soldeDepartMinor, creuxLe = depuis, creuxC = soldeDepartMinor, creuxCLe = depuis;
    for (const d of jours) {
      // Un flux daté d'aujourd'hui compte (contre-audit N3 du 7/12 : une provision due aujourd'hui était
      // rajoutée au départ, mais jamais retirée). Les autres flux commencent à J+1.
      if (d < depuis || d > fin) continue;
      const j = parJour.get(d)!;
      certain += j.certain;
      probable += j.certain + j.probable;
      pipeline += j.pipeline;
      if (probable < creux) { creux = probable; creuxLe = d; }
      if (certain < creuxC) { creuxC = certain; creuxCLe = d; }
    }
    return { horizon: h, jusqua: fin, soldeCertainMinor: certain, soldeProbableMinor: probable, pipelineMinor: pipeline,
      creuxMinor: creux, creuxLe, creuxCertainMinor: creuxC, creuxCertainLe: creuxCLe };
  });
}

/** Dernier jour du mois suivant (échéance URSSAF mensuelle). */
export function echeanceMoisSuivant(mois: string): string {
  const [a, m] = mois.split('-').map(Number);
  return new Date(Date.UTC(a, m + 1, 0)).toISOString().slice(0, 10);
}

export type EntreeFlux = {
  auj: string;
  horizonJours: number;
  /** Provisions encore dues (déjà dans le disponible) : sorties certaines à leur échéance. */
  provisions: Array<{ mois: string; resteMinor: number; echeance: string }>;
  /** Base prudente des ventes journalières (CA brut). */
  caJourMinor: number;
  commandesWebJour: number;
  tauxFrais: number;
  delaiVersementJours: number;
  tauxCotisations: number;
  /** Coût d'achat ÷ prix de vente du stock ; null = inconnu. */
  ratioCout: number | null;
  /** Étiquette + emballage par commande web ; null = réglage absent. */
  coutEnvoiCommandeMinor: number | null;
};

/**
 * Flux de la projection, tous datés. Les ventes prévues entrent avec ce
 * qu'elles coûtent : cotisations (échéance du mois suivant), envoi,
 * réachat. Ce qui ne peut pas être chiffré est listé dans `limites`,
 * jamais compté pour 0 en silence.
 */
export function fluxProjection(e: EntreeFlux): { flux: Flux[]; limites: string[] } {
  const limites: string[] = [];
  const flux: Flux[] = e.provisions.filter(p => p.resteMinor > 0).map(p => ({
    date: p.echeance, minor: -p.resteMinor, certitude: 'certain' as const, libelle: `URSSAF ${p.mois}`, source: 'S07 provision',
  }));
  flux.push(...fluxVentesPrevues(e.auj, e.horizonJours, e.caJourMinor, e.tauxFrais, e.delaiVersementJours));
  // Cotisations sur les ventes prévues, par mois de vente, dues le dernier jour du mois suivant.
  const caParMois = new Map<string, number>();
  for (let i = 1; i <= e.horizonJours; i++) {
    const m = ajouterJours(e.auj, i).slice(0, 7);
    caParMois.set(m, (caParMois.get(m) || 0) + e.caJourMinor);
  }
  for (const [m, ca] of Array.from(caParMois.entries())) {
    const due = Math.round(ca * e.tauxCotisations);
    if (due > 0) flux.push({ date: echeanceMoisSuivant(m), minor: -due, certitude: 'probable', libelle: `URSSAF sur ventes prévues ${m}`, source: 'S07' });
  }
  if (e.tauxCotisations <= 0) limites.push('taux de cotisations non réglé : URSSAF des ventes prévues non déduite');
  for (let s = 7; s <= e.horizonJours; s += 7) {
    const jour = ajouterJours(e.auj, s);
    if (e.ratioCout !== null) {
      flux.push({ date: jour, minor: -Math.round(e.caJourMinor * 7 * e.ratioCout), certitude: 'probable', libelle: 'réachat des ventes prévues (ratio coût/prix du stock)', source: 'S07' });
    }
    if (e.coutEnvoiCommandeMinor !== null) {
      flux.push({ date: jour, minor: -Math.round(e.commandesWebJour * 7 * e.coutEnvoiCommandeMinor), certitude: 'probable', libelle: 'étiquettes et emballages des commandes prévues', source: 'S07' });
    }
  }
  if (e.ratioCout === null) limites.push('réachat non déduit : ratio coût/prix du stock inconnu');
  if (e.coutEnvoiCommandeMinor === null) limites.push('étiquettes et emballages non déduits : réglage « tresorerie.cout_envoi_commande_eur » absent');
  return { flux, limites };
}

/** Base prudente : la plus basse des moyennes journalières 28 j et 90 j (un mois de fête ne se prolonge pas sur janvier). */
export function caJourPrudent(ca28Minor: number, ca90Minor: number, joursObserves90: number): { caJourMinor: number; base: '28j' | '90j' } {
  const m28 = ca28Minor / 28;
  const m90 = joursObserves90 > 0 ? ca90Minor / joursObserves90 : m28;
  return m90 < m28 ? { caJourMinor: Math.round(m90), base: '90j' } : { caJourMinor: Math.round(m28), base: '28j' };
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
