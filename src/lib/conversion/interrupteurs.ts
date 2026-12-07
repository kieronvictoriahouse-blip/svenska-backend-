import { supabaseAdmin } from '@/lib/supabase';
import { BOUTIQUE_DEFAUT } from '@/lib/boutique';
import { DRAPEAUX, etatDrapeaux, type Drapeau } from './drapeaux';

/* ═══════════════════════════════════════════════════════════════
   CONVERSION ENGINE — DOUBLE CLÉ (CONVERSION_FEATURE_FLAGS.md)

   Une fonction n'est active que si :
   1. sa clé technique est posée : la variable d'environnement du registre
      (statut « active »), posée par Growth après la recette ;
      pour une fonction de vitrine, la clé technique est le drapeau SD_SITE
      de la vitrine, que seule la vitrine lit ;
   2. son interrupteur commercial est allumé dans le back-office
      (public.conversion_interrupteurs, journalisé).
   Tout doute vaut « éteint » : table, ligne ou lecture absente, code
   inconnu, décision NO-GO ou interdite.

   On n'allume depuis le back-office qu'une fonction dont la décision est
   GO (ou GO sous conditions), avec un motif écrit. Éteindre est toujours
   possible, sans redéploiement.

   La décision du registre est gardée sur la ligne au moment d'allumer :
   si elle change ensuite (GO → GO sous conditions, NO-GO puis GO…),
   l'interrupteur reste sans effet tant qu'on ne le rallume pas avec un
   nouveau motif. Une fonction déjà en service (paniers conformes) n'a pas
   d'interrupteur : la double clé ne la coupe jamais.
   ═══════════════════════════════════════════════════════════════ */

type Env = Record<string, string | undefined>;

export const DECISIONS_ACTIVABLES = ['go', 'go_conditions'] as const;
export const MOTIF_MIN = 10;

/** Fonctions qui ont un interrupteur : toutes, sauf « recette » (interdite)
 *  et celles déjà en service, que la double clé ne gouverne pas. */
export const CODES_INTERRUPTEUR = DRAPEAUX.filter(d => d.decision !== 'interdit' && d.decision !== 'en_service').map(d => d.code);

/** Fonction réglée sur la vitrine seulement (aucune variable côté serveur). */
export const estVitrine = (d: Drapeau) => d.cles.length === 0 && d.vitrine.length > 0;

export type Interrupteur = { code: string; actif: boolean; motif: string | null; decision: string | null; modifie_par: string; modifie_le: string };

const activable = (d: Drapeau) => (DECISIONS_ACTIVABLES as readonly string[]).includes(d.decision);

/** Interrupteur en effet : allumé sous la décision GO encore en vigueur. */
export const interrupteurEnEffet = (d: Drapeau, i: Interrupteur | undefined) =>
  activable(d) && i?.actif === true && i.decision === d.decision;

const SELECTION = 'code, actif, motif, decision, modifie_par, modifie_le';
const lue = (l: any): Interrupteur => ({
  code: l.code, actif: l.actif === true, motif: l.motif ?? null, decision: typeof l.decision === 'string' ? l.decision : null,
  modifie_par: String(l.modifie_par ?? ''), modifie_le: String(l.modifie_le ?? ''),
});

/** Clé technique, côté serveur. Une fonction de vitrine renvoie vrai ici :
 *  sa clé technique (SD_SITE) est vérifiée par la vitrine elle-même. */
export function cleTechnique(code: string, env: Env = process.env): boolean {
  const d = DRAPEAUX.find(x => x.code === code);
  if (!d || d.decision === 'interdit') return false;
  if (estVitrine(d)) return true;
  if (d.cles.length === 0) return false;
  return etatDrapeaux(env).drapeaux.find(x => x.code === code)?.statut === 'active';
}

/** Interrupteurs de la boutique. Erreur de lecture : liste vide (tout éteint). */
export async function lireInterrupteurs(boutique = BOUTIQUE_DEFAUT): Promise<Map<string, Interrupteur>> {
  try {
    const { data, error } = await supabaseAdmin.from('conversion_interrupteurs')
      .select(SELECTION).eq('boutique_id', boutique);
    if (error || !Array.isArray(data)) return new Map();
    return new Map(data.filter((l: any) => CODES_INTERRUPTEUR.includes(l?.code)).map((l: any) => [l.code, lue(l)]));
  } catch {
    return new Map();
  }
}

/** Les deux clés réunies. À appeler au moment de servir la fonction. */
export async function drapeauActif(code: string, opts: { env?: Env; boutique?: string } = {}): Promise<boolean> {
  const d = DRAPEAUX.find(x => x.code === code);
  if (!d) return false;
  if (d.decision === 'en_service') return true; // déjà en service : aucun interrupteur ne la coupe
  if (!activable(d)) return false;
  if (!cleTechnique(code, opts.env ?? process.env)) return false;
  return interrupteurEnEffet(d, (await lireInterrupteurs(opts.boutique ?? BOUTIQUE_DEFAUT)).get(code));
}

export type Bascule = { ok: true; interrupteur: Interrupteur } | { ok: false; erreur: string };

/** Allume ou éteint l'interrupteur commercial d'une fonction (journalisé en base). */
export async function basculer(code: string, actif: boolean, motif: string | null, par: string,
  opts: { env?: Env; boutique?: string; maintenant?: Date } = {}): Promise<Bascule> {
  const d = DRAPEAUX.find(x => x.code === code);
  if (!d || !CODES_INTERRUPTEUR.includes(code)) return { ok: false, erreur: 'Fonction inconnue' };
  const texte = typeof motif === 'string' ? motif.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
  const auteur = String(par || '').trim().slice(0, 200);
  if (!auteur) return { ok: false, erreur: 'Auteur requis' };
  if (actif) {
    if (!activable(d)) {
      return { ok: false, erreur: `Décision ${d.decision === 'no_go' ? 'NO-GO' : d.decision} dans CONVERSION_FEATURE_FLAGS.md : activation refusée` };
    }
    if (!cleTechnique(code, opts.env ?? process.env)) {
      return { ok: false, erreur: 'Clé technique absente : Growth doit d’abord poser la variable après la recette' };
    }
    if (texte.length < MOTIF_MIN) return { ok: false, erreur: `Motif écrit requis (${MOTIF_MIN} caractères au moins)` };
  }
  const ligne = {
    boutique_id: opts.boutique ?? BOUTIQUE_DEFAUT, code, actif, motif: texte || null, decision: actif ? d.decision : null,
    modifie_par: auteur, modifie_le: (opts.maintenant ?? new Date()).toISOString(),
  };
  const { data, error } = await supabaseAdmin.from('conversion_interrupteurs')
    .upsert(ligne, { onConflict: 'boutique_id,code' }).select(SELECTION).single();
  if (error || !data) return { ok: false, erreur: 'Enregistrement impossible' };
  return { ok: true, interrupteur: lue(data) };
}

/** Derniers changements (journal en base, jamais modifié). */
export async function lireJournal(boutique = BOUTIQUE_DEFAUT, limite = 50) {
  try {
    const { data, error } = await supabaseAdmin.from('conversion_interrupteurs_journal')
      .select('code, actif, avant, motif, decision, par, le').eq('boutique_id', boutique).order('le', { ascending: false }).limit(limite);
    return error || !Array.isArray(data) ? [] : data;
  } catch {
    return [];
  }
}

/** État public des fonctions de vitrine : des booléens seulement (route publique). */
export async function etatVitrine(boutique = BOUTIQUE_DEFAUT): Promise<Record<string, boolean>> {
  const inter = await lireInterrupteurs(boutique);
  return Object.fromEntries(DRAPEAUX.filter(estVitrine).map(d => [d.code, interrupteurEnEffet(d, inter.get(d.code))]));
}
