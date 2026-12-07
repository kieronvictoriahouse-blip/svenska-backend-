/* ═══════════════════════════════════════════════════════════════
   MAILLAGE INTERNE (tâche seo.maillage, hebdomadaire)

   Lit le sitemap du site public, puis le HTML de chaque page (celui que
   Google reçoit, sans exécuter le script), et compte les liens internes
   entrants de chaque fiche produit. Une fiche active avec moins de
   seo.maillage_liens_min pages qui pointent vers elle devient une
   proposition : où ajouter des liens. Rien n'est modifié.
   ═══════════════════════════════════════════════════════════════ */

/** Chemin canonique d'un lien interne : chemin sans « / » final ; la requête n'est gardée que pour /boutique (rayons). */
export function cheminInterne(href: string, site: string): string | null {
  const h = String(href || '').trim();
  if (!h || /^(mailto:|tel:|javascript:|#)/i.test(h)) return null;
  let u: URL;
  try { u = new URL(h, site); } catch { return null; }
  const base = new URL(site);
  if (u.hostname.replace(/^www\./, '') !== base.hostname.replace(/^www\./, '')) return null;
  const chemin = (u.pathname.replace(/\/+$/, '') || '/').replace(/\.html$/, '');
  if (/\.(png|jpe?g|webp|gif|svg|css|js|xml|ico|pdf|json|txt)$/i.test(chemin)) return null;
  return chemin === '/boutique' && u.search ? `${chemin}${u.search}` : chemin;
}

/** Liens internes d'un HTML (attributs href), sans doublon. */
export function liensInternes(html: string, site: string): string[] {
  const out = new Set<string>();
  const re = /<a\b[^>]*?\shref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) { const c = cheminInterne(m[1] ?? m[2] ?? '', site); if (c) out.add(c); }
  return Array.from(out);
}

/** Adresses <loc> d'un sitemap (ou d'un index de sitemaps). */
export function adressesSitemap(xml: string): string[] {
  return Array.from(String(xml || '').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)).map(m => m[1].replace(/&amp;/g, '&'));
}

export type PageLue = { chemin: string; liens: string[] };

/** Liens entrants de chaque cible, comptés par page source distincte (une page ne compte pas pour elle-même). */
export function entrants(pages: PageLue[], cibles: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>(cibles.map(c => [c, []]));
  for (const p of pages) for (const l of Array.from(new Set(p.liens))) {
    if (l !== p.chemin && out.has(l)) out.get(l)!.push(p.chemin);
  }
  return out;
}

/** Fiches sous le seuil, de la moins liée à la plus liée. */
export function fichesPeuLiees(pages: PageLue[], cibles: string[], min: number): Array<{ chemin: string; sources: string[] }> {
  return Array.from(entrants(pages, cibles).entries())
    .filter(([, s]) => s.length < min)
    .map(([chemin, sources]) => ({ chemin, sources: sources.sort() }))
    .sort((a, b) => a.sources.length - b.sources.length || a.chemin.localeCompare(b.chemin));
}
