import { BOUTIQUE_DEFAUT, boutiqueStricte, configBoutique } from '@/lib/boutique';
import { depuisMinor, normDevise } from '@/lib/devise';
import { verifierPanier } from '@/lib/panier-dispo';
import { precommandeActive, type ChampsPrecommande } from '@/lib/precommande';
import { supabaseAdmin } from '@/lib/supabase';
import { type ProduitDevis, tariferLigneDevis } from './devis';
import { composerDevisPublic, type lireDemandeDevis } from './devis-public';

const CHAMPS_PRODUIT = 'id, sort_order, price, frais, pickup_only, preorder, preorder_end, discount_type, discount_value, discount_start, discount_end, product_variants(label, price), categories(discount_type, discount_value, discount_start, discount_end)';
const CHAMPS_LIVRAISON = 'free_shipping_threshold, ship_promo_active, ship_promo_from, ship_promo_until, ship_promo_threshold, ship_promo_threshold_intl';
const CHAMPS_PROMO = 'kind, single_use_per_customer, is_active, max_uses, used_count, valid_from, valid_until, min_order, type, value';

type ProduitCatalogue = ProduitDevis & ChampsPrecommande & { sort_order: number | null };

export async function chargerDevis(
  demande: NonNullable<ReturnType<typeof lireDemandeDevis>>,
  boutique: string,
  at: Date,
  options?: { promoRecetteMinor: number },
) {
  const payants = demande.items.filter((item) => !item.gift);
  const identifiants = Array.from(new Set(payants.map((item) => item.id)));
  const uuids = identifiants.filter((id) => !/^\d+$/.test(id));
  const numeros = identifiants.filter((id) => /^\d+$/.test(id)).map(Number);
  const lireProduits = async (colonne: 'id' | 'sort_order', valeurs: Array<number | string>) => {
    if (!valeurs.length) return [];
    const { data, error } = await supabaseAdmin.from('products').select(CHAMPS_PRODUIT)
      .eq('boutique_id', boutique).eq('is_active', true).in(colonne, valeurs);
    if (error) throw error;
    return (data || []) as unknown as ProduitCatalogue[];
  };

  const fiche = boutique === BOUTIQUE_DEFAUT ? null : await boutiqueStricte(boutique);
  if (boutique !== BOUTIQUE_DEFAUT && (!fiche || !fiche.actif)) return { ok: false, code: 'SHOP_UNAVAILABLE', status: 503 } as const;
  const devise = normDevise(fiche?.devise);
  const [configurationLivraison, parUuid, parNumero, ajustements, promotion] = await Promise.all([
    configBoutique(boutique, CHAMPS_LIVRAISON),
    lireProduits('id', uuids),
    lireProduits('sort_order', numeros),
    verifierPanier(demande.items, boutique),
    (async () => {
      if (!demande.promo_code) return null;
      if (options) return { is_active: true, type: 'fixed', value: depuisMinor(options.promoRecetteMinor, devise) };
      const { data, error } = await supabaseAdmin.from('promo_codes').select(CHAMPS_PROMO)
        .eq('code', demande.promo_code).eq('boutique_id', boutique).maybeSingle();
      if (error) throw error;
      return data;
    })(),
  ]);
  if (ajustements.length) return { ok: false, code: 'OUT_OF_STOCK', status: 409, details: { ajustements } } as const;

  const catalogue = new Map<string, ProduitCatalogue>();
  for (const produit of parUuid) catalogue.set(produit.id.toLowerCase(), produit);
  for (const produit of parNumero) {
    if (produit.sort_order === null) continue;
    const cle = String(produit.sort_order);
    // Le checkout historique refuserait aussi une référence ancienne ambiguë.
    if (catalogue.has(cle)) return { ok: false, code: 'PRODUCTS_NOT_FOUND', status: 409 } as const;
    catalogue.set(cle, produit);
  }

  const lignes = [];
  let precommande = false;
  for (const article of payants) {
    const cle = /^\d+$/.test(article.id) ? String(Number(article.id)) : article.id;
    const produit = catalogue.get(cle);
    if (!produit) return { ok: false, code: 'PRODUCTS_NOT_FOUND', status: 409 } as const;
    if (article.variant && !produit.product_variants?.some((variant) => variant.label === article.variant)) {
      return { ok: false, code: 'VARIANT_UNAVAILABLE', status: 409 } as const;
    }
    const ligne = tariferLigneDevis(produit, article, devise, at);
    if (!ligne) return { ok: false, code: 'SUBTOTAL_INVALID', status: 409 } as const;
    lignes.push(ligne);
    precommande ||= precommandeActive(produit, at.toISOString().slice(0, 10));
  }

  const resultat = composerDevisPublic({ demande, lignes, boutique, devise, fiche, configurationLivraison, promotion, at });
  if (!resultat.ok) {
    if (resultat.code === 'PROMO_REFUSED') {
      return { ok: false, code: resultat.code, status: 422, details: {
        reason: resultat.reason,
        ...(resultat.minimumMinor !== undefined ? { minimumMinor: resultat.minimumMinor } : {}),
      } } as const;
    }
    return { ok: false, code: resultat.code, status: 422 } as const;
  }
  return { ok: true, quote: resultat.quote, contientFrais: lignes.some(ligne => ligne.frais), precommande } as const;
}
