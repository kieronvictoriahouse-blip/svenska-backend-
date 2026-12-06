import { createHash } from 'node:crypto';
import { depuisMinor, versMinor } from '../devise';
import { evaluatePromo, type PromoRefusal } from '../promo';
import {
  calculerTotauxDevis, MODES_DEVIS, type ArticleDevis, type BoutiqueDevis, type ConfigurationLivraison,
  type LigneDevis, type ModeDevis, type RefusDevis, type TotauxDevis,
} from './devis';

export const LIMITE_CORPS_DEVIS = 20_000;
const LIMITE_LIGNES_DEVIS = 100;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const NUMERO_PRODUIT = /^\d{1,9}$/;

type OptionDevis = TotauxDevis & {
  status: 'estimate' | 'firm';
  requires: Array<'COUNTRY_REQUIRED' | 'RELAY_POINT_REQUIRED' | 'DELIVERY_ADDRESS_REQUIRED'
    | 'PROMO_CUSTOMER_VALIDATION' | 'GIFT_VALIDATION'>;
};

type DemandeDevis = {
  items: Array<ArticleDevis & { gift?: true; offer_id?: string }>;
  delivery_mode: ModeDevis | null;
  country: string | null;
  promo_code: string | null;
  revision: number | null;
};

type PromotionDevis = {
  kind?: string | null;
  single_use_per_customer?: boolean | null;
  is_active?: boolean | null;
  max_uses?: number | null;
  used_count?: number | null;
  valid_from?: string | null;
  valid_until?: string | null;
  min_order?: number | string | null;
  type: string;
  value: number | string | null;
};

const CHAMPS_DEMANDE = new Set(['items', 'delivery_mode', 'country', 'promo_code', 'revision']);
const CHAMPS_LIGNE = new Set(['id', 'quantity', 'variant', 'gift', 'offer_id']);

const estObjet = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

export function lireDemandeDevis(corps: unknown): DemandeDevis | null {
  if (!estObjet(corps) || Object.keys(corps).some((champ) => !CHAMPS_DEMANDE.has(champ))) return null;
  if (!Array.isArray(corps.items) || !corps.items.length || corps.items.length > LIMITE_LIGNES_DEVIS) return null;
  const mode = corps.delivery_mode ?? null;
  if (mode !== null && !MODES_DEVIS.some((candidat) => candidat === mode)) return null;
  const country = corps.country ?? null;
  if (country !== null && (typeof country !== 'string' || !/^[a-z]{2}$/i.test(country))) return null;
  const promo = corps.promo_code ?? null;
  if (promo !== null && typeof promo !== 'string') return null;
  const codePromo = promo?.trim().toUpperCase() || null;
  if (codePromo && (codePromo.length > 64 || /[\s\u0000-\u001f\u007f]/.test(codePromo))) return null;
  const revision = corps.revision ?? null;
  if (revision !== null && (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)) return null;

  const items: DemandeDevis['items'] = [];
  for (const valeur of corps.items) {
    if (!estObjet(valeur) || Object.keys(valeur).some((champ) => !CHAMPS_LIGNE.has(champ))) return null;
    const id = typeof valeur.id === 'number' && Number.isSafeInteger(valeur.id) ? String(valeur.id) : valeur.id;
    if (typeof id !== 'string' || !(UUID.test(id) || NUMERO_PRODUIT.test(id))) return null;
    const quantite = valeur.quantity;
    const variante = valeur.variant ?? null;
    if (variante !== null && (typeof variante !== 'string' || variante.length > 255)) return null;
    if (valeur.gift === true) {
      // Un cadeau est une demande par unité. Ce n'est jamais une ligne payante ou validée ici.
      if ((quantite !== undefined && quantite !== 1) || variante !== null ||
          (valeur.offer_id != null && (typeof valeur.offer_id !== 'string' || !UUID.test(valeur.offer_id)))) return null;
      items.push({
        id: id.toLowerCase(), quantity: 1, gift: true,
        ...(typeof valeur.offer_id === 'string' ? { offer_id: valeur.offer_id.toLowerCase() } : {}),
      });
      continue;
    }
    if (typeof quantite !== 'number' || !Number.isInteger(quantite) || quantite < 1 || quantite > 999 ||
        (valeur.gift != null && valeur.gift !== false) || valeur.offer_id != null) return null;
    items.push({ id: id.toLowerCase(), quantity: quantite, variant: variante || null });
  }
  if (items.every((item) => item.gift)) return null;
  return { items, delivery_mode: mode as ModeDevis | null, country: country?.toUpperCase() ?? null, promo_code: codePromo, revision };
}

type ContextePublic = {
  demande: DemandeDevis;
  lignes: LigneDevis[];
  boutique: string;
  devise: string;
  fiche: BoutiqueDevis | null;
  configurationLivraison: ConfigurationLivraison | null;
  promotion: PromotionDevis | null;
  at: Date;
};

type RefusSelection = { mode: ModeDevis; code: RefusDevis };
type RefusPublic = { ok: false; code: 'PROMO_REFUSED'; reason: PromoRefusal; minimumMinor?: number } | { ok: false; code: 'SUBTOTAL_INVALID' };

/** À recalculer au paiement. L'identifiant indique un même contenu, il ne confère aucun droit. */
export function composerDevisPublic(
  contexte: ContextePublic,
): RefusPublic | { ok: true; quote: ReturnType<typeof construireDevisPublic> } {
  const { demande, lignes, devise, promotion, at } = contexte;
  const subtotalMinor = lignes.reduce((total, ligne) => total + ligne.totalMinor, 0);
  if (!Number.isSafeInteger(subtotalMinor) || subtotalMinor <= 0) return { ok: false, code: 'SUBTOTAL_INVALID' };
  let discountMinor = 0;
  let codePortOffert = false;
  let promotionAVerifier = false;
  if (demande.promo_code) {
    if (!promotion || !['percent', 'fixed', 'free_shipping'].includes(promotion.type)) {
      return { ok: false, code: 'PROMO_REFUSED', reason: 'invalid' };
    }
    const verdict = evaluatePromo(promotion, { subtotal: depuisMinor(subtotalMinor, devise), now: at });
    if (!verdict.ok) {
      return { ok: false, code: 'PROMO_REFUSED', reason: verdict.reason, minimumMinor: versMinor(verdict.minOrder, devise) };
    }
    if (promotion.kind || promotion.single_use_per_customer) {
      // Aucun contact n'est demandé pour consulter un devis. Le paiement valide ces droits.
      promotionAVerifier = true;
    } else {
      discountMinor = versMinor(verdict.discount, devise);
      codePortOffert = verdict.freeShipping;
    }
  }

  return { ok: true, quote: construireDevisPublic(contexte, subtotalMinor, discountMinor, codePortOffert, promotionAVerifier) };
}

function construireDevisPublic(
  contexte: ContextePublic,
  subtotalMinor: number,
  discountMinor: number,
  codePortOffert: boolean,
  promotionAVerifier: boolean,
) {
  const { demande, lignes, boutique, devise, fiche, configurationLivraison, at } = contexte;
  const frais = lignes.some((ligne) => ligne.frais);
  const retraitSeulement = lignes.some((ligne) => ligne.retraitSeulement);
  const gift = demande.items.some((ligne) => ligne.gift);
  const modes: ModeDevis[] = ['pickup', 'mondial_relay', 'domicile_frais'];
  if (demande.delivery_mode === 'delivery') modes.push('delivery');
  const options: OptionDevis[] = [];
  const unavailable: RefusSelection[] = [];

  for (const mode of modes) {
    const resultat = calculerTotauxDevis({
      mode, pays: demande.country, devise, fiche, configurationLivraison, frais, retraitSeulement,
      subtotalMinor, discountMinor, codePortOffert, at,
    });
    if (!resultat.ok) {
      unavailable.push({ mode, code: resultat.code });
      continue;
    }
    const requires: OptionDevis['requires'] = [];
    if (!demande.country && mode !== 'pickup') requires.push('COUNTRY_REQUIRED');
    if (mode === 'mondial_relay') requires.push('RELAY_POINT_REQUIRED');
    if (mode === 'domicile_frais' || mode === 'delivery') requires.push('DELIVERY_ADDRESS_REQUIRED');
    if (gift) requires.push('GIFT_VALIDATION');
    if (promotionAVerifier) requires.push('PROMO_CUSTOMER_VALIDATION');
    options.push({ ...resultat.devis, status: requires.length ? 'estimate' : 'firm', requires });
  }

  const selected = options.find((option) => option.mode === demande.delivery_mode) ?? null;
  const selection_error = unavailable.find((option) => option.mode === demande.delivery_mode)?.code ?? null;
  const requires = selected?.requires ?? ['DELIVERY_MODE_REQUIRED'];
  // Les quantités, variantes et tarifs calculés sont couverts. Pas d'adresse, d'e-mail ni de code promotionnel.
  const fingerprint = JSON.stringify({ v: 1, boutique, devise, lignes, options, mode: demande.delivery_mode, selection_error });
  return {
    quote_id: createHash('sha256').update(fingerprint).digest('hex'),
    expiresAt: new Date(at.valueOf() + 5 * 60_000).toISOString(),
    currency: devise,
    revision: demande.revision,
    status: selected?.status ?? 'estimate',
    requires,
    lines: lignes.map(({ product_id, quantity, variant, unitMinor, totalMinor }) => ({
      product_id, quantity, variant, unitMinor, totalMinor,
    })),
    subtotalMinor,
    discountMinor,
    portBaseMinor: selected?.portBaseMinor ?? null,
    supplementFraisMinor: selected?.supplementFraisMinor ?? null,
    shippingMinor: selected?.shippingMinor ?? null,
    totalMinor: selected?.totalMinor ?? null,
    selected,
    selection_error,
    options,
    unavailable,
  };
}
