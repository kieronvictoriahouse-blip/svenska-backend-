import { createHash } from 'crypto';
import { GET as routeEmailConfig, POST as routeEmail } from '@/app/api/email/route';
import { POST as routeMarketingPost, PUT as routeMarketingPut } from '@/app/api/marketing/route';
import { destinataires } from '@/lib/campagne-envoi';
import { chargerSourcesRentabilite } from '@/lib/conversion/garde-fou-sources';
import { evaluerRentabilite, type SourcesRentabilite } from '@/lib/conversion/garde-fou-rentabilite';
import { tariferLigneDevis } from '@/lib/conversion/devis';
import { declarerTypeAction, preparerAction } from '../actions';
import { S } from '../schema';
import type { ContexteOutil, Outil } from '../types';
import { ErreurOutil } from '../types';
import { jourParis, lu, UUID_RE, voirFinance } from './communs';

/* ═══════════════════════════════════════════════════════════════════
   Lot 4 — Campagnes e-mail et codes promo (canal COMMERCIAL)

   Tout passe par l'existant, sans règle métier recopiée :
   · destinataires : lib/campagne-envoi (abonnés newsletter ou clients
     ayant payé, moins toute opposition) ; l'assistant n'en voit que le
     NOMBRE, jamais une adresse ;
   · envoi réel : uniquement par le cron des campagnes programmées
     (/api/cron/campagnes), qui ajoute la désinscription en un clic et
     ne renvoie jamais à qui l'a déjà reçue ;
   · codes promo : route /api/marketing (mêmes contrôles que l'écran),
     après le garde-fou de rentabilité Conversion, rejoué sur les
     commandes payées récentes ; refus par défaut.

   Aucun de ces types n'est délégable (D2) : chaque campagne et chaque
   code se confirment. Programmer une campagne et créer un code ne se
   confirment QUE depuis le back-office ; un brouillon, un test (envoyé
   à l'adresse de la boutique seulement) et une déprogrammation peuvent
   l'être dans la conversation si le titulaire l'autorise.
   ═══════════════════════════════════════════════════════════════════ */

export const SEGMENTS = ['newsletter', 'new_customers', 'clients'] as const;
const LIBELLE_SEGMENT: Record<string, string> = {
  newsletter: 'abonnés à la newsletter', all: 'abonnés à la newsletter',
  new_customers: 'abonnés ayant commandé ces 30 derniers jours', clients: 'clients ayant déjà payé une commande (sans inscription newsletter)',
};
const ECART_HEURES_DEFAUT = 72;
const DELAI_MIN_HEURES = 2;
const HORIZON_JOURS = 30;

/** Points d'injection (tests) : les fonctions métier réelles, jamais réécrites ici. */
export const dependances = {
  destinataires: (segment: string): Promise<string[]> => destinataires(segment),
  sourcesRentabilite: (maintenant: Date): Promise<SourcesRentabilite> => chargerSourcesRentabilite('sc', maintenant),
};

// Comptes d'éligibles gardés 10 minutes par instance : chaque lecture parcourt contacts et commandes.
const cacheEligibles = new Map<string, { le: number; n: number }>();
export async function compterEligibles(segment: string, maintenant: Date): Promise<number> {
  const c = cacheEligibles.get(segment);
  if (c && maintenant.getTime() - c.le < 600_000) return c.n;
  const n = (await dependances.destinataires(segment)).length;
  cacheEligibles.set(segment, { le: maintenant.getTime(), n });
  return n;
}
export const viderCacheEligibles = () => cacheEligibles.clear();

function hoteBoutique(): string[] {
  const h: string[] = [];
  for (const u of [process.env.NEXT_PUBLIC_FRONT_URL, process.env.NEXT_PUBLIC_SITE_URL]) {
    try { if (u) h.push(new URL(u).hostname.replace(/^www\./, '')); } catch { /* ignoré */ }
  }
  return h;
}

/** Contenu d'une campagne écrit par un assistant : texte brut, liens vers la boutique seulement. */
export function controleCampagne(textes: string[]): string | null {
  const tout = textes.join('\n');
  if (/<\s*\/?\s*[a-z!]/i.test(tout)) return 'Texte brut seulement : pas de HTML (la mise en page est ajoutée).';
  if (/[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i.test(tout)) return 'Pas d’adresse e-mail dans une campagne : le pied de page de la boutique est ajouté.';
  if (/(?:\+|00)\d[\d\s.-]{8,}\d/.test(tout)) return 'Pas de numéro de téléphone dans une campagne.';
  const permis = hoteBoutique();
  for (const lien of tout.match(/\bhttps?:\/\/[^\s<>"')]+/gi) || []) {
    let h = '';
    try { h = new URL(lien).hostname.replace(/^www\./, ''); } catch { return 'Lien illisible.'; }
    if (!permis.some(p => h === p || h.endsWith('.' + p))) return `Lien vers ${h.slice(0, 60)} refusé : une campagne ne renvoie que vers la boutique.`;
  }
  return null;
}

const echapper = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Mise en page simple et autonome (styles en ligne), comme l'éditeur l'enregistre : { html, design }. */
export function htmlCampagne(p: { titre: string; texte: string; bouton_libelle?: string | null; bouton_lien?: string | null }): string {
  const par = p.texte.trim().split(/\n{2,}/).map(x =>
    `<p style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1C2028;margin:0 0 14px">${echapper(x).replace(/\n/g, '<br>')}</p>`).join('');
  const bouton = p.bouton_lien && p.bouton_libelle
    ? `<p style="text-align:center;margin:24px 0"><a href="${echapper(p.bouton_lien)}" style="display:inline-block;background:#1C2028;color:#ffffff;text-decoration:none;font-family:Arial,Helvetica,sans-serif;font-size:15px;padding:12px 24px;border-radius:6px">${echapper(p.bouton_libelle)}</a></p>` : '';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>`
    + `<body style="margin:0;padding:0;background:#F6F4EF"><div style="max-width:600px;margin:0 auto;padding:32px 24px;background:#ffffff">`
    + `<h1 style="font-family:Georgia,serif;font-size:24px;color:#1C2028;margin:0 0 20px">${echapper(p.titre)}</h1>${par}${bouton}</div></body></html>`;
}

export const empreinteContenu = (objet: string, html: string) => createHash('sha256').update(`${objet}\n${html}`).digest('hex').slice(0, 32);

function contenuHtml(content: unknown): string {
  const brut = String(content || '');
  try { const j = JSON.parse(brut); if (j && typeof j.html === 'string') return j.html; } catch { /* brut */ }
  return brut;
}

async function lireCampagne(db: any, id: string): Promise<any> {
  if (!UUID_RE.test(id)) throw new ErreurOutil('Identifiant de campagne invalide');
  const r = await db.from('marketing_campaigns').select('id, name, type, status, subject, content, target_segment, scheduled_at, started_at, ended_at, updated_at, sent_count').eq('id', id).maybeSingle();
  const c = lu(r, 'campagne') as any;
  if (!c) throw new ErreurOutil('Campagne introuvable', 'introuvable');
  return c;
}

/** Une autre campagne envoyée ou prévue à moins de `heures` de la date voulue (plafond de sollicitation au niveau campagne). */
async function campagneVoisine(db: any, id: string, quand: Date, heures: number): Promise<any | null> {
  const r = await db.from('marketing_campaigns').select('id, name, status, scheduled_at, started_at, ended_at').in('status', ['scheduled', 'sending', 'paused', 'completed']).order('created_at', { ascending: false }).limit(50);
  const rows = (lu(r, 'campagnes') as any[]) || [];
  const fen = heures * 3_600_000;
  for (const c of rows) {
    if (c.id === id) continue;
    for (const d of [c.scheduled_at, c.started_at, c.ended_at]) {
      const t = d ? Date.parse(d) : NaN;
      if (Number.isFinite(t) && Math.abs(t - quand.getTime()) < fen) return c;
    }
  }
  return null;
}

/** Un test réussi de CE contenu (même objet, même HTML) par l'outil de test : condition pour programmer. */
async function testReussi(db: any, campagneId: string, empreinte: string): Promise<boolean> {
  const r = await db.schema('mcp').from('actions').select('resultat').eq('type', 'marketing.campagne_test').eq('statut', 'executee').order('cree_le', { ascending: false }).limit(50);
  if (r.error) return false;
  return ((r.data || []) as any[]).some(a => a?.resultat?.campagne_id === campagneId && a?.resultat?.empreinte === empreinte);
}

// ─── Types d'action ─────────────────────────────────────────────────────

declarerTypeAction({
  type: 'marketing.campagne_brouillon',
  niveau: 3,
  titre: 'Créer un brouillon de campagne e-mail',
  conversationPossible: true,
  // Point 2 : crée un brouillon, rien n'est envoyé.
  validite: 'longue',
  async executeur({ pont, action }) {
    const p = action.params as { nom: string; objet: string; segment: string; html: string };
    const r = await pont.appeler(routeMarketingPost, { methode: 'POST', chemin: '/api/marketing', corps: { name: p.nom, type: 'email', status: 'draft', subject: p.objet, target_segment: p.segment, content: JSON.stringify({ html: p.html, design: null }) } });
    if (r.statut >= 400 || !r.json?.campaign?.id) throw new Error(String(r.json?.error || `création refusée (${r.statut})`).slice(0, 300));
    return { campagne_id: r.json.campaign.id, statut: 'draft' };
  },
});

declarerTypeAction({
  type: 'marketing.campagne_test',
  niveau: 3,
  titre: 'Envoyer un test de campagne à l’adresse de la boutique',
  conversationPossible: true,
  async executeur({ pont, action, db }) {
    const p = action.params as { campagne_id: string; empreinte: string };
    const c = await lireCampagne(db, p.campagne_id);
    const html = contenuHtml(c.content);
    if (empreinteContenu(c.subject || c.name, html) !== p.empreinte) throw new Error('la campagne a changé depuis la préparation du test');
    // Destinataire : l'adresse d'expédition de la boutique, que la route accepte seule pour un test.
    const cfg = await pont.appeler(routeEmailConfig, { chemin: '/api/email' });
    const m = String(cfg.json?.from || '').match(/<([^>]+)>/);
    const to = String(m ? m[1] : cfg.json?.from || '').trim().toLowerCase();
    if (!to.includes('@')) throw new Error('adresse d’expédition de la boutique non configurée');
    const r = await pont.appeler(routeEmail, { methode: 'POST', chemin: '/api/email', corps: { type: 'test_campaign', to, html, subject: c.subject || c.name } });
    if (r.statut >= 400 || r.json?.success !== true) throw new Error(String(r.json?.error || `test refusé (${r.statut})`).slice(0, 300));
    return { campagne_id: c.id, empreinte: p.empreinte, envoye_a: 'adresse de la boutique' };
  },
});

declarerTypeAction({
  type: 'marketing.campagne_programmer',
  niveau: 3,
  titre: 'Programmer l’envoi d’une campagne e-mail',
  conversationPossible: false,
  // Point 2 : revalidé à la confirmation (statut + updated_at, contenu testé, date > 30 min, écart entre campagnes) ;
  // confirmation au back-office seulement, déprogrammable tant que l'envoi n'a pas commencé.
  validite: 'longue',
  async executeur({ pont, action, db }) {
    const p = action.params as { campagne_id: string; envoi_le: string; empreinte: string; ecart_heures: number };
    const c = await lireCampagne(db, p.campagne_id);
    if (`${c.status}|${c.updated_at}` !== action.version_objet) throw new Error('la campagne a changé depuis la préparation');
    if (c.status !== 'draft') throw new Error(`campagne au statut ${c.status} : seul un brouillon se programme`);
    if (empreinteContenu(c.subject || c.name, contenuHtml(c.content)) !== p.empreinte) throw new Error('contenu modifié depuis le test');
    const quand = new Date(p.envoi_le);
    if (!(quand.getTime() > Date.now() + 30 * 60_000)) throw new Error('date d’envoi trop proche ou passée : préparer à nouveau');
    const voisine = await campagneVoisine(db, c.id, quand, p.ecart_heures);
    if (voisine) throw new Error(`une autre campagne (${String(voisine.name).slice(0, 60)}) est à moins de ${p.ecart_heures} h`);
    const r = await pont.appeler(routeMarketingPut, { methode: 'PUT', chemin: '/api/marketing', query: { id: c.id }, corps: { status: 'scheduled', scheduled_at: quand.toISOString() } });
    if (r.statut >= 400 || r.json?.campaign?.status !== 'scheduled') throw new Error(String(r.json?.error || `programmation refusée (${r.statut})`).slice(0, 300));
    return { campagne_id: c.id, statut: 'scheduled', envoi_le: quand.toISOString() };
  },
});

declarerTypeAction({
  type: 'marketing.campagne_deprogrammer',
  niveau: 3,
  titre: 'Annuler la programmation d’une campagne (retour en brouillon)',
  conversationPossible: true,
  async executeur({ pont, action, db }) {
    const p = action.params as { campagne_id: string };
    const c = await lireCampagne(db, p.campagne_id);
    if (c.status !== 'scheduled' || c.started_at) throw new Error(`campagne au statut ${c.status}${c.started_at ? ', envoi commencé' : ''} : plus déprogrammable`);
    const r = await pont.appeler(routeMarketingPut, { methode: 'PUT', chemin: '/api/marketing', query: { id: c.id }, corps: { status: 'draft', scheduled_at: null } });
    if (r.statut >= 400 || r.json?.campaign?.status !== 'draft') throw new Error(String(r.json?.error || `refusé (${r.statut})`).slice(0, 300));
    return { campagne_id: c.id, statut: 'draft' };
  },
});

declarerTypeAction({
  type: 'marketing.code_promo',
  niveau: 3,
  titre: 'Créer un code promo (jugé par le garde-fou de rentabilité)',
  conversationPossible: false,
  async executeur({ pont, action, db }) {
    const p = action.params as CodePromo;
    // Le garde-fou est rejoué à la confirmation : coûts et plancher ont pu changer.
    const v = await jugerCode(db, p, new Date());
    if (!v.accepte) throw new Error('garde-fou de rentabilité : refusé à la confirmation (préparer à nouveau pour le détail)');
    const r = await pont.appeler(routeMarketingPost, { methode: 'POST', chemin: '/api/marketing', query: { tab: 'promo' }, corps: {
      code: p.code, type: p.type, value: p.type === 'free_shipping' ? 0 : p.valeur, min_order: p.minimum_eur, max_uses: p.utilisations_max,
      valid_from: p.du, valid_until: p.au, single_use_per_customer: p.une_fois_par_client, is_active: true,
    } });
    if (r.statut >= 400 || !r.json?.code?.id) throw new Error(String(r.json?.error || `création refusée (${r.statut})`).slice(0, 300));
    return { code: p.code, id: r.json.code.id, garde_fou: { accepte: true } };
  },
});

// ─── Garde-fou de rentabilité d'un code ────────────────────────────────

export type CodePromo = {
  code: string; type: 'percent' | 'fixed' | 'free_shipping'; valeur: number; minimum_eur: number;
  utilisations_max: number | null; du: string; au: string; une_fois_par_client: boolean;
};
type VerdictCode = { accepte: boolean; raison: string; compte: { simulees: number; au_dessus: number; sous_plancher: number; couts_manquants: number; ecartees_hors_vente: number; ecartees_non_tarifables: number } };

/* Seuils du garde-fou (contre-audit Supply, repris par Conversion) : 90 jours,
   30 commandes jugées au moins, 80 % des commandes concernées jugeables,
   tolérance sous le plancher 0 par défaut. Aucun élargissement automatique. */
const MIN_JUGEES = 30;
const PART_JUGEES_MIN = 0.8;
const TOLERANCE_SOUS_PLANCHER = 0;

type LigneOffre = { productId: string; quantite: number; prixUnitaireMinor: number };
/** Transforme une commande passée en commande « avec l'offre » ; null = commande non concernée. */
export type AppliquerOffre = (c: { lignes: LigneOffre[]; portMinor: number; sousTotalMinor: number; mode: string }) => { lignes: LigneOffre[]; portMinor: number } | null;

/** Rejoue le code sur les commandes web payées des 90 derniers jours éligibles (minimum atteint), avec le garde-fou Conversion. */
export async function jugerCode(db: any, p: CodePromo, maintenant: Date): Promise<VerdictCode> {
  const minCentimes = Math.round(p.minimum_eur * 100);
  return rejouerOffre(db, maintenant, ({ lignes, portMinor, sousTotalMinor, mode }) => {
    if (sousTotalMinor < minCentimes) return null;
    if (p.type === 'free_shipping' && mode === 'pickup') return null;   // retrait : pas de port à offrir
    let port = portMinor, facteur = 1;
    if (p.type === 'percent') facteur = 1 - p.valeur / 100;
    else if (p.type === 'fixed') facteur = Math.max(0, sousTotalMinor - Math.round(p.valeur * 100)) / sousTotalMinor;
    else port = 0;
    return { lignes: lignes.map(l => ({ ...l, prixUnitaireMinor: Math.floor(l.prixUnitaireMinor * facteur) })), portMinor: port };
  });
}

/** Mode de livraison au coût q90 des modes connus : une commande au mode inconnu est rejouée au coût prudent. */
export function modeQ90(s: SourcesRentabilite): string | null {
  const modes = Object.entries((s as any).transport || {}).filter(([, v]: any) => Number.isFinite(Number(v?.minor))).sort((a: any, b: any) => Number(a[1].minor) - Number(b[1].minor));
  if (!modes.length) return null;
  return modes[Math.min(modes.length - 1, Math.ceil(0.9 * modes.length) - 1)][0];
}

/**
 * Garde-fou de rentabilité Conversion rejoué sur les commandes web payées
 * des 90 derniers jours (200 au plus) que l'offre concerne, AUX PRIX
 * D'AUJOURD'HUI (tarif de ligne du checkout : variante, remise produit ou
 * catégorie). Commande contenant un produit retiré de la vente : écartée.
 * Refus par défaut : plancher non fixé, taxe inconnue, moins de 30
 * commandes jugées, moins de 80 % jugeables, une seule sous le plancher.
 */
export async function rejouerOffre(db: any, maintenant: Date, appliquer: AppliquerOffre): Promise<VerdictCode> {
  const compte = { simulees: 0, au_dessus: 0, sous_plancher: 0, couts_manquants: 0, ecartees_hors_vente: 0, ecartees_non_tarifables: 0 };
  const non = (raison: string): VerdictCode => ({ accepte: false, raison, compte });
  const depuis = new Date(maintenant.getTime() - 90 * 86_400_000).toISOString().slice(0, 10);
  const r = await db.schema('growth').from('v_paid_orders').select('id, lines, shipping, currency, canal').gte('jour', depuis).order('jour', { ascending: false }).limit(200);
  if (r.error) return non('commandes payées illisibles');
  const web = ((r.data || []) as any[]).filter(o => o.canal !== 'caisse' && (o.currency || 'EUR') === 'EUR');
  const modes = new Map<string, string>();
  for (let i = 0; i < web.length; i += 100) {
    const m = await db.from('orders').select('id, delivery_mode').in('id', web.slice(i, i + 100).map(o => o.id));
    if (m.error) return non('modes de livraison illisibles');
    for (const o of (m.data || []) as any[]) modes.set(String(o.id), o.delivery_mode || '');
  }
  // Prix d'aujourd'hui, lus comme le checkout : produit, variantes, remise de catégorie.
  const ids = Array.from(new Set(web.flatMap(o => (Array.isArray(o.lines) ? o.lines : []).map((l: any) => String(l?.product_id || '').toLowerCase()).filter(Boolean))));
  const produits = new Map<string, any>();
  for (let i = 0; i < ids.length; i += 200) {
    const p = await db.from('products').select('id, price, is_active, discount_type, discount_value, discount_start, discount_end, product_variants(label, price), categories(discount_type, discount_value, discount_start, discount_end)').in('id', ids.slice(i, i + 200));
    if (p.error) return non('prix actuels illisibles');
    for (const x of (p.data || []) as any[]) produits.set(String(x.id).toLowerCase(), x);
  }
  let s: SourcesRentabilite;
  try { s = await dependances.sourcesRentabilite(maintenant); } catch { return non('sources de coûts illisibles'); }
  const prudent = modeQ90(s);
  for (const o of web) {
    const brutes = (Array.isArray(o.lines) ? o.lines : []).filter((l: any) => l && typeof l.product_id === 'string' && Number(l.qty) > 0);
    if (!brutes.length) continue;
    // Ligne OFFERTE (cadeau du seuil ou de relance, prix 0 au checkout) : rejouée à 0, sans tarif ni contrôle « en vente » ;
    // son coût reste compté par S06 (poste cadeaux). Contre-audit Supply 1f1266b.
    const offerte = (l: any) => Number(l.price) === 0;
    const payantes = brutes.filter((l: any) => !offerte(l));
    if (payantes.some((l: any) => produits.get(l.product_id.toLowerCase())?.is_active !== true)) { compte.ecartees_hors_vente++; continue; }
    // Tarif de ligne du checkout (tariferLigneDevis) : variante au prix de la variante ; variante disparue → commande ENTIÈRE écartée.
    const tarifees = payantes.map((l: any) => tariferLigneDevis(produits.get(l.product_id.toLowerCase()), { id: l.product_id, quantity: Number(l.qty), variant: l.variant ? String(l.variant) : null }, 'EUR', maintenant));
    if (tarifees.some((t: unknown) => !t)) { compte.ecartees_non_tarifables++; continue; }
    const lignes: LigneOffre[] = [
      ...tarifees.map((t: any) => ({ productId: String(t.product_id).toLowerCase(), quantite: t.quantity, prixUnitaireMinor: t.unitMinor })),
      ...brutes.filter(offerte).map((l: any) => ({ productId: String(l.product_id).toLowerCase(), quantite: Number(l.qty), prixUnitaireMinor: 0 })),
    ];
    const sous = lignes.reduce((t, l) => t + l.prixUnitaireMinor * l.quantite, 0);
    if (!(sous > 0)) continue;
    // Seul un mode absent passe au q90 ; un mode renseigné sans coût reste lui-même (→ coûts manquants).
    const connu = modes.get(String(o.id)) || '';
    const mode = connu || prudent || 'inconnu';
    const offre = appliquer({ lignes, portMinor: Math.round(Number(o.shipping || 0) * 100), sousTotalMinor: sous, mode });
    if (!offre) continue;
    const total = offre.lignes.reduce((t, l) => t + l.prixUnitaireMinor * l.quantite, 0) + offre.portMinor;
    const v = evaluerRentabilite({ devise: 'EUR', mode, portMinor: offre.portMinor, totalMinor: total, lignes: offre.lignes }, s);
    compte.simulees++;
    if (v.ok) compte.au_dessus++;
    else if (v.motif === 'sous_plancher' || v.motif === 'sous_taux') compte.sous_plancher++;
    else if (v.motif === 'couts_manquants') compte.couts_manquants++;
    else return non(v.motif === 'plancher_non_fixe' ? 'plancher de contribution non fixé par le titulaire (réglage du garde-fou) : aucune offre ne peut être jugée' : `refus ${v.motif}`);
  }
  const jugees = compte.au_dessus + compte.sous_plancher;
  if (compte.simulees < MIN_JUGEES) return non(`trop peu de commandes payées concernées sur 90 jours (${compte.simulees} < ${MIN_JUGEES})`);
  if (jugees < MIN_JUGEES && jugees / compte.simulees >= PART_JUGEES_MIN) return non(`trop peu de commandes payées jugeables sur 90 jours (${jugees} < ${MIN_JUGEES})`);
  if (jugees / compte.simulees < PART_JUGEES_MIN) return non(`coûts inconnus sur trop de commandes (${jugees} jugeables sur ${compte.simulees}, moins de ${PART_JUGEES_MIN * 100} %)`);
  if (compte.sous_plancher / jugees > TOLERANCE_SOUS_PLANCHER) return non(`${compte.sous_plancher} commande(s) sur ${jugees} passeraient sous le plancher (tolérance ${TOLERANCE_SOUS_PLANCHER * 100} %)`);
  return { accepte: true, raison: 'ok', compte };
}

/** Verdict présenté sans la portée finance (L4-B) : accepté ou refusé, motif générique, aucun nombre. */
export function verdictPublic(v: VerdictCode, finance: boolean): { message: string; garde_fou: Record<string, unknown> } {
  if (finance) return { message: v.accepte ? `Garde-fou : ${v.compte.au_dessus} commandes récentes sur ${v.compte.au_dessus + v.compte.sous_plancher} jugeables resteraient au-dessus du plancher (${v.compte.couts_manquants} sans coût connu, ${v.compte.ecartees_hors_vente} écartées : produit retiré de la vente ; ${v.compte.ecartees_non_tarifables} : variante ou prix indisponible).` : 'Garde-fou de rentabilité : ' + v.raison, garde_fou: { accepte: v.accepte, ...v.compte } };
  return { message: v.accepte ? 'Garde-fou de rentabilité : accepté sur les commandes récentes (détail avec la portée finance).' : 'Garde-fou de rentabilité : refusé (détail avec la portée finance ou dans le back-office).', garde_fou: { accepte: v.accepte } };
}
// ─── Outils ────────────────────────────────────────────────────────────

const ISO_HEURE = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2})?(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})$';

export const outilsMarketing: Outil[] = [
  {
    nom: 'marketing_campagnes',
    titre: 'Campagnes e-mail : état et résultats',
    domaine: 'croissance',
    niveau: 1,
    lectureSeule: true,
    description: 'Campagnes e-mail du back-office : nom, objet, segment, statut (draft, scheduled, sending, paused, completed), date programmée, envoyés, délivrés, ouverts, clics, rebonds et taux. Sans contenu ni destinataire. Pour le nombre de personnes qu’un segment toucherait : marketing_eligibles.',
    entree: S.objet({ limite: S.entier('Nombre maximum', 1, 30, 15) }),
    async executer(ctx, a) {
      const r = await ctx.db.from('marketing_campaigns').select('id, name, type, status, subject, target_segment, scheduled_at, started_at, ended_at, sent_count, delivered_count, open_count, click_count, bounced_count, created_at')
        .eq('type', 'email').order('created_at', { ascending: false }).limit(a.limite);
      const rows = (lu(r, 'campagnes') as any[]) || [];
      const taux = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
      return {
        donnees: rows.map(c => ({
          id: c.id, nom: c.name, objet: c.subject, segment: c.target_segment, statut: c.status,
          programmee_le: c.scheduled_at, debut: c.started_at, fin: c.ended_at,
          envoyes: c.sent_count ?? 0, delivres: c.delivered_count ?? 0, ouverts: c.open_count ?? 0, clics: c.click_count ?? 0, rebonds: c.bounced_count ?? 0,
          taux_ouverture: taux(c.open_count ?? 0, c.delivered_count || c.sent_count || 0), taux_clic: taux(c.click_count ?? 0, c.open_count ?? 0),
        })),
        statut_donnees: 'reel',
        sources: ['public.marketing_campaigns (compteurs du webhook Resend)'],
        avertissements: ['Ouvertures et clics viennent des pixels et liens suivis : sous-estimés (blocage des images, confidentialité des messageries).'],
      };
    },
  },
  {
    nom: 'marketing_eligibles',
    titre: 'Nombre de destinataires légalement éligibles',
    domaine: 'croissance',
    niveau: 1,
    lectureSeule: true,
    description: 'Combien de personnes une campagne toucherait, avec la règle d’envoi réelle de la boutique : newsletter = abonnés actifs ; new_customers = abonnés ayant payé ces 30 jours ; clients = personnes ayant payé une commande (prospection de produits analogues, désinscription en un clic). Toute opposition (désinscription, plainte, échec définitif) est retirée. Renvoie un nombre, jamais une adresse.',
    entree: S.objet({ segment: S.choix('Segment', [...SEGMENTS], 'newsletter') }),
    async executer(ctx, a) {
      const n = await compterEligibles(a.segment, ctx.maintenant);
      return { donnees: { segment: a.segment, libelle: LIBELLE_SEGMENT[a.segment], eligibles: n }, statut_donnees: 'reel', sources: ['lib/campagne-envoi : destinataires()', 'public.contacts', 'public.orders', 'public.email_optouts'] };
    },
  },
  {
    nom: 'marketing_preparer_campagne',
    titre: 'Préparer un brouillon de campagne e-mail',
    domaine: 'croissance',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare la création d’un BROUILLON de campagne e-mail (rien n’est envoyé) : nom, objet, segment, titre, texte brut (paragraphes séparés par une ligne vide), bouton facultatif vers une page de la boutique. Pas de HTML, d’adresse, de téléphone ni de lien hors boutique. La mise en page et la désinscription en un clic sont ajoutées. Ensuite : marketing_preparer_test, puis marketing_preparer_programmation.',
    entree: S.objet({
      nom: S.texte('Nom interne', 80, { minLength: 3 }),
      objet: S.texte('Objet de l’e-mail', 120, { minLength: 3 }),
      segment: S.choix('Segment', [...SEGMENTS]),
      titre: S.texte('Titre affiché', 120, { minLength: 3 }),
      texte: S.texte('Texte brut', 5000, { minLength: 40 }),
      bouton_libelle: S.texte('Libellé du bouton (facultatif)', 40),
      bouton_lien: S.texte('Lien du bouton : page de la boutique (facultatif)', 300),
    }, ['nom', 'objet', 'segment', 'titre', 'texte']),
    async executer(ctx, a) {
      if (!!a.bouton_libelle !== !!a.bouton_lien) throw new ErreurOutil('Bouton : donner le libellé ET le lien, ou aucun des deux.');
      if (a.bouton_lien && !/^https:\/\//.test(a.bouton_lien)) throw new ErreurOutil('Lien du bouton : adresse https de la boutique.');
      const refus = controleCampagne([a.nom, a.objet, a.titre, a.texte, a.bouton_libelle || '', a.bouton_lien || '']);
      if (refus) throw new ErreurOutil(refus, 'refuse');
      const html = htmlCampagne({ titre: a.titre, texte: a.texte, bouton_libelle: a.bouton_libelle, bouton_lien: a.bouton_lien });
      const params = { nom: a.nom.trim(), objet: a.objet.trim(), segment: a.segment, html };
      const n = await compterEligibles(a.segment, ctx.maintenant).catch(() => null);
      const r = await preparerAction(ctx, {
        type: 'marketing.campagne_brouillon', params,
        resume: `Brouillon de campagne « ${params.nom} » (${LIBELLE_SEGMENT[a.segment]}) : ${params.objet}`.slice(0, 1000),
        consequences: ['Crée un brouillon dans Marketing → Campagnes : rien n’est envoyé.', `Segment : ${LIBELLE_SEGMENT[a.segment]}${n !== null ? `, ${n} personnes éligibles aujourd’hui` : ''}.`, 'Envoi réel seulement après un test et une programmation confirmée depuis le back-office.'],
        cleIdempotence: 'camp:' + createHash('sha256').update(JSON.stringify(params)).digest('hex').slice(0, 40),
      });
      return { donnees: { ...r, apercu_texte: a.texte.slice(0, 300) }, statut_donnees: 'sans_objet', sources: ['mcp.actions'] };
    },
  },
  {
    nom: 'marketing_preparer_test',
    titre: 'Préparer l’envoi test d’une campagne (adresse de la boutique)',
    domaine: 'croissance',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare l’envoi d’un exemplaire « [TEST] » d’une campagne à l’adresse de la boutique uniquement (jamais à un client), avec le pied de désinscription réel. Obligatoire avant de programmer : le test vaut pour ce contenu exact ; toute modification en demande un nouveau.',
    entree: S.objet({ campagne_id: S.uuid('Campagne (marketing_campagnes)') }, ['campagne_id']),
    async executer(ctx, a) {
      const c = await lireCampagne(ctx.db, a.campagne_id);
      const html = contenuHtml(c.content);
      if (!html.trim()) throw new ErreurOutil('Campagne sans contenu.', 'invalide');
      const empreinte = empreinteContenu(c.subject || c.name, html);
      const r = await preparerAction(ctx, {
        type: 'marketing.campagne_test', params: { campagne_id: c.id, empreinte },
        resume: `Test de la campagne « ${String(c.name).slice(0, 80)} » vers l’adresse de la boutique`,
        consequences: ['Un e-mail « [TEST] » part à l’adresse d’expédition de la boutique, aucun client.', 'Ce test autorise ensuite la programmation de ce contenu exact.'],
        cleIdempotence: `ctest:${c.id.slice(0, 8)}:${empreinte}`,
      });
      return { donnees: r, statut_donnees: 'sans_objet', sources: ['mcp.actions'] };
    },
  },
  {
    nom: 'marketing_preparer_programmation',
    titre: 'Préparer la programmation d’une campagne e-mail',
    domaine: 'croissance',
    niveau: 3,
    lectureSeule: false,
    destructif: true,
    description: 'Prépare la programmation d’un brouillon testé : le cron des campagnes l’enverra à la date donnée aux personnes éligibles du segment (nombre indiqué). Se confirme UNIQUEMENT depuis le back-office. Refusé : contenu non testé, date à moins de 2 h ou à plus de 30 jours, autre campagne à moins de 72 h (réglage marketing.ecart_heures).',
    entree: S.objet({
      campagne_id: S.uuid('Campagne (brouillon)'),
      envoi_le: S.texte('Date et heure d’envoi, ISO 8601 avec fuseau (2026-12-12T09:00:00+01:00)', 40, { pattern: ISO_HEURE }),
    }, ['campagne_id', 'envoi_le']),
    async executer(ctx, a) {
      const c = await lireCampagne(ctx.db, a.campagne_id);
      if (c.type !== 'email') throw new ErreurOutil('Seules les campagnes e-mail se programment ici.');
      if (c.status !== 'draft') throw new ErreurOutil(`Campagne au statut ${c.status} : seul un brouillon se programme.`, 'refuse');
      const segment = c.target_segment === 'all' ? 'newsletter' : c.target_segment;
      if (!(SEGMENTS as readonly string[]).includes(segment)) throw new ErreurOutil(`Segment « ${c.target_segment} » non pris en charge par l’envoi.`, 'refuse');
      const quand = new Date(a.envoi_le);
      const t = quand.getTime(), now = ctx.maintenant.getTime();
      if (!Number.isFinite(t) || t < now + DELAI_MIN_HEURES * 3_600_000 || t > now + HORIZON_JOURS * 86_400_000) throw new ErreurOutil(`Date d’envoi entre ${DELAI_MIN_HEURES} h et ${HORIZON_JOURS} jours d’ici.`, 'refuse');
      const html = contenuHtml(c.content);
      const empreinte = empreinteContenu(c.subject || c.name, html);
      if (!(await testReussi(ctx.db, c.id, empreinte))) throw new ErreurOutil('Aucun test réussi de ce contenu : préparer et confirmer marketing_preparer_test d’abord.', 'refuse');
      const ecart = Math.min(336, Math.max(24, Number(ctx.reglages['marketing.ecart_heures']) || ECART_HEURES_DEFAUT));
      const voisine = await campagneVoisine(ctx.db, c.id, quand, ecart);
      if (voisine) throw new ErreurOutil(`Une autre campagne (« ${String(voisine.name).slice(0, 60)} ») est à moins de ${ecart} h de cette date.`, 'refuse');
      const n = await compterEligibles(segment, ctx.maintenant);
      if (n === 0) throw new ErreurOutil('Aucune personne éligible dans ce segment.', 'refuse');
      const jour = jourParis(quand);
      const jeudi = new Date(jour + 'T12:00:00Z').getUTCDay() === 4;
      const r = await preparerAction(ctx, {
        type: 'marketing.campagne_programmer', params: { campagne_id: c.id, envoi_le: quand.toISOString(), empreinte, ecart_heures: ecart },
        resume: `Programmer « ${String(c.name).slice(0, 80)} » le ${quand.toISOString().slice(0, 16).replace('T', ' ')} UTC : ${n} destinataires (${LIBELLE_SEGMENT[segment]})`,
        consequences: [
          `Envoi réel par le cron des campagnes à ${n} personnes éligibles aujourd’hui (le nombre exact est recalculé à l’envoi).`,
          'Désinscription en un clic dans chaque e-mail ; personne ne reçoit la campagne deux fois.',
          'Déprogrammable jusqu’au début de l’envoi (marketing_preparer_deprogrammation ou écran Marketing).',
          ...(jeudi ? ['Attention : le jeudi part aussi la lettre hebdomadaire.'] : []),
        ],
        versionObjet: `${c.status}|${c.updated_at}`,
        cleIdempotence: `cprog:${c.id.slice(0, 8)}:${empreinte.slice(0, 16)}:${quand.getTime()}`,
      });
      return { donnees: r, statut_donnees: 'sans_objet', sources: ['mcp.actions', 'lib/campagne-envoi'] };
    },
  },
  {
    nom: 'marketing_preparer_deprogrammation',
    titre: 'Préparer l’annulation d’une campagne programmée',
    domaine: 'croissance',
    niveau: 3,
    lectureSeule: false,
    description: 'Prépare le retour en brouillon d’une campagne programmée dont l’envoi n’a pas commencé. Rien n’est supprimé.',
    entree: S.objet({ campagne_id: S.uuid('Campagne programmée') }, ['campagne_id']),
    async executer(ctx, a) {
      const c = await lireCampagne(ctx.db, a.campagne_id);
      if (c.status !== 'scheduled' || c.started_at) throw new ErreurOutil(`Campagne au statut ${c.status} : rien à déprogrammer.`, 'refuse');
      const r = await preparerAction(ctx, {
        type: 'marketing.campagne_deprogrammer', params: { campagne_id: c.id },
        resume: `Déprogrammer « ${String(c.name).slice(0, 80)} » (prévue le ${String(c.scheduled_at).slice(0, 16)})`,
        consequences: ['La campagne repasse en brouillon : elle ne partira pas.'],
        versionObjet: `${c.status}|${c.updated_at}`,
        cleIdempotence: `cdeprog:${c.id}`.slice(0, 120),
      });
      return { donnees: r, statut_donnees: 'sans_objet', sources: ['mcp.actions'] };
    },
  },
  {
    nom: 'marketing_preparer_code',
    titre: 'Préparer un code promo (jugé par le garde-fou de rentabilité)',
    domaine: 'croissance',
    niveau: 3,
    lectureSeule: false,
    destructif: true,
    description: 'Prépare la création d’un code promo général (pourcentage, montant fixe ou livraison offerte). Le garde-fou de rentabilité Conversion le rejoue aux prix d’aujourd’hui sur les commandes web payées des 90 derniers jours éligibles : refus si le plancher n’est pas fixé, si moins de 30 commandes sont jugeables ou moins de 80 % ont un coût connu, ou si une seule passerait sous le plancher. Sans la portée finance, le verdict est donné sans chiffres. Rejoué à la confirmation, qui se fait UNIQUEMENT depuis le back-office. Pas de code cadeau ni de code personnel.',
    entree: S.objet({
      code: S.texte('Code (majuscules, chiffres, - et _)', 30, { pattern: '^[A-Za-z0-9_-]{3,30}$' }),
      type: S.choix('Type', ['percent', 'fixed', 'free_shipping']),
      valeur: S.nombre('Pourcentage (1 à 50) ou montant en euros (vide pour livraison offerte)', 0, 50),
      minimum_eur: S.nombre('Minimum de commande en euros', 0, 500),
      du: S.date('Valable à partir du'),
      au: S.date('Valable jusqu’au (60 jours au plus)'),
      utilisations_max: S.entier('Nombre maximal d’utilisations (facultatif)', 1, 5000),
      une_fois_par_client: S.booleen('Une fois par client', true),
    }, ['code', 'type', 'minimum_eur', 'du', 'au']),
    async executer(ctx, a) {
      const code = a.code.toUpperCase();
      const valeur = a.type === 'free_shipping' ? 0 : Number(a.valeur);
      if (a.type === 'percent' && !(valeur >= 1 && valeur <= 50)) throw new ErreurOutil('Pourcentage entre 1 et 50.');
      if (a.type === 'fixed' && !(valeur > 0)) throw new ErreurOutil('Montant de remise positif requis.');
      const aujourdhui = jourParis(ctx.maintenant);
      if (a.du < aujourdhui || a.au < a.du) throw new ErreurOutil('Dates invalides : début aujourd’hui ou plus tard, fin après le début.');
      if ((Date.parse(a.au) - Date.parse(a.du)) / 86_400_000 > 60) throw new ErreurOutil('Durée de validité limitée à 60 jours.');
      const exist = lu(await ctx.db.from('promo_codes').select('id').eq('code', code).limit(1), 'codes') as any[];
      if (exist?.length) throw new ErreurOutil(`Le code ${code} existe déjà.`, 'refuse');
      const p: CodePromo = { code, type: a.type, valeur, minimum_eur: a.minimum_eur, utilisations_max: a.utilisations_max ?? null, du: a.du, au: a.au, une_fois_par_client: a.une_fois_par_client !== false };
      const v = await jugerCode(ctx.db, p, ctx.maintenant);
      const g = verdictPublic(v, voirFinance(ctx));
      if (!v.accepte) throw new ErreurOutil(g.message, 'refuse');
      const libelle = a.type === 'percent' ? `−${valeur} %` : a.type === 'fixed' ? `−${valeur} €` : 'livraison offerte';
      const r = await preparerAction(ctx, {
        type: 'marketing.code_promo', params: p,
        resume: `Code ${code} : ${libelle} dès ${a.minimum_eur} €, du ${a.du} au ${a.au}`,
        consequences: [
          `Utilisable par tout client sur la boutique pendant la période${p.utilisations_max ? `, ${p.utilisations_max} fois au plus` : ''}${p.une_fois_par_client ? ', une fois par client' : ''}.`,
          g.message,
          'Désactivable à tout moment dans Marketing → Codes promo.',
        ],
        cleIdempotence: 'promo:' + code,
      });
      return { donnees: { ...r, garde_fou: g.garde_fou }, statut_donnees: 'estime', sources: ['garde-fou Conversion (coûts Supply S06)', 'growth.v_paid_orders', 'mcp.actions'], avertissements: ['Verdict sur les commandes passées : une estimation, pas une garantie.'] };
    },
  },
];
