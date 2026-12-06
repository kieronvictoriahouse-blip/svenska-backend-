/* ═══════════════════════════════════════════════════════════════
   PIE — OUTILS COMMUNS ET RÉGLAGES

   Tout ce qui est partagé par les modules purs du moteur Product
   Intelligence : dates au calendrier de Paris, lecture prudente du
   JSONB des commandes, et réglages avec leurs valeurs neutres.

   Aucun chiffre commercial ici (dépôt public) : les valeurs par défaut
   sont techniques ou neutres. Le budget de tournée vaut null, c'est-à-
   dire « sans contrainte de budget ».
   ═══════════════════════════════════════════════════════════════ */

/** Lignes JSONB d'une commande ou d'une réception : tableau, ou chaîne JSON (anciennes lignes). */
export const lignesJson = (v: any): any[] => {
  try {
    const x = typeof v === 'string' ? JSON.parse(v) : v;
    return Array.isArray(x) ? x : [];
  } catch { return []; }
};

const FUSEAU = 'Europe/Paris';

/** « AAAA-MM-JJ » au calendrier de Paris, depuis une date ou une chaîne ISO. */
export function jourDe(d: Date | string | null | undefined): string {
  if (!d) return '';
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const t = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(+t)) return String(d).slice(0, 10);
  return new Intl.DateTimeFormat('fr-CA', { timeZone: FUSEAU, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
}

/** Décale un jour « AAAA-MM-JJ » de n jours (calendrier, sans fuseau). */
export function ajouterJours(jour: string, n: number): string {
  const t = Date.parse(jour + 'T12:00:00Z') + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Nombre de jours de a à b (b − a). */
export function ecartJours(a: string, b: string): number {
  return Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86_400_000);
}

export const arrondi = (n: number, d = 2) => {
  const f = Math.pow(10, d);
  return Math.round((Number(n) || 0) * f) / f;
};

export const borne = (x: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Number.isFinite(x) ? x : min));

/* ─── Saisons ─────────────────────────────────────────────────────
   Une fenêtre se borne par « MM-JJ » ou par un décalage en jours depuis
   le dimanche de Pâques (semla, påsk). Les facteurs se multiplient quand
   deux fenêtres se chevauchent. `tags` vide = tous les produits. */
export type BorneSaison = string | { paques: number };
export type Saison = {
  code: string;
  debut: BorneSaison;
  fin: BorneSaison;
  facteur: number;
  tags?: string[];
};

/* ─── Réglages ────────────────────────────────────────────────── */
export const POIDS_DEFAUT = {
  demande: 0.25, marge: 0.15, stock: 0.10, conversion: 0.10, seo: 0.10,
  reachat: 0.10, saisonnalite: 0.10, logistique: 0.05, cout_acquisition: 0.05,
};
export type Composante = keyof typeof POIDS_DEFAUT;
export const COMPOSANTES = Object.keys(POIDS_DEFAUT) as Composante[];

export const SAISONS_DEFAUT: Saison[] = [
  // Seule hausse par défaut, volontairement prudente : à ajuster dans le back-office.
  { code: 'jul', debut: '11-20', fin: '12-24', facteur: 1.15, tags: [] },
  { code: 'lucia', debut: '12-06', fin: '12-13', facteur: 1, tags: [] },
  { code: 'semla', debut: '01-07', fin: { paques: -47 }, facteur: 1, tags: [] },
  { code: 'pask', debut: { paques: -14 }, fin: { paques: 1 }, facteur: 1, tags: [] },
  { code: 'midsommar', debut: '06-12', fin: '06-26', facteur: 1, tags: [] },
  { code: 'kanelbullens_dag', debut: '09-27', fin: '10-04', facteur: 1, tags: [] },
];

export type ReglagesPie = {
  /** Part de la demande perdue qui se reporte sur un autre produit (hypothèse). */
  substitution: number;
  /** Budget de la tournée d'achats en € ; null = sans contrainte. */
  budgetTournee: number | null;
  niveauService: number;
  periodeRevueJours: number;
  delaiDefautJours: number;
  alpha: number;
  semainesHistorique: number;
  margePeremptionJours: number;
  besoinMinUnites: number;
  fenetrePertesJours: number;
  joursDispoMin: number;
  tvaVente: number;
  saisons: Saison[];
  poids: Record<Composante, number>;
  couvertureOkJours: number;
  poidsImpression: number;
  affinitesMinCommandes: number;
  affinitesFenetreJours: number;
  opportunitesMax: number;
};

export const REGLAGES_DEFAUT: ReglagesPie = {
  substitution: 0.3,
  budgetTournee: null,
  niveauService: 0.9,
  periodeRevueJours: 30,
  // Même repli que l'écran de commande d'achat (lib/reappro.ts) pour un fournisseur sans délai.
  delaiDefautJours: 7,
  alpha: 0.1,
  semainesHistorique: 26,
  margePeremptionJours: 14,
  besoinMinUnites: 0.5,
  fenetrePertesJours: 90,
  joursDispoMin: 14,
  // Micro-entreprise en franchise en base (art. 293 B) : prix HT = prix TTC.
  tvaVente: 0,
  saisons: SAISONS_DEFAUT,
  poids: { ...POIDS_DEFAUT },
  couvertureOkJours: 21,
  poidsImpression: 0.005,
  affinitesMinCommandes: 2,
  affinitesFenetreJours: 365,
  opportunitesMax: 3,
};

const num = (v: any, repli: number, min = -Infinity, max = Infinity) => {
  const n = Number(v);
  return v === null || v === undefined || v === '' || !Number.isFinite(n) ? repli : borne(n, min, max);
};

/** Réglages PIE depuis growth.settings (clés « pie.* »), bornés, avec repli neutre. */
export function reglagesPie(r: Record<string, any> = {}): ReglagesPie {
  const d = REGLAGES_DEFAUT;
  const budget = r['pie.budget_tournee_eur'];
  const poidsLus = r['pie.score.poids'] && typeof r['pie.score.poids'] === 'object' ? r['pie.score.poids'] : {};
  const poids = { ...d.poids };
  for (const c of COMPOSANTES) poids[c] = num(poidsLus[c], d.poids[c], 0, 10);
  const saisons = Array.isArray(r['pie.saisons'])
    ? (r['pie.saisons'] as any[]).filter(s => s && s.code && s.debut && s.fin)
        .map(s => ({ code: String(s.code), debut: s.debut, fin: s.fin, facteur: num(s.facteur, 1, 0, 5), tags: Array.isArray(s.tags) ? s.tags.map(String) : [] }))
    : d.saisons;
  return {
    substitution: num(r['pie.substitution'], d.substitution, 0, 1),
    budgetTournee: budget === null || budget === undefined || budget === '' || !Number.isFinite(Number(budget)) || Number(budget) < 0
      ? null : Number(budget),
    niveauService: num(r['pie.niveau_service'], d.niveauService, 0.5, 0.999),
    periodeRevueJours: num(r['pie.periode_revue_jours'], d.periodeRevueJours, 1, 365),
    delaiDefautJours: num(r['pie.delai_defaut_jours'], d.delaiDefautJours, 0, 180),
    alpha: num(r['pie.prevision.alpha'], d.alpha, 0.01, 1),
    semainesHistorique: Math.round(num(r['pie.prevision.semaines'], d.semainesHistorique, 4, 104)),
    margePeremptionJours: num(r['pie.peremption.marge_jours'], d.margePeremptionJours, 0, 365),
    besoinMinUnites: num(r['pie.reassort.besoin_min_unites'], d.besoinMinUnites, 0, 1000),
    fenetrePertesJours: Math.round(num(r['pie.pertes.fenetre_jours'], d.fenetrePertesJours, 7, 730)),
    joursDispoMin: Math.round(num(r['pie.pertes.jours_dispo_min'], d.joursDispoMin, 1, 365)),
    tvaVente: num(r['pie.tva_vente_taux'], d.tvaVente, 0, 0.5),
    saisons,
    poids,
    couvertureOkJours: num(r['pie.score.couverture_ok_jours'], d.couvertureOkJours, 1, 365),
    poidsImpression: num(r['pie.score.poids_impression'], d.poidsImpression, 0, 1),
    affinitesMinCommandes: Math.round(num(r['pie.affinites.min_commandes'], d.affinitesMinCommandes, 1, 1000)),
    affinitesFenetreJours: Math.round(num(r['pie.affinites.fenetre_jours'], d.affinitesFenetreJours, 7, 1095)),
    opportunitesMax: Math.round(num(r['pie.opportunites.max'], d.opportunitesMax, 0, 20)),
  };
}

/** Raison lisible, traduite par l'écran : un code et ses paramètres. */
export type Motif = { code: string; [k: string]: string | number | boolean | null };
