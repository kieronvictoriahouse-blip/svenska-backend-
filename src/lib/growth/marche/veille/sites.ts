import { cleValide, normaliserSujet } from '../normaliser';
import { lireOffre } from './offre';
import { robotsDepuisStatut, type RobotsLu } from './robots';

/* ═══════════════════════════════════════════════════════════════
   COLLECTE AUTOMATIQUE DES PAGES PRODUIT CONCURRENTES

   Lit SEULEMENT les pages enregistrées (growth.competitor_cibles) des
   concurrents dont la collecte est autorisée en base (validé, conditions
   « auto_possible », autorisation datée du titulaire). Jamais de
   parcours, de recherche ni de page de liste.

   - robots.txt lu au début de chaque passage, respecté page par page ;
   - délai entre deux pages : le plus long de robots.txt et de la base ;
   - aucune redirection suivie hors du domaine du concurrent ;
   - pages de 3 Mo au plus ; 20 s par page au plus ;
   - en-tête User-Agent qui se déclare robot, avec une adresse de contact
     (usage des robots : un site peut signaler un problème au lieu de
     bloquer ; contre-revue Growth du 07/12/2026). Le concurrent voit
     donc que la lecture vient de la boutique. Réglable par la variable
     MIE_VEILLE_USER_AGENT ; robots.txt est lu sur le jeton « MIE-Veille ».
   ═══════════════════════════════════════════════════════════════ */

export const AGENT_DEFAUT = 'MIE-Veille/1.0 (+https://www.swedishcravings.fr/contact.html)';
const TAILLE_MAX = 3_000_000;
const DELAI_PAGE_MS = 20_000;

export type ReponseSite = { status: number; headers: { get(nom: string): string | null }; text(): Promise<string> };
export type FetchSite = (url: string, init: { headers: Record<string, string>; redirect: 'manual'; signal?: AbortSignal }) => Promise<ReponseSite>;

export type ConcurrentAuto = { code: string; domaine: string; delai_entre_pages_s: number };
export type Cible = { id: number; competitor_code: string; url: string; product_id: string | null; sujet_cle: string | null };
export type EtatCible = { id: number; statut: 'ok' | 'robots' | 'erreur' | 'sans_donnees' | 'hors_domaine'; message: string | null };
export type ObservationAuto = {
  competitor_code: string; observe_le: string; type: 'produit'; sujet_cle: string; libelle: string; gtin: string | null;
  prix_eur: number; prix_barre_eur: number | null; disponible: boolean | null; url: string; product_id: string | null;
  quantite_nette: number | null; unite_nette: 'g' | 'ml' | null; origine: 'auto'; nouveaute: false;
};

export type ResultatSites = {
  observations: ObservationAuto[];
  etats: EtatCible[];
  robots: Record<string, { resume: string; lisible: boolean }>;
  restantes: number;
};

export function hoteAutorise(url: string, domaine: string): boolean {
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase();
    return u.protocol === 'https:' && (h === domaine || h.endsWith('.' + domaine));
  } catch { return false; }
}

async function lirePage(f: FetchSite, url: string, agent: string, domaine: string): Promise<{ status: number; texte: string; finale: string }> {
  let courante = url;
  for (let i = 0; i < 2; i++) {
    const r = await f(courante, { headers: { 'user-agent': agent, accept: 'text/html,application/xhtml+xml' }, redirect: 'manual', signal: AbortSignal.timeout(DELAI_PAGE_MS) });
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get('location');
      const suivante = loc ? new URL(loc, courante).toString() : '';
      if (!suivante || !hoteAutorise(suivante, domaine)) return { status: r.status, texte: '', finale: suivante };
      courante = suivante;
      continue;
    }
    const taille = Number(r.headers.get('content-length'));
    if (Number.isFinite(taille) && taille > TAILLE_MAX) return { status: 413, texte: '', finale: courante };
    const texte = await r.text();
    return { status: r.status, texte: texte.length > TAILLE_MAX ? '' : texte, finale: courante };
  }
  return { status: 310, texte: '', finale: courante };
}

/**
 * Un passage de collecte. S'arrête avant `finAvant` (ms) ou après
 * `pagesMax` pages ; les pages non lues sont comptées dans `restantes`
 * et passent en tête au prochain passage (les plus anciennes d'abord).
 */
export async function collecterSites(
  dep: { fetch: FetchSite; maintenant: () => number; attendre: (ms: number) => Promise<void>; agent?: string },
  concurrents: ConcurrentAuto[], cibles: Cible[],
  o: { jour: string; finAvant: number; pagesMax: number; tauxSek: number },
): Promise<ResultatSites> {
  const agent = dep.agent || AGENT_DEFAUT;
  const sortie: ResultatSites = { observations: [], etats: [], robots: {}, restantes: 0 };
  let pages = 0;
  for (const c of concurrents) {
    const siennes = cibles.filter(x => x.competitor_code === c.code);
    if (!siennes.length) continue;
    if (pages >= o.pagesMax || dep.maintenant() >= o.finAvant) { sortie.restantes += siennes.length; continue; }
    let robots: RobotsLu;
    try {
      const r = await lirePage(dep.fetch, `https://${c.domaine}/robots.txt`, agent, c.domaine);
      robots = robotsDepuisStatut(r.status, r.texte, agent);
    } catch (e: any) {
      robots = robotsDepuisStatut(0, '', agent);
      robots.resume = `robots.txt injoignable (${String(e?.message || e).slice(0, 80)}) : aucune page lue`;
    }
    sortie.robots[c.code] = { resume: robots.resume, lisible: robots.lisible };
    const delaiMs = 1000 * Math.max(c.delai_entre_pages_s, robots.delaiS ?? 0, 5);
    let precedente = dep.maintenant();
    for (const cible of siennes) {
      if (!hoteAutorise(cible.url, c.domaine)) { sortie.etats.push({ id: cible.id, statut: 'hors_domaine', message: `Adresse hors de ${c.domaine}` }); continue; }
      const chemin = (() => { const u = new URL(cible.url); return u.pathname + u.search; })();
      if (!robots.lisible || !robots.autorise(chemin)) { sortie.etats.push({ id: cible.id, statut: 'robots', message: robots.resume.slice(0, 300) }); continue; }
      const attente = Math.max(0, precedente + delaiMs - dep.maintenant());
      if (pages >= o.pagesMax || dep.maintenant() + attente >= o.finAvant) { sortie.restantes++; continue; }
      if (attente) await dep.attendre(attente);
      pages++;
      try {
        const r = await lirePage(dep.fetch, cible.url, agent, c.domaine);
        precedente = dep.maintenant();
        if (r.status !== 200) {
          sortie.etats.push({ id: cible.id, statut: r.status >= 300 && r.status < 400 ? 'hors_domaine' : 'erreur', message: `HTTP ${r.status}${r.finale && r.finale !== cible.url ? ` → ${r.finale.slice(0, 150)}` : ''}` });
          continue;
        }
        const offre = lireOffre(r.texte);
        if (!offre) { sortie.etats.push({ id: cible.id, statut: 'sans_donnees', message: 'Aucune offre structurée (schema.org) sur la page' }); continue; }
        const conversion = offre.devise === 'EUR' ? 1 : offre.devise === 'SEK' ? o.tauxSek : null;
        if (conversion === null) { sortie.etats.push({ id: cible.id, statut: 'sans_donnees', message: `Devise non prise en charge : ${offre.devise}` }); continue; }
        const sujet = cible.sujet_cle || normaliserSujet(offre.nom).cle;
        if (!cleValide(sujet || '')) { sortie.etats.push({ id: cible.id, statut: 'sans_donnees', message: 'Nom de produit inexploitable' }); continue; }
        const arr = (x: number) => Math.round(x * conversion * 100) / 100;
        sortie.observations.push({
          competitor_code: c.code, observe_le: o.jour, type: 'produit', sujet_cle: sujet, libelle: (offre.nom || sujet).slice(0, 300),
          gtin: offre.gtin, prix_eur: arr(offre.prix), prix_barre_eur: offre.prixBarre === null ? null : arr(offre.prixBarre),
          disponible: offre.disponible, url: cible.url, product_id: cible.product_id,
          quantite_nette: offre.quantite?.quantite ?? null, unite_nette: offre.quantite?.unite ?? null, origine: 'auto', nouveaute: false,
        });
        sortie.etats.push({ id: cible.id, statut: 'ok', message: offre.devise === 'SEK' ? `Prix en SEK converti (× ${o.tauxSek})` : null });
      } catch (e: any) {
        precedente = dep.maintenant();
        sortie.etats.push({ id: cible.id, statut: 'erreur', message: String(e?.message || e).slice(0, 300) });
      }
    }
  }
  return sortie;
}
