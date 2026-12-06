'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { adminFetch } from '@/lib/auth-client';
import { T, BADGE, type BadgeTone } from '@/lib/admin-theme';
import { LOCALES, formatEur, type AdminLang } from '@/lib/admin-i18n';
import { minTextCss } from '@/components/SegTabs';
import { erreursReglage, type DemandeReglage } from '@/lib/growth/reglages';
import { TGR } from './i18n';

/* ═══════════════════════════════════════════════════════════════
   CROISSANCE : PIÈCES COMMUNES AUX ÉCRANS

   Bandeau de mode et arrêt général (en haut de chaque page), fenêtre
   qui demande un motif écrit, journal en phrases lisibles, appels à
   l'API /api/growth. Les règles de motif viennent de
   lib/growth/reglages.ts : l'écran les vérifie avant d'envoyer, le
   serveur les revérifie.
   ═══════════════════════════════════════════════════════════════ */

export type CleTGR = keyof typeof TGR & string;
export type Tr = (cle: CleTGR) => string;

export type Moteur = {
  code: string; label: string; level: number; max_level: number; enabled: boolean; simulation: boolean;
  paused_reason?: string | null; updated_by?: string | null; updated_at?: string | null;
};
export type Arret = { scope: string; active: boolean; reason?: string | null; activated_by?: string | null; activated_at?: string | null };
export type Disjoncteur = { code: string; scope: string; state: string; triggered_at?: string | null; reason?: string | null };
export type Budget = {
  id: string; engine?: string | null; label: string; period: string; cap_eur: number | string;
  consumed_eur: number | string; committed_eur: number | string; approved_by?: string | null; approved_at?: string | null; hard_stop: boolean;
};
export type Politique = {
  id: string; code: string; engine: string; action_type: string; level_required: number; constraints: Record<string, unknown>;
  max_per_day: number | null; max_per_week: number | null; valid_from?: string | null; valid_until?: string | null;
  approved_by?: string | null; approved_at?: string | null; active: boolean; version: number;
};
export type Source = {
  source: string; configured: boolean; last_success_at?: string | null; last_error?: string | null;
  last_error_at?: string | null; freshness_days: number;
};
export type Tache = {
  code: string; engine: string; cadence: string; enabled: boolean; last_run_at?: string | null;
  last_status?: string | null; last_message?: string | null; last_duration_ms?: number | null;
};
export type Alerte = { id: string; severity: string; source: string; message: string; subject_ref?: string | null; opened_at: string };
export type Evenement = { id?: number; at: string; actor: string; event: string; action_id?: string | null; details?: any };
export type Etat = {
  mode: 'simulation' | 'production';
  moteurs: Moteur[]; arrets: Arret[]; disjoncteurs: Disjoncteur[]; budgets: Budget[]; politiques: Politique[];
  sources: Source[]; taches: Tache[]; alertes: Alerte[]; actionsOuvertes: Record<string, number>; reglages: Record<string, any>;
};

export { STATUTS_OUVERTS } from '@/lib/growth/etats';

export const TON_STATUT: Record<string, BadgeTone> = {
  proposed: 'amber', approved: 'blue', scheduled: 'blue', executing: 'plum', done: 'green', measuring: 'plum',
  closed: 'gray', rejected: 'gray', failed: 'red', rolled_back: 'orange', expired: 'gray',
};
export const TON_RISQUE: Record<string, BadgeTone> = { R0: 'green', R1: 'blue', R2: 'amber', R3: 'red' };

/* ── Textes ──────────────────────────────────────────────────── */

export const remplir = (s: string, v: Record<string, unknown>) =>
  s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));

/** Libellé d'une valeur codée (statut, risque, motif de refus…) ; la
 *  valeur brute s'affiche si le dictionnaire ne la connaît pas. */
export function tx(t: Tr, prefixe: string, valeur: unknown): string {
  const cle = prefixe + String(valeur ?? '');
  return cle in TGR ? t(cle as CleTGR) : String(valeur ?? '—');
}

/* ── Dates ───────────────────────────────────────────────────── */

export function quand(d: string | null | undefined, lang: AdminLang, t: Tr): string {
  if (!d) return t('jamais');
  const x = new Date(d);
  if (Number.isNaN(+x)) return '—';
  return x.toLocaleString(LOCALES[lang], { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function jour(d: string | null | undefined, lang: AdminLang): string {
  if (!d) return '—';
  const x = new Date(d);
  if (Number.isNaN(+x)) return '—';
  return x.toLocaleDateString(LOCALES[lang], { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function ilYa(d: string | null | undefined, lang: AdminLang): string {
  if (!d) return '';
  const ms = Date.now() - Date.parse(d);
  if (!Number.isFinite(ms)) return '';
  const rtf = new Intl.RelativeTimeFormat(LOCALES[lang], { numeric: 'auto' });
  const min = Math.round(ms / 60_000);
  if (Math.abs(min) < 60) return rtf.format(-min, 'minute');
  const h = Math.round(min / 60);
  if (Math.abs(h) < 48) return rtf.format(-h, 'hour');
  return rtf.format(-Math.round(h / 24), 'day');
}

/** Cadence d'une tâche : daily, weekly:1 (lundi) … weekly:7, monthly:N. */
export function cadenceLisible(c: string, t: Tr, lang: AdminLang): string {
  const h = /^weekly:([1-7])$/.exec(c);
  if (h) {
    // Le 1er janvier 2024 est un lundi : le jour N de la semaine tombe le N.
    const nom = new Date(Date.UTC(2024, 0, Number(h[1]), 12)).toLocaleDateString(LOCALES[lang], { weekday: 'long', timeZone: 'UTC' });
    return remplir(t('cad_weekly'), { jour: nom });
  }
  const m = /^monthly:(\d{1,2})$/.exec(c);
  if (m) return remplir(t('cad_monthly'), { n: m[1] });
  return c === 'daily' ? t('cad_daily') : c;
}

const NOMS_SOURCES: Record<string, string> = {
  gsc: 'Google Search Console', merchant: 'Google Merchant Center', ga4: 'Google Analytics 4',
  ads: 'Google Ads', google_ads: 'Google Ads', stripe: 'Stripe',
};
export const nomSource = (s: string) => NOMS_SOURCES[s] || s;

/* ── Appels à l'API ──────────────────────────────────────────── */

export class ErreurApi extends Error {
  constructor(message: string, public status: number, public champs: string[] = []) { super(message); }
}

export async function appelerApi(url: string, corps?: unknown): Promise<any> {
  const r = await adminFetch(url, corps === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps),
  });
  let d: any = null;
  try { d = await r.json(); } catch { /* réponse sans corps */ }
  if (!r.ok || d?.error) {
    throw new ErreurApi(String(d?.error || `HTTP ${r.status}`), r.status, Array.isArray(d?.champs) ? d.champs : []);
  }
  return d;
}

/** Un changement de gouvernance : vérifié ici avec les règles du serveur,
 *  puis envoyé. Une erreur porte la liste des champs refusés. */
export async function envoyerReglage(d: DemandeReglage): Promise<void> {
  const erreurs = erreursReglage(d);
  if (erreurs.length) throw new ErreurApi('', 400, erreurs);
  await appelerApi('/api/growth/reglages', d);
}

/** Message lisible pour une erreur d'API ou de validation. */
export function messageErreur(e: any, t: Tr): string {
  if (e instanceof ErreurApi) {
    if (e.champs.length) return e.champs.map(c => tx(t, 'champ_', c)).join(' ');
    if (e.status === 409) return t('dejaTraitee');
    if (e.status === 400 && e.message) return `${t('refuseParServeur')} ${e.message}`;
  }
  return String(e?.message || '') || t('erreur');
}

/** Motif nettoyé, ou rien s'il est vide : un motif facultatif absent ne
 *  part pas dans la demande. */
export const motifOuRien = (m: string) => (m.trim() ? { motif: m.trim() } : {});

/* ── Journal en phrases ──────────────────────────────────────── */

export function porteeLisible(scope: string, t: Tr): string {
  if (scope === 'global') return t('porteeGlobale');
  if (scope.startsWith('engine:')) return `${t('porteeMoteur')} ${scope.slice(7)}`;
  if (scope.startsWith('action_type:')) return `${t('porteeType')} ${scope.slice(12)}`;
  return scope;
}

export function acteurLisible(a: string, t: Tr): string {
  if (a === 'system') return t('acteur_system');
  if (a === 'agent') return t('acteur_agent');
  if (a.startsWith('admin:')) return a.slice(6);
  if (a.startsWith('policy:')) return `${t('acteur_policy')} ${a.slice(7)}`;
  if (a.startsWith('job:')) return `${t('acteur_job')} ${a.slice(4)}`;
  return a;
}

function changementsMoteur(d: any, t: Tr): string {
  const av = d?.avant || {};
  const ap = d?.apres || {};
  const out: string[] = [];
  if (ap.level !== undefined && ap.level !== av.level) out.push(remplir(t('ch_niveau'), { avant: av.level ?? '?', apres: ap.level }));
  if (ap.enabled !== undefined && ap.enabled !== av.enabled) out.push(ap.enabled ? t('ch_reactive') : t('ch_pause'));
  if (ap.simulation !== undefined && ap.simulation !== av.simulation) out.push(ap.simulation ? t('ch_simulation') : t('ch_reel'));
  return out.join(', ') || t('ch_aucun');
}

export function phraseJournal(e: Evenement, t: Tr, lang: AdminLang): string {
  const d = e.details || {};
  const f = (cle: CleTGR, v: Record<string, unknown> = {}) => remplir(t(cle), v);
  let p: string;
  switch (e.event) {
    case 'proposed': p = f('ev_proposed', { type: d.action_type ?? '', risque: d.risque ?? '' }); break;
    case 'approved':
      p = d.politique ? f('ev_approved_politique', { politique: d.politique }) : f('ev_approved');
      if (d.commentaire) p += ' ' + f('ev_commentaire', { texte: d.commentaire });
      break;
    case 'rejected': p = f('ev_rejected'); break;
    case 'scheduled': p = f('ev_scheduled'); break;
    case 'executed': p = d.mode === 'simulation' ? f('ev_executed_simulation') : f('ev_executed'); break;
    case 'failed': p = f('ev_failed', { erreur: d.erreur ?? '' }); break;
    case 'rolled_back': p = f('ev_rolled_back'); break;
    case 'measured': p = f('ev_measured'); break;
    case 'decided': p = f('ev_decided'); break;
    case 'expired': p = f('ev_expired'); break;
    case 'edited': p = f('ev_edited'); break;
    case 'blocked_by_guard':
      p = f('ev_blocked', { raison: tx(t, 'refus_', d.motif) });
      if (lang === 'fr' && d.detail) p += ` (${d.detail})`;
      break;
    case 'settings_changed': p = f('ev_settings', { cle: d.key ?? '', version: d.version ?? '' }); break;
    case 'engine_changed': p = f('ev_engine', { moteur: d.moteur ?? '', changements: changementsMoteur(d, t) }); break;
    case 'policy_activated': p = f('ev_policy_on', { politique: d.politique ?? '', date: jour(d.apres?.valid_until, lang) }); break;
    case 'policy_suspended': p = f('ev_policy_off', { politique: d.politique ?? '' }); break;
    case 'budget_changed':
      p = f('ev_budget', { budget: d.budget ?? '', avant: formatEur(d.avant, lang), apres: formatEur(d.apres, lang) });
      break;
    case 'kill_switch_changed': p = f(d.active ? 'ev_arret_on' : 'ev_arret_off', { portee: porteeLisible(String(d.scope ?? ''), t) }); break;
    case 'breaker_triggered': p = f('ev_breaker_on', { code: d.disjoncteur ?? d.code ?? '' }); break;
    case 'breaker_reset': p = f('ev_breaker_reset', { code: d.disjoncteur ?? '' }); break;
    case 'job_failed': p = f('ev_job_failed', { erreur: d.erreur ?? '' }); break;
    default: p = e.event;
  }
  // Pour un blocage, « motif » est un code déjà traduit ci-dessus.
  if (d.motif && e.event !== 'blocked_by_guard') p += ' ' + f('ev_motif', { texte: d.motif });
  return p;
}

/* ── Petits composants ───────────────────────────────────────── */

export function Pastille({ ton, children, title }: { ton: BadgeTone; children: React.ReactNode; title?: string }) {
  return <span className="sc-badge" title={title} style={{ background: BADGE[ton].bg, color: BADGE[ton].fg }}>{children}</span>;
}

export function Section({ id, titre, sous, droite, children }: {
  id: string; titre: string; sous?: React.ReactNode; droite?: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <section className="sc-card gr-section" aria-labelledby={id}>
      <div className="gr-section-head">
        <div style={{ minWidth: 0 }}>
          <h2 id={id} className="gr-section-titre">{titre}</h2>
          {sous && <div className="gr-section-sous">{sous}</div>}
        </div>
        {droite}
      </div>
      {children}
    </section>
  );
}

export function useToast(): [string, (m: string) => void] {
  const [toast, setToast] = useState('');
  const minuterie = useRef<ReturnType<typeof setTimeout> | null>(null);
  const say = (m: string) => {
    setToast(m);
    if (minuterie.current) clearTimeout(minuterie.current);
    minuterie.current = setTimeout(() => setToast(''), 5000);
  };
  return [toast, say];
}

export function ListeJournal({ evenements, t, lang, liens = true }: {
  evenements: Evenement[]; t: Tr; lang: AdminLang; liens?: boolean;
}) {
  return (
    <table className="sc-table sc-stack gr-journal">
      <thead><tr><th style={{ width: 150 }}>{t('quand')}</th><th style={{ width: 190 }}>{t('qui')}</th><th>{t('quoi')}</th></tr></thead>
      <tbody>
        {evenements.map((e, i) => (
          <tr key={e.id ?? `${e.at}-${i}`}>
            <td data-label={t('quand')} className="sc-num">{quand(e.at, lang, t)}</td>
            <td data-label={t('qui')} className="gr-wrap">{acteurLisible(e.actor, t)}</td>
            <td className="sc-stack-main gr-wrap">
              {phraseJournal(e, t, lang)}
              {liens && e.action_id && (
                <> <Link className="gr-lien-action" href={`/admin/croissance/actions?id=${e.action_id}`}>{t('voirAction')}</Link></>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/* ── Fenêtre de confirmation avec motif ───────────────────────── */

export function FenetreMotif({ t, titre, intro, motif, libelleMotif, bouton, ton = 'primaire', pret = true, onValider, onFermer, children }: {
  t: Tr;
  titre: string;
  intro?: React.ReactNode;
  /** « requis » : 3 caractères au moins, comme le serveur. */
  motif: 'requis' | 'facultatif' | 'aucun';
  libelleMotif?: string;
  bouton: string;
  ton?: 'danger' | 'primaire' | 'vert';
  /** Les champs propres à la fenêtre (date, montant…) sont valides. */
  pret?: boolean;
  /** Lève une erreur pour la montrer dans la fenêtre, qui reste ouverte. */
  onValider: (motif: string) => Promise<void>;
  onFermer: () => void;
  children?: React.ReactNode;
}) {
  const [texte, setTexte] = useState('');
  const [occupe, setOccupe] = useState(false);
  const [erreur, setErreur] = useState('');
  const ok = pret && (motif !== 'requis' || texte.trim().length >= 3);

  const fermerRef = useRef(onFermer);
  fermerRef.current = onFermer;
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !occupe) fermerRef.current(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [occupe]);

  async function valider() {
    if (!ok || occupe) return;
    setOccupe(true);
    setErreur('');
    try {
      await onValider(texte.trim());
    } catch (e: any) {
      setErreur(messageErreur(e, t));
    }
    setOccupe(false);
  }

  const classe = ton === 'danger' ? 'sc-btn gr-btn-rouge' : ton === 'vert' ? 'sc-btn sc-btn-green' : 'sc-btn sc-btn-primary';
  return (
    <div className="sc-modal-back" onClick={() => { if (!occupe) onFermer(); }}>
      <div className="sc-modal gr-fenetre" role="dialog" aria-modal="true" aria-label={titre} onClick={e => e.stopPropagation()}>
        <div className="sc-modal-head">
          <div className="gr-fenetre-titre">{titre}</div>
          <button className="sc-iconbtn" onClick={onFermer} aria-label={t('fermer')} disabled={occupe}><span className="ms" aria-hidden="true" style={{ fontSize: 20 }}>close</span></button>
        </div>
        <div className="sc-modal-body" style={{ display: 'grid', gap: 12 }}>
          {intro && <div className="gr-intro">{intro}</div>}
          {children}
          {motif !== 'aucun' && (
            <label className="gr-champ">
              <span>{libelleMotif || (motif === 'requis' ? t('motifRequis') : t('motifFacultatif'))}</span>
              <textarea className="sc-input sc-textarea" rows={3} maxLength={500} value={texte} autoFocus
                        onChange={e => setTexte(e.target.value)} aria-required={motif === 'requis'} />
              {motif === 'requis' && <span className="gr-aide">{t('motifAide')}</span>}
            </label>
          )}
          {erreur && <div className="gr-erreur" role="alert">{erreur}</div>}
        </div>
        <div className="sc-modal-foot">
          <button className="sc-btn sc-btn-secondary" onClick={onFermer} disabled={occupe}>{t('annuler')}</button>
          <button className={classe} onClick={valider} disabled={!ok || occupe}>{occupe ? '…' : bouton}</button>
        </div>
      </div>
    </div>
  );
}

/* ── Bandeau : mode et arrêt général, en haut de chaque page ──── */

export function BandeauCroissance({ etat, t, lang, onChange, say }: {
  etat: Etat | null; t: Tr; lang: AdminLang; onChange: () => void; say: (m: string) => void;
}) {
  const [fenetre, setFenetre] = useState<'arreter' | 'lever' | null>(null);
  if (!etat) return <div className="gr-bandeaux"><div className="sc-skel" style={{ height: 64 }} /></div>;

  const general = etat.arrets.find(a => a.scope === 'global');
  const arretActif = !!general?.active;
  const production = etat.mode === 'production';
  const enReel = etat.moteurs.filter(m => !m.simulation).map(m => m.code);

  let texteMode: string;
  if (!production) {
    texteMode = t('modeSimuTexte') + (enReel.length ? ' ' + remplir(t('modeSimuPrets'), { liste: enReel.join(', ') }) : '');
  } else {
    texteMode = enReel.length ? t('modeProdTexte') + ' ' + remplir(t('modeProdMoteurs'), { liste: enReel.join(', ') }) : t('modeProdTousSimu');
  }

  return (
    <div className="gr-bandeaux">
      {arretActif && (
        <div className="gr-arret-actif" role="alert">
          <span className="ms ms-fill" style={{ fontSize: 26 }} aria-hidden="true">front_hand</span>
          <div className="gr-aa-texte">
            <div style={{ fontWeight: 700, fontSize: 14 }}>{t('arretActifTitre')}</div>
            <div>{remplir(t('arretActifTexte'), {
              quand: quand(general?.activated_at, lang, t), qui: general?.activated_by || '—', motif: general?.reason || '—',
            })}</div>
          </div>
          <button className="sc-btn sc-btn-secondary" onClick={() => setFenetre('lever')}>{t('leverArret')}</button>
        </div>
      )}
      <div className="gr-ligne">
        <div className={`gr-mode ${production ? 'prod' : 'simu'}`} role="status">
          <span className="ms" aria-hidden="true">{production ? 'warning' : 'science'}</span>
          <div style={{ minWidth: 0 }}>
            <div className="gr-mode-titre">{production ? t('modeProdTitre') : t('modeSimuTitre')}</div>
            <div className="gr-mode-texte">{texteMode}</div>
          </div>
        </div>
        {!arretActif && (
          <button className="gr-gros-arret" onClick={() => setFenetre('arreter')}>
            <span className="gr-ga-l1"><span className="ms ms-fill" aria-hidden="true">front_hand</span>{t('arretGeneral')}</span>
            <span className="gr-ga-l2">{t('arretGeneralSous')}</span>
          </button>
        )}
      </div>

      {fenetre === 'arreter' && (
        <FenetreMotif t={t} titre={t('arretGeneral')} intro={t('arretIntro')} motif="requis" bouton={t('toutArreter')} ton="danger"
          onFermer={() => setFenetre(null)}
          onValider={async motif => {
            await envoyerReglage({ type: 'arret', scope: 'global', active: true, motif });
            setFenetre(null);
            say(t('arretPose'));
            onChange();
          }} />
      )}
      {fenetre === 'lever' && (
        <FenetreMotif t={t} titre={t('leverArret')} intro={t('leverIntro')} motif="facultatif" bouton={t('leverArret')}
          onFermer={() => setFenetre(null)}
          onValider={async motif => {
            await envoyerReglage({ type: 'arret', scope: 'global', active: false, ...motifOuRien(motif) });
            setFenetre(null);
            say(t('arretLeve'));
            onChange();
          }} />
      )}
    </div>
  );
}

/** Politiques actives et budgets d'un moteur : ce qu'il aura le droit
 *  de faire, affiché avant de le monter en niveau ou de le sortir de la
 *  simulation. */
export function ResumeGarde({ etat, code, t, lang }: { etat: Etat; code: string; t: Tr; lang: AdminLang }) {
  const pols = etat.politiques.filter(p => p.engine === code && p.active);
  const buds = etat.budgets.filter(b => b.engine === code || !b.engine);
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div>
        <div className="gr-sous-titre">{t('politiquesActives')}</div>
        {pols.length ? (
          <ul className="gr-liste">
            {pols.map(p => <li key={p.id}>{p.id} · {p.action_type} · {remplir(t('jusquAu'), { date: jour(p.valid_until, lang) })}</li>)}
          </ul>
        ) : <div className="gr-note">{t('aucunePolitiqueMoteur')}</div>}
      </div>
      {!!buds.length && (
        <div>
          <div className="gr-sous-titre">{t('budgets')}</div>
          <ul className="gr-liste">
            {buds.map(b => (
              <li key={b.id}>
                {b.label} : {formatEur(b.cap_eur, lang)}
                {Number(b.cap_eur) > 0 ? ` (${remplir(t('dontConsomme'), { n: formatEur(b.consumed_eur, lang) })})` : ` · ${t('zeroEuro')}`}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/* ── Feuille de style commune ─────────────────────────────────── */

export const GR_CSS = `
  .gr-pile { display: grid; gap: 12px; }
  .gr-bandeaux { display: grid; gap: 10px; margin-bottom: 14px; }
  .gr-ligne { display: flex; gap: 10px; align-items: stretch; }
  .gr-mode { flex: 1; min-width: 0; display: flex; gap: 12px; align-items: flex-start; padding: 12px 15px; border-radius: 10px; border: 1px solid; }
  .gr-mode.simu { background: ${BADGE.blue.bg}; border-color: #CBD8E8; color: ${BADGE.blue.fg}; }
  .gr-mode.prod { background: ${BADGE.orange.bg}; border: 2px solid ${T.orange}; color: ${T.orange}; }
  .gr-mode > .ms { font-size: 22px; margin-top: 1px; }
  .gr-mode-titre { font-size: 13px; font-weight: 700; }
  .gr-mode-texte { font-size: 12px; line-height: 1.45; margin-top: 2px; color: ${T.text2}; }
  .gr-gros-arret { flex: 0 0 auto; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; min-width: 180px; padding: 10px 18px; border: none; border-radius: 10px; background: ${T.red}; color: #fff; cursor: pointer; font: inherit; }
  .gr-gros-arret:hover { background: #962F25; }
  .gr-ga-l1 { display: flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 700; letter-spacing: .2px; }
  .gr-ga-l1 .ms { font-size: 21px; }
  .gr-ga-l2 { font-size: 11px; opacity: .88; }
  .gr-arret-actif { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; padding: 12px 15px; border-radius: 10px; background: ${T.red}; color: #fff; }
  .gr-aa-texte { flex: 1 1 260px; min-width: 0; font-size: 12.5px; line-height: 1.45; overflow-wrap: anywhere; }
  .gr-btn-rouge { background: ${T.red}; color: #fff; border: none; }
  .gr-btn-rouge:hover { background: #962F25; }
  .gr-section { overflow: hidden; }
  .gr-section-head { padding: 12px 15px; border-bottom: 1px solid ${T.border}; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .gr-section-titre { font-size: 12.5px; font-weight: 600; color: ${T.ink}; }
  .gr-section-sous { font-size: 11.5px; color: ${T.text3}; margin-top: 2px; line-height: 1.4; }
  .gr-sous-titre { font-size: 11.5px; font-weight: 600; color: ${T.text2b}; margin-bottom: 4px; }
  .gr-wrap { overflow-wrap: anywhere; }
  .gr-petit { font-size: 11px; color: ${T.muted}; }
  .gr-code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 11.5px; font-weight: 600; background: ${T.surfaceAlt}; border: 1px solid ${T.border}; border-radius: 5px; padding: 1px 6px; color: ${T.ink}; }
  .gr-intro { font-size: 12.5px; color: ${T.text2}; line-height: 1.5; display: grid; gap: 8px; }
  .gr-note { font-size: 12px; line-height: 1.45; padding: 9px 12px; border-radius: 8px; background: ${BADGE.amber.bg}; color: ${BADGE.amber.fg}; }
  .gr-note.info { background: ${BADGE.blue.bg}; color: ${BADGE.blue.fg}; }
  .gr-erreur { font-size: 12.5px; padding: 9px 12px; border-radius: 8px; background: ${BADGE.red.bg}; color: ${BADGE.red.fg}; overflow-wrap: anywhere; }
  .gr-champ { display: grid; gap: 5px; font-size: 11.5px; font-weight: 600; color: ${T.text2b}; }
  .gr-champs { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
  .gr-aide { font-weight: 400; color: ${T.muted}; font-size: 11px; line-height: 1.4; }
  .gr-pre { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 11.5px; background: ${T.surfaceAlt}; border: 1px solid ${T.border}; border-radius: 6px; padding: 8px 10px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 320px; overflow: auto; color: ${T.text2}; }
  .gr-liste { margin: 0; padding-left: 18px; font-size: 12.5px; color: ${T.text2}; line-height: 1.5; }
  .gr-tuiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 8px; padding: 12px 15px; }
  .gr-tuile { display: block; padding: 10px 12px; border: 1px solid ${T.border}; border-radius: 8px; text-decoration: none; color: ${T.ink}; background: #fff; }
  .gr-tuile:hover { background: ${T.rowHover}; border-color: ${T.borderField}; }
  .gr-tuile.vide { color: ${T.muted}; }
  .gr-tuile-n { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .gr-tuile-l { font-size: 11.5px; color: ${T.text2b}; margin-top: 2px; }
  .gr-lien { background: none; border: none; padding: 0; font: inherit; color: ${T.ink}; text-align: left; cursor: pointer; font-weight: 600; }
  .gr-lien:hover { text-decoration: underline; }
  .gr-lien-action { color: var(--accent); white-space: nowrap; font-weight: 500; }
  .gr-controle { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .gr-mini { padding: 4px 10px; font-size: 11.5px; }
  .gr-select-niveau { width: 240px; max-width: 100%; }
  .gr-fenetre { max-width: 540px; }
  .gr-fenetre-titre { font-size: 14.5px; font-weight: 600; color: ${T.ink}; }
  .gr-registre { display: grid; grid-template-columns: 190px minmax(0, 1fr); gap: 9px 14px; font-size: 12.5px; }
  .gr-registre dt { color: ${T.muted}; font-weight: 600; font-size: 11.5px; padding-top: 1px; }
  .gr-registre dd { margin: 0; color: ${T.text2}; overflow-wrap: anywhere; min-width: 0; line-height: 1.45; }
  .gr-vide { padding: 22px 15px; color: ${T.muted}; font-size: 12.5px; line-height: 1.5; }
  .gr-fiche { max-width: 780px; }
  .gr-filtres { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-bottom: 12px; }
  .gr-filtres .sc-filters { flex: 1 1 auto; min-width: 0; }
  .gr-filtre-moteur { width: auto; min-width: 200px; }
  .gr-onglets { margin: 0 0 14px; border-bottom: 1px solid ${T.border}; }
  .gr-ajout { display: flex; gap: 10px; align-items: flex-end; flex-wrap: wrap; padding: 12px 15px; border-top: 1px solid ${T.borderFaint}; }

  @media screen and (max-width: 899px) {
    .gr-ligne { flex-direction: column; }
    .gr-gros-arret { width: 100%; min-height: 58px; }
    .gr-mode-titre { font-size: 14.5px; }
    .gr-mode-texte { font-size: 13.5px; }
    .gr-aa-texte { font-size: 14px; }
    .gr-arret-actif .sc-btn { width: 100%; justify-content: center; }
    .gr-section-titre { font-size: 14px; }
    .gr-section-sous, .gr-sous-titre { font-size: 12.5px; }
    .gr-petit { font-size: 12.5px; }
    .gr-intro, .gr-liste { font-size: 14px; }
    .gr-note, .gr-erreur { font-size: 13.5px; }
    .gr-champ { font-size: 13px; }
    .gr-aide { font-size: 12.5px; }
    .gr-pre { font-size: 12.5px; }
    .gr-code { font-size: 13px; }
    .gr-mini { min-height: 44px; padding: 10px 14px; font-size: 14px; }
    .gr-controle { justify-content: flex-end; }
    .sc-modal-body > .gr-controle { justify-content: flex-start; }
    .gr-tuiles { grid-template-columns: repeat(2, minmax(0, 1fr)); padding: 12px; }
    .gr-tuile-l { font-size: 13px; }
    .gr-registre { grid-template-columns: minmax(0, 1fr); gap: 2px; }
    .gr-registre dt { font-size: 12px; }
    .gr-registre dd { font-size: 14px; margin-bottom: 10px; }
    .gr-fenetre, .gr-fiche { max-width: none; }
    .gr-fenetre-titre { font-size: 16px; }
    /* Une seule ligne de flex : sinon la rangée de puces, qui défile
       d'elle-même, s'élargit à sa longueur et fait déborder l'écran. */
    .gr-filtres { flex-direction: column; align-items: stretch; flex-wrap: nowrap; }
    .gr-filtres .sc-filters { width: 100%; }
    .gr-filtres .sc-chip { min-height: 44px; }
    .gr-filtre-moteur { width: 100%; min-width: 0; }
    .gr-ajout { padding: 12px; }
    .gr-ajout .sc-btn { flex: 1 1 100%; justify-content: center; }
    .gr-vide { font-size: 14px; }
    /* Journal : la phrase en tête de carte, l'heure et l'auteur dessous. */
    .gr-journal tr, .gr-titre-dabord tr { display: flex !important; flex-direction: column; }
    .gr-journal td.sc-stack-main, .gr-titre-dabord td.sc-stack-main { order: -1; }
    .gr-journal td.sc-stack-main { font-size: 14px; font-weight: 500; }
  }
  ${minTextCss('.gr-racine')}
`;
