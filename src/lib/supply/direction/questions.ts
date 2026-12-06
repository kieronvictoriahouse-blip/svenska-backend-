/* ═══════════════════════════════════════════════════════════════
   S13 · QUESTIONS DE DIRECTION ET BLOC DU RAPPORT DU MATIN

   Reconnaissance déterministe de l'intention (mots-clés), puis réponse
   calculée à partir de FAITS identifiés (supply.faits). Chaque réponse
   cite ses faits et dit ce qui manque. L'IA, si la passerelle existe,
   ne fait que reformuler le texte calculé (interfaces/ia.ts).
   ═══════════════════════════════════════════════════════════════ */

export type Intention =
  | 'gain_reel' | 'investir' | 'achats_gekas' | 'tresorerie_baisse' | 'produits_a_arreter'
  | 'provision_urssaf' | 'remunerer_acheteuse' | 'se_verser' | 'objectif_25k' | 'inconnue';

const REGLES: Array<[Intention, RegExp]> = [
  ['provision_urssaf', /urssaf|cotisation/],
  ['achats_gekas', /gek[aå]s|acheter|r[ée]assort|tourn[ée]e/],
  ['tresorerie_baisse', /tr[ée]sorerie.*(baisse|diminue)|pourquoi.*tr[ée]sorerie/],
  ['investir', /investir|budget d.achat|d[ée]penser cette semaine/],
  ['produits_a_arreter', /arr[êe]ter|retirer|d[ée]r[ée]f[ée]renc|moins rentable/],
  ['remunerer_acheteuse', /r[ée]mun[ée]rer|payer ma belle|belle-m[èe]re|acheteuse/],
  ['se_verser', /me verser|me payer|salaire|r[ée]mun[ée]ration du dirigeant/],
  ['objectif_25k', /25\s?000|25k|objectif/],
  ['gain_reel', /gagn[ée]|b[ée]n[ée]fice|r[ée]sultat|marge/],
];

export function reconnaitre(question: string): Intention {
  const q = question.normalize('NFC').toLowerCase();
  for (const [i, re] of REGLES) if (re.test(q)) return i;
  return 'inconnue';
}

export type FaitCite = { id: number | string; cle: string; minor: number | null; statut: 'reel' | 'estime' | 'manquant'; source: string; maj_le: string };

export type Reponse = { intention: Intention; texte: string; faits: Array<FaitCite['id']>; manquants: string[] };

const eur = (minor: number | null) => minor === null ? 'inconnu' : (minor / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });

/** Faits nécessaires par intention (clés de supply.faits). */
export const FAITS_REQUIS: Record<Exclude<Intention, 'inconnue'>, string[]> = {
  gain_reel: ['resultat.estime.depuis_debut', 'resultat.contribution.mois'],
  investir: ['tresorerie.disponible_prudent', 'achats.budget'],
  achats_gekas: ['achats.budget', 'achats.proposition.total'],
  tresorerie_baisse: ['tresorerie.disponible_prudent', 'tresorerie.variation_30j'],
  produits_a_arreter: ['rentabilite.sous_rentables'],
  provision_urssaf: ['cotisations.provision'],
  remunerer_acheteuse: ['transport.remuneration_par_tournee', 'tresorerie.disponible_prudent'],
  se_verser: ['tresorerie.disponible_prudent', 'cotisations.provision'],
  objectif_25k: ['simulation.25000'],
};

export function repondre(intention: Intention, faits: FaitCite[]): Reponse {
  if (intention === 'inconnue') {
    return { intention, texte: 'Question non reconnue. Exemples : « Combien ai-je réellement gagné ? », « Combien dois-je provisionner pour l’URSSAF ? ».', faits: [], manquants: [] };
  }
  const requis = FAITS_REQUIS[intention];
  const parCle = new Map(faits.map(f => [f.cle, f]));
  const utilises = requis.map(c => parCle.get(c)).filter((f): f is FaitCite => !!f);
  const manquants = requis.filter(c => !parCle.has(c) || parCle.get(c)!.statut === 'manquant');
  const lignes = utilises.map(f => `· ${f.cle} : ${eur(f.minor)} (${f.statut}, source ${f.source}, mis à jour ${f.maj_le.slice(0, 10)})`);
  const entete: Record<Exclude<Intention, 'inconnue'>, string> = {
    gain_reel: 'Résultat économique',
    investir: 'Ce que vous pouvez investir',
    achats_gekas: 'Achats proposés pour la prochaine tournée',
    tresorerie_baisse: 'Évolution de la trésorerie',
    produits_a_arreter: 'Produits sous le seuil de rentabilité',
    provision_urssaf: 'URSSAF à provisionner',
    remunerer_acheteuse: 'Rémunération de la personne qui achète en Suède (scénario, aucune embauche)',
    se_verser: 'Ce que vous pourriez vous verser (après provisions)',
    objectif_25k: 'Trajectoire vers 25 000 € par mois',
  };
  const texte = [entete[intention] + ' :', ...lignes,
    ...(manquants.length ? [`Données manquantes : ${manquants.join(', ')}. Réponse incomplète.`] : [])].join('\n');
  return { intention, texte, faits: utilises.map(f => f.id), manquants };
}

export type BlocMatin = {
  jour: string;
  caVeilleMinor: number | null;
  caMoisMinor: number | null;
  contributionMoisMinor: number | null;
  disponiblePrudentMinor: number | null;
  provisionUrssafMinor: number | null;
  budgetAchatMinor: number | null;
  rupturesImminentes: number;
  stocksDormants: number;
  anomaliesOuvertes: { haute: number; moyenne: number };
  manquants: string[];
};

/** Bloc fourni à Growth pour le rapport unique du matin : agrégats seulement, aucune donnée personnelle. */
export function blocMatin(jour: string, faits: Map<string, FaitCite>, compteurs: { ruptures: number; dormants: number; anomaliesHautes: number; anomaliesMoyennes: number }): BlocMatin {
  const v = (c: string) => { const f = faits.get(c); return f && f.statut !== 'manquant' ? f.minor : null; };
  const cles = ['ventes.ca.veille', 'ventes.ca.mois', 'resultat.contribution.mois', 'tresorerie.disponible_prudent', 'cotisations.provision', 'achats.budget'];
  return {
    jour,
    caVeilleMinor: v(cles[0]), caMoisMinor: v(cles[1]), contributionMoisMinor: v(cles[2]),
    disponiblePrudentMinor: v(cles[3]), provisionUrssafMinor: v(cles[4]), budgetAchatMinor: v(cles[5]),
    rupturesImminentes: compteurs.ruptures, stocksDormants: compteurs.dormants,
    anomaliesOuvertes: { haute: compteurs.anomaliesHautes, moyenne: compteurs.anomaliesMoyennes },
    manquants: cles.filter(c => v(c) === null),
  };
}
