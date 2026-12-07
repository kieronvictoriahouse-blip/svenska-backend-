'use client';
import { useEffect, useRef, useState } from 'react';
import { adminFetch } from '@/lib/auth-client';
import { T, BADGE, type BadgeTone } from '@/lib/admin-theme';

/* Briques communes de l'écran Supply (onglets, tuiles, graphiques sans
   dépendance). Règles : un montant manquant s'écrit « manquant », jamais
   0 ; une estimation porte toujours son badge « estimé ». Couleurs des
   séries : bleu (#257de0) puis orange (#f47230), validées daltonisme ;
   polarité : bleu positif, rouge négatif. Chaque graphique a sa table. */

export const SERIE = ['#257de0', '#f47230'] as const;
export const NEGATIF = '#ec4647';
const GRILLE = '#e7e7e7';
const BASE = '#c2c2c2';

export const eurMinor = (m: number | null | undefined) => m === null || m === undefined ? 'manquant'
  : (Number(m) / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
export const eur = (n: number | null | undefined) => n === null || n === undefined || !Number.isFinite(Number(n)) ? '—'
  : Number(n).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
export const pct = (x: number | null | undefined, chiffres = 1) => x === null || x === undefined || !Number.isFinite(Number(x)) ? '—'
  : `${(Number(x) * 100).toLocaleString('fr-FR', { maximumFractionDigits: chiffres })} %`;
export const jour = (d?: string | null) => d ? new Date(d).toLocaleDateString('fr-FR') : '—';
export const FIAB: Record<string, BadgeTone> = { A: 'green', B: 'blue', C: 'amber', D: 'orange', M: 'red' };
export const GRAV: Record<string, BadgeTone> = { haute: 'red', moyenne: 'amber', basse: 'blue', info: 'gray' };

export function Badge({ tone, children }: { tone: BadgeTone; children: React.ReactNode }) {
  const b = BADGE[tone];
  return <span style={{ background: b.bg, color: b.fg, borderRadius: 999, padding: '2px 8px', fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap' }}>{children}</span>;
}
export function Carte({ titre, children, droite }: { titre: string; children: React.ReactNode; droite?: React.ReactNode }) {
  return (
    <section style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 10, padding: 14, marginBottom: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: 14, margin: 0, color: T.ink }}>{titre}</h2>{droite}
      </div>
      {children}
    </section>
  );
}
export const bouton: React.CSSProperties = { border: `1px solid ${T.borderField}`, background: '#fff', borderRadius: 8, padding: '6px 12px', fontSize: 13, cursor: 'pointer', minHeight: 36 };
export const boutonPlein: React.CSSProperties = { ...bouton, background: T.ink, color: '#fff', border: 'none' };
export const champ: React.CSSProperties = { border: `1px solid ${T.borderField}`, borderRadius: 8, padding: '6px 8px', fontSize: 13, minHeight: 36 };
export const table: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 12.5 };
export const th: React.CSSProperties = { textAlign: 'left', color: T.text3, fontWeight: 600, padding: '6px 6px', borderBottom: `1px solid ${T.border}` };
export const td: React.CSSProperties = { padding: '6px 6px', borderBottom: `1px solid ${T.borderFaint}`, verticalAlign: 'top' };
export const tdNum: React.CSSProperties = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' };
export const thNum: React.CSSProperties = { ...th, textAlign: 'right' };
export const note: React.CSSProperties = { fontSize: 12, color: T.text3, margin: '0 0 8px' };

export async function appel(url: string, init?: RequestInit) {
  const r = await adminFetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Erreur ${r.status}`);
  return j;
}

export type Statut = 'reel' | 'estime' | 'manquant' | 'mesure';
const TON_STATUT: Record<Statut, BadgeTone> = { reel: 'green', estime: 'amber', manquant: 'red', mesure: 'blue' };
const LIB_STATUT: Record<Statut, string> = { reel: 'réel', estime: 'estimé', manquant: 'manquant', mesure: 'mesuré' };

/** Chiffre clé avec son statut : un estimé n'est jamais présenté comme comptable. */
export function Tuile({ libelle, valeur, statut, sous }: { libelle: string; valeur: React.ReactNode; statut?: Statut; sous?: React.ReactNode }) {
  return (
    <div style={{ border: `1px solid ${T.border}`, borderRadius: 10, padding: '10px 12px', background: T.surface, minWidth: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'center' }}>
        <span style={{ fontSize: 12, color: T.text3 }}>{libelle}</span>
        {statut && <Badge tone={TON_STATUT[statut]}>{LIB_STATUT[statut]}</Badge>}
      </div>
      <div style={{ fontSize: 20, fontWeight: 700, color: T.ink, marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>{valeur}</div>
      {sous && <div style={{ fontSize: 11.5, color: T.text3, marginTop: 2 }}>{sous}</div>}
    </div>
  );
}
export const grilleTuiles: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 8, marginBottom: 12 };

/** Alerte lisible : icône + texte, jamais la couleur seule. */
export function Alerte({ gravite, children }: { gravite: 'haute' | 'moyenne' | 'info'; children: React.ReactNode }) {
  const ton: BadgeTone = gravite === 'haute' ? 'red' : gravite === 'moyenne' ? 'amber' : 'blue';
  const b = BADGE[ton];
  return (
    <div role="status" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', background: b.bg, color: T.ink, borderRadius: 8, padding: '8px 10px', fontSize: 12.5, marginBottom: 6 }}>
      <span aria-hidden className="ms" style={{ color: b.fg, fontSize: 18, lineHeight: '18px' }}>{gravite === 'info' ? 'info' : 'warning'}</span>
      <span>{children}</span>
    </div>
  );
}

/* ─── Barres horizontales (une mesure, polarité bleu / rouge) ──── */
export type Barre = { cle: string; libelle: string; valeur: number | null; texte: string; info?: string };

export function BarresH({ barres, titre }: { barres: Barre[]; titre: string }) {
  const [survol, setSurvol] = useState<string | null>(null);
  const vals = barres.map(b => b.valeur).filter((v): v is number => v !== null);
  const max = Math.max(0, ...vals), min = Math.min(0, ...vals);
  const etendue = max - min || 1;
  const zero = (-min / etendue) * 100;
  return (
    <div role="img" aria-label={titre} style={{ display: 'grid', gridTemplateColumns: 'minmax(110px, 34%) 1fr auto', gap: '6px 8px', alignItems: 'center', fontSize: 12 }}>
      {barres.map(b => {
        const w = b.valeur === null ? 0 : (Math.abs(b.valeur) / etendue) * 100;
        const gauche = b.valeur !== null && b.valeur < 0 ? zero - w : zero;
        const actif = survol === b.cle;
        return (
          <div key={b.cle} style={{ display: 'contents' }} onMouseEnter={() => setSurvol(b.cle)} onMouseLeave={() => setSurvol(null)}>
            <span title={b.libelle} style={{ color: T.text2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: actif ? 600 : 400 }}>{b.libelle}</span>
            <span title={b.info ? `${b.libelle} : ${b.texte} · ${b.info}` : `${b.libelle} : ${b.texte}`}
                  style={{ position: 'relative', height: 18, background: actif ? T.surfaceAlt : 'transparent', borderRadius: 4 }}>
              {min < 0 && <span style={{ position: 'absolute', left: `${zero}%`, top: 0, bottom: 0, width: 1, background: BASE }} />}
              {b.valeur === null
                ? <span style={{ position: 'absolute', left: `${zero}%`, top: 3, fontSize: 11, color: T.text3, paddingLeft: 4 }}>manquant</span>
                : <span style={{ position: 'absolute', left: `${gauche}%`, width: `max(${w}%, 2px)`, top: 3, height: 12,
                    background: b.valeur < 0 ? NEGATIF : SERIE[0], borderRadius: b.valeur < 0 ? '4px 0 0 4px' : '0 4px 4px 0' }} />}
            </span>
            <span style={{ color: T.ink, fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' }}>{b.texte}</span>
          </div>
        );
      })}
    </div>
  );
}

/* ─── Colonnes par mois (une ou deux séries, un seul axe) ──────── */
export type Serie = { nom: string; valeurs: Array<number | null> };

export function ColonnesMois({ mois, series, format, titre }: { mois: string[]; series: Serie[]; format: (v: number | null) => string; titre: string }) {
  const [survol, setSurvol] = useState<number | null>(null);
  const boite = useRef<HTMLDivElement>(null);
  const [largeur, setLargeur] = useState(560);
  useEffect(() => {
    const el = boite.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setLargeur(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Remplit la carte ; en dessous d'une largeur lisible par mois, défilement horizontal.
  const H = 160, L = Math.max(largeur, mois.length * (series.length * 14 + 18)), bas = 20, haut = 8;
  const max = Math.max(1, ...series.flatMap(s => s.valeurs.map(v => (v === null ? 0 : v))));
  const pas = (L - 10) / Math.max(1, mois.length);
  const larg = Math.min(16, (pas - 8) / series.length - 2);
  const y = (v: number) => haut + (H - haut - bas) * (1 - v / max);
  const ticks = [0, 0.5, 1].map(f => max * f);
  const libMois = (m: string) => new Date(m + '-01T00:00:00').toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' });
  return (
    <div>
      {series.length > 1 && (
        <div style={{ display: 'flex', gap: 12, fontSize: 12, color: T.text2, marginBottom: 4 }}>
          {series.map((s, i) => <span key={s.nom}><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: SERIE[i], marginRight: 4 }} />{s.nom}</span>)}
        </div>
      )}
      <div ref={boite} style={{ position: 'relative', overflowX: 'auto' }}>
        <svg role="img" aria-label={titre} width={L} height={H} style={{ display: 'block' }}>
          {ticks.map(t => <line key={t} x1={0} x2={L} y1={y(t)} y2={y(t)} stroke={t === 0 ? BASE : GRILLE} strokeWidth={1} />)}
          {mois.map((m, i) => (
            <g key={m} onMouseEnter={() => setSurvol(i)} onMouseLeave={() => setSurvol(null)}>
              <rect x={5 + i * pas} y={0} width={pas} height={H} fill={survol === i ? T.surfaceAlt : 'transparent'} />
              {series.map((s, k) => {
                const v = s.valeurs[i];
                if (v === null || v <= 0) return null;
                const x = 5 + i * pas + (pas - series.length * (larg + 2)) / 2 + k * (larg + 2);
                const h = Math.max(4, y(0) - y(v));
                return <path key={s.nom} d={`M${x},${y(0)} v${-(h - 4)} q0,-4 4,-4 h${larg - 8} q4,0 4,4 v${h - 4} z`} fill={SERIE[k]} />;
              })}
              <text x={5 + i * pas + pas / 2} y={H - 5} fontSize={10.5} textAnchor="middle" fill={T.text3}>{libMois(m)}</text>
            </g>
          ))}
        </svg>
        {survol !== null && (
          <div style={{ position: 'absolute', top: 0, left: Math.min(L - 180, 5 + survol * pas), background: T.ink, color: '#fff', borderRadius: 6, padding: '6px 8px', fontSize: 11.5, pointerEvents: 'none', minWidth: 150 }}>
            <b>{libMois(mois[survol])}</b>
            {series.map((s, k) => <div key={s.nom}><span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: SERIE[k], marginRight: 4 }} />{s.nom} : {format(s.valeurs[survol])}</div>)}
          </div>
        )}
      </div>
      <div style={{ fontSize: 11, color: T.text3 }}>Échelle : 0 → {format(max)}</div>
    </div>
  );
}
