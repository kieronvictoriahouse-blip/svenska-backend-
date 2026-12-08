/* ═══════════════════════════════════════════════════════════════
   PANIERS EN COURS — règles de l'écran /admin/paniers-en-cours
   (fiche du titulaire du 8/12/2026). Jamais transmis aux assistants IA :
   aucun outil MCP ne lit ces paniers (décision écrite du titulaire du
   8/12 au soir, test tests/mcp/conversion.test.mjs).

   Chaque panier de la voie opérationnelle (paniers_operationnels), un par
   un, sans rien qui désigne une personne ou suive un visiteur :
   - un libellé « Panier n° 7 du 08/12 » : rang de création du jour (jour
     de Paris) parmi les paniers encore gardés, calculé à la lecture.
     Jamais l'identifiant du panier ni la valeur gardée par le navigateur :
     ils ne sont même pas lus (COLONNES_LUES) ;
   - articles (nom, quantité, prix unitaire, total de ligne), total et
     nombre d'articles ;
   - heures de création et de dernière activité arrondies à la minute ;
   - étape : ouvert, en sommeil (même définition que « Statistiques
     paniers » : 30 min sans changement), paiement commencé, vidé,
     converti. « Converti » vient de l'état du panier seul (la vitrine
     signale le paiement) : aucun numéro de commande, aucun lien ;
   - produits retirés et quantités retirées, sans heure.
   Sortie par liste blanche : toute autre donnée de la ligne (base de
   consentement, numéro d'envoi, heures à la seconde) reste en base.
   Lecture seule : rien n'est écrit, rien n'est exporté, aucune IA.
   ═══════════════════════════════════════════════════════════════ */

export const SOMMEIL_MIN = 30;
export const ETAPES = ['ouvert', 'sommeil', 'paiement', 'vide', 'converti'] as const;
export type Etape = typeof ETAPES[number];
export const PERIODES = ['aujourdhui', '7j'] as const;
export type Periode = typeof PERIODES[number];
export const LIMITE_ECRAN = 500;

/** Colonnes lues en base : jamais panier_id, base, seq ni paiement_le. */
export const COLONNES_LUES = 'lignes, nb, valeur, statut, mouvements, cree_le, modifie_le';

export type ArticleEnCours = { nom: string; quantite: number; prix_unitaire: number; total_ligne: number; photo: string | null };
export type RetraitEnCours = { nom: string; quantite: number };
export type PanierEnCours = {
  libelle: string;
  jour: string;
  numero: number;
  etape: Etape;
  cree_le: string;
  derniere_activite: string;
  nb_articles: number;
  total: number;
  articles: ArticleEnCours[];
  retires: RetraitEnCours[];
};
export type Fiche = { nom: string | null; photo: string | null };
export type VuePaniers = {
  badge: { actifs: number; valeur: number };
  compteurs: Record<Etape, number>;
  total: number;
  paniers: PanierEnCours[];
};

/* Bases de consentement que le serveur accepte (PANIERS_OP_MODE) : même règle
   que POST /api/paniers/live, /api/admin/paniers-live et l'entretien quotidien.
   Absent = voie fermée ; « accord » = visiteurs qui ont donné leur accord ;
   « tous » = aussi les visiteurs sans accord, sauf opposition. */
export function basesOperationnelles(mode: unknown = process.env.PANIERS_OP_MODE): string[] {
  const m = String(mode || '').trim().toLowerCase();
  return m === 'tous' ? ['accord', 'sans_accord'] : m === 'accord' ? ['accord'] : [];
}

const MIN = 60_000;
const nombre = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const arrondi2 = (n: number) => Math.round(n * 100) / 100;
const instant = (v: unknown) => Date.parse(String(v ?? ''));
const parNom = (a: { nom: string }, b: { nom: string }) => a.nom.localeCompare(b.nom, 'fr');
const SANS_NOM = 'Produit retiré du catalogue';

/** Heure arrondie à la minute inférieure (ISO), ou null si illisible. */
export function aLaMinute(v: unknown): string | null {
  const t = typeof v === 'number' ? v : instant(v);
  return Number.isFinite(t) ? new Date(Math.floor(t / MIN) * MIN).toISOString() : null;
}

/** Jour de Paris (AAAA-MM-JJ) d'un instant. */
export function jourParis(t: number): string {
  return new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
}

export function libelle(numero: number, jour: string): string {
  const [, mois, j] = jour.split('-');
  return `Panier n° ${numero} du ${j}/${mois}`;
}

export function etapeDe(statut: unknown, modifieLe: unknown, maintenant: number): Etape {
  if (statut === 'converti') return 'converti';
  if (statut === 'vide') return 'vide';
  if (statut === 'paiement') return 'paiement';
  const t = instant(modifieLe);
  return Number.isFinite(t) && (maintenant - t) / MIN < SOMMEIL_MIN ? 'ouvert' : 'sommeil';
}

type Numerote = { ligne: any; jour: string; numero: number; cree: number; activite: number };

/** Rang de création du jour (jour de Paris), parmi les paniers encore gardés.
 *  Une ligne sans heure de création lisible est écartée. */
export function numeroter(lignes: any[]): Numerote[] {
  const tri = (Array.isArray(lignes) ? lignes : [])
    .map(ligne => ({ ligne, cree: instant(ligne?.cree_le), activite: instant(ligne?.modifie_le) }))
    .filter(x => Number.isFinite(x.cree) && Number.isFinite(x.activite))
    .sort((a, b) => a.cree - b.cree || a.activite - b.activite);
  const rangs = new Map<string, number>();
  return tri.map(x => {
    const jour = jourParis(x.cree);
    const numero = (rangs.get(jour) || 0) + 1;
    rangs.set(jour, numero);
    return { ...x, jour, numero };
  });
}

/** Une ligne de paniers_operationnels, réduite à ce que l'écran a le droit de montrer. */
export function versPanier(x: Numerote, fiche: (id: string) => Fiche, maintenant: number): PanierEnCours {
  const o = x.ligne || {};
  const lignes = o.lignes && typeof o.lignes === 'object' && !Array.isArray(o.lignes) ? o.lignes : {};
  const articles: ArticleEnCours[] = Object.entries(lignes).map(([id, l]: [string, any]) => {
    const f = fiche(id);
    const quantite = Math.max(0, Math.trunc(nombre(l?.q)));
    const prix = arrondi2(Math.max(0, nombre(l?.p)));
    return { nom: f.nom || SANS_NOM, quantite, prix_unitaire: prix, total_ligne: arrondi2(quantite * prix), photo: f.photo };
  }).filter(a => a.quantite > 0).sort(parNom);
  const retraits = new Map<string, number>();
  for (const m of Array.isArray(o.mouvements) ? o.mouvements : []) {
    const d = Math.trunc(nombre(m?.d));
    const id = String(m?.p ?? '');
    if (d < 0 && id) retraits.set(id, (retraits.get(id) || 0) - d);
  }
  const retires: RetraitEnCours[] = Array.from(retraits, ([id, quantite]) => ({ nom: fiche(id).nom || SANS_NOM, quantite })).sort(parNom);
  return {
    libelle: libelle(x.numero, x.jour),
    jour: x.jour,
    numero: x.numero,
    etape: etapeDe(o.statut, o.modifie_le, maintenant),
    cree_le: aLaMinute(x.cree)!,
    derniere_activite: aLaMinute(x.activite)!,
    nb_articles: Math.max(0, Math.trunc(nombre(o.nb))),
    total: arrondi2(Math.max(0, nombre(o.valeur))),
    articles,
    retires,
  };
}

/** Identifiants de produits cités par les lignes (contenu et retraits), pour lire leurs noms. */
export function produitsCites(lignes: any[]): string[] {
  const ids = new Set<string>();
  const ajouter = (v: unknown) => { const id = String(v ?? ''); if (/^[0-9a-f-]{36}$/i.test(id)) ids.add(id); };
  for (const o of Array.isArray(lignes) ? lignes : []) {
    if (o?.lignes && typeof o.lignes === 'object') Object.keys(o.lignes).forEach(ajouter);
    for (const m of Array.isArray(o?.mouvements) ? o.mouvements : []) ajouter(m?.p);
  }
  return Array.from(ids);
}

/** Vue de l'écran : badge « actifs maintenant » (ouverts ou au paiement, activité de
 *  moins de 30 min) et leur valeur, compteurs par étape sur la période, paniers de la
 *  période filtrés par étape, du plus récemment actif au plus ancien. */
export function construire(lignes: any[], fiche: (id: string) => Fiche, maintenant: number,
  periode: Periode, etape: Etape | 'tous', limite: number = LIMITE_ECRAN): VuePaniers {
  const tous = numeroter(lignes).map(x => ({ x, p: versPanier(x, fiche, maintenant) }));
  const actifs = tous.filter(({ x, p }) => (p.etape === 'ouvert' || p.etape === 'paiement') && maintenant - x.activite < SOMMEIL_MIN * MIN);
  const aujourdhui = jourParis(maintenant);
  const dansPeriode = tous.filter(({ x }) => periode === 'aujourdhui'
    ? jourParis(x.activite) === aujourdhui
    : x.activite >= maintenant - 7 * 24 * 3600_000);
  const compteurs = Object.fromEntries(ETAPES.map(e => [e, dansPeriode.filter(({ p }) => p.etape === e).length])) as Record<Etape, number>;
  const retenus = (etape === 'tous' ? dansPeriode : dansPeriode.filter(({ p }) => p.etape === etape))
    .sort((a, b) => b.x.activite - a.x.activite || b.x.cree - a.x.cree);
  const borne = Math.max(1, Math.min(LIMITE_ECRAN, Math.trunc(limite) || LIMITE_ECRAN));
  return {
    badge: { actifs: actifs.length, valeur: arrondi2(actifs.reduce((s, { p }) => s + p.total, 0)) },
    compteurs,
    total: retenus.length,
    paniers: retenus.slice(0, borne).map(({ p }) => p),
  };
}
