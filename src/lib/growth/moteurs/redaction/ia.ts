import type { DemandeIA, GammeModele, ResultatAvecRepli, SchemaJson } from '@/lib/ia';
import type { Brouillon } from './types';

/* ═══════════════════════════════════════════════════════════════
   RÉDACTION PAR LA PASSERELLE IA (113), AVEC REPLI SUR LE MODÈLE

   Le modèle déterministe (modeles.ts) est toujours écrit d'abord ; l'IA
   le réécrit seulement si le titulaire a activé la passerelle (clé,
   ia.actif, niveau 2 du moteur), dans l'enveloppe Growth. Passerelle
   coupée : aucun appel, aucune ligne de journal, le modèle reste.
   L'IA ne reçoit que des champs publics du catalogue et le brouillon.
   ═══════════════════════════════════════════════════════════════ */

export const SYSTEME_REDACTION = [
  'Tu rédiges pour Swedish Cravings, épicerie suédoise en ligne qui livre en France.',
  'Règles absolues :',
  '- n’utilise que les faits fournis ; si un fait manque, ne l’invente pas et ne le suppose pas ;',
  '- aucun prix, aucune promotion, aucun délai de livraison, aucune disponibilité ;',
  '- aucune allégation de santé ou nutritionnelle, aucun superlatif invérifiable (« le meilleur », « n°1 ») ;',
  '- aucune donnée personnelle, aucun nom de client ;',
  '- garde les liens fournis tels quels ;',
  '- français naturel, chaleureux et précis, phrases courtes.',
  'Réponds uniquement avec l’objet JSON demandé.',
].join('\n');

const chaine = (min: number, max: number): SchemaJson => ({ type: 'string', minLength: min, maxLength: max });

export const SCHEMAS: Record<string, SchemaJson> = {
  blog: {
    type: 'object', additionalProperties: false, required: ['titre', 'corps', 'meta_description'],
    properties: { titre: chaine(10, 120), corps: chaine(300, 8000), meta_description: chaine(50, 155) },
  },
  social: {
    type: 'object', additionalProperties: false, required: ['legende', 'hashtags'],
    properties: { legende: chaine(20, 1800), hashtags: { type: 'array', maxItems: 10, items: chaine(2, 30) } },
  },
  fiche: {
    type: 'object', additionalProperties: false, required: ['description'],
    properties: { description: chaine(80, 1500) },
  },
};

const familleDe = (b: Brouillon): 'blog' | 'social' | 'fiche' | null =>
  b.canal === 'blog' ? 'blog' : b.canal === 'instagram' || b.canal === 'facebook' ? 'social' : b.canal === 'fiche' ? 'fiche' : null;

const MAX_TOKENS: Record<string, number> = { blog: 3000, social: 1200, fiche: 900 };

/** Demande à la passerelle pour un brouillon, ou null si ce canal ne passe pas par l'IA. */
export function demandeRedaction(boutique: string, b: Brouillon, faits: unknown, gamme: GammeModele = 'haiku'): DemandeIA | null {
  const f = familleDe(b);
  if (!f) return null;
  const consigne = [
    f === 'blog' ? 'Réécris cet article de blog en Markdown (titres ##, liens Markdown conservés), 400 à 900 mots.'
      : f === 'social' ? `Réécris cette publication ${b.canal === 'instagram' ? 'Instagram' : 'Facebook'} : une accroche, 2 à 4 phrases, puis les mots-dièse à part.`
        : 'Réécris cette description de fiche produit : 2 à 4 phrases, sans titre.',
    '', 'Faits (catalogue, seuls autorisés) :', JSON.stringify(faits).slice(0, 12000),
    '', 'Brouillon de départ :', `${b.titre}\n\n${b.corps}`.slice(0, 12000),
  ].join('\n');
  return {
    boutique, engine: b.engine, tache: `red.${f}`, gamme, systeme: SYSTEME_REDACTION, consigne,
    schema: SCHEMAS[f], max_tokens: MAX_TOKENS[f], cache_jours: 30,
  };
}

/** Applique une sortie IA validée au brouillon (le schéma a déjà été contrôlé par la passerelle). */
export function appliquerSortie(b: Brouillon, sortie: any): Brouillon {
  const f = familleDe(b);
  if (f === 'blog') return { ...b, titre: String(sortie.titre), corps: String(sortie.corps), meta: { ...b.meta, meta_description: String(sortie.meta_description) } };
  if (f === 'social') {
    const tags = (Array.isArray(sortie.hashtags) ? sortie.hashtags : []).map((h: unknown) => String(h).startsWith('#') ? String(h) : '#' + String(h));
    return { ...b, corps: `${String(sortie.legende).trim()}\n\n${tags.join(' ')}`.trim(), meta: { ...b.meta, hashtags: tags } };
  }
  if (f === 'fiche') return { ...b, corps: String(sortie.description) };
  return b;
}

export type Redige = { brouillon: Brouillon; source: 'ia' | 'modele'; modele: string | null; cout_usd: number; usage_id: number | null; motif: string | null };

/**
 * Brouillon final : l'IA si la passerelle est active et répond, sinon le
 * modèle. `appeler` est demanderOuRepli (injecté : testable sans réseau).
 */
export async function rediger(
  boutique: string, b: Brouillon, faits: unknown, reglages: Record<string, any>,
  appeler: (d: DemandeIA, repli: () => Brouillon) => Promise<ResultatAvecRepli<Brouillon>>,
): Promise<Redige> {
  const modele: Redige = { brouillon: b, source: 'modele', modele: null, cout_usd: 0, usage_id: null, motif: null };
  if (reglages['ia.actif'] !== true) return { ...modele, motif: 'passerelle_inactive' };
  const gamme = (['haiku', 'sonnet', 'opus'] as const).includes(reglages['red.gamme']) ? reglages['red.gamme'] as GammeModele : 'haiku';
  const d = demandeRedaction(boutique, b, faits, gamme);
  if (!d) return modele;
  const r = await appeler(d, () => b);
  if (r.source === 'ia' && r.resultat.statut === 'genere') {
    return { brouillon: appliquerSortie(b, r.valeur), source: 'ia', modele: r.resultat.modele, cout_usd: r.resultat.cout_usd, usage_id: r.resultat.usage_id, motif: null };
  }
  return { ...modele, motif: r.resultat.statut === 'non_genere' ? r.resultat.motif : null };
}
