import { supabaseAdmin } from '@/lib/supabase';
import { chargerLots, composition } from '@/lib/lots';
import { donneesReappro, sourcesTicket } from '@/lib/reappro';
import { quantitesReservees } from '@/lib/reserve';
import { growthDb, toutLire } from '../../db';
import { ETIQUETTE_MASQUE, type DonneesPie, type SourcePie } from './analyse';
import { jourDe, lignesJson } from './commun';
import { quantitesEnRoute } from './quantites';

/* ═══════════════════════════════════════════════════════════════
   PIE — LECTURE DES DONNÉES (seul fichier du moteur qui lit la base)

   Lecture seule, avec la clé de service. Réutilise ce qui existe :
   - lib/reappro.ts : fournisseurs (délai), sources et conditionnements,
     quantités en route des produits actifs ;
   - lib/reserve.ts : réservé des commandes payées non expédiées ;
   - lib/lots.ts : composition des box ;
   - growth.v_paid_orders : le filtre de commandes de velocity.ts.
   Les produits masqués par la rupture (inactifs, étiquette
   « masque-rupture ») ne sont pas chargés par l'écran d'achat : leurs
   sources et leurs quantités en route sont lues ici, même règle.
   ═══════════════════════════════════════════════════════════════ */

const STATUTS_EN_ROUTE = ['sent', 'confirmed', 'partial', 'draft']; // ceux de lib/reappro.ts

export async function chargerDonneesPie(boutique: string, maintenant: Date): Promise<DonneesPie> {
  const [produits, categories, commandes, receptions, mouvements, reserve, reappro, velocites, compositions, lotsDluo] = await Promise.all([
    // `*` : les colonnes frais / preorder viennent de migrations récentes ; une colonne absente ne doit pas tout bloquer.
    toutLire((de, a) => supabaseAdmin.from('products').select('*').eq('boutique_id', boutique).order('id').range(de, a), 'produits'),
    toutLire((de, a) => supabaseAdmin.from('categories').select('*').eq('boutique_id', boutique).order('id').range(de, a), 'catégories'),
    toutLire((de, a) => growthDb().from('v_paid_orders').select('id, created_at, lines, client_hash').eq('boutique_id', boutique).order('id').range(de, a), 'commandes'),
    toutLire((de, a) => supabaseAdmin.from('receptions').select('id, lines, received_at, created_at, status').order('id').range(de, a), 'réceptions'),
    toutLire((de, a) => supabaseAdmin.from('stock_movements').select('id, product_id, delta, quantity, type, reason, created_at').order('id').range(de, a), 'mouvements'),
    quantitesReservees(),
    donneesReappro(),
    toutLire((de, a) => supabaseAdmin.from('product_velocity').select('product_id, weekly').order('product_id').range(de, a), 'vélocité'),
    chargerLots(),
    toutLire((de, a) => growthDb().from('stock_lots').select('product_id, quantity, best_before, created_at').eq('boutique_id', boutique).order('id').range(de, a), 'lots'),
  ]);

  // Alertes « prévenez-moi » en attente : un signal de demande. Table facultative.
  const alertes: Record<string, number> = {};
  try {
    const lignes = await toutLire((de, a) => supabaseAdmin.from('stock_alerts').select('product_id').is('notified_at', null).order('product_id').range(de, a), 'alertes');
    for (const l of lignes) if (l.product_id) alertes[l.product_id] = (alertes[l.product_id] || 0) + 1;
  } catch { /* table absente : aucune alerte */ }

  // Prix relevés sur ticket illisibles : pas de liste sans eux (jamais de liste partielle, correctif du 8/12, point 5).
  if (!reappro.prixTickets.lus) throw new Error('prix relevés (supply.prix_fournisseurs) : lecture impossible');

  // Sources et quantités en route : écran d'achat pour les actifs, même règle pour les masqués.
  const enRoute: Record<string, number> = {};
  const sources: Record<string, SourcePie[]> = {};
  for (const c of reappro.catalogue) {
    enRoute[c.id] = c.onOrder;
    sources[c.id] = c.sources.map((s: any) => ({ fournisseur_id: s.sup, cout: s.cost || null, pack: s.pack || null, habituel: !!s.habituel, fois: s.fois || 0 }));
  }
  const masques = produits.filter((p: any) => !p.is_active && Array.isArray(p.tags) && p.tags.indexOf(ETIQUETTE_MASQUE) >= 0).map((p: any) => p.id as string);
  if (masques.length) {
    const [{ data: ps, error: e1 }, { data: achats, error: e2 }] = await Promise.all([
      supabaseAdmin.from('product_suppliers').select('*').in('product_id', masques),
      supabaseAdmin.from('purchase_orders').select('lines, status').in('status', STATUTS_EN_ROUTE),
    ]);
    if (e1) throw new Error('sources : ' + e1.message);
    if (e2) throw new Error('achats : ' + e2.message);
    const route = quantitesEnRoute(achats || [], lignesJson);
    const parProduit: Record<string, any> = {};
    for (const p of produits) parProduit[p.id] = p;
    for (const id of masques) {
      enRoute[id] = route[id] || 0;
      const fiches = (ps || []).filter((s: any) => s.product_id === id);
      sources[id] = [
        ...fiches.map((s: any) => ({
          fournisseur_id: s.supplier_id, cout: Number(s.cost_eur) > 0 ? Number(s.cost_eur) : null,
          pack: Math.max(1, Number(s.pack_size) || Number(parProduit[id]?.pack_size) || 1),
          habituel: !!s.is_preferred, fois: Number(s.times_bought) || 0,
        })),
        // Même règle que l'écran d'achat : magasin du ticket rapproché d'une fiche, aucun coût recopié.
        ...sourcesTicket(reappro.prixTickets.parProduit[id], fiches, parProduit[id]?.pack_size)
          .map(s => ({ fournisseur_id: s.sup, cout: null, pack: s.pack, habituel: false, fois: 0 })),
      ];
    }
  }

  const lots: DonneesPie['lotsDluo'] = {};
  for (const l of lotsDluo) (lots[l.product_id] = lots[l.product_id] || []).push({ quantity: Number(l.quantity) || 0, best_before: String(l.best_before).slice(0, 10), created_at: l.created_at });

  return {
    aujourdhui: jourDe(maintenant),
    produits: produits.map((p: any) => ({
      id: p.id, nom: p.name_fr || p.name_sv || p.id, nom_sv: p.name_sv || null,
      prix: Number(p.price) || 0, cout: Number(p.cost_price) > 0 ? Number(p.cost_price) : null,
      stock: Number(p.stock) || 0, reserve: Number(reserve[p.id]) || 0,
      track_stock: !!p.track_stock, is_active: !!p.is_active, tags: Array.isArray(p.tags) ? p.tags : [],
      categorie_id: p.category_id || null, frais: !!p.frais, pickup_only: !!p.pickup_only, preorder: !!p.preorder,
      pack: Math.max(1, Number(p.pack_size) || 1), bundle: !!composition(p.bundle_items), created_at: p.created_at || null,
      discount_type: p.discount_type ?? null, discount_value: p.discount_value ?? null,
      discount_start: p.discount_start ?? null, discount_end: p.discount_end ?? null,
    })),
    categories: categories.map((c: any) => ({
      id: c.id, slug: c.slug, nom: c.name_fr || c.slug,
      discount_type: c.discount_type ?? null, discount_value: c.discount_value ?? null,
      discount_start: c.discount_start ?? null, discount_end: c.discount_end ?? null,
    })),
    commandes: commandes.map((o: any) => ({ id: o.id, jour: jourDe(o.created_at), lignes: lignesJson(o.lines), client: o.client_hash || null })),
    receptions: receptions.filter((r: any) => r.status !== 'cancelled').map((r: any) => ({
      jour: jourDe(r.received_at || r.created_at),
      // La quantité reçue prime sur la quantité prévue. Les réceptions créées par un
      // ticket ne portaient que qty_received (reception-utils, v_receipts_v1 de Supply).
      lignes: lignesJson(r.lines).map((l: any) => ({ product_id: l.product_id, qty: l.received_qty ?? l.qty_received ?? l.qty })),
    })),
    ajustements: mouvements.map((m: any) => ({
      jour: jourDe(m.created_at), product_id: m.product_id,
      delta: m.delta != null ? Number(m.delta) : (m.type === 'out' ? -(Number(m.quantity) || 0) : Number(m.quantity) || 0),
      reason: m.reason,
    })),
    compositions,
    enRoute,
    sources,
    fournisseurs: reappro.fournisseurs.map((f: any) => ({ id: f.id, nom: f.name, delai: Number(f.delay) || null })),
    velocites: Object.fromEntries(velocites.map((v: any) => [v.product_id, Number(v.weekly) || 0])),
    alertes,
    lotsDluo: lots,
  };
}
