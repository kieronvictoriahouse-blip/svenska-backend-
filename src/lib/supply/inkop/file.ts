/* ═══════════════════════════════════════════════════════════════
   S08 · FILE D'ATTENTE HORS CONNEXION DE L'ASSISTANT D'ACHAT (pur)

   En magasin, le réseau manque souvent. Chaque saisie reçoit sur le
   téléphone une clé unique, est rangée dans la file (localStorage), puis
   envoyée dès que possible. Le serveur ignore une clé déjà reçue : un
   envoi rejoué ne crée jamais de doublon. Une saisie ne quitte la file
   que lorsque le serveur a confirmé sa clé.
   ═══════════════════════════════════════════════════════════════ */

export type SaisieLocale = {
  cleClient: string;
  type: 'prix' | 'indisponible' | 'nouveaute' | 'achat' | 'colis' | 'kilometrage' | 'temps' | 'frais' | 'substitution' | 'kvitto';
  ean: string | null;
  productId: string | null;
  valeur: number | null;
  unite: 'sek' | 'kg' | 'km' | 'minutes' | 'unites' | null;
  saisieLe: string;
};

export const UNITE_PAR_TYPE: Record<SaisieLocale['type'], SaisieLocale['unite']> = {
  prix: 'sek', indisponible: null, nouveaute: 'sek', achat: 'unites', colis: 'kg', kilometrage: 'km', temps: 'minutes',
  frais: 'sek', substitution: 'sek', kvitto: 'sek',
};

export const ORDRE_ENVELOPPE: Record<string, number> = { reassort: 0, croissance: 1, tests: 2 };

export type LigneListe = { product_id: string; quantite: number; enveloppe?: string; prix_max_sek: number | null; ean?: string | null };

export type ParamsBilan = { kgMaxColis: number; remunerationSek: number; sekParKm: number };
export const PARAMS_BILAN: ParamsBilan = { kgMaxColis: 29, remunerationSek: 500, sekParKm: 2.5 };

/**
 * Bilan du déplacement, calculé sur le téléphone (hors connexion compris) :
 * acheté contre prévu, prix au-dessus du maximum, colis (poids saisis,
 * nombre au poids maximal d'un colis), kilomètres, temps, frais, et
 * rémunération PRÉLIMINAIRE (500 kr par déplacement, kilométrage à part).
 * Toutes les saisies comptent, envoyées ou non (saisies du jour passées).
 */
export function bilanTournee(saisies: SaisieLocale[], lignes: LigneListe[], p: ParamsBilan = PARAMS_BILAN) {
  const achete = new Map<string, number>();
  const dernierPrix = new Map<string, number>();
  const ruptures = new Set<string>();
  const substitutions = new Map<string, string>();
  let kg = 0, colisSaisis = 0, km = 0, minutes = 0, fraisSek = 0, kvittonSek = 0;
  for (const s of [...saisies].sort((a, b) => a.saisieLe.localeCompare(b.saisieLe))) {
    const v = s.valeur ?? 0;
    if (s.type === 'achat' && s.productId) achete.set(s.productId, (achete.get(s.productId) || 0) + v);
    else if (s.type === 'prix' && s.productId) dernierPrix.set(s.productId, v);
    else if (s.type === 'indisponible' && s.productId) ruptures.add(s.productId);
    else if (s.type === 'substitution' && s.productId && s.ean) substitutions.set(s.productId, s.ean);
    else if (s.type === 'colis') { kg += v; colisSaisis++; }
    else if (s.type === 'kilometrage') km += v;
    else if (s.type === 'temps') minutes += v;
    else if (s.type === 'frais') fraisSek += v;
    else if (s.type === 'kvitto') kvittonSek += v;
  }
  const lignesBilan = [...lignes].sort((a, b) => (ORDRE_ENVELOPPE[a.enveloppe || ''] ?? 9) - (ORDRE_ENVELOPPE[b.enveloppe || ''] ?? 9)).map(l => {
    const prix = dernierPrix.get(l.product_id) ?? null;
    const q = achete.get(l.product_id) || 0;
    return {
      product_id: l.product_id, prevu: l.quantite, achete: q, reste: Math.max(0, l.quantite - q),
      prix, auDessusMax: prix !== null && l.prix_max_sek !== null && prix > l.prix_max_sek,
      rupture: ruptures.has(l.product_id), substitutionEan: substitutions.get(l.product_id) || null,
      statut: q >= l.quantite ? 'klar' as const : ruptures.has(l.product_id) ? 'slut' as const : q > 0 ? 'delvis' as const : 'kvar' as const,
    };
  });
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    lignes: lignesBilan,
    klara: lignesBilan.filter(l => l.statut === 'klar').length,
    kvar: lignesBilan.filter(l => l.statut === 'kvar' || l.statut === 'delvis').length,
    kg: r2(kg), colisSaisis, colisMinimum: kg > 0 ? Math.ceil(kg / p.kgMaxColis) : 0,
    tropLourds: saisies.filter(s => s.type === 'colis' && (s.valeur ?? 0) > p.kgMaxColis).length,
    km: r2(km), minutes, fraisSek: r2(fraisSek), kvittonSek: r2(kvittonSek),
    remunerationSek: p.remunerationSek, kilometrageSek: r2(km * p.sekParKm),
    totalPreliminaireSek: r2(p.remunerationSek + km * p.sekParKm + fraisSek),
  };
}

/** Clé client : 20 caractères aléatoires [A-Za-z0-9], compatible avec la contrainte de supply.saisies_terrain. */
export function nouvelleCle(aleatoire: (n: number) => Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(aleatoire(20), b => alphabet[b % alphabet.length]).join('');
}

export function ajouter(file: SaisieLocale[], s: SaisieLocale): SaisieLocale[] {
  return file.some(x => x.cleClient === s.cleClient) ? file : [...file, s];
}

/** Retire de la file ce que le serveur a confirmé (reçu ou déjà présent). Les refusées restent, pour correction. */
export function retirerConfirmees(file: SaisieLocale[], confirmees: string[]): SaisieLocale[] {
  const ok = new Set(confirmees);
  return file.filter(s => !ok.has(s.cleClient));
}

export function lireFile(brut: string | null): SaisieLocale[] {
  try {
    const v = JSON.parse(brut || '[]');
    return Array.isArray(v) ? v.filter(s => s && typeof s.cleClient === 'string') : [];
  } catch { return []; }
}
