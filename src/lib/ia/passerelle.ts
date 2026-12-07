import { createHash } from 'node:crypto';
import { donneesPersonnelles } from './confidentialite';
import { coutReel, estimer, etatTarif, jetonsEntree, jetonsFactures } from './estimation';
import { normaliser, schemaAccepte, schemaPourApi, sortieConforme, sortieMaxJetons, valider } from './schemas';
import type { DemandeIA, DependancesIA, GammeModele, MotifNonGenere, ResultatAvecRepli, ResultatIA, Tarif } from './types';

/* ═══════════════════════════════════════════════════════════════
   PASSERELLE IA COMMUNE — demanderIA()

   Ordre des contrôles, du moins cher au plus cher :
     1. demande bien formée, schéma de sortie accepté (mots-clés connus,
        chaque texte borné par maxLength ou enum, chaque liste par maxItems) ;
     2. aucune donnée personnelle dans le texte ni dans le schéma envoyés ;
     3. clé présente (IA_ANTHROPIC_KEY, sinon ANTHROPIC_API_KEY) ;
     4. gamme ramenée au moins cher permis (ia.gamme_max, ia.gammes_taches),
        modèle de la gamme, tarif présent et revérifié depuis 90 jours ;
     5. cache : une demande identique déjà servie relit sa sortie validée,
        sans appel ni coût ; deux demandes identiques simultanées dans la
        même instance n'en font qu'une. L'un et l'autre seulement pour un
        moteur qui a lui-même droit à l'IA (actif, niveau 2, sans arrêt) ;
     6. taille de la demande ; max_tokens borné, jamais sous la plus
        longue réponse permise par le schéma (plus le raisonnement) ;
     7. réservation en base (passerelle active, Opus autorisé, arrêts,
        niveau du moteur, cadence par tâche, enveloppe de la machine et du
        total ; arrêt dur à 100 %) ;
     8. appel unique, sans nouvelle tentative cachée ; délai qui suit
        max_tokens ;
     9. sortie relue, contrôlée (aucune donnée personnelle) et validée
        contre le schéma, coût réel réglé, sortie mise en cache.

   Un refus est journalisé (sans le texte) ; une erreur de base donne
   « erreur_interne » sans appel. Le texte envoyé n'est jamais conservé ;
   seule la sortie validée l'est, dans le cache (growth.ia_cache).
   Repli déterministe : demanderAvecRepli().
   ═══════════════════════════════════════════════════════════════ */

const CODE = /^[A-Z]{3}$/;
const TACHE = /^[a-z0-9_.]{1,60}$/;
const BOUTIQUE = /^[a-z]{2,8}$/;
const RANG: Record<GammeModele, number> = { haiku: 0, sonnet: 1, opus: 2 };
const estGamme = (g: unknown): g is GammeModele => typeof g === 'string' && g in RANG;

const nombre = (v: unknown, repli: number) => (typeof v === 'number' && Number.isFinite(v) ? v : repli);

/* Variables lues, dans l'ordre : la clé dédiée si le titulaire la pose un
   jour, sinon la clé Anthropic déjà présente dans Vercel (posée le 19/04
   pour l'import de produits). Le plafond reste celui de la base
   (ia_reserver), quelle que soit la clé. Seul le NOM sort d'ici vers un
   écran ou un journal, jamais la valeur. */
export const VARIABLES_CLE = ['IA_ANTHROPIC_KEY', 'ANTHROPIC_API_KEY'] as const;
export type VariableCle = typeof VARIABLES_CLE[number];

/** Première variable non vide (espaces retirés), ou null. */
export function cleIA(env: Record<string, string | undefined>): { nom: VariableCle; valeur: string } | null {
  for (const nom of VARIABLES_CLE) {
    const valeur = String(env[nom] ?? '').trim();
    if (valeur) return { nom, valeur };
  }
  return null;
}

/* Masque, dans un message d'erreur venu d'ailleurs (SDK, base), la valeur
   de chaque clé posée et toute forme « sk-ant-… », avant qu'il ne sorte
   dans `detail` (écrans, journaux des tâches, réponses d'API). Masquer
   AVANT de couper : une clé coupée en deux ne serait plus reconnue. */
const FORME_CLE = /sk-ant-[A-Za-z0-9_-]*/g;
export function masquerSecrets(texte: string, env: Record<string, string | undefined>): string {
  let t = String(texte);
  for (const nom of VARIABLES_CLE) {
    const valeur = String(env[nom] ?? '').trim();
    if (valeur.length >= 8) t = t.split(valeur).join('[clé masquée]');
  }
  return t.replace(FORME_CLE, 'sk-ant-***');
}
const messageErreur = (e: any, env: Record<string, string | undefined>, max: number) =>
  masquerSecrets(String(e?.message || e || ''), env).slice(0, max);

/** Demandes identiques en cours dans cette instance : une seule part chez le fournisseur. */
const EN_COURS = new Map<string, Promise<ResultatIA>>();

/** Gamme la moins chère entre la demande, l'imposition de la tâche et le plafond. */
export function gammeRetenue(demandee: GammeModele, reglages: Record<string, unknown>, tache: string): GammeModele {
  let g = demandee;
  const parTache = ((reglages['ia.gammes_taches'] || {}) as Record<string, unknown>)[tache];
  const max = reglages['ia.gamme_max'];
  for (const borne of [parTache, max]) if (estGamme(borne) && RANG[borne] < RANG[g]) g = borne;
  return g;
}

/** Délai accordé à un appel : 30 s plus ia.ms_par_jeton par jeton de sortie possible, jamais sous ia.delai_ms, 10 min au plus. */
export function delaiAppel(maxTokens: number, reglages: Record<string, unknown>): number {
  const parJeton = Math.max(0, nombre(reglages['ia.ms_par_jeton'], 30));
  const voulu = Math.max(nombre(reglages['ia.delai_ms'], 60000), 30000 + maxTokens * parJeton);
  return Math.round(Math.min(Math.max(voulu, 5000), 600_000));
}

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
  if (!estGamme(d.gamme) || typeof d.systeme !== 'string' || typeof d.consigne !== 'string' || !d.consigne.trim()) {
    return refuser('demande_invalide', 'Gamme inconnue ou consigne vide');
  }
  if (!schemaAccepte(d.schema)) return refuser('schema_invalide', 'Schéma de sortie hors du sous-ensemble accepté');
  /* Sortie bornée partout : sans maxLength (ou enum) sur chaque texte et
     maxItems sur chaque liste, ni le coût ni max_tokens ne sont tenus. */
  const besoin = sortieMaxJetons(d.schema);
  if (besoin === null) return refuser('schema_invalide', 'Chaque texte doit avoir maxLength (ou enum) et chaque liste maxItems');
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
  const cle = cleIA(env)?.valeur ?? '';
  if (!cle) return refuser('cle_absente', 'Aucune clé Anthropic (IA_ANTHROPIC_KEY ni ANTHROPIC_API_KEY) : passerelle non configurée');

  // 4. Réglages, gamme, modèle et tarif.
  let reglages: Record<string, unknown>;
  try { reglages = await stockage.lireReglages(d.boutique); }
  catch (e: any) { return { statut: 'non_genere', motif: 'erreur_interne', detail: `Réglages illisibles : ${messageErreur(e, env, 200)}` }; }
  const gamme = gammeRetenue(d.gamme, reglages, d.tache);
  const modeles = (reglages['ia.modeles'] || {}) as Record<string, unknown>;
  const modele = typeof modeles[gamme] === 'string' ? String(modeles[gamme]) : '';
  if (!/^[a-z0-9.-]{1,80}$/.test(modele)) return refuser('modele_inconnu', `Aucun modèle pour la gamme ${gamme}`);
  const tarif = ((reglages['ia.tarifs'] || {}) as Record<string, unknown>)[modele];
  const etat = etatTarif(tarif, maintenant(), nombre(reglages['ia.tarif_validite_jours'], 90));
  if (etat !== 'ok') return refuser(`tarif_${etat}` as MotifNonGenere, `Tarif de ${modele} : ${etat}`, modele);
  const t = tarif as Tarif;
  const effort = reglages['ia.effort'];

  // 5. Cache, puis demandes identiques simultanées.
  const empreinte = createHash('sha256')
    .update(JSON.stringify([d.boutique, modele, effort ?? null, d.systeme, d.consigne, d.schema]))
    .digest('hex');
  const cacheJours = Math.min(Math.max(Math.floor(nombre(d.cache_jours ?? reglages['ia.cache_jours'], 7)), 0), 90);
  if (cacheJours > 0 && stockage.lireCache) {
    try {
      const gardee = await stockage.lireCache({ boutique: d.boutique, cle: empreinte, engine: d.engine, tache: d.tache });
      if (gardee !== null && gardee !== undefined) {
        const valeur = normaliser(d.schema, gardee);
        if (!valider(d.schema, valeur).length) return { statut: 'genere', sortie: valeur, modele, cout_usd: 0, usage_id: null, depuis_cache: true };
      }
    } catch { /* cache illisible : on appelle, comme sans cache */ }
  }
  /* Rejoindre un appel identique en cours : seulement si ce moteur a lui-même
     droit à l'IA (contre-audit Conversion du 7/12). Sinon, son propre
     chemin : la réservation en base dit pourquoi il est refusé. */
  const deja = EN_COURS.get(empreinte);
  if (deja && stockage.motifMoteur) {
    let motif: string | null = 'inconnu';
    try { motif = await stockage.motifMoteur({ boutique: d.boutique, engine: d.engine, tache: d.tache }); } catch { /* doute : pas de partage */ }
    if (motif === null) return deja;
  }
  const appel = appeler(d, deps, { cle, reglages, modele, t, effort, besoin, schemaApi, empreinte, cacheJours, refuser });
  if (!EN_COURS.has(empreinte)) EN_COURS.set(empreinte, appel);
  try { return await appel; } finally { if (EN_COURS.get(empreinte) === appel) EN_COURS.delete(empreinte); }
}

type Prepare = {
  cle: string; reglages: Record<string, unknown>; modele: string; t: Tarif; effort: unknown; besoin: number;
  schemaApi: ReturnType<typeof schemaPourApi>; empreinte: string; cacheJours: number;
  refuser: (motif: MotifNonGenere, detail: string, modele?: string | null) => Promise<ResultatIA>;
};

async function appeler(d: DemandeIA, deps: DependancesIA, p: Prepare): Promise<ResultatIA> {
  const { stockage } = deps;
  const env = deps.env ?? process.env;
  const { reglages, modele, t, refuser } = p;

  // 6. Taille et max_tokens.
  const mt = (reglages['ia.max_tokens'] || {}) as { defaut?: number; plafond?: number; taches?: Record<string, number> };
  const plafond = nombre(mt.plafond, 16000);
  const voulu = d.max_tokens ?? mt.taches?.[d.tache] ?? nombre(mt.defaut, 2048);
  /* Plancher tiré du schéma : la plus longue réponse conforme, plus une
     réserve pour le raisonnement (compté dans max_tokens). Sans lui, un
     article de 20 000 caractères sous 2 048 jetons finissait tronqué, et
     facturé. Une sortie qui ne tient pas sous le plafond est refusée
     avant tout appel. */
  const plancher = p.besoin + nombre(reglages['ia.reserve_raisonnement'], 1024);
  if (plancher > plafond) {
    return refuser('sortie_trop_longue', `Sortie possible de ${plancher} jetons, plafond ${plafond}`, modele);
  }
  const maxTokens = Math.floor(Math.min(Math.max(nombre(voulu, 2048), plancher, 1), plafond));
  const entree = jetonsEntree({ systeme: d.systeme, consigne: d.consigne, schema: p.schemaApi });
  if (entree > nombre(reglages['ia.entree_max_jetons'], 50000)) {
    return refuser('demande_trop_longue', `Demande estimée à ${entree} jetons`, modele);
  }
  const estimation = estimer(entree, maxTokens, t, nombre(reglages['ia.marge_prudence'], 0.2));

  // 7. Réservation (toutes les règles de budget, de cadence et d'autonomie sont en base).
  let reservation;
  try {
    reservation = await stockage.reserver({
      boutique: d.boutique, engine: d.engine, tache: d.tache, modele,
      jetons_entree_est: entree, max_tokens: maxTokens, estimation_usd: estimation, tarif: t,
    });
  } catch (e: any) {
    return { statut: 'non_genere', motif: 'erreur_interne', detail: `Réservation impossible : ${messageErreur(e, env, 200)}` };
  }
  if (!reservation.ok) {
    return { statut: 'non_genere', motif: reservation.motif, detail: `Réservation refusée : ${reservation.motif}`, usage_id: reservation.id ?? null };
  }
  const id = reservation.id;

  // 8. Appel unique. Délai borné à 10 minutes : en base, une réservation
  //    sans règlement est soldée au maximum estimé après 15 minutes.
  const debut = Date.now();
  const output_config: Record<string, unknown> = { format: { type: 'json_schema', schema: p.schemaApi } };
  if (p.effort === 'low' || p.effort === 'medium' || p.effort === 'high') output_config.effort = p.effort;
  let reponse: any;
  try {
    reponse = await deps.client(p.cle).messages.create({
      model: modele,
      max_tokens: maxTokens,
      system: d.systeme,
      messages: [{ role: 'user', content: d.consigne }],
      output_config,
    }, { timeout: delaiAppel(maxTokens, reglages), maxRetries: 0 });
  } catch (e: any) {
    /* Une erreur de l'API (statut HTTP) n'est pas facturée. Sans statut
       (délai, coupure réseau), la requête a pu être traitée : on compte
       l'estimation, par prudence. */
    const statut = typeof e?.status === 'number' ? e.status : null;
    await stockage.regler(id, {
      statut: 'erreur', jetons_entree: 0, jetons_sortie: 0,
      cout_usd: statut ? 0 : estimation, duree_ms: Date.now() - debut,
    }).catch(() => {});
    return { statut: 'non_genere', motif: 'erreur_fournisseur', detail: `Anthropic : ${statut ?? 'sans réponse'} ${e?.message ? messageErreur(e, env, 160) : ''}`, usage_id: id };
  }

  // 9. Lecture, contrôle, validation, règlement, cache.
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
  // Une sortie qui contient une donnée personnelle n'est ni rendue ni gardée.
  const personnelles = donneesPersonnelles(texte);
  if (personnelles.length) {
    await regler('invalide');
    return { statut: 'non_genere', motif: 'sortie_invalide', detail: `Donnée personnelle dans la sortie : ${personnelles.join(', ')}`, usage_id: id };
  }
  const lu = sortieConforme(d.schema, texte);
  if (!lu.ok) {
    await regler('invalide');
    return { statut: 'non_genere', motif: 'sortie_invalide', detail: lu.erreurs.slice(0, 5).join(' ; '), usage_id: id };
  }
  await regler('ok');
  if (p.cacheJours > 0 && stockage.ecrireCache) {
    await stockage.ecrireCache({
      boutique: d.boutique, cle: p.empreinte, engine: d.engine, tache: d.tache, modele,
      sortie: lu.valeur, usage_id: id, jours: p.cacheJours,
    }).catch(() => { /* sans cache, la sortie reste bonne */ });
  }
  return { statut: 'genere', sortie: lu.valeur, modele, cout_usd: cout, usage_id: id, depuis_cache: false };
}

/**
 * Repli déterministe : si la passerelle ne génère rien (clé absente,
 * passerelle coupée, budget atteint, fournisseur indisponible, sortie
 * refusée…), le moteur obtient la sortie de sa règle fixe, sans IA.
 * Le motif reste lisible dans `resultat`.
 */
export async function demanderAvecRepli<T>(
  d: DemandeIA, deps: DependancesIA, repli: () => T | Promise<T>,
): Promise<ResultatAvecRepli<T>> {
  let resultat: ResultatIA;
  try { resultat = await demanderIA(d, deps); }
  catch (e: any) { resultat = { statut: 'non_genere', motif: 'erreur_interne', detail: messageErreur(e, deps.env ?? process.env, 200) }; }
  if (resultat.statut === 'genere') return { source: 'ia', valeur: resultat.sortie, resultat };
  return { source: 'repli', valeur: await repli(), resultat };
}
