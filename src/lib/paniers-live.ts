/* ═══════════════════════════════════════════════════════════════
   PANIERS LIVE — règles de l'écran /admin/paniers-live

   L'ancien écran « Paniers en cours » (c08fe6a, en service du 12/11 au
   6/12) restauré à l'identique pour la présentation, alimenté par les
   seules sources qu'une base juridique permet de montrer panier par
   panier (PANIERS_LIVE_BASE_JURIDIQUE.md) :
   - paniers des visiteurs qui ont donné leur accord (paniers_operationnels,
     base « accord », 7 jours) : contenu, heures, ajouts et retraits ;
   - paniers arrivés à « Payer » (commandes web) : tout visiteur, accord ou
     non, car la commande est une donnée contractuelle. Numéro de commande
     seulement : ni nom, ni e-mail, ni adresse.
   Les autres visiteurs ne sont vus qu'en compteurs anonymes (mesure P1).

   Outil de consultation interne : rien de ce qui est calculé ici n'est
   écrit nulle part, ni transmis à un moteur, une IA ou une relance.
   ═══════════════════════════════════════════════════════════════ */

export type Article = { id: string; qty: number; name: string; price: number; photo: string | null };
export type Mouvement = { t: string; nom: string | null; d: number };
export type Commande = { order_number: string; status: string; total: number };
export type PanierLive = {
  ref: string;
  /** Ce que l'écran affiche après « Visiteur », comme l'ancien écran : 6 caractères
   *  de l'identifiant aléatoire du panier, ou, pour une commande, une empreinte
   *  de son numéro (jamais le numéro lui-même tant qu'elle n'est pas payée). */
  visiteur: string;
  source: 'accord' | 'commande';
  items: Article[];
  nb: number;
  total: number;
  created_at: string;
  updated_at: string;
  /** Voie sous accord : « ouvert » ou « paiement » (clic sur Payer). */
  statut: 'ouvert' | 'paiement' | null;
  lang: string | null;
  mouvements: Mouvement[] | null;
  commande: Commande | null;
};
export type Ton = 'green' | 'amber' | 'blue' | 'gray' | 'red';

export const PAYE = ['paid', 'confirmed', 'preparing', 'partial', 'shipped', 'delivered'];

/** Colonnes de commande lues par l'écran : aucune donnée d'identité du
 *  client (ni nom, ni e-mail, ni téléphone, ni adresse). `notes` ne sert
 *  qu'à reconnaître la caisse et n'est jamais renvoyé. */
export const COLONNES_COMMANDE =
  'order_number, status, total, currency, total_eur, lines, lang, created_at, notes, is_test, exclude_from_stats, conversion_attempt_id, snipcart_token';
const MIN = 60_000;

/** Marqueur des ventes de caisse (règle de Conversion, canalHistorique). */
const CAISSE = /^\[CAISSE\] (QR code|Carte sans contact \(Tap to Pay\))( · |$)/;

const nombre = (v: unknown) => Number(v) || 0;
const arrondi = (n: number) => Math.round(n * 100) / 100;

/** État affiché sur la pastille : libellés et seuils de l'ancien écran
 *  (c08fe6a), à l'identique (consigne du titulaire du 7/12, 14 h 38) :
 *  actif maintenant (5 min), actif récemment (1 h), puis inactif. Seul
 *  ajout : « Remboursé », que l'ancien écran affichait à tort comme
 *  « Paiement abandonné ». */
export function etat(p: PanierLive, maintenant: number): { label: string; tone: Ton; vivant: boolean } {
  const min = (maintenant - Date.parse(p.updated_at)) / MIN;
  if (p.commande) {
    const s = p.commande.status;
    if (PAYE.includes(s)) return { label: `Payé · ${p.commande.order_number}`, tone: 'green', vivant: false };
    if (s === 'pending') return { label: 'Au paiement', tone: 'blue', vivant: min < 30 };
    if (s === 'refunded') return { label: `Remboursé · ${p.commande.order_number}`, tone: 'gray', vivant: false };
    return { label: 'Paiement abandonné', tone: 'red', vivant: false };
  }
  if (p.statut === 'paiement') {
    return min < 60 ? { label: 'Au paiement', tone: 'blue', vivant: min < 30 } : { label: 'Paiement abandonné', tone: 'red', vivant: false };
  }
  if (min < 5) return { label: 'Actif maintenant', tone: 'green', vivant: true };
  if (min < 60) return { label: 'Actif récemment', tone: 'amber', vivant: false };
  return { label: 'Inactif', tone: 'gray', vivant: false };
}

/** Empreinte courte et stable d'un numéro de commande (FNV-1a 32 bits), pour
 *  l'afficher comme l'ancien écran affichait un fragment d'identifiant.
 *  Ce n'est pas une protection : le numéro reste dans Commandes. Elle évite
 *  seulement d'afficher ici le numéro d'un paiement non terminé. */
export function empreinte(texte: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < texte.length; i++) {
    h ^= texte.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  // Brassage final (murmur3) : deux numéros qui se suivent ne donnent pas deux empreintes voisines.
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}

/** Ajouts et retraits d'un panier sous accord, en une ligne (info-bulle de l'écran). */
export function resumeMouvements(mouvements: Mouvement[] | null, heure: (iso: string) => string): string {
  const m = (mouvements || []).slice(-12);
  if (!m.length) return '';
  return 'Ajouts et retraits : ' + m.map(x => `${heure(x.t)} ${x.d > 0 ? `+${x.d}` : `−${-x.d}`} ${x.nom || 'produit'}`).join(', ');
}

export type Fiche = { nom: string | null; photo: string | null };

/** Panier sous accord (ligne de paniers_operationnels). Prix relus au
 *  catalogue à chaque envoi par la vitrine : jamais repris du navigateur. */
export function depuisOperationnel(o: any, fiche: (id: string) => Fiche): PanierLive {
  const items: Article[] = Object.entries(o?.lignes || {}).map(([id, l]: [string, any]) => {
    const f = fiche(id);
    return { id, qty: nombre(l?.q), name: f.nom || 'Produit retiré du catalogue', price: nombre(l?.p), photo: f.photo };
  }).filter(a => a.qty > 0).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  return {
    ref: String(o?.panier_id ?? '').slice(0, 6),
    visiteur: String(o?.panier_id ?? '').slice(0, 6),
    source: 'accord',
    items,
    nb: nombre(o?.nb),
    total: nombre(o?.valeur),
    created_at: o?.cree_le,
    updated_at: o?.modifie_le,
    statut: o?.statut === 'paiement' ? 'paiement' : 'ouvert',
    lang: null,
    mouvements: (Array.isArray(o?.mouvements) ? o.mouvements : [])
      .map((m: any) => ({ t: String(m?.t ?? ''), nom: fiche(String(m?.p ?? '')).nom, d: nombre(m?.d) }))
      .filter((m: Mouvement) => m.t && m.d !== 0),
    commande: null,
  };
}

/** Lignes d'une commande : tableau jsonb, ou texte JSON (caisse, saisie
 *  manuelle et reprise sans brouillon les enregistrent ainsi). */
function lignesCommande(v: unknown): any[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') {
    try { const x = JSON.parse(v); return Array.isArray(x) ? x : []; } catch { return []; }
  }
  return [];
}

/** Commande web, c'est-à-dire un passage par « Payer » sur la boutique :
 *  - la vitrine envoie toujours sa langue à /api/checkout et le brouillon
 *    la garde ; une commande saisie à la main n'en a pas (contre-audit
 *    Conversion du 7/12 : en production, ni tentative ni jeton Snipcart
 *    ne sont écrits, la langue est le seul repère) ;
 *  - ou, pour les anciennes, tentative Conversion ou jeton Snipcart.
 *  Hors caisse (marqueur, même avec une langue), hors essais, hors
 *  brouillons annulés. Sinon null. */
export function depuisCommande(o: any): PanierLive | null {
  if (!o || o.is_test === true || o.exclude_from_stats === true || o.status === 'cancelled') return null;
  const web = o.conversion_attempt_id != null || o.snipcart_token != null || ['fr', 'en', 'sv'].includes(o.lang);
  if (!web || CAISSE.test(String(o.notes || ''))) return null;
  const lignes = lignesCommande(o.lines);
  const items: Article[] = lignes.map((l: any, i: number) => ({
    id: String(l?.product_id ?? l?.id ?? l?.name ?? `l${i}`),
    qty: Math.max(0, Math.trunc(nombre(l?.qty ?? l?.quantity))),
    name: String(l?.name ?? 'Article'),
    price: nombre(l?.price),
    photo: typeof l?.image_url === 'string' ? l.image_url : typeof l?.photo === 'string' ? l.photo : null,
  })).filter((a: Article) => a.qty > 0);
  const total = o.currency && o.currency !== 'EUR' && o.total_eur != null ? nombre(o.total_eur) : nombre(o.total);
  return {
    ref: String(o.order_number || ''),
    visiteur: empreinte('paniers-live|' + String(o.order_number || '')),
    source: 'commande',
    items,
    nb: items.reduce((s, a) => s + a.qty, 0),
    total: arrondi(total),
    created_at: o.created_at,
    updated_at: o.created_at,
    statut: null,
    lang: ['fr', 'en', 'sv'].includes(o.lang) ? o.lang : null,
    mouvements: null,
    commande: { order_number: String(o.order_number || ''), status: String(o.status || ''), total: arrondi(total) },
  };
}

/** Les quatre chiffres du haut, comme l'ancien écran. Un panier sous accord
 *  arrivé à « Payer » a aussi sa commande : on ne le compte qu'une fois. */
export function chiffres(paniers: PanierLive[], maintenant: number) {
  const actifs = paniers.filter(p => !p.commande && p.statut === 'ouvert' && maintenant - Date.parse(p.updated_at) < 15 * MIN);
  const paiement = paniers.filter(p => p.commande);
  const payes = paiement.filter(p => PAYE.includes(p.commande!.status));
  const enJeu = paniers
    .filter(p => (p.commande ? !PAYE.includes(p.commande.status) && p.commande.status !== 'refunded' : p.statut === 'ouvert'))
    .reduce((s, p) => s + p.total, 0);
  return { actifs: actifs.length, total: paniers.length, paiement: paiement.length, payes: payes.length, enJeu: arrondi(enJeu) };
}

/** Empreinte d'un panier : articles payants (les cadeaux à 0 € sont ajoutés
 *  à la commande, pas au panier) et quantités, triés. Aucune identité. */
export function signature(p: PanierLive): string {
  // Quantités additionnées par produit : deux variantes d'un même produit = une ligne du panier.
  const q: Record<string, number> = {};
  for (const a of p.items) if (a.price > 0) q[a.id] = (q[a.id] || 0) + a.qty;
  return Object.entries(q).map(([id, n]) => `${id}:${n}`).sort().join('|');
}

const TROIS_HEURES = 180 * MIN;

/** Assemble ce que l'écran montre (contre-audit Conversion du 7/12) :
 *  - un panier sous accord au paiement est remplacé par sa commande ;
 *  - un panier sous accord encore « ouvert » disparaît aussi si une commande
 *    au même contenu a été créée dans les 3 h qui suivent son dernier
 *    mouvement (la vitrine n'a pas pu le passer « au paiement », ou le
 *    visiteur est revenu payer plus tard) : jamais le détail sous accord à
 *    côté d'une commande ;
 *  - un brouillon non payé suivi, dans les 3 h, d'une autre commande au
 *    même contenu est un double clic sur « Payer » (sans tentative, chaque
 *    clic crée un brouillon) : on ne garde que le dernier.
 *  Deux clients au panier identique dans les 3 h ne comptent alors qu'une
 *  fois : sous-compte rare, accepté. */
export function assembler(accord: PanierLive[], commandes: PanierLive[]): PanierLive[] {
  const empreintes = commandes.map(c => ({ c, s: signature(c), t: Date.parse(c.created_at) }));
  const cmd = empreintes.filter(({ c, s, t }) => {
    if (PAYE.includes(c.commande!.status) || c.commande!.status === 'refunded' || !s) return true;
    return !empreintes.some(x => x.c !== c && x.s === s && x.t > t && x.t - t <= TROIS_HEURES);
  }).map(x => x.c);
  const acc = accord.filter(p => {
    if (p.statut === 'paiement') return false;
    const s = signature(p);
    const t = Date.parse(p.updated_at);
    return !s || !empreintes.some(x => x.s === s && x.t >= t && x.t - t <= TROIS_HEURES);
  });
  return trier([...acc, ...cmd]);
}

/** Compteurs anonymes de la mesure P1 (tous les visiteurs, sans détail).
 *  Voie ouverte : on retire les paniers de la voie opérationnelle vus depuis
 *  moins de 35 min (ouverts ou au paiement), déjà montrés en détail.
 *  Portée de ce qui reste :
 *  - voie fermée : tous les visiteurs ;
 *  - « accord » : les visiteurs sans accord ;
 *  - « tous » : seulement l'écart entre la mesure et le détail (page encore
 *    en cache, décalage de comptage) ; un visiteur qui s'oppose n'est ni
 *    compté ni vu en détail. */
export function anonymes(
  resume: { actifs?: unknown; en_sommeil?: unknown } | null,
  accordBrut: Array<{ statut?: string | null; modifie_le?: string | null }>,
  mode: 'off' | 'accord' | 'tous',
  maintenant: number,
): { ouverts: number; en_sommeil: number; portee: 'visiteurs' | 'sans_accord' | 'hors_detail' } | null {
  if (!resume) return null;
  const actifs = Number(resume.actifs) || 0;
  const recents = mode === 'off' ? 0 : accordBrut.filter(o =>
    (o.statut === 'ouvert' || o.statut === 'paiement') && maintenant - Date.parse(String(o.modifie_le)) < 35 * MIN).length;
  return {
    ouverts: Math.max(0, actifs - recents),
    en_sommeil: Number(resume.en_sommeil) || 0,
    portee: mode === 'off' ? 'visiteurs' : mode === 'tous' ? 'hors_detail' : 'sans_accord',
  };
}

/** Plus récent en tête, comme avant. */
export function trier(paniers: PanierLive[]): PanierLive[] {
  return [...paniers].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
}
