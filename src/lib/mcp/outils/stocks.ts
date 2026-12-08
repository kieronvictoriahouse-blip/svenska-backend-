import { REGLE_VERSION } from '@/lib/supply/commun';
import { POST as routeMouvement } from '@/app/api/stock/movement/route';
import { declarerTypeAction, preparerAction } from '../actions';
import { S } from '../schema';
import type { ContexteOutil, Outil } from '../types';
import { ErreurOutil } from '../types';
import { ajouterJours, euros, jourParis, lu, statutDeFaits, statutFait, UUID_RE, voirFinance } from './communs';

/* D. Stocks — stock réel (products.stock, seul compteur), lots datés
   (growth.stock_lots), disponibilité et prévisions du moteur Supply (vues
   contractuelles v1). L'ajustement passe par /api/stock/movement, donc par
   lib/stock : journal de mouvement, réouverture des alertes de retour. */

declarerTypeAction({
  type: 'stock.ajustement', niveau: 3, titre: 'Ajuster un stock', conversationPossible: true,
  async executeur({ pont, action, db }) {
    const p = action.params as { product_id: string; mode: 'compte' | 'variation'; valeur: number; note: string };
    if (p.mode === 'compte') {
      /* Un comptage préparé il y a 10 minutes est faux si une vente est
         passée entre-temps : on refuse plutôt que d'écraser la vente. */
      const r = lu(await db.from('products').select('stock').eq('id', p.product_id).limit(1), 'stock') as any[];
      if (!r?.length) throw new Error('produit introuvable');
      if (`stock:${r[0].stock}` !== action.version_objet) throw new Error('le stock a bougé depuis la préparation (vente ou réception) : recompter');
    }
    const item = p.mode === 'compte' ? { product_id: p.product_id, counted: p.valeur } : { product_id: p.product_id, delta: p.valeur };
    const r = await pont.appeler(routeMouvement, {
      methode: 'POST', chemin: '/api/stock/movement',
      corps: { items: [item], reason: p.mode === 'compte' ? 'inventory' : 'manual', reference: `MCP-${action.id.slice(0, 8)}`, note: p.note },
    });
    if (r.statut >= 400 || r.json?.ok === false) throw new Error(String(r.json?.error || 'mouvement refusé'));
    return { applique: r.json?.applied ?? [] };
  },
});

const COUV_HORIZON = 30;

export const outilsStocks: Outil[] = [
  {
    nom: 'stocks_etat',
    titre: 'Stock réel',
    domaine: 'stocks',
    niveau: 1,
    lectureSeule: true,
    description: 'Stock réel des produits suivis (products.stock), seuil d’alerte, publication. Filtrer sur les ruptures ou les stocks sous le seuil. Le disponible vendable d’une box est calculé à partir de ses sachets : voir produit_fiche.',
    entree: S.objet({
      filtre: S.choix('Filtre', ['tous', 'ruptures', 'sous_seuil'], 'sous_seuil'),
      limite: S.entier('Nombre maximum', 1, 200, 60),
    }),
    async executer(ctx, a) {
      let q = ctx.db.from('products').select('id, name_fr, stock, stock_alert, track_stock, is_active, tags').eq('track_stock', true).order('stock').limit(1000);
      if (a.filtre === 'ruptures') q = q.lte('stock', 0);
      const rows = ((lu(await q, 'stock') as any[]) || [])
        .filter(p => a.filtre !== 'sous_seuil' || Number(p.stock) <= Number(p.stock_alert ?? 0));
      return {
        donnees: {
          total: rows.length,
          produits: rows.slice(0, a.limite).map(p => ({ id: p.id, nom: p.name_fr, stock: p.stock, seuil: p.stock_alert, actif: p.is_active, masque_par_rupture: Array.isArray(p.tags) && p.tags.includes('masque-rupture') })),
        },
        statut_donnees: 'reel', sources: ['public.products'],
      };
    },
  },
  {
    nom: 'stocks_risques',
    titre: 'Ruptures probables',
    domaine: 'stocks',
    niveau: 1,
    lectureSeule: true,
    description: 'Produits dont le stock couvre moins de N jours de ventes selon la prévision centrale à 30 jours du moteur Supply (corrigée des jours de rupture et de la saison). La couverture est une estimation ; la confiance de la prévision est indiquée.',
    entree: S.objet({ jours: S.entier('Seuil de couverture en jours', 1, 90, 14), limite: S.entier('Nombre maximum', 1, 100, 40) }),
    async executer(ctx, a) {
      const [prev, prod] = await Promise.all([
        ctx.db.schema('supply').from('v_demand_v1').select('product_id, central, prudent, optimiste, confiance, censure, jours_rupture, calcule_le').eq('boutique_id', 'sc').eq('horizon_j', COUV_HORIZON).limit(2000),
        ctx.db.from('products').select('id, name_fr, stock, is_active').eq('track_stock', true).limit(2000),
      ]);
      const previsions = new Map(((lu(prev, 'prévisions') as any[]) || []).map(p => [p.product_id, p]));
      const suivis = (lu(prod, 'produits') as any[]) || [];
      // N5 de Supply : les produits sans prévision ne sont pas « sans risque » ; leur nombre est rendu.
      let sansPrevision = 0, demandeNulle = 0;
      const lignes = suivis.flatMap(p => {
        const f = previsions.get(p.id) as any;
        if (!f) { sansPrevision++; return []; }
        if (!(Number(f.central) > 0)) { demandeNulle++; return []; }
        const parJour = Number(f.central) / COUV_HORIZON;
        const couverture = Math.max(0, Number(p.stock) || 0) / parJour;
        if (couverture >= a.jours) return [];
        return [{ id: p.id, nom: p.name_fr, actif: p.is_active, stock: p.stock, ventes_prevues_30j: { prudent: f.prudent, central: f.central, optimiste: f.optimiste }, couverture_jours: Math.round(couverture * 10) / 10, confiance: f.confiance, demande_censuree: f.censure, prevision_du: f.calcule_le }];
      }).sort((x, y) => x.couverture_jours - y.couverture_jours);
      return {
        donnees: { seuil_jours: a.jours, nombre: lignes.length, produits_suivis: suivis.length, sans_prevision: sansPrevision, demande_prevue_nulle: demandeNulle, produits: lignes.slice(0, a.limite) },
        statut_donnees: sansPrevision ? 'mixte' : 'estime', sources: ['supply.v_demand_v1', 'public.products'],
        avertissements: [
          'Couverture = stock ÷ ventes prévues par jour : estimation. Une demande « censurée » a été sous-observée (ruptures passées).',
          ...(sansPrevision ? [`${sansPrevision} produit(s) suivi(s) sans prévision à 30 jours : leur risque de rupture est inconnu, pas nul.`] : []),
        ],
      };
    },
  },
  {
    nom: 'stocks_peremption',
    titre: 'Dates de durabilité (DLUO / DLC)',
    domaine: 'stocks',
    niveau: 1,
    lectureSeule: true,
    description: 'Lots datés enregistrés à la réception dont la date tombe dans les N prochains jours (ou est passée), avec le stock actuel du produit. Les produits sans lot daté ne sont pas listés : l’absence de date n’est pas une absence de risque.',
    entree: S.objet({ jours: S.entier('Horizon en jours', 1, 365, 60), limite: S.entier('Nombre maximum', 1, 200, 60) }),
    async executer(ctx, a) {
      const limite = ajouterJours(jourParis(ctx.maintenant), a.jours);
      const lots = (lu(await ctx.db.schema('growth').from('stock_lots').select('product_id, quantity, best_before, source').eq('boutique_id', 'sc').lte('best_before', limite).order('best_before').limit(500), 'lots') as any[]) || [];
      const ids = Array.from(new Set(lots.map(l => l.product_id)));
      const prods = ids.length ? ((lu(await ctx.db.from('products').select('id, name_fr, stock, is_active').in('id', ids), 'produits') as any[]) || []) : [];
      const pm = new Map(prods.map(p => [p.id, p]));
      const aujourdhui = jourParis(ctx.maintenant);
      return {
        donnees: {
          horizon: limite,
          lots: lots.slice(0, a.limite).map(l => ({ produit_id: l.product_id, nom: (pm.get(l.product_id) as any)?.name_fr ?? null, quantite_lot: l.quantity, stock_actuel: (pm.get(l.product_id) as any)?.stock ?? null, date: l.best_before, depassee: l.best_before < aujourdhui })),
        },
        statut_donnees: 'reel', sources: ['growth.stock_lots', 'public.products'],
        avertissements: ['La quantité d’un lot est celle reçue : une partie a pu être vendue (sortie non affectée par lot).'],
      };
    },
  },
  {
    nom: 'stocks_dormants',
    titre: 'Stocks dormants',
    domaine: 'stocks',
    niveau: 1,
    lectureSeule: true,
    description: 'Stock dormant depuis 60 jours tel que le moteur Supply le calcule chaque matin (S01 × PIE : aucune vente tous canaux depuis 60 jours, nouveautés de moins de 60 jours exclues par l’âge des lots) — le même chiffre que l’écran Direction. Liste des 20 premiers produits ; valeur immobilisée seulement avec la portée finance. Rien n’est recalculé ici.',
    entree: S.objet({ limite: S.entier('Nombre maximum (20 au plus : la liste publiée par Supply)', 1, 20, 20) }),
    async executer(ctx, a) {
      // B2 de Supply : lire les faits du moteur, jamais une autre définition (mouvements « picking ») qui contredirait l'écran Direction.
      const r = (lu(await ctx.db.schema('supply').from('faits').select('cle, montant_minor, quantite, statut, fiabilite, source, maj_le, detail')
        .eq('boutique_id', 'sc').eq('regle_version', REGLE_VERSION).in('cle', ['stock.dormants_60j', 'stock.valeur_dormante_60j']), 'faits stock') as any[]) || [];
      const nombre = r.find(f => f.cle === 'stock.dormants_60j');
      const valeur = r.find(f => f.cle === 'stock.valeur_dormante_60j');
      const fin = voirFinance(ctx);
      const st = (f: any) => (f ? statutFait(f, ctx.maintenant) : 'manquant');
      const utilisable = (f: any) => st(f) !== 'manquant';
      const liste: any[] = utilisable(valeur) && Array.isArray(valeur.detail?.produits) ? valeur.detail.produits : [];
      return {
        donnees: {
          jours: 60,
          nombre: utilisable(nombre) ? Number(nombre.quantite) : null,
          unites: utilisable(valeur) ? valeur.quantite ?? null : null,
          ...(fin ? { valeur_eur: utilisable(valeur) ? euros(valeur.montant_minor) : null, unites_sans_cout: utilisable(valeur) ? valeur.detail?.unites_sans_cout ?? null : null } : {}),
          produits: liste.slice(0, a.limite).map(p => ({ id: p.id, nom: p.nom, unites: p.unites, jours_sans_vente: p.joursSansVente ?? null, masque: !!p.masque, ...(fin ? { valeur_eur: euros(p.minor) } : {}) })),
          calcule_le: nombre?.maj_le ?? valeur?.maj_le ?? null,
        },
        statut_donnees: statutDeFaits([st(nombre), ...(fin ? [st(valeur)] : [])]),
        sources: ['supply.faits stock.dormants_60j et stock.valeur_dormante_60j (moteur Supply S01 × PIE)'],
        avertissements: [
          'Définition du moteur Supply : aucune vente tous canaux depuis 60 jours ; un produit jamais vendu n’est dormant que si son stock a au moins 60 jours.',
          ...(!nombre || !valeur ? ['Fait absent : le calcul du matin n’a pas encore publié ce chiffre.'] : []),
          ...([nombre, valeur].some(f => f && f.statut !== 'manquant' && !utilisable(f)) ? ['Fait de plus de 36 h : périmé, non utilisé (règle du moteur Supply).'] : []),
          ...(fin ? ['Valeur au coût catalogue : estimation (fiabilité C), les unités sans coût sont comptées à part, jamais à 0.'] : []),
        ],
      };
    },
  },
  {
    nom: 'stocks_mouvements',
    titre: 'Historique des mouvements d’un produit',
    domaine: 'stocks',
    niveau: 1,
    lectureSeule: true,
    description: 'Derniers mouvements de stock d’un produit (réception, expédition, inventaire, retour) avec stock avant/après, motif et référence.',
    entree: S.objet({ produit_id: S.uuid('Produit'), limite: S.entier('Nombre maximum', 1, 100, 30) }, ['produit_id']),
    async executer(ctx, a) {
      const rows = (lu(await ctx.db.from('stock_movements').select('created_at, delta, qty_before, qty_after, reason, reference').eq('product_id', a.produit_id).order('created_at', { ascending: false }).limit(a.limite), 'mouvements') as any[]) || [];
      return { donnees: rows, statut_donnees: 'reel', sources: ['public.stock_movements'] };
    },
  },
  {
    nom: 'stocks_disponibilite',
    titre: 'Historique de disponibilité et vitesse d’écoulement',
    domaine: 'stocks',
    niveau: 1,
    lectureSeule: true,
    description: 'Pour un produit : périodes en stock / en rupture / non référencé avec les ventes de chaque période (vitesse réelle hors rupture), et vitesse d’écoulement des derniers lots reçus (jalons 25/50/80/100 %), calculées par le moteur Supply.',
    entree: S.objet({ produit_id: S.uuid('Produit') }, ['produit_id']),
    async executer(ctx, a) {
      const supply = ctx.db.schema('supply');
      const [dispo, lots] = await Promise.all([
        supply.from('v_availability_v1').select('debut, fin, etat, jours, ventes, calcule_le').eq('boutique_id', 'sc').eq('product_id', a.produit_id).order('debut', { ascending: false }).limit(24),
        supply.from('ecoulement_lots').select('lot_ref, recu_le, quantite, vendu, jalon_25, jalon_50, jalon_80, jalon_100, censure').eq('boutique_id', 'sc').eq('product_id', a.produit_id).order('recu_le', { ascending: false }).limit(6),
      ]);
      const periodes = (lu(dispo, 'disponibilité') as any[]) || [];
      const enStock = periodes.filter(p => p.etat === 'available');
      const jours = enStock.reduce((s, p) => s + Number(p.jours), 0);
      const ventes = enStock.reduce((s, p) => s + Number(p.ventes), 0);
      return {
        donnees: { ventes_par_jour_en_stock: jours ? Math.round((ventes / jours) * 100) / 100 : null, jours_en_stock: jours, periodes, lots: lots.error ? null : lots.data },
        statut_donnees: 'reel', sources: ['supply.v_availability_v1', 'supply.ecoulement_lots'],
      };
    },
  },
  {
    nom: 'stocks_prevision',
    titre: 'Prévision de demande',
    domaine: 'stocks',
    niveau: 1,
    lectureSeule: true,
    description: 'Prévisions du moteur Supply pour un produit, à 7, 14, 30, 60 et 90 jours : scénarios prudent / central / optimiste, facteur saisonnier, confiance.',
    entree: S.objet({ produit_id: S.uuid('Produit') }, ['produit_id']),
    async executer(ctx, a) {
      const rows = (lu(await ctx.db.schema('supply').from('v_demand_v1').select('horizon_j, moyenne, prudent, central, optimiste, facteur_saison, confiance, censure, jours_rupture, calcule_le').eq('boutique_id', 'sc').eq('product_id', a.produit_id).order('horizon_j'), 'prévisions') as any[]) || [];
      return { donnees: rows, statut_donnees: rows.length ? 'estime' : 'manquant', sources: ['supply.v_demand_v1'], avertissements: ['Prévision = estimation, jamais une vente réelle.'] };
    },
  },
  {
    nom: 'stock_preparer_ajustement',
    titre: 'Préparer un ajustement de stock',
    domaine: 'stocks',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare un ajustement de stock — à confirmer. Mode « compte » : pose la quantité comptée (inventaire) ; refusé à la confirmation si le stock a bougé entre-temps. Mode « variation » : ajoute ou retire des unités (casse, perte, dégustation). Tracé dans le journal des mouvements.',
    entree: S.objet({
      produit_id: S.uuid('Produit'),
      mode: S.choix('compte = quantité comptée, variation = + / − unités', ['compte', 'variation']),
      valeur: S.entier('Quantité comptée (≥ 0) ou variation (≠ 0)', -10000, 10000),
      note: S.texte('Motif (casse, inventaire, dégustation…)', 200, { minLength: 3 }),
      cle_idempotence: S.texte('Clé d’idempotence', 60, { pattern: '^[A-Za-z0-9_-]{8,60}$' }),
    }, ['produit_id', 'mode', 'valeur', 'note']),
    async executer(ctx: ContexteOutil, a) {
      if (!UUID_RE.test(a.produit_id)) throw new ErreurOutil('Produit invalide');
      if (a.mode === 'compte' && a.valeur < 0) throw new ErreurOutil('Un comptage est positif ou nul.');
      if (a.mode === 'variation' && a.valeur === 0) throw new ErreurOutil('Variation nulle : rien à faire.');
      const r = (lu(await ctx.db.from('products').select('id, name_fr, stock, track_stock, bundle_items').eq('id', a.produit_id).limit(1), 'produit') as any[]) || [];
      const p = r[0];
      if (!p) throw new ErreurOutil('Produit introuvable', 'introuvable');
      if (Array.isArray(p.bundle_items) && p.bundle_items.length) throw new ErreurOutil('Une box n’a pas de stock propre : ajuster ses sachets.');
      const apres = a.mode === 'compte' ? a.valeur : Number(p.stock) + a.valeur;
      if (apres < 0) throw new ErreurOutil(`Le stock deviendrait négatif (${p.stock} → ${apres}).`);
      const res = await preparerAction(ctx, {
        type: 'stock.ajustement', params: { product_id: p.id, mode: a.mode, valeur: a.valeur, note: a.note },
        resume: `Stock de « ${p.name_fr} » : ${p.stock} → ${apres} (${a.mode === 'compte' ? 'inventaire' : (a.valeur > 0 ? '+' : '') + a.valeur}).`,
        consequences: [
          `Mouvement tracé (${a.mode === 'compte' ? 'inventory' : 'manual'}) avec le motif « ${a.note} ».`,
          apres === 0 ? 'Le produit passe en rupture : il sera masqué automatiquement s’il porte la règle de masquage.' : (Number(p.stock) <= 0 && apres > 0 ? 'Retour en stock : les alertes de retour en stock partent.' : 'Le disponible affiché sur le site change.'),
          p.track_stock ? '' : 'Attention : ce produit n’est pas suivi en stock (track_stock = false).',
        ].filter(Boolean),
        versionObjet: `stock:${p.stock}`, cleIdempotence: a.cle_idempotence,
      });
      return { donnees: res, statut_donnees: 'sans_objet', sources: ['mcp.actions'] };
    },
  },
];
