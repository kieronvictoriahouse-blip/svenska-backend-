import { estAdmin } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import type { Action, Client, Code, Demande, Jeton, LigneJournal, Magasin, Politique, Profil, Proposition } from './types';

/* Magasin MCP sur Supabase : schéma privé « mcp », clé de service.
   Les opérations sensibles à la concurrence (code, rafraîchissement,
   prise d'action) sont des mises à jour CONDITIONNELLES : la base
   tranche, une seule requête gagne. */

const db = () => supabaseAdmin.schema('mcp');

function ok<T>(r: { data: T; error: { message: string } | null }, quoi: string): T {
  if (r.error) throw new Error(`mcp.${quoi} : ${r.error.message}`);
  return r.data;
}

const maintenant = () => new Date().toISOString();

export const magasinSupabase: Magasin = {
  async reglages() {
    const lignes = ok(await db().from('reglages').select('cle, valeur'), 'reglages') as any[];
    return Object.fromEntries((lignes || []).map(l => [l.cle, l.valeur]));
  },
  async outilsDesactives() {
    const lignes = ok(await db().from('outils').select('nom').eq('actif', false), 'outils') as any[];
    return new Set((lignes || []).map(l => l.nom));
  },
  async profil(userId) {
    return ok(await db().from('profils').select('user_id, libelle, email_masque, niveau_max, domaines, outils_interdits, actif').eq('user_id', userId).maybeSingle(), 'profils') as Profil | null;
  },
  async compteAdmin(userId) {
    // Source de vérité : Supabase Auth (app_metadata, écrit seulement avec la clé de service).
    // Une panne de lecture vaut refus (fermé par défaut).
    const r = await supabaseAdmin.auth.admin.getUserById(userId);
    return !r.error && estAdmin(r.data?.user);
  },
  async client(clientId) {
    return ok(await db().from('clients').select('client_id, type, nom, assistant, redirect_uris, niveau_max, revoque_le, secret_empreinte, cree_le').eq('client_id', clientId).maybeSingle(), 'clients') as Client | null;
  },
  async enregistrerClient(c) {
    ok(await db().from('clients').upsert({ ...c, cree_le: maintenant() }, { onConflict: 'client_id' }), 'clients');
  },
  async toucherClient(clientId) {
    await db().from('clients').update({ dernier_usage_le: maintenant() }).eq('client_id', clientId);
  },
  async creerDemande(d) {
    const r = ok(await db().from('demandes').insert(d).select('id').single(), 'demandes') as any;
    return r.id as string;
  },
  async demande(id) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    return ok(await db().from('demandes').select('*').eq('id', id).maybeSingle(), 'demandes') as Demande | null;
  },
  async traiterDemande(id) {
    const r = ok(await db().from('demandes').update({ traitee_le: maintenant() }).eq('id', id).is('traitee_le', null).gt('expire_le', maintenant()).select('id'), 'demandes') as any[];
    return (r || []).length === 1;
  },
  async creerCode(c) {
    ok(await db().from('codes').insert(c), 'codes');
  },
  async consommerCode(h, famille) {
    const r = ok(await db().from('codes').update({ utilise_le: maintenant(), famille }).eq('empreinte', h).is('utilise_le', null).select('*'), 'codes') as any[];
    if (r?.length === 1) return { code: r[0] as Code, deja: false };
    const existant = ok(await db().from('codes').select('*').eq('empreinte', h).maybeSingle(), 'codes') as Code | null;
    return { code: existant, deja: !!existant };
  },
  async creerJetons(j) {
    ok(await db().from('jetons').insert(j), 'jetons');
  },
  async jeton(h) {
    return ok(await db().from('jetons').select('*').eq('empreinte', h).maybeSingle(), 'jetons') as Jeton | null;
  },
  async consommerRafraichissement(h) {
    const r = ok(await db().from('jetons').update({ utilise_le: maintenant() }).eq('empreinte', h).is('utilise_le', null).select('empreinte'), 'jetons') as any[];
    return (r || []).length === 1;
  },
  async revoquerFamille(famille, motif) {
    ok(await db().from('jetons').update({ revoque_le: maintenant(), revoque_motif: motif }).eq('famille', famille).is('revoque_le', null), 'jetons');
  },
  async revoquerJeton(h, motif) {
    ok(await db().from('jetons').update({ revoque_le: maintenant(), revoque_motif: motif }).eq('empreinte', h).is('revoque_le', null), 'jetons');
  },
  async toucherJeton(h) {
    await db().from('jetons').update({ dernier_usage_le: maintenant() }).eq('empreinte', h);
  },
  async compter(cle, secondes, limite) {
    const r = await db().rpc('compter', { p_cle: cle.slice(0, 120), p_secondes: secondes, p_limite: limite });
    if (r.error) throw new Error('mcp.compter : ' + r.error.message);
    return r.data === true;
  },
  async consommerAppel(p) {
    const r = await db().rpc('consommer_appel', { p_cle_minute: p.cleMinute.slice(0, 120), p_limite_minute: p.limiteMinute, p_cle_jour: p.cleJour ? p.cleJour.slice(0, 120) : null, p_limite_jour: p.limiteJour });
    if (r.error) throw new Error('mcp.consommer_appel : ' + r.error.message);
    const d = r.data as { refus: 'minute' | 'jour' | null; minute: number; jour: number | null };
    return { refus: d.refus === 'minute' || d.refus === 'jour' ? d.refus : null, minute: Number(d.minute), jour: d.jour === null || d.jour === undefined ? null : Number(d.jour) };
  },
  async journaliser(l: LigneJournal) {
    const r = await db().from('journal').insert(l);
    if (r.error) console.error('[mcp] journal', r.error.message);
  },
  async creerAction(a) {
    return ok(await db().from('actions').insert(a).select('*').single(), 'actions') as Action;
  },
  async action(id) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    return ok(await db().from('actions').select('*').eq('id', id).maybeSingle(), 'actions') as Action | null;
  },
  async actionParCle(cle) {
    return ok(await db().from('actions').select('*').eq('cle_idempotence', cle).maybeSingle(), 'actions') as Action | null;
  },
  async actionsParEmpreinte(h) {
    if (!/^[0-9a-f]{64}$/.test(h)) return [];
    return (ok(await db().from('actions').select('*').eq('empreinte', h).in('statut', ['en_attente', 'en_cours', 'executee'])
      .order('cree_le', { ascending: false }).limit(10), 'actions') as Action[]) || [];
  },
  // mcp.prendre_action (migration 500) verrouille l'empreinte et refuse si une action identique est en cours ou exécutée depuis moins de 60 min.
  async prendreAction(id, h, par, canal) {
    const r = ok(await db().rpc('prendre_action', { p_id: id, p_empreinte: h, p_par: par, p_canal: canal }), 'prendre_action') as any[];
    return (r && r[0]) || null;
  },
  async politiquesActives(userId, type) {
    const r = await db().from('politiques').select('*').eq('user_id', userId).eq('type_action', type)
      .is('revoque_le', null).gt('expire_le', maintenant()).order('cree_le').limit(20);
    // Fermé par défaut : une lecture en échec = aucune autorisation (confirmation unitaire).
    if (r.error) { console.error('[mcp] politiques', r.error.message); return []; }
    return (r.data || []) as Politique[];
  },
  async terminerAction(id, statut, resultat, erreur) {
    const champs: Record<string, unknown> = { statut, resultat: resultat ?? null, erreur: erreur ? erreur.slice(0, 500) : null };
    if (statut === 'executee' || statut === 'echec') champs.execute_le = maintenant();
    // Transition conditionnelle : une action en cours ne peut pas être annulée, une action en attente ne peut pas « s'exécuter ».
    const depuis = statut === 'executee' || statut === 'echec' ? 'en_cours' : 'en_attente';
    const r = ok(await db().from('actions').update(champs).eq('id', id).eq('statut', depuis).select('id'), 'actions') as any[];
    return !!r?.length;
  },
  async listerActions(f) {
    let q = db().from('actions').select('*').order('cree_le', { ascending: false }).limit(Math.min(f.limite, 100));
    if (f.userId) q = q.eq('user_id', f.userId);
    if (f.statut) q = q.eq('statut', f.statut);
    return (ok(await q, 'actions') as Action[]) || [];
  },
  async creerProposition(p) {
    return ok(await db().from('propositions').insert(p).select('*').single(), 'propositions') as Proposition;
  },
  async listerPropositions(f) {
    let q = db().from('propositions').select('*').order('cree_le', { ascending: false }).limit(Math.min(f.limite, 100));
    if (f.userId) q = q.eq('user_id', f.userId);
    return (ok(await q, 'propositions') as Proposition[]) || [];
  },
};
