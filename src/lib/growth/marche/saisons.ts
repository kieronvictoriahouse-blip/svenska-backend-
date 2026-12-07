import type { NouvelleOpportunite } from '../types';
import { ajouterJoursIso, type EvenementCalendrier } from './calendrier';
import type { Resolution } from './types';

/* ═══════════════════════════════════════════════════════════════
   MIE M2 — PROFILS SAISONNIERS ET DÉTECTEUR D3 (fenêtre saisonnière)

   Profil : 52 coefficients hebdomadaires (1 = semaine moyenne), calculés
   par des moyennes, sans IA. Chaque « année » est un bloc de 52 semaines
   complètes qui se termine à la semaine de référence ; un coefficient
   est la moyenne, sur les blocs, de (valeur de la semaine ÷ moyenne du
   bloc), ce qui neutralise la croissance d'une année sur l'autre. Un
   lissage pondéré sur 3 semaines (1/4, 1/2, 1/4) réduit le bruit.

   Sources, par ordre de fiabilité pour la saisonnalité d'achat :
   Search Console, Google Trends (API puis CSV), Wikipedia. On retient la
   source qui couvre le plus d'années, à égalité la plus fiable. Une
   seule année : confiance faible. Nos ventes (PIE) viendront en tête
   quand le moteur PIE exposera ses séries par produit.

   D3 : un événement du calendrier dont la préparation commence
   (date_debut − lead_days − délai de tournée) ; ou un sujet dont le
   profil annonce un pic (coefficient ≥ seuil) dans les 6 semaines qui
   suivent la prochaine tournée possible. Sortie : date limite de stock
   et dernière tournée d'achat, pour PIE et le moteur Supply (contrat M7).
   ═══════════════════════════════════════════════════════════════ */

export type PointHebdo = { periode_debut: string; valeur: number };
export type SerieSource = { source: string; mesure: string; points: PointHebdo[] };

export type ProfilSaisonnier = {
  sujet_cle: string;
  source: string;
  mesure: string;
  coefficients: number[];
  annees_observees: number;
  semaines_observees: number;
  semaine_pic: number;
  coefficient_pic: number;
  confiance: 'faible' | 'moyenne' | 'forte';
  sources_examinees: string[];
};

export const ORDRE_SOURCES_SAISON: { source: string; mesure: string }[] = [
  { source: 'gsc', mesure: 'impressions' },
  { source: 'trends_api', mesure: 'interet_relatif' },
  { source: 'trends_manuel', mesure: 'interet_relatif' },
  { source: 'wikipedia_vues', mesure: 'pages_vues' },
];

const JOUR = 86_400_000;
const t = (jour: string) => Date.parse(jour + 'T00:00:00Z');
const arr = (x: number, n = 3) => Math.round(x * 10 ** n) / 10 ** n;

/** Semaine ISO 8601 (1 à 53) ; la 53e est rangée avec la 52e. */
export function semaineIso(jour: string): number {
  const d = new Date(t(jour));
  const js = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - js);
  const debutAnnee = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.min(52, Math.ceil(((d.getTime() - debutAnnee) / JOUR + 1) / 7));
}

/** Lundi de la semaine qui contient `jour`. */
export const lundiDe = (jour: string) => {
  const js = new Date(t(jour)).getUTCDay() || 7;
  return ajouterJoursIso(jour, 1 - js);
};

/**
 * Semaine ISO (son lundi) d'un point hebdomadaire : celle qui contient le
 * milieu de la période. Google Trends date ses semaines du dimanche ; sans
 * ce recalage, aucun point Trends ne tombait sur un lundi et la source ne
 * donnait jamais de profil (contre-revue Growth du 7/12).
 */
export const lundiDuPoint = (periodeDebut: string) => lundiDe(ajouterJoursIso(periodeDebut, 3));

/** Profil d'une série ; null si elle ne couvre pas 52 semaines. */
export function profilSerie(serie: SerieSource, lundiRef: string): Omit<ProfilSaisonnier, 'sujet_cle' | 'sources_examinees'> | null {
  if (!serie.points.length) return null;
  const valeurs = new Map<string, number>();
  for (const p of serie.points) {
    const lundi = lundiDuPoint(p.periode_debut);
    valeurs.set(lundi, (valeurs.get(lundi) || 0) + Math.max(0, Number(p.valeur) || 0));
  }
  const premiere = Array.from(valeurs.keys()).sort()[0];
  const sommes = new Array(52).fill(0);
  const comptes = new Array(52).fill(0);
  let blocs = 0;
  for (let b = 0; ; b++) {
    const fin = ajouterJoursIso(lundiRef, -7 * 52 * b);
    const debut = ajouterJoursIso(fin, -7 * 51);
    if (debut < premiere) break;
    const semaines = Array.from({ length: 52 }, (_, k) => ajouterJoursIso(debut, 7 * k));
    const v = semaines.map(s => valeurs.get(s) || 0);
    const moyenne = v.reduce((a, x) => a + x, 0) / 52;
    if (moyenne <= 0) continue;
    blocs++;
    semaines.forEach((s, k) => { const w = semaineIso(s) - 1; sommes[w] += v[k] / moyenne; comptes[w]++; });
  }
  if (!blocs) return null;
  const brut = sommes.map((s, w) => (comptes[w] ? s / comptes[w] : 1));
  // Lissage pondéré 1/4, 1/2, 1/4 : un pic isolé reste centré sur sa semaine.
  const lisse = brut.map((_, w) => 0.25 * brut[(w + 51) % 52] + 0.5 * brut[w] + 0.25 * brut[(w + 1) % 52]);
  const moy = lisse.reduce((a, x) => a + x, 0) / 52 || 1;
  const coefficients = lisse.map(x => arr(x / moy));
  let pic = 0;
  coefficients.forEach((c, w) => { if (c > coefficients[pic]) pic = w; });
  // Semaines couvertes, de la première semaine connue à la semaine de référence.
  // Une semaine absente vaut 0 (Search Console n'écrit pas les semaines sans
  // impression) : compter les seuls points donnait moins de 52 pour une série
  // clairsemée, et la contrainte de 116 faisait échouer toute la détection.
  const semainesCouvertes = Math.floor((t(lundiRef) - t(premiere)) / (7 * JOUR)) + 1;
  return {
    source: serie.source, mesure: serie.mesure, coefficients, annees_observees: blocs, semaines_observees: semainesCouvertes,
    semaine_pic: pic + 1, coefficient_pic: coefficients[pic],
    confiance: blocs >= 3 ? 'forte' : blocs === 2 ? 'moyenne' : 'faible',
  };
}

/** Meilleur profil d'un sujet parmi ses séries. */
export function profilSujet(sujet_cle: string, series: SerieSource[], lundiRef: string): ProfilSaisonnier | null {
  const rang = (s: string, m: string) => {
    const i = ORDRE_SOURCES_SAISON.findIndex(o => o.source === s && o.mesure === m);
    return i < 0 ? 99 : i;
  };
  const candidats = series
    .filter(s => rang(s.source, s.mesure) < 99)
    .map(s => profilSerie(s, lundiRef))
    .filter((p): p is NonNullable<typeof p> => !!p)
    .sort((a, b) => b.annees_observees - a.annees_observees || rang(a.source, a.mesure) - rang(b.source, b.mesure));
  if (!candidats.length) return null;
  return { sujet_cle, ...candidats[0], sources_examinees: Array.from(new Set(series.map(s => s.source))).sort() };
}

/* ─── D3 ──────────────────────────────────────────────────────────── */

export type ReglagesSaison = { delaiTourneeJours: number; coefficientPic: number; maxSaisons: number };
export const REGLAGES_SAISON_DEFAUT: ReglagesSaison = { delaiTourneeJours: 21, coefficientPic: 1.5, maxSaisons: 10 };

export function reglagesSaison(r: Record<string, any>): ReglagesSaison {
  const n = (k: string, d: number, min: number, max: number) => {
    const v = Number(r[k]);
    return Number.isFinite(v) && v >= min && v <= max ? v : d;
  };
  return {
    delaiTourneeJours: n('mie.delai_tournee_jours', REGLAGES_SAISON_DEFAUT.delaiTourneeJours, 0, 120),
    coefficientPic: n('mie.saison_coefficient_pic', REGLAGES_SAISON_DEFAUT.coefficientPic, 1.1, 10),
    maxSaisons: n('mie.max_saisons', REGLAGES_SAISON_DEFAUT.maxSaisons, 1, 50),
  };
}

export type EntreeSaisons = {
  /** Jour de la détection (AAAA-MM-JJ, Paris). */
  jour: string;
  evenements: EvenementCalendrier[];
  profils: Map<string, ProfilSaisonnier>;
  resolutions: Map<string, Resolution>;
  reglages: ReglagesSaison;
  verifieLe: string;
};

const FORMAT = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', timeZone: 'UTC' });
export const dateFr = (jour: string) => FORMAT.format(new Date(t(jour)));

/** Coefficient du profil pour la semaine qui contient `jour`. */
const coefficientLe = (p: ProfilSaisonnier, jour: string) => p.coefficients[semaineIso(jour) - 1];

function confianceDe(profils: ProfilSaisonnier[]): { valeur: number; libelle: 'faible' | 'moyenne' | 'forte' } {
  if (profils.some(p => p.confiance === 'forte')) return { valeur: 0.8, libelle: 'forte' };
  if (profils.some(p => p.confiance === 'moyenne')) return { valeur: 0.6, libelle: 'moyenne' };
  return { valeur: 0.4, libelle: 'faible' };
}

function niveauDemande(coef: number | null): 'fort' | 'moyen' | 'faible' | 'inconnu' {
  if (coef === null) return 'inconnu';
  return coef >= 2 ? 'fort' : coef >= 1.5 ? 'moyen' : 'faible';
}

function opportunite(e: EntreeSaisons, d: {
  cle: string; sujet_cle: string | null; libelle: string; subject_type: 'event' | 'query' | 'product'; subject_ref: string;
  date_debut: string; date_pic: string; lead_days: number; code: string | null; year: number | null;
  sujets: string[]; angles: string[]; origine: 'calendrier' | 'profil';
}): NouvelleOpportunite & { type: 'mie.saison' } {
  const r = e.reglages;
  const dateLimiteStock = ajouterJoursIso(d.date_debut, -3);
  const derniereTournee = ajouterJoursIso(dateLimiteStock, -r.delaiTourneeJours);
  const preparation = ajouterJoursIso(d.date_debut, -d.lead_days);
  const profils = d.sujets.map(s => e.profils.get(s)).filter((p): p is ProfilSaisonnier => !!p);
  const coefs = profils.map(p => coefficientLe(p, d.date_pic));
  const coefPic = coefs.length ? Math.max(...coefs) : null;
  const conf = confianceDe(profils);
  const sources = Array.from(new Set([...(d.origine === 'calendrier' ? ['calendrier'] : []), ...profils.map(p => p.source)])).sort();
  const sujets = d.sujets.map(s => {
    const res = e.resolutions.get(s);
    const p = e.profils.get(s);
    return {
      cle: s, catalogue: res?.catalog_match ?? 'inconnu', produit: res?.produit_nom ?? null, product_id: res?.product_id ?? null,
      profil: p ? { source: p.source, coefficient_a_la_fete: arr(coefficientLe(p, d.date_pic), 2), semaine_pic: p.semaine_pic, confiance: p.confiance, annees: p.annees_observees } : null,
    };
  });
  const enStock = sujets.filter(s => s.catalogue === 'oui').length;
  const aReappro = sujets.filter(s => s.catalogue === 'masque' || s.catalogue === 'epuise').map(s => s.produit || s.cle);
  const tourneePassee = derniereTournee < e.jour;
  const action = [
    `Préparer « ${d.libelle} » (le ${dateFr(d.date_pic)}) :`,
    tourneePassee
      ? `la dernière tournée utile (${dateFr(derniereTournee)}) est passée, vendre le stock en place`
      : `stock en boutique avant le ${dateFr(dateLimiteStock)}, donc achats à la tournée du ${dateFr(derniereTournee)} au plus tard`,
    aReappro.length ? `; à réapprovisionner : ${aReappro.slice(0, 5).join(', ')}` : '',
    `; contenu et mise en avant à partir du ${dateFr(preparation > e.jour ? preparation : e.jour)}.`,
  ].join(' ').replace(' ;', ';');
  return {
    engine: 'MIE',
    type: 'mie.saison',
    subject_type: d.subject_type,
    subject_ref: d.subject_ref,
    dedupe_key: `mie:${d.cle}`,
    title: d.origine === 'calendrier' ? `Saison : ${d.libelle}, le ${dateFr(d.date_pic)}` : `Pic saisonnier attendu : « ${d.libelle} » vers le ${dateFr(d.date_pic)}`,
    signals: {
      sujet: d.libelle,
      cle: d.cle,
      ...(d.sujet_cle ? { sujet_cle: d.sujet_cle } : {}),
      sources,
      detecteurs: ['D3'],
      intention: 'culturel',
      demande: { niveau: niveauDemande(coefPic), coefficient_au_pic: coefPic === null ? null : arr(coefPic, 2) },
      evolution: null,
      concurrence: null,
      saisonnalite: { origine: d.origine, profils: profils.length },
      saison: {
        code: d.code, annee: d.year, date_debut: d.date_debut, date_pic: d.date_pic, lead_days: d.lead_days,
        date_preparation: preparation, date_limite_stock: dateLimiteStock, derniere_tournee: derniereTournee,
        delai_tournee_jours: r.delaiTourneeJours, sujets, angles: d.angles, produits_au_catalogue: enStock,
      },
      confiance: conf.libelle,
      rentabilite: { marge_unitaire_eur: null, origine_marge: 'inconnue', unites_90j: 0, valeur_90j_eur: 0, hypotheses: 'Non estimée : brief saisonnier, la valeur dépend des produits retenus.' },
      catalogue: { correspondance: d.sujet_cle ? e.resolutions.get(d.sujet_cle)?.catalog_match ?? 'inconnu' : null, product_id: d.sujet_cle ? e.resolutions.get(d.sujet_cle)?.product_id ?? null : null },
      action_recommandee: action,
      verifie_le: e.verifieLe,
      periode: { jusqu_au: e.jour },
    },
    value_90d_eur: 0,
    cost_eur: 0,
    confidence: conf.valeur,
    data_quality: profils.length ? 0.7 : 0.5,
    risk: 'R1',
    expires_at: new Date(t(d.date_pic) + JOUR).toISOString(),
  };
}

export function detecterSaisons(e: EntreeSaisons): (NouvelleOpportunite & { type: 'mie.saison' })[] {
  const r = e.reglages;
  const sorties: { o: NouvelleOpportunite & { type: 'mie.saison' }; pic: string }[] = [];
  const couverts = new Set<string>();

  for (const ev of e.evenements) {
    if (ev.date_pic < e.jour) continue;
    const ouverture = ajouterJoursIso(ev.date_debut, -ev.lead_days - r.delaiTourneeJours);
    if (e.jour < ouverture) continue;
    ev.sujets.forEach(s => couverts.add(s));
    const cle = `saison ${ev.code.replace(/_/g, ' ')} ${ev.year}`;
    sorties.push({
      pic: ev.date_pic,
      o: opportunite(e, {
        cle, sujet_cle: null, libelle: ev.name_fr, subject_type: 'event', subject_ref: `${ev.code}:${ev.year}`,
        date_debut: ev.date_debut, date_pic: ev.date_pic, lead_days: ev.lead_days, code: ev.code, year: ev.year,
        sujets: ev.sujets, angles: ev.content_angles, origine: 'calendrier',
      }),
    });
  }

  // Pics annoncés par un profil, hors des sujets déjà portés par un événement.
  // Plancher : date de début de vente la plus proche si l'on achète à une
  // tournée lancée aujourd'hui (stock en boutique 3 jours avant). La fenêtre
  // part du premier lundi qui suit, et la montée ne remonte jamais avant :
  // sinon la dernière tournée tombait dans le passé et l'action disait
  // « vendre le stock en place » pour un pic encore atteignable.
  const plancher = ajouterJoursIso(e.jour, r.delaiTourneeJours + 3);
  const premierLundi = lundiDe(ajouterJoursIso(plancher, 6));
  for (const p of Array.from(e.profils.values())) {
    if (couverts.has(p.sujet_cle)) continue;
    const res = e.resolutions.get(p.sujet_cle);
    if (!res || res.catalog_match === 'exclu' || res.catalog_match === 'inconnu') continue;
    let meilleur: { lundi: string; c: number } | null = null;
    for (let k = 0; k < 6; k++) {
      const lundi = ajouterJoursIso(premierLundi, 7 * k);
      const c = coefficientLe(p, lundi);
      if (c >= r.coefficientPic && (!meilleur || c > meilleur.c)) meilleur = { lundi, c };
    }
    if (!meilleur) continue;
    // Montée : la première des semaines précédentes au-dessus de 1, au plus 4 semaines avant le pic.
    let debut = meilleur.lundi;
    for (let k = 1; k <= 4; k++) {
      const l = ajouterJoursIso(meilleur.lundi, -7 * k);
      if (l < plancher || coefficientLe(p, l) < 1) break;
      debut = l;
    }
    sorties.push({
      pic: meilleur.lundi,
      o: opportunite(e, {
        cle: `saison ${p.sujet_cle}`, sujet_cle: p.sujet_cle, libelle: res.produit_nom || p.sujet_cle,
        subject_type: res.product_id ? 'product' : 'query', subject_ref: res.product_id || p.sujet_cle,
        date_debut: debut, date_pic: meilleur.lundi, lead_days: 14, code: null, year: null,
        sujets: [p.sujet_cle], angles: [], origine: 'profil',
      }),
    });
  }

  return sorties.sort((a, b) => a.pic.localeCompare(b.pic)).slice(0, r.maxSaisons).map(x => x.o);
}
