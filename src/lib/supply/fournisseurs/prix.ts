/* ═══════════════════════════════════════════════════════════════
   S04 · PRIX FOURNISSEURS ET COÛT RENDU

   Historique des prix en couronnes par produit et par magasin, depuis
   les tickets de caisse (purchase_tickets). Deux taux de change :
   · « estimé » : la règle du titulaire, 10,80 kr pour 1 € (prix de vente) ;
   · « réalisé » : ce qui a vraiment été débité en euros pour le ticket,
     quand le relevé est connu. Le coût réel utilise le réalisé.

   Exemple vérifié (6/12/2026) : ticket Gekås de novembre, 4 301,30 kr,
   compté 398,22 € à 10,80, remboursé 384,64 € (≈ 11,18 kr/€).
   ═══════════════════════════════════════════════════════════════ */

export const SEK_PAR_EUR_ESTIME = 10.8;

export type LigneTicket = { productId: string | null; quantite: number; prixUnitaireSek: number; ignoree?: boolean };
export type Ticket = { ref: string; magasin: string; date: string; totalSek: number; debitEur: number | null; lignes: LigneTicket[] };

export type PrixReleve = {
  productId: string;
  magasin: string;
  date: string;
  prixSek: number;
  coutEurEstime: number;
  coutEurRealise: number | null;
  change: { estime: number; realise: number | null };
  ticket: string;
};

/** Taux réalisé (kr par €) d'un ticket, si le débit en euros est connu. */
export function changeRealise(totalSek: number, debitEur: number | null): number | null {
  if (!debitEur || debitEur <= 0 || !(totalSek > 0)) return null;
  return totalSek / debitEur;
}

const r4 = (n: number) => Math.round(n * 10000) / 10000;

export function relevesPrix(tickets: Ticket[]): PrixReleve[] {
  const out: PrixReleve[] = [];
  for (const t of tickets) {
    const realise = changeRealise(t.totalSek, t.debitEur);
    for (const l of t.lignes) {
      if (l.ignoree || !l.productId || !(l.prixUnitaireSek > 0)) continue;
      out.push({
        productId: l.productId, magasin: t.magasin, date: t.date, prixSek: l.prixUnitaireSek,
        coutEurEstime: r4(l.prixUnitaireSek / SEK_PAR_EUR_ESTIME),
        coutEurRealise: realise ? r4(l.prixUnitaireSek / realise) : null,
        change: { estime: SEK_PAR_EUR_ESTIME, realise: realise ? r4(realise) : null },
        ticket: t.ref,
      });
    }
  }
  return out.sort((a, b) => a.productId.localeCompare(b.productId) || a.date.localeCompare(b.date));
}

/** Comparaison par produit : dernier prix, meilleur magasin, variation depuis le premier relevé. */
export function comparer(releves: PrixReleve[]) {
  const parP = new Map<string, PrixReleve[]>();
  for (const r of releves) parP.set(r.productId, [...(parP.get(r.productId) || []), r]);
  return Array.from(parP.entries()).map(([productId, rs]) => {
    const tries = [...rs].sort((a, b) => a.date.localeCompare(b.date));
    const dernier = tries[tries.length - 1];
    const parMagasin = new Map<string, number>();
    for (const r of tries) parMagasin.set(r.magasin, r.prixSek); // le plus récent par magasin
    const meilleur = Array.from(parMagasin.entries()).sort((a, b) => a[1] - b[1])[0];
    return {
      productId,
      dernierPrixSek: dernier.prixSek,
      dernierMagasin: dernier.magasin,
      meilleurMagasin: meilleur[0],
      meilleurPrixSek: meilleur[1],
      variation: tries[0].prixSek > 0 ? (dernier.prixSek - tries[0].prixSek) / tries[0].prixSek : null,
      releves: tries.length,
    };
  });
}

/**
 * Coût rendu en France d'une unité : prix en couronnes au change,
 * transport de la tournée au prorata de la valeur, part de la
 * rémunération d'achat, emballage. Chaque part garde son statut.
 */
export function coutRendu(o: {
  prixSek: number;
  change: number;
  partTransportEur: number | null;
  partRemunerationEur: number | null;
  partEmballageEur: number | null;
}) {
  const marchandise = o.prixSek / o.change;
  const parts = [o.partTransportEur, o.partRemunerationEur, o.partEmballageEur];
  const manquants = (['transport', 'remuneration', 'emballage'] as const).filter((_, i) => parts[i] === null);
  return {
    marchandiseEur: r4(marchandise),
    totalEur: manquants.length ? null : r4(marchandise + parts.reduce((s: number, p) => s + (p as number), 0)),
    partielEur: r4(marchandise + parts.reduce((s: number, p) => s + (p ?? 0), 0)),
    manquants,
  };
}
