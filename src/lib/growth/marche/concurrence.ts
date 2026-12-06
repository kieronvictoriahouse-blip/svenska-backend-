import { createHash } from 'node:crypto';
import type { NouvelleOpportunite } from '../types';
import { cleValide, normaliserSujet } from './normaliser';
import type { ProduitCatalogue, Resolution } from './types';

/* ═══════════════════════════════════════════════════════════════
   MIE M3 — CONCURRENCE ET NOUVEAUTÉS SUÉDOISES (D4, D7, D8)

   Sources « concurrents » et « nouveautes_suede » : observations datées
   saisies à la main ou importées en CSV depuis le back-office. Aucune
   collecte automatique : elle exige en base un site relu (robots.txt,
   conditions) et autorisé par le titulaire.

   Seuls les concurrents VALIDÉS par le titulaire comptent. Une
   observation plus vieille que mie.concurrence_jours est ignorée.

   D4 écart concurrentiel : présent chez au moins N concurrents validés,
      absent ici → proposition de référencement (après vérification
      fournisseur, prix d'achat et durée de conservation).
   D7 nouveauté suédoise : signalée nouvelle par une enseigne suédoise,
      absente ici et chez les concurrents observés, conservation
      suffisante si connue, produit sec si connu → candidat « essai ».
   D8 écart de prix : notre prix au-dessus du prix médian observé de plus
      de X %, et alignement possible sans passer sous la marge minimale →
      proposition de prix, JAMAIS appliquée automatiquement (risque R2).
   ═══════════════════════════════════════════════════════════════ */

export const LIMITES_CONCURRENCE = { octets: 1_000_000, lignes: 2_000 };
export class ErreurImportConcurrence extends Error {}

export type TypeObservation = 'produit' | 'promotion' | 'livraison' | 'contenu';

export type Observation = {
  competitor_code: string;
  observe_le: string;
  type: TypeObservation;
  sujet_cle: string | null;
  libelle: string;
  gtin: string | null;
  prix_eur: number | null;
  prix_barre_eur: number | null;
  disponible: boolean | null;
  nouveaute: boolean;
  conservation_mois: number | null;
  produit_sec: boolean | null;
  seuil_livraison_eur: number | null;
  frais_livraison_eur: number | null;
  url: string | null;
};

export type ObservationConnue = Observation & { competitor_nom: string; role: 'concurrent' | 'reference_prix' | 'enseigne_suedoise'; pays: string; valide: boolean; actif: boolean };

/* ─── Import CSV ───────────────────────────────────────────────── */

const COLONNES: Record<string, keyof Observation | 'concurrent'> = {
  concurrent: 'concurrent', competitor: 'concurrent', date: 'observe_le', type: 'type', produit: 'libelle', product: 'libelle', libelle: 'libelle',
  gtin: 'gtin', ean: 'gtin', prix_eur: 'prix_eur', prix: 'prix_eur', price: 'prix_eur', prix_barre_eur: 'prix_barre_eur', prix_barre: 'prix_barre_eur',
  disponible: 'disponible', available: 'disponible', nouveaute: 'nouveaute', nouveau: 'nouveaute', new: 'nouveaute',
  conservation_mois: 'conservation_mois', produit_sec: 'produit_sec', seuil_livraison_eur: 'seuil_livraison_eur', frais_livraison_eur: 'frais_livraison_eur', url: 'url',
};

const replier = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/[\s-]+/g, '_');

/** Découpe une ligne CSV (séparateur ; ou ,), guillemets doubles possibles. */
export function decouper(ligne: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let entre = false;
  for (let i = 0; i < ligne.length; i++) {
    const c = ligne[i];
    if (entre) {
      if (c === '"' && ligne[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') entre = false; else cur += c;
    } else if (c === '"') entre = true;
    else if (c === sep) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out.map(s => s.trim());
}

function nombre(v: string, champ: string, n: number): number | null {
  if (!v) return null;
  const x = Number(v.replace(/\s|€/g, '').replace(',', '.'));
  if (!Number.isFinite(x) || x < 0) throw new ErreurImportConcurrence(`Ligne ${n} : ${champ} illisible (« ${v} »)`);
  return Math.round(x * 100) / 100;
}

function booleen(v: string, champ: string, n: number): boolean | null {
  if (!v) return null;
  const x = replier(v);
  if (['oui', 'o', 'yes', 'y', 'ja', '1', 'true', 'vrai'].includes(x)) return true;
  if (['non', 'n', 'no', 'nej', '0', 'false', 'faux'].includes(x)) return false;
  throw new ErreurImportConcurrence(`Ligne ${n} : ${champ} doit valoir oui ou non (« ${v} »)`);
}

function dateIso(v: string, n: number, aujourdhui: string): string {
  let d = v;
  const fr = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
  if (fr) d = `${fr[3]}-${fr[2].padStart(2, '0')}-${fr[1].padStart(2, '0')}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d + 'T00:00:00Z')) || new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) !== d) {
    throw new ErreurImportConcurrence(`Ligne ${n} : date illisible (« ${v} »), attendu AAAA-MM-JJ ou JJ/MM/AAAA`);
  }
  if (d > aujourdhui) throw new ErreurImportConcurrence(`Ligne ${n} : date dans le futur (${d})`);
  return d;
}

export type ImportConcurrence = { empreinte: string; observations: Observation[]; concurrents: string[] };

/**
 * CSV d'observations → lignes validées. Refuse tout le fichier à la
 * première erreur (aucune écriture partielle). Les codes de concurrents
 * sont contrôlés à l'écriture, contre growth.competitors.
 */
export function lireCsvConcurrence(contenu: string, aujourdhui: string): ImportConcurrence {
  if (Buffer.byteLength(contenu, 'utf8') > LIMITES_CONCURRENCE.octets) throw new ErreurImportConcurrence('Fichier trop lourd (1 Mo au plus)');
  const texte = contenu.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lignes = texte.split('\n').filter(l => l.trim() !== '');
  if (lignes.length < 2) throw new ErreurImportConcurrence('Fichier vide : une ligne d’en-tête puis au moins une observation');
  if (lignes.length - 1 > LIMITES_CONCURRENCE.lignes) throw new ErreurImportConcurrence(`Trop de lignes (${LIMITES_CONCURRENCE.lignes} au plus)`);
  const sep = (lignes[0].match(/;/g) || []).length >= (lignes[0].match(/,/g) || []).length ? ';' : ',';
  const entetes = decouper(lignes[0], sep).map(h => COLONNES[replier(h)] ?? null);
  for (const requis of ['concurrent', 'observe_le', 'type', 'libelle'] as const) {
    if (!entetes.includes(requis)) throw new ErreurImportConcurrence(`Colonne manquante : ${requis === 'observe_le' ? 'date' : requis === 'libelle' ? 'produit' : requis}`);
  }
  const vus = new Set<string>();
  const observations: Observation[] = [];
  for (let i = 1; i < lignes.length; i++) {
    const n = i + 1;
    const c = decouper(lignes[i], sep);
    const v = (k: string) => { const j = entetes.indexOf(k as any); return j >= 0 ? (c[j] ?? '').trim() : ''; };
    const code = replier(v('concurrent'));
    if (!/^[a-z0-9_]{1,40}$/.test(code)) throw new ErreurImportConcurrence(`Ligne ${n} : code concurrent invalide (« ${v('concurrent')} »)`);
    const type = replier(v('type')) as TypeObservation;
    if (!['produit', 'promotion', 'livraison', 'contenu'].includes(type)) throw new ErreurImportConcurrence(`Ligne ${n} : type inconnu (« ${v('type')} »), attendu produit, promotion, livraison ou contenu`);
    const libelle = v('libelle').slice(0, 300);
    if (!libelle) throw new ErreurImportConcurrence(`Ligne ${n} : produit ou libellé manquant`);
    const sujet = type === 'livraison' ? null : normaliserSujet(libelle).cle;
    if ((type === 'produit' || type === 'promotion') && !cleValide(sujet || '')) throw new ErreurImportConcurrence(`Ligne ${n} : produit inexploitable (« ${libelle} »)`);
    const gtin = v('gtin').replace(/\s/g, '') || null;
    if (gtin && !/^[0-9]{8,14}$/.test(gtin)) throw new ErreurImportConcurrence(`Ligne ${n} : GTIN invalide (« ${gtin} »)`);
    const url = v('url') || null;
    if (url && (!/^https:\/\//.test(url) || url.length > 500)) throw new ErreurImportConcurrence(`Ligne ${n} : URL invalide (https:// attendu)`);
    const conservation = nombre(v('conservation_mois'), 'conservation_mois', n);
    const o: Observation = {
      competitor_code: code, observe_le: dateIso(v('observe_le'), n, aujourdhui), type,
      sujet_cle: sujet && cleValide(sujet) ? sujet : null, libelle, gtin,
      prix_eur: nombre(v('prix_eur'), 'prix', n), prix_barre_eur: nombre(v('prix_barre_eur'), 'prix barré', n),
      disponible: booleen(v('disponible'), 'disponible', n), nouveaute: booleen(v('nouveaute'), 'nouveauté', n) ?? false,
      conservation_mois: conservation === null ? null : Math.round(conservation), produit_sec: booleen(v('produit_sec'), 'produit sec', n),
      seuil_livraison_eur: nombre(v('seuil_livraison_eur'), 'seuil de livraison', n), frais_livraison_eur: nombre(v('frais_livraison_eur'), 'frais de livraison', n),
      url,
    };
    if (o.prix_barre_eur !== null && o.prix_eur !== null && o.prix_barre_eur < o.prix_eur) throw new ErreurImportConcurrence(`Ligne ${n} : prix barré inférieur au prix`);
    const cle = [o.competitor_code, o.observe_le, o.type, o.sujet_cle ?? ''].join('|');
    if (vus.has(cle)) throw new ErreurImportConcurrence(`Ligne ${n} : même concurrent, date, type et produit qu’une ligne précédente`);
    vus.add(cle);
    observations.push(o);
  }
  return {
    empreinte: createHash('sha256').update(texte).digest('hex'),
    observations,
    concurrents: Array.from(new Set(observations.map(o => o.competitor_code))).sort(),
  };
}

/* ─── Détecteurs ───────────────────────────────────────────────── */

export type ReglagesConcurrence = { jours: number; d4Min: number; d8EcartPct: number; d8MargeMinPct: number; d7ConservationMin: number };
export const REGLAGES_CONCURRENCE_DEFAUT: ReglagesConcurrence = { jours: 90, d4Min: 2, d8EcartPct: 15, d8MargeMinPct: 25, d7ConservationMin: 6 };

export function reglagesConcurrence(r: Record<string, any>): ReglagesConcurrence {
  const n = (k: string, d: number, min: number, max: number) => {
    const v = Number(r[k]);
    return Number.isFinite(v) && v >= min && v <= max ? v : d;
  };
  const D = REGLAGES_CONCURRENCE_DEFAUT;
  return {
    jours: n('mie.concurrence_jours', D.jours, 7, 365), d4Min: n('mie.d4_concurrents_min', D.d4Min, 1, 10),
    d8EcartPct: n('mie.d8_ecart_pct', D.d8EcartPct, 1, 100), d8MargeMinPct: n('mie.d8_marge_min_pct', D.d8MargeMinPct, 0, 90),
    d7ConservationMin: n('mie.d7_conservation_min_mois', D.d7ConservationMin, 0, 60),
  };
}

export type EntreeConcurrence = {
  jour: string;
  observations: ObservationConnue[];
  produits: ProduitCatalogue[];
  resolutions: Map<string, Resolution>;
  reglages: ReglagesConcurrence;
  verifieLe: string;
};

type OppConcurrence = NouvelleOpportunite & { type: 'mie.ecart_concurrence' | 'mie.nouveaute_suede' | 'mie.ecart_prix' };

const ajouter = (jour: string, n: number) => new Date(Date.parse(jour + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
const arr = (x: number) => Math.round(x * 100) / 100;
export function mediane(v: number[]): number | null {
  const s = v.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const k = Math.floor(s.length / 2);
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}
/** Arrondi vers le bas à x,90 (règle de prix de la boutique). */
export const versX90 = (p: number) => {
  const e = Math.floor(p);
  return e + 0.9 <= p + 1e-9 ? arr(e + 0.9) : arr(e - 0.1);
};
const eurFr = (x: number) => x.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';

function preuves(obs: ObservationConnue[]) {
  return obs.map(o => ({
    concurrent: o.competitor_code, nom: o.competitor_nom, pays: o.pays, observe_le: o.observe_le,
    prix_eur: o.prix_eur, prix_barre_eur: o.prix_barre_eur, disponible: o.disponible, url: o.url,
  }));
}

function base(e: EntreeConcurrence, d: {
  type: OppConcurrence['type']; cle: string; sujet_cle: string; libelle: string; res: Resolution | undefined;
  sources: string[]; detecteur: string; titre: string; action: string; concurrence: Record<string, unknown>;
  confidence: number; risk: 'R1' | 'R2'; valeur: number; marge: number | null; origineMarge: string; hypotheses: string;
}): OppConcurrence {
  return {
    engine: 'MIE',
    type: d.type,
    subject_type: d.res?.product_id ? 'product' : 'query',
    subject_ref: d.res?.product_id || d.sujet_cle,
    dedupe_key: `mie:${d.cle}`,
    title: d.titre,
    signals: {
      sujet: d.libelle, cle: d.cle, sujet_cle: d.sujet_cle, sources: d.sources, detecteurs: [d.detecteur],
      intention: 'achat', demande: { niveau: 'inconnu' }, evolution: null, concurrence: d.concurrence, saisonnalite: null,
      confiance: d.confidence >= 0.8 ? 'forte' : d.confidence >= 0.6 ? 'moyenne' : 'faible',
      rentabilite: { marge_unitaire_eur: d.marge, origine_marge: d.origineMarge, unites_90j: 0, valeur_90j_eur: d.valeur, hypotheses: d.hypotheses },
      catalogue: { correspondance: d.res?.catalog_match ?? 'inconnu', product_id: d.res?.product_id ?? null, produit: d.res?.produit_nom ?? null },
      action_recommandee: d.action, verifie_le: e.verifieLe, periode: { jusqu_au: e.jour, fenetre_jours: e.reglages.jours },
    },
    value_90d_eur: d.valeur,
    cost_eur: 0,
    confidence: d.confidence,
    data_quality: 0.6,
    risk: d.risk,
    expires_at: new Date(Date.parse(ajouter(e.jour, 35) + 'T00:00:00Z')).toISOString(),
  };
}

export function detecterConcurrence(e: EntreeConcurrence): OppConcurrence[] {
  const r = e.reglages;
  const depuis = ajouter(e.jour, -r.jours);
  const utiles = e.observations.filter(o => o.valide && o.actif && o.observe_le >= depuis && o.observe_le <= e.jour && o.sujet_cle
    && (o.type === 'produit' || o.type === 'promotion'));
  const produits = new Map(e.produits.map(p => [p.id, p]));
  const parSujet = new Map<string, ObservationConnue[]>();
  for (const o of utiles) {
    const l = parSujet.get(o.sujet_cle!) || [];
    l.push(o);
    parSujet.set(o.sujet_cle!, l);
  }
  const sorties: OppConcurrence[] = [];

  for (const [sujet, obs] of Array.from(parSujet.entries())) {
    const res = e.resolutions.get(sujet);
    const match = res?.catalog_match ?? 'inconnu';
    if (match === 'exclu') continue;
    // Dernière observation par concurrent (produit ou promotion du même jour : la promotion prime).
    const parConcurrent = new Map<string, ObservationConnue>();
    const rangType = (o: ObservationConnue) => (o.type === 'promotion' ? 1 : 0);
    for (const o of obs.sort((a, b) => a.observe_le.localeCompare(b.observe_le) || rangType(a) - rangType(b))) parConcurrent.set(o.competitor_code, o);
    const derniers = Array.from(parConcurrent.values());
    const marche = derniers.filter(o => o.role === 'concurrent' || o.role === 'reference_prix');
    const presents = marche.filter(o => o.disponible !== false);
    const suedois = derniers.filter(o => o.role === 'enseigne_suedoise');
    const libelle = res?.produit_nom || derniers[0].libelle;
    const prixMarche = presents.map(o => Number(o.prix_eur)).filter(x => Number.isFinite(x) && x > 0);
    const med = mediane(prixMarche);

    // D4 : présent chez au moins N concurrents validés, absent ici.
    if ((match === 'non' || match === 'partiel' || match === 'inconnu') && presents.length >= r.d4Min) {
      const n = presents.length;
      sorties.push(base(e, {
        type: 'mie.ecart_concurrence', cle: `concurrence ${sujet}`, sujet_cle: sujet, libelle, res, sources: ['concurrents'], detecteur: 'D4',
        titre: `Vendu par ${n} concurrents, absent ici : « ${libelle} »`,
        action: `Étudier le référencement de « ${libelle} » : proposé par ${presents.map(o => o.competitor_nom).join(', ')}${med !== null ? `, prix médian ${eurFr(med)}` : ''}. Vérifier fournisseur, prix d’achat et durée de conservation.`,
        concurrence: { concurrents: n, prix_median_eur: med === null ? null : arr(med), observations: preuves(presents) },
        confidence: n >= 3 ? 0.8 : 0.6, risk: 'R1', valeur: 0, marge: null, origineMarge: 'à chiffrer',
        hypotheses: 'Non estimée : dépend du prix d’achat chez le fournisseur.',
      }));
    }

    // D7 : nouveauté signalée par une enseigne suédoise, absente ici et chez les concurrents.
    const nouveaute = suedois.find(o => o.nouveaute && o.observe_le >= ajouter(e.jour, -60));
    if (nouveaute && (match === 'non' || match === 'inconnu') && !presents.length
      && (nouveaute.conservation_mois === null || nouveaute.conservation_mois >= r.d7ConservationMin) && nouveaute.produit_sec !== false) {
      sorties.push(base(e, {
        type: 'mie.nouveaute_suede', cle: `nouveaute ${sujet}`, sujet_cle: sujet, libelle: nouveaute.libelle, res, sources: ['nouveautes_suede'], detecteur: 'D7',
        titre: `Nouveauté en Suède, absente en France : « ${nouveaute.libelle} »`,
        action: `Candidat « essai » sur la part de 10 % du budget de tournée : « ${nouveaute.libelle} » (${nouveaute.competitor_nom}${nouveaute.prix_eur !== null ? `, ${eurFr(Number(nouveaute.prix_eur))}` : ''}).${nouveaute.conservation_mois === null ? ' Durée de conservation à vérifier.' : ''}${nouveaute.produit_sec === null ? ' Vérifier qu’il se conserve à température ambiante.' : ''}`,
        concurrence: { concurrents: 0, enseigne: nouveaute.competitor_nom, observe_le: nouveaute.observe_le, conservation_mois: nouveaute.conservation_mois, produit_sec: nouveaute.produit_sec, url: nouveaute.url },
        confidence: 0.4, risk: 'R1', valeur: 0, marge: null, origineMarge: 'à chiffrer',
        hypotheses: 'Non estimée : produit absent de France, aucune demande mesurée.',
      }));
    }

    // D8 : notre prix au-dessus du médian observé.
    const p = res?.product_id ? produits.get(res.product_id) : undefined;
    const notre = Number(p?.price);
    const cout = Number(p?.cost_price);
    if (match === 'oui' && p && Number.isFinite(notre) && notre > 0 && med !== null && notre > med * (1 + r.d8EcartPct / 100)) {
      const plancher = Number.isFinite(cout) && cout > 0 ? cout / (1 - r.d8MargeMinPct / 100) : null;
      const propose = versX90(med);
      const possible = plancher !== null && propose >= plancher && propose < notre;
      if (possible) {
        const ecart = (notre / med - 1) * 100;
        sorties.push(base(e, {
          type: 'mie.ecart_prix', cle: `prix ${sujet}`, sujet_cle: sujet, libelle, res, sources: ['concurrents'], detecteur: 'D8',
          titre: `Prix ${Math.round(ecart)} % au-dessus du marché : « ${libelle} »`,
          action: `Proposition de prix, à décider par le titulaire (jamais appliquée seule) : ${eurFr(notre)} → ${eurFr(propose)}, prix médian observé ${eurFr(med)} chez ${presents.length} concurrent${presents.length > 1 ? 's' : ''}. Marge brute après alignement : ${eurFr(propose - cout)} (${Math.round((1 - cout / propose) * 100)} % du prix).`,
          concurrence: { concurrents: presents.length, prix_median_eur: arr(med), notre_prix_eur: notre, prix_propose_eur: propose, ecart_pct: arr(ecart), observations: preuves(presents) },
          confidence: presents.length >= 3 ? 0.8 : presents.length === 2 ? 0.6 : 0.4, risk: 'R2', valeur: 0,
          marge: arr(propose - cout), origineMarge: 'prix proposé − coût de la fiche',
          hypotheses: `Plancher : coût ÷ (1 − ${r.d8MargeMinPct} %) ; prix proposé arrondi à x,90 sous le médian.`,
        }));
      }
    }
  }
  return sorties;
}
