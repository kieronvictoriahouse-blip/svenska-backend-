/* ═══════════════════════════════════════════════════════════════
   S04 · PRIX FOURNISSEURS ET COÛT RENDU

   Historique des prix en couronnes par produit et par magasin, depuis
   les tickets de caisse (purchase_tickets). Deux taux de change :
   · « estimé » : la règle du titulaire, 10,80 kr pour 1 € (prix de vente) ;
   · « réalisé » : ce qui a vraiment été débité en euros pour le ticket,
     quand le relevé est connu. Le coût réel utilise le réalisé.

   Exemple vérifié (6/12/2026) : un ticket Gekås de novembre, compté à
   10,80 et remboursé au change bancaire, ressort à ≈ 11,18 kr/€.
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

/* ── Alimentation de supply.prix_fournisseurs ─────────────────────
   Deux sources, chacune avec sa référence :
   · « ticket » : tickets de caisse validés (purchase_tickets), prix payé
     en caisse moms comprise, change du ticket (kr par €) ;
   · « assistant » : relevés de prix saisis en Suède sur /inkop (type
     prix, produit reconnu). Le magasin n'y est pas saisi : « non précisé ».
   Le change « réalisé » reste vide : le débit bancaire n'est pas lu. */

export type TicketBrut = {
  id: string; store: string | null; purchased_at: string | null; currency: string | null;
  exchange_rate: number | string | null; status: string | null; lines: unknown;
};
export type SaisiePrixBrute = { cle_client: string; type: string; product_id: string | null; valeur: number | string | null; unite: string | null; saisie_le: string };
export type LignePrixFournisseur = {
  product_id: string; magasin: string; releve_le: string; prix_sek: number;
  change_estime: number; change_realise: null; source: 'ticket' | 'assistant'; source_ref: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const r2 = (n: number) => Math.round(n * 100) / 100;

function lignesDuTicket(lines: unknown): any[] {
  if (Array.isArray(lines)) return lines;
  if (typeof lines === 'string') { try { const v = JSON.parse(lines); return Array.isArray(v) ? v : []; } catch { return []; } }
  return [];
}

/** Change du ticket en kr par € (exchange_rate y est en € par kr) ; hors de 5–20 kr/€, la règle 10,80. */
function changeDuTicket(rate: unknown): number {
  const r = Number(rate);
  const kr = r > 0 ? 1 / r : NaN;
  return kr >= 5 && kr <= 20 ? r4(kr) : SEK_PAR_EUR_ESTIME;
}

export function lignesPrixFournisseurs(tickets: TicketBrut[], saisies: SaisiePrixBrute[], jourDe: (horodatage: string) => string): LignePrixFournisseur[] {
  const parCle = new Map<string, { l: LignePrixFournisseur; somme: number; qte: number }>();
  const ajoute = (l: LignePrixFournisseur, qte: number) => {
    // Même produit deux fois sur un ticket : prix moyen pondéré (une ligne par clé primaire).
    const k = [l.product_id, l.magasin, l.releve_le, l.source_ref].join('|');
    const e = parCle.get(k);
    if (e) { e.somme += l.prix_sek * qte; e.qte += qte; e.l.prix_sek = r2(e.somme / e.qte); }
    else parCle.set(k, { l, somme: l.prix_sek * qte, qte });
  };
  for (const t of tickets) {
    if (t.status !== 'validated' || !t.purchased_at || String(t.currency || 'SEK').toUpperCase() !== 'SEK') continue;
    const change = changeDuTicket(t.exchange_rate);
    const magasin = String(t.store || '').trim().slice(0, 120) || 'non précisé';
    for (const x of lignesDuTicket(t.lines)) {
      const prix = Number(x?.unit_sek);
      if (x?.ignored || typeof x?.product_id !== 'string' || !UUID.test(x.product_id) || !(prix > 0)) continue;
      ajoute({
        product_id: x.product_id, magasin, releve_le: String(t.purchased_at).slice(0, 10), prix_sek: r2(prix),
        change_estime: change, change_realise: null, source: 'ticket', source_ref: t.id,
      }, Math.max(1, Math.round(Number(x.qty) || 1)));
    }
  }
  for (const s of saisies) {
    const prix = Number(s.valeur);
    if (s.type !== 'prix' || s.unite !== 'sek' || !s.product_id || !UUID.test(s.product_id) || !(prix > 0)) continue;
    ajoute({
      product_id: s.product_id, magasin: 'non précisé', releve_le: jourDe(s.saisie_le), prix_sek: r2(prix),
      change_estime: SEK_PAR_EUR_ESTIME, change_realise: null, source: 'assistant', source_ref: s.cle_client,
    }, 1);
  }
  return Array.from(parCle.values()).map(e => e.l);
}

/** Relevés stockés → format de comparer(). */
export function relevesDeLignes(lignes: Array<{ product_id: string; magasin: string; releve_le: string; prix_sek: number | string; change_estime: number | string; change_realise: number | string | null; source_ref: string }>): PrixReleve[] {
  return lignes.map(l => {
    const prix = Number(l.prix_sek), est = Number(l.change_estime), real = l.change_realise === null ? null : Number(l.change_realise);
    return {
      productId: l.product_id, magasin: l.magasin, date: String(l.releve_le).slice(0, 10), prixSek: prix,
      coutEurEstime: r4(prix / est), coutEurRealise: real ? r4(prix / real) : null,
      change: { estime: est, realise: real }, ticket: l.source_ref,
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
