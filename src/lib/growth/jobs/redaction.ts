import { demanderOuRepli } from '@/lib/ia';
import { jourParis } from '../cadence';
import { lireReglages } from '../config';
import { proposerOpportunite } from '../file';
import type { ContexteTache, ResultatTache, Tache } from '../types';
import { ajouterJours, estLot, lireRythme, planifier, presentable } from '../moteurs/redaction/calendrier';
import { brouillonCorrection } from '../moteurs/redaction/corrections';
import {
  annulerCreneau, brouillonsPresents, chargerCalendrier, chargerDonneesRapport, chargerEvenements, chargerOpportunites, chargerProduits,
  chargerRecherches, creneauxARediger, ecrireBrouillon, ecrireCreneaux, ecrireRapport, lierBrouillon,
} from '../moteurs/redaction/donnees';
import { fichesAProposer } from '../moteurs/redaction/fiches';
import { rediger } from '../moteurs/redaction/ia';
import { adressesSitemap, cheminInterne, fichesPeuLiees, liensInternes, type PageLue } from '../moteurs/redaction/maillage';
import { brouillonBlog, brouillonFiche, brouillonSocial, cheminFiche, urlProduit } from '../moteurs/redaction/modeles';
import { assemblerRapport } from '../moteurs/redaction/rapport';
import type { Canal, ProduitRed } from '../moteurs/redaction/types';

/* ═══════════════════════════════════════════════════════════════
   TÂCHES DU MODULE RÉDACTION (migration 123 · mission du 7/12, § 1)

   - red.calendrier  (BLG, quotidienne) : pose les créneaux des
     red.horizon_jours prochains jours (blog, Instagram, Facebook).
   - red.brouillons  (BLG, quotidienne) : rédige les créneaux des
     red.avance_jours prochains jours (red.brouillons_max par passage) ;
     l'IA seulement si le titulaire l'a activée, sinon le modèle.
   - seo.fiches      (SEO, quotidienne) : fiches incomplètes → propositions,
     descriptions trop courtes → brouillons de description.
   - seo.maillage    (SEO, lundi) : liens internes entrants des fiches,
     lus dans le HTML public → propositions « maillage faible ».
   - seo.corrections (SEO, quotidienne) : correction prête à appliquer
     pour chaque proposition SEO ou Shopping ouverte.
   - rap.quotidien   (ORC, quotidienne) : rapport du jour, en base.

   RIEN N'EST PUBLIÉ NI MODIFIÉ : ni le site, ni le catalogue, ni Merchant
   Center, ni un réseau social. Tout finit en brouillon ou en proposition.
   ═══════════════════════════════════════════════════════════════ */

const nombre = (v: unknown, defaut: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : defaut;
};
const siteDe = (r: Record<string, any>) => (typeof r['red.site'] === 'string' && /^https:\/\//.test(r['red.site']) ? r['red.site'] : 'https://www.swedishcravings.fr').replace(/\/$/, '');
const tempsRestant = (ctx: ContexteTache, marge = 8000) => ctx.echeance - Date.now() > marge;

/** Faits publics transmis à l'IA pour un produit : ni prix, ni stock, ni coût. */
const faitsProduit = (p: ProduitRed, site: string) => ({
  nom: p.name_fr, sous_titre: p.subtitle_fr ?? null, description: p.desc_fr ?? null, origine: estLot(p) ? null : p.origin_fr ?? null,
  format: estLot(p) ? null : p.weight ?? null, fabricant: p.manufacturer ?? null, degustation: p.usage_fr ?? null,
  conservation: p.storage_fr ?? null, lien: urlProduit(site, p),
});

/** Index des produits par identifiant et par ses 8 premiers caractères (offres Merchant) ; l'actif l'emporte. */
function indexer(produits: ProduitRed[]): Map<string, ProduitRed> {
  const index = new Map<string, ProduitRed>();
  for (const p of produits) {
    const id = p.id.toLowerCase();
    index.set(id, p);
    const deja = index.get(id.slice(0, 8));
    if (!deja || (deja.is_active !== true && p.is_active === true)) index.set(id.slice(0, 8), p);
  }
  return index;
}

/* ─── Calendrier éditorial ────────────────────────────────────── */

const calendrier: Tache = async (ctx) => {
  const r = await lireReglages(ctx.boutique);
  const jour = jourParis(ctx.maintenant);
  const horizon = nombre(r['red.horizon_jours'], 42, 7, 120);
  const repos = nombre(r['red.repos_produit_jours'], 21, 0, 180);
  const au = ajouterJours(jour, horizon - 1);
  const [produits, evenements, recherches, existants] = await Promise.all([
    chargerProduits(ctx.boutique), chargerEvenements(ctx.boutique, jour, au), chargerRecherches(ctx.boutique),
    chargerCalendrier(ctx.boutique, ajouterJours(jour, -repos)),
  ]);
  const nouveaux = planifier({
    du: jour, horizon, rythme: lireRythme(r['red.rythme']), evenements, produits, recherches, reposJours: repos,
    existants: existants.map(x => ({ dedupe_key: x.dedupe_key, jour: x.jour, produit_ids: x.produit_ids, sujet_ref: x.sujet_ref, evenement_code: x.evenement_code, canal: x.canal })),
  });
  const poses = await ecrireCreneaux(ctx.boutique, nouveaux);
  const parTheme: Record<string, number> = {};
  for (const c of nouveaux) parTheme[`theme_${c.theme}`] = (parTheme[`theme_${c.theme}`] || 0) + 1;
  return {
    statut: 'ok', message: `Calendrier du ${jour} au ${au} : ${poses} créneau(x) posé(s)`,
    compteurs: { poses, existants: existants.length, evenements: evenements.length, recherches: recherches.length, vitrine: produits.filter(presentable).length, ...parTheme },
  };
};

/* ─── Brouillons du calendrier ────────────────────────────────── */

const brouillons: Tache = async (ctx) => {
  const r = await lireReglages(ctx.boutique);
  const jour = jourParis(ctx.maintenant);
  const avance = nombre(r['red.avance_jours'], 14, 1, 60);
  const max = nombre(r['red.brouillons_max'], 6, 0, 20);
  const site = siteDe(r);
  const creneaux = await creneauxARediger(ctx.boutique, jour, ajouterJours(jour, avance), max);
  if (!creneaux.length) return { statut: 'ok', message: 'Aucun créneau à rédiger', compteurs: { rediges: 0 } };
  const [produits, evenements] = await Promise.all([chargerProduits(ctx.boutique), chargerEvenements(ctx.boutique, jour, ajouterJours(jour, avance))]);
  const parId = new Map(produits.map(p => [p.id.toLowerCase(), p]));
  const parCode = new Map(evenements.map(e => [e.code, e]));
  const c = { rediges: 0, ia: 0, modele: 0, annules: 0, cout_usd_millioniemes: 0 };
  const motifs: Record<string, number> = {};
  for (const cr of creneaux) {
    if (!tempsRestant(ctx, 20_000)) break;
    // Revérifié au moment d'écrire : un produit passé en rupture, masqué ou désactivé depuis la planification sort du créneau.
    const ps = cr.produit_ids.map(id => parId.get(id.toLowerCase())).filter((p): p is ProduitRed => !!p && presentable(p));
    const ev = cr.evenement_code ? parCode.get(cr.evenement_code) ?? null : null;
    // Plus rien à montrer : publication sociale sans produit, ou article produit sans produit (seuls l'événement et la recherche s'en passent).
    if (!ps.length && (cr.canal !== 'blog' || !['evenement', 'recherche'].includes(cr.theme))) {
      await annulerCreneau(ctx.boutique, cr.id);
      c.annules++;
      continue;
    }
    const creneau = { jour: cr.jour, canal: cr.canal as Canal, theme: cr.theme as any, titre: cr.titre, evenement_code: cr.evenement_code, produit_ids: ps.map(p => p.id), angle: cr.angle, sujet_ref: cr.sujet_ref, dedupe_key: cr.dedupe_key };
    const b = cr.canal === 'blog' ? brouillonBlog(creneau, ps, ev, site) : brouillonSocial(creneau, ps[0] ?? null, ev, site);
    const faits = {
      canal: cr.canal, theme: cr.theme, angle: cr.angle, recherche: cr.sujet_ref,
      evenement: ev ? { nom: ev.name_fr, pic: ev.date_pic, angles: ev.content_angles } : null,
      produits: ps.map(p => faitsProduit(p, site)),
    };
    const red = await rediger(ctx.boutique, b, faits, r, demanderOuRepli);
    const { id } = await ecrireBrouillon(ctx.boutique, red.brouillon, red);
    await lierBrouillon(ctx.boutique, cr.id, id);
    c.rediges++;
    if (red.source === 'ia') c.ia++; else c.modele++;
    c.cout_usd_millioniemes += Math.round(red.cout_usd * 1e6);
    if (red.motif) motifs[`motif_${red.motif}`] = (motifs[`motif_${red.motif}`] || 0) + 1;
  }
  return {
    statut: c.rediges + c.annules < creneaux.length ? 'partiel' : 'ok',
    message: `${c.rediges} brouillon(s) : ${c.ia} par l'IA, ${c.modele} par le modèle`, compteurs: { ...c, ...motifs },
  };
};

/* ─── Qualité des fiches ──────────────────────────────────────── */

const fiches: Tache = async (ctx) => {
  const r = await lireReglages(ctx.boutique);
  const jour = jourParis(ctx.maintenant);
  const descMin = nombre(r['red.fiche_desc_min'], 250, 40, 2000);
  const max = nombre(r['red.fiches_brouillons_max'], 5, 0, 30);
  const maxPropositions = nombre(r['red.fiches_propositions_max'], 20, 0, 200);
  const site = siteDe(r);
  const produits = (await chargerProduits(ctx.boutique)).filter(p => p.is_active === true);
  const incompletes = fichesAProposer(produits, descMin);
  // Les plus graves d'abord (fichesAProposer les trie), plafonnées comme les détecteurs SEO (seo.max_opportunites).
  const aProposer = incompletes.slice(0, maxPropositions);
  const expire = new Date(Date.parse(ajouterJours(jour, 14) + 'T00:00:00Z')).toISOString();
  let proposees = 0;
  for (const f of aProposer) {
    if (!tempsRestant(ctx, 15_000)) break;
    proposees++;
    const p = f.produit;
    await proposerOpportunite(ctx.boutique, {
      engine: 'SEO', type: 'seo.fiche_incomplete', subject_type: 'product', subject_ref: p.id, dedupe_key: `seo.fiche_incomplete:${p.id}`,
      title: `Fiche à compléter : ${p.name_fr || p.id} (${f.defauts.map(d => d.code.replace(/_/g, ' ')).join(', ')})`,
      signals: {
        defauts: f.defauts, gravite: f.gravite, page: urlProduit(site, p), seuil_description: descMin,
        source: 'Catalogue (fiche publique)', reference: f.defauts.some(d => d.code === 'composition_absente') ? 'Règlement (UE) 1169/2011, art. 9 et 14 (vente à distance)' : null,
        valeur: { statut: 'manquante', manque: ['effet non mesurable avant correction'] },
      },
      value_90d_eur: 0, confidence: 0.8, data_quality: 1, risk: 'R0', expires_at: expire,
    }, r);
  }
  // Descriptions trop courtes : un brouillon tiré des champs existants (et réécrit par l'IA si elle est active).
  const courtes = aProposer.filter(f => f.defauts.some(d => d.code === 'description_courte')).map(f => f.produit);
  const cles = courtes.map(p => `fiche:desc:${p.id}`);
  const deja = await brouillonsPresents(ctx.boutique, cles);
  let ecrits = 0; let ia = 0;
  for (const p of courtes) {
    if (ecrits >= max || !tempsRestant(ctx, 15_000)) break;
    if (deja.has(`fiche:desc:${p.id}`)) continue;
    const b = brouillonFiche(p);
    if (!b) continue;
    const red = await rediger(ctx.boutique, b, { produit: faitsProduit(p, site) }, r, demanderOuRepli);
    const { nouveau } = await ecrireBrouillon(ctx.boutique, red.brouillon, red);
    if (nouveau) { ecrits++; if (red.source === 'ia') ia++; }
  }
  return {
    statut: proposees < aProposer.length ? 'partiel' : 'ok',
    message: `${incompletes.length} fiche(s) à compléter sur ${produits.length} active(s), ${proposees} proposée(s)`,
    compteurs: { actives: produits.length, a_completer: incompletes.length, proposees, descriptions_courtes: courtes.length, brouillons: ecrits, brouillons_ia: ia },
  };
};

/* ─── Maillage interne ────────────────────────────────────────── */

const AGENT = 'SwedishCravingsGrowth/1.0 (maillage interne ; lecture du site public)';

async function lire(url: string): Promise<string | null> {
  try {
    const rep = await fetch(url, { headers: { 'user-agent': AGENT, accept: 'text/html,application/xml' }, signal: AbortSignal.timeout(10_000), cache: 'no-store' });
    return rep.ok ? await rep.text() : null;
  } catch { return null; }
}

const maillage: Tache = async (ctx): Promise<ResultatTache> => {
  const r = await lireReglages(ctx.boutique);
  const jour = jourParis(ctx.maintenant);
  const site = siteDe(r);
  const min = nombre(r['red.maillage_liens_min'], 2, 1, 20);
  const pagesMax = nombre(r['red.maillage_pages_max'], 250, 10, 1000);
  const racine = await lire(`${site}/sitemap.xml`);
  if (!racine) return { statut: 'erreur', message: 'Sitemap illisible' };
  let adresses = adressesSitemap(racine);
  const sousSitemaps = adresses.filter(a => /\.xml(\?|$)/i.test(a)).slice(0, 10);
  if (sousSitemaps.length) {
    adresses = adresses.filter(a => !/\.xml(\?|$)/i.test(a));
    for (const s of sousSitemaps) adresses.push(...adressesSitemap((await lire(s)) || ''));
  }
  const chemins = Array.from(new Set(adresses.map(a => cheminInterne(a, site)).filter((c): c is string => !!c))).slice(0, pagesMax);
  const pages: PageLue[] = [];
  let illisibles = 0;
  for (let i = 0; i < chemins.length && tempsRestant(ctx, 15_000); i += 8) {
    const lot = chemins.slice(i, i + 8);
    const html = await Promise.all(lot.map(c => lire(site + (c === '/' ? '/' : c))));
    lot.forEach((c, k) => { if (html[k] === null) illisibles++; else pages.push({ chemin: c, liens: liensInternes(html[k]!, site) }); });
  }
  if (pages.length < chemins.length * 0.8) {
    return { statut: 'partiel', message: `${pages.length} page(s) lue(s) sur ${chemins.length} : trop peu pour juger`, compteurs: { lues: pages.length, sitemap: chemins.length, illisibles } };
  }
  const produits = (await chargerProduits(ctx.boutique)).filter(presentable);
  const parChemin = new Map(produits.map(p => [cheminFiche(p), p]));
  // Toutes comptées ; 40 propositions au plus par passage (les moins liées d'abord).
  const toutes = fichesPeuLiees(pages, Array.from(parChemin.keys()), min);
  const faibles = toutes.slice(0, 40);
  const expire = new Date(Date.parse(ajouterJours(jour, 10) + 'T00:00:00Z')).toISOString();
  const lus = new Map(pages.map(p => [p.chemin, new Set(p.liens)]));
  for (const f of faibles) {
    const p = parChemin.get(f.chemin)!;
    // Où ajouter un lien : fiches du même rayon, lues, qui ne pointent pas encore vers elle.
    const voisines = produits.filter(q => q.id !== p.id && q.category_id && q.category_id === p.category_id)
      .map(cheminFiche).filter(c => lus.has(c) && !lus.get(c)!.has(f.chemin)).slice(0, 5);
    await proposerOpportunite(ctx.boutique, {
      engine: 'SEO', type: 'seo.maillage_faible', subject_type: 'page', subject_ref: site + f.chemin, dedupe_key: `seo.maillage_faible:${f.chemin}`,
      title: `Fiche peu liée : ${p.name_fr} (${f.sources.length} page${f.sources.length > 1 ? 's' : ''} du site pointe${f.sources.length > 1 ? 'nt' : ''} vers elle)`,
      signals: {
        liens_entrants: f.sources.length, depuis: f.sources.slice(0, 20), seuil: min, ajouter_depuis: voisines,
        action: 'Ajouter un lien vers cette fiche depuis les fiches du même rayon ci-dessous, ou depuis un article du calendrier éditorial.',
        source: `HTML public du site (${pages.length} pages du sitemap, lues le ${jour})`,
        valeur: { statut: 'manquante', manque: ['effet non mesurable avant correction'] },
      },
      value_90d_eur: 0, confidence: 0.6, data_quality: Math.round((pages.length / Math.max(1, chemins.length)) * 100) / 100, risk: 'R0', expires_at: expire,
    }, r);
  }
  return {
    statut: 'ok', message: `${pages.length} page(s) lue(s), ${toutes.length} fiche(s) sous ${min} lien(s) entrant(s) : ${faibles.length} sur ${toutes.length} proposée(s)`,
    compteurs: { sitemap: chemins.length, lues: pages.length, illisibles, fiches: parChemin.size, peu_liees: toutes.length, proposees: faibles.length },
  };
};

/* ─── Corrections SEO et Merchant préparées ───────────────────── */

const TYPES_CORRECTION = ['seo.snippet_ctr', 'seo.indexation', 'seo.canonique', 'shp.sans_clic', 'shp.qualite', 'shp.refus'];

const corrections: Tache = async (ctx) => {
  const r = await lireReglages(ctx.boutique);
  const site = siteDe(r);
  const [opps, produits] = await Promise.all([chargerOpportunites(ctx.boutique, TYPES_CORRECTION, 200), chargerProduits(ctx.boutique)]);
  const index = indexer(produits);
  const candidats = opps.map(o => brouillonCorrection(o, index, site)).filter((b): b is NonNullable<typeof b> => !!b);
  const deja = await brouillonsPresents(ctx.boutique, candidats.map(b => b.dedupe_key));
  let ecrits = 0;
  for (const b of candidats) {
    if (deja.has(b.dedupe_key) || !tempsRestant(ctx)) continue;
    const { nouveau } = await ecrireBrouillon(ctx.boutique, b, { source: 'modele', modele: null, cout_usd: 0, usage_id: null });
    if (nouveau) ecrits++;
  }
  const parType: Record<string, number> = {};
  for (const o of opps) parType[o.type] = (parType[o.type] || 0) + 1;
  return {
    statut: 'ok', message: `${ecrits} correction(s) préparée(s) sur ${opps.length} proposition(s) ouverte(s)`,
    compteurs: { propositions: opps.length, preparables: candidats.length, deja: deja.size, ecrits, ...parType },
  };
};

/* ─── Rapport quotidien ───────────────────────────────────────── */

const rapport: Tache = async (ctx) => {
  const r = await lireReglages(ctx.boutique);
  const jour = jourParis(ctx.maintenant);
  const contenu = assemblerRapport(await chargerDonneesRapport(ctx.boutique, jour, r));
  await ecrireRapport(ctx.boutique, jour, contenu as unknown as Record<string, unknown>);
  return {
    statut: 'ok', message: `Rapport du ${jour} : ${contenu.alertes.length} alerte(s)`,
    compteurs: { alertes: contenu.alertes.length, commandes_hier: contenu.ventes.hier?.commandes ?? 0, taches: contenu.taches.length },
  };
};

export const TACHES_REDACTION: Record<string, Tache> = {
  'red.calendrier': calendrier,
  'red.brouillons': brouillons,
  'seo.fiches': fiches,
  'seo.maillage': maillage,
  'seo.corrections': corrections,
  'rap.quotidien': rapport,
};
