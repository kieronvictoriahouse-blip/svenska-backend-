import { supabaseAdmin } from '@/lib/supabase';

type ParametresReprise = { boutique: string; isTest: boolean };
type StockageReprise = {
  cart_id: string;
  token_hash: string;
  cart_payload: unknown;
  requested_at: string;
  expires_at: string;
};

function portee({ boutique, isTest }: ParametresReprise) {
  return { p_boutique: boutique, p_is_test: isTest };
}

export async function sauvegarderReprise(
  scope: ParametresReprise, entree: {
    cartId: string; empreinte: string; panier: unknown; emissionMs: number; expirationMs: number;
  },
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc('conversion_creer_reprise', {
    ...portee(scope), p_cart: entree.cartId, p_hash: entree.empreinte, p_cart_payload: entree.panier,
    p_requested_at: new Date(entree.emissionMs).toISOString(), p_expires_at: new Date(entree.expirationMs).toISOString(),
  });
  if (error || typeof data !== 'boolean') throw new Error('Sauvegarde de reprise indisponible');
  return data;
}

export async function lireReprise(scope: ParametresReprise, empreinte: string): Promise<StockageReprise | null> {
  const { data, error } = await supabaseAdmin.rpc('conversion_lire_reprise', {
    ...portee(scope), p_hash: empreinte,
  }).maybeSingle();
  if (error) throw new Error('Reprise indisponible');
  return data as StockageReprise | null;
}

export async function revoquerReprise(scope: ParametresReprise, empreinte: string): Promise<void> {
  const { error } = await supabaseAdmin.rpc('conversion_revoquer_reprise', {
    ...portee(scope), p_hash: empreinte,
  });
  if (error) throw new Error('Révocation de reprise indisponible');
}

export async function purgerReprisesExpirees(isTest: boolean): Promise<number> {
  const { data, error } = await supabaseAdmin.rpc('conversion_purger_reprises', { p_is_test: isTest });
  if (error || !Number.isSafeInteger(data) || data < 0) throw new Error('Purge des reprises indisponible');
  return data;
}
