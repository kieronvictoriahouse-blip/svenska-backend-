import { createHmac } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase';

export type IdentiteTentative = { id: string; cartId: string; revision: string };
export type EtatTentative = 'creating' | 'open' | 'pending' | 'paid' | 'expired' | 'failed' | 'reconciliation';
type TentativeStockee = {
  id: string;
  cart_id: string;
  cart_revision: string;
  boutique_id: string;
  is_test: boolean;
  request_hash: string;
  status: EtatTentative;
  stripe_session_id: string | null;
  expires_at: string;
};
type ReservationTentative = {
  identite: IdentiteTentative;
  boutique: string;
  isTest: boolean;
  empreinte: string;
  at: Date;
};

const TABLE = 'conversion_checkout_attempts';
const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const HEURE_MS = 60 * 60 * 1000;

export function lireIdentiteTentative(value: unknown): IdentiteTentative | null {
  if (!value || typeof value !== 'object') return null;
  const { id, cartId, revision } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !UUID_V4.test(id) ||
      typeof cartId !== 'string' || !UUID_V4.test(cartId) ||
      typeof revision !== 'string' || !/^[a-z0-9-]{8,64}$/i.test(revision)) return null;
  return { id: id.toLowerCase(), cartId: cartId.toLowerCase(), revision };
}

export function empreinteTentative(cle: string, entree: unknown): string {
  return createHmac('sha256', cle).update(JSON.stringify(['checkout-request-v1', entree])).digest('hex');
}

export function cleStripeTentative(tentativeId: string, operation: 'coupon' | 'session'): string {
  return 'conversion:' + tentativeId + ':' + operation;
}

export async function reserverTentative(entree: ReservationTentative): Promise<
  { ok: true; tentative: TentativeStockee } |
  { ok: false; code: 'CHECKOUT_ACTIVE' | 'CHECKOUT_ATTEMPT_CHANGED' | 'CHECKOUT_ATTEMPT_CLOSED' | 'CHECKOUT_ALREADY_PAID' | 'CHECKOUT_RECONCILIATION_REQUIRED' }
> {
  const { identite, boutique, isTest, empreinte, at } = entree;
  const data = {
    id: identite.id,
    cart_id: identite.cartId,
    cart_revision: identite.revision,
    boutique_id: boutique,
    is_test: isTest,
    request_hash: empreinte,
    expires_at: new Date(at.getTime() + 3 * HEURE_MS).toISOString(),
  };
  const creation = await supabaseAdmin.from(TABLE).insert(data).select('*').single();
  if (!creation.error && creation.data) return { ok: true, tentative: creation.data as TentativeStockee };
  if (creation.error?.code === '23514' && creation.error.message === 'Conversion cart already paid') {
    return { ok: false, code: 'CHECKOUT_ALREADY_PAID' };
  }
  if (creation.error?.code !== '23505') throw new Error('Enregistrement de la tentative indisponible');

  const lecture = await supabaseAdmin.from(TABLE).select('*').eq('id', identite.id).maybeSingle();
  if (lecture.error) throw new Error('Lecture de la tentative indisponible');
  if (!lecture.data) return { ok: false, code: 'CHECKOUT_ACTIVE' };

  const existante = lecture.data as TentativeStockee;
  if (existante.cart_id !== identite.cartId || existante.cart_revision !== identite.revision ||
      existante.boutique_id !== boutique || existante.is_test !== isTest || existante.request_hash !== empreinte) {
    return { ok: false, code: 'CHECKOUT_ATTEMPT_CHANGED' };
  }
  if (existante.status === 'paid') return { ok: false, code: 'CHECKOUT_ALREADY_PAID' };
  if (existante.status === 'failed' || existante.status === 'expired') return { ok: false, code: 'CHECKOUT_ATTEMPT_CLOSED' };
  if (existante.status === 'pending' || existante.status === 'reconciliation' ||
      (!existante.stripe_session_id && Date.parse(existante.expires_at) - at.getTime() < HEURE_MS / 2)) {
    return { ok: false, code: 'CHECKOUT_RECONCILIATION_REQUIRED' };
  }
  return { ok: true, tentative: existante };
}

export async function enregistrerSessionTentative(tentativeId: string, sessionId: string) {
  const { error, data } = await supabaseAdmin.from(TABLE)
    .update({ stripe_session_id: sessionId, status: 'open', updated_at: new Date().toISOString() })
    .eq('id', tentativeId).in('status', ['creating', 'open']).select('id');
  return !error && Boolean(data?.length);
}

export async function reserverStockTentative(tentativeId: string, articles: Array<{ product_id: string; qty: number }>) {
  const { data, error } = await supabaseAdmin.rpc('conversion_reserve_stock', { p_attempt: tentativeId, p_items: articles });
  if (error) throw new Error('Réservation du stock indisponible');
  return data === true;
}

export async function enregistrerEvenementTentative(sessionId: string, statut: 'paid' | 'pending' | 'expired' | 'failed') {
  // Un événement en retard ne peut pas écraser un règlement confirmé.
  // Une confirmation de paiement, quant à elle, doit toujours être rapprochée.
  const etatsAvant: Record<typeof statut, EtatTentative[]> = {
    paid: ['creating', 'open', 'pending', 'expired', 'failed', 'reconciliation'],
    pending: ['creating', 'open', 'pending'],
    expired: ['creating', 'open'],
    failed: ['creating', 'open', 'pending'],
  };
  const { error } = await supabaseAdmin.from(TABLE)
    .update({ status: statut, updated_at: new Date().toISOString() })
    .eq('stripe_session_id', sessionId).in('status', etatsAvant[statut]);
  if (error) throw new Error('Transition de tentative indisponible');
}
