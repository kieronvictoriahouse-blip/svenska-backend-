/* ═══════════════════════════════════════════════════════════════
   INTERFACE AVEC LA PASSERELLE IA COMMUNE (livrée par Growth)

   Supply ne crée pas de seconde passerelle. Il décrit ce dont il a
   besoin et fonctionne entièrement sans IA tant que la passerelle
   n'existe pas : toutes ses réponses sont d'abord calculées
   (SQL, statistiques), l'IA ne fait que reformuler.

   Enveloppe : 2 $ par mois au plus (décision D11 du titulaire, 6/12/2026),
   réservée avant chaque appel, dans le plafond commun de 10 $.

   Rien ne part vers un modèle sans passer par `caviarder` : ni IBAN, ni
   numéro de carte ou de compte, ni e-mail, ni téléphone, ni libellé
   bancaire nominatif.
   ═══════════════════════════════════════════════════════════════ */

export const MOTEUR = 'supply';
export const PLAFOND_USD_MOIS = 2;

export type DemandeIA = { tache: string; consigne: string; donnees: Record<string, unknown>; maxUsd: number };
export type ReponseIA = { disponible: true; texte: string; coutUsd: number } | { disponible: false; raison: string };

export interface PasserelleIA {
  /** Réserve un budget avant l'appel ; refuse si l'enveloppe du moteur ou le plafond commun serait dépassé. */
  reserver(moteur: string, maxUsd: number): Promise<{ ok: true; reservation: string } | { ok: false; raison: string }>;
  appeler(reservation: string, demande: DemandeIA): Promise<ReponseIA>;
}

/** Tant que Growth n'a pas livré la passerelle : aucune IA, aucune erreur. */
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

/** Reformule une réponse déjà calculée ; sans passerelle, rend le texte calculé tel quel. */
export async function reformuler(p: PasserelleIA, texteCalcule: string, donnees: Record<string, unknown>): Promise<{ texte: string; ia: boolean; coutUsd: number }> {
  const r = await p.reserver(MOTEUR, 0.01);
  if (!r.ok) return { texte: texteCalcule, ia: false, coutUsd: 0 };
  const rep = await p.appeler(r.reservation, {
    tache: 'supply.reformulation', maxUsd: 0.01,
    consigne: 'Reformule en français clair, sans ajouter aucun chiffre ni aucune affirmation.',
    donnees: caviarderDonnees({ texte: texteCalcule, ...donnees }) as Record<string, unknown>,
  });
  return rep.disponible ? { texte: rep.texte, ia: true, coutUsd: rep.coutUsd } : { texte: texteCalcule, ia: false, coutUsd: 0 };
}
