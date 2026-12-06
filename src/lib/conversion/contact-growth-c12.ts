import { createHmac } from 'node:crypto';
import { BOUTIQUE_DEFAUT } from '@/lib/boutique';
import { supabaseAdmin } from '@/lib/supabase';

type RelanceC12 = { email: string; boutique: string; commandeId: string; rang: 1 | 2; maintenant: Date };
type EtatConfirmation = 'sent' | 'released' | 'review';
type ResultatC12 = 'inactif' | 'refuse' | 'non_envoye' | 'revue' | 'envoye' | 'envoye_a_rapprocher';

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function cleC12(): string | null {
  const cle = process.env.CONVERSION_GROWTH_CONTACT_KEY_SECRET;
  return process.env.CONVERSION_COMMERCIAL_RECOVERY_ENABLED === '1' && process.env.CONVERSION_RECIPE_MODE !== '1' &&
    cle && Buffer.byteLength(cle, 'utf8') >= 32 ? cle : null;
}

export function relancesCommercialesC12Actives(): boolean {
  return cleC12() !== null;
}

function pseudonyme(cle: string, champs: string[]): string {
  return createHmac('sha256', cle).update(JSON.stringify(champs)).digest('hex');
}

function reservationAcquise(value: unknown): string | null {
  const ligne = Array.isArray(value) && value.length === 1 ? value[0] : value;
  if (!ligne || typeof ligne !== 'object') return null;
  const { etat, acquired, reservation_id } = ligne as Record<string, unknown>;
  return etat === 'reserved' && acquired === true &&
    typeof reservation_id === 'string' && reservation_id.length === 36 && UUID.test(reservation_id) ? reservation_id : null;
}

async function confirmer(reservationId: string, etat: EtatConfirmation): Promise<boolean> {
  try {
    const { data, error } = await supabaseAdmin.rpc('growth_confirmer_sollicitation_v1', {
      reservation_id: reservationId, etat,
    });
    return !error && data === true;
  } catch {
    return false;
  }
}

/** Une réservation acquise est la seule autorisation à tenter un envoi commercial. */
export async function executerRelanceC12(
  entree: RelanceC12,
  prendreCommande: () => Promise<boolean>,
  envoyer: () => Promise<unknown>,
): Promise<ResultatC12> {
  const cle = cleC12();
  if (!cle) return 'inactif';
  const email = entree.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email) || entree.boutique !== BOUTIQUE_DEFAUT ||
      entree.commandeId.length !== 36 || !UUID.test(entree.commandeId) || !Number.isFinite(entree.maintenant.getTime()) ||
      (entree.rang !== 1 && entree.rang !== 2)) return 'refuse';

  let reservationId: string | null;
  try {
    const { data, error } = await supabaseAdmin.rpc('growth_reserver_sollicitation_v1', {
      contact_key: pseudonyme(cle, ['growth:c12:contact:v1', email]),
      finalite: entree.rang === 1 ? 'relance_panier_r1' : 'relance_panier_r2',
      attempted_at: entree.maintenant.toISOString(),
      request_ref: pseudonyme(cle, ['growth:c12:request:v1', entree.boutique, entree.commandeId.toLowerCase(), String(entree.rang)]),
    });
    reservationId = error ? null : reservationAcquise(data);
  } catch {
    return 'refuse';
  }
  if (!reservationId) return 'refuse';

  let prise = false;
  try {
    prise = await prendreCommande();
  } catch {
    // Aucun appel au transport à ce stade. Le quota peut être rendu.
  }
  if (!prise) {
    await confirmer(reservationId, 'released');
    return 'non_envoye';
  }

  try {
    await envoyer();
  } catch {
    await confirmer(reservationId, 'review');
    return 'revue';
  }
  if (await confirmer(reservationId, 'sent')) return 'envoye';
  await confirmer(reservationId, 'review');
  return 'envoye_a_rapprocher';
}
