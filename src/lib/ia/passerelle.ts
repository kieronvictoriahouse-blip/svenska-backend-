import { donneesPersonnelles } from './confidentialite';
import { coutReel, estimer, etatTarif, jetonsEntree, jetonsFactures } from './estimation';
import { schemaAccepte, schemaPourApi, sortieConforme, sortieMaxJetons } from './schemas';
import type { DemandeIA, DependancesIA, MotifNonGenere, ResultatIA, Tarif } from './types';

/* ═══════════════════════════════════════════════════════════════
   PASSERELLE IA COMMUNE — demanderIA()

   Ordre des contrôles, du moins cher au plus cher :
     1. demande bien formée, schéma de sortie accepté (mots-clés connus) ;
     2. aucune donnée personnelle dans le texte ni dans le schéma envoyés ;
     3. clé IA_ANTHROPIC_KEY présente ;
     4. modèle de la gamme, tarif présent et revérifié depuis 90 jours ;
     5. taille de la demande ; max_tokens borné, jamais sous la plus
        longue réponse permise par le schéma (plus le raisonnement) ;
     6. réservation en base (passerelle active, Opus autorisé, arrêts,
        niveau du moteur, enveloppe de la machine et du total) ;
     7. appel unique, sans nouvelle tentative cachée ;
     8. sortie relue et validée contre le schéma, coût réel réglé.

   Un refus est journalisé (sans le texte) ; une erreur de base donne
   « erreur_interne » sans appel. Le texte envoyé et la réponse ne sont
   jamais conservés par la passerelle.
   ═══════════════════════════════════════════════════════════════ */

const CODE = /^[A-Z]{3}$/;
const TACHE = /^[a-z0-9_.]{1,60}$/;
const BOUTIQUE = /^[a-z]{2,8}$/;
const GAMMES = new Set(['haiku', 'sonnet', 'opus']);

const nombre = (v: unknown, repli: number) => (typeof v === 'number' && Number.isFinite(v) ? v : repli);

export async function demanderIA(d: DemandeIA, deps: DependancesIA): Promise<ResultatIA> {
  const env = deps.env ?? process.env;
  const maintenant = deps.maintenant ?? (() => new Date());
  const { stockage } = deps;

  const refuser = async (motif: MotifNonGenere, detail: string, modele?: string | null): Promise<ResultatIA> => {
    let usage_id: number | null = null;
    try { usage_id = await stockage.refuser({ boutique: d.boutique, engine: d.engine, tache: d.tache, motif, modele }); }
    catch { /* le refus reste un refus, même sans trace */ }
    return { statut: 'non_genere', motif, detail, usage_id };
  };

  // 1. Forme de la demande (rien n'est journalisé si l'identité même est invalide).
  if (!d || !BOUTIQUE.test(String(d.boutique)) || !CODE.test(String(d.engine)) || !TACHE.test(String(d.tache))) {
    return { statut: 'non_genere', motif: 'demande_invalide', detail: 'Boutique, moteur ou tâche invalide' };
  }
  if (!GAMMES.has(d.gamme) || typeof d.systeme !== 'string' || typeof d.consigne !== 'string' || !d.consigne.trim()) {
    return refuser('demande_invalide', 'Gamme inconnue ou consigne vide');
  }
  if (!schemaAccepte(d.schema)) return refuser('schema_invalide', 'Schéma de sortie hors du sous-ensemble accepté');
  /* Copie envoyée à l'API : sans les mots-clés qu'elle refuse (400).
     Le schéma complet reste celui de la validation locale. */
  const schemaApi = schemaPourApi(d.schema);
  const schemaTexte = JSON.stringify(schemaApi);
  // Borne dure avant tout balayage du texte (≈ 200 000 jetons au plus, quel que soit le réglage).
  if (d.systeme.length + d.consigne.length + schemaTexte.length > 600_000) return refuser('demande_trop_longue', 'Demande de plus de 600 000 caractères');

  // 2. Données personnelles : seule la nature est journalisée. Le schéma
  //    part aussi chez le fournisseur (et y reste 24 h en cache) : il est lu aussi.
  const personnelles = donneesPersonnelles(`${d.systeme}\n${d.consigne}\n${schemaTexte}`);
  if (personnelles.length) return refuser('donnee_personnelle', `Donnée personnelle détectée : ${personnelles.join(', ')}`);

  // 3. Clé.
  const cle = String(env.IA_ANTHROPIC_KEY || '').trim();
  if (!cle) return refuser('cle_absente', 'IA_ANTHROPIC_KEY absente : passerelle non configurée');

  // 4. Réglages, modèle et tarif.
  let reglages: Record<string, unknown>;
  try { reglages = await stockage.lireReglages(d.boutique); }
  catch (e: any) { return { statut: 'non_genere', motif: 'erreur_interne', detail: `Réglages illisibles : ${String(e?.message || e).slice(0, 200)}` }; }
  const modeles = (reglages['ia.modeles'] || {}) as Record<string, unknown>;
  const modele = typeof modeles[d.gamme] === 'string' ? String(modeles[d.gamme]) : '';
  if (!/^[a-z0-9.-]{1,80}$/.test(modele)) return refuser('modele_inconnu', `Aucun modèle pour la gamme ${d.gamme}`);
  const tarif = ((reglages['ia.tarifs'] || {}) as Record<string, unknown>)[modele];
  const etat = etatTarif(tarif, maintenant(), nombre(reglages['ia.tarif_validite_jours'], 90));
  if (etat !== 'ok') return refuser(`tarif_${etat}` as MotifNonGenere, `Tarif de ${modele} : ${etat}`, modele);
  const t = tarif as Tarif;

  // 5. Taille et max_tokens.
  const mt = (reglages['ia.max_tokens'] || {}) as { defaut?: number; plafond?: number; taches?: Record<string, number> };
  const plafond = nombre(mt.plafond, 16000);
  const voulu = d.max_tokens ?? mt.taches?.[d.tache] ?? nombre(mt.defaut, 2048);
  /* Plancher tiré du schéma : la plus longue réponse conforme, plus une
     réserve pour le raisonnement (compté dans max_tokens). Sans lui, un
     article de 20 000 caractères sous 2 048 jetons finissait tronqué, et
     facturé. Une sortie qui ne tient pas sous le plafond est refusée
     avant tout appel. */
  const besoin = sortieMaxJetons(d.schema);
  const plancher = besoin === null ? 1 : besoin + nombre(reglages['ia.reserve_raisonnement'], 1024);
  if (plancher > plafond) {
    return refuser('sortie_trop_longue', `Sortie possible de ${plancher} jetons, plafond ${plafond}`, modele);
  }
  const maxTokens = Math.floor(Math.min(Math.max(nombre(voulu, 2048), plancher, 1), plafond));
  const entree = jetonsEntree({ systeme: d.systeme, consigne: d.consigne, schema: schemaApi });
  if (entree > nombre(reglages['ia.entree_max_jetons'], 50000)) {
    return refuser('demande_trop_longue', `Demande estimée à ${entree} jetons`, modele);
  }
  const estimation = estimer(entree, maxTokens, t, nombre(reglages['ia.marge_prudence'], 0.2));

  // 6. Réservation (toutes les règles de budget et d'autonomie sont en base).
  let reservation;
  try {
    reservation = await stockage.reserver({
      boutique: d.boutique, engine: d.engine, tache: d.tache, modele,
      jetons_entree_est: entree, max_tokens: maxTokens, estimation_usd: estimation, tarif: t,
    });
  } catch (e: any) {
    return { statut: 'non_genere', motif: 'erreur_interne', detail: `Réservation impossible : ${String(e?.message || e).slice(0, 200)}` };
  }
  if (!reservation.ok) {
    return { statut: 'non_genere', motif: reservation.motif, detail: `Réservation refusée : ${reservation.motif}`, usage_id: reservation.id ?? null };
  }
  const id = reservation.id;

  // 7. Appel unique.
  const debut = Date.now();
  const effort = reglages['ia.effort'];
  const output_config: Record<string, unknown> = { format: { type: 'json_schema', schema: schemaApi } };
  if (effort === 'low' || effort === 'medium' || effort === 'high') output_config.effort = effort;
  /* Délai borné à 10 minutes : en base, une réservation sans règlement
     est soldée au maximum estimé après 15 minutes. */
  const delai = Math.min(Math.max(nombre(reglages['ia.delai_ms'], 60000), 5000), 600_000);
  let reponse: any;
  try {
    reponse = await deps.client(cle).messages.create({
      model: modele,
      max_tokens: maxTokens,
      system: d.systeme,
      messages: [{ role: 'user', content: d.consigne }],
      output_config,
    }, { timeout: delai, maxRetries: 0 });
  } catch (e: any) {
    /* Une erreur de l'API (statut HTTP) n'est pas facturée. Sans statut
       (délai, coupure réseau), la requête a pu être traitée : on compte
       l'estimation, par prudence. */
    const statut = typeof e?.status === 'number' ? e.status : null;
    await stockage.regler(id, {
      statut: 'erreur', jetons_entree: 0, jetons_sortie: 0,
      cout_usd: statut ? 0 : estimation, duree_ms: Date.now() - debut,
    }).catch(() => {});
    return { statut: 'non_genere', motif: 'erreur_fournisseur', detail: `Anthropic : ${statut ?? 'sans réponse'} ${String(e?.message || '').slice(0, 160)}`, usage_id: id };
  }

  // 8. Lecture, validation, règlement.
  const { entree: jin, sortie: jout } = jetonsFactures(reponse?.usage);
  const cout = coutReel(jin, jout, t);
  const regler = (statut: 'ok' | 'invalide') =>
    stockage.regler(id, { statut, jetons_entree: jin, jetons_sortie: jout, cout_usd: cout, duree_ms: Date.now() - debut }).catch(() => {});

  if (reponse?.stop_reason === 'refusal') {
    await regler('invalide');
    return { statut: 'non_genere', motif: 'refus_modele', detail: 'Le modèle a refusé la demande', usage_id: id };
  }
  if (reponse?.stop_reason === 'max_tokens') {
    await regler('invalide');
    return { statut: 'non_genere', motif: 'sortie_tronquee', detail: `Sortie coupée à ${maxTokens} jetons`, usage_id: id };
  }
  const blocs: any[] = Array.isArray(reponse?.content) ? reponse.content : [];
  const texte = blocs.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('');
  const lu = sortieConforme(d.schema, texte);
  if (!lu.ok) {
    await regler('invalide');
    return { statut: 'non_genere', motif: 'sortie_invalide', detail: lu.erreurs.slice(0, 5).join(' ; '), usage_id: id };
  }
  await regler('ok');
  return { statut: 'genere', sortie: lu.valeur, modele, cout_usd: cout, usage_id: id };
}
