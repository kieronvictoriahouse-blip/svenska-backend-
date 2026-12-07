import { estLot } from './calendrier';
import type { Brouillon, Creneau, EvenementCal, ProduitRed } from './types';

/* ═══════════════════════════════════════════════════════════════
   MODÈLES DÉTERMINISTES (repli de la passerelle IA)

   Textes tirés des SEULES données du catalogue : aucun prix, aucune
   promotion, aucune allégation de santé ou nutritionnelle, aucun
   superlatif invérifiable, aucune donnée personnelle. Ce sont des
   brouillons : le titulaire les relit, les corrige et décide.
   ═══════════════════════════════════════════════════════════════ */

const propre = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const couper = (s: string, n: number) => (s.length <= n ? s : s.slice(0, Math.max(0, n - 1)).replace(/\s+\S*$/, '') + '…');
const nomCourt = (p: ProduitRed) => propre(p.name_fr).split(/\s+[–—-]\s+/)[0];
const phrase = (s: string) => { const t = propre(s); return !t ? '' : /[.!?…]$/.test(t) ? t : t + '.'; };

export const urlProduit = (site: string, p: ProduitRed) => `${site.replace(/\/$/, '')}/produit/${p.slug}`;
export const avecSuivi = (url: string, source: string, campagne: string) =>
  `${url}${url.includes('?') ? '&' : '?'}utm_source=${encodeURIComponent(source)}&utm_medium=social&utm_campaign=${encodeURIComponent(campagne)}`;

export function slugArticle(titre: string): string {
  return propre(titre).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70).replace(/-+$/, '') || 'article';
}

/** Paragraphe d'un produit, en clair : sous-titre, origine, poids (sauf lot), usage. */
export function paragrapheProduit(p: ProduitRed, site: string): string {
  const morceaux = [
    `**[${propre(p.name_fr)}](${urlProduit(site, p)})**`,
    phrase(p.subtitle_fr || ''),
    p.origin_fr && !estLot(p) ? `Origine : ${propre(p.origin_fr)}.` : '',
    p.weight && !estLot(p) ? `Format : ${propre(p.weight)}.` : '',
    phrase(couper(propre(p.usage_fr), 280)),
  ];
  return morceaux.filter(Boolean).join(' ');
}

const HASHTAGS_BASE = ['#suede', '#sweden', '#swedishcandy', '#fika', '#epiceriesuedoise'];
export function hashtags(p: ProduitRed | null, ev: EvenementCal | null): string[] {
  const t = new Set(HASHTAGS_BASE);
  if (ev) t.add('#' + slugArticle(ev.name_fr).replace(/-/g, ''));
  for (const x of (p?.tags || []).slice(0, 6)) {
    const h = slugArticle(String(x)).replace(/-/g, '');
    if (h.length >= 3 && h.length <= 24 && !/^(box|masquerupture|format)/.test(h)) t.add('#' + h);
  }
  return Array.from(t).slice(0, 10);
}

/** Article de blog (créneau du calendrier) : introduction, un paragraphe par produit, liens internes. */
export function brouillonBlog(c: Creneau, produits: ProduitRed[], ev: EvenementCal | null, site: string): Brouillon {
  const intro = c.theme === 'evenement' && ev
    ? `${ev.name_fr} approche. ${phrase(ev.content_angles?.[0] || '')} Voici quelques idées venues de Suède, à retrouver dans la boutique.`
    : c.theme === 'recherche'
      ? `Vous êtes nombreux à chercher « ${c.sujet_ref} ». Voici ce qu’il faut savoir, et ce que vous trouverez chez Swedish Cravings.`
      : `Une sélection de la boutique, avec ce qu’il faut savoir pour bien la choisir.`;
  const corps = [
    `# ${c.titre}`, '', phrase(intro), '',
    ...produits.flatMap(p => [`## ${nomCourt(p)}`, '', paragrapheProduit(p, site), '']),
    c.theme === 'recherche' && !produits.length ? '_À compléter : réponse à la recherche, sources vérifiées, produits liés._\n' : '',
    `[Voir toute la boutique](${site.replace(/\/$/, '')}/boutique)`,
  ].filter(x => x !== undefined).join('\n').trim();
  const description = couper(propre(intro), 155);
  return {
    engine: 'BLG', canal: 'blog', type: c.theme === 'recherche' ? 'article_seo' : c.theme === 'evenement' ? 'article_saisonnier' : 'article_produit',
    sujet_ref: c.sujet_ref || c.evenement_code || produits[0]?.id || null, dedupe_key: `red:${c.dedupe_key}`,
    titre: couper(c.titre, 200), corps, langue: 'fr', prevu_le: c.jour,
    meta: {
      creneau: c.dedupe_key, slug: slugArticle(c.titre), meta_title: couper(c.titre, 60), meta_description: description,
      liens_internes: produits.map(p => urlProduit(site, p)), produits: produits.map(p => p.id), evenement: c.evenement_code,
      requete: c.theme === 'recherche' ? c.sujet_ref : null,
    },
  };
}

/** Publication Instagram ou Facebook (créneau du calendrier) : légende, mots-dièse, visuel, lien suivi. */
export function brouillonSocial(c: Creneau, produit: ProduitRed | null, ev: EvenementCal | null, site: string): Brouillon {
  const canal = c.canal === 'facebook' ? 'facebook' : 'instagram';
  const lien = produit ? avecSuivi(urlProduit(site, produit), canal, `cal-${c.jour}`) : avecSuivi(`${site.replace(/\/$/, '')}/boutique`, canal, `cal-${c.jour}`);
  const accroche = c.theme === 'evenement' && ev ? `${ev.name_fr} 🇸🇪` : c.titre;
  const lignes = [
    accroche, '',
    produit ? phrase(produit.subtitle_fr || nomCourt(produit)) : '',
    produit?.usage_fr ? phrase(couper(propre(produit.usage_fr), 220)) : '',
    produit?.origin_fr && !estLot(produit) ? `Origine : ${propre(produit.origin_fr)}.` : '',
    '', canal === 'instagram' ? 'Lien dans la bio.' : `À découvrir : ${lien}`,
    '', hashtags(produit, ev).join(' '),
  ];
  const corps = lignes.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return {
    engine: 'CSE', canal, type: `post_${c.theme}`, sujet_ref: produit?.id || c.evenement_code || null, dedupe_key: `red:${c.dedupe_key}`,
    titre: couper(c.titre, 200), corps: couper(corps, canal === 'instagram' ? 2200 : 5000), langue: 'fr', prevu_le: c.jour,
    meta: {
      creneau: c.dedupe_key, image_url: produit?.image_url || null, lien, hashtags: hashtags(produit, ev),
      produits: produit ? [produit.id] : [], evenement: c.evenement_code,
    },
  };
}

/** Description de fiche (français) à partir des champs existants : aucun fait ajouté. */
export function brouillonFiche(p: ProduitRed): Brouillon | null {
  const morceaux = [
    phrase(p.subtitle_fr || ''),
    p.manufacturer ? `Fabriqué par ${propre(p.manufacturer)}.` : '',
    p.origin_fr && !estLot(p) ? `Origine : ${propre(p.origin_fr)}.` : '',
    phrase(p.desc_fr || ''),
    p.usage_fr ? `Comment le déguster : ${phrase(propre(p.usage_fr)).replace(/^./, m => m.toLowerCase())}` : '',
    p.storage_fr ? `Conservation : ${phrase(propre(p.storage_fr)).replace(/^./, m => m.toLowerCase())}` : '',
  ].filter(Boolean);
  const corps = morceaux.join(' ').trim();
  if (corps.length < 40) return null;
  return {
    engine: 'SEO', canal: 'fiche', type: 'description_fiche', sujet_ref: p.id, dedupe_key: `fiche:desc:${p.id}`,
    titre: couper(`Description : ${propre(p.name_fr)}`, 200), corps: couper(corps, 2000), langue: 'fr', prevu_le: null,
    meta: { produit: p.id, slug: p.slug, actuelle: propre(p.desc_fr).slice(0, 2000), longueur_actuelle: propre(p.desc_fr).length },
  };
}

/** Titre et description de page (≤ 60 et ≤ 155 caractères) pour une page peu cliquée. */
export function propositionSnippet(p: ProduitRed): { title: string; description: string } {
  const poids = p.weight && !estLot(p) ? ` ${propre(p.weight)}` : '';
  const title = couper(`${nomCourt(p)}${poids} | Swedish Cravings`, 60);
  const base = propre(p.subtitle_fr) || propre(p.desc_fr);
  const description = couper(`${base ? phrase(base) + ' ' : ''}Épicerie suédoise en ligne, livraison en France.`, 155);
  return { title, description };
}

/** Titre Merchant : marque, nom, format, origine saisie ; 150 caractères au plus. Rien d'inventé. */
export function titreMerchant(p: ProduitRed): string {
  const marque = propre(p.manufacturer);
  const nom = propre(p.name_fr);
  const debut = marque && !nom.toLowerCase().includes(marque.toLowerCase()) ? `${marque} ${nom}` : nom;
  const poids = p.weight && !estLot(p) ? ` – ${propre(p.weight)}` : '';
  const origine = p.origin_fr && !estLot(p) ? ` – ${propre(p.origin_fr)}` : '';
  return couper(`${debut}${poids}${origine}`, 150);
}
