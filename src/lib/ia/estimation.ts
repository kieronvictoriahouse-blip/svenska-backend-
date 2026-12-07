import type { SchemaJson, Tarif } from './types';

/* ═══════════════════════════════════════════════════════════════
   PASSERELLE IA — ESTIMATION AVANT APPEL, COÛT APRÈS

   Avant chaque appel, sans réseau : jetons d'entrée majorés, max_tokens
   de sortie (plafond dur côté Anthropic, raisonnement compris), tarif
   enregistré, plus la marge de prudence (20 % par défaut).

   Compter exactement demanderait un appel. On majore plutôt : un jeton
   pour 3 octets UTF-8 (on en compte 3 à 4 par jeton en français, en
   suédois ou en anglais), plus un forfait. Le coût réel, lu dans la
   réponse, est journalisé à côté de l'estimation : l'écart reste visible.
   ═══════════════════════════════════════════════════════════════ */

const OCTETS_PAR_JETON = 3;
const FORFAIT_JETONS = 64;
const encodeur = new TextEncoder();

export function jetonsTexte(texte: string): number {
  return Math.ceil(encodeur.encode(texte || '').length / OCTETS_PAR_JETON);
}

/** Jetons d'entrée : consigne système, consigne, schéma de sortie. */
export function jetonsEntree(r: { systeme: string; consigne: string; schema: SchemaJson }): number {
  return FORFAIT_JETONS + jetonsTexte(r.systeme) + jetonsTexte(r.consigne) + jetonsTexte(JSON.stringify(r.schema));
}

const arrondiHaut = (usd: number) => Math.ceil(usd * 1e6) / 1e6;

/** Coût maximal : (entrée × prix + max_tokens × prix de sortie) × (1 + marge), au millionième de dollar supérieur. */
export function estimer(jetonsEntreeEst: number, maxTokens: number, t: Tarif, marge: number): number {
  const brut = (jetonsEntreeEst * t.entree_usd_par_mtok + maxTokens * t.sortie_usd_par_mtok) / 1_000_000;
  return Math.max(arrondiHaut(brut * (1 + Math.max(0, marge))), 0.000001);
}

/** Jetons facturés lus dans la réponse ; lecture et écriture de cache comptées comme de l'entrée (majorant). */
export function jetonsFactures(usage: any): { entree: number; sortie: number } {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  const u = usage || {};
  return {
    entree: n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.cache_read_input_tokens),
    sortie: n(u.output_tokens),
  };
}

export function coutReel(entree: number, sortie: number, t: Tarif): number {
  return arrondiHaut((entree * t.entree_usd_par_mtok + sortie * t.sortie_usd_par_mtok) / 1_000_000);
}

/** État d'un tarif : présent, cohérent et revérifié depuis moins de `validiteJours`. */
export function etatTarif(t: unknown, maintenant: Date, validiteJours: number): 'ok' | 'absent' | 'invalide' | 'perime' {
  if (!t || typeof t !== 'object') return 'absent';
  const x = t as Partial<Tarif>;
  const okPrix = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1000;
  if (!okPrix(x.entree_usd_par_mtok) || !okPrix(x.sortie_usd_par_mtok)) return 'invalide';
  const jour = Date.parse(String(x.verifie_le || ''));
  if (!Number.isFinite(jour)) return 'invalide';
  return maintenant.getTime() - jour > validiteJours * 86_400_000 ? 'perime' : 'ok';
}
