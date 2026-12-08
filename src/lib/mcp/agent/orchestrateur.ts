/* ═══════════════════════════════════════════════════════════════════
   Agent opérationnel permanent (lot 3) — un cycle par passage Growth

   Sans conversation ouverte, sans modèle de langage (coût IA nul) :
   1. OBSERVER : mêmes outils MCP qu'un assistant (direction_priorites,
      service_client_messages), au nom d'un profil actif, SANS finance.
   2. MÉMORISER : chaque signal a une clé stable ; il est « nouveau »,
      « toujours là » ou « résolu » d'un cycle à l'autre (mcp.agent_signaux).
   3. AGIR : seulement ce qu'une autorisation permanente donnée à
      « Agent serveur » couvre (lot 2). Aujourd'hui : l'e-mail de retard
      aux clients dont la commande payée attend depuis N jours OUVRÉS
      (hors retraits, étiquetées, remplacements en attente, déjà prévenues). L'action
      passe par client_preparer_email : mêmes filtres, plafonds, doublons
      et coupe-circuits qu'un assistant. En simulation : rien n'est
      préparé, le rapport dit ce qui l'aurait été.
   4. RENDRE COMPTE : rapport quotidien (actions exécutées, résultats,
      anomalies, décisions à prendre, priorités) enregistré et envoyé aux
      administrateurs MCP (Kieron, Victoria) quand le moteur est réel.
   ═══════════════════════════════════════════════════════════════════ */
import { traiterMessage } from '../protocole';
import { vueLecteur } from '../actions';
import { OUTILS } from '../outils';
import type { ConfigMcp } from '../config';
import type { Acteur, Magasin, Outil, Politique, Pont } from '../types';
import { emailRetard } from './textes';
import { enRetard } from './jours-ouvres';

export const CLIENT_AGENT = 'agent_serveur';
const JOUR = 86_400_000;

export type DepsAgent = {
  magasin: Magasin;
  /** supabaseAdmin.schema('mcp') : mémoire, rapports, autorisations. */
  mcp: any;
  /** supabaseAdmin : lectures métier (commandes, growth, supply). */
  db: any;
  config: ConfigMcp;
  maintenant: Date;
  simulation: boolean;
  administrateurs: string[];
  pontPour: (a: Acteur) => Pont;
  envoyerRapport: (destinataires: string[], objet: string, html: string) => Promise<void>;
  outils?: readonly Outil[];
};

export type Signal = { cle: string; type: string; gravite: number; libelle: string; source: string; depuis?: string | null };

export type Rapport = {
  jour: string;
  mode: 'simulation' | 'reel';
  genere_le: string;
  actions_executees: Array<{ quand: string | null; quoi: string; par: string; statut: string; detail?: string | null }>;
  resultats: Array<{ quoi: string; detail: string }>;
  anomalies: Array<{ gravite: number; libelle: string; depuis: string | null; nouveau: boolean }>;
  decisions: Array<{ quoi: string; ou: string }>;
  priorites: Array<{ gravite: number; libelle: string; depuis: string | null }>;
  initiatives: { autorisees: boolean; prevues: string[]; executees: string[]; en_attente: string[]; echecs: string[]; raison?: string };
  /** Campagnes e-mail programmées dans les 48 h (lot 4) : rappel, pas une anomalie. */
  a_venir: string[];
  sources_en_echec: string[];
};

export type BilanAgent = { statut: 'ok' | 'partiel' | 'ignoré' | 'erreur'; message: string; rapport?: Rapport; compteurs?: Record<string, number> };

export function jourParis(d: Date): string {
  return new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/* ── Acteurs ─────────────────────────────────────────────────────── */

async function acteurDe(d: DepsAgent, userId: string, niveau: 1 | 3): Promise<Acteur | null> {
  const p = await d.magasin.profil(userId);
  if (!p || !p.actif || p.niveau_max < niveau) return null;
  if (!(await d.magasin.compteAdmin(userId))) return null;   // compte admin retiré : l'agent ne parle plus en son nom
  return {
    userId, libelle: p.libelle, emailMasque: p.email_masque, clientId: CLIENT_AGENT, assistant: 'serveur',
    niveau, domaines: new Set(p.domaines.filter(x => x !== 'finance')),   // jamais de finance dans l'agent serveur
    outilsInterdits: new Set(p.outils_interdits), natureJeton: 'personnel',
  };
}

/** Autorisations en vigueur données à « Agent serveur » pour l'e-mail opérationnel. */
async function politiquesServeur(d: DepsAgent): Promise<Politique[]> {
  const r = await d.mcp.from('politiques').select('*').eq('type_action', 'client.email_operationnel').is('revoque_le', null)
    .gt('expire_le', d.maintenant.toISOString()).order('cree_le').limit(20);
  if (r.error) return [];
  return ((r.data || []) as Politique[]).filter(p => p.assistants.includes('serveur'));
}

async function observateur(d: DepsAgent, politiques: Politique[]): Promise<Acteur | null> {
  for (const p of politiques) { const a = await acteurDe(d, p.user_id, 1); if (a) return a; }
  const r = await d.mcp.from('profils').select('user_id, niveau_max').eq('actif', true).order('niveau_max', { ascending: false }).limit(5);
  for (const p of ((r.error ? [] : r.data) || []) as any[]) { const a = await acteurDe(d, p.user_id, 1); if (a) return a; }
  return null;
}

/** Appelle un outil MCP comme le ferait un assistant (droits, schéma, filtres, journal). */
async function outil(d: DepsAgent, acteur: Acteur, reglages: Record<string, unknown>, nom: string, args: Record<string, unknown>) {
  const r: any = await traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: nom, arguments: args } }, {
    acteur, outils: [...(d.outils ?? OUTILS)], desactives: await d.magasin.outilsDesactives(), arret: reglages['arret_urgence'] === true,
    limiteOctets: 120_000,
    contexte: { magasin: d.magasin, config: d.config, reglages, pont: d.pontPour(acteur), maintenant: d.maintenant, db: d.db },
    apres: async (i) => d.magasin.journaliser({ user_id: acteur.userId, client_id: CLIENT_AGENT, methode: 'agent', outil: i.outil, niveau: i.niveau, resultat: i.resultat, duree_ms: i.duree, octets: i.octets, detail: i.detail }),
  });
  if (!r?.result || r.result.isError) return { ok: false as const, erreur: String(r?.result?.content?.[0]?.text || r?.error?.message || 'erreur').slice(0, 200) };
  return { ok: true as const, donnees: r.result.structuredContent?.donnees };
}

/* ── 1. Observer ─────────────────────────────────────────────────── */

export function signauxDePriorites(liste: any[]): Signal[] {
  return (liste || []).map(s => {
    const numero = /\bSD-\d{3,6}\b/.exec(String(s.libelle || ''))?.[0];
    const cle = s.type === 'commande_non_expediee' && numero ? `commande_non_expediee:${numero}` : `${s.type}:${String(s.libelle || '').replace(/\s+/g, ' ').slice(0, 150)}`;
    return { cle, type: String(s.type), gravite: Math.max(0, Math.min(4, Number(s.gravite) || 0)), libelle: String(s.libelle || '').slice(0, 300), source: String(s.source || '').slice(0, 80), depuis: s.depuis ?? null };
  });
}

export function signauxDeMessages(liste: any[], maintenant: Date): Signal[] {
  return (liste || []).filter(m => !m.repondu && m.recu_le && maintenant.getTime() - Date.parse(m.recu_le) > JOUR).map(m => ({
    cle: `message_sans_reponse:${m.id}`, type: 'message_sans_reponse', gravite: 1,
    libelle: `Message client sans réponse depuis le ${String(m.recu_le).slice(0, 10)}${m.commande ? ` (commande ${m.commande})` : ''}`,
    source: 'public.inbox_messages', depuis: m.recu_le,
  }));
}

/** Dossiers de la mémoire opérationnelle dont l'échéance est passée (note ouverte). */
export function signauxDeMemoire(liste: any[]): Signal[] {
  return (liste || []).filter(n => n.echeance_passee).map(n => ({
    cle: `dossier_echu:${n.id}`, type: 'dossier_echu', gravite: 2,
    libelle: `Dossier « ${String(n.sujet?.texte_externe ?? '').slice(0, 120)} » : échéance du ${n.echeance} passée (mémoire n° ${n.id})`,
    source: 'mcp.memoire', depuis: n.echeance,
  }));
}
/** Campagnes programmées dans les 48 h (lecture marketing_campagnes ; sans le domaine croissance, rien). */
async function campagnesAVenir(d: DepsAgent, obs: Acteur, reglages: Record<string, unknown>): Promise<string[]> {
  if (!obs.domaines.has('croissance')) return [];
  const r = await outil(d, obs, reglages, 'marketing_campagnes', { limite: 15 });
  if (!r.ok) return [];
  const fin = d.maintenant.getTime() + 2 * JOUR;
  return ((r.donnees as any[]) || []).filter(c => c.statut === 'scheduled' && c.programmee_le && Date.parse(c.programmee_le) <= fin)
    .map(c => `Campagne « ${String(c.nom).slice(0, 80)} » programmée le ${String(c.programmee_le).slice(0, 16).replace('T', ' ')} UTC (${c.segment}) — déprogrammable dans Marketing`);
}

/* ── 2. Mémoriser ────────────────────────────────────────────────── */

async function memoriser(d: DepsAgent, signaux: Signal[]) {
  const quand = d.maintenant.toISOString();
  const ouverts = await d.mcp.from('agent_signaux').select('cle, vu_premiere').is('resolu_le', null).limit(1000);
  const avant = new Map<string, string>(((ouverts.error ? [] : ouverts.data) || []).map((x: any) => [x.cle, x.vu_premiere]));
  const vus = new Set(signaux.map(s => s.cle));
  const nouveaux = signaux.filter(s => !avant.has(s.cle));
  if (signaux.length) {
    // Un signal résolu qui revient repart de zéro (resolu_le remis à NULL, vu_premiere = maintenant).
    await d.mcp.from('agent_signaux').upsert(signaux.map(s => ({
      cle: s.cle.slice(0, 200), type: s.type.slice(0, 40), gravite: s.gravite, libelle: s.libelle, source: s.source,
      vu_premiere: avant.get(s.cle) ?? quand, vu_derniere: quand, resolu_le: null,
    })), { onConflict: 'cle' });
  }
  const resolus = Array.from(avant.keys()).filter(k => !vus.has(k));
  if (resolus.length) await d.mcp.from('agent_signaux').update({ resolu_le: quand }).in('cle', resolus.slice(0, 500)).is('resolu_le', null);
  return { nouveaux, resolus, depuis: avant };
}

/* ── 3. Agir (dans les autorisations) ────────────────────────────── */

/**
 * Point de départ du délai promis (contre-audit Supply) : la commande, ou pour une précommande la date
 * d'expédition annoncée la plus tardive de ses lignes. Précommande sans date : null (jamais « en retard »).
 */
export function departRetard(o: { created_at: string; lines?: unknown }): string | null {
  const lignes = Array.isArray(o.lines) ? (o.lines as any[]) : [];
  const pre = lignes.filter(l => l && l.preorder === true);
  if (!pre.length) return o.created_at;
  const dates = pre.map(l => String(l.preorder_ship_date || '')).filter(x => /^\d{4}-\d{2}-\d{2}/.test(x)).map(x => x.slice(0, 10));
  if (dates.length < pre.length) return null;
  return dates.sort().slice(-1)[0] + 'T12:00:00Z';
}

async function initiativesRetard(d: DepsAgent, reglages: Record<string, unknown>, politiques: Politique[]): Promise<Rapport['initiatives']> {
  const res: Rapport['initiatives'] = { autorisees: false, prevues: [], executees: [], en_attente: [], echecs: [] };
  const couvrantes = politiques.filter(p => p.categories.length === 0 || p.categories.includes('retard'));
  if (!couvrantes.length) return { ...res, raison: 'Aucune autorisation permanente « Agent serveur » pour les e-mails de retard.' };
  res.autorisees = true;
  // Règle de retard (contre-audit Supply) : jours OUVRÉS (fériés français compris), 2 par défaut, comme la promesse du site.
  const ouvres = Math.min(10, Math.max(1, Math.trunc(Number(reglages['agent.retard_jours_ouvres'])) || 2));
  const max = Math.min(25, Math.max(1, Math.trunc(Number(reglages['agent.envois_max_cycle'])) || 10));
  // Fenêtre large lue en une fois, puis TOUS les filtres avant la limite : une commande écartée ou déjà prévenue ne prend jamais une place (file affamée).
  const r = await d.db.from('orders').select('id, order_number, status, lang, created_at, lines, backorder_at, delivery_mode, tracking_number, mondial_relay_tracking, mondial_relay_label_url, logspher_tracking, logspher_label_url, logspher_shipment_id')
    .in('status', ['paid', 'confirmed', 'preparing']).eq('is_test', false)
    .lt('created_at', new Date(d.maintenant.getTime() - 2 * JOUR).toISOString())
    .gte('created_at', new Date(d.maintenant.getTime() - 30 * JOUR).toISOString())
    .order('created_at').limit(300);
  if (r.error) return { ...res, raison: 'Commandes illisibles : ' + String(r.error.message).slice(0, 120) };
  const candidates = ((r.data || []) as any[]).filter(o =>
    o.delivery_mode !== 'pickup'                                     // caisse et retrait à l'atelier : pas d'expédition promise
    && !o.backorder_at                                               // reliquat : circuit propre (rupture, remplacement)
    && !o.tracking_number && !o.mondial_relay_tracking && !o.mondial_relay_label_url   // déjà étiquetée : en route
    && !o.logspher_tracking && !o.logspher_label_url && o.logspher_shipment_id == null
    && ((depart) => depart !== null && enRetard(depart, d.maintenant, ouvres))(departRetard(o)));   // précommande : depuis la date d'expédition annoncée
  const ids = candidates.map(o => o.id);
  // Remplacement en attente du client : la commande attend SA réponse, ce n'est pas un retard de la boutique.
  const choix = ids.length ? await d.db.from('order_line_choices').select('order_id').in('order_id', ids).in('status', ['pending', 'sent']).limit(1000) : { data: [], error: null };
  if (choix.error) return { ...res, raison: 'Remplacements illisibles : ' + String(choix.error.message).slice(0, 120) };
  const enAttenteClient = new Set(((choix.data || []) as any[]).map(x => x.order_id));
  // Déjà prévenue (e-mail de retard préparé, envoyé ou en attente) : jamais deux fois.
  const deja = ids.length ? await d.mcp.from('actions').select('params, statut').eq('type', 'client.email_operationnel').gte('cree_le', new Date(d.maintenant.getTime() - 31 * JOUR).toISOString()).limit(2000) : { data: [], error: null };
  if (deja.error) return { ...res, raison: 'Journal des actions illisible : ' + String(deja.error.message).slice(0, 120) };
  const prevenues = new Set(((deja.data || []) as any[]).filter(a => a.params?.categorie === 'retard' && a.statut !== 'annulee' && a.statut !== 'expiree').map(a => a.params?.order_id));
  const cibles = candidates.filter(o => !enAttenteClient.has(o.id) && !prevenues.has(o.id)).slice(0, max);
  if (d.simulation || reglages['execution.active'] !== true) {
    res.prevues = cibles.map(o => o.order_number);
    if (!d.simulation) res.raison = 'Exécution des actions coupée (réglage execution.active) : rien n’a été préparé.';
    return res;
  }
  let acteur: Acteur | null = null;
  for (const p of couvrantes) { acteur = await acteurDe(d, p.user_id, 3); if (acteur) break; }
  if (!acteur) return { ...res, raison: 'La personne qui a donné l’autorisation n’a plus de profil actif de niveau 3.' };
  for (const o of cibles) {
    const t = emailRetard(o.order_number, o.lang);
    const x = await outil(d, acteur, reglages, 'client_preparer_email', { commande: o.order_number, categorie: 'retard', objet: t.objet, texte: t.texte });
    if (!x.ok) { res.echecs.push(`${o.order_number} : ${x.erreur}`); continue; }
    const v = x.donnees as any;
    if (v?.deja_preparee) continue;                                 // déjà prévenu : jamais deux fois le même e-mail
    if (v?.statut === 'executee') res.executees.push(o.order_number);
    else if (v?.statut === 'en_attente') res.en_attente.push(o.order_number);
    else res.echecs.push(`${o.order_number} : ${v?.politique?.erreur || v?.statut || 'inconnu'}`);
  }
  return res;
}

/* ── 4. Rendre compte ────────────────────────────────────────────── */

const ou = (source: string) => source.startsWith('growth') ? 'Back-office → Croissance' : source.startsWith('supply') ? 'Back-office → Supply' : source.includes('inbox') ? 'Back-office → Boîte mail' : source.includes('order') ? 'Back-office → Commandes' : 'Back-office';

async function construireRapport(d: DepsAgent, signaux: Signal[], memo: Awaited<ReturnType<typeof memoriser>>, initiatives: Rapport['initiatives'], echecs: string[], a_venir: string[] = []): Promise<Rapport> {
  const depuis = new Date(d.maintenant.getTime() - JOUR).toISOString();
  const growth = d.db.schema('growth');
  const [mcpExec, mcpAttente, gExec, gResultats] = await Promise.all([
    // Jamais les params : le rapport est lu par des assistants sans finance (outil agent_rapports).
    d.mcp.from('actions').select('type, resume, statut, canal, execute_le, erreur').in('statut', ['executee', 'echec']).gte('execute_le', depuis).order('execute_le').limit(60),
    d.mcp.from('actions').select('type, resume, cree_le').eq('statut', 'en_attente').gt('expire_le', d.maintenant.toISOString()).limit(30),
    growth.from('actions').select('engine, action_type, title, status, simulated, executed_at').eq('boutique_id', 'sc').gte('executed_at', depuis).order('executed_at').limit(40),
    growth.from('actions').select('engine, title, decision, actual_result, contribution_status, decided_at').eq('boutique_id', 'sc').gte('decided_at', depuis).limit(20),
  ]);
  const sourcesKo = [...echecs];
  if (mcpExec.error) sourcesKo.push('mcp.actions');
  if (gExec.error) sourcesKo.push('growth.actions');
  const canal: Record<string, string> = { politique: 'agent, sous autorisation', back_office: 'confirmée au back-office', conversation: 'confirmée en conversation' };
  // L'agent n'a jamais la finance : ses textes passent par le filtre d'un lecteur sans finance (contre-audit Supply I1),
  // quelle que soit la portée de qui a préparé l'action. Masquer avant de couper : un montant coupé en deux échapperait au filtre.
  // Même vue qu'un assistant sans finance (vueLecteur) : type financier = titre seul, ni valeurs ni texte d'erreur
  // (contre-audit Conversion du point 3 : les valeurs JSON sans devise échappaient au seul masque des montants).
  const vue = (a: any) => vueLecteur({ domaines: new Set<string>() }, { type: String(a.type ?? ''), resume: String(a.resume ?? ''), consequences: [], resultat: null, erreur: a.erreur ? String(a.erreur) : null });
  const quoiAction = (a: any) => (vue(a).resume ?? '').slice(0, 200);
  const actions_executees: Rapport['actions_executees'] = [
    ...((mcpExec.data || []) as any[]).map(a => ({ quand: a.execute_le, quoi: quoiAction(a), par: canal[a.canal] || 'MCP', statut: a.statut === 'executee' ? 'exécutée' : 'échec', detail: a.erreur ? (vue(a).erreur ?? '').slice(0, 160) : null })),
    ...((gExec.data || []) as any[]).map(a => ({ quand: a.executed_at, quoi: `${a.engine} : ${String(a.title).slice(0, 180)}`, par: a.simulated ? 'Growth (simulation)' : 'Growth', statut: String(a.status) })),
  ];
  const resultats: Rapport['resultats'] = [
    ...memo.resolus.slice(0, 15).map(k => ({ quoi: 'Signal résolu', detail: k.replace(/^[a-z_]+:/, '').slice(0, 160) })),
    ...((gResultats.data || []) as any[]).map(a => ({ quoi: `${a.engine} : ${String(a.title).slice(0, 120)}`, detail: `décision « ${a.decision} »${a.actual_result ? ` — ${String(a.actual_result).slice(0, 120)}` : ''}${a.contribution_status ? ` (contribution ${a.contribution_status})` : ''}` })),
  ];
  if (initiatives.executees.length) resultats.unshift({ quoi: 'Clients prévenus d’un retard', detail: initiatives.executees.join(', ') });
  const nouveaux = new Set(memo.nouveaux.map(s => s.cle));
  const anomalies = signaux.filter(s => s.gravite <= 1 || nouveaux.has(s.cle)).sort((a, b) => a.gravite - b.gravite).slice(0, 20)
    .map(s => ({ gravite: s.gravite, libelle: s.libelle, depuis: memo.depuis.get(s.cle) ?? s.depuis ?? null, nouveau: nouveaux.has(s.cle) }));
  const decisions: Rapport['decisions'] = [
    ...((mcpAttente.data || []) as any[]).map(a => ({ quoi: quoiAction(a), ou: 'Paramètres → Assistants IA / MCP → Actions à confirmer' })),
    ...signaux.filter(s => s.type === 'action_a_valider' || s.type === 'remplacements_ouverts').slice(0, 15).map(s => ({ quoi: s.libelle, ou: ou(s.source) })),
  ];
  if (initiatives.en_attente.length) decisions.push({ quoi: `E-mails de retard en attente (plafond de l’autorisation atteint) : ${initiatives.en_attente.join(', ')}`, ou: 'Paramètres → Assistants IA / MCP' });
  // Priorités : les plus graves d'abord, puis les plus anciennes (un problème qui dure passe devant).
  const priorites = [...signaux].sort((a, b) => a.gravite - b.gravite || String(memo.depuis.get(a.cle) ?? a.depuis ?? '').localeCompare(String(memo.depuis.get(b.cle) ?? b.depuis ?? '')))
    .slice(0, 5).map(s => ({ gravite: s.gravite, libelle: s.libelle, depuis: memo.depuis.get(s.cle) ?? s.depuis ?? null }));
  return {
    jour: jourParis(d.maintenant), mode: d.simulation ? 'simulation' : 'reel', genere_le: d.maintenant.toISOString(),
    actions_executees, resultats, anomalies, decisions, priorites, initiatives, a_venir, sources_en_echec: sourcesKo,
  };
}

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const GRAVITE = ['critique', 'haute', 'moyenne', 'basse', 'info'];

export function rapportHtml(r: Rapport): string {
  const section = (titre: string, lignes: string[], vide: string) =>
    `<h3 style="font:600 15px Arial,sans-serif;color:#1C2028;margin:18px 0 6px">${esc(titre)}</h3>` +
    (lignes.length ? `<ul style="font:14px/1.5 Arial,sans-serif;color:#1C2028;margin:0;padding-left:18px">${lignes.map(l => `<li>${l}</li>`).join('')}</ul>` : `<p style="font:14px Arial,sans-serif;color:#6B7280;margin:0">${esc(vide)}</p>`);
  const date = (s: string | null | undefined) => (s ? esc(String(s).slice(0, 16).replace('T', ' ')) : '');
  return [
    `<p style="font:14px Arial,sans-serif;color:#1C2028">Rapport de l’agent opérationnel — ${esc(r.jour)}${r.mode === 'simulation' ? ' <b>(simulation : rien n’a été exécuté par l’agent)</b>' : ''}.</p>`,
    section('Actions exécutées (24 h)', r.actions_executees.map(a => `${date(a.quand)} — ${esc(a.quoi)} <i>(${esc(a.par)}, ${esc(a.statut)})</i>${a.detail ? ` — ${esc(a.detail)}` : ''}`), 'Aucune.'),
    section('Résultats', r.resultats.map(x => `${esc(x.quoi)} : ${esc(x.detail)}`), 'Rien de nouveau à mesurer.'),
    section('Anomalies', r.anomalies.map(a => `[${GRAVITE[a.gravite] || a.gravite}] ${esc(a.libelle)}${a.nouveau ? ' <b>(nouveau)</b>' : a.depuis ? ` — depuis ${date(a.depuis)}` : ''}`), 'Aucune anomalie.'),
    section('Décisions qui vous attendent', r.decisions.map(x => `${esc(x.quoi)} — <i>${esc(x.ou)}</i>`), 'Aucune.'),
    section('Prochaines priorités', r.priorites.map(p => `[${GRAVITE[p.gravite] || p.gravite}] ${esc(p.libelle)}`), 'Rien d’urgent.'),
    (r.a_venir || []).length ? section('À venir (48 h)', r.a_venir.map(esc), '') : '',
    r.initiatives.prevues.length ? section('L’agent aurait prévenu de leur retard', [esc(r.initiatives.prevues.join(', '))], '') : '',
    r.initiatives.raison ? `<p style="font:13px Arial,sans-serif;color:#6B7280">${esc(r.initiatives.raison)}</p>` : '',
    r.sources_en_echec.length ? `<p style="font:13px Arial,sans-serif;color:#A32D2D">Sources illisibles ce matin : ${esc(r.sources_en_echec.join(', '))} — le rapport peut être incomplet.</p>` : '',
  ].join('');
}

/* ── Le cycle ────────────────────────────────────────────────────── */

export async function cycleAgent(d: DepsAgent): Promise<BilanAgent> {
  const reglages = await d.magasin.reglages();
  if (reglages['arret_urgence'] === true) return { statut: 'ignoré', message: 'Arrêt d’urgence MCP actif : l’agent ne fait rien.' };
  const politiques = await politiquesServeur(d);
  const obs = await observateur(d, politiques);
  if (!obs) return { statut: 'ignoré', message: 'Aucun profil MCP actif rattaché à un compte admin : rien à observer.' };

  const echecs: string[] = [];
  const prio = await outil(d, obs, reglages, 'direction_priorites', { limite: 30 });
  if (!prio.ok) echecs.push('direction_priorites : ' + prio.erreur);
  const msgs = await outil(d, obs, reglages, 'service_client_messages', { jours: 7, sans_reponse: true, limite: 25 });
  if (!msgs.ok) echecs.push('service_client_messages : ' + msgs.erreur);
  const dossiers = await outil(d, obs, reglages, 'memoire_lire', { nature: 'dossier', limite: 50 });
  if (!dossiers.ok) echecs.push('memoire_lire : ' + dossiers.erreur);
  const signaux = [
    ...signauxDePriorites(prio.ok ? (prio.donnees as any)?.signaux : []),
    ...signauxDeMessages(msgs.ok ? (msgs.donnees as any[]) : [], d.maintenant),
    ...signauxDeMemoire(dossiers.ok ? (dossiers.donnees as any[]) : []),
  ];
  // Clés uniques (deux alertes au même libellé = un signal).
  const uniques = Array.from(new Map(signaux.map(s => [s.cle, s])).values());

  const memo = await memoriser(d, uniques);
  const initiatives = await initiativesRetard(d, reglages, politiques);
  const rapport = await construireRapport(d, uniques, memo, initiatives, echecs, await campagnesAVenir(d, obs, reglages));

  // Un rapport par jour ; une fois envoyé, il n'est plus réécrit (les passages de 6 h 30 et 7 h 30 ne le renvoient pas).
  const existant = await d.mcp.from('agent_rapports').select('jour, envoye_le').eq('jour', rapport.jour).maybeSingle();
  if (existant.data?.envoye_le) return { statut: 'ok', message: 'Rapport du jour déjà envoyé.', rapport, compteurs: { signaux: uniques.length } };
  await d.mcp.from('agent_rapports').upsert({ jour: rapport.jour, mode: rapport.mode, contenu: rapport, cree_le: d.maintenant.toISOString() }, { onConflict: 'jour' });

  let envoyes = 0;
  if (!d.simulation && reglages['agent.rapport_email'] !== false && d.administrateurs.length) {
    const objet = `Rapport de l’agent — ${rapport.jour} : ${rapport.actions_executees.length} action(s), ${rapport.decisions.length} décision(s) en attente`;
    try {
      await d.envoyerRapport(d.administrateurs.slice(0, 10), objet, rapportHtml(rapport));
      envoyes = Math.min(10, d.administrateurs.length);
      await d.mcp.from('agent_rapports').update({ envoye_le: new Date().toISOString(), destinataires: envoyes }).eq('jour', rapport.jour);
    } catch (e: any) { echecs.push('envoi du rapport : ' + String(e?.message || e).slice(0, 120)); }
  }
  const compteurs = { signaux: uniques.length, nouveaux: memo.nouveaux.length, resolus: memo.resolus.length, emails_retard: initiatives.executees.length, en_attente: initiatives.en_attente.length, rapport_envoye: envoyes };
  return {
    statut: echecs.length ? 'partiel' : 'ok',
    message: `${uniques.length} signaux (${memo.nouveaux.length} nouveaux, ${memo.resolus.length} résolus), ${initiatives.executees.length} e-mail(s) de retard${d.simulation ? ' (simulation)' : ''}${echecs.length ? ' — ' + echecs.join(' ; ') : ''}`.slice(0, 500),
    rapport, compteurs,
  };
}
