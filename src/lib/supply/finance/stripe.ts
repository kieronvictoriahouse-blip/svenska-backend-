import { type Anomalie, cleAnomalie, versMinor } from '../commun';

/* ═══════════════════════════════════════════════════════════════
   S10 · STRIPE : CLASSER CHAQUE MOUVEMENT, RAPPROCHER LES VENTES

   Règles (mêmes que lib/odoo/stripe-mouvements.ts lignesReleve, ici en
   fonctions pures et testables) :

   · encaissement d'une commande vendue → vente web ;
   · encaissement d'une commande non retenue (test, abandon) → test ;
   · encaissement sans commande (Tap to Pay) → vente de caisse s'il
     existe une facture « Vente au marché » du même jour et du même
     montant (une facture par paiement) ; sinon test si ≤ 1 €, sinon
     « à vérifier » ;
   · un VERSEMENT (virement Stripe → banque) est un transfert entre deux
     comptes de l'entreprise : JAMAIS un chiffre d'affaires ;
   · frais : charge ; remboursement : diminue l'encaissé.
   ═══════════════════════════════════════════════════════════════ */

export type MouvementStripe = {
  id: string;
  date: string;
  type: 'encaissement' | 'remboursement' | 'virement' | 'frais' | 'ajustement';
  devise: string;
  montant: number;
  frais: number;
  commande: string | null;
};

export type VenteRetenue = { numero: string; canal: 'web' | 'caisse'; totalMinor: number };
export type FactureCaisse = { numero: string; date: string; totalMinor: number };

export type Categorie =
  | 'vente_web' | 'vente_caisse' | 'test' | 'a_verifier'
  | 'remboursement' | 'versement' | 'frais' | 'ajustement' | 'devise_etrangere';

export type MouvementClasse = MouvementStripe & {
  categorie: Categorie;
  montantMinor: number;
  fraisMinor: number;
  facture: string | null;
};

/**
 * `annulees` : commandes réelles (hors test) annulées après paiement.
 * Leur encaissement est de l'argent réel, pas un essai : « à vérifier »
 * (le remboursement doit exister), jamais « test » (contre-audit du 6/12).
 */
export function classerStripe(
  mouvements: MouvementStripe[],
  ventes: VenteRetenue[],
  facturesCaisse: FactureCaisse[],
  annulees: Set<string> = new Set(),
): MouvementClasse[] {
  const vendues = new Map(ventes.map(v => [v.numero, v]));
  const caisse = facturesCaisse.map(f => ({ ...f, prise: false }));
  const tries = [...mouvements].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  return tries.map(m => {
    const montantMinor = versMinor(m.montant);
    const fraisMinor = versMinor(m.frais || 0);
    const base = { ...m, montantMinor, fraisMinor, facture: null as string | null };
    if (m.devise !== 'EUR') return { ...base, categorie: 'devise_etrangere' as const };
    switch (m.type) {
      case 'virement': return { ...base, categorie: 'versement' as const };
      case 'frais': return { ...base, categorie: 'frais' as const };
      case 'ajustement': return { ...base, categorie: 'ajustement' as const };
      case 'remboursement': return { ...base, categorie: 'remboursement' as const };
    }
    if (m.commande) {
      if (vendues.has(m.commande)) return { ...base, categorie: 'vente_web' as const };
      return { ...base, categorie: annulees.has(m.commande) ? 'a_verifier' as const : 'test' as const };
    }
    const f = caisse.find(c => !c.prise && c.date === m.date && c.totalMinor === montantMinor);
    if (f) { f.prise = true; return { ...base, categorie: 'vente_caisse' as const, facture: f.numero }; }
    return { ...base, categorie: montantMinor <= 100 ? 'test' as const : 'a_verifier' as const };
  });
}

export type SyntheseStripe = {
  encaisseVentesMinor: number;
  parCategorie: Record<Categorie, { n: number; montantMinor: number; fraisMinor: number }>;
  fraisTotalMinor: number;
  versementsMinor: number;
  /** Toujours 0 par construction : sert de garde-fou dans les tests et à l'écran. */
  versementsComptesEnCaMinor: 0;
  soldeNetMinor: number;
  tauxFraisWeb: number | null;
};

export function synthese(classes: MouvementClasse[]): SyntheseStripe {
  const cats: Categorie[] = ['vente_web', 'vente_caisse', 'test', 'a_verifier', 'remboursement', 'versement', 'frais', 'ajustement', 'devise_etrangere'];
  const parCategorie = Object.fromEntries(cats.map(c => [c, { n: 0, montantMinor: 0, fraisMinor: 0 }])) as SyntheseStripe['parCategorie'];
  let solde = 0, frais = 0;
  for (const m of classes) {
    const p = parCategorie[m.categorie];
    p.n++; p.montantMinor += m.montantMinor; p.fraisMinor += m.fraisMinor;
    if (m.categorie === 'devise_etrangere') continue;
    // Les frais de transaction sont portés par l'encaissement ; les mouvements « frais » sont des frais autonomes (terminal…).
    frais += m.categorie === 'frais' ? Math.abs(m.montantMinor) : m.fraisMinor;
    solde += m.categorie === 'frais' ? -Math.abs(m.montantMinor) : m.montantMinor - m.fraisMinor;
  }
  const web = parCategorie.vente_web;
  return {
    encaisseVentesMinor: parCategorie.vente_web.montantMinor + parCategorie.vente_caisse.montantMinor,
    parCategorie,
    fraisTotalMinor: frais,
    versementsMinor: Math.abs(parCategorie.versement.montantMinor),
    versementsComptesEnCaMinor: 0,
    soldeNetMinor: solde,
    tauxFraisWeb: web.montantMinor > 0 ? web.fraisMinor / web.montantMinor : null,
  };
}

/**
 * Chaque vente web retenue doit avoir son encaissement, au centime.
 * Rend les écarts, les ventes sans encaissement et les encaissements
 * multiples. `explications` : écarts déjà expliqués (ex. SD-0099).
 */
export function rapprocherVentesWeb(
  classes: MouvementClasse[],
  ventes: VenteRetenue[],
  explications: Record<string, string> = {},
): { rapprochees: number; ecarts: Anomalie[]; sansEncaissement: string[] } {
  const parCommande = new Map<string, number>();
  for (const m of classes) {
    if (!m.commande || (m.categorie !== 'vente_web' && m.categorie !== 'remboursement')) continue;
    if (m.categorie === 'remboursement') continue; // les remboursements se rapprochent des avoirs, pas du total
    parCommande.set(m.commande, (parCommande.get(m.commande) || 0) + m.montantMinor);
  }
  let rapprochees = 0;
  const ecarts: Anomalie[] = [];
  const sansEncaissement: string[] = [];
  for (const v of ventes.filter(x => x.canal === 'web')) {
    const encaisse = parCommande.get(v.numero);
    if (encaisse === undefined) { sansEncaissement.push(v.numero); continue; }
    if (encaisse === v.totalMinor) { rapprochees++; continue; }
    const explique = explications[v.numero];
    ecarts.push({
      cle: cleAnomalie('ecart_encaissement', v.numero),
      type: 'ecart_encaissement',
      gravite: explique ? 'info' : 'moyenne',
      objet: `Commande ${v.numero} : encaissé différent du total${explique ? ' (expliqué)' : ''}`,
      montantMinor: Math.abs(encaisse - v.totalMinor),
      preuve: { commande: v.numero, total_minor: v.totalMinor, encaisse_minor: encaisse, explication: explique || null },
    });
  }
  return { rapprochees, ecarts, sansEncaissement };
}

/** Anomalies tirées du classement : paiements de test en mode réel, encaissements de caisse inexpliqués. */
export function anomaliesStripe(classes: MouvementClasse[]): Anomalie[] {
  const out: Anomalie[] = [];
  const aVerifier = classes.filter(m => m.categorie === 'a_verifier');
  if (aVerifier.length) {
    out.push({
      cle: cleAnomalie('encaissement_inexplique', aVerifier.map(m => m.id).sort().join(',').slice(0, 120)),
      type: 'encaissement_inexplique',
      gravite: 'moyenne',
      objet: `${aVerifier.length} encaissement(s) sans vente retenue (Tap to Pay sans facture, ou commande annulée après paiement : vérifier le remboursement)`,
      montantMinor: aVerifier.reduce((s, m) => s + m.montantMinor, 0),
      preuve: {
        mouvements: aVerifier.map(m => m.id).slice(0, 30), dates: aVerifier.map(m => m.date).slice(0, 30),
        commandes: aVerifier.map(m => m.commande).filter((c): c is string => !!c).slice(0, 30),
      },
    });
  }
  const tests = classes.filter(m => m.categorie === 'test');
  if (tests.length) {
    out.push({
      cle: cleAnomalie('test_mode_reel', tests.length, tests.reduce((s, m) => s + m.montantMinor, 0)),
      type: 'test_mode_reel',
      gravite: 'info',
      objet: `${tests.length} paiement(s) d’essai en mode réel, hors chiffre d’affaires`,
      montantMinor: tests.reduce((s, m) => s + m.montantMinor, 0),
      preuve: { mouvements: tests.map(m => m.id).slice(0, 30) },
    });
  }
  return out;
}
