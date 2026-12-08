import { GET as routeIntelligence } from '@/app/api/admin/conversion-intelligence/route';
import { GET as routeDrapeaux } from '@/app/api/admin/conversion-drapeaux/route';
import { GET as routePaniers } from '@/app/api/admin/paniers/route';
import { GET as routePaniersEnCours } from '@/app/api/admin/paniers-en-cours/route';
import { evaluerRentabilite, type SourcesRentabilite } from '@/lib/conversion/garde-fou-rentabilite';
import { chargerSourcesRentabilite } from '@/lib/conversion/garde-fou-sources';
import { ETAPES } from '@/lib/paniers-en-cours';
import { S } from '../schema';
import type { Outil } from '../types';
import { ErreurOutil } from '../types';
import { ajouterJours, lu, UUID_RE, viaRoute } from './communs';

/* I. Conversion — statistiques de commandes et de paiement, mesure des
   paniers en agrégats, paniers en cours un par un SANS identifiant
   (conversion_paniers_detail, fiche du titulaire du 8/12 : mêmes lignes
   anonymes que l'écran, 7 jours et 50 paniers par appel au plus, liste
   blanche ci-dessous), drapeaux, et simulation de la rentabilité d'une
   commande hypothétique avec le garde-fou Conversion (mêmes coûts que
   Supply S06, refus par défaut si un coût manque). */

/** Clés d'un panier de /api/admin/paniers-en-cours autorisées vers un assistant : pas de photo, rien d'autre. */
export const CLES_PANIER_DETAIL = ['libelle', 'jour', 'numero', 'etape', 'cree_le', 'derniere_activite', 'nb_articles', 'total', 'articles', 'retires'] as const;
const LIMITE_DETAIL = 50;
const garder = (o: any, cles: readonly string[]) => Object.fromEntries(cles.filter(k => o && k in o).map(k => [k, o[k]]));
const nombreOuNul = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : null);

// Sources du garde-fou : ~90 jours de commandes ; gardées 10 minutes par instance.
let cacheSources: { le: number; s: SourcesRentabilite } | null = null;
async function sources(maintenant: Date): Promise<SourcesRentabilite> {
  if (cacheSources && maintenant.getTime() - cacheSources.le < 600_000) return cacheSources.s;
  const s = await chargerSourcesRentabilite('sc', maintenant);
  cacheSources = { le: maintenant.getTime(), s };
  return s;
}

/** Clés d'agrégats de /api/admin/paniers autorisées vers un assistant (liste fixée avec Conversion). */
export const CLES_PANIERS = ['genere_le', 'heures', 'seuil', 'maintenant', 'periode', 'historique', 'commandes'] as const;

const eur = (minor: number | null | undefined) => (minor === null || minor === undefined ? null : Math.round(minor) / 100);

export const outilsConversion: Outil[] = [
  {
    nom: 'conversion_synthese',
    titre: 'Conversion, paiement et abandons',
    domaine: 'conversion',
    niveau: 1,
    lectureSeule: true,
    description: 'Synthèse Conversion sur une période : commandes par statut, paiements réussis / échoués / abandonnés, devises, frais de paiement, cohorte des paniers passés au paiement (taux de conversion paiement → payé). Période : du/au (jours de Paris) ou les 30 derniers jours.',
    entree: S.objet({ du: S.date('Début (inclus)'), au: S.date('Fin (incluse)') }),
    async executer(ctx, a) {
      if ((a.du === undefined) !== (a.au === undefined)) throw new ErreurOutil('Donner du ET au, ou aucun des deux (30 derniers jours).');
      // La route lit `to` comme borne exclue : « au » inclus = lendemain exclu.
      const d = await viaRoute(ctx, routeIntelligence, { chemin: '/api/admin/conversion-intelligence', query: { from: a.du, to: a.au ? ajouterJours(a.au, 1) : undefined } });
      return { donnees: d, statut_donnees: 'reel', sources: ['lecture partagée Conversion (lireSyntheseConversion)', 'route /api/admin/conversion-intelligence'] };
    },
  },
  {
    nom: 'conversion_paniers',
    titre: 'Mesure des paniers (agrégats)',
    domaine: 'conversion',
    niveau: 1,
    lectureSeule: true,
    description: 'Mesure anonyme des paniers sur 1 à 90 jours : paniers ouverts maintenant, démarrés, ajouts / retraits par produit, passages au paiement, payés, vidés, abandons (période ≥ 30 jours seulement), paiements commencés et payés par jour. Valeurs masquées sous 3 paniers. Aucun panier individuel n’est renvoyé.',
    entree: S.objet({ jours: S.entier('Période en jours', 1, 90, 7) }),
    async executer(ctx, a) {
      const d = await viaRoute(ctx, routePaniers, { chemin: '/api/admin/paniers', query: { h: a.jours * 24 } });
      // Minimisation par liste blanche (condition C3 de Conversion) : seules ces clés
      // d'agrégats sortent ; toute clé ajoutée plus tard à la route reste à l'écran.
      const agregats: Record<string, unknown> = {};
      for (const k of CLES_PANIERS) if (d && k in d) agregats[k] = d[k];
      return {
        donnees: agregats,
        statut_donnees: 'reel', sources: ['paniers_mesure_resume_v1', 'paniers_mesure_periode_v1', 'paniers_commandes_jour_v1'],
        avertissements: ['Mesure et commandes ne sont jamais rapprochées : ne pas en déduire un taux panier → commande individuel.', 'Une valeur nulle sous le seuil de 3 paniers est masquée, pas égale à 0.'],
      };
    },
  },
  {
    nom: 'conversion_paniers_detail',
    titre: 'Paniers en cours, un par un (anonymes)',
    domaine: 'conversion',
    niveau: 1,
    lectureSeule: true,
    description: 'Les paniers de la boutique un par un, comme l’écran « Paniers en cours » : libellé « Panier n° 7 du 08/12 », étape (ouvert, sommeil, paiement, vide, converti), heures de création et de dernière activité à la minute, articles (nom, quantité, prix unitaire, total de ligne), total, produits retirés. Aujourd’hui ou 7 derniers jours, 50 paniers au plus par appel, du plus récemment actif au plus ancien. Aucun identifiant de panier ou de visiteur, aucune donnée personnelle, aucun lien avec une commande.',
    entree: S.objet({
      periode: S.choix('Période : aujourdhui (jour de Paris) ou 7j', ['aujourdhui', '7j'], '7j'),
      etape: S.choix('Étape', ['tous', ...ETAPES], 'tous'),
      limite: S.entier('Nombre de paniers', 1, LIMITE_DETAIL, LIMITE_DETAIL),
    }),
    async executer(ctx, a) {
      const d = await viaRoute(ctx, routePaniersEnCours, { chemin: '/api/admin/paniers-en-cours', query: { periode: a.periode, etape: a.etape, limite: a.limite } });
      // Liste blanche (même principe que C3) : seules ces clés sortent, panier par panier.
      const paniers = (Array.isArray(d?.paniers) ? d.paniers : []).slice(0, LIMITE_DETAIL).map((p: any) => ({
        ...garder(p, CLES_PANIER_DETAIL),
        articles: (Array.isArray(p?.articles) ? p.articles : []).map((x: any) => garder(x, ['nom', 'quantite', 'prix_unitaire', 'total_ligne'])),
        retires: (Array.isArray(p?.retires) ? p.retires : []).map((x: any) => garder(x, ['nom', 'quantite'])),
      }));
      const erreurs = Array.isArray(d?.erreurs) ? d.erreurs.map(String) : [];
      const mode = d?.mode === 'tous' || d?.mode === 'accord' ? d.mode : 'off';
      const total = nombreOuNul(d?.total) ?? paniers.length;
      const avertissements = [
        'Aucun lien avec une commande ni avec une personne : ne pas rapprocher un panier « converti » d’une commande.',
        'Prix au catalogue relus à chaque modification du panier (prix de base pour une variante) : valeur indicative, pas un montant payé.',
        'Numéro du jour calculé à la lecture : il peut changer quand un panier plus ancien du même jour est effacé.',
      ];
      if (mode === 'accord') avertissements.push('Mode « accord » : seuls les visiteurs qui ont donné leur accord sont inclus.');
      if (mode === 'off') avertissements.push('Voie fermée : aucun panier n’est enregistré.');
      if (total > paniers.length) avertissements.push(`${total} paniers correspondent ; ${paniers.length} renvoyés (${LIMITE_DETAIL} au plus par appel).`);
      for (const e of erreurs) avertissements.push(`Lecture incomplète : ${e}.`);
      return {
        donnees: {
          genere_le: d?.genere_le ?? null, periode: d?.periode ?? a.periode, etape: d?.etape ?? a.etape, mode,
          conservation_jours: nombreOuNul(d?.conservation_jours),
          badge: d?.badge ? { actifs: nombreOuNul(d.badge.actifs), valeur: nombreOuNul(d.badge.valeur) } : null,
          compteurs: d?.compteurs ? Object.fromEntries(ETAPES.map(e => [e, nombreOuNul(d.compteurs[e])])) : null,
          total, paniers,
        },
        statut_donnees: mode === 'off' ? 'manquant' : erreurs.length ? (paniers.length ? 'mixte' : 'manquant') : 'reel',
        sources: ['public.paniers_operationnels (sans identifiant ni base de consentement)', 'public.products (noms)', 'route /api/admin/paniers-en-cours'],
        avertissements,
      };
    },
  },
  {
    nom: 'conversion_drapeaux',
    titre: 'Fonctions Conversion actives',
    domaine: 'conversion',
    niveau: 1,
    lectureSeule: true,
    description: 'État des drapeaux du moteur Conversion (offres, recommandations, relances, expériences / groupes témoins, modes recette) tel que l’écran Conversion l’affiche. Lecture seule : un changement se prépare depuis infra_preparer_bascule.',
    entree: S.objet({}),
    async executer(ctx) {
      return { donnees: await viaRoute(ctx, routeDrapeaux, { chemin: '/api/admin/conversion-drapeaux' }), statut_donnees: 'reel', sources: ['route /api/admin/conversion-drapeaux'] };
    },
  },
  {
    nom: 'conversion_simuler_commande',
    finance: true,
    titre: 'Rentabilité d’une offre, d’une promotion ou d’un port',
    domaine: 'conversion',
    niveau: 1,
    lectureSeule: true,
    description: 'Juge une commande hypothétique (produits, prix unitaires après remise, mode de livraison, port facturé) avec le garde-fou de rentabilité Conversion : coûts d’achat réels, transport réel du mode (quantile 90 % sur 90 jours), frais Stripe ajustés sur les frais réels, cotisations. Compare au prix catalogue. Refus explicite si un coût manque ou si le plancher n’est pas fixé : jamais d’hypothèse inventée. Rien n’est écrit.',
    entree: S.objet({
      lignes: S.liste('Lignes', S.objet({ produit_id: S.uuid('Produit'), quantite: S.entier('Quantité', 1, 50), prix_unitaire_eur: S.nombre('Prix unitaire payé après remise (vide = prix catalogue)', 0, 1000) }, ['produit_id', 'quantite']), 30, 1),
      mode_livraison: S.texte('Mode : mondial_relay, delivery (domicile), domicile_frais (Chrono 18), pickup', 30, { pattern: '^[a-z_]{3,30}$' }),
      port_facture_eur: S.nombre('Frais de port payés par le client', 0, 100),
    }, ['lignes', 'mode_livraison', 'port_facture_eur']),
    async executer(ctx, a) {
      const ids = Array.from(new Set(a.lignes.map((l: any) => l.produit_id))) as string[];
      if (ids.some(id => !UUID_RE.test(id))) throw new ErreurOutil('Produit invalide');
      const prods = (lu(await ctx.db.from('products').select('id, name_fr, price').in('id', ids), 'produits') as any[]) || [];
      const prix = new Map(prods.map(p => [p.id, Number(p.price)]));
      if (prods.length !== ids.length) throw new ErreurOutil('Produit inconnu dans les lignes.', 'introuvable');
      const port = Math.round(a.port_facture_eur * 100);
      const commande = (remise: boolean) => {
        const lignes = a.lignes.map((l: any) => ({ productId: l.produit_id.toLowerCase(), quantite: l.quantite, prixUnitaireMinor: Math.round(((remise && l.prix_unitaire_eur !== undefined) ? l.prix_unitaire_eur : prix.get(l.produit_id)!) * 100) }));
        return { devise: 'EUR', mode: a.mode_livraison, portMinor: port, totalMinor: lignes.reduce((s: number, l: any) => s + l.prixUnitaireMinor * l.quantite, 0) + port, lignes };
      };
      const s = await sources(ctx.maintenant);
      const avec = commande(true), sans = commande(false);
      const juger = (c: ReturnType<typeof commande>) => {
        const v = evaluerRentabilite(c, s);
        return v.ok
          ? { rentable: true, encaissement_eur: eur(c.totalMinor), contribution_eur: eur(v.contributionMinor), taux: Math.round(v.taux * 1000) / 1000, couts: Object.fromEntries(Object.entries(v.couts).map(([k, m]: [string, any]) => [k, { eur: eur(m?.minor), etat: m?.etat === 'realized' ? 'reel' : m?.etat === 'estimated' ? 'estime' : 'manquant', source: m?.source ?? null }])) }
          : { rentable: false, encaissement_eur: eur(c.totalMinor), motif: v.motif, contribution_eur: eur(v.contributionMinor), manquants: v.manquants };
      };
      const offre = juger(avec), catalogue = juger(sans);
      // Un refus (coût manquant, plancher non fixé…) n'est jamais présenté comme une estimation.
      const refus = [offre, catalogue].filter(v => !v.rentable).length;
      return {
        donnees: {
          offre, prix_catalogue: catalogue,
          modes_avec_cout_connu: Object.keys(s.transport), plancher_eur: eur(s.plancherMinor), taux_minimal: s.tauxMin,
          produits: prods.map(p => ({ id: p.id, nom: p.name_fr, prix_catalogue: Number(p.price) })),
        },
        statut_donnees: refus === 0 ? 'estime' : refus === 2 ? 'manquant' : 'mixte', sources: ['garde-fou Conversion (coûts Supply S06)', 'public.products', 'growth.v_paid_orders', 'supply.mouvements_stripe'],
        avertissements: ['Contribution avant acquisition et avant charges fixes : estimation sur coûts réels récents, pas un résultat comptable.', 'motif « plancher_non_fixe » : le titulaire n’a pas encore fixé le plancher de contribution ; le calcul des coûts reste lisible dans « manquants ».'],
      };
    },
  },
];
