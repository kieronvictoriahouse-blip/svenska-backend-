import { createHash, createHmac } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase';
import { recetteOffresAutorisee } from './catalogue-offres';
import { simulerAffectationPilote, type ReglePiloteSimulation } from './simulation-pilote';

const JETON = /^[A-Za-z0-9_-]{22,128}$/;
const NOM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const BOUTIQUE = /^[a-z]{2,8}$/;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const CLE = /^[A-Za-z0-9_-]{43}$/;
const STATUTS = [
  'reserved', 'consumed', 'released', 'invalide', 'conflit', 'hors_pilote', 'hors_traitement',
  'plancher', 'plafond_panier', 'panier_engage', 'quota', 'budget', 'introuvable', 'paiement_non_verifie',
] as const;
type Statut = typeof STATUTS[number];

type ScopePilote = { boutique: string; version: string };

function estScopeValide(scope: ScopePilote) {
  return BOUTIQUE.test(scope.boutique) && NOM.test(scope.version);
}

function empreinteJeton(jeton: string) {
  return createHash('sha256').update('swedish-cravings:conversion:offre:v1\0').update(jeton).digest('hex');
}
export function empreintePanierExperience(boutique: string, version: string, cartId: string): string | null {
  const cle = process.env.CONVERSION_AFFECTATION_CLE || '';
  if (!CLE.test(cle) || !UUID.test(cartId) || !estScopeValide({ boutique, version })) return null;
  return createHmac('sha256', Buffer.from(cle, 'base64url'))
    .update(JSON.stringify(['swedish-cravings:conversion:cohorte-experience:v1', boutique, version, cartId.toLowerCase()])).digest('hex');
}

function bornesFixes(n: number) {
  return Number.isInteger(n) && n > 0 && n <= 2_000_000_000;
}

export async function affecterOffreRecette(entree: {
  boutique: string;
  regle: ReglePiloteSimulation;
  jeton: string;
  cartId?: string;
  consentementRecette: boolean;
}) {
  const { boutique, regle, jeton, consentementRecette } = entree;
  const cle = process.env.CONVERSION_AFFECTATION_CLE || '';
  if (!recetteOffresAutorisee(process.env) || consentementRecette !== true || !BOUTIQUE.test(boutique) ||
      !JETON.test(jeton) || !CLE.test(cle)) return null;

  const affectation = simulerAffectationPilote(regle, { jeton, cleAffectation: Buffer.from(cle, 'base64url') });
  if (!affectation) return null;
  const panierHash = entree.cartId ? empreintePanierExperience(boutique, regle.version, entree.cartId) : null;
  if (entree.cartId && !panierHash) return null;
  const { data, error } = await supabaseAdmin.rpc('conversion_affecter_offre', {
    p_boutique: boutique,
    p_version: affectation.version,
    p_hash: empreinteJeton(jeton),
    p_bras: affectation.bras,
    p_part_temoin_pb: regle.partTemoinPb,
    ...(panierHash ? { p_panier_hash: panierHash } : {}),
  });
  return !error && (data === 'temoin' || data === 'traitement')
    ? { version: affectation.version, bras: data as 'temoin' | 'traitement' }
    : null;
}

export async function reserverOffreRecette(entree: ScopePilote & {
  jeton: string;
  consentementRecette: boolean;
  cleReservation: string;
  liaisonHash?: string;
  idOffre: string;
  devise: string;
  engagementMinor: number;
  contributionBasseMinor: number;
}): Promise<Statut | 'indisponible'> {
  if (!recetteOffresAutorisee(process.env) || !estScopeValide(entree) || entree.consentementRecette !== true ||
      !JETON.test(entree.jeton) || !UUID.test(entree.cleReservation) || !NOM.test(entree.idOffre) ||
      (entree.liaisonHash != null && !/^[0-9a-f]{64}$/.test(entree.liaisonHash)) ||
      !/^[A-Z]{3}$/.test(entree.devise) || !bornesFixes(entree.engagementMinor) ||
      !bornesFixes(entree.contributionBasseMinor)) return 'invalide';
  const { data, error } = await supabaseAdmin.rpc('conversion_reserver_offre', {
    p_boutique: entree.boutique,
    p_version: entree.version,
    p_hash: empreinteJeton(entree.jeton),
    p_reservation: entree.cleReservation,
    p_offre: entree.idOffre,
    p_devise: entree.devise,
    p_montant_minor: entree.engagementMinor,
    p_contribution_minor: entree.contributionBasseMinor,
    ...(entree.liaisonHash ? { p_liaison_hash: entree.liaisonHash } : {}),
  });
  return !error && STATUTS.some(statut => statut === data) ? data as Statut : 'indisponible';
}

export async function cloreReservationOffreRecette(entree: ScopePilote & {
  cleReservation: string;
  resolution: 'consumed' | 'released';
}): Promise<Statut | 'indisponible'> {
  if (!recetteOffresAutorisee(process.env) || !estScopeValide(entree) || !UUID.test(entree.cleReservation)) return 'invalide';
  const { data, error } = await supabaseAdmin.rpc('conversion_clore_reservation_offre', {
    p_boutique: entree.boutique, p_version: entree.version, p_reservation: entree.cleReservation, p_etat: entree.resolution,
  });
  return !error && STATUTS.some(statut => statut === data) ? data as Statut : 'indisponible';
}
