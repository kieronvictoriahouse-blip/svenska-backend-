import { supabaseAdmin } from '@/lib/supabase';
import { codeBoutique } from '@/lib/boutique';
import { synthetiserCohortePaniers, type LigneCohorte } from './cohorte-paniers';
import { lirePeriodeSynthese, synthetiserCommandes, type CommandePourSynthese } from './synthese-commandes';

/* ═══════════════════════════════════════════════════════════════
   LECTURE DES STATISTIQUES DE CONVERSION

   Une seule lecture pour l'écran admin (/api/admin/conversion-intelligence)
   et pour le MCP (décision du titulaire du 07/12/2026 : « utilisation des
   calculs métier existants, sans duplication »). L'appelant contrôle
   l'accès et la boutique ; cette fonction lit et agrège, rien d'autre.

   Agrégats seulement : commandes de la boutique et du mode (test ou
   réel), hors exclusions de statistiques, et cohorte des paniers par la
   fonction de la base. Aucun panier, client ni note ne sort : seules les
   synthèses le font. Une lecture tronquée ou en panne ne rend jamais de
   totaux partiels : elle lève une erreur.
   ═══════════════════════════════════════════════════════════════ */

const PAGE = 500;
export const LIMITE_COMMANDES = 10_000;
const CHAMPS = 'status,currency,notes,snipcart_token,conversion_attempt_id,total,refunded_amount,montant_regle_devise,stripe_fee_eur,fx_source,stripe_balance_tx';

export type PeriodeSynthese = NonNullable<ReturnType<typeof lirePeriodeSynthese>>;

/** Plus de LIMITE_COMMANDES commandes ou lignes de cohorte : la période doit être réduite. */
export class PeriodeTropVolumineuse extends Error {}

/** Mode test (recette) : mêmes règles que l'enregistrement des paniers.
 *  Lu dans process.env, jamais fourni par l'appelant : le registre des
 *  interrupteurs (conversion/drapeaux.ts) retrouve ainsi chaque variable lue. */
export const statistiquesDeTest = () =>
  process.env.CONVERSION_RECIPE_MODE === '1' || process.env.CONVERSION_CART_REGISTRATION_MODE === 'test';

async function lireCommandes(boutique: string, isTest: boolean, periode: PeriodeSynthese): Promise<CommandePourSynthese[]> {
  const commandes: CommandePourSynthese[] = [];
  for (let debut = 0; debut <= LIMITE_COMMANDES; debut += PAGE) {
    // La dernière lecture d'une ligne détecte un résultat tronqué au lieu d'afficher des totaux partiels.
    const taille = Math.min(PAGE, LIMITE_COMMANDES + 1 - debut);
    const { data, error } = await supabaseAdmin.from('orders').select(CHAMPS)
      .eq('boutique_id', boutique).eq('is_test', isTest).eq('exclude_from_stats', false)
      .gte('created_at', periode.fromInstant).lt('created_at', periode.toInstant)
      .order('created_at', { ascending: true }).order('id', { ascending: true })
      .range(debut, debut + taille - 1);
    if (error || !data) throw new Error('Lecture des commandes indisponible');
    commandes.push(...data as CommandePourSynthese[]);
    if (commandes.length > LIMITE_COMMANDES) throw new PeriodeTropVolumineuse();
    if (data.length < taille) break;
  }
  return commandes;
}

/** Cohorte des paniers ; null si la fonction de la base n'existe pas encore. */
async function lireCohorte(boutique: string, isTest: boolean, periode: PeriodeSynthese): Promise<LigneCohorte[] | null> {
  const lignes: LigneCohorte[] = [];
  for (let debut = 0; debut <= LIMITE_COMMANDES; debut += PAGE) {
    const taille = Math.min(PAGE, LIMITE_COMMANDES + 1 - debut);
    const { data, error } = await supabaseAdmin.rpc('conversion_lire_cohorte', {
      p_boutique: boutique, p_is_test: isTest, p_from: periode.fromInstant, p_to: periode.toInstant,
    }).order('cart_id', { ascending: true }).order('attempt_id', { ascending: true }).range(debut, debut + taille - 1);
    if (error?.code === 'PGRST202' || error?.code === '42883') return null;
    if (error || !data) throw new Error('Lecture des paniers indisponible');
    lignes.push(...data as LigneCohorte[]);
    if (lignes.length > LIMITE_COMMANDES) throw new PeriodeTropVolumineuse();
    if (data.length < taille) return lignes;
  }
  return lignes;
}

/** Synthèse de conversion d'une boutique sur une période (voir l'en-tête).
 *  Erreurs : PeriodeTropVolumineuse, ou une erreur de lecture (rien de partiel). */
export async function lireSyntheseConversion(boutique: string, periode: PeriodeSynthese, maintenant: Date) {
  // Un code mal formé ne retombe jamais sur la boutique par défaut : refus.
  if (codeBoutique(boutique) !== boutique) throw new Error('Boutique invalide');
  const isTest = statistiquesDeTest();
  const commandes = await lireCommandes(boutique, isTest, periode);
  const cohorte = await lireCohorte(boutique, isTest, periode);
  let experience = null;
  // Expérience de recette seulement : jamais de groupe témoin ni d'A/B en production.
  if (cohorte && process.env.CONVERSION_RECIPE_MODE === '1' && process.env.CONVERSION_OFFRES_RECETTE === '1') {
    const { mesurerExperienceRecette } = await import('./synthese-experience');
    experience = await mesurerExperienceRecette(cohorte, boutique, maintenant);
  }
  return {
    boutique, periode, isTest, ...synthetiserCommandes(commandes),
    cohorte: cohorte === null ? null : synthetiserCohortePaniers(cohorte, maintenant, boutique === 'sc' ? 'EUR' : undefined),
    ...(experience ? { experience } : {}),
  };
}
