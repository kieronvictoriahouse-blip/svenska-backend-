import { propositionSnippet, titreMerchant, urlProduit } from './modeles';
import type { Brouillon, ProduitRed } from './types';

/* ═══════════════════════════════════════════════════════════════
   CORRECTIONS PRÉPARÉES (tâche seo.corrections)

   Pour chaque proposition SEO ou Shopping ouverte, la correction prête à
   appliquer, tirée des seuls faits connus (Search Console, Merchant
   Center, catalogue) : titre et description de page, démarche
   d'indexation, canonique, titre Merchant, liste des fiches à reprendre
   avec la consigne de Google. Rien n'est appliqué : le titulaire valide,
   corrige ou rejette chaque brouillon.
   ═══════════════════════════════════════════════════════════════ */

export type PropositionLue = { id: string; type: string; subject_ref: string | null; title: string; signals: Record<string, any> };

const propre = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const couper = (s: string, n: number) => (s.length <= n ? s : s.slice(0, Math.max(0, n - 1)).replace(/\s+\S*$/, '') + '…');
const chemin = (url: string) => { try { return new URL(url).pathname || '/'; } catch { return url; } };
const majuscule = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Requêtes principales d'une proposition « extrait peu cliqué » (tableau d'objets ou de chaînes). */
export function requetesDe(signals: Record<string, any>): string[] {
  const r = Array.isArray(signals.requetes) ? signals.requetes : [];
  return r.map((x: any) => propre(typeof x === 'string' ? x : x?.query ?? x?.requete ?? '')).filter(Boolean).slice(0, 8);
}

/** Titre et description pour une page sans fiche produit : autour de la première requête, rien d'inventé. */
export function snippetPage(requetes: string[]): { title: string; description: string } {
  const base = requetes[0] ? majuscule(requetes[0]) : 'Épicerie suédoise en ligne';
  return {
    title: couper(`${base} | Swedish Cravings`, 60),
    description: couper(`${base} : produits suédois sélectionnés, épicerie suédoise en ligne avec livraison en France.`, 155),
  };
}

/**
 * Brouillon de correction d'une proposition, ou null si le type n'en
 * prépare pas (ou si rien d'utile ne peut être proposé).
 * `produits` : par identifiant en minuscules ; `parOffre` : offre Merchant → produit.
 */
export function brouillonCorrection(
  o: PropositionLue, produits: Map<string, ProduitRed>, parOffre: Map<string, ProduitRed>, site: string,
): Brouillon | null {
  const s = o.signals || {};
  const produit = s.produit_id ? produits.get(String(s.produit_id).toLowerCase()) ?? null : null;
  const commun = { langue: 'fr' as const, prevu_le: null };

  switch (o.type) {
    case 'seo.snippet_ctr': {
      if (!o.subject_ref) return null;
      const req = requetesDe(s);
      const p = produit ? propositionSnippet(produit) : snippetPage(req);
      const corps = [
        `Page : ${o.subject_ref}`,
        `Constat (Search Console, ${s.periode?.du ?? '?'} → ${s.periode?.au ?? '?'}) : ${s.impressions ?? '?'} impressions, ${s.clics ?? '?'} clics, position ${s.position ?? '?'}.`,
        req.length ? `Requêtes principales : ${req.join(', ')}.` : '',
        '', `Balise title proposée (${p.title.length} car.) :`, p.title,
        '', `Meta description proposée (${p.description.length} car.) :`, p.description,
        '', 'À vérifier avant de publier : le titre et la description actuels de la page, et que la requête principale y figure.',
      ].filter(x => x !== '').join('\n');
      return {
        ...commun, engine: 'SEO', canal: 'seo', type: 'snippet', sujet_ref: o.subject_ref, dedupe_key: `seo:snippet:${o.subject_ref}`,
        titre: couper(`Titre et description : ${chemin(o.subject_ref)}`, 200), corps,
        meta: { opportunite_id: o.id, page: o.subject_ref, produit: produit?.id ?? null, title: p.title, description: p.description, requetes: req },
      };
    }
    case 'seo.indexation': {
      if (!o.subject_ref) return null;
      const corps = [
        `Page : ${o.subject_ref}`,
        `Verdict de Google (inspection du ${s.inspectee_le ?? '?'}) : ${s.verdict ?? '?'} · ${s.couverture ?? '?'}${s.indexation ? ` · ${s.indexation}` : ''}.`,
        s.produit ? `Fiche concernée : ${s.produit}.` : '',
        '', 'Correction à faire :', propre(s.action) || 'Vérifier la page et demander une nouvelle indexation.',
        '', 'Ensuite : Search Console → Inspection de l’URL → « Demander une indexation ».',
      ].filter(x => x !== '').join('\n');
      return {
        ...commun, engine: 'SEO', canal: 'seo', type: 'indexation', sujet_ref: o.subject_ref, dedupe_key: `seo:indexation:${o.subject_ref}`,
        titre: couper(o.title, 200), corps, meta: { opportunite_id: o.id, page: o.subject_ref, probleme: s.probleme ?? null },
      };
    }
    case 'seo.canonique': {
      if (!o.subject_ref) return null;
      const corps = [
        `Page : ${o.subject_ref}`,
        `Canonique déclarée : ${s.canonique_declaree ?? '?'}`,
        `Canonique retenue par Google : ${s.canonique_google ?? '?'}`,
        '', 'Correction à faire :', propre(s.action) || 'Vérifier que les deux pages ne sont pas des doublons.',
      ].join('\n');
      return {
        ...commun, engine: 'SEO', canal: 'seo', type: 'canonique', sujet_ref: o.subject_ref, dedupe_key: `seo:canonique:${o.subject_ref}`,
        titre: couper(o.title, 200), corps, meta: { opportunite_id: o.id, page: o.subject_ref, declaree: s.canonique_declaree ?? null, google: s.canonique_google ?? null },
      };
    }
    case 'shp.sans_clic': {
      const p = o.subject_ref ? produits.get(String(o.subject_ref).toLowerCase()) : null;
      if (!p) return null;
      const propose = titreMerchant(p);
      const actuel = propre(s.titre_google);
      if (!propose || propose === actuel) return null;
      const corps = [
        `Produit : ${propre(p.name_fr)} (${urlProduit(site, p)})`,
        `Constat (Merchant Center, fiches gratuites) : ${s.impressions ?? '?'} affichages, 0 clic.`,
        '', 'Titre actuel chez Google :', actuel || '(inconnu)',
        '', `Titre proposé (${propose.length} car.) :`, propose,
        '', 'Le titre du flux vient du nom de la fiche : corriger la fiche, puis le flux le reprend au prochain passage.',
      ].join('\n');
      return {
        ...commun, engine: 'SHP', canal: 'merchant', type: 'titre_merchant', sujet_ref: p.id, dedupe_key: `merchant:titre:${p.id}`,
        titre: couper(`Titre Google Shopping : ${propre(p.name_fr)}`, 200), corps,
        meta: { opportunite_id: o.id, produit: p.id, actuel: actuel || null, propose },
      };
    }
    case 'shp.qualite':
    case 'shp.refus': {
      const offres: string[] = Array.isArray(s.offres) ? s.offres.map(String) : [];
      if (!offres.length) return null;
      const lignes = offres.map(off => {
        const p = parOffre.get(off.toLowerCase());
        return p ? `- ${propre(p.name_fr)} (${urlProduit(site, p)})` : `- offre ${off} (produit introuvable dans le catalogue)`;
      });
      const corps = [
        `Problème signalé par Google : ${s.code ?? o.subject_ref ?? '?'}${s.attribut ? ` (attribut ${s.attribut})` : ''}${o.type === 'shp.refus' ? ' · produit refusé' : ' · qualité, produit encore diffusé'}.`,
        s.description ? `Description de Google : ${propre(s.description)}` : '',
        s.resolution ? `Résolution proposée par Google : ${propre(s.resolution)}` : '',
        '', `Fiches à reprendre (${offres.length}) :`, ...lignes,
      ].filter(x => x !== '').join('\n');
      return {
        ...commun, engine: 'SHP', canal: 'merchant', type: o.type === 'shp.refus' ? 'merchant_refus' : 'merchant_qualite',
        sujet_ref: String(s.code ?? o.subject_ref ?? ''), // Le nombre de fiches fait partie de la clé : une liste qui change donne un nouveau brouillon.
        dedupe_key: `merchant:${o.type}:${s.code ?? o.subject_ref}:${s.attribut ?? '-'}:${offres.length}`,
        titre: couper(o.title, 200), corps, meta: { opportunite_id: o.id, code: s.code ?? null, attribut: s.attribut ?? null, offres },
      };
    }
    default:
      return null;
  }
}
