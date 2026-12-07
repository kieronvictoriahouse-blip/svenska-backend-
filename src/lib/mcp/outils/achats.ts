import { GET as routeAchatsLire, POST as routeAchatsProposer } from '@/app/api/supply/achats/route';
import { GET as routeOpportunites } from '@/app/api/supply/opportunites/route';
import { POST as routeOutils } from '@/app/api/supply/outils/route';
import { GET as routePrix } from '@/app/api/supply/prix/route';
import { PARAMS_DEFAUT } from '@/lib/supply/transport/tournee';
import { S } from '../schema';
import type { Outil } from '../types';
import { ErreurOutil } from '../types';
import { arrondi, euros, lu, statutDeFaits, UUID_RE, viaRoute } from './communs';

/* E. Achats et supply chain — propositions, budget, simulations et liste
   d'achat Gekås. La proposition est celle du moteur Supply (même calcul,
   même enregistrement « proposee ») : rien n'est acheté, rien n'est
   envoyé à un fournisseur. */

/* Change : celui du modèle de tournée du moteur Supply (hypothèse datée
   dans le code de Supply), présenté comme tel. */
function tauxSekParEur(): { taux: number; source: string } {
  return { taux: PARAMS_DEFAUT.sekParEur, source: 'hypothèse du moteur Supply (transport/tournee.ts, PARAMS_DEFAUT.sekParEur)' };
}

export const outilsAchats: Outil[] = [
  {
    nom: 'achats_propositions',
    titre: 'Propositions d’achat du moteur Supply',
    domaine: 'achats',
    niveau: 1,
    lectureSeule: true,
    description: 'Dernières propositions d’achat (réassort, croissance, tests) avec leurs lignes, budget, dépense, statut et motif. Les décisions restent au titulaire dans le back-office.',
    entree: S.objet({ limite: S.entier('Nombre de propositions', 1, 10, 3) }),
    async executer(ctx, a) {
      const r = await viaRoute(ctx, routeAchatsLire, { chemin: '/api/supply/achats' });
      const props = Array.isArray(r?.propositions) ? r.propositions.slice(0, a.limite) : [];
      return { donnees: props, statut_donnees: 'estime', sources: ['supply.propositions_achat', 'supply.proposition_lignes'] };
    },
  },
  {
    nom: 'achats_budget',
    finance: true,
    titre: 'Budget d’achat disponible',
    domaine: 'achats',
    niveau: 1,
    lectureSeule: true,
    description: 'Budget d’achat calculé par le moteur Supply (fait achats.budget), trésorerie disponible prudente, dettes fournisseurs et provision de cotisations, avec statut et fraîcheur.',
    entree: S.objet({}),
    async executer(ctx) {
      const cles = ['achats.budget', 'achats.dettes_fournisseurs', 'tresorerie.disponible_prudent', 'tresorerie.solde_banque', 'cotisations.provision'];
      const r = lu(await ctx.db.schema('supply').from('faits').select('cle, montant_minor, statut, fiabilite, source, maj_le').eq('boutique_id', 'sc').in('cle', cles), 'faits') as any[];
      return {
        donnees: (r || []).map(f => ({ cle: f.cle, montant_eur: euros(f.montant_minor), statut: f.statut, fiabilite: f.fiabilite, source: f.source, maj_le: f.maj_le })),
        statut_donnees: statutDeFaits((r || []).map(f => f.statut)),
        sources: ['supply.faits'],
      };
    },
  },
  {
    nom: 'achats_preparer_liste_gekas',
    titre: 'Préparer une liste d’achat Gekås (en suédois)',
    domaine: 'achats',
    niveau: 2,
    lectureSeule: false,
    description: 'Lance le calcul de proposition d’achat du moteur Supply pour un budget donné (en SEK ou en EUR), l’enregistre comme proposition « proposee » (rien n’est acheté), puis rend la liste pour l’acheteuse en Suède : noms suédois, quantités, dernier prix relevé en magasin et total estimé en couronnes, triés par enveloppe (réassort, croissance, tests). À utiliser pour « prépare une liste Gekås avec 10 000 SEK ».',
    entree: S.objet({
      budget_sek: S.entier('Budget en couronnes suédoises', 500, 200_000),
      budget_eur: S.nombre('Budget en euros (si pas de SEK)', 50, 20_000),
      magasin: S.texte('Magasin pour les prix relevés', 40, { default: 'Gekås' }),
    }),
    async executer(ctx, a) {
      if (a.budget_sek == null && a.budget_eur == null) throw new ErreurOutil('Donner budget_sek ou budget_eur.');
      const change = tauxSekParEur();
      const budgetEur = a.budget_eur ?? Math.round((a.budget_sek / change.taux) * 100) / 100;
      const prop = await viaRoute(ctx, routeAchatsProposer, { methode: 'POST', chemin: '/api/supply/achats', corps: { budget_eur: budgetEur } });
      const choix: any[] = Array.isArray(prop?.choix) ? prop.choix : [];
      const ids = choix.map(c => String(c.id)).filter(id => UUID_RE.test(id));
      const [produits, prix] = ids.length ? await Promise.all([
        ctx.db.from('products').select('id, name_sv, name_fr, ean').in('id', ids),
        ctx.db.schema('supply').from('prix_fournisseurs').select('product_id, magasin, releve_le, prix_sek').eq('boutique_id', 'sc').in('product_id', ids).order('releve_le', { ascending: false }).limit(1000),
      ]) : [{ data: [], error: null }, { data: [], error: null }];
      const nom = new Map(((produits as any).data || []).map((p: any) => [p.id, p]));
      const dernierPrix = new Map<string, { prix: number; magasin: string; le: string }>();
      const cible = String(a.magasin || 'Gekås').toLowerCase().slice(0, 4);
      for (const l of ((prix as any).data || []) as any[]) {
        if (dernierPrix.has(l.product_id)) continue;
        if (String(l.magasin).toLowerCase().startsWith(cible)) dernierPrix.set(l.product_id, { prix: Number(l.prix_sek), magasin: l.magasin, le: l.releve_le });
      }
      const ENV: Record<string, string> = { reassort: 'Påfyllning', croissance: 'Tillväxt', tests: 'Test' };
      let totalSek = 0, sansPrix = 0;
      const lignes = choix.map(c => {
        const p: any = nom.get(String(c.id)) || {};
        const pr = dernierPrix.get(String(c.id));
        const sousTotal = pr ? Math.round(pr.prix * Number(c.quantite) * 100) / 100 : null;
        if (sousTotal === null) sansPrix++; else totalSek += sousTotal;
        return {
          enveloppe: c.enveloppe, avdelning: ENV[c.enveloppe] || c.enveloppe,
          produkt: p.name_sv || c.nom || p.name_fr || c.id, nom_fr: p.name_fr || c.nom || null, ean: p.ean || null,
          antal: c.quantite, senaste_pris_sek: pr?.prix ?? null, pris_datum: pr?.le ?? null, delsumma_sek: sousTotal,
          cout_estime_eur: arrondi(c.cout), marge_attendue_eur: arrondi(c.margeAttendue),
        };
      });
      const texte = [
        `Inköpslista – ${a.magasin || 'Gekås'} – budget ${a.budget_sek ?? Math.round(budgetEur * change.taux)} kr`,
        ...['reassort', 'croissance', 'tests'].flatMap(env => {
          const l = lignes.filter(x => x.enveloppe === env);
          return l.length ? [``, `## ${ENV[env]}`, ...l.map(x => `- ${x.antal} × ${x.produkt}${x.ean ? ` (EAN ${x.ean})` : ''}${x.senaste_pris_sek ? ` — ca ${x.senaste_pris_sek} kr/st` : ''}`)] : [];
        }),
        ``, `Uppskattad summa: ${Math.round(totalSek)} kr${sansPrix ? ` (+ ${sansPrix} varor utan registrerat pris)` : ''}`,
      ].join('\n');
      return {
        donnees: {
          proposition_id: prop?.id ?? null, statut_proposition: prop?.statut ?? null, motif: prop?.motif ?? null,
          budget_eur: budgetEur, change_sek_par_eur: change.taux, change_source: change.source,
          total_estime_sek: Math.round(totalSek), lignes_sans_prix: sansPrix, lignes, liste_suedois: texte,
        },
        statut_donnees: 'estime',
        sources: ['moteur Supply (POST /api/supply/achats)', 'supply.prix_fournisseurs', 'public.products'],
        avertissements: [
          'Proposition enregistrée « proposee » dans le moteur Supply : aucun achat, aucun envoi. Le titulaire la valide dans Supply.',
          'Les prix en couronnes sont les derniers relevés (tickets) : estimation, les prix en magasin peuvent avoir changé.',
        ],
      };
    },
  },
  {
    nom: 'achats_comparer_fournisseurs',
    titre: 'Comparer les prix fournisseurs',
    domaine: 'achats',
    niveau: 1,
    lectureSeule: true,
    description: 'Comparaison des prix relevés par produit et magasin suédois (meilleur magasin, variation depuis le premier relevé), d’après les tickets et l’assistant d’achat.',
    entree: S.objet({ limite: S.entier('Nombre de produits', 1, 100, 40) }),
    async executer(ctx, a) {
      const r = await viaRoute(ctx, routePrix, { chemin: '/api/supply/prix' });
      return { donnees: { releves: r?.releves ?? null, produits: Array.isArray(r?.produits) ? r.produits.slice(0, a.limite) : [] }, statut_donnees: 'reel', sources: ['supply.prix_fournisseurs'] };
    },
  },
  {
    nom: 'achats_historique_couts',
    finance: true,
    titre: 'Historique des coûts d’achat d’un produit',
    domaine: 'achats',
    niveau: 1,
    lectureSeule: true,
    description: 'Relevés de prix d’achat d’un produit par magasin et par date (couronnes, change estimé et réalisé).',
    entree: S.objet({ produit_id: S.uuid('Identifiant du produit') }, ['produit_id']),
    async executer(ctx, a) {
      const r = lu(await ctx.db.schema('supply').from('prix_fournisseurs').select('magasin, releve_le, prix_sek, change_estime, change_realise, source').eq('boutique_id', 'sc').eq('product_id', a.produit_id).order('releve_le', { ascending: false }).limit(100), 'prix') as any[];
      return { donnees: r || [], statut_donnees: (r || []).length ? 'reel' : 'manquant', sources: ['supply.prix_fournisseurs'] };
    },
  },
  {
    nom: 'achats_simuler_tournee',
    finance: true,
    titre: 'Simuler le coût d’une tournée d’achat',
    domaine: 'achats',
    niveau: 2,
    lectureSeule: false,
    idempotent: true,
    description: 'Coût rendu d’une tournée en Suède pour une valeur d’achat (et un poids si connu) : rémunération acheteuse, kilomètres, colis, emballage, taux de coût logistique, et grille 300–3 000 €. Calcul du moteur Supply ; la simulation est gardée dans supply.simulations.',
    entree: S.objet({
      valeur_eur: S.nombre('Valeur des achats en euros', 0, 50_000),
      kg: S.nombre('Poids total en kg (sinon estimé)', 0, 10_000),
      taux_cible: S.nombre('Taux de coût logistique visé (0,01–1)', 0.01, 1),
    }, ['valeur_eur']),
    async executer(ctx, a) {
      const r = await viaRoute(ctx, routeOutils, { methode: 'POST', chemin: '/api/supply/outils', corps: { outil: 'tournee', valeur_eur: a.valeur_eur, kg: a.kg ?? null, taux_cible: a.taux_cible ?? null } });
      return { donnees: r, statut_donnees: 'estime', sources: ['moteur Supply S05 (transport/tournee.ts)'], avertissements: a.kg == null ? ['Poids non fourni : estimé à partir de la valeur (hypothèse).'] : undefined };
    },
  },
  {
    nom: 'achats_simuler_niveaux',
    finance: true,
    titre: 'Simuler la rentabilité à un niveau de chiffre d’affaires',
    domaine: 'achats',
    niveau: 2,
    lectureSeule: false,
    idempotent: true,
    description: 'Simulation S12 du moteur Supply : résultat mensuel pour chaque niveau de chiffre d’affaires (1 500 à 50 000 € par défaut), avec les règles fiscales datées du moteur. Utile pour « plan pour atteindre 25 000 € de CA mensuel rentable ». Toutes les hypothèses sont obligatoires (le moteur ne les invente pas) : les lire d’abord avec finance_faits si besoin, et dire à l’utilisateur lesquelles sont supposées.',
    entree: S.objet({
      hypotheses: S.objet({
        tauxAchat: S.nombre('Coût des marchandises / CA (0–1), hors port entrant', 0, 1),
        tauxFraisPaiement: S.nombre('Frais de paiement / CA (0–0,2)', 0, 0.2),
        tauxExpedition: S.nombre('Expédition / CA (0–0,5)', 0, 0.5),
        tauxEmballage: S.nombre('Emballage / CA (0–0,2)', 0, 0.2),
        chargesFixesMensuelles: S.nombre('Charges fixes mensuelles en €', 0, 100_000),
        panierMoyen: S.nombre('Panier moyen en €', 1, 10_000),
        valeurTournee: S.nombre('Valeur d’une tournée d’achat en €', 1, 50_000),
        minutesPreparationCommande: S.nombre('Minutes de préparation par commande', 0, 240),
        tauxPortEntrant: S.nombre('Port entrant / achats (facultatif)', 0, 1),
        coutFixeTourneeEur: S.nombre('Coût fixe par tournée en € (facultatif)', 0, 10_000),
      }, ['tauxAchat', 'tauxFraisPaiement', 'tauxExpedition', 'tauxEmballage', 'chargesFixesMensuelles', 'panierMoyen', 'valeurTournee', 'minutesPreparationCommande']),
      niveaux: S.liste('Niveaux de CA mensuel à simuler (€)', S.nombre('CA mensuel', 0, 1_000_000), 20),
    }, ['hypotheses']),
    async executer(ctx, a) {
      const r = await viaRoute(ctx, routeOutils, { methode: 'POST', chemin: '/api/supply/outils', corps: { outil: 'simulation', hypotheses: a.hypotheses, niveaux: a.niveaux } });
      return { donnees: r, statut_donnees: 'estime', sources: ['moteur Supply S12 (simulation/niveaux.ts)', 'supply.hypotheses_fiscales'] };
    },
  },
  {
    nom: 'achats_tickets_receptions',
    titre: 'Tickets d’achat et réceptions récents',
    domaine: 'achats',
    niveau: 1,
    lectureSeule: true,
    description: 'Derniers tickets de caisse d’achat (magasin, date, devise, total) et réceptions de marchandises (numéro, statut, fournisseur).',
    entree: S.objet({ limite: S.entier('Nombre de lignes de chaque type', 1, 50, 10) }),
    async executer(ctx, a) {
      const [t, r] = await Promise.all([
        ctx.db.from('purchase_tickets').select('id, store, purchased_at, currency, exchange_rate, total_ocr, total_lines, goods_eur_ht, status, purchase_order_id, reception_id').order('purchased_at', { ascending: false }).limit(a.limite),
        ctx.db.from('receptions').select('id, number, supplier_name, status, received_at, purchase_order_id').order('created_at', { ascending: false }).limit(a.limite),
      ]);
      return { donnees: { tickets: lu(t, 'tickets'), receptions: lu(r, 'réceptions') }, statut_donnees: 'reel', sources: ['public.purchase_tickets', 'public.receptions'] };
    },
  },
  {
    nom: 'achats_opportunites',
    titre: 'Opportunités d’assortiment (MIE → Supply)',
    domaine: 'achats',
    niveau: 1,
    lectureSeule: true,
    description: 'Opportunités d’approvisionnement publiées par Market Intelligence (contrat v_opportunites_appro_v1 : sujet, produit, niveau de demande, confiance, marge unitaire estimée) avec la décision Supply éventuelle.',
    entree: S.objet({ limite: S.entier('Nombre maximum', 1, 100, 40) }),
    async executer(ctx, a) {
      const r = await viaRoute(ctx, routeOpportunites, { chemin: '/api/supply/opportunites' });
      return { donnees: { disponible: r?.disponible, opportunites: Array.isArray(r?.opportunites) ? r.opportunites.slice(0, a.limite) : [] }, statut_donnees: 'estime', sources: ['growth.v_opportunites_appro_v1', 'supply.decisions_opportunites'] };
    },
  },
];
