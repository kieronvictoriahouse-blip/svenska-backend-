import { supabaseAdmin } from '@/lib/supabase';
import { recetteOffresAutorisee } from './catalogue-offres';
import { synthetiserCohortePaniers, type LigneCohorte } from './cohorte-paniers';
import { lirePiloteOffresRecette } from './pilote-offres-recette';
import { empreintePanierExperience } from './reservations-offres';

type Bras = 'temoin' | 'traitement';
type Affectation = { panier_hash: string; bras: Bras };

export async function mesurerExperienceRecette(lignes: LigneCohorte[], boutique: string, date: Date) {
  if (process.env.CONVERSION_RECIPE_MODE !== '1' || !recetteOffresAutorisee(process.env)) return null;
  let configuration: unknown;
  try { configuration = JSON.parse(process.env.CONVERSION_PILOTE_OFFRES || 'null'); }
  catch { return null; }
  const pilote = lirePiloteOffresRecette(configuration);
  if (!pilote) return null;
  const hashParId = new Map<string, string>();
  for (const { cart_id: cartId } of lignes) {
    if (hashParId.has(cartId)) continue;
    const hash = empreintePanierExperience(boutique, pilote.version, cartId);
    if (hash) hashParId.set(cartId, hash);
  }
  const hashes = Array.from(hashParId.values());
  const parHash = new Map<string, Bras>();
  for (let debut = 0; debut < hashes.length; debut += 500) {
    const { data, error } = await supabaseAdmin.rpc('conversion_bras_par_panier', {
      p_boutique: boutique, p_version: pilote.version, p_hashes: hashes.slice(debut, debut + 500),
    });
    if (error || !data) return null;
    for (const { panier_hash, bras } of data as Affectation[]) parHash.set(panier_hash, bras);
  }
  const lignesDuBras = (bras: Bras) => lignes.filter(ligne => parHash.get(hashParId.get(ligne.cart_id) || '') === bras);
  const temoin = synthetiserCohortePaniers(lignesDuBras('temoin'), date, pilote.devise);
  const traitement = synthetiserCohortePaniers(lignesDuBras('traitement'), date, pilote.devise);
  const base = temoin.contribution, essai = traitement.contribution;
  const contributionIncrementaleMinor = base.etat === 'realisee' && essai.etat === 'realisee' &&
      base.devise === essai.devise && base.contributionParPanierMinor !== null && essai.contributionParPanierMinor !== null
    ? essai.contributionParPanierMinor - base.contributionParPanierMinor : null;
  return { version: pilote.version, methode: 'intention_de_traiter' as const, temoin, traitement, contributionIncrementaleMinor };
}
