import { supabaseAdmin } from '@/lib/supabase';
import { precommandeActive } from '@/lib/precommande';
import type { Lots } from '@/lib/lots';

/* ═══════════════════════════════════════════════════════════════
   DISPONIBILITÉ D'UN PANIER

   Le panier vit dans le navigateur (localStorage) ou dans une commande
   brouillon (relances) : il peut demander un article masqué depuis sa
   rupture (trigger masquer_ruptures) ou plus de boîtes qu'il n'en
   reste. Le 04/12, un client voyait 16 articles / 51,76 € au panier et
   8 articles / 31,56 € chez Stripe : le checkout sautait en silence les
   articles hors ligne.

   Une seule règle, ici, sert partout où un panier est relu :
     · /api/panier/verifier — le panier se recale à l'affichage ;
     · /api/checkout        — refus (409) au lieu de sauter une ligne ;
     · /api/relance/panier  — reprise depuis l'e-mail de relance ;
     · lib/relance-panier   — l'e-mail ne montre que ce qui reste en vente.

   Pour chaque ligne, la quantité qu'on peut encore vendre (`max`) :
     · produit absent, d'une autre boutique ou hors ligne → 0 ;
     · pré-commande active, article non suivi → pas de limite ;
     · article suivi → son disponible (rayon − réservé), partagé entre
       les lignes du même produit (variantes), dans l'ordre du panier ;
     · box → ce que ses sachets permettent, une fois servis les achats
       à l'unité du même panier, puis box après box.
   Seules les lignes à revoir (max < demande) sont renvoyées : un
   panier recalé sur ce résultat repasse sans aucun ajustement.
   ═══════════════════════════════════════════════════════════════ */

export type NomTrilingue = { fr: string; en: string; sv: string };

export type Ajustement = {
  /** Position de la ligne dans la liste reçue (cadeaux compris). */
  index: number;
  /** Identifiant tel que reçu (uuid, ou ancien numéro de produit). */
  id: string;
  product_id: string | null;
  variant?: string;
  demande: number;
  max: number;
  nom: NomTrilingue;
};

const ARTICLE_INCONNU: NomTrilingue = {
  fr: 'Un article de votre panier', en: 'An item in your basket', sv: 'En vara i din varukorg',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Produit = {
  id: string; sort_order: number | null; name_fr: string | null; name_en: string | null; name_sv: string | null;
  is_active: boolean | null; stock: number | null; track_stock: boolean | null;
  preorder: boolean | null; preorder_end: string | null;
};

const CHAMPS = 'id, sort_order, name_fr, name_en, name_sv, is_active, stock, track_stock, preorder, preorder_end';

function nomDe(p: Produit | undefined): NomTrilingue {
  const fr = String(p?.name_fr || '').trim();
  if (!fr) return ARTICLE_INCONNU;
  return { fr, en: String(p?.name_en || '').trim() || fr, sv: String(p?.name_sv || '').trim() || fr };
}

/**
 * Lignes du panier à revoir, triées dans l'ordre du panier.
 * `items` : [{ id, quantity, variant?, gift? }] — la forme envoyée à
 * /api/checkout. Les cadeaux (gift) et les quantités invalides sont
 * ignorés (le checkout les traite à part). Une base illisible lève une
 * erreur : on ne déclare jamais un panier épuisé sur un doute.
 */
export async function verifierPanier(
  items: unknown,
  boutique: string,
  ctx: { reserve?: Record<string, number>; lots?: Lots } = {},
): Promise<Ajustement[]> {
  const lignes: Array<{ index: number; id: string; variant?: string; demande: number }> = [];
  (Array.isArray(items) ? items : []).forEach((it: any, index: number) => {
    if (!it || typeof it !== 'object' || it.gift) return;
    const id = String(it.id ?? '').trim();
    const demande = Number(it.quantity);
    if (!id || !Number.isInteger(demande) || demande < 1) return;
    lignes.push({ index, id, ...(typeof it.variant === 'string' && it.variant ? { variant: it.variant } : {}), demande });
  });
  if (!lignes.length) return [];

  // Anciens paniers : un numéro de produit (sort_order) au lieu de l'uuid.
  const numero = (id: string) => parseInt(id, 10);
  const uuids = Array.from(new Set(lignes.filter(l => UUID.test(l.id)).map(l => l.id)));
  const numeros = Array.from(new Set(lignes.filter(l => !UUID.test(l.id)).map(l => numero(l.id)).filter(Number.isFinite)));

  const lire = async (colonne: 'id' | 'sort_order', valeurs: Array<string | number>): Promise<Produit[]> => {
    if (!valeurs.length) return [];
    const { data, error } = await supabaseAdmin
      .from('products').select(CHAMPS).eq('boutique_id', boutique).in(colonne, valeurs);
    if (error) throw new Error(`produits illisibles : ${error.message}`);
    return (data || []) as Produit[];
  };

  const [parUuid, parNumero, lots, reserve] = await Promise.all([
    lire('id', uuids),
    lire('sort_order', numeros),
    ctx.lots ? Promise.resolve(ctx.lots) : import('@/lib/lots').then(m => m.chargerLots()),
    ctx.reserve ? Promise.resolve(ctx.reserve) : import('@/lib/reserve').then(m => m.quantitesReservees()),
  ]);

  const trouver = (l: { id: string }): Produit | undefined => {
    if (UUID.test(l.id)) return parUuid.find(p => p.id === l.id);
    const n = numero(l.id);
    const memes = parNumero.filter(p => p.sort_order === n);
    return memes.find(p => p.is_active === true) || memes[0];
  };

  const ajustements: Ajustement[] = [];
  const noter = (l: typeof lignes[number], p: Produit | undefined, max: number) => {
    if (max >= l.demande) return;
    ajustements.push({
      index: l.index, id: l.id, product_id: p?.id ?? null,
      ...(l.variant ? { variant: l.variant } : {}),
      demande: l.demande, max: Math.max(0, max), nom: nomDe(p),
    });
  };

  const restant: Record<string, number> = {};     // disponible encore libre, par produit suivi
  const prisUnite: Record<string, number> = {};   // ce que les achats à l'unité prennent, par produit
  const boxes: Array<{ l: typeof lignes[number]; p: Produit }> = [];

  for (const l of lignes) {
    const p = trouver(l);
    if (!p || p.is_active !== true) { noter(l, p, 0); continue; }
    // Pré-commande : vendue sans stock, elle ne prend pas l'étagère des autres.
    if (precommandeActive(p)) continue;
    if (lots[p.id]) { boxes.push({ l, p }); continue; }
    let garde = l.demande;
    if (p.track_stock === true && typeof p.stock === 'number') {
      if (!(p.id in restant)) restant[p.id] = p.stock - (reserve[p.id] || 0);
      garde = Math.min(l.demande, Math.max(0, restant[p.id]));
      restant[p.id] -= garde;
      noter(l, p, garde);
    }
    prisUnite[p.id] = (prisUnite[p.id] || 0) + garde;
  }

  if (boxes.length) {
    const composants = Array.from(new Set(boxes.flatMap(b => lots[b.p.id].map(i => i.product_id))));
    const { data: sachets, error } = await supabaseAdmin
      .from('products').select('id, stock, track_stock').in('id', composants);
    if (error) throw new Error(`sachets illisibles : ${error.message}`);
    const parId: Record<string, any> = Object.fromEntries((sachets || []).map((s: any) => [s.id, s]));
    const pris: Record<string, number> = { ...prisUnite };
    for (const { l, p } of boxes) {
      let possibles: number | null = null;
      for (const it of lots[p.id]) {
        const s = parId[it.product_id];
        if (!s || s.track_stock !== true || typeof s.stock !== 'number') continue;   // sachet non suivi : ne limite rien
        const libre = s.stock - (reserve[it.product_id] || 0) - (pris[it.product_id] || 0);
        const n = Math.floor(Math.max(0, libre) / it.qty);
        possibles = possibles === null ? n : Math.min(possibles, n);
      }
      const garde = possibles === null ? l.demande : Math.min(l.demande, possibles);
      noter(l, p, garde);
      for (const it of lots[p.id]) pris[it.product_id] = (pris[it.product_id] || 0) + it.qty * garde;
    }
  }

  return ajustements.sort((a, b) => a.index - b.index);
}

/**
 * Lignes d'une commande brouillon encore en vente, quantités ramenées au
 * disponible : ce que l'e-mail de relance peut montrer sans mentir.
 */
export async function lignesEnVente<T extends { product_id?: string | null; qty?: number | string | null }>(
  lignes: T[],
  boutique: string,
): Promise<T[]> {
  const ajustements = await verifierPanier(
    lignes.map(l => ({ id: String(l.product_id || ''), quantity: Math.max(1, Math.trunc(Number(l.qty) || 1)) })),
    boutique,
  );
  const max = new Map(ajustements.map(a => [a.index, a.max]));
  return lignes
    .map((l, i) => (max.has(i) ? { ...l, qty: max.get(i) as number } : l))
    .filter(l => Number(l.qty) > 0);
}
