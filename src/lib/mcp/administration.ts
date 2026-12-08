/* ═══════════════════════════════════════════════════════════════════
   Paramètres → Assistants IA / MCP : lecture et décisions du titulaire

   Qui peut quoi (contrôlé côté serveur, à chaque appel) :
   · tout compte admin du back-office : voir l'écran, confirmer ou annuler
     SES actions préparées, créer SES jetons personnels, révoquer SES
     connexions, et COUPER le serveur (arrêt d'urgence : le sens sûr) ;
   · les administrateurs MCP (MCP_ADMINISTRATEURS, adresses e-mail, dans
     Vercel — jamais dans le dépôt) : profils, niveaux, outils, réglages,
     révocation de tout assistant, remise en marche après arrêt.
   Rien ici n'est joignable par un assistant : la route refuse le pont MCP.
   ═══════════════════════════════════════════════════════════════════ */
import type { User } from '@supabase/supabase-js';
import { confirmerAction, statutLu, typeAction, typesActions } from './actions';
import { creerJetonPersonnel } from './oauth';
import { masquerEmail } from './confidentialite';
import type { ConfigMcp } from './config';
import { creerPont } from './pont';
import { LIMITE_JOUR_DEFAUT } from './serveur';
import { DOMAINES, type Acteur, type Magasin, type Outil, type Pont } from './types';

export type DepsAdmin = { magasin: Magasin; config: ConfigMcp; mcp: any; auth: any; db: any; outils: readonly Outil[]; administrateurs: string[]; pontPour?: (a: Acteur) => Pont };

export function administrateursMcp(env: Record<string, string | undefined> = process.env): string[] {
  return String(env.MCP_ADMINISTRATEURS || '').split(',').map(s => s.trim().toLowerCase()).filter(s => /^[^@\s]+@[^@\s]+$/.test(s));
}

export const estAdministrateurMcp = (u: User, d: DepsAdmin) => !!u.email && d.administrateurs.includes(u.email.toLowerCase());

function ok<T>(r: { data: T; error: { message: string } | null }, quoi: string): T {
  if (r.error) throw new Error(`${quoi} : ${r.error.message}`);
  return r.data;
}

/* Réglages modifiables, avec leur contrôle. Tout autre clé est refusée. */
function controlerReglage(cle: string, valeur: unknown): string | null {
  const booleen = typeof valeur === 'boolean';
  const entier = (min: number, max: number) => Number.isInteger(valeur) && (valeur as number) >= min && (valeur as number) <= max;
  if (cle === 'arret_urgence' || cle === 'execution.active' || cle === 'politiques.actives') return booleen ? null : 'booléen attendu';
  if (cle === 'limite.appels_minute') return entier(1, 300) ? null : 'entier 1–300';
  if (cle === 'limite.appels_jour') return entier(10, 20000) ? null : 'entier 10–20000';
  if (cle === 'limite.octets_reponse') return entier(8000, 200000) ? null : 'entier 8000–200000';
  if (cle === 'actions.validite_minutes') return entier(2, 60) ? null : 'entier 2–60';
  // Point 2 : brouillons et propositions commerciales (types « validite: longue »), 1 h à 7 jours.
  if (cle === 'actions.validite_longue_heures') return entier(1, 168) ? null : 'entier 1–168';
  if (cle === 'journal.conservation_jours') return entier(90, 3650) ? null : 'entier 90–3650';
  // Lot 4 : écart minimal entre deux campagnes e-mail (plafond de sollicitation au niveau campagne).
  if (cle === 'marketing.ecart_heures') return entier(24, 336) ? null : 'entier 24–336';
  // Plafonds globaux sur 24 h (MCP-01) : e-mails opérationnels préparés, et exécutions sous autorisation permanente par type.
  if (cle === 'service_client.max_jour') return entier(1, 200) ? null : 'entier 1–200';
  if (cle === 'politiques.plafond_jour_global') return entier(1, 500) ? null : 'entier 1–500';
  if (cle === 'memoire.max_jour') return entier(1, 100) ? null : 'entier 1–100';
  const m = /^actions\.([a-z_.]+)\.(conversation|active)$/.exec(cle);
  if (m) {
    const t = typeAction(m[1]);
    if (!t) return 'type d’action inconnu';
    if (!booleen) return 'booléen attendu';
    if (m[2] === 'conversation' && valeur === true && !t.conversationPossible) return 'ce type ne peut jamais être confirmé dans la conversation';
    return null;
  }
  return 'réglage inconnu';
}

export async function etatEcran(user: User, d: DepsAdmin) {
  const admin = estAdministrateurMcp(user, d);
  const depuis24h = new Date(Date.now() - 86_400_000).toISOString();
  const [reglages, profils, outilsEtat, jetons, actions, propositions, journal, admins, politiques] = await Promise.all([
    d.magasin.reglages(),
    d.mcp.from('profils').select('user_id, libelle, email_masque, niveau_max, domaines, outils_interdits, actif, modifie_le'),
    d.mcp.from('outils').select('nom, actif, motif, modifie_par, modifie_le'),
    d.mcp.from('jetons').select('famille, nature, client_id, user_id, scope, expire_le, revoque_le, dernier_usage_le, cree_le').is('revoque_le', null).gt('expire_le', new Date().toISOString()).limit(500),
    d.mcp.from('actions').select('id, type, niveau, resume, consequences, montant_minor, user_id, client_id, statut, cree_le, expire_le, confirme_le, canal, execute_le, erreur, empreinte').order('cree_le', { ascending: false }).limit(admin ? 100 : 50),
    d.mcp.from('propositions').select('id, type, titre, contenu, user_id, client_id, statut, cree_le').order('cree_le', { ascending: false }).limit(50),
    d.mcp.from('journal').select('le, user_id, client_id, methode, outil, niveau, resultat, duree_ms, octets, detail').order('id', { ascending: false }).limit(admin ? 150 : 50),
    admin ? listerAdmins(d) : Promise.resolve([]),
    d.mcp.from('politiques').select('*').order('cree_le', { ascending: false }).limit(100),
  ]);
  // Rapport de l'agent (migration 502) : absent = rien à montrer, jamais une erreur d'écran.
  const rapportAgent = await d.mcp.from('agent_rapports').select('jour, mode, contenu, envoye_le').order('jour', { ascending: false }).limit(1);
  const listeProfils = (ok(profils, 'profils') as any[]) || [];
  const libelle = new Map(listeProfils.map(p => [p.user_id, p.libelle]));
  // Connexions actives = familles de jetons non révoquées, regroupées par personne et assistant.
  const clientsIds = Array.from(new Set(((ok(jetons, 'jetons') as any[]) || []).map(j => j.client_id)));
  const clients = clientsIds.length ? ((ok(await d.mcp.from('clients').select('client_id, type, nom, assistant, revoque_le, cree_le, dernier_usage_le').in('client_id', clientsIds), 'clients') as any[]) || []) : [];
  const parClient = new Map(clients.map(c => [c.client_id, c]));
  const connexions = new Map<string, any>();
  for (const j of (ok(jetons, 'jetons') as any[]) || []) {
    if (!admin && j.user_id !== user.id) continue;
    const cle = `${j.user_id}|${j.client_id}`;
    const c = parClient.get(j.client_id);
    const x = connexions.get(cle) || { user_id: j.user_id, personne: libelle.get(j.user_id) ?? '?', client_id: j.client_id, assistant: c?.assistant ?? 'autre', nom: c?.nom ?? j.client_id, type: c?.type, scope: j.scope, dernier_usage_le: null as string | null, expire_le: j.expire_le };
    if (j.dernier_usage_le && (!x.dernier_usage_le || j.dernier_usage_le > x.dernier_usage_le)) x.dernier_usage_le = j.dernier_usage_le;
    if (j.expire_le > x.expire_le) x.expire_le = j.expire_le;
    connexions.set(cle, x);
  }
  const journalLignes = ((ok(journal, 'journal') as any[]) || []).filter(l => admin || l.user_id === user.id);
  const etatOutils = new Map(((ok(outilsEtat, 'outils') as any[]) || []).map(o => [o.nom, o]));
  const usage = await d.mcp.from('journal').select('methode, resultat, octets').gte('le', depuis24h).limit(20000);
  const u = (usage.error ? [] : usage.data || []) as any[];
  return {
    moi: { user_id: user.id, administrateur: admin, profil: listeProfils.find(p => p.user_id === user.id) ?? null },
    serveur: { actif: d.config.actif, ressource: d.config.ressource, administrateurs_configures: d.administrateurs.length > 0 },
    reglages,
    profils: admin ? listeProfils : listeProfils.filter(p => p.user_id === user.id),
    comptes_admin: admins,
    connexions: Array.from(connexions.values()),
    outils: d.outils.map(o => ({ nom: o.nom, titre: o.titre, domaine: o.domaine, niveau: o.niveau, lecture_seule: o.lectureSeule, actif: etatOutils.get(o.nom)?.actif !== false, motif: etatOutils.get(o.nom)?.motif ?? null })),
    types_actions: typesActions().map(t => ({ type: t.type, titre: t.titre, niveau: t.niveau, validite: t.validite ?? 'courte', conversation_possible: t.conversationPossible, conversation: reglages[`actions.${t.type}.conversation`] === true, active: reglages[`actions.${t.type}.active`] !== false })),
    // Note n° 4 (8/12) : une action à l'échéance passée s'affiche « expiree » et sort de la liste « à confirmer ».
    actions: ((ok(actions, 'actions') as any[]) || []).filter(a => admin || a.user_id === user.id).map(a => ({ ...a, statut: statutLu(a), personne: libelle.get(a.user_id) ?? '?', a_moi: a.user_id === user.id, empreinte: a.user_id === user.id && statutLu(a) === 'en_attente' ? a.empreinte : undefined })),
    agent_rapport: rapportAgent.error ? null : (rapportAgent.data || [])[0] ?? null,
    types_delegables: typesActions().filter(t => t.delegation).map(t => ({ type: t.type, titre: t.titre, niveau: t.niveau, canal: t.delegation!.canal, categories: t.delegation!.categories })),
    // Lecture en échec (migration 501 absente) = liste vide, jamais une erreur d'écran.
    politiques: ((politiques.error ? [] : politiques.data) as any[] || []).filter(p => admin || p.user_id === user.id).map(p => ({
      ...p, personne: libelle.get(p.user_id) ?? '?', en_vigueur: !p.revoque_le && Date.parse(p.expire_le) > Date.now(),
    })),
    propositions: ((ok(propositions, 'propositions') as any[]) || []).filter(p => admin || p.user_id === user.id).map(p => ({ ...p, personne: libelle.get(p.user_id) ?? '?' })),
    journal: journalLignes.map(l => ({ ...l, personne: l.user_id ? libelle.get(l.user_id) ?? '?' : null })),
    usage_24h: {
      appels: u.length,
      // Seuls les appels d'outils comptent pour la limite journalière (la poignée de main du client n'y entre pas).
      appels_outils: u.filter(x => x.methode === 'tools/call').length,
      refus: u.filter(x => x.resultat === 'refuse').length,
      erreurs: u.filter(x => x.resultat === 'erreur').length,
      limites: u.filter(x => x.resultat === 'limite').length,
      octets: u.reduce((s, x) => s + (Number(x.octets) || 0), 0),
      limite_jour: Number(reglages['limite.appels_jour']) || LIMITE_JOUR_DEFAUT,
    },
    cout_ia_serveur: 0,
  };
}

async function listerAdmins(d: DepsAdmin) {
  const r = await d.auth.admin.listUsers({ page: 1, perPage: 200 });
  if (r.error) return [];
  return (r.data?.users || []).filter((u: any) => u.app_metadata?.role === 'admin').map((u: any) => ({ user_id: u.id, email_masque: masquerEmail(u.email || '') }));
}

const ASSISTANTS_POLITIQUE = ['claude', 'chatgpt', 'serveur'];

type Resultat = { status: number; json: Record<string, unknown> };
const refus = (message: string, status = 400): Resultat => ({ status, json: { erreur: message } });

export async function operation(user: User, corps: any, d: DepsAdmin): Promise<Resultat> {
  const admin = estAdministrateurMcp(user, d);
  const op = String(corps?.op || '');
  const qui = (user.email || user.id).slice(0, 120);
  const trace = (detail: string, resultat: 'ok' | 'refuse' = 'ok') =>
    d.magasin.journaliser({ user_id: user.id, client_id: null, methode: 'admin/' + op.slice(0, 30), outil: null, niveau: null, resultat, duree_ms: null, octets: null, detail: detail.slice(0, 300) });

  switch (op) {
    case 'arret_urgence': {
      // Couper : tout admin. Remettre en marche : administrateur MCP seulement.
      const valeur = corps.valeur === true;
      if (!valeur && !admin) return refus('Seul un administrateur MCP remet le serveur en marche.', 403);
      ok(await d.mcp.from('reglages').upsert({ cle: 'arret_urgence', valeur, modifie_par: qui, modifie_le: new Date().toISOString() }, { onConflict: 'cle' }), 'reglages');
      await trace(valeur ? 'ARRÊT D’URGENCE activé' : 'arrêt d’urgence levé');
      return { status: 200, json: { ok: true } };
    }
    case 'reglage': {
      if (!admin) return refus('Réservé aux administrateurs MCP.', 403);
      const cle = String(corps.cle || '');
      const err = controlerReglage(cle, corps.valeur);
      if (err) return refus(`${cle} : ${err}`);
      ok(await d.mcp.from('reglages').upsert({ cle, valeur: corps.valeur, modifie_par: qui, modifie_le: new Date().toISOString() }, { onConflict: 'cle' }), 'reglages');
      await trace(`${cle} = ${JSON.stringify(corps.valeur)}`);
      return { status: 200, json: { ok: true } };
    }
    case 'profil': {
      if (!admin) return refus('Réservé aux administrateurs MCP.', 403);
      const uid = String(corps.user_id || '');
      const comptes = await listerAdmins(d);
      const compte = comptes.find((c: any) => c.user_id === uid);
      if (!compte) return refus('Ce compte n’est pas un compte admin du back-office.');
      const libelle = String(corps.libelle || '').replace(/[\u0000-\u001F\u007F<>]/g, '').trim().slice(0, 40);
      if (libelle.length < 2) return refus('Libellé requis (ex. Kieron, Victoria).');
      const niveau = Math.trunc(Number(corps.niveau_max));
      if (!(niveau >= 0 && niveau <= 4)) return refus('Niveau 0 à 4.');
      const domaines = Array.isArray(corps.domaines) ? corps.domaines.map(String).filter((x: string) => (DOMAINES as readonly string[]).includes(x)) : DOMAINES.filter(x => x !== 'finance');   // finance jamais par défaut
      const interdits = Array.isArray(corps.outils_interdits) ? corps.outils_interdits.map(String).filter((n: string) => d.outils.some(o => o.nom === n)) : [];
      ok(await d.mcp.from('profils').upsert({ user_id: uid, libelle, email_masque: compte.email_masque, niveau_max: niveau, domaines, outils_interdits: interdits, actif: corps.actif === true, modifie_le: new Date().toISOString(), modifie_par: qui }, { onConflict: 'user_id' }), 'profils');
      if (corps.actif !== true) await revoquerUtilisateur(d, uid, 'profil désactivé');
      await trace(`profil ${libelle} : niveau ${niveau}, ${domaines.length} domaines (${domaines.includes('finance') ? 'avec' : 'sans'} finance), ${corps.actif === true ? 'actif' : 'inactif'}`);
      return { status: 200, json: { ok: true } };
    }
    case 'revoquer_connexion': {
      const uid = String(corps.user_id || ''), cid = String(corps.client_id || '');
      if (!admin && uid !== user.id) return refus('Vous ne pouvez révoquer que vos propres connexions.', 403);
      ok(await d.mcp.from('jetons').update({ revoque_le: new Date().toISOString(), revoque_motif: 'révoqué depuis le back-office' }).eq('user_id', uid).eq('client_id', cid).is('revoque_le', null), 'jetons');
      await trace(`connexion révoquée (${cid.slice(0, 40)})`);
      return { status: 200, json: { ok: true } };
    }
    case 'revoquer_assistant': {
      if (!admin) return refus('Réservé aux administrateurs MCP.', 403);
      const cid = String(corps.client_id || '');
      ok(await d.mcp.from('clients').update({ revoque_le: new Date().toISOString() }).eq('client_id', cid), 'clients');
      ok(await d.mcp.from('jetons').update({ revoque_le: new Date().toISOString(), revoque_motif: 'assistant révoqué' }).eq('client_id', cid).is('revoque_le', null), 'jetons');
      await trace(`assistant révoqué (${cid.slice(0, 40)})`);
      return { status: 200, json: { ok: true } };
    }
    case 'outil': {
      if (!admin) return refus('Réservé aux administrateurs MCP.', 403);
      const nom = String(corps.nom || '');
      if (!d.outils.some(o => o.nom === nom)) return refus('Outil inconnu.');
      ok(await d.mcp.from('outils').upsert({ nom, actif: corps.actif === true, motif: String(corps.motif || '').slice(0, 200) || null, modifie_par: qui, modifie_le: new Date().toISOString() }, { onConflict: 'nom' }), 'outils');
      await trace(`outil ${nom} ${corps.actif === true ? 'activé' : 'désactivé'}`);
      return { status: 200, json: { ok: true } };
    }
    case 'jeton_personnel': {
      if (!d.config.ressource) return refus('Serveur MCP non configuré.');
      try {
        const r = await creerJetonPersonnel(d.magasin, { userId: user.id, nom: String(corps.nom || 'Jeton personnel'), niveau: Number(corps.niveau) || 1, jours: Number(corps.jours) || 30, finance: corps.finance === true }, d.config);
        await trace(`jeton personnel créé (${r.client_id}), expire ${r.expire_le.slice(0, 10)}${corps.finance === true ? ', avec données financières si le profil les a' : ''}`);
        return { status: 200, json: { ok: true, jeton: r.jeton, expire_le: r.expire_le, avertissement: 'Affiché une seule fois. À coller dans l’outil qui l’utilise, jamais dans un fichier du dépôt.' } };
      } catch (e: any) { return refus(String(e?.message || e)); }
    }
    case 'confirmer_action': {
      const profil = await d.magasin.profil(user.id);
      if (!profil || !profil.actif) return refus('Profil MCP inactif.', 403);
      const acteur: Acteur = {
        userId: user.id, libelle: profil.libelle, emailMasque: profil.email_masque, clientId: 'back_office', assistant: 'back_office',
        niveau: Math.min(4, profil.niveau_max) as Acteur['niveau'], domaines: new Set(profil.domaines), outilsInterdits: new Set(profil.outils_interdits), natureJeton: 'personnel',
      };
      const reglages = await d.magasin.reglages();
      const r = await confirmerAction({ magasin: d.magasin, reglages, id: String(corps.id || ''), empreinte: String(corps.empreinte || ''), par: acteur, canal: 'back_office', pontPour: d.pontPour ?? creerPont, db: d.db });
      await trace(r.ok ? `action ${String(corps.id).slice(0, 8)} confirmée et exécutée` : `confirmation refusée : ${r.raison}`, r.ok ? 'ok' : 'refuse');
      return r.ok ? { status: 200, json: { ok: true, action: { id: r.action.id, statut: r.action.statut } } } : refus(r.raison, 409);
    }
    case 'annuler_action': {
      const a = await d.magasin.action(String(corps.id || ''));
      if (!a || (a.user_id !== user.id && !admin)) return refus('Action introuvable.', 404);
      const fait = await d.magasin.terminerAction(a.id, 'annulee', null, `annulée par ${qui}`);
      if (!fait) return refus(`Action ${a.statut} : plus annulable.`, 409);
      await trace(`action ${a.id.slice(0, 8)} annulée`);
      return { status: 200, json: { ok: true } };
    }
    case 'politique_creer': {
      // Donner une autorisation permanente : administrateurs MCP seulement (Kieron, Victoria).
      if (!admin) return refus('Réservé aux administrateurs MCP.', 403);
      const t = typeAction(String(corps.type_action || ''));
      if (!t || !t.delegation) return refus('Ce type d’action ne peut pas être délégué : il demande une confirmation à chaque fois.');
      if (t.delegation.canal === 'commercial') return refus('Les communications commerciales restent soumises à autorisation au cas par cas.');
      if (corps.montant_max_eur !== undefined && corps.montant_max_eur !== null) return refus('Autonomie financière désactivée : aucune autorisation avec montant pour l’instant.');
      const uid = String(corps.user_id || user.id);
      const profil = await d.magasin.profil(uid);
      if (!profil || !profil.actif) return refus('Profil MCP inactif ou inconnu.');
      if (profil.niveau_max < t.niveau) return refus(`Le profil ${profil.libelle} n’a pas le niveau ${t.niveau} requis pour « ${t.titre} ».`);
      const categories = Array.isArray(corps.categories) ? Array.from(new Set(corps.categories.map(String))) as string[] : [];
      const inconnues = categories.filter(c => !t.delegation!.categories.includes(c));
      if (inconnues.length) return refus('Catégories inconnues : ' + inconnues.join(', ').slice(0, 120));
      const assistants = Array.isArray(corps.assistants) ? Array.from(new Set(corps.assistants.map(String))) as string[] : [];
      if (!assistants.length || assistants.some(x => !ASSISTANTS_POLITIQUE.includes(x))) return refus('Assistants : claude, chatgpt et/ou serveur.');
      const plafond = Math.trunc(Number(corps.plafond_jour));
      if (!(plafond >= 1 && plafond <= 200)) return refus('Plafond par jour : 1 à 200.');
      const jours = Math.trunc(Number(corps.jours));
      if (!(jours >= 1 && jours <= 365)) return refus('Durée : 1 à 365 jours.');
      const note = String(corps.note || '').replace(/[\u0000-\u001F\u007F<>]/g, ' ').trim().slice(0, 300) || null;
      const ligne = {
        type_action: t.type, categories, user_id: uid, assistants, canal: t.delegation.canal, plafond_jour: plafond,
        montant_max_minor: null, expire_le: new Date(Date.now() + jours * 86_400_000).toISOString(), note, cree_par: qui,
      };
      const r = ok(await d.mcp.from('politiques').insert(ligne).select('id').single(), 'politiques') as any;
      await trace(`autorisation ${String(r.id).slice(0, 8)} donnée à ${profil.libelle} : ${t.type} [${categories.join(', ') || 'toutes catégories'}], ${assistants.join('+')}, ${plafond}/jour, ${jours} j`);
      return { status: 200, json: { ok: true, id: r.id } };
    }
    case 'politique_revoquer': {
      const id = String(corps.id || '');
      if (!/^[0-9a-f-]{36}$/i.test(id)) return refus('Identifiant invalide.');
      let q = d.mcp.from('politiques').update({ revoque_le: new Date().toISOString(), revoque_par: qui }).eq('id', id).is('revoque_le', null);
      if (!admin) q = q.eq('user_id', user.id);   // chacun peut retirer les autorisations données en son nom
      const r = ok(await q.select('id'), 'politiques') as any[];
      if (!r?.length) return refus('Autorisation introuvable ou déjà révoquée.', 409);
      await trace(`autorisation ${id.slice(0, 8)} révoquée`);
      return { status: 200, json: { ok: true } };
    }
    case 'proposition': {
      const statut = String(corps.statut || '');
      if (!['retenue', 'ecartee'].includes(statut)) return refus('Statut retenue ou ecartee.');
      let q = d.mcp.from('propositions').update({ statut, decide_le: new Date().toISOString() }).eq('id', String(corps.id || '')).eq('statut', 'proposee');
      if (!admin) q = q.eq('user_id', user.id);
      const r = ok(await q.select('id'), 'propositions') as any[];
      if (!r?.length) return refus('Proposition introuvable ou déjà décidée.', 409);
      return { status: 200, json: { ok: true } };
    }
    default:
      return refus('Opération inconnue.');
  }
}

async function revoquerUtilisateur(d: DepsAdmin, uid: string, motif: string) {
  ok(await d.mcp.from('jetons').update({ revoque_le: new Date().toISOString(), revoque_motif: motif }).eq('user_id', uid).is('revoque_le', null), 'jetons');
}
