import { jourParis, montantMinimum, versMinor } from '../devise';
import { effectiveUnitPrice, isDiscountActive, resolveDiscount, type DiscountFields } from '../product-price';
import { livraisonBoutique, PAYS_FRAIS, SUPPLEMENT_FRAIS, type FicheLivraison } from '../shipping';

export const MODES_DEVIS = ['pickup', 'mondial_relay', 'domicile_frais', 'delivery'] as const;
export type ModeDevis = typeof MODES_DEVIS[number];

export type ArticleDevis = { id: string; quantity: number; variant?: string | null };
export type ProduitDevis = DiscountFields & {
  id: string;
  price: number | string | null;
  categories?: DiscountFields | null;
  product_variants?: Array<{ label: string; price: number | string | null }> | null;
  frais?: boolean | null;
  pickup_only?: boolean | null;
};

export type LigneDevis = {
  product_id: string;
  quantity: number;
  variant: string | null;
  unitMinor: number;
  totalMinor: number;
  remisableMinor: number;
  frais: boolean;
  retraitSeulement: boolean;
};

export type BoutiqueDevis = FicheLivraison & { retrait_sur_place?: boolean | null };

export type ConfigurationLivraison = {
  free_shipping_threshold?: number | string | null;
  ship_promo_active?: boolean | null;
  ship_promo_from?: string | null;
  ship_promo_until?: string | null;
  ship_promo_threshold?: number | string | null;
  ship_promo_threshold_intl?: number | string | null;
};

export type TotauxDevis = {
  mode: ModeDevis;
  pays: string;
  international: boolean;
  subtotalMinor: number;
  discountMinor: number;
  portBaseMinor: number;
  supplementFraisMinor: number;
  shippingMinor: number;
  totalMinor: number;
  seuilFrancoMinor: number | null;
  manqueFrancoMinor: number | null;
  portBaseOffert: boolean;
};

export type RefusDevis =
  | 'PICKUP_UNAVAILABLE'
  | 'PICKUP_ONLY'
  | 'FRESH_HOME_ONLY'
  | 'FRESH_DELIVERY_ONLY'
  | 'SHIPPING_NOT_CONFIGURED'
  | 'COUNTRY_NOT_SERVED'
  | 'SUBTOTAL_INVALID'
  | 'MIN_TOTAL';

export function tariferLigneDevis(
  produit: ProduitDevis,
  article: ArticleDevis,
  devise: string,
  at: Date,
): LigneDevis | null {
  const quantite = article.quantity;
  if (!Number.isInteger(quantite) || quantite < 1 || quantite > 999) return null;
  const variante = article.variant
    ? produit.product_variants?.find((candidate) => candidate.label === article.variant)
    : undefined;
  if (article.variant && !variante) return null;
  // Sans variante demandée, le checkout emploie le prix du produit lui-même.
  const prixBrut = variante ? variante.price : produit.price;
  const prix = Number(prixBrut);
  if (prixBrut == null || prixBrut === '' || !Number.isFinite(prix) || prix < 0) return null;
  const jour = jourParis(at);
  const remise = resolveDiscount(produit, produit.categories, jour);
  const unitMinor = versMinor(effectiveUnitPrice(prix, remise, jour), devise);
  const totalMinor = unitMinor * quantite;
  if (!Number.isSafeInteger(totalMinor) || totalMinor < 0) return null;

  return {
    product_id: produit.id,
    quantity: quantite,
    variant: variante?.label ?? null,
    unitMinor,
    totalMinor,
    remisableMinor: isDiscountActive(remise, jour) ? 0 : totalMinor,
    frais: produit.frais === true,
    retraitSeulement: produit.pickup_only === true,
  };
}

type EntreeTotaux = {
  subtotalMinor: number;
  discountMinor: number;
  codePortOffert?: boolean;
  devise: string;
  mode: ModeDevis;
  pays?: string | null;
  fiche: BoutiqueDevis | null;
  configurationLivraison: ConfigurationLivraison | null;
  frais: boolean;
  retraitSeulement: boolean;
  at: Date;
};

/** Le franco porte sur les lignes payantes après remises article, avant la remise panier. */
export function calculerTotauxDevis(entree: EntreeTotaux): { ok: true; devis: TotauxDevis } | { ok: false; code: RefusDevis } {
  const { devise, mode, fiche, at, subtotalMinor, discountMinor } = entree;
  if (!Number.isSafeInteger(subtotalMinor) || subtotalMinor <= 0 ||
      !Number.isSafeInteger(discountMinor) || discountMinor < 0 || discountMinor > subtotalMinor) {
    return { ok: false, code: 'SUBTOTAL_INVALID' };
  }

  const retrait = mode === 'pickup';
  const relais = mode === 'mondial_relay';
  const livraisonFrais = mode === 'domicile_frais';
  if (retrait && fiche?.retrait_sur_place === false) return { ok: false, code: 'PICKUP_UNAVAILABLE' };
  if (entree.retraitSeulement && !retrait) return { ok: false, code: 'PICKUP_ONLY' };
  if (entree.frais && !retrait && !livraisonFrais) return { ok: false, code: 'FRESH_HOME_ONLY' };
  if (livraisonFrais && (!entree.frais || fiche)) return { ok: false, code: 'FRESH_DELIVERY_ONLY' };
  const paysDemande = entree.pays?.toUpperCase();
  if (livraisonFrais && paysDemande && !PAYS_FRAIS.includes(paysDemande)) {
    return { ok: false, code: 'COUNTRY_NOT_SERVED' };
  }

  const livraison = livraisonBoutique(fiche, entree.configurationLivraison, {
    pays: retrait ? undefined : livraisonFrais ? 'FR' : paysDemande,
    relais,
    at,
  });
  const { pays, international, rules } = livraison;
  const seuilFrancoMinor = retrait || rules.threshold === Infinity ? null : versMinor(rules.threshold, devise);
  const tarifMinor = retrait ? 0 : versMinor(rules.cost, devise);
  if (!retrait && (livraison.configIncomplete || !Number.isSafeInteger(tarifMinor) || tarifMinor < 0 ||
      (seuilFrancoMinor !== null && (!Number.isSafeInteger(seuilFrancoMinor) || seuilFrancoMinor < 0)))) {
    return { ok: false, code: 'SHIPPING_NOT_CONFIGURED' };
  }
  if ((relais && !livraison.servi) || (mode === 'delivery' && !livraison.paysDomicile.includes(pays))) {
    return { ok: false, code: 'COUNTRY_NOT_SERVED' };
  }

  const manqueFrancoMinor = retrait || entree.codePortOffert
    ? 0
    : seuilFrancoMinor === null ? null : Math.max(0, seuilFrancoMinor - subtotalMinor);
  const portBaseOffert = retrait || tarifMinor === 0 || manqueFrancoMinor === 0;
  const portBaseMinor = portBaseOffert ? 0 : tarifMinor;
  const supplementFraisMinor = livraisonFrais ? versMinor(SUPPLEMENT_FRAIS, devise) : 0;
  const shippingMinor = portBaseMinor + supplementFraisMinor;
  const totalMinor = subtotalMinor - discountMinor + shippingMinor;
  if (!Number.isSafeInteger(totalMinor)) return { ok: false, code: 'SUBTOTAL_INVALID' };
  if (totalMinor < versMinor(montantMinimum(devise), devise)) return { ok: false, code: 'MIN_TOTAL' };

  return {
    ok: true,
    devis: {
      mode, pays, international, subtotalMinor, discountMinor, portBaseMinor, supplementFraisMinor,
      shippingMinor, totalMinor, seuilFrancoMinor, manqueFrancoMinor, portBaseOffert,
    },
  };
}
