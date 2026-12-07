/* ═══════════════════════════════════════════════════════════════
   INTERFACE AVEC LA PASSERELLE IA COMMUNE (livrée par Growth)

   Supply ne crée pas de seconde passerelle. Il décrit ce dont il a
   besoin et fonctionne entièrement sans IA : toutes ses réponses sont
   d'abord calculées (SQL, statistiques), l'IA ne fait que reformuler.
   L'adaptateur vers la passerelle commune est dans passerelle-commune.ts.

   Enveloppe : 2 $ par mois au plus (décision D11 du titulaire, 6/12/2026),
   dans le plafond commun de 10 $. La réservation, le budget et les
   arrêts sont tenus en base par la passerelle commune.

   Rien ne part vers un modèle sans passer par `caviarder` : ni IBAN, ni
   numéro de carte ou de compte, ni e-mail, ni téléphone, ni libellé
   bancaire nominatif. Un texte que `caviarder` modifierait ne part pas
   du tout : la réponse reste le texte calculé.

   Rien ne revient sans contrôle (controleReformulation) : un nombre
   ajouté, un montant perdu, un signe changé ou une réserve effacée
   (estimé, périmé, inconnu…) et la réponse reste le texte calculé.
   ═══════════════════════════════════════════════════════════════ */

export const MOTEUR = 'supply';
export const PLAFOND_USD_MOIS = 2;
export const TACHE_REFORMULATION = 'supply.reformulation';
/** Au-delà, pas d'IA : la reformulation ne tiendrait pas dans la sortie bornée (2 000 caractères). */
export const SOURCE_MAX = 1500;
/** Délai d'attente de la reformulation ; au-delà, le texte calculé est rendu. */
export const DELAI_MS = 20_000;

export type DemandeIA = { tache: string; consigne: string; donnees: Record<string, unknown>; maxUsd: number };
export type ReponseIA =
  | { disponible: true; texte: string; coutUsd: number }
  | { disponible: false; raison: string; coutUsd?: number };

export interface PasserelleIA {
  /** Réserve un budget avant l'appel ; refuse si l'enveloppe du moteur ou le plafond commun serait dépassé. */
  reserver(moteur: string, maxUsd: number): Promise<{ ok: true; reservation: string } | { ok: false; raison: string }>;
  appeler(reservation: string, demande: DemandeIA): Promise<ReponseIA>;
}

/** Sans passerelle (tests, ou retrait) : aucune IA, aucune erreur. */
export const passerelleAbsente: PasserelleIA = {
  async reserver() { return { ok: false, raison: 'passerelle IA commune non livrée' }; },
  async appeler() { return { disponible: false, raison: 'passerelle IA commune non livrée' }; },
};

const MOTIFS: Array<[RegExp, string]> = [
  [/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g, '[IBAN]'],
  [/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, '[EMAIL]'],
  [/\b(?:\d[ -]?){13,19}\b/g, '[NUMERO]'],
  [/(?:\+|00)\d{2}[\s.-]?\d(?:[\s.-]?\d{2}){4}\b|\b0\d(?:[\s.-]?\d{2}){4}\b/g, '[TEL]'],
  [/\b(?:pi|ch|py|po|txn|cus|acct|ba|re)_[A-Za-z0-9]{8,}\b/g, '[REF_STRIPE]'],
];

/** Retire les données bancaires et personnelles d'un texte destiné à un modèle. */
export function caviarder(texte: string): string {
  let t = String(texte);
  for (const [re, rempl] of MOTIFS) t = t.replace(re, rempl);
  return t;
}

/** Caviarde récursivement un objet et retire les champs nominatifs. */
export function caviarderDonnees(d: unknown): unknown {
  const INTERDITS = /^(nom|name|client|customer|email|e_mail|telephone|phone|adresse|address|iban|bic|libelle_bancaire|contrepartie|partenaire)$/i;
  if (typeof d === 'string') return caviarder(d);
  if (Array.isArray(d)) return d.map(caviarderDonnees);
  if (d && typeof d === 'object') {
    return Object.fromEntries(Object.entries(d as Record<string, unknown>)
      .filter(([k]) => !INTERDITS.test(k))
      .map(([k, v]) => [k, caviarderDonnees(v)]));
  }
  return d;
}

/* ─── Contrôle de la reformulation ─────────────────────────────── */

/* Un nombre : signe facultatif (seulement s'il ne suit ni chiffre ni
   lettre : « 2026-12-07 » n'a pas de nombre négatif), groupes de milliers
   séparés par une espace (normale, insécable ou fine), décimales. */
const NOMBRE = /(?:(?<![A-Za-z\u00C0-\u00FF0-9_])[-\u2212])?\d+(?:[ \u00A0\u202F]\d{3})*(?:[.,]\d+)?/g;
/* Montant ou mesure : nombre suivi d'une unité. Il doit se retrouver dans la reformulation. */
const MESURE = /(?:(?<![A-Za-z\u00C0-\u00FF0-9_])[-\u2212])?\d+(?:[ \u00A0\u202F]\d{3})*(?:[.,]\d+)?(?=[ \u00A0\u202F]?(?:\u20AC|kr|%|unit\u00E9s?|produit|lancement|ligne|commande|tourn))/g;

/** Forme canonique d'un nombre écrit : « 1 234,50 » → « 1234.5 », « 07 » → « 7 », « −3 » → « -3 ». */
function canonique(brut: string): string | null {
  const s = brut.replace(/[ \u00A0\u202F]/g, '').replace('\u2212', '-').replace(',', '.');
  if (!/^-?\d+(?:\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? String(n) : null;
}

const nombres = (t: string, re: RegExp) => (t.match(re) || []).map(canonique).filter((x): x is string => x !== null);

/** Réserves à garder : si le texte calculé en contient une, la reformulation aussi. */
const RESERVES: Array<[RegExp, RegExp, string]> = [
  [/estim/i, /estim/i, 'estimé'],
  [/périm/i, /périm/i, 'périmé'],
  [/inconnu/i, /inconnu|manqu|pas connu|indisponible/i, 'inconnu'],
  [/manquant|incompl/i, /manqu|incompl/i, 'manquant'],
  [/à confirmer/i, /confirm/i, 'à confirmer'],
  [/comptable/i, /comptab/i, 'comptable'],
  [/automatiquement/i, /automatiquement/i, 'rien d’automatique'],
  [/aucune embauche/i, /embauche/i, 'aucune embauche'],
];

/**
 * Contrôle d'une reformulation contre le texte calculé. Rend null si elle
 * est acceptable, sinon le motif du refus. Règles :
 *  · aucun nombre absent du texte calculé (pas de calcul, pas d'arrondi,
 *    pas de signe perdu) ;
 *  · chaque montant ou mesure du texte calculé (€, kr, %, unités…) est repris ;
 *  · chaque réserve du texte calculé est reprise.
 * Les dates peuvent être réécrites (« 2026-12-07 » → « 7 décembre 2026 »).
 */
export function controleReformulation(calcule: string, reformule: string): string | null {
  const t = String(reformule || '').trim();
  if (!t) return 'reformulation vide';
  const connus = new Set(nombres(calcule, NOMBRE));
  const ajoute = nombres(t, NOMBRE).find(n => !connus.has(n));
  if (ajoute !== undefined) return `nombre absent du texte calculé : ${ajoute}`;
  const repris = new Set(nombres(t, NOMBRE));
  const perdu = nombres(calcule, MESURE).find(n => !repris.has(n));
  if (perdu !== undefined) return `montant ou mesure non repris : ${perdu}`;
  for (const [dans, attendu, nom] of RESERVES) if (dans.test(calcule) && !attendu.test(t)) return `réserve « ${nom} » effacée`;
  return null;
}

export type Reformulation = { texte: string; ia: boolean; coutUsd: number; motif?: string };

/**
 * Type d'une exception, jamais son message : le motif sort en ia_motif, et un
 * message pourrait citer une clé ou une donnée (remarque Growth et Conversion du 7/12).
 */
export function typeErreur(e: unknown): string {
  const nom = e instanceof Error ? e.name : typeof e;
  return /^[A-Za-z]{1,40}$/.test(nom) ? nom : 'Error';
}

/**
 * Reformule une réponse déjà calculée. Sans passerelle, sur refus, délai,
 * erreur ou contrôle manqué : le texte calculé, tel quel. Le coût d'une
 * reformulation refusée au contrôle reste compté (l'appel a eu lieu).
 * Après le délai, l'appel peut finir en arrière-plan : son coût est alors
 * dans growth.ai_usage (qui fait foi), pas dans supply.questions.cout_usd.
 */
export async function reformuler(p: PasserelleIA, texteCalcule: string, donnees: Record<string, unknown>,
  options: { delaiMs?: number } = {}): Promise<Reformulation> {
  const calcule = (motif: string, coutUsd = 0): Reformulation => ({ texte: texteCalcule, ia: false, coutUsd, motif });
  const source = String(texteCalcule || '');
  if (!source.trim()) return calcule('texte vide');
  if (source.length > SOURCE_MAX) return calcule('texte trop long pour la reformulation');
  // Un texte qui contiendrait une donnée bancaire ou personnelle ne part pas, même caviardé.
  if (caviarder(source) !== source) return calcule('donnée sensible dans le texte calculé');
  try {
    const r = await p.reserver(MOTEUR, 0.01);
    if (!r.ok) return calcule(r.raison);
    let minuterie: ReturnType<typeof setTimeout> | undefined;
    const delai = new Promise<ReponseIA>(res => {
      minuterie = setTimeout(() => res({ disponible: false, raison: 'délai dépassé' }), options.delaiMs ?? DELAI_MS);
    });
    const rep = await Promise.race([
      p.appeler(r.reservation, {
        tache: TACHE_REFORMULATION, maxUsd: 0.01,
        consigne: 'Reformule en français clair, sans ajouter aucun chiffre ni aucune affirmation.',
        donnees: caviarderDonnees({ texte: source, ...donnees }) as Record<string, unknown>,
      }),
      delai,
    ]).finally(() => clearTimeout(minuterie));
    if (!rep.disponible) return calcule(rep.raison, rep.coutUsd ?? 0);
    const refus = controleReformulation(source, rep.texte);
    if (refus) return calcule(`contrôle : ${refus}`, rep.coutUsd);
    return { texte: rep.texte.trim(), ia: true, coutUsd: rep.coutUsd };
  } catch (e) {
    return calcule(`erreur : ${typeErreur(e)}`);
  }
}
