import { createHmac } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase';
import { recetteOffresAutorisee } from './catalogue-offres';

const CLE = /^[A-Za-z0-9_-]{43}$/;
const NOM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const BOUTIQUE = /^[a-z]{2,8}$/;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const SHA = /^[0-9a-f]{64}$/;
const CODES = ['invalide', 'hors_pilote', 'introuvable', 'conflit', 'tentative_invalide', 'paiement_non_verifie'] as const;

type PorteeCheckout = {
  boutique: string;
  version: string;
  quoteId: string;
  cartId: string;
  reservationId: string;
};
type EntreeCheckout = PorteeCheckout & {
  phase: 'lire' | 'lier' | 'consommer' | 'liberer';
  devise: string;
  isTest: boolean;
  tentativeId: string;
  commandeId?: string;
};
type Verdict =
  | { ok: true; etat: 'reserved' | 'consumed' | 'released'; remiseMinor: number; commandeId: string | null }
  | { ok: false; code: typeof CODES[number] | 'indisponible' };

function empreinte(cle: string, domaine: string, champs: string[]): string {
  return createHmac('sha256', Buffer.from(cle, 'base64url'))
    .update(JSON.stringify([domaine, ...champs])).digest('hex');
}

export function porteeOffreCheckoutRecette(scope: PorteeCheckout, cle: string): string | null {
  if (!CLE.test(cle) || !BOUTIQUE.test(scope.boutique) || !NOM.test(scope.version) || !SHA.test(scope.quoteId) ||
      !UUID.test(scope.cartId) || !UUID.test(scope.reservationId)) return null;
  return empreinte(cle, 'swedish-cravings:conversion:offre-checkout:v1', [
    scope.boutique, scope.version, scope.quoteId, scope.cartId.toLowerCase(), scope.reservationId.toLowerCase(),
  ]);
}

export async function verifierReservationCheckoutRecette(entree: EntreeCheckout): Promise<Verdict> {
  const env = process.env;
  if (!recetteOffresAutorisee(env) || env.CONVERSION_RECIPE_MODE !== '1' || entree.isTest !== true ||
      !/^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY_TEST || '')) return { ok: false, code: 'indisponible' };

  const cle = env.CONVERSION_AFFECTATION_CLE || '';
  const liaisonHash = porteeOffreCheckoutRecette(entree, cle);
  const { phase, tentativeId, commandeId } = entree;
  if (!liaisonHash || !/^[A-Z]{3}$/.test(entree.devise) || !UUID.test(tentativeId) ||
      (phase !== 'lire' && phase !== 'lier' && phase !== 'consommer' && phase !== 'liberer') ||
      (phase === 'consommer' && (!commandeId || !UUID.test(commandeId)))) return { ok: false, code: 'invalide' };

  const { data, error } = await supabaseAdmin.rpc('conversion_verifier_reservation_checkout', {
    p_boutique: entree.boutique, p_version: entree.version, p_devise: entree.devise,
    p_reservation: entree.reservationId, p_liaison_hash: liaisonHash,
    p_attempt_hash: empreinte(cle, 'swedish-cravings:conversion:tentative-offre:v1', [liaisonHash, tentativeId.toLowerCase()]),
    p_cart: entree.cartId, p_attempt: tentativeId, p_phase: phase, p_commande: commandeId ?? null,
  });
  if (error || !data || typeof data !== 'object') return { ok: false, code: 'indisponible' };
  const code = CODES.find(c => c === data.code);
  if (code) return { ok: false, code };
  if ((data.etat !== 'reserved' && data.etat !== 'consumed' && data.etat !== 'released') ||
      !Number.isSafeInteger(data.remiseMinor) || data.remiseMinor <= 0 ||
      (data.commandeId !== null && (typeof data.commandeId !== 'string' || !UUID.test(data.commandeId)))) {
    return { ok: false, code: 'indisponible' };
  }
  return { ok: true, etat: data.etat, remiseMinor: data.remiseMinor, commandeId: data.commandeId };
}

export async function libererQuotaPilote(
  meta: Record<string, string> | null, devise: string | null, livemode: boolean,
) {
  if (!meta?.conversion_pilot) return true;
  if (livemode || !meta.conversion_attempt_id || !devise) return false;
  const { data: a, error } = await supabaseAdmin.from('conversion_checkout_attempts').select('cart_id,boutique_id,status')
    .eq('id', meta.conversion_attempt_id).eq('is_test', true).maybeSingle();
  if (error || !a?.cart_id) return false;
  if (a.status !== 'expired' && a.status !== 'failed') return true;
  const verdict = await verifierReservationCheckoutRecette({
    phase: 'liberer', boutique: a.boutique_id, devise: devise.toUpperCase(), isTest: true,
    reservationId: meta.conversion_pilot, version: meta.conversion_pilot_version, quoteId: meta.conversion_pilot_quote,
    cartId: a.cart_id, tentativeId: meta.conversion_attempt_id,
  });
  return verdict.ok && verdict.etat === 'released';
}
