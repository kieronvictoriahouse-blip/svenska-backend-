import { createHash } from 'node:crypto';
import { cleValide, normaliserSujet } from '../normaliser';
import type { Geo, Granularite, PointSignal } from '../types';

/* ═══════════════════════════════════════════════════════════════
   MIE — IMPORT CSV GOOGLE TRENDS (source « trends_manuel »)

   Fichier « multiTimeline.csv » exporté depuis trends.google.fr par le
   titulaire et déposé dans le back-office. Aucun appel à Google.
   Forme attendue (français ou anglais) :

     Catégorie : Toutes catégories
     <ligne vide>
     Semaine,kanelbulle: (France),semla: (France)
     2025-12-07,45,<1

   Intérêt relatif 0–100, comparable seulement à l'intérieur d'un même
   fichier : chaque import remplace toute la série de ses termes, il ne
   la complète pas. « <1 » vaut 0,5. Jamais additionné à une autre source.
   ═══════════════════════════════════════════════════════════════ */

export const LIMITES_TRENDS = { octets: 1_000_000, termes: 5, lignes: 2_000 };

export type ImportTrends = {
  empreinte: string;
  termes: { brut: string; cle: string }[];
  geo: Geo;
  granularite: Granularite;
  du: string;
  au: string;
  points: PointSignal[];
};

export class ErreurImport extends Error {}

const ENTETE_TEMPS = /^(semaine|week|jour|day|mois|month|temps|time|vecka|dag|manad|månad)$/i;
const ZONES: Record<string, Geo> = {
  france: 'FR', 'suède': 'SE', suede: 'SE', sweden: 'SE', sverige: 'SE', 'union européenne': 'EU', europe: 'EU',
};

/** Découpe une ligne CSV simple (guillemets doubles possibles). */
export function cellules(ligne: string): string[] {
  const out: string[] = [];
  let cur = '';
  let entre = false;
  for (let i = 0; i < ligne.length; i++) {
    const c = ligne[i];
    if (entre) {
      if (c === '"' && ligne[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') entre = false;
      else cur += c;
    } else if (c === '"') entre = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map(s => s.trim());
}

function lireTerme(entete: string): { terme: string; zone: string | null } {
  const m = /^(.*?):\s*\(([^)]*)\)\s*$/.exec(entete);
  return m ? { terme: m[1].trim(), zone: m[2].trim() } : { terme: entete.trim(), zone: null };
}

const ajouterJours = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
const finDeMois = (d: string) => {
  const x = new Date(Date.parse(d + 'T00:00:00Z'));
  return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
};

function valeurTrends(v: string): number | null {
  if (v === '' || v === '-') return null;
  if (v === '<1') return 0.5;
  const n = Number(v.replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new ErreurImport(`Valeur hors de l'échelle 0–100 : « ${v} »`);
  return n;
}

export function lireCsvTrends(contenu: string, geoParDefaut: Geo = 'FR'): ImportTrends {
  if (typeof contenu !== 'string' || !contenu.trim()) throw new ErreurImport('Fichier vide');
  if (Buffer.byteLength(contenu, 'utf8') > LIMITES_TRENDS.octets) throw new ErreurImport('Fichier trop lourd (1 Mo au plus)');
  const texte = contenu.replace(/^﻿/, '');
  const lignes = texte.split(/\r?\n/);

  const iEntete = lignes.findIndex(l => ENTETE_TEMPS.test(cellules(l)[0] || ''));
  if (iEntete < 0) throw new ErreurImport('En-tête introuvable : attendu « Semaine », « Jour », « Mois » (ou Week, Day, Month)');
  const entete = cellules(lignes[iEntete]);
  const premier = entete[0].toLowerCase();
  const colonnes = entete.slice(1).map(lireTerme).filter(t => t.terme);
  if (!colonnes.length) throw new ErreurImport('Aucun terme dans l\'en-tête');
  if (colonnes.length > LIMITES_TRENDS.termes) throw new ErreurImport('Cinq termes au plus par fichier');

  const zones = new Set<Geo | null>(colonnes.map(c => (c.zone ? ZONES[c.zone.toLowerCase()] ?? null : geoParDefaut)));
  if (zones.has(null)) throw new ErreurImport(`Zone non prise en charge : ${colonnes.map(c => c.zone).filter(Boolean).join(', ')} (France, Suède ou Europe)`);
  if (zones.size > 1) throw new ErreurImport('Toutes les colonnes doivent porter sur la même zone');
  const geo = Array.from(zones)[0] as Geo;

  const termes = colonnes.map(c => ({ brut: c.terme.slice(0, 300), cle: normaliserSujet(c.terme).cle }));
  for (const t of termes) if (!cleValide(t.cle)) throw new ErreurImport(`Terme inexploitable : « ${t.brut} »`);
  if (new Set(termes.map(t => t.cle)).size !== termes.length) throw new ErreurImport('Deux termes donnent le même sujet');

  const donnees = lignes.slice(iEntete + 1).filter(l => l.trim());
  if (!donnees.length) throw new ErreurImport('Aucune ligne de données');
  if (donnees.length > LIMITES_TRENDS.lignes) throw new ErreurImport(`${LIMITES_TRENDS.lignes} lignes au plus`);

  let granularite: Granularite = /^(jour|day|dag)$/.test(premier) ? 'jour' : /^(mois|month|manad|månad)$/.test(premier) ? 'mois' : 'semaine';
  const points: PointSignal[] = [];
  const dates: string[] = [];
  for (const l of donnees) {
    const c = cellules(l);
    let d = c[0];
    if (/^\d{4}-\d{2}$/.test(d)) { d += '-01'; granularite = 'mois'; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d + 'T00:00:00Z'))) throw new ErreurImport(`Date illisible : « ${c[0]} »`);
    dates.push(d);
    const fin = granularite === 'jour' ? d : granularite === 'mois' ? finDeMois(d) : ajouterJours(d, 6);
    termes.forEach((t, i) => {
      const v = valeurTrends(c[i + 1] ?? '');
      if (v === null) return;
      points.push({
        source: 'trends_manuel', sujet_cle: t.cle, sujet_brut: t.brut, langue: 'fr', geo, granularite,
        periode_debut: d, periode_fin: fin, mesure: 'interet_relatif', valeur: v, intention: 'popularite',
      });
    });
  }
  if (new Set(dates).size !== dates.length) throw new ErreurImport('Date en double dans le fichier');
  const tries = [...dates].sort();
  const empreinte = createHash('sha256').update(texte, 'utf8').digest('hex');
  for (const p of points) p.reference_externe = `import:${empreinte.slice(0, 12)}`;
  return { empreinte, termes, geo, granularite, du: tries[0], au: tries[tries.length - 1], points };
}
