import { POST as routeAchatsEnregistrer } from '@/app/api/supply/achats/route';
import { REGLE_VERSION } from '@/lib/supply/commun';
import { estPerime } from '@/lib/supply/direction/questions';
import { choisirFournisseurs } from '@/lib/supply/fournisseurs/nom';
import { simulerAchat, statutErreur } from '@/lib/supply/lecture';
import { declarerTypeAction, preparerAction } from '../actions';
import { canonique, empreinte } from '../crypto';
import { S } from '../schema';
import type { Outil } from '../types';
import { ErreurOutil } from '../types';
import { arrondi, jourParis, lu, voirFinance } from './communs';

/* Lot 6 — Supply et logistique.
   Enregistrer une proposition d'achat du moteur Supply, pour la décision du
   titulaire dans Supply → Achats. Rien n'est acheté, aucun bon de commande
   n'est créé, rien n'est envoyé à un fournisseur : la proposition naît
   « proposee » et seule une décision du titulaire la fait avancer.
   Le brouillon de bon de commande attend l'avis de Supply : un bon
   « draft » compte déjà comme marchandise en route pour le réappro. */

const PAR_JOUR = 3;

/** Point d'injection des tests (le moteur lit la vraie base). */
export const dependances = { simulerAchat };

type ParamsProposition = { budget_eur: number | null; fournisseur_id: string | null };

declarerTypeAction({
  type: 'achats.proposition',
  niveau: 3,
  titre: 'Enregistrer une proposition d’achat (décision au titulaire)',
  conversationPossible: true,
  // Point 2 : proposition commerciale, recalculée par le moteur Supply à la confirmation ; rien n'est acheté.
  validite: 'longue',
  async executeur({ pont, action }) {
    const p = action.params as ParamsProposition;
    const r = await pont.appeler(routeAchatsEnregistrer, { methode: 'POST', chemin: '/api/supply/achats', corps: { ...(p.budget_eur != null ? { budget_eur: p.budget_eur } : {}), ...(p.fournisseur_id ? { fournisseur_id: p.fournisseur_id } : {}) } });
    if (r.statut !== 201 || !r.json?.id) throw new Error(String(r.json?.error || `enregistrement refusé (${r.statut})`).slice(0, 200));
    const statut = r.json.statut ?? null;
    // Recalculée à la confirmation : le moteur peut dire « attendre » ou « budget inconnu » ; le dire en clair.
    const note = statut === 'proposee' ? null : statut === 'attendre' ? 'Enregistrée au statut « attendre » : panier sous le minimum de tournée, rien à acheter pour l’instant.'
      : statut === 'budget_inconnu' ? 'Enregistrée au statut « budget inconnu » : budget du mois (S07) absent ou périmé à la confirmation.' : `Enregistrée au statut « ${String(statut)} ».`;
    return { proposition_id: r.json.id, statut, lignes: Array.isArray(r.json.choix) ? r.json.choix.length : null, note };
  },
});

/** Budget saisi comparé au budget du mois (S07, version de règle courante, 36 h au plus). Texte réservé à la portée finance. */
async function comparerS07(db: any, budgetEur: number, maintenant: Date): Promise<string | null> {
  const r = await db.schema('supply').from('faits').select('montant_minor, statut, maj_le').eq('boutique_id', 'sc').eq('cle', 'achats.budget').eq('regle_version', REGLE_VERSION).maybeSingle();
  const f = r?.error ? null : r?.data;
  if (!f || f.statut === 'manquant' || f.montant_minor == null) return 'Budget saisi : le budget du mois (S07) est inconnu, aucune comparaison possible.';
  if (estPerime(f, maintenant)) return 'Budget saisi : le budget du mois (S07) est périmé (plus de 36 h), aucune comparaison fiable.';
  const s07 = Number(f.montant_minor) / 100;
  return budgetEur > s07 ? `Budget saisi supérieur au budget du mois (S07 : ${arrondi(s07)} €) : dépassement de ${arrondi(budgetEur - s07)} €.` : null;
}

export const outilsApprovisionnement: Outil[] = [
  {
    nom: 'achats_preparer_proposition',
    titre: 'Préparer l’enregistrement d’une proposition d’achat',
    domaine: 'achats',
    niveau: 3,
    lectureSeule: false,
    description: 'Calcule la proposition d’achat du moteur Supply sous le budget du mois (fait S07 « achats.budget » ; un budget saisi est réservé à la portée finance), pour un magasin si donné, puis prépare son ENREGISTREMENT dans Supply → Achats, statut « proposée », pour la décision du titulaire. Rien n’est acheté, aucun bon de commande, aucun envoi. Recalculée à la confirmation avec les stocks du moment. Refusée si le moteur dit « attendre » ou « budget inconnu » (S07 absent ou périmé). 3 par jour au plus.',
    entree: S.objet({
      budget_eur: S.nombre('Budget en euros, portée finance seulement (absent : budget du mois S07)', 50, 20_000),
      magasin: S.texte('Magasin (fournisseur) : début du nom, facultatif', 40, { minLength: 3 }),
      motif: S.texte('Pourquoi maintenant (une phrase)', 200, { minLength: 3 }),
    }, ['motif']),
    async executer(ctx, a) {
      let fournisseur: { id: string; company: string } | null = null;
      if (a.magasin) {
        const motif = String(a.magasin).trim();
        // Comparaison sans accents ni casse (« Gekås » trouve « GEKAS ») : correctif opérationnel du 8/12, point 5.
        const tous = (lu(await ctx.db.from('contacts').select('id, company').eq('type', 'supplier').eq('is_active', true).limit(500), 'fournisseurs') as any[]) || [];
        const fs = choisirFournisseurs(tous, motif);
        if (!fs.length) throw new ErreurOutil(`Aucun fournisseur actif dont le nom commence par « ${motif} ».`, 'introuvable');
        if (fs.length > 1) throw new ErreurOutil(`Plusieurs fournisseurs correspondent : ${fs.map(f => f.company).join(', ')}. Préciser le nom.`);
        fournisseur = fs[0];
      }
      const fin = voirFinance(ctx);
      // Contre-audit Supply (lot 6) : sans la portée finance, jamais de budget saisi ; le moteur prend S07.
      if (a.budget_eur != null && !fin) throw new ErreurOutil('Budget saisi réservé à la portée finance : sans budget, le moteur prend le budget du mois (S07).', 'refuse');
      const params: ParamsProposition = { budget_eur: a.budget_eur != null ? Math.round(Number(a.budget_eur) * 100) / 100 : null, fournisseur_id: fournisseur?.id ?? null };
      let sim: Awaited<ReturnType<typeof simulerAchat>>;
      try {
        sim = await dependances.simulerAchat('sc', { ...(params.budget_eur != null ? { budget_eur: params.budget_eur } : {}), ...(params.fournisseur_id ? { fournisseur_id: params.fournisseur_id } : {}) }, ctx.maintenant);
      } catch (e) {
        const s = statutErreur(e);
        if (s === 400) throw new ErreurOutil(`Entrée refusée par le moteur Supply : ${(e as Error).message}`.slice(0, 300));
        if (s === 500) throw new ErreurOutil('Lecture Supply indisponible : rien à enregistrer.', 'indisponible');
        throw e;
      }
      const prop = sim.prop;
      if (prop.statut !== 'proposee') throw new ErreurOutil(prop.statut === 'attendre' ? 'Le moteur Supply dit « attendre » (panier sous le minimum de tournée) : rien à enregistrer.' : 'Budget inconnu pour le moteur Supply (budget du mois S07 absent ou périmé) : rien à enregistrer.', 'refuse');
      // Budget saisi (portée finance) : comparé au budget du mois S07, sans jamais le remplacer en silence.
      const avisBudget = params.budget_eur != null ? await comparerS07(ctx.db, params.budget_eur, ctx.maintenant) : null;
      const cle = 'achat-prop:' + jourParis(ctx.maintenant) + ':' + empreinte(canonique(params)).slice(0, 16);
      const existante = await ctx.magasin.actionParCle(`${ctx.acteur.userId}:${cle}`);
      if (!existante && !(await ctx.magasin.compter('achat-prop:' + ctx.acteur.userId, 86_400, PAR_JOUR))) throw new ErreurOutil(`${PAR_JOUR} propositions préparées aujourd’hui : la suite demain ou dans Supply → Achats.`, 'refuse');
      const parEnveloppe: Record<string, number> = {};
      for (const c of prop.choix) parEnveloppe[c.enveloppe] = (parEnveloppe[c.enveloppe] || 0) + 1;
      const r = await preparerAction(ctx, {
        type: 'achats.proposition', params,
        resume: `Proposition d’achat ${fournisseur ? `chez ${fournisseur.company}` : 'tous magasins'} : ${prop.choix.length} produit(s)${fin ? `, budget ${arrondi(Number(prop.budget))} € (${params.budget_eur != null ? 'saisi' : 'S07'}), dépense prévue ${arrondi(prop.depense)} €` : ''}`,
        consequences: [
          'Enregistrée dans Supply → Achats au statut « proposée », pour votre décision. Aucun achat, aucun bon de commande, aucun envoi au fournisseur.',
          'Recalculée à la confirmation avec les stocks et prix du moment : elle peut différer un peu de cet aperçu.',
          ...(avisBudget ? [avisBudget] : []),
          String(a.motif).slice(0, 200),
        ],
        cleIdempotence: cle,
      });
      return {
        donnees: {
          ...r, statut_moteur: prop.statut, produits: prop.choix.length, par_enveloppe: parEnveloppe, exclus: prop.exclus.length,
          ...(fin ? { budget_eur: arrondi(Number(prop.budget)), origine_budget: params.budget_eur != null ? 'saisi' : 'S07', ...(avisBudget ? { avis_budget: avisBudget } : {}), depense_prevue_eur: arrondi(prop.depense), minimum_tournee_eur: sim.minimum } : {}),
        },
        statut_donnees: 'estime',
        sources: ['moteur Supply (simulerAchat, sans écriture)', 'mcp.actions'],
        avertissements: fin ? ['Aperçu du moteur : estimation, recalculée à la confirmation.'] : ['Sans la portée finance : budget, dépense et minimum de tournée retirés.'],
      };
    },
  },
];
