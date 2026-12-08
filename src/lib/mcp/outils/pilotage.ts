import { POST as routeDrapeaux } from '@/app/api/admin/conversion-drapeaux/route';
import { PUT as routeContact } from '@/app/api/contacts/[id]/route';
import { POST as routeParametres } from '@/app/api/supply/parametres/route';
import { BOUTIQUE_DEFAUT } from '@/lib/boutique';
import { DRAPEAUX } from '@/lib/conversion/drapeaux';
import { CODES_INTERRUPTEUR, DECISIONS_ACTIVABLES, MOTIF_MIN, cleTechnique } from '@/lib/conversion/interrupteurs';
import { GET as routeTransport } from '@/app/api/supply/transport/route';
import { REGLE_VERSION } from '@/lib/supply/commun';
import { choisirFournisseurs } from '@/lib/supply/fournisseurs/nom';
import { validerParametre } from '@/lib/supply/parametres';
import { voyageAccepte } from '@/lib/supply/transport/reel';
import { declarerTypeAction, preparerAction } from '../actions';
import { canonique, empreinte } from '../crypto';
import { S, type Schema } from '../schema';
import type { Outil } from '../types';
import { ErreurOutil } from '../types';
import { jourParis, lu, texteSansFinance, viaRoute, voirFinance } from './communs';

/* ═══════════════════════════════════════════════════════════════════
   Pilotage du back-office depuis l'assistant (point 3 du titulaire, 8/12)

   Aucune logique métier ici : chaque écriture passe par une route
   EXISTANTE du back-office, qui garde sa propre validation, et toujours
   en deux temps (préparer → confirmer). La valeur courante est relue à la
   confirmation : si elle a changé depuis la préparation, rien n'est écrit.
     - réglages Supply (POST /api/supply/parametres, liste fermée et
       validerParametre de Supply) : trésorerie, emballages, moteurs,
       logistique, rentabilité, objectifs. Portée finance obligatoire.
     - voyages (transport.voyages) : un jour ajouté, modifié ou retiré ;
       l'objet entier est relu puis renvoyé (la route le remplace).
     - fournisseurs (PUT /api/contacts/[id]) : liste blanche de champs,
       type « supplier » vérifié, minimum de commande et franco réservés
       à la portée finance (exigences Conversion du 8/12).
     - interrupteurs commerciaux (POST /api/admin/conversion-drapeaux) :
       la double clé reste entière (décision GO + clé technique).
   Rien n'est supprimé, rien n'est envoyé à un fournisseur ni à un client.
   ═══════════════════════════════════════════════════════════════════ */

/** Réglages Supply modifiables depuis l'assistant (sous-ensemble fermé de validerParametre, listé par Supply le 8/12).
 *  transport.voyages a son propre outil (lecture, fusion, renvoi de l'objet entier). */
export const CLES_PARAMETRES = [
  'tresorerie.banque_releve', 'tresorerie.dettes_fournisseurs', 'tresorerie.reserve_eur', 'tresorerie.cout_envoi_commande_eur',
  'cotisations.urssaf_payees', 'fiscal.franchise_tva', 'compta.comptes',
  'achats.repartition', 'achats.minimum_tournee_eur',
  'economie.couts_par_commande', 'economie.hypotheses', 'economie.comptes_emballages',
  'conversion.garde_fou_rentabilite', 'transport.parametres', 'direction.paliers_eur',
] as const;

const VOYAGES = 'transport.voyages';
const TAILLE_JSON = 8_000;

type Lecteur = any;
const versionDe = (v: unknown) => (v === undefined ? 'absent' : 'v:' + empreinte(canonique(v)).slice(0, 32));

/** Valeur enregistrée d'un réglage Supply (undefined : jamais saisi). Lecture directe de la table, comme le moteur. */
async function lireParametre(db: Lecteur, cle: string): Promise<unknown> {
  const r = await db.schema('supply').from('parametres').select('valeur').eq('boutique_id', BOUTIQUE_DEFAUT).eq('cle', cle).maybeSingle();
  if (r?.error) throw new Error('lecture du réglage impossible');
  return r?.data ? r.data.valeur : undefined;
}

/** Écriture par la route Supply ; jamais de message brut de la base dans le retour. Rend la valeur telle que la
 *  route l'a enregistrée (validerParametre la normalise : euros → centimes, etc.). */
async function ecrireParametre(pont: any, cle: string, valeur: unknown): Promise<unknown> {
  const r = await pont.appeler(routeParametres, { methode: 'POST', chemin: '/api/supply/parametres', corps: { cle, valeur } });
  if (r.statut === 400) throw new Error(('refusé par Supply : ' + String(r.json?.error || 'valeur invalide')).slice(0, 200));
  if (r.statut !== 200 || r.json?.ok !== true) throw new Error(`écriture refusée (${r.statut})`);
  if (r.json && 'valeur' in r.json) return r.json.valeur;
  const v = validerParametre(cle, valeur, jourParis(new Date()));
  return v.ok ? v.valeur : valeur;
}

/* Vérification du résultat (titulaire, 8/12 : préparer, confirmer, exécuter, VÉRIFIER) : la valeur est relue
   en base après l'écriture. Relue différente = écrite puis modifiée par quelqu'un d'autre dans l'intervalle, ou
   écriture perdue : l'action passe en échec (le lot s'arrête) et le message dit où regarder. Aucune valeur dans
   le message : le résultat est relu par tous les assistants de la personne. */
async function verifierRelecture(db: Lecteur, cle: string, attendu: unknown, ou: string) {
  const relu = await lireParametre(db, cle);
  if (canonique(relu ?? null) !== canonique(attendu ?? null)) throw new Error(`écrit, mais la relecture diffère (modifié en même temps ?) : vérifier ${ou}`);
}

/* Pas de double saisie (titulaire, 8/12 ; § 5 de Supply : « ne me demande pas de ressaisir une information déjà
   disponible dans une source connectée »). Le moteur S07 retient :
   - dettes fournisseurs : Odoo (pièces non soldées) dès qu'Odoo a répondu une fois ; la saisie n'est qu'un secours ;
   - solde bancaire : le PLUS RÉCENT du relevé importé, du journal Banque d'Odoo et de la saisie.
   Une saisie qui ne serait pas retenue est refusée dès la préparation, avec la source et sa date (jamais de
   montant). Source illisible : la saisie reste possible (secours), et la réponse le dit. */
type Avis = { refus: string } | { note: string } | null;
const jourDe = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

async function saisieTresorerie(db: Lecteur, cle: string, valeur: unknown): Promise<Avis> {
  const fait = async (c: string) => {
    const r = await db.schema('supply').from('faits').select('cle, statut, source, periode_fin, maj_le').eq('boutique_id', BOUTIQUE_DEFAUT).eq('regle_version', REGLE_VERSION).eq('cle', c).maybeSingle();
    if (r?.error) throw new Error('faits');
    return r?.data ?? null;
  };
  try {
    if (cle === 'tresorerie.dettes_fournisseurs') {
      const f = await fait('achats.dettes_fournisseurs');
      if (f && f.statut !== 'manquant' && /^Odoo/i.test(String(f.source || ''))) {
        return { refus: `Les dettes fournisseurs viennent déjà d’Odoo (pièces non soldées, calcul du ${jourDe(f.maj_le) ?? '?'}) : une saisie ne sert qu’en secours, quand Odoo n’a jamais répondu, et ne serait pas utilisée. Pour corriger le chiffre : régler ou lettrer les pièces dans Odoo. Rien préparé.` };
      }
      return null;
    }
    if (cle === 'tresorerie.banque_releve') {
      const au = jourDe((valeur as any)?.au);
      const o = await db.schema('supply').from('odoo_agregats').select('cle, au').eq('boutique_id', BOUTIQUE_DEFAUT).eq('cle', 'banque.solde').maybeSingle();
      if (o?.error) throw new Error('agrégats');
      const releve = await fait('tresorerie.banque_releve');
      const sources = [
        o?.data ? { libelle: 'le journal Banque d’Odoo', au: jourDe(o.data.au) } : null,
        releve && releve.statut !== 'manquant' ? { libelle: 'le relevé importé', au: jourDe(releve.periode_fin) } : null,
      ].filter((s): s is { libelle: string; au: string } => !!s && !!s.au).sort((x, y) => (x.au < y.au ? 1 : x.au > y.au ? -1 : 0));
      const s = sources[0];
      if (!s || !au) return null;
      // À date égale, le moteur préfère le relevé importé puis Odoo à la saisie : une saisie du même jour n'est pas retenue.
      if (au <= s.au) return { refus: `Le solde bancaire vient déjà de ${s.libelle}, daté du ${s.au} : une saisie datée du ${au} ne serait pas retenue (le moteur prend la source la plus récente, et la saisie seulement si elle est strictement plus récente). Rien préparé.` };
      return { note: `Saisie datée du ${au}, plus récente que ${s.libelle} (${s.au}) : retenue jusqu’à un relevé plus récent.` };
    }
    return null;
  } catch {
    return { note: 'Sources connectées (Odoo, relevé importé) illisibles : saisie de secours préparée, à vérifier dans Supply → Trésorerie.' };
  }
}

function lireJson(texte: string): unknown {
  try { return JSON.parse(texte); } catch { throw new ErreurOutil('valeur_json : JSON invalide.'); }
}

declarerTypeAction({
  type: 'supply.parametre',
  niveau: 3,
  titre: 'Modifier un réglage Supply (trésorerie, coûts, moteurs, objectifs)',
  conversationPossible: true,
  finance: true,
  async executeur({ pont, action, db }) {
    const p = action.params as { cle: string; valeur: unknown };
    if (!(CLES_PARAMETRES as readonly string[]).includes(p.cle)) throw new Error('réglage hors liste');
    if (versionDe(await lireParametre(db, p.cle)) !== action.version_objet) throw new Error('le réglage a changé depuis la préparation : rien écrit, préparer de nouveau');
    const ecrit = await ecrireParametre(pont, p.cle, p.valeur);
    await verifierRelecture(db, p.cle, ecrit, 'Supply → Paramètres');
    return { cle: p.cle, enregistre: true, relu_conforme: true };
  },
});

declarerTypeAction({
  type: 'logistique.voyage',
  niveau: 3,
  titre: 'Qualifier un voyage d’approvisionnement (type, transport, part professionnelle)',
  conversationPossible: true,
  finance: true,
  async executeur({ pont, action, db }) {
    const p = action.params as { jour: string; voyage: Record<string, unknown> | null };
    const courant = await lireParametre(db, VOYAGES);
    if (versionDe(courant) !== action.version_objet) throw new Error('les voyages ont changé depuis la préparation : rien écrit, préparer de nouveau');
    const ecrit = await ecrireParametre(pont, VOYAGES, fusionVoyages(courant, p.jour, p.voyage));
    await verifierRelecture(db, VOYAGES, ecrit, 'Supply → Paramètres (voyages)');
    return { jour: p.jour, retire: p.voyage === null, enregistre: true, relu_conforme: true };
  },
});

/** Objet entier des voyages avec ce jour ajouté, remplacé ou retiré (la route remplace l'objet). */
export function fusionVoyages(courant: unknown, jour: string, voyage: Record<string, unknown> | null): Record<string, unknown> {
  const base = courant && typeof courant === 'object' && !Array.isArray(courant) ? { ...(courant as Record<string, unknown>) } : {};
  if (voyage === null) delete base[jour];
  else base[jour] = voyage;
  return base;
}

/* Fournisseurs : liste blanche (Conversion 8/12) ; jamais id, type, email, is_active, created_at, lang, ni consentement. */
const CHAMPS_FOURNISSEUR = ['company', 'website', 'city', 'country', 'lead_time_days', 'notes', 'min_order_sek', 'free_shipping_sek'] as const;
const CHAMPS_FOURNISSEUR_FINANCE = ['min_order_sek', 'free_shipping_sek'];
type ChampsFournisseur = Partial<Record<(typeof CHAMPS_FOURNISSEUR)[number], unknown>>;

declarerTypeAction({
  type: 'fournisseur.parametres',
  niveau: 3,
  titre: 'Modifier la fiche d’un fournisseur (délai, minimum, franco, notes…)',
  conversationPossible: true,
  async executeur({ pont, action, db }) {
    const p = action.params as { id: string; champs: ChampsFournisseur };
    const champs = Object.fromEntries(Object.entries(p.champs || {}).filter(([k]) => (CHAMPS_FOURNISSEUR as readonly string[]).includes(k)));
    if (!Object.keys(champs).length) throw new Error('aucun champ modifiable');
    const r = await db.from('contacts').select('id, type, updated_at').eq('id', p.id).maybeSingle();
    if (r?.error || !r?.data) throw new Error('fournisseur introuvable');
    if (r.data.type !== 'supplier') throw new Error('ce contact n’est pas un fournisseur');
    if (String(r.data.updated_at ?? '') !== action.version_objet) throw new Error('la fiche a changé depuis la préparation : rien écrit, préparer de nouveau');
    const w = await pont.appeler(routeContact, { methode: 'PUT', chemin: `/api/contacts/${p.id}`, params: { id: p.id }, corps: champs });
    if (w.statut !== 200) throw new Error(`mise à jour refusée (${w.statut})`);
    // Vérification du résultat : fiche relue. La route Contacts peut normaliser un texte : un écart est signalé par le
    // NOM du champ (jamais sa valeur), sans mettre l'action en échec — l'écriture a bien eu lieu.
    const l = await db.from('contacts').select(['id', ...Object.keys(champs)].join(', ')).eq('id', p.id).maybeSingle();
    const relue = l?.error || !l?.data ? null : l.data as Record<string, unknown>;
    const differents = relue ? Object.keys(champs).filter(k => canonique(relue[k] ?? null) !== canonique(champs[k] ?? null)).sort() : null;
    // Rien que les noms des champs : le résultat est relu par tous les assistants de la personne, avec ou sans finance.
    return { fournisseur_id: p.id, champs_modifies: Object.keys(champs).sort(), relu_conforme: differents === null ? null : differents.length === 0, ...(differents?.length ? { champs_relus_differents: differents } : {}), ...(relue ? {} : { relecture: 'impossible : vérifier la fiche dans Contacts' }) };
  },
});

declarerTypeAction({
  type: 'conversion.interrupteur',
  niveau: 3,
  titre: 'Allumer ou éteindre un interrupteur commercial (double clé)',
  conversationPossible: true,
  async executeur({ pont, action, db }) {
    const p = action.params as { code: string; actif: boolean; motif: string };
    if (versionDe(await lireInterrupteur(db, p.code)) !== action.version_objet) throw new Error('l’interrupteur a changé depuis la préparation : rien fait, préparer de nouveau');
    const r = await pont.appeler(routeDrapeaux, { methode: 'POST', chemin: '/api/admin/conversion-drapeaux', corps: { code: p.code, actif: p.actif, motif: p.motif } });
    if (r.statut !== 200 || r.json?.ok !== true) throw new Error(('refusé : ' + String(r.json?.erreur || r.json?.error || r.statut)).slice(0, 200));
    // Vérification du résultat : l'interrupteur relu en base doit être dans l'état demandé.
    const relu = await lireInterrupteur(db, p.code);
    if ((relu?.actif === true) !== p.actif) throw new Error('écrit, mais l’interrupteur relu n’est pas dans l’état demandé : vérifier Conversion → Drapeaux');
    return { code: p.code, actif: relu?.actif === true, relu_conforme: true };
  },
});

async function lireInterrupteur(db: Lecteur, code: string): Promise<{ actif: boolean; decision: string | null; modifie_le: string | null } | undefined> {
  const r = await db.from('conversion_interrupteurs').select('actif, decision, modifie_le').eq('boutique_id', BOUTIQUE_DEFAUT).eq('code', code).maybeSingle();
  if (r?.error) throw new Error('lecture de l’interrupteur impossible');
  return r?.data ? { actif: r.data.actif === true, decision: r.data.decision ?? null, modifie_le: r.data.modifie_le ?? null } : undefined;
}

const indisponible = async <T>(f: () => Promise<T>): Promise<T> => {
  try { return await f(); } catch { throw new ErreurOutil('Lecture du réglage indisponible : rien préparé.', 'indisponible'); }
};

const texteOuNul = (description: string, max: number): Schema => ({ type: ['string', 'null'], description, maxLength: max });
const nombreOuNul = (description: string, min: number, max: number): Schema => ({ type: ['number', 'null'], description, minimum: min, maximum: max });

export const outilsPilotage: Outil[] = [
  {
    nom: 'parametres_lire',
    finance: true,
    titre: 'Réglages Supply du titulaire',
    domaine: 'finance',
    niveau: 1,
    lectureSeule: true,
    description: 'Valeurs enregistrées des réglages Supply modifiables depuis l’assistant (trésorerie saisie, coûts d’envoi et d’emballage, répartition et minimum de tournée, plancher de rentabilité, paramètres de transport, voyages, objectifs de chiffre d’affaires, comptes, TVA, URSSAF), avec qui et quand. Un réglage jamais saisi est « absent » : le moteur prend alors sa valeur par défaut ou dit « manquant ». Portée finance requise.',
    entree: S.objet({}),
    async executer(ctx) {
      const cles = [...CLES_PARAMETRES, VOYAGES];
      const rows = (lu(await ctx.db.schema('supply').from('parametres').select('cle, valeur, modifie_par, modifie_le').eq('boutique_id', BOUTIQUE_DEFAUT).in('cle', cles), 'réglages') as any[]) || [];
      const parCle = new Map(rows.map(r => [r.cle, r]));
      return {
        donnees: cles.map(cle => { const r = parCle.get(cle); return r ? { cle, valeur: r.valeur, modifie_par: r.modifie_par ?? null, modifie_le: r.modifie_le ?? null } : { cle, valeur: null, absent: true }; }),
        statut_donnees: 'reel',
        sources: ['supply.parametres'],
      };
    },
  },
  {
    nom: 'parametres_preparer',
    finance: true,
    titre: 'Préparer la modification d’un réglage Supply',
    domaine: 'finance',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare la modification d’un réglage Supply, confirmée ensuite par le titulaire. Écrit par la route du back-office (Supply → Paramètres), qui valide la valeur ; relu à la confirmation (refusé s’il a changé entre-temps). valeur_json : la valeur en JSON, au format de Supply, par ex. tresorerie.banque_releve {"eur":1234.5,"au":"2026-12-07"} ; achats.repartition {"reassort":0.6,"croissance":0.3,"tests":0.1} ; conversion.garde_fou_rentabilite {"plancher_contribution_eur":3.5} ; economie.couts_par_commande {"emballage_web_eur":0.8} ; direction.paliers_eur [3500,5000,10000]. Une donnée inconnue ne se saisit pas : ne jamais inventer un coût. Solde bancaire et dettes fournisseurs : refusés quand Odoo ou le relevé importé les fournissent déjà (pas de double saisie). Portée finance requise.',
    entree: S.objet({
      cle: S.choix('Réglage', [...CLES_PARAMETRES]),
      valeur_json: S.texte('Nouvelle valeur, en JSON', TAILLE_JSON, { minLength: 1 }),
      motif: S.texte('Pourquoi (une phrase)', 200, { minLength: 3 }),
    }, ['cle', 'valeur_json', 'motif']),
    async executer(ctx, a) {
      const valeur = lireJson(a.valeur_json);
      const v = validerParametre(a.cle, valeur, jourParis(ctx.maintenant));
      if (!v.ok) throw new ErreurOutil(`Valeur refusée par Supply : ${v.erreur}`);
      const avant = await indisponible(() => lireParametre(ctx.db, a.cle));
      if (avant !== undefined && canonique(avant) === canonique(v.valeur)) throw new ErreurOutil('Ce réglage a déjà cette valeur : rien à préparer.', 'refuse');
      const source = await saisieTresorerie(ctx.db, a.cle, v.valeur);
      if (source && 'refus' in source) throw new ErreurOutil(source.refus, 'refuse');
      const r = await preparerAction(ctx, {
        type: 'supply.parametre', params: { cle: a.cle, valeur },
        resume: `Réglage « ${a.cle} » : ${avant === undefined ? 'jamais saisi' : canonique(avant).slice(0, 300)} → ${canonique(v.valeur).slice(0, 300)}`,
        consequences: [
          'Enregistré dans Supply → Paramètres par la route du back-office, qui revalide la valeur. Les moteurs le prennent à leur prochain calcul.',
          'Refusé à la confirmation si le réglage a changé depuis cette préparation.',
          ...(source && 'note' in source ? [source.note] : []),
          String(a.motif).slice(0, 200),
        ],
        versionObjet: versionDe(avant),
      });
      return { donnees: { ...r, cle: a.cle, avant: avant ?? null, apres: v.valeur }, statut_donnees: 'reel', sources: ['supply.parametres', 'validerParametre (Supply)', 'mcp.actions'] };
    },
  },
  {
    nom: 'logistique_preparer_voyage',
    finance: true,
    titre: 'Préparer la qualification d’un voyage d’approvisionnement',
    domaine: 'finance',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare l’ajout, la modification ou le retrait d’un voyage dans transport.voyages (Supply) : type professionnel, personnel ou mixte, transport véhicule ou colis, part professionnelle (mixte seulement, entre 0 et 1 ; absente = coût du trajet « manquant », jamais supposé). La date est celle du départ du voyage : un départ prévu est accepté jusqu’à 180 jours à l’avance ; une date passée doit tomber dans une tournée de finance_transport (son « du », ou de 3 jours avant son premier bon d’achat jusqu’au dernier), ou dater de moins de 30 jours (bons pas encore saisis). Hors de ces cas, refus avec la liste des tournées connues. Les autres voyages sont conservés tels quels. Relu à la confirmation. Portée finance requise.',
    entree: S.objet({
      jour: S.date('Date de départ du voyage (prévue, jusqu’à 180 jours, ou passée), ou date de début de la tournée (champ « du » de la lecture transport)'),
      retirer: S.booleen('Retirer ce voyage', false),
      type: S.choix('Type de voyage', ['professionnel', 'personnel', 'mixte']),
      transport: S.choix('Transport', ['vehicule', 'colis']),
      part_pro: S.nombre('Part professionnelle (voyage mixte), entre 0 et 1', 0, 1),
      note: S.texte('Note', 200),
      motif: S.texte('Pourquoi (une phrase)', 200, { minLength: 3 }),
    }, ['jour', 'motif']),
    async executer(ctx, a) {
      const voyage = a.retirer ? null : { type: a.type, transport: a.transport, ...(a.part_pro != null ? { part_pro: a.part_pro } : {}), ...(a.note ? { note: a.note } : {}) };
      if (voyage && (!a.type || !a.transport)) throw new ErreurOutil('type et transport sont obligatoires (sauf pour retirer un voyage).');
      const courant = await indisponible(() => lireParametre(ctx.db, VOYAGES));
      const existe = !!courant && typeof courant === 'object' && a.jour in (courant as object);
      if (!voyage && !existe) throw new ErreurOutil(`Aucun voyage enregistré le ${a.jour} : rien à retirer.`, 'introuvable');
      const v = validerParametre(VOYAGES, fusionVoyages(courant, a.jour, voyage), jourParis(ctx.maintenant));
      if (!v.ok) throw new ErreurOutil(`Voyage refusé par Supply : ${v.erreur}`);
      // Supply (8/12, efc8513) : un voyage se saisit à l'avance (départ prévu jusqu'à J+180), ou à une date récente
      // (30 j) dont les bons ne sont pas encore saisis, ou à une date couverte par une tournée (son « du », ou sa
      // fenêtre d'achat : 3 j avant le premier achat jusqu'au dernier). La règle est celle de Supply (voyageAccepte),
      // jamais recopiée ici. Retirer reste permis pour toute clé.
      let rattachement: string | null = null;
      if (voyage) {
        const t = await viaRoute(ctx, routeTransport, { chemin: '/api/supply/transport' });
        const tournees = Array.isArray(t?.entrant?.tournees) ? (t.entrant.tournees as Array<{ du: string; au: string; achatDu?: string; achatAu?: string; magasins?: string[] }>) : null;
        if (!tournees) throw new ErreurOutil('Tournées illisibles (lecture transport) : rien à préparer.', 'indisponible');
        const ok = voyageAccepte(tournees, a.jour, jourParis(ctx.maintenant));
        if (!ok.ok) {
          const dates = tournees.slice(0, 12).map(x => `${x.du} (${(x.magasins || []).join(', ').slice(0, 60) || '—'})`).join(' ; ');
          throw new ErreurOutil(`Voyage du ${a.jour} refusé par Supply : ${ok.erreur}. Une date passée doit tomber dans une tournée (son début, ou de 3 jours avant son premier achat à son dernier achat) ; un départ prévu est accepté jusqu’à 180 jours. Tournées connues : ${dates || 'aucune tournée enregistrée'}.`, 'introuvable');
        }
        rattachement = ok.motif === 'prevu' ? 'Départ prévu : le voyage sera rattaché à la tournée dès que ses bons d’achat seront saisis (jusqu’à 3 jours avant le premier achat).'
          : ok.motif === 'recent' ? 'Date récente sans bon d’achat encore saisi : le voyage sera rattaché à la tournée dès que ses bons seront enregistrés.'
          : null;
      }
      const r = await preparerAction(ctx, {
        type: 'logistique.voyage', params: { jour: a.jour, voyage },
        resume: voyage ? `Voyage du ${a.jour} : ${voyage.type}, ${voyage.transport}${a.part_pro != null ? `, part professionnelle ${a.part_pro}` : ''}${existe ? ' (remplace l’existant)' : ''}` : `Voyage du ${a.jour} retiré`,
        consequences: ['Les autres voyages enregistrés sont conservés tels quels.', 'Refusé à la confirmation si les voyages ont changé depuis cette préparation.', ...(rattachement ? [rattachement] : []), String(a.motif).slice(0, 200)],
        versionObjet: versionDe(courant),
      });
      return { donnees: { ...r, jour: a.jour, voyage, remplace: existe }, statut_donnees: 'reel', sources: ['supply.parametres (transport.voyages)', 'mcp.actions'] };
    },
  },
  {
    nom: 'fournisseur_preparer_modification',
    titre: 'Préparer la modification d’une fiche fournisseur',
    domaine: 'achats',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare la modification d’un fournisseur (contact de type fournisseur seulement) : nom, site, ville, pays, délai de livraison en jours, notes ; minimum de commande et franco en couronnes avec la portée finance seulement. Aucun autre champ (ni e-mail, ni statut, ni langue, ni consentement), aucune suppression, rien n’est envoyé au fournisseur. Relu à la confirmation (refusé si la fiche a changé). null efface un champ (sauf le nom).',
    entree: S.objet({
      fournisseur_id: S.uuid('Identifiant du fournisseur'),
      nom: S.texte('Sinon : début du nom du fournisseur', 40, { minLength: 3 }),
      company: S.texte('Nouveau nom', 120, { minLength: 1 }),
      website: texteOuNul('Site (https://…)', 200),
      city: texteOuNul('Ville', 80),
      country: texteOuNul('Pays', 60),
      lead_time_days: { type: ['integer', 'null'], description: 'Délai de livraison en jours', minimum: 0, maximum: 120 },
      notes: texteOuNul('Notes', 1000),
      min_order_sek: nombreOuNul('Minimum de commande en couronnes (portée finance)', 0, 1_000_000),
      free_shipping_sek: nombreOuNul('Franco de port en couronnes (portée finance)', 0, 1_000_000),
      motif: S.texte('Pourquoi (une phrase)', 200, { minLength: 3 }),
    }, ['motif']),
    async executer(ctx, a) {
      const fin = voirFinance(ctx);
      const champs: ChampsFournisseur = {};
      for (const k of CHAMPS_FOURNISSEUR) if (a[k] !== undefined) champs[k] = typeof a[k] === 'string' ? (a[k] as string).trim() : a[k];
      if (!Object.keys(champs).length) throw new ErreurOutil('Aucun champ à modifier.');
      if (!fin && CHAMPS_FOURNISSEUR_FINANCE.some(k => k in champs)) throw new ErreurOutil('Minimum de commande et franco : portée finance requise.', 'refuse');
      if (champs.company === '') throw new ErreurOutil('Le nom ne peut pas être vide.');
      if (typeof champs.website === 'string' && champs.website && !/^https?:\/\/[^\s]+$/i.test(champs.website)) throw new ErreurOutil('Site : adresse http(s) attendue.');
      for (const k of CHAMPS_FOURNISSEUR_FINANCE) if (typeof champs[k as keyof ChampsFournisseur] === 'number') champs[k as keyof ChampsFournisseur] = Math.round((champs[k as keyof ChampsFournisseur] as number) * 100) / 100;
      const colonnes = 'id, type, company, updated_at, website, city, country, lead_time_days, notes' + (fin ? ', min_order_sek, free_shipping_sek' : '');
      let f: any;
      if (a.fournisseur_id) {
        f = lu(await ctx.db.from('contacts').select(colonnes).eq('id', a.fournisseur_id).maybeSingle(), 'fournisseur');
      } else if (a.nom) {
        // Comparaison sans accents ni casse (« Gekås » trouve « GEKAS »), comme les autres outils achats (point 5, Supply F1).
        const tous = (lu(await ctx.db.from('contacts').select(colonnes).eq('type', 'supplier').limit(500), 'fournisseurs') as any[]) || [];
        const fs = choisirFournisseurs(tous, a.nom);
        if (fs.length > 1) throw new ErreurOutil(`Plusieurs fournisseurs correspondent : ${fs.map(x => x.company).join(', ')}. Préciser le nom ou l’identifiant.`);
        f = fs[0];
      } else throw new ErreurOutil('fournisseur_id ou nom requis.');
      if (!f) throw new ErreurOutil('Fournisseur introuvable.', 'introuvable');
      if (f.type !== 'supplier') throw new ErreurOutil('Ce contact n’est pas un fournisseur : refusé.', 'refuse');
      const changes = Object.keys(champs).filter(k => canonique(f[k] ?? null) !== canonique(champs[k as keyof ChampsFournisseur] ?? null));
      if (!changes.length) throw new ErreurOutil('La fiche a déjà ces valeurs : rien à préparer.', 'refuse');
      const retenus = Object.fromEntries(changes.map(k => [k, champs[k as keyof ChampsFournisseur] ?? null]));
      const r = await preparerAction(ctx, {
        type: 'fournisseur.parametres', params: { id: f.id, champs: retenus },
        // Noms des champs seulement : l'action est relue par tous les assistants de la personne, avec ou sans finance.
        resume: `Fiche fournisseur ${String(f.company || '').slice(0, 80)} : ${changes.join(', ')}`,
        consequences: ['Enregistré par la route du back-office (Contacts). Aucun envoi au fournisseur, aucune suppression.', 'Refusé à la confirmation si la fiche a changé depuis cette préparation.', String(a.motif).slice(0, 200)],
        versionObjet: String(f.updated_at ?? ''),
      });
      // Sans la finance, les textes (notes…) passent par le masque : « franco 2 000 kr » ne sort pas indirectement (Supply F2).
      const lisible = (v: unknown) => (!fin && typeof v === 'string' ? texteSansFinance(v) : v);
      const vue = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, lisible(v)]));
      return { donnees: { ...r, fournisseur: f.company, avant: vue(Object.fromEntries(changes.map(k => [k, f[k] ?? null]))), apres: vue(retenus) }, statut_donnees: 'reel', sources: ['public.contacts', 'mcp.actions'] };
    },
  },
  {
    nom: 'conversion_preparer_interrupteur',
    titre: 'Préparer l’allumage ou l’extinction d’une fonction commerciale',
    domaine: 'conversion',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare l’allumage ou l’extinction de l’interrupteur commercial d’une fonction du Conversion Engine (Conversion → Drapeaux), confirmé ensuite par le titulaire. La double clé reste entière : allumer exige la décision GO et la clé technique posée par Growth, plus un motif écrit ; éteindre est toujours possible. Relu à la confirmation.',
    entree: S.objet({
      code: S.choix('Fonction', [...CODES_INTERRUPTEUR]),
      actif: S.booleen('Allumer (vrai) ou éteindre (faux)'),
      motif: S.texte('Motif écrit', 500, { minLength: 3 }),
    }, ['code', 'actif', 'motif']),
    async executer(ctx, a) {
      const d = DRAPEAUX.find(x => x.code === a.code);
      if (!d || !CODES_INTERRUPTEUR.includes(a.code)) throw new ErreurOutil('Fonction inconnue.', 'introuvable');
      if (a.actif) {
        if (!(DECISIONS_ACTIVABLES as readonly string[]).includes(d.decision)) throw new ErreurOutil(`Décision « ${d.decision} » : allumage refusé.`, 'refuse');
        if (!cleTechnique(a.code)) throw new ErreurOutil('Clé technique absente : Growth doit d’abord la poser après la recette.', 'refuse');
        if (String(a.motif).trim().length < MOTIF_MIN) throw new ErreurOutil(`Motif écrit de ${MOTIF_MIN} caractères au moins pour allumer.`);
      }
      const courant = await indisponible(() => lireInterrupteur(ctx.db, a.code));
      if ((courant?.actif === true) === a.actif) throw new ErreurOutil(`Déjà ${a.actif ? 'allumé' : 'éteint'} : rien à préparer.`, 'refuse');
      // Conversion : la vitrine ne lit pas l'interrupteur ; une fonction de vitrine n'apparaît qu'avec son drapeau SD_SITE,
      // posé par un déploiement de la vitrine (Growth). Allumer n'est donc jamais annoncé comme « fonction activée ».
      const vitrine = d.vitrine.length ? d.vitrine.map(x => `SD_SITE.${x}`).join(', ') : null;
      const r = await preparerAction(ctx, {
        type: 'conversion.interrupteur', params: { code: a.code, actif: a.actif, motif: String(a.motif).trim() },
        resume: `${a.actif ? 'Allumer l’interrupteur commercial de' : 'Éteindre l’interrupteur commercial de'} « ${d.fonction.slice(0, 120)} » (${a.code})${a.actif && vitrine ? ` — sans effet visible sur le site tant que la vitrine n’a pas ${vitrine}` : ''}`,
        consequences: [
          a.actif ? 'Interrupteur commercial allumé dès la confirmation (décision GO et clé technique vérifiées par la route). Ce n’est pas une mise en service : l’effet pour les clients dépend aussi de la vitrine.' : 'Interrupteur commercial éteint dès la confirmation : la double clé cesse de servir la fonction côté serveur.',
          ...(a.actif && vitrine ? [`Affichage sur le site : il faut aussi ${vitrine}, posé par un déploiement de la vitrine (Growth). Tant qu’il ne l’est pas, rien ne change pour les clients.`] : []),
          'Journalisé dans Conversion → Drapeaux. Refusé à la confirmation si l’interrupteur a changé depuis cette préparation.',
          String(a.motif).slice(0, 200),
        ],
        versionObjet: versionDe(courant),
      });
      return { donnees: { ...r, code: a.code, fonction: d.fonction, decision: d.decision, actif_avant: courant?.actif === true, actif_apres: a.actif }, statut_donnees: 'reel', sources: ['conversion_interrupteurs', 'drapeaux Conversion', 'mcp.actions'] };
    },
  },
];
