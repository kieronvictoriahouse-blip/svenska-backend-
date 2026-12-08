import { createHash } from 'crypto';
import { POST as routePageCreer } from '@/app/api/pages/route';
import { PUT as routeProduitMaj } from '@/app/api/products/[id]/route';
import { GET as routeBrouillonLire, PATCH as routeBrouillonDecider } from '@/app/api/growth/redaction/[id]/route';
import { SLUG } from '@/lib/fiche-produit';
import { BACK_OFFICE_SEULEMENT, declarerTypeAction, preparerAction } from '../actions';
import { S } from '../schema';
import type { ContexteOutil, Outil, Pont } from '../types';
import { ErreurOutil } from '../types';
import { jourParis, lu, UUID_RE, voirFinance } from './communs';
import { coutAConfirmation } from './catalogue';
import { controleCampagne, rejouerOffre, verdictPublic } from './marketing';

/* ═══════════════════════════════════════════════════════════════════
   Lot 5 — Catalogue, prix, promotions et contenus

   · Prix groupés : plusieurs prix en UNE action (un résumé, une
     confirmation), chacun contrôlé comme produit_preparer_prix (jamais
     sous le coût connu) ; variation au-delà de ±50 % refusée ici.
   · Catégorie d'une fiche : route de mise à jour existante.
   · Promotion produit (remise en % datée) : jamais sous le coût d'achat,
     coût inconnu = refus, puis garde-fou de rentabilité Conversion rejoué
     sur les commandes récentes qui contiennent ces produits.
   · Article validé → page du site (/pages/<slug>) par la route Pages,
     puis brouillon marqué « publié » dans Rédaction.
   Prix groupés, promotions et publication : confirmation depuis le
   back-office seulement. Aucun type n'est délégable.
   ═══════════════════════════════════════════════════════════════════ */

const VARIATION_MAX = 0.5;
const empreinte = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 32);

async function majProduit(pont: Pont, id: string, champs: Record<string, unknown>) {
  const r = await pont.appeler(routeProduitMaj, { methode: 'PUT', chemin: `/api/products/${id}`, params: { id }, corps: champs });
  if (r.statut >= 400) throw new Error(String(r.json?.error || `mise à jour refusée (${r.statut})`).slice(0, 200));
}

async function lireProduits(db: any, ids: string[]): Promise<any[]> {
  if (ids.some(id => !UUID_RE.test(id))) throw new ErreurOutil('Identifiant produit invalide');
  const rows = (lu(await db.from('products').select('id, name_fr, price, cost_price, category_id, is_active, discount_type, discount_value, discount_start, discount_end').in('id', ids), 'produits') as any[]) || [];
  if (rows.length !== new Set(ids).size) throw new ErreurOutil('Produit introuvable dans la liste.', 'introuvable');
  return rows;
}

const versionPrixGroupe = (rows: any[]) => 'prixg:' + empreinte(rows.map(r => [r.id, Number(r.price).toFixed(2)]).sort());
const champsRemise = (p: any) => [p.discount_type ?? null, p.discount_value === null || p.discount_value === undefined ? null : Number(p.discount_value), p.discount_start ?? null, p.discount_end ?? null];
const versionPromo = (rows: any[]) => 'promo:' + empreinte(rows.map(r => [r.id, Number(r.price).toFixed(2), ...champsRemise(r)]).sort());
/** Remise en cours OU programmée (fin absente ou à venir). */
const remiseEnCours = (p: { discount_type?: unknown; discount_value?: unknown; discount_end?: unknown }, jour: string) =>
  !!p.discount_type && Number(p.discount_value) > 0 && (!p.discount_end || String(p.discount_end).slice(0, 10) >= jour);
/** Version d'un changement de catégorie : catégorie actuelle + remises des deux catégories (cible et source). */
const versionCategorie = (actuelle: unknown, vers: any, depuis: any) => `cat:${actuelle}:${empreinte([vers ? champsRemise(vers) : null, depuis ? champsRemise(depuis) : null])}`;

// ─── Types d'action ─────────────────────────────────────────────────────

declarerTypeAction({
  type: 'produit.prix_groupe', niveau: 3, titre: 'Modifier plusieurs prix de vente en une fois', conversationPossible: false,
  async executeur({ pont, action, db }) {
    const p = action.params as { lignes: Array<{ product_id: string; prix: number }> };
    const rows = await lireProduits(db, p.lignes.map(l => l.product_id));
    if (versionPrixGroupe(rows) !== action.version_objet) throw new Error('un prix a changé depuis la préparation : rien n’a été modifié, préparer de nouveau');
    // Coûts contrôlés à la confirmation, avant tout envoi (sans la portée finance, c'est le seul contrôle).
    await coutAConfirmation(db, p.lignes.map(l => ({ id: l.product_id, prix: l.prix })));
    const faits: string[] = [];
    for (const l of p.lignes) {
      try { await majProduit(pont, l.product_id, { price: l.prix }); faits.push(l.product_id); } catch (e: any) {
        throw new Error(`arrêt après ${faits.length}/${p.lignes.length} prix modifiés (${String(e?.message || e).slice(0, 120)})`);
      }
    }
    return { prix_modifies: faits.length };
  },
});

declarerTypeAction({
  type: 'produit.categorie', niveau: 3, titre: 'Changer la catégorie d’une fiche', conversationPossible: true,
  async executeur({ pont, action, db }) {
    const p = action.params as { product_id: string; category_id: string };
    const [row] = await lireProduits(db, [p.product_id]);
    const cats = (lu(await db.from('categories').select('id, discount_type, discount_value, discount_start, discount_end').in('id', [p.category_id, row.category_id].filter(Boolean)), 'catégories') as any[]) || [];
    // La version porte les remises des deux catégories : une remise posée entre-temps change la version (refus).
    if (versionCategorie(row.category_id, cats.find(c => c.id === p.category_id), cats.find(c => c.id === row.category_id)) !== action.version_objet) throw new Error('la catégorie ou une remise de catégorie a changé depuis la préparation');
    await majProduit(pont, p.product_id, { category_id: p.category_id });
    return { ok: true };
  },
});

declarerTypeAction({
  type: 'produit.promotion', niveau: 3, titre: 'Mettre des produits en promotion (remise datée)', conversationPossible: false,
  async executeur({ pont, action, db }) {
    const p = action.params as Promo;
    const rows = await lireProduits(db, p.produits);
    if (versionPromo(rows) !== action.version_objet) throw new Error('prix ou remise modifiés depuis la préparation : rien n’a été modifié');
    // Coûts contrôlés à la confirmation : connus, et prix remisé au-dessus (message sans montant).
    for (const r of rows) {
      if (!(Number(r.cost_price) > 0) || Number(r.price) * (1 - p.pourcentage / 100) < Number(r.cost_price)) throw new Error('contrôle du coût d’achat à la confirmation : coût inconnu ou prix remisé sous le coût, rien n’a été modifié');
    }
    // Garde-fou rejoué à la confirmation : coûts et plancher ont pu changer.
    const v = await jugerPromo(db, p, rows, new Date());
    if (!v.accepte) throw new Error('garde-fou de rentabilité : refusé à la confirmation (préparer à nouveau pour le détail)');
    let n = 0;
    for (const id of p.produits) {
      try { await majProduit(pont, id, { discount_type: 'percent', discount_value: p.pourcentage, discount_start: p.du, discount_end: p.au }); n++; } catch (e: any) {
        throw new Error(`arrêt après ${n}/${p.produits.length} produits (${String(e?.message || e).slice(0, 120)})`);
      }
    }
    return { produits_en_promotion: n, garde_fou: { accepte: true } };
  },
});

declarerTypeAction({
  type: 'redaction.publication', niveau: 3, titre: 'Publier un article validé comme page du site', conversationPossible: false,
  async executeur({ pont, action }) {
    const p = action.params as { brouillon_id: string; slug: string; page: Record<string, unknown> };
    const b = await pont.appeler(routeBrouillonLire, { chemin: `/api/growth/redaction/${p.brouillon_id}`, params: { id: p.brouillon_id } });
    if (b.statut !== 200) throw new Error('brouillon illisible');
    if (versionArticle(b.json) !== action.version_objet) throw new Error('l’article a changé (statut ou texte) depuis la préparation');
    const r = await pont.appeler(routePageCreer, { methode: 'POST', chemin: '/api/pages', corps: p.page });
    if (r.statut >= 400 || !r.json?.page) throw new Error(String(r.json?.error || `page refusée (${r.statut})`).slice(0, 200));
    const d = await pont.appeler(routeBrouillonDecider, { methode: 'PATCH', chemin: `/api/growth/redaction/${p.brouillon_id}`, params: { id: p.brouillon_id }, corps: { statut: 'publie' } });
    return { page: `/pages/${p.slug}`, marque_publie: d.statut < 400, note: d.statut < 400 ? null : 'Page en ligne, mais le brouillon n’a pas pu être marqué « publié » dans Rédaction : le faire à la main.' };
  },
});

// ─── Promotions : garde-fou ─────────────────────────────────────────────

type Promo = { produits: string[]; pourcentage: number; du: string; au: string };

async function jugerPromo(db: any, p: Promo, rows: any[], maintenant: Date) {
  const ids = new Set(p.produits.map(x => x.toLowerCase()));
  return rejouerOffre(db, maintenant, ({ lignes, portMinor }) => {
    if (!lignes.some(l => ids.has(l.productId))) return null;
    return { portMinor, lignes: lignes.map(l => (ids.has(l.productId) ? { ...l, prixUnitaireMinor: Math.floor(l.prixUnitaireMinor * (1 - p.pourcentage / 100)) } : l)) };
  });
}

// ─── Articles : mise en page ────────────────────────────────────────────

const versionArticle = (b: any) => `article:${b?.statut}:${empreinte([b?.titre ?? null, b?.corps ?? null])}`;

/** Texte Markdown simple d'un brouillon → blocs « texte » du modèle de page (le site échappe tout). */
export function blocsArticle(corps: string): Array<Record<string, string>> {
  const nettoyer = (s: string) => s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1').replace(/(^|\s)\*([^*\n]+)\*/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1').replace(/^\s*[-*]\s+/gm, '• ').trim();
  const blocs: Array<{ titre: string; lignes: string[] }> = [{ titre: '', lignes: [] }];
  for (const ligne of corps.replace(/\r/g, '').split('\n')) {
    const h = /^#{1,4}\s+(.+)$/.exec(ligne.trim());
    if (h) blocs.push({ titre: nettoyer(h[1]), lignes: [] });
    else blocs[blocs.length - 1].lignes.push(ligne);
  }
  return blocs.map((b, i) => ({ titre: b.titre, corps: nettoyer(b.lignes.join('\n')).replace(/\n{3,}/g, '\n\n'), i }))
    .filter(b => b.titre || b.corps).slice(0, 20)
    .map(b => ({ id: `mcp-${b.i}`, type: 'text', title_fr: b.titre.slice(0, 200), title_sv: '', title_en: '', body_fr: b.corps.slice(0, 6000), body_sv: '', body_en: '', image: '' }));
}

// ─── Outils ────────────────────────────────────────────────────────────

export const outilsOffresContenu: Outil[] = [
  {
    nom: 'produits_preparer_prix_groupes',
    titre: 'Préparer plusieurs changements de prix en une action',
    domaine: 'catalogue',
    niveau: 3,
    lectureSeule: false,
    destructif: true,
    description: 'Prépare jusqu’à 40 nouveaux prix TTC en une seule action (un résumé, une confirmation depuis le back-office). Refusé si un prix passe sous le coût d’achat connu, baisse alors que le coût est inconnu, ou varie de plus de 50 %. À la confirmation, rien ne change si un seul prix a bougé entre-temps.',
    entree: S.objet({
      lignes: S.liste('Prix', S.objet({ produit_id: S.uuid('Produit'), nouveau_prix_eur: S.nombre('Nouveau prix TTC', 0.1, 1000) }, ['produit_id', 'nouveau_prix_eur']), 40, 2),
      motif: S.texte('Motif', 200, { minLength: 3 }),
    }, ['lignes', 'motif']),
    async executer(ctx, a) {
      const ids = a.lignes.map((l: any) => String(l.produit_id).toLowerCase());
      if (new Set(ids).size !== ids.length) throw new ErreurOutil('Un produit apparaît deux fois.');
      const rows = await lireProduits(ctx.db, ids);
      const par = new Map(rows.map(r => [String(r.id).toLowerCase(), r]));
      const finance = ctx.acteur.domaines.has('finance');
      const resume: string[] = [];
      let fortes = 0;
      const lignes = a.lignes.map((l: any) => {
        const r = par.get(String(l.produit_id).toLowerCase())!;
        const ancien = Number(r.price), nouveau = Math.round(l.nouveau_prix_eur * 100) / 100;
        // Coût ≤ 0 ou illisible = inconnu, comme Supply (S01, S06, finance, PIE) et le garde-fou via S06.
        const cout = Number(r.cost_price) > 0 ? Number(r.cost_price) : null;
        // Contre-audit Conversion L5-B : sans la portée finance, aucun contrôle de coût ici (un refus serait un oracle du coût) ;
        // il est fait à la confirmation, et l'action ne se confirme alors qu'au back-office.
        if (finance && cout !== null && nouveau < cout) throw new ErreurOutil(`${r.name_fr} : prix sous le coût d’achat connu (${cout.toFixed(2)} €).`, 'refuse');
        // Contre-audit Supply : une baisse sans coût connu n'est jamais jugeable ; une hausse reste possible.
        if (finance && cout === null && nouveau < ancien) throw new ErreurOutil(`${r.name_fr} : coût d’achat inconnu, baisse de prix refusée (hausse possible).`, 'refuse');
        const variation = ancien > 0 ? (nouveau - ancien) / ancien : 1;
        if (Math.abs(variation) > VARIATION_MAX) throw new ErreurOutil(`${r.name_fr} : variation de ${(variation * 100).toFixed(0)} %, au-delà de ±50 % (à faire depuis la fiche).`, 'refuse');
        if (Math.abs(variation) > 0.15) fortes++;
        resume.push(`${r.name_fr} : ${ancien.toFixed(2)} → ${nouveau.toFixed(2)} € (${variation >= 0 ? '+' : ''}${(variation * 100).toFixed(1)} %)`);
        return { product_id: r.id, prix: nouveau };
      });
      const r = await preparerAction(ctx, {
        type: 'produit.prix_groupe', params: { lignes, motif: a.motif, ...(finance ? {} : { [BACK_OFFICE_SEULEMENT]: true }) },
        resume: `${lignes.length} prix — ${a.motif}`.slice(0, 1000),
        consequences: [...resume.slice(0, 9), ...(resume.length > 9 ? [`… et ${resume.length - 9} autres.`] : []), ...(fortes ? [`${fortes} variation(s) de plus de 15 % : changement de prix important.`] : []), ...(finance ? [] : ['Sans la portée finance : coûts d’achat contrôlés à la confirmation (back-office).']), 'Site, flux Merchant et caisse suivent au prochain rafraîchissement ; les commandes payées ne changent pas.'].slice(0, 12),
        versionObjet: versionPrixGroupe(rows),
        cleIdempotence: 'prixg:' + empreinte(lignes),
      });
      return { donnees: r, statut_donnees: 'sans_objet', sources: ['public.products', 'mcp.actions'] };
    },
  },
  {
    nom: 'produit_preparer_categorie',
    titre: 'Préparer un changement de catégorie',
    domaine: 'catalogue',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare le déplacement d’une fiche vers une autre catégorie (categories_lister pour les identifiants). Refusé si la catégorie cible ou actuelle a une remise en cours ou programmée (le prix payé changerait sans garde-fou) : à faire alors depuis la fiche. Remises revérifiées à la confirmation.',
    entree: S.objet({ produit_id: S.uuid('Produit'), categorie_id: S.uuid('Nouvelle catégorie') }, ['produit_id', 'categorie_id']),
    async executer(ctx, a) {
      const [p] = await lireProduits(ctx.db, [a.produit_id]);
      if (p.category_id === a.categorie_id) throw new ErreurOutil('La fiche est déjà dans cette catégorie.', 'conflit');
      const cats = (lu(await ctx.db.from('categories').select('id, name_fr, is_active, discount_type, discount_value, discount_start, discount_end').in('id', [a.categorie_id, p.category_id].filter(Boolean)), 'catégories') as any[]) || [];
      const vers = cats.find(c => c.id === a.categorie_id), depuis = cats.find(c => c.id === p.category_id);
      if (!vers) throw new ErreurOutil('Catégorie introuvable', 'introuvable');
      const jour = jourParis(ctx.maintenant);
      // Contre-audit Conversion : entrer dans (ou quitter) une catégorie remisée change le prix payé sans garde-fou → refus, à faire depuis la fiche.
      if (remiseEnCours(vers, jour)) throw new ErreurOutil(`Catégorie « ${vers.name_fr} » : remise en cours ou programmée, elle s’appliquerait au produit sans garde-fou de rentabilité. Déplacement à faire depuis la fiche (back-office).`, 'refuse');
      if (depuis && remiseEnCours(depuis, jour)) throw new ErreurOutil(`Catégorie actuelle « ${depuis.name_fr} » : remise en cours ou programmée. Déplacement à faire depuis la fiche (back-office).`, 'refuse');
      const r = await preparerAction(ctx, {
        type: 'produit.categorie', params: { product_id: p.id, category_id: vers.id },
        resume: `Déplacer « ${p.name_fr} » : ${depuis?.name_fr ?? 'sans catégorie'} → ${vers.name_fr}.`,
        consequences: [
          vers.is_active === false ? 'Catégorie cible désactivée : le produit n’y sera pas visible dans la navigation.' : 'Le produit apparaît dans la nouvelle catégorie du site.',
          'Aucune remise de catégorie en cours ou programmée (vérifié de nouveau à la confirmation).',
        ],
        versionObjet: versionCategorie(p.category_id, vers, depuis),
        cleIdempotence: `cat:${p.id.slice(0, 8)}:${vers.id.slice(0, 8)}:${String(p.category_id).slice(0, 8)}`,
      });
      return { donnees: r, statut_donnees: 'sans_objet', sources: ['public.products', 'public.categories', 'mcp.actions'] };
    },
  },
  {
    nom: 'produits_preparer_promotion',
    titre: 'Préparer une promotion produit (jugée par le garde-fou de rentabilité)',
    domaine: 'catalogue',
    niveau: 3,
    lectureSeule: false,
    destructif: true,
    description: 'Prépare une remise en pourcentage datée (5 à 50 %, 45 jours au plus) sur 1 à 20 produits. Refusé : prix remisé sous le coût d’achat, coût inconnu, remise déjà en cours sur le produit ou sa catégorie, ou garde-fou de rentabilité Conversion défavorable (rejoué sur les commandes payées récentes contenant ces produits, refus par défaut). Confirmation depuis le back-office seulement ; garde-fou rejoué à la confirmation.',
    entree: S.objet({
      produits: S.liste('Produits', S.uuid('Produit'), 20, 1),
      pourcentage: S.entier('Remise en %', 5, 50),
      du: S.date('Début (inclus)'),
      au: S.date('Fin (incluse)'),
      motif: S.texte('Motif', 200, { minLength: 3 }),
    }, ['produits', 'pourcentage', 'du', 'au', 'motif']),
    async executer(ctx, a) {
      const ids = Array.from(new Set((a.produits as string[]).map(x => x.toLowerCase())));
      const finance = voirFinance(ctx);
      const jour = jourParis(ctx.maintenant);
      if (a.du < jour || a.au < a.du) throw new ErreurOutil('Dates invalides : début aujourd’hui ou plus tard, fin après le début.');
      if ((Date.parse(a.au) - Date.parse(a.du)) / 86_400_000 > 45) throw new ErreurOutil('Une promotion produit dure 45 jours au plus.');
      const rows = await lireProduits(ctx.db, ids);
      const cats = Array.from(new Set(rows.map(r => r.category_id).filter(Boolean)));
      const rc = cats.length ? ((lu(await ctx.db.from('categories').select('id, name_fr, discount_type, discount_value, discount_end').in('id', cats), 'catégories') as any[]) || []) : [];
      const catEnPromo = new Map(rc.filter(c => remiseEnCours(c, jour)).map(c => [c.id, c.name_fr]));
      for (const r of rows) {
        if (remiseEnCours(r, jour)) throw new ErreurOutil(`${r.name_fr} : une remise est déjà en cours sur ce produit.`, 'refuse');
        if (catEnPromo.has(r.category_id)) throw new ErreurOutil(`${r.name_fr} : sa catégorie (${catEnPromo.get(r.category_id)}) a déjà une remise en cours.`, 'refuse');
        // Sans la portée finance : coûts contrôlés à la confirmation seulement (L5-B), au back-office.
        if (finance && !(Number(r.cost_price) > 0)) throw new ErreurOutil(`${r.name_fr} : coût d’achat inconnu, promotion refusée.`, 'refuse');
        if (finance && Number(r.price) * (1 - a.pourcentage / 100) < Number(r.cost_price)) throw new ErreurOutil(`${r.name_fr} : le prix remisé passerait sous le coût d’achat.`, 'refuse');
      }
      const promo: Promo = { produits: ids, pourcentage: a.pourcentage, du: a.du, au: a.au };
      const v = await jugerPromo(ctx.db, promo, rows, ctx.maintenant);
      const g = verdictPublic(v, finance);
      if (!v.accepte) throw new ErreurOutil(g.message, 'refuse');
      const r = await preparerAction(ctx, {
        type: 'produit.promotion', params: finance ? promo : { ...promo, [BACK_OFFICE_SEULEMENT]: true },
        resume: `−${a.pourcentage} % du ${a.du} au ${a.au} sur ${rows.length} produit(s) : ${rows.map(x => x.name_fr).join(', ')}`.slice(0, 1000),
        consequences: [
          `Prix barrés sur le site pendant la période ; ${a.motif}.`.slice(0, 300),
          g.message,
          'Les codes fidélité et parrainage ne s’appliquent pas aux articles en promotion.',
          ...(finance ? [] : ['Sans la portée finance : coûts d’achat contrôlés à la confirmation (back-office).']),
        ],
        versionObjet: versionPromo(rows),
        cleIdempotence: 'promo-p:' + empreinte(promo),
      });
      return { donnees: { ...r, garde_fou: g.garde_fou }, statut_donnees: 'estime', sources: ['garde-fou Conversion (coûts Supply S06)', 'public.products', 'mcp.actions'], avertissements: ['Verdict sur les commandes passées : une estimation, pas une garantie.'] };
    },
  },
  {
    nom: 'redaction_preparer_publication',
    titre: 'Préparer la publication d’un article validé sur le site',
    domaine: 'croissance',
    niveau: 3,
    lectureSeule: false,
    destructif: true,
    description: 'Prépare la mise en ligne d’un brouillon de blog VALIDÉ dans Rédaction comme page du site (/pages/<adresse>), hors menu, puis le marque « publié ». Texte converti en sections (titres ## et paragraphes) ; refus si le texte contient du HTML, une adresse, un téléphone ou un lien hors boutique. Confirmation depuis le back-office seulement.',
    entree: S.objet({
      brouillon_id: S.uuid('Brouillon (croissance_redaction, statut valide)'),
      adresse: S.texte('Adresse de la page : minuscules, chiffres et tirets', 80, { pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$' }),
    }, ['brouillon_id', 'adresse']),
    async executer(ctx, a) {
      if (!SLUG.test(a.adresse)) throw new ErreurOutil('Adresse invalide.');
      const b = await ctx.pont.appeler(routeBrouillonLire, { chemin: `/api/growth/redaction/${a.brouillon_id}`, params: { id: a.brouillon_id } });
      if (b.statut !== 200 || !b.json) throw new ErreurOutil('Brouillon introuvable', 'introuvable');
      const br = b.json;
      if (br.canal !== 'blog') throw new ErreurOutil(`Brouillon du canal « ${br.canal} » : seuls les articles de blog se publient comme page.`, 'refuse');
      if (br.statut !== 'valide') throw new ErreurOutil(`Brouillon au statut « ${br.statut} » : il doit d’abord être validé.`, 'refuse');
      const refus = controleCampagne([String(br.titre || ''), String(br.corps || '')]);
      if (refus) throw new ErreurOutil(refus.replace('une campagne', 'un article').replace('Une campagne', 'Un article'), 'refuse');
      const exist = lu(await ctx.db.from('cms_pages').select('id').eq('slug', a.adresse).limit(1), 'pages') as any[];
      if (exist?.length) throw new ErreurOutil('Une page utilise déjà cette adresse.', 'conflit');
      const blocks = blocsArticle(String(br.corps || ''));
      if (!blocks.length) throw new ErreurOutil('Article vide.', 'invalide');
      const titre = String(br.titre || '').slice(0, 200);
      const page = { slug: a.adresse, title_fr: titre, hero_title_fr: titre, blocks, show_in_nav: false, is_active: true, sort_order: 500 };
      const r = await preparerAction(ctx, {
        type: 'redaction.publication', params: { brouillon_id: a.brouillon_id, slug: a.adresse, page },
        resume: `Publier l’article « ${titre} » sur /pages/${a.adresse}`.slice(0, 1000),
        consequences: [
          `Page publique en français, hors menu, ${blocks.length} section(s) ; visible par tous dès la confirmation.`,
          'Le modèle de page du site ajoute la signature « Victoria » en bas : relire le texte en conséquence.',
          'Le brouillon passe à « publié » dans Rédaction. Désactivable ensuite dans Contenu → Pages.',
        ],
        versionObjet: versionArticle(br),
        cleIdempotence: `pub:${a.brouillon_id}`,
      });
      return { donnees: { ...r, apercu_sections: blocks.map(x => x.title_fr || '(introduction)') }, statut_donnees: 'sans_objet', sources: ['growth.brouillons', 'mcp.actions'] };
    },
  },
];
