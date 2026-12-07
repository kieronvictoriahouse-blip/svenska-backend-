/* ═══════════════════════════════════════════════════════════════
   RAPPORT QUOTIDIEN GROWTH (tâche rap.quotidien)

   Une photo du jour, lue dans les tables déjà tenues : ventes d'hier,
   propositions nouvelles, actions en attente de décision, brouillons à
   relire, tâches en erreur, sources périmées, dépense IA du mois. Chaque
   chiffre dit sa nature (réel, manquant). Écrit dans
   growth.rapports_quotidiens et lu dans Croissance → Rédaction : aucun
   envoi de message.
   ═══════════════════════════════════════════════════════════════ */

type Ventes = { commandes: number; total_eur: number; web?: { commandes: number; total_eur: number }; caisse?: { commandes: number; total_eur: number }; hors_eur?: number };

export type DonneesRapport = {
  jour: string;
  /** Commandes payées, web et caisse, remboursements non déduits : le périmètre est écrit avec les chiffres. */
  ventes: { hier: Ventes | null; sept_jours: Ventes | null; perimetre?: string };
  opportunites: Array<{ engine: string; nouvelles: number; ouvertes: number }>;
  actions_en_attente: number | null;
  brouillons: Array<{ canal: string; a_relire: number }>;
  taches: Array<{ code: string; statut: string | null; message: string | null; a: string | null }>;
  sources: Array<{ source: string; derniere_reussite: string | null; fraicheur_jours: number | null; configuree: boolean }>;
  ia: { depense_mois_usd: number | null; plafond_usd: number | null; actif: boolean };
};

export type Rapport = DonneesRapport & {
  alertes: string[];
  natures: Record<string, 'reel' | 'manquant'>;
};

const age = (iso: string | null, jour: string) => (iso ? Math.floor((Date.parse(jour + 'T23:59:59Z') - Date.parse(iso)) / 86_400_000) : null);

export function assemblerRapport(d: DonneesRapport): Rapport {
  const alertes: string[] = [];
  const erreurs = d.taches.filter(t => t.statut === 'erreur');
  if (erreurs.length) alertes.push(`${erreurs.length} tâche(s) en erreur : ${erreurs.map(t => t.code).join(', ')}`);
  for (const s of d.sources) {
    if (!s.configuree) continue;
    const a = age(s.derniere_reussite, d.jour);
    if (a === null || (s.fraicheur_jours !== null && a > s.fraicheur_jours)) alertes.push(`Source ${s.source} périmée (dernière réussite : ${s.derniere_reussite ?? 'jamais'})`);
  }
  const relire = d.brouillons.reduce((s, b) => s + b.a_relire, 0);
  if (relire) alertes.push(`${relire} brouillon(s) à relire`);
  if (d.actions_en_attente) alertes.push(`${d.actions_en_attente} action(s) en attente de votre décision`);
  if (d.ia.depense_mois_usd !== null && d.ia.plafond_usd && d.ia.depense_mois_usd >= 0.8 * d.ia.plafond_usd) {
    alertes.push(`Dépense IA à ${Math.round((d.ia.depense_mois_usd / d.ia.plafond_usd) * 100)} % de l’enveloppe du mois`);
  }
  return {
    ...d, alertes,
    natures: {
      ventes: d.ventes.hier ? 'reel' : 'manquant',
      actions_en_attente: d.actions_en_attente === null ? 'manquant' : 'reel',
      ia: d.ia.depense_mois_usd === null ? 'manquant' : 'reel',
    },
  };
}
