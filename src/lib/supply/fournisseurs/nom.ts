/* ═══════════════════════════════════════════════════════════════
   NOMS DE MAGASINS ET DE FOURNISSEURS (pur)

   La fiche fournisseur du back-office s'appelle « GEKAS », le ticket
   peut dire « Gekås Ullared », l'assistant tape « Gekås » ou « gekas ».
   Une comparaison SQL `ilike` ignore la casse, pas les accents : « Gekås% »
   ne trouve pas « GEKAS » (correctif opérationnel du 8/12, point 5).
   On compare donc des noms « pliés » : sans accents, en minuscules,
   ponctuation remplacée par une espace.
   ═══════════════════════════════════════════════════════════════ */

/** « Gekås Ullared » → « gekas ullared » ; « ICA Maxi (Ullared) » → « ica maxi ullared ». */
export function plier(s: unknown): string {
  return String(s ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Deux libellés désignent la même enseigne si, pliés, ils sont égaux ou si l'un
 * commence par l'autre suivi d'un mot (« gekas ullared » / « gekas ») ; 3 caractères
 * au moins. Mot entier : « normalt » n'est pas « normal », « ica maxi » n'est pas
 * « ica supermarket ».
 */
export function memeEnseigne(a: unknown, b: unknown): boolean {
  const x = plier(a), y = plier(b);
  if (x.length < 3 || y.length < 3) return false;
  return x === y || x.startsWith(y + ' ') || y.startsWith(x + ' ');
}

export type PrixTicket = { product_id: string; magasin: string | null; prix_sek: number | string | null; releve_le: string | null };
export type SourceTicket = { sup: string; sek: number | null; releve_le: string | null };

/**
 * Prix relevés sur ticket (supply.prix_fournisseurs) rapprochés des fiches
 * fournisseurs : le magasin du ticket doit correspondre à UNE seule fiche
 * (memeEnseigne) ; aucune ou plusieurs = « non rapproché », jamais deviné.
 * Lignes attendues du plus récent au plus ancien : on garde le dernier prix
 * par produit et par fournisseur. Aucun coût n'est fabriqué : seul le prix en
 * couronnes relevé est rendu (null s'il n'est pas positif).
 */
export function rapprocherPrixTickets(lignes: PrixTicket[], fiches: Array<{ id: string; nom: string }>) {
  const parProduit: Record<string, SourceTicket[]> = {};
  const nonRapproches = new Set<string>();
  for (const l of lignes) {
    if (!l?.product_id) continue;
    const f = fiches.filter(x => memeEnseigne(l.magasin, x.nom));
    if (f.length !== 1) { nonRapproches.add(String(l.magasin ?? '')); continue; }
    const liste = parProduit[l.product_id] || (parProduit[l.product_id] = []);
    if (liste.some(s => s.sup === f[0].id)) continue;
    const sek = Number(l.prix_sek);
    liste.push({ sup: f[0].id, sek: Number.isFinite(sek) && sek > 0 ? sek : null, releve_le: l.releve_le ?? null });
  }
  return { parProduit, nonRapproches: Array.from(nonRapproches).sort() };
}

/**
 * Fournisseurs actifs qui correspondent à une saisie : nom identique une fois
 * plié d'abord (« Gekås » → « GEKAS », seul), sinon ceux dont le nom plié
 * commence par la saisie, sinon ceux dont un mot commence par la saisie
 * (« Ullared » → « Gekås Ullared »). Plusieurs résultats = ambigu : à
 * l'appelant de demander de préciser, jamais de choix silencieux.
 */
export function choisirFournisseurs<T extends { company?: string | null }>(liste: T[], saisie: unknown): T[] {
  const q = plier(saisie);
  if (q.length < 3) return [];
  const exacts = liste.filter(f => plier(f.company) === q);
  if (exacts.length) return exacts;
  const debut = liste.filter(f => plier(f.company).startsWith(q));
  if (debut.length) return debut;
  // Nom du magasin tel qu'écrit sur le ticket (« Gekås Ullared ») : la fiche dont il commence par le nom (« GEKAS »).
  const enseigne = liste.filter(f => memeEnseigne(saisie, f.company));
  if (enseigne.length) return enseigne;
  return liste.filter(f => plier(f.company).split(' ').some(m => m.startsWith(q)));
}
