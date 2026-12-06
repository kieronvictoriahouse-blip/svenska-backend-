import { createHmac, timingSafeEqual } from 'node:crypto';

const DUREE_VUE_SEC = 7 * 24 * 60 * 60;
const DUREE_RECU_SEC = 90 * 24 * 60 * 60;
const PORTEE_VUE = 'order-view-v1';
const PORTEE_RECU = 'order-receipt-v1';

export function cleVueCommande(): string | null {
  const cle = process.env.CONVERSION_ORDER_VIEW_SECRET;
  return cle && cle.length >= 32 ? cle : null;
}

function signature(cle: string, portee: string, orderId: string, expiration: number) {
  return createHmac('sha256', cle).update(JSON.stringify([portee, orderId, expiration])).digest('base64url');
}

export function creerVueCommande(cle: string, orderId: string, finSession: string): string {
  const expiration = Math.floor(Date.parse(finSession) / 1000) + DUREE_VUE_SEC;
  return expiration + '.' + signature(cle, PORTEE_VUE, orderId, expiration);
}

export function lienRecuCommande(cle: string, siteUrl: string, orderId: string, payeLe: Date): string {
  const expiration = Math.floor(payeLe.getTime() / 1000) + DUREE_RECU_SEC;
  if (!Number.isSafeInteger(expiration) || expiration < 1_000_000_000 || expiration > 9_999_999_999) {
    throw new Error('Date de paiement invalide');
  }
  const recu = new URL('/success.html', siteUrl);
  const boucleLocale = recu.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(recu.hostname);
  if ((recu.protocol !== 'https:' && !boucleLocale) || recu.username || recu.password) {
    throw new Error('URL de reçu non sécurisée');
  }
  const jeton = 'r.' + expiration + '.' + signature(cle, PORTEE_RECU, orderId, expiration);
  recu.hash = new URLSearchParams({ order_id: orderId, order_view: jeton }).toString();
  return recu.toString();
}

function verifierJeton(cle: string, portee: string, orderId: string, jeton: string, at: Date): boolean {
  const parties = /^(\d{10})\.([a-zA-Z0-9_-]{43})$/.exec(jeton);
  if (!parties || !Number.isFinite(at.getTime())) return false;
  const expiration = Number(parties[1]);
  if (expiration * 1000 <= at.getTime()) return false;
  const attendue = signature(cle, portee, orderId, expiration);
  return timingSafeEqual(Buffer.from(attendue, 'ascii'), Buffer.from(parties[2], 'ascii'));
}

export function verifierVueCommande(cle: string, orderId: string, jeton: string, at: Date): boolean {
  return verifierJeton(cle, PORTEE_VUE, orderId, jeton, at);
}

export function verifierRecuCommande(cle: string, orderId: string, jeton: string, at: Date): boolean {
  return jeton.startsWith('r.') && verifierJeton(cle, PORTEE_RECU, orderId, jeton.slice(2), at);
}

export function identifiantsAchatConsenti(orderId: string, finalites: string | null) {
  if (process.env.CONVERSION_RECEIPT_MEASUREMENT !== 'true' || !finalites) return {};
  const consenties = new Set(finalites.split(',').map(finalite => finalite.trim()));
  const audience = process.env.CONVERSION_AUDIENCE_PURCHASE_SECRET;
  const publicite = process.env.CONVERSION_ADS_PURCHASE_SECRET;
  const recu = cleVueCommande();
  const id = (cle: string, portee: string) => createHmac('sha256', cle).update(
    JSON.stringify(['receipt-purchase-v1', portee, orderId]),
  ).digest('hex').slice(0, 32);
  return {
    ...(consenties.has('audience') && audience && audience.length >= 32 && audience !== publicite && audience !== recu
      ? { audience: 'sd_a_' + id(audience, 'audience') } : {}),
    ...(consenties.has('publicite') && publicite && publicite.length >= 32 && publicite !== audience && publicite !== recu
      ? { publicite: 'sd_m_' + id(publicite, 'publicite') } : {}),
  };
}
