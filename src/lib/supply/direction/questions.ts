/* ═══════════════════════════════════════════════════════════════
   S13 · QUESTIONS DE DIRECTION ET BLOC DU RAPPORT DU MATIN

   Reconnaissance déterministe de l'intention (mots-clés), puis réponse
   calculée à partir de FAITS identifiés (supply.faits). Chaque réponse
   cite ses faits et dit ce qui manque. L'IA, si la passerelle existe,
   ne fait que reformuler le texte calculé (interfaces/ia.ts).

   Les faits cités sont ceux que le moteur écrit vraiment (taches/*) :
   une clé absente est déclarée manquante, jamais remplacée par 0.
   ═══════════════════════════════════════════════════════════════ */

import { comparerAcheteur } from '../simulation/acheteur';
import { REGLES_2026 } from '../simulation/niveaux';
import { PARAMS_DEFAUT } from '../transport/tournee';

export type Intention =
  | 'gain_reel' | 'investir' | 'achats_gekas' | 'tresorerie_baisse' | 'produits_a_arreter'
  | 'provision_urssaf' | 'remunerer_acheteuse' | 'se_verser' | 'objectif_25k'
  | 'transport' | 'banque_compta' | 'stock_immobilise' | 'inconnue';

/* L'ordre compte : la première règle qui reconnaît la question l'emporte.
   Rémunérations avant stock (contre-revue Growth du 7/12) : « me verser
   sans toucher au stock » parle de rémunération, pas du stock. */
const REGLES: Array<[Intention, RegExp]> = [
  ['provision_urssaf', /urssaf|cotisation/],
  ['transport', /transport|colis|[ée]tiquette|frais de port/],
  ['achats_gekas', /gek[aå]s|acheter|r[ée]assort|tourn[ée]e/],
  ['tresorerie_baisse', /tr[ée]sorerie.*(baisse|diminue)|pourquoi.*tr[ée]sorerie/],
  ['banque_compta', /banque|compta|justificatif|rapproch|odoo|relev[ée] bancaire/],
  ['investir', /investir|budget d.achat|d[ée]penser cette semaine/],
  ['remunerer_acheteuse', /r[ée]mun[ée]rer|payer ma belle|belle-m[èe]re|acheteuse/],
  ['se_verser', /me verser|me payer|salaire|r[ée]mun[ée]ration du dirigeant/],
  ['stock_immobilise', /stock|immobilis|dormant|p[ée]rim|dluo/],
  ['produits_a_arreter', /arr[êe]ter|retirer|d[ée]r[ée]f[ée]renc|moins rentable/],
  ['objectif_25k', /25\s?000|25k|objectif/],
  ['gain_reel', /gagn[ée]|b[ée]n[ée]fice|r[ée]sultat|marge/],
];

export function reconnaitre(question: string): Intention {
  const q = question.normalize('NFC').toLowerCase();
  for (const [i, re] of REGLES) if (re.test(q)) return i;
  return 'inconnue';
}

export type FaitCite = {
  id: number | string; cle: string; minor: number | null; statut: 'reel' | 'estime' | 'manquant'; source: string; maj_le: string;
  /** Compte ou mesure (pourcentage, nombre d'unités) : montant_minor reste NULL pour ces faits. */
  quantite?: number | null;
};

export type Reponse = { intention: Intention; texte: string; faits: Array<FaitCite['id']>; manquants: string[] };

const eur = (minor: number | null) => minor === null ? 'inconnu' : (minor / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
const nb = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 1 });

/** Unité des faits qui sont des mesures (montant NULL, quantite renseignée). */
const UNITES: Record<string, string> = {
  'transport.entrant.taux_port_reel': '% des marchandises',
  'rentabilite.couverture_commandes': '% des commandes',
  'rentabilite.couverture_web_90j': '% des lignes web (90 jours)',
  'rentabilite.produits_sous_rentables': 'produit(s)',
  'stock.lancements_epuises': 'lancement(s)',
  'stock.ruptures_imminentes': 'produit(s)',
  'stock.dormants_60j': 'produit(s)',
  'stock.demande_en_attente': 'demande(s) « prévenez-moi » en attente sur des produits sans stock',
  'banque.lignes_importees': 'ligne(s)',
};

/** Ligne de supply.faits → fait citable (montant_minor et quantite gardés distincts). */
export const faitCite = (f: { id: number | string; cle: string; montant_minor: unknown; quantite?: unknown; statut: FaitCite['statut']; source: string; maj_le: string }): FaitCite => ({
  id: f.id, cle: f.cle, statut: f.statut, source: f.source, maj_le: f.maj_le,
  minor: f.montant_minor === null || f.montant_minor === undefined ? null : Number(f.montant_minor),
  quantite: f.quantite === null || f.quantite === undefined ? null : Number(f.quantite),
});

/**
 * Fraîcheur (contre-revue Growth du 7/12). Les faits cités sont écrits
 * par des tâches quotidiennes : un fait de plus de 36 heures veut dire
 * que sa tâche a échoué ou n'a pas tourné. Sa dernière valeur n'est
 * alors plus présentée comme celle du jour : elle devient « manquant
 * (périmé) ». Une date illisible compte comme périmée.
 */
export const FRAICHEUR_MAX_HEURES = 36;

export function estPerime(f: Pick<FaitCite, 'maj_le'>, maintenant: Date): boolean {
  const t = Date.parse(f.maj_le);
  return !Number.isFinite(t) || maintenant.getTime() - t > FRAICHEUR_MAX_HEURES * 3_600_000;
}

/** Ce que le fait vaut, en clair : montant, mesure avec son unité, ou « inconnu ». */
export function valeurLisible(f: FaitCite): string {
  if (f.statut === 'manquant') return 'inconnu';
  if (f.minor !== null) return eur(f.minor) + (f.quantite != null && f.cle.startsWith('stock.') ? ` (${nb(f.quantite)} unités)` : '');
  if (f.quantite != null) return `${nb(f.quantite)} ${UNITES[f.cle] ?? ''}`.trim();
  return 'inconnu';
}

/** Faits nécessaires par intention : uniquement des clés que le moteur écrit (taches/*). */
export const FAITS_REQUIS: Record<Exclude<Intention, 'inconnue'>, string[]> = {
  gain_reel: ['ventes.ca.mois', 'resultat.contribution.mois', 'compta.resultat_odoo'],
  investir: ['tresorerie.disponible_prudent', 'achats.budget'],
  achats_gekas: ['achats.budget', 'transport.entrant.taux_port_reel', 'stock.ruptures_imminentes', 'stock.demande_en_attente'],
  tresorerie_baisse: ['tresorerie.disponible_prudent', 'tresorerie.banque_releve', 'tresorerie.solde_stripe', 'cotisations.provision',
    'ventes.ca.mois', 'ventes.ca.mois_precedent'],
  produits_a_arreter: ['rentabilite.produits_sous_rentables', 'rentabilite.couverture_commandes', 'stock.valeur_dormante_60j'],
  provision_urssaf: ['cotisations.provision', 'cotisations.urssaf_payees_banque'],
  remunerer_acheteuse: ['tresorerie.disponible_prudent'],
  se_verser: ['tresorerie.disponible_prudent', 'cotisations.provision', 'achats.budget'],
  objectif_25k: ['ventes.ca.mois_precedent', 'resultat.contribution.mois'],
  transport: ['transport.entrant.taux_port_reel', 'transport.etiquettes_banque.mois'],
  banque_compta: ['tresorerie.banque_releve', 'banque.lignes_importees', 'compta.ventes_marchandises_odoo', 'compta.achats_marchandises_odoo',
    'compta.charges_odoo', 'compta.resultat_odoo'],
  stock_immobilise: ['stock.capital_par_age', 'stock.valeur_dormante_60j', 'stock.valeur_risque_peremption', 'stock.lancements_epuises'],
};

const ENTETE: Record<Exclude<Intention, 'inconnue'>, string> = {
  gain_reel: 'Résultat : ventes du mois, contribution estimée, résultat comptable Odoo',
  investir: 'Ce que vous pouvez investir',
  achats_gekas: 'Budget de la prochaine tournée',
  tresorerie_baisse: 'Évolution de la trésorerie',
  produits_a_arreter: 'Produits sous le seuil de rentabilité',
  provision_urssaf: 'URSSAF à provisionner',
  remunerer_acheteuse: 'Rémunération de la personne qui achète en Suède (scénario, aucune embauche)',
  se_verser: 'Ce que vous pourriez vous verser (après provisions)',
  objectif_25k: 'Trajectoire vers 25 000 € par mois',
  transport: 'Transport Suède → France et étiquettes clients',
  banque_compta: 'Banque et comptabilité (lecture seule)',
  stock_immobilise: 'Argent immobilisé dans le stock',
};

/** Lignes calculées sans fait stocké : règles datées et comparatifs (déterministes). */
function calculs(intention: Exclude<Intention, 'inconnue'>, parCle: Map<string, FaitCite>): string[] {
  const v = (c: string) => { const f = parCle.get(c); return f && f.statut !== 'manquant' ? f.minor : null; };
  if (intention === 'remunerer_acheteuse') {
    const formules = comparerAcheteur({ remunerationSek: PARAMS_DEFAUT.remunerationSek, kmParTournee: PARAMS_DEFAUT.kmAllerRetour,
      fraisSek: 0, tourneesParMois: 1, sekParEur: PARAMS_DEFAUT.sekParEur });
    const nom = { fskatt: 'Facture F-skatt', salarie: 'Salariée (employeur étranger)', socialavgiftsavtal: 'Accord de cotisations' } as const;
    return [
      `Hypothèse : ${PARAMS_DEFAUT.remunerationSek} kr par déplacement, ${PARAMS_DEFAUT.kmAllerRetour} km à ${REGLES_2026.milersattning_sek_km.valeur} kr/km, 1 tournée par mois, ${PARAMS_DEFAUT.sekParEur} kr/€.`,
      ...formules.map(f => `· ${nom[f.mode]} : ${nb(f.coutTourneeEur)} € par tournée pour la boutique`
        + (f.netTourneeSek === null ? '' : `, ${nb(f.netTourneeSek)} kr nets pour elle`)
        + (f.aConfirmer.length ? ` (à confirmer : ${f.aConfirmer.join(', ')})` : '')),
      'Comparatif seulement : à valider avec un comptable ou Skatteverket avant tout contrat (Supply → Simulations).',
    ];
  }
  if (intention === 'objectif_25k') {
    const an = 25000 * 12;
    const l = [`À 25 000 € par mois (${nb(an)} € par an) : franchise de TVA perdue (seuil ${nb(REGLES_2026.franchise_tva_majore.valeur)} €), `
      + `plafond micro dépassé (${nb(REGLES_2026.micro_plafond_ventes.valeur)} €, sortie après deux années consécutives). Structure à étudier avec un comptable.`];
    const prec = v('ventes.ca.mois_precedent');
    if (prec !== null && prec > 0) l.push(`Le mois précédent représente ${nb(prec / 100 / 25000 * 100)} % de l’objectif : chiffre d’affaires × ${nb(2_500_000 / prec)}.`);
    l.push('Détail par niveau (1 500 → 50 000 €) : Supply → Simulations.');
    return l;
  }
  if (intention === 'achats_gekas') return ['Liste détaillée et validation : Supply → Achats. Rien n’est commandé ni payé automatiquement.'];
  if (intention === 'gain_reel') return ['La contribution est une estimation (coûts catalogue, forfaits) ; seul le résultat Odoo est comptable.'];
  return [];
}

/**
 * Réponse calculée. Avec `maintenant`, un fait de plus de 36 heures n'est
 * pas utilisé : il est signalé « périmé » et compté parmi les manquants.
 */
export function repondre(intention: Intention, faits: FaitCite[], maintenant?: Date): Reponse {
  if (intention === 'inconnue') {
    return { intention, texte: 'Question non reconnue. Exemples : « Combien ai-je réellement gagné ? », « Combien dois-je provisionner pour l’URSSAF ? », « Combien d’argent dort dans le stock ? ».', faits: [], manquants: [] };
  }
  const requis = FAITS_REQUIS[intention];
  const perime = (f: FaitCite) => !!maintenant && f.statut !== 'manquant' && estPerime(f, maintenant);
  const tous = new Map(faits.map(f => [f.cle, f]));
  const frais = new Map(Array.from(tous).filter(([, f]) => !perime(f)));
  const lignes: string[] = [];
  const utilises: FaitCite[] = [];
  const manquants: string[] = [];
  for (const c of requis) {
    const f = tous.get(c);
    if (!f) { manquants.push(c); continue; }
    if (perime(f)) {
      lignes.push(`· ${c} : périmé (dernier calcul le ${f.maj_le.slice(0, 10)}, valeur non reprise)`);
      manquants.push(`${c} (périmé)`);
      continue;
    }
    utilises.push(f);
    lignes.push(`· ${c} : ${valeurLisible(f)} (${f.statut}, source ${f.source}, mis à jour ${f.maj_le.slice(0, 10)})`);
    if (f.statut === 'manquant') manquants.push(c);
  }
  const texte = [ENTETE[intention] + ' :', ...lignes, ...calculs(intention, frais),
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
  /** null si le fait est absent ou périmé (7/12 : avant, 0 par défaut, contre la règle « jamais 0 »). */
  rupturesImminentes: number | null;
  stocksDormants: number | null;
  anomaliesOuvertes: { haute: number; moyenne: number };
  /** Clés sans valeur utilisable : absentes, « manquant », ou périmées (voir `perimes`). */
  manquants: string[];
  /** Clés dont le dernier calcul a plus de 36 heures (additif, 7/12) : aussi dans `manquants`. */
  perimes?: string[];
  /* Champs ajoutés le 7/12/2026 (additifs, contrat v1 inchangé) : S01, S05, S06, S10. */
  capitalStockMinor?: number | null;
  stockDormantMinor?: number | null;
  risquePeremptionMinor?: number | null;
  lancementsEpuises?: number | null;
  soldeBanqueMinor?: number | null;
  resultatOdooMinor?: number | null;
  couvertureContributionPct?: number | null;
  tauxPortEntrantPct?: number | null;
  /** Montants estimés (coûts catalogue, forfaits) : à ne jamais présenter comme de la comptabilité. */
  estimes?: string[];
};

/** Bloc fourni à Growth pour le rapport unique du matin : agrégats seulement, aucune donnée personnelle. */
export function blocMatin(jour: string, faits: Map<string, FaitCite>, compteurs: { anomaliesHautes: number; anomaliesMoyennes: number }, maintenant: Date): BlocMatin {
  const perime = (f: FaitCite) => f.statut !== 'manquant' && estPerime(f, maintenant);
  const ok = (c: string) => { const f = faits.get(c); return f && f.statut !== 'manquant' && !perime(f) ? f : null; };
  const v = (c: string) => ok(c)?.minor ?? null;
  const q = (c: string) => { const x = ok(c)?.quantite; return x == null ? null : Number(x); };
  const cles = ['ventes.ca.veille', 'ventes.ca.mois', 'resultat.contribution.mois', 'tresorerie.disponible_prudent', 'cotisations.provision', 'achats.budget'];
  const montants = ['stock.capital_par_age', 'stock.valeur_dormante_60j', 'stock.valeur_risque_peremption', 'tresorerie.banque_releve', 'compta.resultat_odoo'];
  const mesures = ['stock.lancements_epuises', 'rentabilite.couverture_commandes', 'transport.entrant.taux_port_reel'];
  // Comptes de produits lus dans les faits, comme le reste : absent ou périmé → null, jamais 0.
  const comptes = ['stock.ruptures_imminentes', 'stock.dormants_60j'];
  return {
    jour,
    caVeilleMinor: v(cles[0]), caMoisMinor: v(cles[1]), contributionMoisMinor: v(cles[2]),
    disponiblePrudentMinor: v(cles[3]), provisionUrssafMinor: v(cles[4]), budgetAchatMinor: v(cles[5]),
    rupturesImminentes: q(comptes[0]), stocksDormants: q(comptes[1]),
    anomaliesOuvertes: { haute: compteurs.anomaliesHautes, moyenne: compteurs.anomaliesMoyennes },
    manquants: [...cles, ...montants].filter(c => v(c) === null).concat([...mesures, ...comptes].filter(c => q(c) === null)),
    perimes: [...cles, ...montants, ...mesures, ...comptes].filter(c => { const f = faits.get(c); return !!f && perime(f); }),
    capitalStockMinor: v(montants[0]), stockDormantMinor: v(montants[1]), risquePeremptionMinor: v(montants[2]),
    soldeBanqueMinor: v(montants[3]), resultatOdooMinor: v(montants[4]),
    lancementsEpuises: q(mesures[0]), couvertureContributionPct: q(mesures[1]), tauxPortEntrantPct: q(mesures[2]),
    estimes: [...cles, ...montants].filter(c => ok(c)?.statut === 'estime'),
  };
}
