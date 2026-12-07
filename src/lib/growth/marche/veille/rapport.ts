import type { EvenementVeille, Position } from './positionnement';

/* ═══════════════════════════════════════════════════════════════
   RAPPORT CONCURRENTIEL HEBDOMADAIRE (lundi)

   Construit à partir des tables de la veille, sans IA : positions du
   dernier jour calculé, événements de la semaine écoulée, concurrents
   découverts, état des sources. Recommandations chiffrées à volume
   constant, avec le volume qui les annulerait. Rien n'est appliqué.
   ═══════════════════════════════════════════════════════════════ */

export type PositionNommee = Position & { nom: string };
export type CandidatLu = { domaine: string; source: string; vues: number; premiere_vue: string; derniere_vue: string; indicateurs: Record<string, unknown> };
export type SourceLue = { source: string; configured: boolean; last_success_at: string | null; last_error: string | null; last_error_at: string | null };
export type CibleLue = { competitor_code: string; url: string; dernier_statut: string | null; dernier_message: string | null; derniere_collecte_le: string | null };
/** Ligne de growth.v_concurrence_assortiment_v1 (90 derniers jours, concurrents validés). */
export type AssortimentLu = {
  competitor_code: string; competitor_nom: string; pays: string | null;
  references_90j: number; en_commun: number; absents_ici: number; nouveautes: number; en_rupture: number; en_promotion: number;
  derniere_observation: string | null;
};
/** Ligne de growth.v_concurrence_livraison_v1 (dernier relevé de frais connu). */
export type LivraisonLue = {
  competitor_code: string; competitor_nom: string; pays: string | null; livre_en_france: string | null;
  frais_livraison_eur: number | null; seuil_livraison_eur: number | null; observe_le: string | null;
};

export type EntreeRapport = {
  semaine: string;            // lundi de la semaine écoulée
  au: string;                 // dernier jour couvert
  jourPositions: string | null;
  positions: PositionNommee[];
  evenements: EvenementVeille[];
  candidats: CandidatLu[];
  sources: SourceLue[];
  cibles: CibleLue[];
  transmis: { supply: number; marketing: number };
  genereLe: string;
  /* Facultatifs : un rapport sans eux garde exactement sa forme d'avant. */
  assortiments?: AssortimentLu[];
  livraisons?: LivraisonLue[];
  /** Notre port France (règle du back-office au jour du rapport). */
  port?: { cout: number; franco: number } | null;
  /** Sections qui n'ont pas pu être lues : signalées, jamais montrées vides. */
  indisponibles?: string[];
};

const LIGNES_MAX = 15;
const arr = (x: number) => Math.round(x * 100) / 100;
const eur = (x: number | null | undefined) => (x === null || x === undefined ? '—'
  : x.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €');
const signe = (x: number | null | undefined) => (x === null || x === undefined ? '—' : (x > 0 ? '+' : '') + eur(x));
const pct = (x: number | null | undefined) => (x === null || x === undefined ? '—' : `${x > 0 ? '+' : ''}${x.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`);
const cellule = (s: unknown) => String(s ?? '—').replace(/\|/g, '/').replace(/[\r\n]+/g, ' ').slice(0, 120);
const jourFr = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const BASES: Record<string, string> = { prix_livre: 'prix livré', prix_article: 'prix article', prix_au_kilo: 'prix au kilo', aucune: '—' };
const ORIGINES_MARGE: Record<Position['marge_source'], string> = {
  reelle_c06: 'réelle', estimee_c06: 'estimée C06', estimee_cout_achat: 'estimée coût d’achat', inconnue: 'coût inconnu',
};
const EVENEMENTS: Record<string, string> = {
  debut_promotion: 'Promotions lancées', fin_promotion: 'Promotions terminées', changement_prix: 'Changements de prix',
  rupture: 'Ruptures', retour_stock: 'Retours en stock', nouvelle_reference: 'Nouvelles références',
};

function tableau(entetes: string[], lignes: unknown[][]): string {
  if (!lignes.length) return '_Aucune._\n';
  return [`| ${entetes.join(' | ')} |`, `| ${entetes.map(() => '---').join(' | ')} |`, ...lignes.map(l => `| ${l.map(cellule).join(' | ')} |`)].join('\n') + '\n';
}

export function construireRapport(e: EntreeRapport): { contenu: Record<string, unknown>; texte: string } {
  const p = e.positions;
  const compte = (pos: Position['position']) => p.filter(x => x.position === pos).length;
  const hausses = p.filter(x => x.recommandation === 'hausse_possible').sort((a, b) => (b.effet_90j_eur ?? 0) - (a.effet_90j_eur ?? 0));
  const baisses = p.filter(x => x.recommandation === 'baisse_possible').sort((a, b) => (b.ecart_median_pct ?? 0) - (a.ecart_median_pct ?? 0));
  const horsMarche = p.filter(x => x.position === 'plus_cher' && x.recommandation !== 'baisse_possible').sort((a, b) => (b.ecart_median_pct ?? 0) - (a.ecart_median_pct ?? 0));
  const differenciation = p.filter(x => x.recommandation === 'differenciation');
  const aDocumenter = p.filter(x => x.recommandation === 'a_documenter').length;
  const marges = p.filter(x => x.marge_pct !== null);
  const potentielHausse = arr(hausses.reduce((s, x) => s + (x.effet_90j_eur ?? 0), 0));
  const coutBaisses = arr(baisses.reduce((s, x) => s + (x.effet_90j_eur ?? 0), 0));
  const parType = new Map<string, EvenementVeille[]>();
  for (const ev of e.evenements) parType.set(ev.evenement, [...(parType.get(ev.evenement) || []), ev]);
  const erreurs = e.cibles.filter(c => c.dernier_statut && c.dernier_statut !== 'ok');
  // Concurrents relevés sur 90 jours, ceux qui ont le plus de références absentes chez nous d'abord.
  const assortiments = [...(e.assortiments || [])].filter(a => a.references_90j > 0)
    .sort((a, b) => b.absents_ici - a.absents_ici || b.references_90j - a.references_90j || a.competitor_code.localeCompare(b.competitor_code));
  // Frais connus, le port le moins cher d'abord ; écart = leur port − le nôtre (négatif : ils sont moins chers).
  const portNous = e.port ?? null;
  const livraisons = [...(e.livraisons || [])].filter(l => l.frais_livraison_eur !== null || l.seuil_livraison_eur !== null)
    .sort((a, b) => (a.frais_livraison_eur ?? Infinity) - (b.frais_livraison_eur ?? Infinity) || a.competitor_code.localeCompare(b.competitor_code))
    .map(l => ({ ...l, ecart_port_eur: portNous && l.frais_livraison_eur !== null ? arr(l.frais_livraison_eur - portNous.cout) : null }));

  const synthese = {
    produits_compares: p.length,
    moins_cher: compte('moins_cher'), dans_le_marche: compte('dans_le_marche'), plus_cher: compte('plus_cher'),
    seul_en_stock: compte('seul_en_stock'), sans_comparaison: compte('sans_comparaison'),
    marge_reelle_c06: p.filter(x => x.marge_source === 'reelle_c06').length,
    marge_estimee_c06: p.filter(x => x.marge_source === 'estimee_c06').length,
    marge_estimee: p.filter(x => x.marge_source === 'estimee_cout_achat').length,
    marge_inconnue: p.filter(x => x.marge_source === 'inconnue').length,
    marge_mediane_pct: marges.length ? [...marges.map(x => x.marge_pct!)].sort((a, b) => a - b)[Math.floor(marges.length / 2)] : null,
    hausses: hausses.length, potentiel_hausses_90j_eur: potentielHausse,
    baisses: baisses.length, effet_baisses_90j_eur: coutBaisses,
    hors_marche_sans_baisse: horsMarche.length, differenciation: differenciation.length, a_documenter: aDocumenter,
    evenements: Object.fromEntries(Array.from(parType.entries()).map(([k, v]) => [k, v.length])),
    candidats: e.candidats.length, pages_en_erreur: erreurs.length,
    concurrents_assortiment: assortiments.length,
    port_moins_cher_que_nous: portNous ? livraisons.filter(l => l.ecart_port_eur !== null && l.ecart_port_eur < 0).length : null,
  };
  const ligneReco = (x: PositionNommee) => ({
    product_id: x.product_id, produit: x.nom, prix: x.notre_prix_eur, propose: x.prix_propose_eur, base: x.base_comparaison,
    ecart_median_pct: x.ecart_median_pct, median: (x.details as any)?.median ?? null, median_habituel: (x.details as any)?.median_habituel ?? null,
    marge_eur: x.marge_unitaire_eur, marge_source: x.marge_source, unites_90j: x.unites_90j, effet_90j_eur: x.effet_90j_eur, seuil_volume_pct: x.seuil_volume_pct,
    releves: x.concurrents_en_stock,
  });
  const precautions = [
    'Effets calculés à volume constant (unités vendues en ligne sur 90 jours) : une hausse fait perdre des ventes, une baisse en fait gagner ; le seuil de volume indiqué est le point où la décision ne rapporte plus rien.',
    'Aucun prix n’est modifié automatiquement : chaque proposition attend la décision du titulaire.',
    'Une promotion temporaire d’un concurrent ne justifie jamais une baisse : les baisses sont calculées sur les prix habituels.',
    'Marge « réelle » = taux de contribution C06 (Supply) des lignes vendues, toutes constatées ; « estimée C06 » = même taux quand une partie des coûts est estimée (coût moyen, forfaits, répartition comptable, hypothèses provisoires à confirmer : temps du titulaire non compté, aucun autre coût variable), ce qui peut la rendre optimiste ; « estimée coût d’achat » = prix − coût d’achat de la fiche, sans port ni frais.',
    'Publicité comparative (art. L122-1 du Code de la consommation) : vérifier les relevés et la formulation avant toute mention publique d’un prix concurrent.',
  ];
  if (e.livraisons) precautions.push('Frais de livraison : dernier tarif relevé chez chaque concurrent ; une opération ponctuelle de sa part peut l’avoir changé depuis.');

  const contenu = {
    version: 1, semaine: e.semaine, au: e.au, positions_du: e.jourPositions, genere_le: e.genereLe, synthese,
    hausses: hausses.map(ligneReco), baisses: baisses.map(ligneReco), hors_marche: horsMarche.map(ligneReco),
    differenciation: differenciation.map(x => ({ product_id: x.product_id, produit: x.nom, concurrents: x.concurrents, en_stock_ailleurs: x.concurrents_en_stock })),
    evenements: e.evenements.slice(0, 200),
    candidats: e.candidats, sources: e.sources,
    cibles_en_erreur: erreurs.map(c => ({ concurrent: c.competitor_code, url: c.url, statut: c.dernier_statut, message: c.dernier_message })),
    transmis: e.transmis, precautions,
    ...(e.assortiments ? { assortiments } : {}),
    ...(e.livraisons ? { livraisons, port: portNous } : {}),
    ...(e.indisponibles?.length ? { sections_indisponibles: e.indisponibles } : {}),
  };

  const md: string[] = [];
  md.push(`# Veille concurrentielle : semaine du ${jourFr(e.semaine)} au ${jourFr(e.au)}`, '');
  md.push(e.jourPositions ? `Positions calculées le ${jourFr(e.jourPositions)}. Rapport généré le ${e.genereLe.slice(0, 16).replace('T', ' ')} (UTC).` : 'Aucune position calculée : aucun relevé récent d’un concurrent validé.', '');
  md.push('## En bref', '');
  md.push(`- **${synthese.produits_compares}** produits comparés : ${synthese.moins_cher} moins chers que le marché, ${synthese.dans_le_marche} dans le marché, ${synthese.plus_cher} plus chers, ${synthese.seul_en_stock} seuls en stock, ${synthese.sans_comparaison} sans comparaison possible.`);
  md.push(`- Marge : ${synthese.marge_reelle_c06} produits en marge réelle (C06), ${synthese.marge_estimee_c06} en marge C06 estimée, ${synthese.marge_estimee} en marge estimée sur le coût d’achat, ${synthese.marge_inconnue} sans coût connu${synthese.marge_mediane_pct === null ? '' : ` ; marge médiane ${pct(synthese.marge_mediane_pct).replace('+', '')} du prix`}.`);
  md.push(`- **${hausses.length}** hausses possibles : **${signe(potentielHausse)}** sur 90 jours à volume constant.`);
  md.push(`- **${baisses.length}** baisses défendables (au-dessus du plancher de marge) : ${signe(coutBaisses)} sur 90 jours à volume constant, à compenser par du volume.`);
  md.push(`- ${horsMarche.length} produits plus chers que le marché sans baisse possible : à justifier (origine, fraîcheur, service) plutôt qu’à aligner.`);
  md.push(`- ${differenciation.length} produits encore en stock ici alors que des concurrents sont en rupture.`);
  md.push(`- Transmis cette semaine : ${e.transmis.supply} opportunités d’approvisionnement (Supply), ${e.transmis.marketing} opportunités marketing (Growth).`, '');

  md.push('## Recommandations de prix (décision du titulaire, jamais appliquées seules)', '');
  md.push('### Hausses possibles', '');
  md.push(tableau(['Produit', 'Prix', 'Proposé', 'Base', 'Écart au médian', 'Marge', 'Ventes 90 j', 'Effet 90 j', 'Volume perdable'],
    hausses.slice(0, LIGNES_MAX).map(x => [x.nom, eur(x.notre_prix_eur), eur(x.prix_propose_eur), BASES[x.base_comparaison], pct(x.ecart_median_pct),
      x.marge_unitaire_eur === null ? '—' : `${eur(x.marge_unitaire_eur)} (${ORIGINES_MARGE[x.marge_source]})`,
      x.unites_90j, signe(x.effet_90j_eur), x.seuil_volume_pct === null ? '—' : `${x.seuil_volume_pct.toLocaleString('fr-FR')} %`])));
  if (hausses.length > LIGNES_MAX) md.push(`_… et ${hausses.length - LIGNES_MAX} autres dans l’écran Veille._`, '');
  md.push('### Baisses défendables', '');
  md.push(tableau(['Produit', 'Prix', 'Proposé', 'Base', 'Écart au médian habituel', 'Marge après', 'Ventes 90 j', 'Effet 90 j', 'Volume à gagner'],
    baisses.slice(0, LIGNES_MAX).map(x => [x.nom, eur(x.notre_prix_eur), eur(x.prix_propose_eur), BASES[x.base_comparaison],
      (x.details as any)?.median_habituel ? pct(Math.round((x.notre_prix_eur / (x.details as any).median_habituel - 1) * 1000) / 10) : pct(x.ecart_median_pct),
      (x.details as any)?.marge_apres_eur == null ? '—' : `${eur((x.details as any).marge_apres_eur)} (${ORIGINES_MARGE[x.marge_source]})`, x.unites_90j, signe(x.effet_90j_eur),
      x.seuil_volume_pct === null ? '—' : `+${x.seuil_volume_pct.toLocaleString('fr-FR')} %`])));
  md.push('### Plus chers que le marché, sans baisse possible', '');
  md.push(tableau(['Produit', 'Prix', 'Base', 'Écart au médian', 'Motif'],
    horsMarche.slice(0, LIGNES_MAX).map(x => [x.nom, eur(x.notre_prix_eur), BASES[x.base_comparaison], pct(x.ecart_median_pct), ((x.details as any)?.motifs || []).join(' ; ')])));

  md.push('## Différenciation : concurrents en rupture', '');
  md.push(tableau(['Produit', 'Relevés', 'En stock ailleurs'], differenciation.slice(0, LIGNES_MAX).map(x => [x.nom, x.concurrents, x.concurrents_en_stock])));

  if (e.assortiments) {
    md.push('## Assortiments concurrents (90 derniers jours)', '');
    md.push(tableau(['Concurrent', 'Pays', 'Références relevées', 'En commun', 'Absentes ici', 'Nouveautés', 'En rupture', 'En promotion', 'Dernier relevé'],
      assortiments.slice(0, LIGNES_MAX).map(a => [a.competitor_nom, a.pays, a.references_90j, a.en_commun, a.absents_ici, a.nouveautes, a.en_rupture, a.en_promotion,
        a.derniere_observation ? jourFr(String(a.derniere_observation).slice(0, 10)) : '—'])));
    if (assortiments.some(a => a.absents_ici > 0)) {
      md.push('« Absentes ici » : références relevées chez le concurrent sans produit rapproché dans notre catalogue. Piste d’assortiment à examiner avec Supply, pas une décision.', '');
    }
  }

  if (e.livraisons) {
    md.push('## Frais de livraison comparés', '');
    md.push(portNous ? `Chez nous (France) : ${eur(portNous.cout)}, offerte dès ${eur(portNous.franco)}.` : 'Notre règle de port n’a pas pu être lue : écarts non calculés.', '');
    const livre: Record<string, string> = { oui: 'oui', a_confirmer: 'à confirmer', non: 'non' };
    md.push(tableau(['Concurrent', 'Pays', 'Livre en France', 'Port', 'Offerte dès', 'Écart avec nous', 'Relevé le'],
      livraisons.slice(0, LIGNES_MAX).map(l => [l.competitor_nom, l.pays, l.livre_en_france ? livre[l.livre_en_france] ?? l.livre_en_france : '—',
        eur(l.frais_livraison_eur), eur(l.seuil_livraison_eur), signe(l.ecart_port_eur), l.observe_le ? jourFr(String(l.observe_le).slice(0, 10)) : '—'])));
  }

  md.push('## Mouvements de la semaine', '');
  if (!e.evenements.length) md.push('_Aucun mouvement détecté (relevés insuffisants ou marché stable)._', '');
  for (const [type, titre] of Object.entries(EVENEMENTS)) {
    const l = parType.get(type);
    if (!l?.length) continue;
    md.push(`### ${titre} (${l.length})`, '');
    md.push(tableau(['Jour', 'Concurrent', 'Produit', 'Avant', 'Après', 'Variation'],
      l.slice(0, LIGNES_MAX).map(ev => [jourFr(ev.observe_le), ev.competitor_nom, ev.libelle, eur(ev.prix_avant), eur(ev.prix_apres), pct(ev.variation_pct)])));
  }

  md.push('## Nouveaux concurrents repérés (à examiner)', '');
  md.push(tableau(['Domaine', 'Source', 'Vu depuis', 'Vues'], e.candidats.slice(0, LIGNES_MAX).map(c => [c.domaine, c.source === 'merchant_visibilite' ? 'Google Shopping' : c.source, jourFr(c.premiere_vue), c.vues])));
  if (e.candidats.length) md.push('Un domaine ajouté reste non validé et en collecte manuelle tant que ses conditions d’utilisation n’ont pas été relues.', '');

  md.push('## Qualité des données', '');
  md.push(tableau(['Source', 'Configurée', 'Dernier succès', 'Dernière erreur'],
    e.sources.map(s => [s.source, s.configured ? 'oui' : 'non', s.last_success_at ? jourFr(s.last_success_at.slice(0, 10)) : '—', s.last_error ? s.last_error.slice(0, 100) : '—'])));
  if (erreurs.length) {
    md.push(`${erreurs.length} pages suivies en échec :`, '');
    md.push(tableau(['Concurrent', 'Page', 'Statut', 'Message'], erreurs.slice(0, LIGNES_MAX).map(c => [c.competitor_code, c.url, c.dernier_statut, c.dernier_message])));
  }
  if (e.indisponibles?.length) md.push(`Sections non lues cette semaine (base indisponible) : ${e.indisponibles.join(', ')}.`, '');
  if (aDocumenter) md.push(`${aDocumenter} produits relevés chez un concurrent sans comparaison possible (format illisible ou prix manquant) : compléter le poids de la fiche ou le relevé.`, '');

  md.push('## Précautions', '');
  precautions.forEach(x => md.push(`- ${x}`));
  md.push('');

  let texte = md.join('\n');
  if (texte.length > 60_000) texte = texte.slice(0, 59_900) + '\n\n_(rapport tronqué : détail complet dans l’écran Veille)_\n';
  return { contenu, texte };
}
