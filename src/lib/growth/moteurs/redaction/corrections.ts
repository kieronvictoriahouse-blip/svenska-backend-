import { urlProduit } from './modeles';
import type { Brouillon, ProduitRed } from './types';

/* ═══════════════════════════════════════════════════════════════
   CORRECTIONS PRÉPARÉES (tâche seo.corrections)

   Pour chaque proposition SEO ou Shopping ouverte, la fiche de travail
   tirée des seuls faits connus (Search Console, Merchant Center,
   catalogue) : le constat, ce que Google affiche, les champs de la fiche
   qui le produisent et ce qui y manque. AUCUN TITRE CONCURRENT n'est
   calculé : le titre de page vient de titreSeo (front,
   scripts/prerender-products.js) et le titre Shopping de titleOf
   (scripts/generate-shopping-feed.js), tous deux tirés de la fiche ;
   corriger la fiche suffit. Rien n'est appliqué.
   ═══════════════════════════════════════════════════════════════ */

export type PropositionLue = { id: string; type: string; subject_ref: string | null; title: string; signals: Record<string, any> };

const propre = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const couper = (s: string, n: number) => (s.length <= n ? s : s.slice(0, Math.max(0, n - 1)).replace(/\s+\S*$/, '') + '…');
const chemin = (url: string) => { try { return new URL(url).pathname || '/'; } catch { return url; } };
const sansAccent = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const MOTS_VIDES = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'en', 'et', 'a', 'au', 'aux', 'un', 'une', 'pour', 'sur']);

/** Requêtes principales d'une proposition « extrait peu cliqué » (tableau d'objets ou de chaînes). */
export function requetesDe(signals: Record<string, any>): string[] {
  const r = Array.isArray(signals.requetes) ? signals.requetes : [];
  return r.map((x: any) => propre(typeof x === 'string' ? x : x?.query ?? x?.requete ?? '')).filter(Boolean).slice(0, 8);
}

/** Mots d'une requête absents d'un texte (sans accents ni mots vides) : ce que la fiche ne dit pas. */
export function motsAbsents(requete: string, texte: string): string[] {
  const t = sansAccent(texte);
  return sansAccent(requete).split(/[^a-z0-9]+/).filter(m => m.length >= 3 && !MOTS_VIDES.has(m) && !t.includes(m));
}

/** Champs de la fiche qui produisent le titre et l'extrait, avec leur valeur actuelle. */
function champsFiche(p: ProduitRed): string[] {
  return [
    `- nom (name_fr, ${propre(p.name_fr).length} car.) : ${propre(p.name_fr) || '(vide)'}`,
    `- sous-titre (subtitle_fr) : ${propre(p.subtitle_fr) || '(vide)'}`,
    `- description (desc_fr) : ${propre(p.desc_fr).length} car.${propre(p.desc_fr) ? ` · « ${couper(propre(p.desc_fr), 120)} »` : ''}`,
    `- fabricant (manufacturer) : ${propre(p.manufacturer) || '(vide)'}`,
    `- poids (weight) : ${propre(p.weight) || '(vide)'}`,
  ];
}

/**
 * Brouillon de travail d'une proposition, ou null si le type n'en
 * prépare pas, ou si la fiche ne présente aucun manque à signaler.
 * `produits` : par identifiant en minuscules et par ses 8 premiers caractères.
 */
export function brouillonCorrection(o: PropositionLue, produits: Map<string, ProduitRed>, site: string): Brouillon | null {
  const s = o.signals || {};
  const commun = { langue: 'fr' as const, prevu_le: null };

  switch (o.type) {
    case 'seo.snippet_ctr': {
      // Fiches produit seulement : le titre et l'extrait des autres pages ne viennent pas du catalogue.
      const p = s.produit_id ? produits.get(String(s.produit_id).toLowerCase()) ?? null : null;
      if (!o.subject_ref || !p) return null;
      const req = requetesDe(s);
      const visible = `${propre(p.name_fr)} ${propre(p.subtitle_fr)}`;
      const manques = [
        ...req.slice(0, 3).map(q => ({ q, m: motsAbsents(q, visible) })).filter(x => x.m.length)
          .map(x => `la requête « ${x.q} » : ${x.m.map(m => `« ${m} »`).join(', ')} absent${x.m.length > 1 ? 's' : ''} du nom et du sous-titre`),
        !propre(p.subtitle_fr) ? 'pas de sous-titre' : '',
        propre(p.desc_fr).length < 120 ? 'description trop courte pour un extrait (moins de 120 caractères)' : '',
      ].filter(Boolean);
      if (!manques.length) return null;
      const corps = [
        `Page : ${o.subject_ref}`,
        `Constat (Search Console, ${s.periode?.du ?? '?'} → ${s.periode?.au ?? '?'}) : ${s.impressions ?? '?'} impressions, ${s.clics ?? '?'} clics, position ${s.position ?? '?'}.`,
        req.length ? `Requêtes principales : ${req.join(', ')}.` : '',
        '', 'Le titre de la page et sa description sont tirés de la fiche :', ...champsFiche(p),
        '', 'Ce qui manque :', ...manques.map(m => `- ${m}`),
        '', 'Corriger la fiche suffit : la page est régénérée au prochain passage.',
      ].filter(x => x !== '').join('\n');
      return {
        ...commun, engine: 'SEO', canal: 'seo', type: 'snippet', sujet_ref: o.subject_ref, dedupe_key: `seo:snippet:${o.subject_ref}`,
        titre: couper(`Extrait peu cliqué : ${chemin(o.subject_ref)}`, 200), corps,
        meta: { opportunite_id: o.id, page: o.subject_ref, produit: p.id, requetes: req, manques },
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
      const manques = [
        !propre(p.manufacturer) ? 'fabricant (manufacturer) vide : la marque ne peut venir que du nom' : '',
        !propre(p.weight) ? 'poids (weight) vide : le titre Shopping n’a pas de format' : '',
        propre(p.name_fr).length > 70 ? `nom long (${propre(p.name_fr).length} car.) : Google coupe le titre vers 70 caractères` : '',
        // Le sous-titre n'entre pas dans titleOf (flux) : il n'est pas un manque côté Shopping.
      ].filter(Boolean);
      if (!manques.length) return null;
      const corps = [
        `Produit : ${propre(p.name_fr)} (${urlProduit(site, p)})`,
        `Constat (Merchant Center, fiches gratuites) : ${s.impressions ?? '?'} affichages, 0 clic.`,
        `Titre affiché par Google : ${propre(s.titre_google) || '(inconnu)'}`,
        '', 'Le titre du flux est tiré de la fiche :', ...champsFiche(p),
        '', 'Ce qui manque :', ...manques.map(m => `- ${m}`),
        '', 'Corriger la fiche suffit : le flux la reprend au prochain passage.',
      ].join('\n');
      return {
        ...commun, engine: 'SHP', canal: 'merchant', type: 'fiche_merchant', sujet_ref: p.id, dedupe_key: `merchant:fiche:${p.id}`,
        titre: couper(`Google Shopping, vu sans clic : ${propre(p.name_fr)}`, 200), corps,
        meta: { opportunite_id: o.id, produit: p.id, titre_google: propre(s.titre_google) || null, manques },
      };
    }
    case 'shp.qualite':
    case 'shp.refus': {
      const offres: string[] = Array.isArray(s.offres) ? s.offres.map(String) : [];
      if (!offres.length) return null;
      const lignes = offres.map(off => {
        const p = produits.get(off.toLowerCase());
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
        sujet_ref: String(s.code ?? o.subject_ref ?? ''),
        // Le nombre de fiches fait partie de la clé : une liste qui change donne un nouveau brouillon.
        dedupe_key: `merchant:${o.type}:${s.code ?? o.subject_ref}:${s.attribut ?? '-'}:${offres.length}`,
        titre: couper(o.title, 200), corps, meta: { opportunite_id: o.id, code: s.code ?? null, attribut: s.attribut ?? null, offres },
      };
    }
    default:
      return null;
  }
}
