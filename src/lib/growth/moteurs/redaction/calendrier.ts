import type { Canal, Creneau, EvenementCal, ProduitRed, SujetRecherche, Theme } from './types';

/* ═══════════════════════════════════════════════════════════════
   CALENDRIER ÉDITORIAL (tâche red.calendrier)

   Créneaux des N prochains jours, selon le rythme de chaque canal
   (réglage red.rythme). Chaque créneau porte un thème et ses produits :
   - un événement du calendrier commercial (growth.calendar_events, tenu
     par la MIE) dans sa fenêtre de communication passe en premier ;
   - sinon une rotation : nouveautés, incontournables, usage, origine,
     et pour le blog les sujets de recherche que la MIE a relevés.
   Seuls les produits actifs, en stock et avec photo sont mis en avant ;
   un produit ne revient pas avant red.repos_produit_jours (par famille de
   canal, cf. planifier). Déterministe.
   ═══════════════════════════════════════════════════════════════ */

export const ajouterJours = (jour: string, n: number) => new Date(Date.parse(jour + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
const ecartJours = (a: string, b: string) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86_400_000);
/** 1 = lundi … 7 = dimanche (date civile, sans fuseau). */
export const jourSemaine = (jour: string) => ((new Date(jour + 'T12:00:00Z').getUTCDay() + 6) % 7) + 1;

export type Rythme = Partial<Record<Canal, number[]>>;
export const RYTHME_DEFAUT: Rythme = { blog: [4], instagram: [2, 5], facebook: [3] };
const CANAUX: Canal[] = ['blog', 'instagram', 'facebook'];

/** Lit red.rythme : jours 1 à 7 par canal, sinon le défaut. */
export function lireRythme(v: unknown): Rythme {
  if (!v || typeof v !== 'object') return RYTHME_DEFAUT;
  const out: Rythme = {};
  for (const c of CANAUX) {
    const j = (v as any)[c];
    if (Array.isArray(j)) out[c] = Array.from(new Set(j.map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 7))).sort();
  }
  return Object.keys(out).length ? out : RYTHME_DEFAUT;
}

/** Créneaux (jour, canal) de [du, du + horizon[ selon le rythme, triés. */
export function creneauxVides(du: string, horizon: number, rythme: Rythme): Array<{ jour: string; canal: Canal }> {
  const out: Array<{ jour: string; canal: Canal }> = [];
  for (let i = 0; i < Math.max(0, Math.min(horizon, 120)); i++) {
    const jour = ajouterJours(du, i);
    const js = jourSemaine(jour);
    for (const c of CANAUX) if ((rythme[c] || []).includes(js)) out.push({ jour, canal: c });
  }
  return out;
}

export const estLot = (p: ProduitRed) => (p.tags || []).some(t => String(t).toLowerCase() === 'box')
  || (Array.isArray(p.bundle_items) && p.bundle_items.length > 0);
/** Mis en avant possible : actif, vendable (stock suivi > 0, ou non suivi), avec nom et photo.
 *  La page existe toujours : son adresse se calcule depuis le nom quand aucun slug n'est figé (url-fiche.ts, comme le site). */
export const presentable = (p: ProduitRed) => p.is_active !== false && !!p.name_fr && !!p.image_url
  && !(p.track_stock !== false && !((p.stock ?? 0) > 0));
const tagsDe = (p: ProduitRed) => new Set((p.tags || []).map(t => String(t).toLowerCase()));

/** Événement dont la fenêtre de communication couvre ce jour : [début − lead_days, pic]. */
export function evenementActif(jour: string, evenements: EvenementCal[]): EvenementCal | null {
  const actifs = evenements.filter(e => jour >= ajouterJours(e.date_debut, -(e.lead_days || 0)) && jour <= e.date_pic);
  actifs.sort((a, b) => a.date_pic.localeCompare(b.date_pic) || a.code.localeCompare(b.code));
  return actifs[0] || null;
}

const ROTATION: Record<Canal, Theme[]> = {
  blog: ['recherche', 'usage', 'origine', 'incontournable'],
  instagram: ['nouveaute', 'incontournable', 'usage', 'origine'],
  facebook: ['incontournable', 'nouveaute', 'origine', 'usage'],
};

const nomCourt = (p: ProduitRed) => String(p.name_fr || '').split(/\s+[–—-]\s+/)[0].trim();

export function titreCreneau(theme: Theme, produits: ProduitRed[], ev: EvenementCal | null, sujet: SujetRecherche | null): string {
  const n = produits[0] ? nomCourt(produits[0]) : '';
  const t = (() => {
    switch (theme) {
      case 'evenement': return `${ev?.name_fr || 'Temps fort'} : ${ev?.content_angles?.[0] || 'nos idées suédoises'}`;
      case 'nouveaute': return `Nouveau en boutique : ${n}`;
      case 'retour': return `De retour en stock : ${n}`;
      case 'incontournable': return `Un incontournable suédois : ${n}`;
      case 'usage': return `Comment déguster ${n}`;
      case 'origine': return `D’où vient ${n} ?`;
      case 'recherche': return `« ${sujet?.requete || n} » : ce qu’il faut savoir`;
    }
  })();
  return t.length > 200 ? t.slice(0, 197) + '…' : t;
}

export type EntreePlan = {
  du: string;
  horizon: number;
  rythme: Rythme;
  evenements: EvenementCal[];
  produits: ProduitRed[];
  recherches: SujetRecherche[];
  /** Créneaux déjà posés (clé → produits), qui comptent pour le repos des produits. */
  existants: Array<{ dedupe_key: string; jour: string; produit_ids: string[]; sujet_ref?: string | null; evenement_code?: string | null; canal?: string }>;
  reposJours: number;
};

type Famille = 'blog' | 'reseaux';
const familleDe = (canal?: string | null): Famille | null =>
  canal === 'blog' ? 'blog' : canal === 'instagram' || canal === 'facebook' ? 'reseaux' : null;
const LES_DEUX: Famille[] = ['blog', 'reseaux'];

/** Nouveaux créneaux à poser ; ceux déjà présents (même clé) ne sont jamais réécrits.
 *  Repos des produits (red.repos_produit_jours) tenu par famille de canal : le blog
 *  d'un côté, les réseaux (Instagram et Facebook ensemble) de l'autre. Un créneau
 *  consulte les deux familles, comme avant, sauf l'article de blog d'un temps fort :
 *  il peut lister des produits montrés sur les réseaux pendant le repos, jamais un
 *  produit d'un autre article de blog (contre-audit Conversion, 7/12 : le Noël du
 *  blog restait vide, ses produits étant au repos sur Instagram et Facebook). */
export function planifier(e: EntreePlan): Creneau[] {
  const dernier: Record<Famille, Map<string, string>> = { blog: new Map(), reseaux: new Map() };
  const noter = (familles: Famille[], id: string, jour: string) => {
    for (const f of familles) if (!dernier[f].has(id) || dernier[f].get(id)! < jour) dernier[f].set(id, jour);
  };
  const sujetsPris = new Set<string>();
  const evParCanal = new Map<string, string>();
  for (const x of e.existants) {
    // Canal inconnu : compté dans les deux familles, par prudence.
    const f = familleDe(x.canal);
    for (const id of x.produit_ids || []) noter(f ? [f] : LES_DEUX, id, x.jour);
    if (x.sujet_ref) sujetsPris.add(x.sujet_ref);
    if (x.evenement_code && x.canal) evParCanal.set(`${x.canal}:${x.evenement_code}`, x.jour);
  }
  const deja = new Set(e.existants.map(x => x.dedupe_key));
  const vitrine = e.produits.filter(presentable).sort((a, b) => a.id.localeCompare(b.id));
  const libre = (p: ProduitRed, jour: string, familles: Famille[]) => familles.every(f => {
    const d = dernier[f].get(p.id); return !d || Math.abs(ecartJours(jour, d)) >= e.reposJours;
  });
  const prendre = (cands: ProduitRed[], jour: string, n: number, familles: Famille[] = LES_DEUX) =>
    cands.filter(p => libre(p, jour, familles)).slice(0, n);
  const out: Creneau[] = [];
  let tour = 0;

  for (const { jour, canal } of creneauxVides(e.du, e.horizon, e.rythme)) {
    const dedupe_key = `cal:${canal}:${jour}`;
    if (deja.has(dedupe_key)) continue;
    const combien = canal === 'blog' ? 3 : 1;
    let theme: Theme | null = null; let produits: ProduitRed[] = []; let ev: EvenementCal | null = null; let sujet: SujetRecherche | null = null;

    const actif = evenementActif(jour, e.evenements);
    const dernierEv = actif ? evParCanal.get(`${canal}:${actif.code}`) : undefined;
    if (actif && (!dernierEv || Math.abs(ecartJours(jour, dernierEv)) >= 7)) {
      const tags = new Set(actif.products_tags.map(t => t.toLowerCase()));
      const lies = vitrine.filter(p => Array.from(tagsDe(p)).some(t => tags.has(t)));
      const choisis = prendre(lies, jour, combien, canal === 'blog' ? ['blog'] : LES_DEUX);
      if (choisis.length || canal === 'blog') { theme = 'evenement'; ev = actif; produits = choisis; }
    }
    const rotation = ROTATION[canal];
    for (let k = 0; !theme && k < rotation.length; k++) {
      const t = rotation[(tour + k) % rotation.length];
      if (t === 'recherche') {
        const s = e.recherches.find(r => !sujetsPris.has(r.requete));
        if (s) { theme = t; sujet = s; produits = []; }
        continue;
      }
      const cands = t === 'nouveaute' ? vitrine.filter(p => p.is_new)
        : t === 'incontournable' ? vitrine.filter(p => p.is_bestseller)
        : t === 'usage' ? vitrine.filter(p => (p.usage_fr || '').trim().length >= 20)
        : vitrine.filter(p => (p.origin_fr || '').trim().length > 0 && !estLot(p));
      const choisis = prendre(cands, jour, combien);
      if (choisis.length) { theme = t; produits = choisis; }
    }
    tour++;
    if (!theme) continue;

    for (const p of produits) dernier[familleDe(canal)!].set(p.id, jour);
    if (sujet) sujetsPris.add(sujet.requete);
    if (ev) evParCanal.set(`${canal}:${ev.code}`, jour);
    out.push({
      jour, canal, theme, titre: titreCreneau(theme, produits, ev, sujet),
      evenement_code: ev?.code ?? null, produit_ids: produits.map(p => p.id),
      angle: ev?.content_angles?.[0]?.slice(0, 300) ?? (sujet ? `Répondre à la recherche « ${sujet.requete} »` : null),
      sujet_ref: sujet?.requete ?? null, dedupe_key,
    });
  }
  return out;
}
