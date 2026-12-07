import { GET as routeRentabilite } from '@/app/api/supply/rentabilite/route';
import { GET as routeTransport } from '@/app/api/supply/transport/route';
import { REGLE_VERSION } from '@/lib/supply/commun';
import { S } from '../schema';
import type { Outil } from '../types';
import { euros, lu, perime, statutDeFaits, statutFait, viaRoute } from './communs';

/* F. Finance — faits du moteur Supply (réel / estimé / manquant, jamais 0
   pour un manquant), rentabilité par axe, transport, anomalies. Aucun
   solde bancaire n'est recalculé ici, aucun identifiant bancaire n'est lu. */

const DOMAINES_FAITS = ['ventes', 'encaissements', 'achats', 'stock', 'charges', 'tresorerie', 'cotisations', 'fiscal', 'transport', 'rentabilite', 'resultat'];

export const outilsFinance: Outil[] = [
  {
    nom: 'finance_faits',
    titre: 'Indicateurs financiers (faits Supply)',
    domaine: 'finance',
    niveau: 1,
    lectureSeule: true,
    description: 'Liste les faits financiers calculés chaque matin par le moteur Supply : CA, marge, contribution, charges par famille (achats, frais Stripe, transport, emballage, abonnements, IA, Odoo, URSSAF), trésorerie, dettes fournisseurs, budget d’achat. Chaque fait a un statut (reel, estime, manquant), une fiabilité (A/B/C), une source et une date. Filtrer par domaine ou par préfixe de clé (ex. « charges. »).',
    entree: S.objet({
      domaine: { ...S.choix('Domaine de faits', DOMAINES_FAITS) },
      prefixe: S.texte('Préfixe de clé, ex. « charges. » ou « tresorerie. »', 60, { pattern: '^[a-z0-9_.]*$' }),
      limite: S.entier('Nombre maximum de faits', 1, 200, 80),
    }),
    async executer(ctx, a) {
      let q = ctx.db.schema('supply').from('faits')
        .select('domaine, cle, montant_minor, quantite, statut, fiabilite, source, periode_debut, periode_fin, maj_le')
        .eq('boutique_id', 'sc').eq('regle_version', REGLE_VERSION).order('domaine').order('cle').limit(a.limite);
      if (a.domaine) q = q.eq('domaine', a.domaine);
      if (a.prefixe) q = q.like('cle', a.prefixe.replace(/[%_]/g, '') + '%');
      const faits = (lu(await q, 'faits') as any[]) || [];
      // Règle des 36 h du moteur (estPerime, N2 de Supply) : un fait périmé compte « manquant » dans le statut global.
      return {
        donnees: faits.map(f => ({
          cle: f.cle, domaine: f.domaine, montant_eur: euros(f.montant_minor), quantite: f.quantite,
          statut: f.statut, fiabilite: f.fiabilite, source: f.source, periode: [f.periode_debut, f.periode_fin],
          maj_le: f.maj_le, perime: f.statut !== 'manquant' && perime(f.maj_le, ctx.maintenant),
        })),
        statut_donnees: statutDeFaits(faits.map(f => statutFait(f, ctx.maintenant))),
        sources: ['supply.faits'],
        avertissements: ['Un fait « manquant » n’a pas de montant : ne pas le lire comme 0. Un fait de plus de 36 h est marqué « perime » : le dire, ne pas le présenter comme la valeur du jour.'],
      };
    },
  },
  {
    nom: 'finance_tresorerie_prevision',
    titre: 'Trésorerie et prévision',
    domaine: 'finance',
    niveau: 1,
    lectureSeule: true,
    description: 'Dernier instantané de trésorerie du moteur Supply : soldes connus, disponible prudent, projection des flux prévus (cotisations, achats, abonnements) et liste des éléments manquants. Les soldes bancaires viennent des imports du titulaire (jamais d’accès direct à la banque).',
    entree: S.objet({}),
    async executer(ctx) {
      const r = lu(await ctx.db.schema('supply').from('tresorerie_instantanes').select('au, projection, manquants').eq('boutique_id', 'sc').order('au', { ascending: false }).limit(1), 'trésorerie') as any[];
      const t = r?.[0] || null;
      // Âge de l'instantané (N2 de Supply) : au-delà de 36 h, il est périmé et présenté « manquant ».
      const vieux = !!t && perime(t.au, ctx.maintenant);
      return {
        donnees: t ? { ...t, perime: vieux } : null,
        statut_donnees: !t || vieux ? 'manquant' : (Array.isArray(t.manquants) && t.manquants.length ? 'mixte' : 'estime'),
        sources: ['supply.tresorerie_instantanes'],
        avertissements: [
          'Une projection est une estimation : la présenter comme telle.',
          ...(vieux ? [`Instantané du ${String(t.au).slice(0, 16)} : plus de 36 h, périmé. Ne pas le présenter comme la trésorerie du jour.`] : []),
        ],
      };
    },
  },
  {
    nom: 'finance_rentabilite',
    titre: 'Rentabilité par produit, catégorie, fournisseur, canal ou mois',
    domaine: 'finance',
    niveau: 1,
    lectureSeule: true,
    description: 'Contribution (avant acquisition) agrégée par axe sur une période, d’après les lignes économiques du moteur Supply. Les commandes dont un poste de coût manque sont comptées à part (jamais à 0). Utile pour « quels produits ont une marge insuffisante », « rentabilité web vs marché », « mes ventes de novembre ».',
    entree: S.objet({
      axe: S.choix('Axe d’agrégation', ['produit', 'categorie', 'fournisseur', 'canal', 'mois'], 'produit'),
      du: S.date('Début (inclus)'),
      au: S.date('Fin (incluse)'),
      canal: S.choix('Canal', ['web', 'market', 'unknown']),
    }),
    async executer(ctx, a) {
      const r = await viaRoute(ctx, routeRentabilite, { chemin: '/api/supply/rentabilite', query: { axe: a.axe, du: a.du, au: a.au, canal: a.canal } });
      return { donnees: r, statut_donnees: 'mixte', sources: ['supply.economie_lignes', 'route /api/supply/rentabilite'], avertissements: ['« contribution » = recette − coûts connus ; une ligne sans coût complet est « manquante », pas nulle.'] };
    },
  },
  {
    nom: 'finance_transport',
    titre: 'Coûts de transport réels',
    domaine: 'finance',
    niveau: 1,
    lectureSeule: true,
    description: 'Tournées d’achat réelles (port entrant sur bons d’achat), écart au modèle de tournée, étiquettes de transport sortant rapprochées des commandes web sur 12 mois.',
    entree: S.objet({}),
    async executer(ctx) {
      return { donnees: await viaRoute(ctx, routeTransport, { chemin: '/api/supply/transport' }), statut_donnees: 'mixte', sources: ['public.purchase_orders', 'supply.banque_lignes', 'growth.v_paid_orders', 'route /api/supply/transport'] };
    },
  },
  {
    nom: 'finance_anomalies',
    titre: 'Anomalies financières et de stock',
    domaine: 'finance',
    niveau: 1,
    lectureSeule: true,
    description: 'Anomalies détectées par le moteur Supply (écarts de stock, coûts manquants, factures sans paiement, etc.), avec gravité, objet, montant et état. Le détail des preuves (références bancaires et de pièces) reste dans le back-office : il n’est jamais transmis à un assistant.',
    entree: S.objet({ etat: S.choix('État', ['ouverte', 'expliquee', 'ignoree', 'corrigee_titulaire', 'disparue'], 'ouverte'), limite: S.entier('Nombre maximum', 1, 100, 40) }),
    async executer(ctx, a) {
      // Colonnes choisies une à une : jamais `preuve` (consigne du titulaire relayée par Supply), comme la route direction.
      const r = await ctx.db.schema('supply').from('anomalies').select('id, type, gravite, objet, montant_minor, devise, etat, explication, vue_premiere, vue_derniere', { count: 'exact' })
        .eq('boutique_id', 'sc').eq('etat', a.etat).order('vue_derniere', { ascending: false }).limit(a.limite);
      const liste = (lu(r, 'anomalies') as any[]) || [];
      return {
        donnees: {
          total: r.count ?? liste.length,
          // Recopie clé par clé (pas de « ...x ») : une colonne ajoutée plus tard ne sort pas d'elle-même.
          anomalies: liste.map(x => ({ id: x.id, type: x.type, gravite: x.gravite, objet: x.objet, montant_eur: euros(x.montant_minor), devise: x.devise, etat: x.etat, explication: x.explication, vue_premiere: x.vue_premiere, vue_derniere: x.vue_derniere })),
        },
        statut_donnees: 'reel', sources: ['supply.anomalies (sans les preuves)'],
      };
    },
  },
  {
    nom: 'finance_couts_ia_infra',
    titre: 'Coûts IA et infrastructure',
    domaine: 'finance',
    niveau: 1,
    lectureSeule: true,
    description: 'Dépense IA réelle enregistrée par la passerelle IA (growth.ai_usage, en dollars) sur 30 jours, enveloppes IA, et faits de charges d’abonnements / IA / Odoo du moteur Supply. Le serveur MCP lui-même n’appelle aucune IA.',
    entree: S.objet({}),
    async executer(ctx) {
      const depuis = new Date(ctx.maintenant.getTime() - 30 * 86_400_000).toISOString();
      const [usage, enveloppes, faits] = await Promise.all([
        ctx.db.schema('growth').from('ai_usage').select('machine, engine, task, model, status, cost_usd, created_at').gte('created_at', depuis).order('created_at', { ascending: false }).limit(1000),
        ctx.db.schema('growth').from('ia_enveloppes').select('machine, plafond_usd, approuve_le').eq('boutique_id', 'sc').limit(20),
        ctx.db.schema('supply').from('faits').select('cle, montant_minor, statut, source, maj_le').eq('boutique_id', 'sc').eq('regle_version', REGLE_VERSION).in('cle', ['charges.abonnements.mois', 'charges.ia.mois', 'charges.odoo.mois']),
      ]);
      const lignes = (usage.error ? [] : usage.data || []) as any[];
      const coutUsd = lignes.reduce((s, l) => s + (Number(l.cost_usd) || 0), 0);
      return {
        donnees: {
          ia_30j: usage.error ? null : { appels: lignes.length, cout_usd: Math.round(coutUsd * 10000) / 10000 },
          enveloppes: enveloppes.error ? null : enveloppes.data,
          faits: faits.error ? null : (faits.data || []).map((f: any) => ({ cle: f.cle, montant_eur: euros(f.montant_minor), statut: f.statut, source: f.source, maj_le: f.maj_le })),
          mcp: 'Le serveur MCP n’appelle aucun modèle : 0 $ d’IA côté serveur. Le coût du modèle est porté par l’abonnement ChatGPT ou Claude de l’utilisateur.',
        },
        statut_donnees: 'mixte',
        sources: ['growth.ai_usage', 'growth.ia_enveloppes', 'supply.faits'],
        avertissements: usage.error ? ['growth.ai_usage illisible (passerelle IA non déployée ?) : coût IA manquant.'] : undefined,
      };
    },
  },
];
