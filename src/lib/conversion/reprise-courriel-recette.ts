import { collecterCourrielRecette, destinationRecette } from './prestataires-recette';
import { empreinteJetonReprise } from './reprise-panier';
import { supabaseAdmin } from '@/lib/supabase';

type Reservation = { etat: 'reserve' | 'en_cours' | 'collecte'; reserve_at: string | null };
const DESTINATAIRE_FICTIF = 'reprise@example.invalid';

export async function collecterCourrielRepriseRecette(entree: {
  boutique: string; isTest: boolean; origine: string; token: unknown;
}): Promise<'indisponible' | 'en_cours' | 'collecte'> {
  const { boutique, isTest, origine, token } = entree;
  if (typeof token !== 'string') return 'indisponible';
  const empreinte = empreinteJetonReprise(token);
  if (!isTest || process.env.CONVERSION_RECIPE_MODE !== '1' || !empreinte) return 'indisponible';
  const lien = new URL('/panier.html', origine);
  if (lien.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(lien.hostname) ||
      lien.origin !== origine) return 'indisponible';
  const collecteur = destinationRecette(process.env.CONVERSION_RECIPE_EMAIL_URL);
  if (!collecteur) return 'indisponible';

  const params = { p_boutique: boutique, p_hash: empreinte };
  const reservation = await supabaseAdmin.rpc('conversion_reserver_courriel_reprise', params).maybeSingle();
  if (reservation.error) throw new Error('Réservation de courriel de reprise indisponible');
  const preuve = reservation.data as Reservation | null;
  if (!preuve) return 'indisponible';
  if (preuve.etat === 'en_cours' || preuve.etat === 'collecte') return preuve.etat;
  if (preuve.etat !== 'reserve' || !preuve.reserve_at) throw new Error('Réservation de courriel de reprise invalide');

  lien.hash = 'reprise=' + token;
  await collecterCourrielRecette(collecteur, 'conversion:reprise-courriel:' + empreinte, {
    to: DESTINATAIRE_FICTIF,
    from: DESTINATAIRE_FICTIF,
    subject: 'Votre lien de reprise du panier',
    html: `<p>Vous avez demandé un lien pour reprendre votre panier.</p><p><a href="${lien.href}">Reprendre le panier</a></p>`,
  });
  const confirmation = await supabaseAdmin.rpc('conversion_confirmer_courriel_reprise', {
    ...params, p_reserve_at: preuve.reserve_at,
  });
  if (confirmation.error || confirmation.data !== true) throw new Error('Confirmation de courriel de reprise indisponible');
  return 'collecte';
}
