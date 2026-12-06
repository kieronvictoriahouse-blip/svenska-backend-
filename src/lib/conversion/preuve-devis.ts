import { MODES_DEVIS, type ModeDevis, type TotauxDevis } from './devis';

const MONTANTS = [
  'subtotalMinor', 'discountMinor', 'portBaseMinor', 'supplementFraisMinor', 'shippingMinor', 'totalMinor',
] as const;

export type DevisAccepte = Pick<TotauxDevis, typeof MONTANTS[number] | 'mode' | 'pays'> & {
  currency: string;
};

export function lireDevisAccepte(value: unknown): DevisAccepte | null {
  if (!value || typeof value !== 'object') return null;
  const devis = value as Record<string, unknown>;
  if (typeof devis.currency !== 'string' || !/^[A-Z]{3}$/.test(devis.currency) ||
      typeof devis.pays !== 'string' || !/^[A-Z]{2}$/.test(devis.pays) ||
      !MODES_DEVIS.includes(devis.mode as ModeDevis)) return null;

  if (MONTANTS.some((champ) => typeof devis[champ] !== 'number' ||
      !Number.isSafeInteger(devis[champ]) || (devis[champ] as number) < 0)) return null;
  const accepte = devis as DevisAccepte;
  if (accepte.discountMinor > accepte.subtotalMinor ||
      accepte.portBaseMinor + accepte.supplementFraisMinor !== accepte.shippingMinor ||
      accepte.subtotalMinor - accepte.discountMinor + accepte.shippingMinor !== accepte.totalMinor) return null;
  return accepte;
}

export function correspondAuDevis(accepte: DevisAccepte, calcule: TotauxDevis, currency: string): boolean {
  return accepte.currency === currency && accepte.mode === calcule.mode && accepte.pays === calcule.pays &&
    MONTANTS.every((champ) => accepte[champ] === calcule[champ]);
}

type SessionAvecMontants = {
  currency: string | null;
  amount_subtotal: number | null;
  amount_total: number | null;
  total_details: { amount_discount: number; amount_shipping: number | null; amount_tax: number } | null;
};

/** Le flux actuel encaisse le prix TTC du devis avec une option de port et sans taxe ajoutée par Stripe. */
export function sessionRespecteDevis(session: SessionAvecMontants, devis: TotauxDevis, currency: string): boolean {
  const details = session.total_details;
  return session.currency?.toUpperCase() === currency &&
    session.amount_subtotal === devis.subtotalMinor &&
    session.amount_total === devis.totalMinor &&
    details?.amount_tax === 0 &&
    details.amount_discount === devis.discountMinor &&
    details.amount_shipping === devis.shippingMinor;
}
