import { growthDb } from '@/lib/growth/db';
import { supabaseAdmin } from '@/lib/supabase';
import { versMinor } from '@/lib/supply/commun';
import { lireParametres, supplyDb, toutLire } from '@/lib/supply/db';
import type { ProduitEco } from '@/lib/supply/rentabilite/economie';
import { reglagesEconomie } from '@/lib/supply/taches/economie';
import { ajusterFraisStripe, lireReglageGardeFou, type SourcesRentabilite, transportParMode } from './garde-fou-rentabilite';

/* ═══════════════════════════════════════════════════════════════
   SOURCES DU GARDE-FOU DE RENTABILITÉ (lecture seule)

   Mêmes tables que la tâche Supply S06 (supply.economie_lignes), pour
   qu'une offre soit jugée avec les coûts qui jugeront la commande :
     - réglages Supply : taux de cotisations, forfaits, franchise de TVA,
       et le plancher du titulaire (conversion.garde_fou_rentabilite) ;
     - prix d'achat des produits (products.cost_price) ;
     - commandes payées des 90 derniers jours (growth.v_paid_orders) et
       leur coût réel d'étiquette (orders.transport_cost_real) ;
     - frais Stripe réels des ventes web (supply.mouvements_stripe).
   Rien n'est écrit. Une source illisible fait échouer le chargement :
   l'appelant refuse alors l'offre.
   ═══════════════════════════════════════════════════════════════ */

const FENETRE_JOURS = 90;

const jourIso = (d: Date) => d.toISOString().slice(0, 10);
const nombre = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export async function chargerSourcesRentabilite(boutique: string, maintenant: Date): Promise<SourcesRentabilite> {
  const depuis = jourIso(new Date(maintenant.getTime() - FENETRE_JOURS * 86_400_000));
  const [params, produitsBruts, payees, ventes] = await Promise.all([
    lireParametres(boutique),
    toutLire((de, a) => supabaseAdmin.from('products').select('id, cost_price, bundle_items, category_id')
      .eq('boutique_id', boutique).order('id').range(de, a), 'produits'),
    toutLire((de, a) => growthDb().from('v_paid_orders').select('id, canal')
      .eq('boutique_id', boutique).gte('jour', depuis).order('id').range(de, a), 'commandes payées'),
    toutLire((de, a) => supplyDb().from('mouvements_stripe').select('montant_minor, frais_minor')
      .eq('boutique_id', boutique).eq('categorie', 'vente_web').gte('jour', depuis).order('mouvement_id').range(de, a), 'frais Stripe'),
  ]);

  const web = (payees as any[]).filter(o => o.canal !== 'caisse').map(o => String(o.id));
  const envois: Array<{ mode: string | null; coutMinor: number | null }> = [];
  for (let i = 0; i < web.length; i += 150) {
    const r = await supabaseAdmin.from('orders').select('delivery_mode, transport_cost_real').in('id', web.slice(i, i + 150));
    if (r.error) throw new Error('coûts de transport : ' + r.error.message);
    for (const o of r.data || []) {
      const cout = nombre((o as any).transport_cost_real);
      envois.push({ mode: (o as any).delivery_mode ?? null, coutMinor: cout !== null && cout > 0 ? versMinor(cout) : null });
    }
  }

  const produits = new Map<string, ProduitEco>((produitsBruts as any[]).map(p => [String(p.id).toLowerCase(), {
    cout: nombre(p.cost_price), lot: Array.isArray(p.bundle_items) && p.bundle_items.length > 0,
    categorieId: p.category_id || null, fournisseurId: null,
  }]));
  const { plancherMinor, tauxMin } = lireReglageGardeFou(params['conversion.garde_fou_rentabilite']);
  // S06 applique ses hypothèses provisoires sauf refus explicite ; une offre engage
  // de l'argent : seules les hypothèses confirmées par le titulaire (true) comptent.
  const hyp = params['economie.hypotheses'] || {};

  return {
    devise: 'EUR',
    produits,
    reglages: {
      ...reglagesEconomie(params),
      hypotheseTempsTitulaire: hyp.temps_titulaire_non_compte === true,
      hypotheseAucunAutreVariable: hyp.aucun_autre_cout_variable === true,
    },
    // Même lecture que S06 : franchise sauf réglage explicitement à false.
    franchiseTva: params['fiscal.franchise_tva'] !== false,
    transport: transportParMode(envois),
    frais: ajusterFraisStripe((ventes as any[]).map(v => ({ montantMinor: Number(v.montant_minor), fraisMinor: Number(v.frais_minor) }))),
    plancherMinor,
    tauxMin,
  };
}
