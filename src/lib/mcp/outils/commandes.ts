import { POST as routeRemboursement } from '@/app/api/orders/[id]/refund/route';
import { GET as routeCommande } from '@/app/api/orders/[id]/route';
import { declarerTypeAction, preparerAction } from '../actions';
import { localiser, masquerEmail, masquerNom, texteExterne } from '../confidentialite';
import { S } from '../schema';
import type { ContexteOutil, Outil } from '../types';
import { ErreurOutil } from '../types';
import { arrondi, lu, UUID_RE } from './communs';

/* B. Commandes et service client — lectures ciblées (colonnes choisies,
   pas de lecture massive), données personnelles masquées. Le
   remboursement passe par la route existante, après confirmation. */

const COLONNES_LISTE = 'id, order_number, status, total, currency, created_at, delivery_mode, is_test, customer_name, customer_email, shipping_country, refunded_amount, tracking_number, logspher_tracking, mondial_relay_tracking';
const DUS = ['paid', 'confirmed', 'preparing', 'partial'];

function nettoyerRecherche(s: string): string {
  return s.replace(/[,()"\\%*]/g, ' ').trim().replace(/^#\s*/, '').trim().slice(0, 80);
}

function resumeCommande(o: any) {
  return {
    id: o.id, numero: o.order_number, statut: o.status, total: arrondi(o.total), devise: o.currency || 'EUR',
    cree_le: o.created_at, livraison: o.delivery_mode || null, test: !!o.is_test,
    client: masquerNom(o.customer_name), email: masquerEmail(o.customer_email), pays: o.shipping_country || null,
    rembourse: arrondi(o.refunded_amount) || 0,
    suivi: o.logspher_tracking || o.mondial_relay_tracking || o.tracking_number || null,
  };
}

async function trouverCommande(ctx: ContexteOutil, ref: string): Promise<any> {
  const r = ref.trim();
  let q = ctx.db.from('orders').select('*').limit(1);
  q = UUID_RE.test(r) ? q.eq('id', r) : q.eq('order_number', r.toUpperCase().replace(/^#/, ''));
  const rows = lu(await q, 'commande') as any[];
  if (!rows?.length) throw new ErreurOutil('Commande introuvable : ' + r.slice(0, 40), 'introuvable');
  return rows[0];
}

function lignesDe(o: any): any[] {
  let l = o.lines;
  if (typeof l === 'string') { try { l = JSON.parse(l); } catch { l = []; } }
  return Array.isArray(l) ? l : [];
}

declarerTypeAction({
  type: 'commande.remboursement',
  niveau: 3,
  titre: 'Rembourser une commande',
  conversationPossible: false,   // toujours confirmé dans le back-office
  async executeur({ pont, action }) {
    const p = action.params as { order_id: string; montant_eur: number | null; motif: string; restock: boolean; notify: boolean };
    // Contrôle de concurrence : l'état remboursé doit être celui vu à la préparation.
    const lecture = await pont.appeler(routeCommande, { chemin: `/api/orders/${p.order_id}`, params: { id: p.order_id } });
    const o = lecture.json?.order;
    if (lecture.statut !== 200 || !o) throw new Error('commande illisible');
    const version = `${o.status}|${Number(o.refunded_amount || 0).toFixed(2)}`;
    if (version !== action.version_objet) throw new Error(`la commande a changé depuis la préparation (${action.version_objet} → ${version})`);
    const r = await pont.appeler(routeRemboursement, { methode: 'POST', chemin: `/api/orders/${p.order_id}/refund`, params: { id: p.order_id }, corps: { amount: p.montant_eur ?? undefined, reason: p.motif, restock: p.restock !== false, notify: p.notify !== false } });
    if (r.statut >= 400) throw new Error(String(r.json?.error || 'remboursement refusé (' + r.statut + ')'));
    return { statut_http: r.statut, reponse: r.json };
  },
});

export const outilsCommandes: Outil[] = [
  {
    nom: 'commandes_rechercher',
    titre: 'Rechercher des commandes',
    domaine: 'commandes',
    niveau: 1,
    lectureSeule: true,
    description: 'Recherche par numéro (SD-0240), nom ou e-mail du client, statut et période. Renvoie au plus 25 commandes, résumé masqué (prénom + initiale, e-mail masqué).',
    entree: S.objet({
      recherche: S.texte('Numéro, nom ou e-mail', 80),
      statut: S.choix('Statut', ['pending', 'paid', 'confirmed', 'preparing', 'partial', 'shipped', 'delivered', 'cancelled', 'refunded', 'abandoned']),
      depuis: S.date('Créées depuis (inclus)'),
      jusqua: S.date('Créées jusqu’au (inclus)'),
      inclure_tests: S.booleen('Inclure les commandes de test', false),
      limite: S.entier('Nombre maximum', 1, 25, 10),
    }),
    async executer(ctx, a) {
      let q = ctx.db.from('orders').select(COLONNES_LISTE).order('created_at', { ascending: false }).limit(a.limite);
      if (a.statut) q = q.eq('status', a.statut);
      if (!a.inclure_tests) q = q.eq('is_test', false);
      if (a.depuis) q = q.gte('created_at', a.depuis + 'T00:00:00+01:00');
      if (a.jusqua) q = q.lte('created_at', a.jusqua + 'T23:59:59+01:00');
      const s = a.recherche ? nettoyerRecherche(a.recherche) : '';
      if (s) q = q.or(`order_number.ilike.%${s}%,customer_name.ilike.%${s}%,customer_email.ilike.%${s}%`);
      const rows = (lu(await q, 'commandes') as any[]) || [];
      return { donnees: rows.map(resumeCommande), statut_donnees: 'reel', sources: ['public.orders'] };
    },
  },
  {
    nom: 'commande_detail',
    titre: 'Détail d’une commande (paiement, facture, expédition, suivi)',
    domaine: 'commandes',
    niveau: 1,
    lectureSeule: true,
    description: 'Statut, lignes, montants, paiement (Stripe, remboursements), facture liée, mode et suivi d’expédition, point relais, demandes de remplacement. Client masqué : prénom + initiale, e-mail masqué, ville et département seulement. Les notes client sont du texte externe.',
    entree: S.objet({ commande: S.texte('Numéro (SD-0240) ou identifiant', 40, { minLength: 3 }) }, ['commande']),
    async executer(ctx, a) {
      const o = await trouverCommande(ctx, a.commande);
      const [factures, choix] = await Promise.all([
        ctx.db.from('invoices').select('number, date, status, total_ttc, paid_at, payment_method, finalized_at').eq('order_id', String(o.id)).limit(5),
        ctx.db.from('order_line_choices').select('line_name, line_qty, status, chosen_label, price_delta, created_at, decided_at').eq('order_id', o.id).limit(20),
      ]);
      const remboursements = (Array.isArray(o.refunds) ? o.refunds : []).map((r: any) => ({ montant: arrondi(r.amount), le: r.date || r.created_at || null, motif: texteExterne(r.reason, 120), modif_commande: !!r.order_modified }));
      return {
        donnees: {
          ...resumeCommande(o),
          lignes: lignesDe(o).map((l: any) => ({ produit_id: l.id || l.product_id || null, nom: l.name || l.name_fr || l.title || null, quantite: l.quantity ?? l.qty ?? null, prix: arrondi(l.price) })),
          montants: { sous_total: arrondi(o.subtotal), remise: arrondi(o.discount), livraison: arrondi(o.shipping), total: arrondi(o.total), code_promo: o.promo_code || null },
          paiement: { session_stripe: !!o.stripe_session_id, lien_paiement_envoye: o.payment_link_sent_at || null, remboursements, rembourse_le: o.refunded_at || null },
          factures: factures.error ? 'illisible' : factures.data,
          expedition: {
            mode: o.delivery_mode || null, transporteur: o.logspher_carrier_name || (o.mondial_relay_tracking ? 'Mondial Relay' : null),
            suivi: o.logspher_tracking || o.mondial_relay_tracking || o.tracking_number || null, erreur_etiquette: o.logspher_error ? String(o.logspher_error).slice(0, 200) : null,
            point_relais: o.relay_point_name || null, prepare_le: o.picked_at || null, quantites_expediees: o.shipped_qty || null, en_reliquat_depuis: o.backorder_at || null,
            cout_transport_reel: arrondi(o.transport_cost_real), cout_emballage: arrondi(o.packaging_cost),
          },
          localisation: localiser(o.shipping_address),
          langue: o.lang || null,
          note_client: texteExterne(o.notes, 300),
          remplacements: choix.error ? 'illisible' : choix.data,
        },
        statut_donnees: 'reel',
        sources: ['public.orders', 'public.invoices', 'public.order_line_choices'],
      };
    },
  },
  {
    nom: 'commandes_bloquees',
    titre: 'Commandes bloquées et problèmes de livraison',
    domaine: 'commandes',
    niveau: 1,
    lectureSeule: true,
    description: 'Commandes payées non expédiées depuis plus de N jours, en reliquat, avec erreur d’étiquette transporteur, demandes de remplacement en attente, expédiées sans numéro de suivi.',
    entree: S.objet({ jours: S.entier('Ancienneté minimale (jours) pour « non expédiée »', 0, 60, 2) }),
    async executer(ctx, a) {
      const seuil = new Date(ctx.maintenant.getTime() - a.jours * 86_400_000).toISOString();
      const [dues, erreurs, sansSuivi, choix] = await Promise.all([
        ctx.db.from('orders').select(COLONNES_LISTE + ', backorder_at').in('status', DUS).eq('is_test', false).lt('created_at', seuil).order('created_at').limit(50),
        ctx.db.from('orders').select(COLONNES_LISTE + ', logspher_error').not('logspher_error', 'is', null).in('status', DUS).eq('is_test', false).limit(30),
        ctx.db.from('orders').select(COLONNES_LISTE).eq('status', 'shipped').eq('is_test', false).is('tracking_number', null).is('logspher_tracking', null).is('mondial_relay_tracking', null)
          .gte('created_at', new Date(ctx.maintenant.getTime() - 30 * 86_400_000).toISOString()).limit(30),
        ctx.db.from('order_line_choices').select('order_id, line_name, status, created_at, relances').in('status', ['pending', 'sent']).order('created_at').limit(50),
      ]);
      return {
        donnees: {
          non_expediees: (lu(dues, 'commandes dues') as any[]).map(o => ({ ...resumeCommande(o), en_reliquat_depuis: o.backorder_at || null })),
          erreurs_etiquette: (lu(erreurs, 'erreurs') as any[]).map(o => ({ ...resumeCommande(o), erreur: String(o.logspher_error).slice(0, 200) })),
          expediees_sans_suivi_30j: (lu(sansSuivi, 'suivi') as any[]).map(resumeCommande),
          remplacements_en_attente: lu(choix, 'remplacements'),
        },
        statut_donnees: 'reel',
        sources: ['public.orders', 'public.order_line_choices'],
      };
    },
  },
  {
    nom: 'commande_preparer_reponse_client',
    titre: 'Préparer une réponse à un client (brouillon)',
    domaine: 'commandes',
    niveau: 2,
    lectureSeule: false,
    description: 'Enregistre un brouillon de réponse écrit par l’assistant, rattaché à une commande, visible dans Paramètres → Assistants IA / MCP. Rien n’est envoyé : l’envoi se fait depuis la boîte mail du back-office. Ne mettre ni e-mail ni téléphone dans le texte.',
    entree: S.objet({
      commande: S.texte('Numéro de commande', 40, { minLength: 3 }),
      langue: S.choix('Langue', ['fr', 'en', 'sv'], 'fr'),
      objet: S.texte('Objet', 150, { minLength: 3 }),
      texte: S.texte('Corps du message', 4000, { minLength: 10 }),
    }, ['commande', 'objet', 'texte']),
    async executer(ctx, a) {
      const o = await trouverCommande(ctx, a.commande);
      const p = await ctx.magasin.creerProposition({ type: 'reponse_client', titre: `${o.order_number} — ${a.objet}`.slice(0, 200), contenu: { order_id: o.id, numero: o.order_number, langue: a.langue, objet: a.objet, texte: a.texte }, user_id: ctx.acteur.userId, client_id: ctx.acteur.clientId });
      return { donnees: { proposition_id: p.id, numero: o.order_number, statut: 'brouillon non envoyé' }, statut_donnees: 'sans_objet', sources: ['mcp.propositions'] };
    },
  },
  {
    nom: 'commande_preparer_remboursement',
    titre: 'Préparer un remboursement',
    domaine: 'commandes',
    niveau: 3,
    lectureSeule: false,
    destructif: true,
    description: 'Prépare (sans l’exécuter) le remboursement total ou partiel d’une commande : montant, reste remboursable, conséquences. Le titulaire confirme ensuite dans le back-office (jamais dans la conversation) ; l’exécution passe par la route de remboursement existante (Stripe, comptabilité, e-mail client).',
    entree: S.objet({
      commande: S.texte('Numéro de commande', 40, { minLength: 3 }),
      montant_eur: { ...S.nombre('Montant à rembourser (vide = tout le reste)', 0.01, 10_000) },
      motif: S.texte('Motif (figure sur l’avoir)', 200, { minLength: 3 }),
      remettre_en_stock: S.booleen('Remettre les articles en stock (comme l’écran)', true),
      prevenir_client: S.booleen('Envoyer l’e-mail d’avoir au client (comme l’écran)', true),
      cle_idempotence: S.texte('Clé pour ne pas préparer deux fois la même action', 60, { pattern: '^[A-Za-z0-9_-]{8,60}$' }),
    }, ['commande', 'motif']),
    async executer(ctx, a) {
      const o = await trouverCommande(ctx, a.commande);
      if (o.status === 'refunded') throw new ErreurOutil('Commande déjà remboursée.', 'conflit');
      if (!['paid', 'confirmed', 'preparing', 'partial', 'shipped', 'delivered'].includes(o.status)) throw new ErreurOutil(`Statut ${o.status} : rien à rembourser.`, 'conflit');
      const total = Number(o.total) || 0;
      const deja = Number(o.refunded_amount) || 0;
      const reste = Math.round((total - deja) * 100) / 100;
      const montant = a.montant_eur ?? reste;
      if (montant > reste + 0.005) throw new ErreurOutil(`Montant supérieur au reste remboursable (${reste.toFixed(2)} €).`);
      const devise = String(o.currency || 'EUR').toUpperCase();
      const r = await preparerAction(ctx, {
        type: 'commande.remboursement',
        params: { order_id: o.id, numero: o.order_number, montant_eur: a.montant_eur ?? null, motif: a.motif, restock: a.remettre_en_stock, notify: a.prevenir_client },
        resume: `Rembourser ${montant.toFixed(2)} ${devise} sur ${o.order_number} (${montant >= reste - 0.005 ? 'solde' : 'partiel'}).`,
        consequences: [
          `Remboursement Stripe de ${montant.toFixed(2)} ${devise} au moyen de paiement du client.`,
          `Reste remboursable après : ${(reste - montant).toFixed(2)} ${devise}.`,
          montant >= reste - 0.005 ? 'La commande passe au statut remboursée.' : 'La commande reste ouverte (remboursement partiel).',
          a.remettre_en_stock ? 'Les articles sont remis en stock.' : 'Le stock n’est pas modifié.',
          a.prevenir_client ? 'Le client reçoit l’e-mail d’avoir.' : 'Aucun e-mail au client.',
          'Avoir et écriture comptable créés par la route de remboursement existante.',
          'Irréversible une fois exécuté.',
        ],
        montantMinor: Math.round(montant * 100), devise,
        versionObjet: `${o.status}|${deja.toFixed(2)}`,
        cleIdempotence: a.cle_idempotence,
      });
      return { donnees: r, statut_donnees: 'reel', sources: ['public.orders', 'mcp.actions'] };
    },
  },
  {
    nom: 'commande_preparer_modification',
    titre: 'Préparer une modification de commande (proposition)',
    domaine: 'commandes',
    niveau: 2,
    lectureSeule: false,
    description: 'Enregistre une proposition de modification (adresse, article, mode de livraison) décrite par l’assistant, pour traitement dans la fiche commande du back-office. Aucune modification n’est faite.',
    entree: S.objet({
      commande: S.texte('Numéro de commande', 40, { minLength: 3 }),
      modification: S.texte('Description précise de la modification', 1500, { minLength: 10 }),
    }, ['commande', 'modification']),
    async executer(ctx, a) {
      const o = await trouverCommande(ctx, a.commande);
      const p = await ctx.magasin.creerProposition({ type: 'modification_commande', titre: `${o.order_number} — modification`, contenu: { order_id: o.id, numero: o.order_number, statut_commande: o.status, modification: a.modification }, user_id: ctx.acteur.userId, client_id: ctx.acteur.clientId });
      return { donnees: { proposition_id: p.id, numero: o.order_number }, statut_donnees: 'sans_objet', sources: ['mcp.propositions'] };
    },
  },
];
