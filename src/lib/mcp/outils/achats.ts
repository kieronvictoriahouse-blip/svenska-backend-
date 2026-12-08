import { GET as routeAchatsLire } from '@/app/api/supply/achats/route';
import { choixLisibles, simulerAchat, statutErreur } from '@/lib/supply/lecture';
import { lireParametres } from '@/lib/supply/db';
import { choisirFournisseurs, memeEnseigne } from '@/lib/supply/fournisseurs/nom';
import { REGLE_VERSION } from '@/lib/supply/commun';
import { GET as routeOpportunites } from '@/app/api/supply/opportunites/route';
import { GET as routePrix } from '@/app/api/supply/prix/route';
import { NIVEAUX, simuler, type Hypotheses } from '@/lib/supply/simulation/niveaux';
import { coutTournee, grille, MOTIF_PART_MANQUANTE, PARAMS_DEFAUT, paramsTournee, partManquante, type ParamsTournee, validerVoyage, type Voyage, VOYAGE_DEFAUT } from '@/lib/supply/transport/tournee';
import { S } from '../schema';
import type { Outil } from '../types';
import { ErreurOutil } from '../types';
import { arrondi, euros, lu, masquerMontants, statutDeFaits, statutFait, UUID_RE, viaRoute, voirFinance } from './communs';

/* E. Achats et supply chain — propositions, budget, simulations et liste
   d'achat Gekås. La proposition est celle du moteur Supply (même calcul,
   même enregistrement « proposee ») : rien n'est acheté, rien n'est
   envoyé à un fournisseur. */

/* Change : celui du modèle de tournée du moteur Supply (hypothèse datée
   dans le code de Supply), présenté comme tel. */
function tauxSekParEur(): { taux: number; source: string } {
  return { taux: PARAMS_DEFAUT.sekParEur, source: 'hypothèse du moteur Supply (transport/tournee.ts, PARAMS_DEFAUT.sekParEur)' };
}

const ENV_SV: Record<string, string> = { reassort: 'Påfyllning', croissance: 'Tillväxt', tests: 'Test' };

/** Texte suédois de la liste Gekås (pure, testée seule : F13). Sans la portée
 *  finance : ni budget, ni prix, ni somme, même si une ligne porte un prix. */
export function texteListeGekas(p: { magasin: string; budgetSek: number; lignes: Array<Record<string, any>>; fin: boolean; totalSek: number; sansPrix: number }): string {
  const { fin } = p;
  return [
    `Inköpslista – ${p.magasin}${fin ? ` – budget ${p.budgetSek} kr` : ''}`,
    ...['reassort', 'croissance', 'tests'].flatMap(env => {
      const l = p.lignes.filter(x => x.enveloppe === env);
      return l.length ? [``, `## ${ENV_SV[env]}`, ...l.map(x => `- ${x.antal} × ${x.produkt}${x.ean ? ` (EAN ${x.ean})` : ''}${fin && x.senaste_pris_sek ? ` — ca ${x.senaste_pris_sek} kr/st` : ''}`)] : [];
    }),
    ...(fin ? [``, `Uppskattad summa: ${Math.round(p.totalSek)} kr${p.sansPrix ? ` (+ ${p.sansPrix} varor utan registrerat pris)` : ''}`] : []),
  ].join('\n');
}

export const outilsAchats: Outil[] = [
  {
    nom: 'achats_propositions',
    titre: 'Propositions d’achat du moteur Supply',
    domaine: 'achats',
    niveau: 1,
    lectureSeule: true,
    description: 'Dernières propositions d’achat (réassort, croissance, tests) avec leurs lignes (produit, enveloppe, quantité), statut et motif. Budget, dépense, coûts, marges attendues et prix plafond en couronnes seulement avec la portée finance. Les décisions restent au titulaire dans le back-office.',
    entree: S.objet({ limite: S.entier('Nombre de propositions', 1, 10, 3) }),
    async executer(ctx, a) {
      const r = await viaRoute(ctx, routeAchatsLire, { chemin: '/api/supply/achats' });
      const fin = voirFinance(ctx);
      // Recopie clé par clé (la lecture Supply fait select('*')) : une colonne ajoutée plus tard ne sort pas d'elle-même.
      const props = (Array.isArray(r?.propositions) ? r.propositions.slice(0, a.limite) : []).map((p: any) => ({
        id: p.id, calcule_le: p.calcule_le, statut: p.statut, decide_par: p.decide_par, decide_le: p.decide_le,
        motif: fin ? p.motif ?? null : masquerMontants(p.motif),
        ...(fin ? { budget_eur: euros(p.budget_minor), depense_eur: euros(p.depense_minor), parametres: p.parametres ?? null } : {}),
        lignes: (Array.isArray(p.lignes) ? p.lignes : []).map((l: any) => ({
          product_id: l.product_id, enveloppe: l.enveloppe, quantite: l.quantite,
          ...(fin ? { cout_eur: euros(l.cout_minor), marge_attendue_eur: euros(l.marge_attendue_minor), prix_max_sek: l.prix_max_sek ?? null } : {}),
        })),
      }));
      return {
        donnees: props, statut_donnees: 'estime', sources: ['supply.propositions_achat', 'supply.proposition_lignes'],
        avertissements: fin ? undefined : ['Sans la portée finance : budget, dépense, coûts, marges, prix plafond et minimum de tournée sont retirés, et les montants cités dans un motif sont masqués.'],
      };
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
      const r = (lu(await ctx.db.schema('supply').from('faits').select('cle, montant_minor, statut, fiabilite, source, maj_le').eq('boutique_id', 'sc').eq('regle_version', REGLE_VERSION).in('cle', cles), 'faits') as any[]) || [];
      // Règle des 36 h du moteur (N2 de Supply) : un budget périmé est « manquant », son montant n'est pas rendu.
      const lignes = r.map(f => {
        const statut = statutFait(f, ctx.maintenant);
        const vieux = statut === 'manquant' && f.statut !== 'manquant';
        return { cle: f.cle, montant_eur: vieux ? null : euros(f.montant_minor), statut, perime: vieux, fiabilite: f.fiabilite, source: f.source, maj_le: f.maj_le };
      });
      const absents = cles.filter(c => !r.some(f => f.cle === c));
      const avert = [
        ...(lignes.some(f => f.perime) ? ['Fait de plus de 36 h : périmé, présenté « manquant » (règle du moteur Supply). Relancer le calcul du matin avant de décider.'] : []),
        ...(absents.length ? [`Faits absents : ${absents.join(', ')}.`] : []),
      ];
      return {
        donnees: lignes,
        statut_donnees: absents.length ? (lignes.length ? 'mixte' : 'manquant') : statutDeFaits(lignes.map(f => f.statut)),
        sources: ['supply.faits'],
        avertissements: avert.length ? avert : undefined,
      };
    },
  },
  {
    nom: 'achats_preparer_liste_gekas',
    titre: 'Préparer une liste d’achat Gekås (en suédois)',
    domaine: 'achats',
    niveau: 2,
    lectureSeule: true,
    description: 'Simule la proposition d’achat du moteur Supply pour un budget donné (en SEK ou en EUR) chez UN magasin (Gekås par défaut : ses coûts et conditionnements, les produits qu’il ne fournit pas écartés), SANS l’enregistrer, puis rend la liste pour l’acheteuse en Suède : noms suédois, EAN, quantités (dernier prix relevé et total estimé en couronnes seulement avec la portée finance), triés par enveloppe (réassort, croissance, tests). Dire tel quel à l’utilisateur : un produit sans coût est écarté ; un panier sous le minimum de tournée donne « attendre ». À utiliser pour « prépare une liste Gekås avec 10 000 SEK ».',
    entree: S.objet({
      budget_sek: S.entier('Budget en couronnes suédoises', 500, 200_000),
      budget_eur: S.nombre('Budget en euros (si pas de SEK)', 50, 20_000),
      magasin: S.texte('Magasin (fournisseur) : début du nom', 40, { default: 'Gekås', minLength: 3 }),
    }),
    async executer(ctx, a) {
      if (a.budget_sek == null && a.budget_eur == null) throw new ErreurOutil('Donner budget_sek ou budget_eur.');
      const change = tauxSekParEur();
      const budgetEur = a.budget_eur ?? Math.round((a.budget_sek / change.taux) * 100) / 100;
      // Fournisseur : fiche « supplier » du back-office (id et raison sociale seulement, aucun nom de personne).
      const motif = String(a.magasin || 'Gekås').trim();
      // Comparaison sans accents ni casse (« Gekås » trouve « GEKAS ») : correctif opérationnel du 8/12, point 5.
      const tous = (lu(await ctx.db.from('contacts').select('id, company').eq('type', 'supplier').eq('is_active', true).limit(500), 'fournisseurs') as any[]) || [];
      const fs = choisirFournisseurs(tous, motif);
      if (!fs.length) throw new ErreurOutil(`Aucun fournisseur actif dont le nom commence par « ${motif} ».`, 'introuvable');
      if (fs.length > 1) throw new ErreurOutil(`Plusieurs fournisseurs correspondent : ${fs.map(f => f.company).join(', ')}. Préciser le nom.`);
      let sim: Awaited<ReturnType<typeof simulerAchat>>;
      try {
        sim = await simulerAchat('sc', { budget_eur: budgetEur, fournisseur_id: fs[0].id }, ctx.maintenant);
      } catch (e) {
        const s = statutErreur(e);
        if (s === 400) throw new ErreurOutil(`Entrée refusée par le moteur Supply : ${(e as Error).message}`);
        if (s === 500) throw new ErreurOutil('Lecture Supply indisponible : aucune liste (jamais de liste partielle).', 'indisponible');
        throw e;
      }
      const prop = { ...sim.prop, choix: choixLisibles(sim) };
      const choix: any[] = prop.choix;
      const ids = choix.map(c => String(c.id)).filter(id => UUID_RE.test(id));
      const [produits, prix] = ids.length ? await Promise.all([
        ctx.db.from('products').select('id, name_sv, name_fr, ean').in('id', ids),
        ctx.db.schema('supply').from('prix_fournisseurs').select('product_id, magasin, releve_le, prix_sek').eq('boutique_id', 'sc').in('product_id', ids).order('releve_le', { ascending: false }).limit(1000),
      ]) : [{ data: [], error: null }, { data: [], error: null }];
      const nom = new Map(((produits as any).data || []).map((p: any) => [p.id, p]));
      const dernierPrix = new Map<string, { prix: number; magasin: string; le: string }>();
      // Magasin du ticket (texte libre : « Gekås Ullared »…) comparé sans accents ni casse, mot entier, à la fiche choisie
      // (« GEKAS ») — pas à la saisie, qui pourrait désigner une autre enseigne (« ICA » ≠ « ICA Maxi ») : correctif du 8/12, point 5.
      for (const l of ((prix as any).data || []) as any[]) {
        if (dernierPrix.has(l.product_id)) continue;
        if (Number(l.prix_sek) > 0 && memeEnseigne(l.magasin, fs[0].company)) dernierPrix.set(l.product_id, { prix: Number(l.prix_sek), magasin: l.magasin, le: l.releve_le });
      }
      const ENV: Record<string, string> = { reassort: 'Påfyllning', croissance: 'Tillväxt', tests: 'Test' };
      // Sans la portée finance (B1 de Supply) : produits, EAN et quantités seulement — ni prix d'achat, ni sommes, ni budget.
      const fin = voirFinance(ctx);
      let totalSek = 0, sansPrix = 0;
      const lignes = choix.map(c => {
        const p: any = nom.get(String(c.id)) || {};
        const pr = dernierPrix.get(String(c.id));
        const sousTotal = pr ? Math.round(pr.prix * Number(c.quantite) * 100) / 100 : null;
        if (sousTotal === null) sansPrix++; else totalSek += sousTotal;
        return {
          enveloppe: c.enveloppe as string, avdelning: ENV[c.enveloppe] || c.enveloppe,
          produkt: p.name_sv || c.nom || p.name_fr || c.id, nom_fr: p.name_fr || c.nom || null, ean: p.ean || null,
          antal: c.quantite,
          ...(fin ? { senaste_pris_sek: pr?.prix ?? null, pris_datum: pr?.le ?? null, delsumma_sek: sousTotal, cout_estime_eur: arrondi(c.cout), marge_attendue_eur: arrondi(c.margeAttendue) } : {}),
        } as Record<string, any>;
      });
      const texte = texteListeGekas({ magasin: a.magasin || 'Gekås', budgetSek: a.budget_sek ?? Math.round(budgetEur * change.taux), lignes, fin, totalSek, sansPrix });
      const avert = [
        'Simulation NON enregistrée : aucune proposition, aucune commande, aucun envoi. Pour l’enregistrer et la valider : Supply → Achats.',
        ...(fin ? [
          'Les prix en couronnes sont les derniers relevés (tickets) : estimation, les prix en magasin peuvent avoir changé.',
          `Change : ${change.taux} kr/€, règle du titulaire (pas le taux BCE).`,
        ] : ['Sans la portée finance : liste sans prix d’achat, sans sommes ni budget (produits, EAN et quantités seulement).']),
      ];
      if (prop.exclus.length) avert.push(`${prop.exclus.length} produit(s) écarté(s) (motif par ligne dans « exclus », par ex. coût d’achat inconnu).`);
      if (prop.statut === 'attendre') {
        // N8 de Supply : « hypothèse non validée » seulement si le réglage achats.minimum_tournee_eur est vide (valeur par défaut du moteur).
        const params = await lireParametres('sc');
        const regle = params['achats.minimum_tournee_eur'] != null && params['achats.minimum_tournee_eur'] !== '';
        avert.push(`Statut « attendre » : panier sous le minimum de tournée${fin ? ` (${sim.minimum} €)` : ''}. ${regle ? 'Ce minimum est celui réglé par le titulaire (Supply → Paramètres).' : 'Ce minimum est la valeur par défaut du moteur Supply, pas encore validée par le titulaire.'}`);
      }
      if (prop.statut === 'budget_inconnu') avert.push('Budget inconnu : aucune liste chiffrée (jamais de budget inventé).');
      return {
        donnees: {
          statut_proposition: prop.statut, motif: fin ? prop.motif : masquerMontants(prop.motif), fournisseur: fs[0].company,
          ...(fin ? { minimum_tournee_eur: sim.minimum, budget_eur: budgetEur, change_sek_par_eur: change.taux, change_source: change.source, total_estime_sek: Math.round(totalSek), lignes_sans_prix: sansPrix } : {}),
          lignes, liste_suedois: texte,
          exclus: prop.exclus.map(x => ({ produit: sim.noms[x.id] || x.id, quantite: x.quantite, motif: fin ? x.motif : masquerMontants(x.motif), enveloppe: x.enveloppe })),
        },
        statut_donnees: prop.statut === 'proposee' ? 'estime' : 'manquant',
        sources: ['moteur Supply (simulerAchat, src/lib/supply/lecture.ts, sans écriture)', 'supply.prix_fournisseurs', 'public.products', 'public.contacts (fournisseur)'],
        avertissements: avert,
      };
    },
  },
  {
    nom: 'achats_comparer_fournisseurs',
    titre: 'Comparer les prix fournisseurs',
    domaine: 'achats',
    niveau: 1,
    lectureSeule: true,
    finance: true,
    description: 'Comparaison des prix d’achat relevés par produit et magasin suédois (meilleur magasin, variation depuis le premier relevé), d’après les tickets et l’assistant d’achat.',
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
    lectureSeule: true,
    description: 'Coût rendu d’une tournée en Suède pour une valeur d’achat (et un poids si connu) : rémunération acheteuse, kilomètres, colis, emballage, taux de coût logistique, et grille 300–3 000 €. Type de voyage facultatif : professionnel (kilométrage compté), personnel (kilométrage non compté), mixte (kilométrage à la part professionnelle, à donner) ; transport dans notre véhicule (ni colis ni emballage de colis) ou par colis. Sans voyage : professionnel par colis. Fonctions pures du moteur Supply (S05), paramètres réglés par le titulaire sinon ceux du modèle ; rien n’est écrit.',
    entree: S.objet({
      valeur_eur: S.nombre('Valeur des achats en euros', 0, 50_000),
      kg: S.nombre('Poids total en kg (sinon estimé)', 0, 10_000),
      taux_cible: S.nombre('Taux de coût logistique visé (0,01–1)', 0.01, 1),
      voyage: S.objet({
        type: S.choix('Type de voyage', ['professionnel', 'personnel', 'mixte']),
        transport: S.choix('Transport de la marchandise', ['vehicule', 'colis']),
        part_pro: S.nombre('Part professionnelle du voyage mixte (0–1 exclus), jamais supposée', 0.01, 0.99),
      }, ['type', 'transport']),
    }, ['valeur_eur']),
    async executer(ctx, a) {
      // Même montage que la route /api/supply/outils (outil « tournee »), sans l'appeler.
      const avert: string[] = [];
      let p: ParamsTournee = { ...PARAMS_DEFAUT };
      try { p = paramsTournee((await lireParametres('sc'))['transport.parametres']); }
      catch { avert.push('Paramètres réglés par le titulaire illisibles : paramètres du modèle.'); }
      let voyage: Voyage = VOYAGE_DEFAUT;
      if (a.voyage) {
        const v = validerVoyage(a.voyage);
        if (!v.ok) throw new ErreurOutil(v.erreur);
        voyage = v.voyage;
      }
      const kg = a.kg ?? a.valeur_eur * p.kgParEurRepli;
      if (partManquante(voyage)) {
        return { donnees: { cout: 'manquant', grille: null, params: p, voyage }, statut_donnees: 'manquant', sources: ['moteur Supply S05 (transport/tournee.ts)'], avertissements: [MOTIF_PART_MANQUANTE, ...avert] };
      }
      const r = { cout: coutTournee(a.valeur_eur, kg, p, voyage), grille: grille(p, a.taux_cible ?? 0.30, undefined, voyage), params: p, voyage, poids_statut: a.kg == null ? 'hypothese' : 'saisi' };
      if (a.kg == null) avert.push('Poids non fourni : estimé à partir de la valeur (hypothèse).');
      if (!a.voyage) avert.push('Type de voyage non donné : voyage professionnel, envoi par colis (modèle d’origine).');
      return { donnees: r, statut_donnees: 'estime', sources: ['moteur Supply S05 (transport/tournee.ts)'], avertissements: avert.length ? avert : undefined };
    },
  },
  {
    nom: 'achats_simuler_niveaux',
    finance: true,
    titre: 'Simuler la rentabilité à un niveau de chiffre d’affaires',
    domaine: 'achats',
    niveau: 2,
    lectureSeule: true,
    description: 'Simulation S12 du moteur Supply (fonction pure, rien n’est écrit) : résultat mensuel pour chaque niveau de chiffre d’affaires (1 500 à 50 000 € par défaut), avec les règles fiscales datées du moteur. Utile pour « plan pour atteindre 25 000 € de CA mensuel rentable ». Toutes les hypothèses sont obligatoires (le moteur ne les invente pas) : les lire d’abord avec finance_faits si besoin, et dire à l’utilisateur lesquelles sont supposées.',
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
      // Même montage que la route /api/supply/outils (outil « simulation »), sans l'enregistrement dans supply.simulations.
      // Les bornes des hypothèses sont celles de la route, imposées par le schéma d'entrée ; une facultative absente reste « non modélisée ».
      const hyp: Record<string, number> = {};
      for (const [k, v] of Object.entries(a.hypotheses as Record<string, unknown>)) if (typeof v === 'number') hyp[k] = v;
      const niveaux: number[] = Array.isArray(a.niveaux) && a.niveaux.length ? a.niveaux.slice(0, 20) : Array.from(NIVEAUX);
      const aujourdhui = ctx.maintenant.toISOString().slice(0, 10);
      const resultats = niveaux.map(n => simuler(n, hyp as unknown as Hypotheses, undefined, aujourdhui));
      return { donnees: { hypotheses: hyp, resultats }, statut_donnees: 'estime', sources: ['moteur Supply S12 (simulation/niveaux.ts)'], avertissements: ['Simulation non enregistrée ; pour la garder : Supply → Simulations.'] };
    },
  },
  {
    nom: 'achats_tickets_receptions',
    titre: 'Tickets d’achat et réceptions récents',
    domaine: 'achats',
    niveau: 1,
    lectureSeule: true,
    description: 'Derniers tickets de caisse d’achat (magasin, date, devise, statut ; totaux et change seulement avec la portée finance) et réceptions de marchandises (numéro, statut, fournisseur).',
    entree: S.objet({ limite: S.entier('Nombre de lignes de chaque type', 1, 50, 10) }),
    async executer(ctx, a) {
      // Totaux de ticket et change = dépenses d'achat : colonnes lues seulement avec la portée finance (B1 de Supply).
      const colonnes = 'id, store, purchased_at, currency, status, purchase_order_id, reception_id' + (voirFinance(ctx) ? ', exchange_rate, total_ocr, total_lines, goods_eur_ht' : '');
      const [t, r] = await Promise.all([
        ctx.db.from('purchase_tickets').select(colonnes).order('purchased_at', { ascending: false }).limit(a.limite),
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
