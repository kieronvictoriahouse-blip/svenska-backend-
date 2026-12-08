import { GET as routeProduit, PUT as routeProduitMaj } from '@/app/api/products/[id]/route';
import { POST as routeProduitCreer } from '@/app/api/products/route';
import { BACK_OFFICE_SEULEMENT, declarerTypeAction, preparerAction } from '../actions';
import { canonique, empreinte } from '../crypto';
import { nettoyer } from '../confidentialite';
import { S } from '../schema';
import type { ContexteOutil, Outil, Pont } from '../types';
import { ErreurOutil } from '../types';
import { arrondi, lu, UUID_RE } from './communs';

/* C. Catalogue — lectures ciblées des fiches (FR/EN/SV, poids net et
   brut, composition des lots), marges catalogue, fiches incomplètes.
   Toute modification passe par la route de mise à jour existante
   (liste blanche et contrôles de lib/fiche-produit), après confirmation. */

const COLONNES = 'id, name_fr, name_sv, name_en, slug, price, cost_price, stock, is_active, category_id, tags, weight, quantite_nette, quantite_unite, poids_brut_g, image_url, ean, updated_at, manufacturer, discount_type, discount_value, discount_start, discount_end';

/** Champs de fiche qu'un assistant peut proposer de modifier (texte et classement ; jamais stock ni prix ici). */
const CHAMPS_TEXTE = ['name_fr', 'name_sv', 'name_en', 'subtitle_fr', 'subtitle_sv', 'subtitle_en', 'desc_fr', 'desc_sv', 'desc_en',
  'usage_fr', 'usage_sv', 'usage_en', 'ingredients_fr', 'ingredients_sv', 'ingredients_en', 'storage_fr', 'storage_sv', 'storage_en',
  'origin_fr', 'origin_sv', 'origin_en', 'allergens_fr', 'allergens_sv', 'allergens_en', 'weight', 'manufacturer'] as const;

function margeCatalogue(p: any, voirCouts: boolean) {
  if (!voirCouts) return {};
  const prix = Number(p.price), cout = p.cost_price === null || p.cost_price === undefined ? null : Number(p.cost_price);
  return {
    cout_achat: arrondi(cout),
    marge_brute_ttc: cout === null || !Number.isFinite(prix) ? null : arrondi(prix - cout),
    taux_marge_ttc: cout === null || !(prix > 0) ? null : arrondi((prix - cout) / prix, 3),
  };
}

function resumeProduit(p: any, voirCouts: boolean) {
  return {
    id: p.id, nom: p.name_fr, nom_sv: p.name_sv, slug: p.slug, prix: arrondi(p.price), stock: p.stock, actif: p.is_active,
    categorie_id: p.category_id, tags: p.tags, poids_texte: p.weight, quantite_nette: p.quantite_nette, unite: p.quantite_unite,
    poids_brut_g: p.poids_brut_g, image: p.image_url, ...margeCatalogue(p, voirCouts),
  };
}

async function lireFiche(pont: Pont, id: string): Promise<any> {
  const r = await pont.appeler(routeProduit, { chemin: `/api/products/${id}`, params: { id } });
  if (r.statut !== 200) throw new Error(String(r.json?.error || 'fiche illisible'));
  return r.json?.product ?? r.json;
}

async function versionProduit(ctx: ContexteOutil, id: string): Promise<any> {
  if (!UUID_RE.test(id)) throw new ErreurOutil('Identifiant produit invalide');
  const rows = lu(await ctx.db.from('products').select('*').eq('id', id).limit(1), 'produit') as any[];
  if (!rows?.length) throw new ErreurOutil('Produit introuvable', 'introuvable');
  return rows[0];
}

/* Version d'objet propre à chaque type d'action : seulement les champs
   que l'action change. updated_at bouge à chaque vente (stock) et ferait
   échouer une confirmation légitime. */
const versionPrix = (p: any) => `prix:${Number(p.price).toFixed(2)}`;
const versionVisibilite = (p: any) => `actif:${p.is_active === true}`;
const versionTextes = (p: any, champs: string[]) => 'textes:' + empreinte(canonique(Object.fromEntries([...champs].sort().map(k => [k, p[k] ?? null]))));

async function verifierVersion(pont: Pont, id: string, attendue: string | null, version: (f: any) => string) {
  const f = await lireFiche(pont, id);
  if (version(f) !== attendue) throw new Error('la fiche a été modifiée depuis la préparation : préparer de nouveau');
  return f;
}

/** Contrôle du coût d'achat au moment de la confirmation (exécuteurs). Prix sous le coût connu :
 *  refus ; coût inconnu (≤ 0 ou absent) et baisse : refus. Message sans montant. */
export async function coutAConfirmation(db: any, lignes: Array<{ id: string; prix: number }>) {
  const r = await db.from('products').select('id, price, cost_price').in('id', lignes.map(l => l.id));
  if (r.error) throw new Error('coût d’achat illisible : rien n’a été modifié');
  const par = new Map(((r.data || []) as any[]).map(x => [String(x.id).toLowerCase(), x]));
  for (const l of lignes) {
    const x = par.get(String(l.id).toLowerCase());
    if (!x) throw new Error('produit introuvable : rien n’a été modifié');
    const cout = Number(x.cost_price) > 0 ? Number(x.cost_price) : null;
    if (cout !== null && l.prix < cout) throw new Error('contrôle du coût d’achat à la confirmation : prix sous le coût, rien n’a été modifié');
    if (cout === null && l.prix < Number(x.price)) throw new Error('contrôle du coût d’achat à la confirmation : coût inconnu, baisse refusée, rien n’a été modifié');
  }
}

async function majProduit(pont: Pont, id: string, champs: Record<string, unknown>) {
  const r = await pont.appeler(routeProduitMaj, { methode: 'PUT', chemin: `/api/products/${id}`, params: { id }, corps: champs });
  if (r.statut >= 400) throw new Error(String(r.json?.error || 'mise à jour refusée (' + r.statut + ')'));
  return { statut_http: r.statut };
}

declarerTypeAction({
  type: 'produit.prix', niveau: 3, titre: 'Modifier un prix de vente', conversationPossible: true,
  async executeur({ pont, action, db }) {
    const p = action.params as { product_id: string; prix: number };
    await verifierVersion(pont, p.product_id, action.version_objet, versionPrix);
    // Coût contrôlé à la confirmation aussi (il a pu changer ; sans la portée finance, c'est le seul contrôle).
    await coutAConfirmation(db, [{ id: p.product_id, prix: p.prix }]);
    return majProduit(pont, p.product_id, { price: p.prix });
  },
});
declarerTypeAction({
  type: 'produit.visibilite', niveau: 3, titre: 'Publier ou masquer une fiche', conversationPossible: true,
  async executeur({ pont, action }) {
    const p = action.params as { product_id: string; actif: boolean };
    await verifierVersion(pont, p.product_id, action.version_objet, versionVisibilite);
    return majProduit(pont, p.product_id, { is_active: p.actif });
  },
});
declarerTypeAction({
  type: 'produit.fiche', niveau: 3, titre: 'Modifier les textes d’une fiche', conversationPossible: true,
  async executeur({ pont, action }) {
    const p = action.params as { product_id: string; champs: Record<string, string> };
    await verifierVersion(pont, p.product_id, action.version_objet, f => versionTextes(f, Object.keys(p.champs)));
    return majProduit(pont, p.product_id, p.champs);
  },
});
declarerTypeAction({
  type: 'produit.creation', niveau: 3, titre: 'Créer une fiche produit en brouillon (non publiée)', conversationPossible: true,
  validite: 'longue', // Point 2 : fiche créée masquée (is_active forcé à faux), contrôlée par la route à la confirmation.
  async executeur({ pont, action }) {
    const r = await pont.appeler(routeProduitCreer, { methode: 'POST', chemin: '/api/products', corps: { ...(action.params as any).fiche, is_active: false } });
    if (r.statut >= 400) throw new Error(String(r.json?.error || 'création refusée (' + r.statut + ')'));
    return { statut_http: r.statut, id: r.json?.product?.id ?? r.json?.id ?? null };
  },
});

const voirCouts = (ctx: ContexteOutil) => ctx.acteur.domaines.has('finance');

export const outilsCatalogue: Outil[] = [
  {
    nom: 'produits_rechercher',
    titre: 'Rechercher des produits',
    domaine: 'catalogue',
    niveau: 1,
    lectureSeule: true,
    description: 'Recherche dans le catalogue par nom (FR ou SV), catégorie, tag, état de publication. Renvoie prix, stock, poids net/brut, image et — si le profil a le domaine finance — coût d’achat et marge catalogue (prix TTC − coût, indicative).',
    entree: S.objet({
      recherche: S.texte('Texte cherché dans le nom FR ou SV', 80),
      categorie_id: S.uuid('Catégorie'),
      tag: S.texte('Tag exact (ex. box, noel)', 40, { pattern: '^[a-z0-9_-]+$' }),
      actifs: S.choix('Publication', ['actifs', 'masques', 'tous'], 'tous'),
      limite: S.entier('Nombre maximum', 1, 100, 25),
      decalage: S.entier('Décalage (pagination)', 0, 2000, 0),
    }),
    async executer(ctx, a) {
      let q = ctx.db.from('products').select(COLONNES).order('sort_order').order('id').range(a.decalage, a.decalage + a.limite - 1);
      const s = a.recherche ? String(a.recherche).replace(/[,()"\\%*]/g, ' ').trim() : '';
      if (s) q = q.or(`name_fr.ilike.%${s}%,name_sv.ilike.%${s}%`);
      if (a.categorie_id) q = q.eq('category_id', a.categorie_id);
      if (a.tag) q = q.contains('tags', [a.tag]);
      if (a.actifs === 'actifs') q = q.eq('is_active', true);
      if (a.actifs === 'masques') q = q.eq('is_active', false);
      const rows = (lu(await q, 'produits') as any[]) || [];
      return {
        donnees: { produits: rows.map(p => resumeProduit(p, voirCouts(ctx))), decalage: a.decalage, suivant: rows.length === a.limite ? a.decalage + a.limite : null },
        statut_donnees: 'reel', sources: ['public.products'],
        avertissements: voirCouts(ctx) ? ['Marge catalogue = prix TTC − coût d’achat catalogue (port inclus pro rata), hors TVA et frais : indicatif. La contribution réelle est dans finance_rentabilite.'] : undefined,
      };
    },
  },
  {
    nom: 'produit_fiche',
    titre: 'Fiche produit complète',
    domaine: 'catalogue',
    niveau: 1,
    lectureSeule: true,
    description: 'Fiche complète telle que le back-office la lit : textes FR/EN/SV, ingrédients, allergènes, conservation, photos, catégorie, variantes, composition et disponible des box/lots, pré-commandes, quantités nettes et poids brut.',
    entree: S.objet({ produit_id: S.uuid('Identifiant du produit') }, ['produit_id']),
    async executer(ctx, a) {
      const f = await lireFiche(ctx.pont, a.produit_id);
      if (!voirCouts(ctx)) { delete f.cost_price; delete f.reorder_qty; }
      return { donnees: nettoyer(f), statut_donnees: 'reel', sources: ['route /api/products/[id] (vue back-office)'] };
    },
  },
  {
    nom: 'produits_incomplets',
    titre: 'Fiches incomplètes',
    domaine: 'catalogue',
    niveau: 1,
    lectureSeule: true,
    description: 'Fiches publiées auxquelles il manque : traduction EN ou SV, description, image, coût d’achat, catégorie, slug, quantité nette lisible ou poids brut. Une ligne par fiche avec la liste des manques.',
    entree: S.objet({ inclure_masques: S.booleen('Inclure les fiches masquées', false), limite: S.entier('Nombre maximum', 1, 200, 60) }),
    async executer(ctx, a) {
      let q = ctx.db.from('products').select('id, name_fr, name_en, name_sv, desc_fr, desc_en, desc_sv, image_url, cost_price, category_id, slug, quantite_nette, poids_brut_g, is_active').order('name_fr').limit(1000);
      if (!a.inclure_masques) q = q.eq('is_active', true);
      const rows = (lu(await q, 'produits') as any[]) || [];
      const vide = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && !v.trim());
      const manques = rows.map(p => ({
        id: p.id, nom: p.name_fr, actif: p.is_active,
        manque: [
          vide(p.name_en) && 'nom EN', vide(p.name_sv) && 'nom SV', vide(p.desc_fr) && 'description FR', vide(p.desc_en) && 'description EN',
          vide(p.desc_sv) && 'description SV', vide(p.image_url) && 'image', vide(p.cost_price) && 'coût d’achat', vide(p.category_id) && 'catégorie',
          vide(p.slug) && 'slug', vide(p.quantite_nette) && 'quantité nette', vide(p.poids_brut_g) && 'poids brut',
        ].filter(Boolean),
      })).filter(x => x.manque.length);
      return { donnees: { fiches_lues: rows.length, incompletes: manques.length, fiches: manques.slice(0, a.limite) }, statut_donnees: 'reel', sources: ['public.products'] };
    },
  },
  {
    nom: 'produits_marges',
    finance: true,
    titre: 'Marges catalogue insuffisantes',
    domaine: 'catalogue',
    niveau: 1,
    lectureSeule: true,
    description: 'Produits publiés dont le taux de marge catalogue (prix TTC − coût) est sous un seuil, et produits sans coût connu. Indicatif : pour la contribution réelle par produit, utiliser finance_rentabilite (axe produit). Profil avec domaine finance requis.',
    entree: S.objet({ seuil: S.nombre('Taux de marge minimal (0–1), ex. 0,30', 0, 1), limite: S.entier('Nombre maximum', 1, 200, 50) }, ['seuil']),
    async executer(ctx, a) {
      if (!voirCouts(ctx)) throw new ErreurOutil('Les coûts d’achat demandent le domaine « finance » sur le profil.', 'refuse');
      const rows = (lu(await ctx.db.from('products').select('id, name_fr, price, cost_price, stock').eq('is_active', true).limit(1000), 'produits') as any[]) || [];
      const sansCout = rows.filter(p => p.cost_price === null || p.cost_price === undefined);
      const faibles = rows.filter(p => p.cost_price !== null && p.cost_price !== undefined && Number(p.price) > 0)
        .map(p => ({ id: p.id, nom: p.name_fr, prix: arrondi(p.price), cout: arrondi(p.cost_price), taux: arrondi((Number(p.price) - Number(p.cost_price)) / Number(p.price), 3), stock: p.stock }))
        .filter(p => (p.taux ?? 1) < a.seuil).sort((x, y) => (x.taux ?? 0) - (y.taux ?? 0));
      return {
        donnees: { seuil: a.seuil, sous_le_seuil: faibles.slice(0, a.limite), sans_cout: sansCout.map(p => ({ id: p.id, nom: p.name_fr })) },
        statut_donnees: 'estime', sources: ['public.products (prix, cost_price)'],
        avertissements: ['Taux sur prix TTC, hors TVA, frais de paiement, emballage et transport : la marge réelle est plus basse.'],
      };
    },
  },
  {
    nom: 'categories_lister',
    titre: 'Catégories du catalogue',
    domaine: 'catalogue',
    niveau: 1,
    lectureSeule: true,
    description: 'Catégories (noms FR/SV/EN, slug, ordre, remise de catégorie en cours) avec le nombre de produits publiés.',
    entree: S.objet({}),
    async executer(ctx) {
      const [c, p] = await Promise.all([
        ctx.db.from('categories').select('id, slug, name_fr, name_sv, name_en, sort_order, is_active, discount_type, discount_value, discount_start, discount_end').order('sort_order'),
        ctx.db.from('products').select('category_id').eq('is_active', true).limit(2000),
      ]);
      const n: Record<string, number> = {};
      for (const x of (lu(p, 'produits') as any[]) || []) n[x.category_id] = (n[x.category_id] || 0) + 1;
      return { donnees: ((lu(c, 'catégories') as any[]) || []).map(x => ({ ...x, produits_publies: n[x.id] || 0 })), statut_donnees: 'reel', sources: ['public.categories', 'public.products'] };
    },
  },
  {
    nom: 'produit_proposer_textes',
    titre: 'Proposer des textes (traductions, SEO) pour une fiche',
    domaine: 'catalogue',
    niveau: 2,
    lectureSeule: false,
    description: 'Enregistre une proposition de textes écrite par l’assistant (traduction FR/EN/SV, description optimisée SEO, sous-titre) pour une fiche. Rien n’est modifié : à appliquer ensuite avec produit_preparer_modification ou depuis la fiche.',
    entree: S.objet({
      produit_id: S.uuid('Produit'),
      motif: S.choix('Objet de la proposition', ['traduction', 'seo', 'correction', 'autre']),
      champs: {
        type: 'object', additionalProperties: false, description: 'Champs proposés',
        properties: Object.fromEntries(CHAMPS_TEXTE.map(k => [k, S.texte(k, k.startsWith('desc') ? 4000 : 600)])),
      },
    }, ['produit_id', 'motif', 'champs']),
    async executer(ctx, a) {
      const p = await versionProduit(ctx, a.produit_id);
      if (!Object.keys(a.champs).length) throw new ErreurOutil('Aucun champ proposé.');
      const prop = await ctx.magasin.creerProposition({ type: 'fiche_textes', titre: `${p.name_fr} — ${a.motif}`.slice(0, 200), contenu: { product_id: p.id, motif: a.motif, champs: a.champs }, user_id: ctx.acteur.userId, client_id: ctx.acteur.clientId });
      return { donnees: { proposition_id: prop.id, produit: p.name_fr, champs: Object.keys(a.champs) }, statut_donnees: 'sans_objet', sources: ['mcp.propositions'] };
    },
  },
  {
    nom: 'produit_preparer_modification',
    titre: 'Préparer une modification de fiche',
    domaine: 'catalogue',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare la modification de textes d’une fiche (noms, descriptions, ingrédients, allergènes, conservation, origine, poids affiché) — à confirmer. L’exécution passe par la route de mise à jour du back-office (mêmes contrôles) et échoue si la fiche a changé entre-temps.',
    entree: S.objet({
      produit_id: S.uuid('Produit'),
      champs: {
        type: 'object', additionalProperties: false, description: 'Nouveaux textes',
        properties: Object.fromEntries(CHAMPS_TEXTE.map(k => [k, S.texte(k, k.startsWith('desc') ? 4000 : 600)])),
      },
      cle_idempotence: S.texte('Clé d’idempotence', 60, { pattern: '^[A-Za-z0-9_-]{8,60}$' }),
    }, ['produit_id', 'champs']),
    async executer(ctx, a) {
      const p = await versionProduit(ctx, a.produit_id);
      const cles = Object.keys(a.champs);
      if (!cles.length) throw new ErreurOutil('Aucun champ à modifier.');
      const r = await preparerAction(ctx, {
        type: 'produit.fiche', params: { product_id: p.id, champs: a.champs },
        resume: `Modifier ${cles.length} champ(s) de « ${p.name_fr} » : ${cles.join(', ')}.`,
        consequences: ['Les textes sont remplacés sur la fiche (et sur le site au prochain rafraîchissement de la vitrine).', 'L’ancien texte n’est pas conservé par la fiche : le noter si besoin.'],
        versionObjet: versionTextes(p, cles), cleIdempotence: a.cle_idempotence,
      });
      return { donnees: r, statut_donnees: 'sans_objet', sources: ['mcp.actions'] };
    },
  },
  {
    nom: 'produit_preparer_prix',
    titre: 'Préparer un changement de prix',
    domaine: 'catalogue',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare le changement du prix de vente TTC d’un produit, avec l’effet sur la marge catalogue — à confirmer. Refusé si le nouveau prix est inférieur au coût d’achat connu.',
    entree: S.objet({
      produit_id: S.uuid('Produit'),
      nouveau_prix_eur: S.nombre('Nouveau prix TTC en euros', 0.1, 1000),
      motif: S.texte('Motif', 200, { minLength: 3 }),
      cle_idempotence: S.texte('Clé d’idempotence', 60, { pattern: '^[A-Za-z0-9_-]{8,60}$' }),
    }, ['produit_id', 'nouveau_prix_eur', 'motif']),
    async executer(ctx, a) {
      const p = await versionProduit(ctx, a.produit_id);
      const finance = voirCouts(ctx);
      // Coût ≤ 0 ou illisible = inconnu (règle Supply).
      const cout = Number(p.cost_price) > 0 ? Number(p.cost_price) : null;
      /* Contre-audit Conversion L5-B : sans la portée finance, AUCUN contrôle de coût ici (un refus
         « sous le coût » permettrait de retrouver le coût par essais successifs). Le coût est
         contrôlé à la confirmation, et l'action ne se confirme alors qu'au back-office. */
      if (finance && cout !== null && a.nouveau_prix_eur < cout) throw new ErreurOutil(`Prix inférieur au coût d’achat connu (${cout.toFixed(2)} €) : refusé.`, 'refuse');
      const ancien = Number(p.price);
      // Contre-audit Supply : une baisse sans coût connu n'est jamais jugeable (refusée aussi à la confirmation).
      if (finance && cout === null && a.nouveau_prix_eur < ancien) throw new ErreurOutil('Coût d’achat inconnu : baisse de prix refusée (hausse possible).', 'refuse');
      const taux = (prix: number) => (cout === null ? 'coût inconnu' : `${(((prix - cout) / prix) * 100).toFixed(1)} %`);
      const r = await preparerAction(ctx, {
        type: 'produit.prix', params: { product_id: p.id, prix: Math.round(a.nouveau_prix_eur * 100) / 100, motif: a.motif, ...(finance ? {} : { [BACK_OFFICE_SEULEMENT]: true }) },
        resume: `Prix de « ${p.name_fr} » : ${ancien.toFixed(2)} € → ${a.nouveau_prix_eur.toFixed(2)} €.`,
        consequences: [
          `Variation : ${(((a.nouveau_prix_eur - ancien) / ancien) * 100).toFixed(1)} %.`,
          finance ? `Marge catalogue TTC : ${taux(ancien)} → ${taux(a.nouveau_prix_eur)}.` : 'Sans la portée finance : coût d’achat contrôlé à la confirmation, qui se fait depuis le back-office (jamais dans la conversation).',
          'Le prix change sur le site, le flux Google Merchant et la caisse au prochain rafraîchissement.',
          'Les paniers déjà payés ne changent pas.',
        ],
        montantMinor: Math.round(a.nouveau_prix_eur * 100), versionObjet: versionPrix(p), cleIdempotence: a.cle_idempotence,
      });
      return { donnees: r, statut_donnees: finance && cout === null ? 'mixte' : 'reel', sources: ['public.products', 'mcp.actions'] };
    },
  },
  {
    nom: 'produit_preparer_visibilite',
    titre: 'Préparer une publication ou un masquage',
    domaine: 'catalogue',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare la publication ou le masquage d’une fiche — à confirmer. Le masquage automatique des ruptures (tag masque-rupture) n’est pas touché.',
    entree: S.objet({ produit_id: S.uuid('Produit'), visible: S.booleen('true = publier, false = masquer'), cle_idempotence: S.texte('Clé d’idempotence', 60, { pattern: '^[A-Za-z0-9_-]{8,60}$' }) }, ['produit_id', 'visible']),
    async executer(ctx, a) {
      const p = await versionProduit(ctx, a.produit_id);
      if (!!p.is_active === a.visible) throw new ErreurOutil(`La fiche est déjà ${a.visible ? 'publiée' : 'masquée'}.`, 'conflit');
      const r = await preparerAction(ctx, {
        type: 'produit.visibilite', params: { product_id: p.id, actif: a.visible },
        resume: `${a.visible ? 'Publier' : 'Masquer'} « ${p.name_fr} ».`,
        consequences: [a.visible ? 'La fiche apparaît sur le site et dans le flux Merchant.' : 'La fiche disparaît du site ; les paniers qui la contiennent la perdent au paiement.'],
        versionObjet: versionVisibilite(p), cleIdempotence: a.cle_idempotence,
      });
      return { donnees: r, statut_donnees: 'sans_objet', sources: ['mcp.actions'] };
    },
  },
  {
    nom: 'produit_preparer_brouillon',
    titre: 'Préparer la création d’une fiche en brouillon',
    domaine: 'catalogue',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare la création d’une fiche NON publiée (is_active = false) à partir des textes fournis — à confirmer. Le prix et la catégorie sont obligatoires pour passer les contrôles de fiche ; la publication se fait ensuite à part.',
    entree: S.objet({
      name_fr: S.texte('Nom FR', 200, { minLength: 2 }),
      name_sv: S.texte('Nom SV', 200), name_en: S.texte('Nom EN', 200),
      desc_fr: S.texte('Description FR', 4000), desc_sv: S.texte('Description SV', 4000), desc_en: S.texte('Description EN', 4000),
      price: S.nombre('Prix TTC', 0.1, 1000),
      category_id: S.uuid('Catégorie'),
      weight: S.texte('Poids / contenance affichés', 60),
      ean: S.texte('EAN', 14, { pattern: '^\\d{8,14}$' }),
      cle_idempotence: S.texte('Clé d’idempotence', 60, { pattern: '^[A-Za-z0-9_-]{8,60}$' }),
    }, ['name_fr', 'price', 'category_id']),
    async executer(ctx, a) {
      const { cle_idempotence, ...fiche } = a;
      const r = await preparerAction(ctx, {
        type: 'produit.creation', params: { fiche },
        resume: `Créer la fiche brouillon « ${a.name_fr} » à ${Number(a.price).toFixed(2)} € (non publiée).`,
        consequences: ['Une fiche masquée est créée ; elle n’apparaît nulle part tant qu’elle n’est pas publiée.', 'Stock initial 0.'],
        cleIdempotence: cle_idempotence,
      });
      return { donnees: r, statut_donnees: 'sans_objet', sources: ['mcp.actions'] };
    },
  },
];
