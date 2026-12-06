import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ReglePiloteSimulation } from './simulation-pilote';

const JETON = /^[A-Za-z0-9_-]{22,128}$/;
const NOM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const CLE = /^[A-Za-z0-9_-]{43}$/;
const MAX_PREUVE_MS = 30 * 60 * 1000;
const MONTANT_MAX = 2_000_000_000;
const objet = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const entier = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;

export function lirePiloteOffresRecette(raw: unknown): (ReglePiloteSimulation & { engagementMinor: number }) | null {
  if (!objet(raw) || typeof raw.version !== 'string' || !NOM.test(raw.version) ||
      typeof raw.devise !== 'string' || !/^[A-Z]{3}$/.test(raw.devise) ||
      !entier(raw.partTemoinPb, 1, 9999) || !entier(raw.plancherContributionMinor, 1, MONTANT_MAX) ||
      !entier(raw.plafondPanierMinor, 1, MONTANT_MAX) || !entier(raw.budgetPeriodeMinor, 1, MONTANT_MAX) ||
      !entier(raw.engagementMinor, 1, Math.min(raw.budgetPeriodeMinor, raw.plafondPanierMinor))) return null;
  return {
    version: raw.version, devise: raw.devise, partTemoinPb: raw.partTemoinPb,
    plancherContributionMinor: raw.plancherContributionMinor, plafondPanierMinor: raw.plafondPanierMinor,
    budgetPeriodeMinor: raw.budgetPeriodeMinor, engagementMinor: raw.engagementMinor,
  };
}

export function lireDemandePiloteRecette(raw: unknown) {
  if (!objet(raw) || raw.choixRecette !== true || (raw.phase !== 'affecter' && raw.phase !== 'reserver') ||
      Object.keys(raw).some(cle => !['phase', 'choixRecette', 'devis', 'quote_id', 'jeton', 'preuve', 'reservation_id', 'cartId'].includes(cle)) ||
      typeof raw.jeton !== 'string' || !JETON.test(raw.jeton) || typeof raw.preuve !== 'string' ||
      typeof raw.cartId !== 'string' || !UUID.test(raw.cartId) || typeof raw.quote_id !== 'string' || !/^[0-9a-f]{64}$/.test(raw.quote_id)) return null;
  const cleReservation = raw.reservation_id;
  if (raw.phase === 'reserver' && (typeof cleReservation !== 'string' || !UUID.test(cleReservation))) return null;
  return { phase: raw.phase, devis: raw.devis, quoteId: raw.quote_id, cartId: raw.cartId.toLowerCase(), jeton: raw.jeton, preuve: raw.preuve,
    cleReservation: typeof cleReservation === 'string' ? cleReservation : null };
}

export function verifierPreuvePiloteRecette(cle: string, boutique: string, version: string, cartId: string, jeton: string, preuve: string, at: Date): boolean {
  if (!CLE.test(cle)) return false;
  const correspondance = /^(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(preuve);
  if (!correspondance) return false;
  const expiration = Number(correspondance[1]);
  if (expiration <= at.valueOf() || expiration - at.valueOf() > MAX_PREUVE_MS) return false;
  const attendue = createHmac('sha256', Buffer.from(cle, 'base64url'))
    .update(JSON.stringify(['swedish-cravings:conversion:choix-recette:v1', boutique, version, cartId, jeton, expiration]))
    .digest('base64url');
  return timingSafeEqual(Buffer.from(attendue), Buffer.from(correspondance[2]));
}
