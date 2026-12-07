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

/** État affiché sur la pastille. Mêmes seuils que l'ancien écran pour
 *  « actif maintenant » (5 min) et « actif récemment » (1 h). */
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
  if (min < 24 * 60) return { label: 'En sommeil', tone: 'gray', vivant: false };
  return { label: 'Abandonné', tone: 'red', vivant: false };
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

/** Commande web : seulement si c'est un passage par « Payer » (tentative
 *  Conversion ou jeton Snipcart), hors caisse, hors essais, hors brouillons
 *  annulés (doublons d'une même tentative). Sinon null. */
export function depuisCommande(o: any): PanierLive | null {
  if (!o || o.is_test === true || o.exclude_from_stats === true || o.status === 'cancelled') return null;
  const web = o.conversion_attempt_id != null || o.snipcart_token != null;
  if (!web || CAISSE.test(String(o.notes || ''))) return null;
  const lignes = Array.isArray(o.lines) ? o.lines : [];
  const items: Article[] = lignes.map((l: any, i: number) => ({
    id: String(l?.product_id ?? l?.id ?? `l${i}`),
    qty: Math.max(0, Math.trunc(nombre(l?.qty ?? l?.quantity))),
    name: String(l?.name ?? 'Article'),
    price: nombre(l?.price),
    photo: typeof l?.image_url === 'string' ? l.image_url : typeof l?.photo === 'string' ? l.photo : null,
  })).filter((a: Article) => a.qty > 0);
  const total = o.currency && o.currency !== 'EUR' && o.total_eur != null ? nombre(o.total_eur) : nombre(o.total);
  return {
    ref: String(o.order_number || ''),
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

/** Plus récent en tête, comme avant. */
export function trier(paniers: PanierLive[]): PanierLive[] {
  return [...paniers].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
}
