import { type Anomalie, cleAnomalie, ecartJours } from '../commun';

/* ═══════════════════════════════════════════════════════════════
   S11 · DÉPENSES ET ABONNEMENTS (analyse seulement, aucune résiliation)

   Toutes les dépenses, y compris celles payées à titre personnel pour
   l'activité (Vercel, domaine, Anthropic…), déclarées avec payePar =
   « personnel ». Détection : abonnements récurrents, hausses de prix,
   dépenses inhabituelles.
   ═══════════════════════════════════════════════════════════════ */

export type Depense = {
  ref: string;
  fournisseur: string;
  categorie: string;
  date: string;
  minor: number;
  payePar: 'entreprise' | 'personnel';
  source: string;
};

export type Abonnement = {
  fournisseur: string;
  periodicite: 'mensuel' | 'annuel';
  occurrences: number;
  dernierMinor: number;
  moyenMinor: number;
  derniereDate: string;
  coutMensuelMinor: number;
  payePar: 'entreprise' | 'personnel' | 'mixte';
};

const cleFournisseur = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').slice(0, 2).join(' ');

/** Récurrence : au moins 2 dépenses du même fournisseur espacées de 25–35 jours (mensuel) ou 350–380 jours (annuel). */
export function abonnements(depenses: Depense[]): Abonnement[] {
  const parF = new Map<string, Depense[]>();
  for (const d of depenses) {
    const k = cleFournisseur(d.fournisseur);
    if (!k) continue;
    parF.set(k, [...(parF.get(k) || []), d]);
  }
  const out: Abonnement[] = [];
  for (const ds of Array.from(parF.values())) {
    if (ds.length < 2) continue;
    const t = [...ds].sort((a, b) => a.date.localeCompare(b.date));
    const ecarts = t.slice(1).map((d, i) => ecartJours(t[i].date, d.date));
    const mensuel = ecarts.filter(e => e >= 25 && e <= 35).length;
    const annuel = ecarts.filter(e => e >= 350 && e <= 380).length;
    if (!mensuel && !annuel) continue;
    const periodicite = mensuel >= annuel ? 'mensuel' as const : 'annuel' as const;
    const dernier = t[t.length - 1];
    const moyen = Math.round(t.reduce((s, d) => s + d.minor, 0) / t.length);
    const payeurs = new Set(t.map(d => d.payePar));
    out.push({
      fournisseur: dernier.fournisseur, periodicite, occurrences: t.length,
      dernierMinor: dernier.minor, moyenMinor: moyen, derniereDate: dernier.date,
      coutMensuelMinor: periodicite === 'mensuel' ? dernier.minor : Math.round(dernier.minor / 12),
      payePar: payeurs.size > 1 ? 'mixte' : (dernier.payePar),
    });
  }
  return out.sort((a, b) => b.coutMensuelMinor - a.coutMensuelMinor);
}

/** Hausse d'au moins `seuil` (10 % par défaut) entre les deux dernières occurrences d'un abonnement. */
export function hausses(depenses: Depense[], seuil = 0.10): Anomalie[] {
  const out: Anomalie[] = [];
  for (const a of abonnements(depenses)) {
    const t = depenses.filter(d => cleFournisseur(d.fournisseur) === cleFournisseur(a.fournisseur)).sort((x, y) => x.date.localeCompare(y.date));
    const [avant, apres] = t.slice(-2);
    if (!avant || avant.minor <= 0 || (apres.minor - avant.minor) / avant.minor < seuil) continue;
    out.push({
      cle: cleAnomalie('hausse_abonnement', a.fournisseur, apres.date),
      type: 'hausse_abonnement',
      gravite: 'moyenne',
      objet: `${a.fournisseur} : +${Math.round((apres.minor - avant.minor) / avant.minor * 100)} % sur la dernière échéance`,
      montantMinor: apres.minor - avant.minor,
      preuve: { avant_minor: avant.minor, apres_minor: apres.minor, avant: avant.date, apres: apres.date },
    });
  }
  return out;
}

/** Dépense au-delà de 3 fois la médiane de sa catégorie (au moins 5 points de comparaison). */
export function inhabituelles(depenses: Depense[]): Anomalie[] {
  const parCat = new Map<string, Depense[]>();
  for (const d of depenses) parCat.set(d.categorie, [...(parCat.get(d.categorie) || []), d]);
  const out: Anomalie[] = [];
  for (const [cat, ds] of Array.from(parCat.entries())) {
    if (ds.length < 5) continue;
    const m = [...ds].map(d => d.minor).sort((a, b) => a - b);
    const med = m[Math.floor(m.length / 2)];
    for (const d of ds.filter(x => med > 0 && x.minor > 3 * med)) {
      out.push({
        cle: cleAnomalie('depense_inhabituelle', d.ref),
        type: 'depense_inhabituelle',
        gravite: 'basse',
        objet: `Dépense ${cat} inhabituelle chez ${d.fournisseur}`,
        montantMinor: d.minor,
        preuve: { ref: d.ref, categorie: cat, mediane_minor: med, date: d.date },
      });
    }
  }
  return out;
}

export const CATEGORIES_DEPENSE = [
  'abonnement_logiciel', 'hebergement_domaine', 'outils_ia', 'transport_entrant', 'expedition', 'emballage',
  'deplacement', 'marketing', 'frais_bancaires', 'materiel', 'cotisations', 'autre',
] as const;

export type LigneDepense = {
  ref: string; fournisseur: string; categorie: string; le: string; montant_minor: number;
  devise: 'EUR'; paye_par: 'entreprise' | 'personnel'; source: 'saisie_titulaire'; justificatif_ref: string | null;
};

/**
 * Saisie d'une dépense par le titulaire : montant en euros au centime,
 * date ni future ni antérieure à 2025, catégorie de la liste fermée.
 * Sans référence fournie, la référence est dérivée du contenu (une même
 * saisie envoyée deux fois n'est comptée qu'une fois).
 */
export function validerDepense(x: any, aujourdhui: string): { ok: true; ligne: LigneDepense; refFournie: boolean } | { ok: false; erreur: string } {
  if (!x || typeof x !== 'object') return { ok: false, erreur: 'Saisie vide' };
  const fournisseur = String(x.fournisseur ?? '').trim();
  if (fournisseur.length < 2 || fournisseur.length > 120) return { ok: false, erreur: 'Fournisseur : 2 à 120 caractères' };
  const categorie = String(x.categorie ?? '');
  if (!(CATEGORIES_DEPENSE as readonly string[]).includes(categorie)) return { ok: false, erreur: 'Catégorie inconnue' };
  const le = String(x.le ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(le) || Number.isNaN(Date.parse(le)) || new Date(le + 'T00:00:00Z').toISOString().slice(0, 10) !== le) return { ok: false, erreur: 'Date invalide' };
  if (le > aujourdhui) return { ok: false, erreur: 'Date dans le futur' };
  if (le < '2025-01-01') return { ok: false, erreur: 'Date antérieure à 2025' };
  const eur = typeof x.eur === 'string' ? Number(x.eur.replace(',', '.')) : Number(x.eur);
  const minor = Math.round(eur * 100);
  if (!Number.isFinite(eur) || eur <= 0 || Math.abs(eur * 100 - minor) > 1e-6 || minor > 10_000_000) return { ok: false, erreur: 'Montant : euros positifs au centime, 100 000 € au plus' };
  const paye = String(x.paye_par ?? '');
  if (paye !== 'entreprise' && paye !== 'personnel') return { ok: false, erreur: 'Payé par : entreprise ou personnel' };
  const justif = x.justificatif_ref == null || x.justificatif_ref === '' ? null : String(x.justificatif_ref).trim().slice(0, 120);
  const refBrute = x.ref == null || x.ref === '' ? null : String(x.ref).trim();
  if (refBrute !== null && !/^[A-Za-z0-9._\/-]{2,120}$/.test(refBrute)) return { ok: false, erreur: 'Référence : lettres, chiffres, . _ / - (2 à 120)' };
  const ref = refBrute ?? `DEP-${le}-${cleFournisseur(fournisseur).replace(/ /g, '-').slice(0, 30) || 'f'}-${minor}`;
  return {
    ok: true, refFournie: refBrute !== null,
    ligne: { ref, fournisseur, categorie, le, montant_minor: minor, devise: 'EUR', paye_par: paye, source: 'saisie_titulaire', justificatif_ref: justif },
  };
}

export function totalParPayeur(depenses: Depense[], depuis: string, jusqua: string) {
  const dans = depenses.filter(d => d.date >= depuis && d.date <= jusqua);
  const somme = (p: Depense['payePar']) => dans.filter(d => d.payePar === p).reduce((s, d) => s + d.minor, 0);
  return { entrepriseMinor: somme('entreprise'), personnelMinor: somme('personnel'), totalMinor: somme('entreprise') + somme('personnel') };
}
