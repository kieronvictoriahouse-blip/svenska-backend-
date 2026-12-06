import { createHmac, timingSafeEqual } from 'node:crypto';

const DUREE_VUE_SEC = 7 * 24 * 60 * 60;

export function cleVueCommande(): string | null {
  const cle = process.env.CONVERSION_ORDER_VIEW_SECRET;
  return cle && cle.length >= 32 ? cle : null;
}

function signature(cle: string, orderId: string, expiration: number) {
  return createHmac('sha256', cle).update(JSON.stringify(['order-view-v1', orderId, expiration])).digest('base64url');
}

export function creerVueCommande(cle: string, orderId: string, finSession: string): string {
  const expiration = Math.floor(Date.parse(finSession) / 1000) + DUREE_VUE_SEC;
  return expiration + '.' + signature(cle, orderId, expiration);
}

export function verifierVueCommande(cle: string, orderId: string, jeton: string, at: Date): boolean {
  const parties = /^(\d{10})\.([a-zA-Z0-9_-]{43})$/.exec(jeton);
  if (!parties) return false;
  const expiration = Number(parties[1]);
  if (expiration * 1000 <= at.getTime()) return false;
  const attendue = signature(cle, orderId, expiration);
  return timingSafeEqual(Buffer.from(attendue, 'ascii'), Buffer.from(parties[2], 'ascii'));
}
