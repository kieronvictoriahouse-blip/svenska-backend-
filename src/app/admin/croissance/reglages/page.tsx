'use client';
import { useEffect, useState } from 'react';
import { LOCALES, formatEur, useT, type AdminLang } from '@/lib/admin-i18n';
import SegTabs from '@/components/SegTabs';
import type { DemandeReglage } from '@/lib/growth/reglages';
import { TGR } from '../i18n';
import {
  BandeauCroissance, FenetreMotif, GR_CSS, ListeJournal, Pastille, Section,
  appelerApi, envoyerReglage, jour, messageErreur, motifOuRien, porteeLisible, quand, remplir, tx, useToast,
  type Arret, type Budget, type Disjoncteur, type Etat, type Evenement, type Politique, type Tr,
} from '../commun';

/* ═══════════════════════════════════════════════════════════════
   CROISSANCE : RÉGLAGES SANS CODE

   Politiques (autorisations datées), budgets (0 € par défaut), arrêts
   par moteur et par type d'action, disjoncteurs, réglages chiffrés, et
   le journal complet. Chaque changement passe par /api/growth/reglages,
   qui le valide et le journalise ; un motif écrit est demandé partout
   où le serveur l'exige.
   ═══════════════════════════════════════════════════════════════ */

type Onglet = 'politiques' | 'budgets' | 'arrets' | 'valeurs' | 'journal';
const ONGLETS: Array<{ key: Onglet; icon: string }> = [
  { key: 'politiques', icon: 'policy' },
  { key: 'budgets', icon: 'savings' },
  { key: 'arrets', icon: 'front_hand' },
  { key: 'valeurs', icon: 'tune' },
  { key: 'journal', icon: 'history' },
];

/* Réglages chiffrés connus, avec leurs bornes raisonnables. Les autres
   clés s'affichent en lecture seule : elles auront leur propre écran. */
const VALEURS = [
  { cle: 'file.max_validations_semaine', nom: 'v_maxValidations', aide: 'v_maxValidationsAide', min: 1, max: 100, entier: true, unite: '' },
  { cle: 'score.cout_plancher_eur', nom: 'v_coutPlancher', aide: 'v_coutPlancherAide', min: 0.5, max: 1000, entier: false, unite: '€' },
  { cle: 'orchestrateur.budget_ms', nom: 'v_budgetMs', aide: 'v_budgetMsAide', min: 10_000, max: 280_000, entier: true, unite: 'ms' },
] as const;
type Valeur = (typeof VALEURS)[number];

const JOUR_MS = 86_400_000;
const isoJour = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const quotaOk = (v: string) => v.trim() === '' || /^\d{1,5}$/.test(v.trim());
const quotaVal = (v: string) => (v.trim() === '' ? null : Number(v.trim()));

type Fenetre =
  | { type: 'politique'; p: Politique; mode: 'activer' | 'quotas' | 'suspendre' }
  | { type: 'budget'; b: Budget }
  | { type: 'arret'; scope: string; active: boolean }
  | { type: 'disjoncteur'; d: Disjoncteur }
  | { type: 'valeur'; v: Valeur };

export default function ReglagesCroissancePage() {
  const { t, lang } = useT(TGR);
  const [etat, setEtat] = useState<Etat | null>(null);
  const [erreur, setErreur] = useState('');
  const [onglet, setOnglet] = useState<Onglet>('politiques');
  const [fenetre, setFenetre] = useState<Fenetre | null>(null);
  const [nouveauType, setNouveauType] = useState('');
  const [toast, say] = useToast();

  async function charger() {
    try { setEtat(await appelerApi('/api/growth/etat')); setErreur(''); }
    catch (e: any) { setErreur(messageErreur(e, t)); }
  }
  useEffect(() => {
    const o = new URLSearchParams(window.location.search).get('onglet');
    if (o && ONGLETS.some(x => x.key === o)) setOnglet(o as Onglet);
    charger();
  }, []);

  function changerOnglet(o: Onglet) {
    setOnglet(o);
    const q = new URLSearchParams(window.location.search);
    q.set('onglet', o);
    window.history.replaceState(window.history.state, '', `?${q}`);
  }

  const fait = async (msg: string) => { setFenetre(null); say(msg); await charger(); };

  const arret = (scope: string): Arret | undefined => etat?.arrets.find(a => a.scope === scope);
  const typesAction = Array.from(new Set([
    ...(etat?.politiques || []).map(p => p.action_type),
    ...(etat?.arrets || []).filter(a => a.scope.startsWith('action_type:')).map(a => a.scope.slice(12)),
  ])).sort();
  const nouveauTypeOk = /^[a-z0-9_.]+$/.test(nouveauType.trim());

  /* ── Une ligne d'arrêt (moteur ou type d'action) ─────────────── */
  const ligneArret = (scope: string, titre: React.ReactNode) => {
    const a = arret(scope);
    return (
      <tr key={scope}>
        <td className="sc-stack-main">{titre}</td>
        <td data-label={t('etat')} className="gr-wrap">
          {a?.active ? (
            <div>
              <Pastille ton="red">{t('arrete')}</Pastille>
              <div className="gr-petit">{remplir(t('arretPar'), { quand: quand(a.activated_at, lang, t), qui: a.activated_by || '—' })}</div>
              {a.reason && <div className="gr-petit">{t('motif')} : {a.reason}</div>}
            </div>
          ) : <Pastille ton="green">{t('enMarche')}</Pastille>}
        </td>
        <td className="sc-stack-actions" style={{ textAlign: 'right' }}>
          {a?.active
            ? <button className="sc-btn sc-btn-secondary gr-mini" onClick={() => setFenetre({ type: 'arret', scope, active: false })}>{t('leverArret')}</button>
            : <button className="sc-btn sc-btn-danger gr-mini" onClick={() => setFenetre({ type: 'arret', scope, active: true })}>{t('arreter')}</button>}
        </td>
      </tr>
    );
  };

  function contenu() {
    if (!etat) return null;
    switch (onglet) {
      /* ── Politiques ─────────────────────────────────────────── */
      case 'politiques': return (
        <Section id="gr-politiques" titre={t('politiques')} sous={t('politiquesSous')}>
          {!etat.politiques.length ? <div className="gr-vide">{t('aucunePolitique')}</div> : (
            <table className="sc-table sc-stack">
              <thead><tr><th>{t('politique')}</th><th>{t('etat')}</th><th>{t('quotas')}</th><th /></tr></thead>
              <tbody>
                {etat.politiques.map(p => {
                  const m = etat.moteurs.find(x => x.code === p.engine);
                  const niveauBas = !!m && m.level < Math.max(3, p.level_required);
                  const expiree = p.active && !!p.valid_until && Date.parse(p.valid_until) <= Date.now();
                  return (
                    <tr key={p.id}>
                      <td className="sc-stack-main gr-wrap">
                        <span className="gr-code">{p.id}</span> {tx(t, 'pol_', p.id) !== p.id ? tx(t, 'pol_', p.id) : p.code}
                        <div className="gr-petit" style={{ fontWeight: 400 }}>
                          {p.engine}{m && m.label !== p.engine ? ` · ${m.label}` : ''} · {p.action_type} · {remplir(t('niveauRequis'), { n: p.level_required })}
                        </div>
                        {niveauBas && <div className="gr-petit" style={{ fontWeight: 400, color: '#8A5B08' }}>{remplir(t('politiqueNiveauBas'), { code: p.engine, n: m!.level, requis: Math.max(3, p.level_required) })}</div>}
                        {!!Object.keys(p.constraints || {}).length && (
                          <details style={{ fontWeight: 400, marginTop: 4 }}>
                            <summary className="gr-petit" style={{ cursor: 'pointer' }}>{t('contraintes')}</summary>
                            <pre className="gr-pre" style={{ marginTop: 4 }}>{JSON.stringify(p.constraints, null, 2)}</pre>
                          </details>
                        )}
                      </td>
                      <td data-label={t('etat')} className="gr-wrap">
                        <div>
                          {p.active
                            ? <Pastille ton={expiree ? 'amber' : 'green'}>{expiree ? t('expiree') : remplir(t('activeJusquau'), { date: jour(p.valid_until, lang) })}</Pastille>
                            : <Pastille ton="gray">{t('inactive')}</Pastille>}
                          {p.approved_by && p.active && <div className="gr-petit">{remplir(t('approuveePar'), { qui: p.approved_by, quand: jour(p.approved_at, lang), v: p.version })}</div>}
                        </div>
                      </td>
                      <td data-label={t('quotas')}>
                        {remplir(t('parJour'), { n: p.max_per_day ?? '∞' })} · {remplir(t('parSemaine'), { n: p.max_per_week ?? '∞' })}
                      </td>
                      <td className="sc-stack-actions" style={{ textAlign: 'right' }}>
                        <span className="gr-controle">
                          <button className="sc-btn sc-btn-secondary gr-mini" onClick={() => setFenetre({ type: 'politique', p, mode: 'quotas' })}>{t('quotas')}</button>
                          {p.active
                            ? <button className="sc-btn sc-btn-danger gr-mini" onClick={() => setFenetre({ type: 'politique', p, mode: 'suspendre' })}>{t('suspendre')}</button>
                            : <button className="sc-btn sc-btn-primary gr-mini" onClick={() => setFenetre({ type: 'politique', p, mode: 'activer' })}>{t('activer')}</button>}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Section>
      );

      /* ── Budgets ────────────────────────────────────────────── */
      case 'budgets': return (
        <Section id="gr-budgets" titre={t('budgets')} sous={t('budgetsSous')}>
          {!etat.budgets.length ? <div className="gr-vide">{t('aucunBudget')}</div> : (
            <table className="sc-table sc-stack">
              <thead><tr><th>{t('budget')}</th><th className="sc-right">{t('plafond')}</th><th className="sc-right">{t('consomme')}</th><th className="sc-right">{t('engage')}</th><th>{t('approuve')}</th><th /></tr></thead>
              <tbody>
                {etat.budgets.map(b => (
                  <tr key={b.id}>
                    <td className="sc-stack-main gr-wrap">
                      {b.label}
                      <div className="gr-petit" style={{ fontWeight: 400 }}>
                        <span className="gr-code">{b.id}</span> {b.engine || t('tousMoteursCourt')} · {tx(t, 'periode_', b.period)}{b.hard_stop ? ` · ${t('arretNet')}` : ''}
                      </div>
                    </td>
                    <td data-label={t('plafond')} className="sc-right sc-num">
                      <div>
                        <strong>{formatEur(b.cap_eur, lang)}</strong>
                        {Number(b.cap_eur) === 0 && <div className="gr-petit">{t('zeroEuro')}</div>}
                      </div>
                    </td>
                    <td data-label={t('consomme')} className="sc-right sc-num">{formatEur(b.consumed_eur, lang)}</td>
                    <td data-label={t('engage')} className="sc-right sc-num">{formatEur(b.committed_eur, lang)}</td>
                    <td data-label={t('approuve')} className="gr-wrap">{b.approved_by ? `${b.approved_by} · ${jour(b.approved_at, lang)}` : '—'}</td>
                    <td className="sc-stack-actions" style={{ textAlign: 'right' }}>
                      <button className="sc-btn sc-btn-secondary gr-mini" onClick={() => setFenetre({ type: 'budget', b })}>{t('modifierPlafond')}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
      );

      /* ── Arrêts et disjoncteurs ─────────────────────────────── */
      case 'arrets': return (
        <div className="gr-pile">
          <div className={`gr-note${arret('global')?.active ? '' : ' info'}`}>
            {arret('global')?.active ? t('arretGeneralEnPlace') : t('arretGeneralLeve')}
          </div>
          <Section id="gr-arrets-moteurs" titre={t('arretsMoteurs')} sous={t('arretsMoteursSous')}>
            <table className="sc-table sc-stack">
              <thead><tr><th>{t('moteur')}</th><th>{t('etat')}</th><th /></tr></thead>
              <tbody>{etat.moteurs.map(m => ligneArret(`engine:${m.code}`, <><span className="gr-code">{m.code}</span> {m.label}</>))}</tbody>
            </table>
          </Section>
          <Section id="gr-arrets-types" titre={t('arretsTypes')} sous={t('arretsTypesSous')}>
            {!!typesAction.length && (
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('typeAction')}</th><th>{t('etat')}</th><th /></tr></thead>
                <tbody>{typesAction.map(ty => ligneArret(`action_type:${ty}`, <span className="gr-code">{ty}</span>))}</tbody>
              </table>
            )}
            <form className="gr-ajout" onSubmit={e => { e.preventDefault(); if (nouveauTypeOk) setFenetre({ type: 'arret', scope: `action_type:${nouveauType.trim()}`, active: true }); }}>
              <label className="gr-champ" style={{ flex: '1 1 220px' }}>
                <span>{t('autreType')}</span>
                <input className="sc-input" value={nouveauType} onChange={e => setNouveauType(e.target.value.toLowerCase())}
                       placeholder="seo.title" autoComplete="off" autoCapitalize="off" spellCheck={false} />
              </label>
              <button type="submit" className="sc-btn sc-btn-danger" disabled={!nouveauTypeOk}>{t('arreter')}</button>
            </form>
          </Section>
          <Section id="gr-disjoncteurs" titre={t('disjoncteurs')} sous={t('disjoncteursSous')}>
            {!etat.disjoncteurs.length ? <div className="gr-vide">{t('aucunDisjoncteur')}</div> : (
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('disjoncteur')}</th><th>{t('etat')}</th><th>{t('cause')}</th><th /></tr></thead>
                <tbody>
                  {etat.disjoncteurs.map(d => {
                    const coupe = d.state === 'déclenché';
                    return (
                      <tr key={d.code}>
                        <td className="sc-stack-main gr-wrap">
                          <span className="gr-code">{d.code}</span>
                          <div className="gr-petit" style={{ fontWeight: 400 }}>{porteeLisible(d.scope, t)}</div>
                        </td>
                        <td data-label={t('etat')}>
                          <div>
                            <Pastille ton={coupe ? 'red' : 'green'}>{coupe ? t('declenche') : t('arme')}</Pastille>
                            {coupe && d.triggered_at && <div className="gr-petit">{quand(d.triggered_at, lang, t)}</div>}
                          </div>
                        </td>
                        <td data-label={t('cause')} className="gr-wrap">{coupe ? (d.reason || '—') : <span className="gr-petit">{t('enVeille')}</span>}</td>
                        <td className="sc-stack-actions" style={{ textAlign: 'right' }}>
                          {coupe && <button className="sc-btn sc-btn-primary gr-mini" onClick={() => setFenetre({ type: 'disjoncteur', d })}>{t('rearmer')}</button>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </Section>
        </div>
      );

      /* ── Réglages chiffrés ──────────────────────────────────── */
      case 'valeurs': {
        const connues = new Set<string>(VALEURS.map(v => v.cle));
        const autres = Object.keys(etat.reglages || {}).filter(k => !connues.has(k)).sort();
        return (
          <div className="gr-pile">
            <Section id="gr-valeurs" titre={t('valeurs')} sous={t('valeursSous')}>
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('reglage')}</th><th className="sc-right">{t('valeur')}</th><th /></tr></thead>
                <tbody>
                  {VALEURS.map(v => {
                    const val = etat.reglages?.[v.cle];
                    return (
                      <tr key={v.cle}>
                        <td className="sc-stack-main gr-wrap">
                          {t(v.nom)}
                          <div className="gr-petit" style={{ fontWeight: 400 }}>{t(v.aide)}</div>
                          <div className="gr-petit" style={{ fontWeight: 400 }}><span className="gr-code">{v.cle}</span></div>
                        </td>
                        <td data-label={t('valeur')} className="sc-right sc-num">
                          <div>
                            <strong>{val == null ? '—' : `${Number(val).toLocaleString(LOCALES[lang])}${v.unite ? ' ' + v.unite : ''}`}</strong>
                            {v.cle === 'orchestrateur.budget_ms' && val != null && <div className="gr-petit">{remplir(t('enSecondes'), { s: Math.round(Number(val) / 1000) })}</div>}
                          </div>
                        </td>
                        <td className="sc-stack-actions" style={{ textAlign: 'right' }}>
                          <button className="sc-btn sc-btn-secondary gr-mini" onClick={() => setFenetre({ type: 'valeur', v })}>{t('modifier')}</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Section>
            <Section id="gr-autres" titre={t('autresReglages')} sous={t('autresReglagesSous')}>
              {!autres.length ? <div className="gr-vide">{t('aucunAutreReglage')}</div> : (
                <div style={{ padding: '12px 15px', display: 'grid', gap: 8 }}>
                  {autres.map(k => (
                    <details key={k}>
                      <summary style={{ cursor: 'pointer' }}><span className="gr-code">{k}</span></summary>
                      <pre className="gr-pre" style={{ marginTop: 6 }}>{JSON.stringify(etat.reglages[k], null, 2)}</pre>
                    </details>
                  ))}
                </div>
              )}
            </Section>
          </div>
        );
      }

      default: return null; // le journal se charge seul, plus bas
    }
  }

  /* ── Fenêtres ───────────────────────────────────────────────── */
  function fenetreOuverte() {
    if (!fenetre || !etat) return null;
    const fermer = () => setFenetre(null);
    switch (fenetre.type) {
      case 'politique': return <FenetrePolitique p={fenetre.p} mode={fenetre.mode} etat={etat} t={t} lang={lang} onFermer={fermer} onFait={fait} />;
      case 'budget': return <FenetreBudget b={fenetre.b} t={t} lang={lang} onFermer={fermer} onFait={fait} />;
      case 'valeur': return <FenetreValeur v={fenetre.v} actuelle={etat.reglages?.[fenetre.v.cle]} t={t} lang={lang} onFermer={fermer} onFait={fait} />;
      case 'disjoncteur': {
        const d = fenetre.d;
        return (
          <FenetreMotif t={t} titre={remplir(t('rearmerTitre'), { code: d.code })} intro={t('rearmerIntro')} motif="requis" bouton={t('rearmer')}
            onFermer={fermer}
            onValider={async motif => { await envoyerReglage({ type: 'disjoncteur', code: d.code, motif }); await fait(t('enregistre')); }} />
        );
      }
      case 'arret': {
        const { scope, active } = fenetre;
        const portee = porteeLisible(scope, t);
        return active ? (
          <FenetreMotif t={t} titre={remplir(t('arreterTitre'), { portee })} intro={t('arreterIntro')} motif="requis" bouton={t('arreter')} ton="danger"
            onFermer={fermer}
            onValider={async motif => {
              await envoyerReglage({ type: 'arret', scope, active: true, motif });
              setNouveauType('');
              await fait(t('enregistre'));
            }} />
        ) : (
          <FenetreMotif t={t} titre={remplir(t('leverTitre'), { portee })} intro={t('leverCibleIntro')} motif="facultatif" bouton={t('leverArret')}
            onFermer={fermer}
            onValider={async motif => { await envoyerReglage({ type: 'arret', scope, active: false, ...motifOuRien(motif) }); await fait(t('enregistre')); }} />
        );
      }
    }
  }

  return (
    <div className="gr-racine">
      <style dangerouslySetInnerHTML={{ __html: GR_CSS }} />
      <div className="sc-head">
        <div style={{ maxWidth: 780 }}>
          <h1 className="sc-title">{t('titreReglages')}</h1>
          <div className="sc-sub">{t('sousTitreReglages')}</div>
        </div>
        <div className="sc-actions">
          <button className="sc-btn sc-btn-secondary" onClick={charger}><span className="ms" aria-hidden="true">refresh</span>{t('actualiser')}</button>
        </div>
      </div>

      <BandeauCroissance etat={etat} t={t} lang={lang} onChange={charger} say={say} />

      {/* Ordinateur : onglets soulignés ; téléphone : les cinq d'un coup. */}
      <div className="sc-tabstrip sc-hide-mobile gr-onglets" role="tablist" aria-label={t('sectionsReglages')}>
        {ONGLETS.map(o => (
          <button key={o.key} type="button" role="tab" aria-selected={onglet === o.key} className={onglet === o.key ? 'on' : ''}
                  onClick={() => changerOnglet(o.key)}>{tx(t, 'onglet_', o.key)}</button>
        ))}
      </div>
      <div className="sc-only-mobile" style={{ marginBottom: 12 }}>
        <SegTabs label={t('sectionsReglages')} value={onglet} onChange={changerOnglet}
                 tabs={ONGLETS.map(o => ({ key: o.key, label: tx(t, 'onglet_', o.key), icon: o.icon }))} />
      </div>

      {erreur && <div className="gr-erreur" role="alert" style={{ marginBottom: 12 }}>{erreur}</div>}
      {onglet === 'journal'
        ? <JournalPagine t={t} lang={lang} />
        : etat ? contenu() : !erreur && <div className="sc-skel" style={{ height: 220 }} />}

      {fenetreOuverte()}
      {toast && <div className="sc-toast" role="status">{toast}</div>}
    </div>
  );
}

/* ── Politique : activer (échéance + motif), quotas, suspendre ──── */

function FenetrePolitique({ p, mode, etat, t, lang, onFermer, onFait }: {
  p: Politique; mode: 'activer' | 'quotas' | 'suspendre'; etat: Etat; t: Tr; lang: AdminLang;
  onFermer: () => void; onFait: (msg: string) => Promise<void>;
}) {
  const demain = isoJour(new Date(Date.now() + JOUR_MS));
  const dansUnAn = isoJour(new Date(Date.now() + 365 * JOUR_MS));
  // Modifier les quotas d'une politique active la ré-approuve : échéance et motif redemandés.
  const reactive = mode === 'activer' || (mode === 'quotas' && p.active);
  const finActuelle = p.valid_until ? isoJour(new Date(p.valid_until)) : '';
  const [fin, setFin] = useState(() =>
    mode === 'quotas' && finActuelle >= demain && finActuelle <= dansUnAn ? finActuelle : isoJour(new Date(Date.now() + 182 * JOUR_MS)));
  const [parJour, setParJour] = useState(p.max_per_day == null ? '' : String(p.max_per_day));
  const [parSemaine, setParSemaine] = useState(p.max_per_week == null ? '' : String(p.max_per_week));
  const finOk = !reactive || (fin >= demain && fin <= dansUnAn);
  const m = etat.moteurs.find(x => x.code === p.engine);
  const requis = Math.max(3, p.level_required);

  const titre = remplir(t(mode === 'activer' ? 'activerTitre' : mode === 'suspendre' ? 'suspendreTitre' : 'quotasTitre'), { id: p.id });
  const intro = mode === 'activer' ? t('activerIntro') : mode === 'suspendre' ? t('suspendreIntro') : (p.active ? t('quotasIntroActive') : t('quotasIntro'));

  return (
    <FenetreMotif t={t} titre={titre} motif={reactive ? 'requis' : 'facultatif'} pret={finOk && quotaOk(parJour) && quotaOk(parSemaine)}
      bouton={mode === 'activer' ? t('activer') : mode === 'suspendre' ? t('suspendre') : t('enregistrer')}
      ton={mode === 'suspendre' ? 'danger' : 'primaire'} onFermer={onFermer}
      intro={<>
        <p>{intro}</p>
        <p className="gr-petit"><span className="gr-code">{p.engine}</span> {p.action_type} · {p.code}</p>
      </>}
      onValider={async motif => {
        const d: DemandeReglage = mode === 'suspendre'
          ? { type: 'politique', id: p.id, active: false, ...motifOuRien(motif) }
          : {
              type: 'politique', id: p.id, active: reactive,
              ...(reactive ? { valid_until: new Date(`${fin}T23:59:00`).toISOString() } : {}),
              max_per_day: quotaVal(parJour), max_per_week: quotaVal(parSemaine), ...motifOuRien(motif),
            };
        await envoyerReglage(d);
        await onFait(mode === 'activer' ? remplir(t('politiqueActivee'), { id: p.id, date: jour(d.type === 'politique' ? d.valid_until : null, lang) })
          : mode === 'suspendre' ? remplir(t('politiqueSuspendue'), { id: p.id }) : t('enregistre'));
      }}>
      {reactive && (
        <label className="gr-champ">
          <span>{t('echeance')}</span>
          <input type="date" className="sc-input" value={fin} min={demain} max={dansUnAn} onChange={e => setFin(e.target.value)} required />
          <span className="gr-aide" style={!finOk ? { color: '#B03A2E' } : undefined}>{t('echeanceAide')}</span>
        </label>
      )}
      {mode !== 'suspendre' && (
        <div className="gr-champs">
          <label className="gr-champ">
            <span>{t('quotaJour')}</span>
            <input className="sc-input" inputMode="numeric" value={parJour} onChange={e => setParJour(e.target.value)} placeholder="∞" />
          </label>
          <label className="gr-champ">
            <span>{t('quotaSemaine')}</span>
            <input className="sc-input" inputMode="numeric" value={parSemaine} onChange={e => setParSemaine(e.target.value)} placeholder="∞" />
          </label>
          <span className="gr-aide" style={{ gridColumn: '1 / -1' }}>{t('quotaAide')}</span>
        </div>
      )}
      {reactive && m && m.level < requis && (
        <div className="gr-note">{remplir(t('politiqueNiveauBas'), { code: m.code, n: m.level, requis })}</div>
      )}
      {reactive && <div className="gr-note info">{t('politiqueSimulation')}</div>}
    </FenetreMotif>
  );
}

/* ── Budget : plafond en euros, motif au-dessus de 0 € ────────── */

function FenetreBudget({ b, t, lang, onFermer, onFait }: {
  b: Budget; t: Tr; lang: AdminLang; onFermer: () => void; onFait: (msg: string) => Promise<void>;
}) {
  const [montant, setMontant] = useState(String(Number(b.cap_eur) || 0));
  const brut = montant.trim().replace(/\s/g, '');
  const forme = /^\d{1,7}([.,]\d{1,2})?$/.test(brut);
  const n = forme ? Math.round(Number(brut.replace(',', '.')) * 100) / 100 : NaN;
  const ok = forme && Number.isFinite(n) && n >= 0;
  return (
    <FenetreMotif t={t} titre={remplir(t('budgetTitre'), { label: b.label })} motif={ok && n > 0 ? 'requis' : 'facultatif'} pret={ok}
      bouton={t('enregistrer')} onFermer={onFermer}
      intro={<>
        <p>{remplir(t('budgetIntro'), { periode: tx(t, 'periode_', b.period).toLowerCase() })}</p>
        {b.hard_stop && <p>{t('arretNetAide')}</p>}
      </>}
      onValider={async motif => {
        await envoyerReglage({ type: 'budget', id: b.id, cap_eur: n, ...motifOuRien(motif) });
        await onFait(remplir(t('budgetEnregistre'), { label: b.label, montant: formatEur(n, lang) }));
      }}>
      <label className="gr-champ">
        <span>{t('plafondEur')}</span>
        <input className="sc-input" inputMode="decimal" value={montant} onChange={e => setMontant(e.target.value)} autoComplete="off" />
        <span className="gr-aide" style={!ok ? { color: '#B03A2E' } : undefined}>{ok && n === 0 ? t('zeroEuro') : t('plafondAide')}</span>
      </label>
      <div className="gr-petit">{remplir(t('dejaConsomme'), { n: formatEur(b.consumed_eur, lang), e: formatEur(b.committed_eur, lang) })}</div>
    </FenetreMotif>
  );
}

/* ── Réglage chiffré ─────────────────────────────────────────── */

function FenetreValeur({ v, actuelle, t, lang, onFermer, onFait }: {
  v: Valeur; actuelle: unknown; t: Tr; lang: AdminLang; onFermer: () => void; onFait: (msg: string) => Promise<void>;
}) {
  const [texte, setTexte] = useState(actuelle == null ? '' : String(actuelle));
  const n = Number(texte.trim().replace(',', '.'));
  const ok = texte.trim() !== '' && Number.isFinite(n) && n >= v.min && n <= v.max && (!v.entier || Number.isInteger(n));
  return (
    <FenetreMotif t={t} titre={t(v.nom)} intro={t(v.aide)} motif="facultatif" pret={ok} bouton={t('enregistrer')} onFermer={onFermer}
      onValider={async motif => {
        await envoyerReglage({ type: 'reglage', key: v.cle, value: n, ...motifOuRien(motif) });
        await onFait(t('enregistre'));
      }}>
      <label className="gr-champ">
        <span>{t('valeur')}{v.unite ? ` (${v.unite})` : ''}</span>
        <input className="sc-input" inputMode={v.entier ? 'numeric' : 'decimal'} value={texte} onChange={e => setTexte(e.target.value)} autoComplete="off" />
        <span className="gr-aide" style={!ok ? { color: '#B03A2E' } : undefined}>
          {remplir(t('bornes'), { min: v.min.toLocaleString(LOCALES[lang]), max: v.max.toLocaleString(LOCALES[lang]) })}{v.entier ? ` · ${t('entier')}` : ''}
        </span>
      </label>
      <div className="gr-note info">{t('versionNote')}</div>
    </FenetreMotif>
  );
}

/* ── Journal complet, page par page ──────────────────────────── */

const PAGE = 50;

function JournalPagine({ t, lang }: { t: Tr; lang: AdminLang }) {
  const [evenements, setEvenements] = useState<Evenement[]>([]);
  const [fin, setFin] = useState(false);
  const [charge, setCharge] = useState(false);
  const [erreur, setErreur] = useState('');

  async function page(avant?: number) {
    setCharge(true);
    try {
      const d = await appelerApi(`/api/growth/journal?limite=${PAGE}${avant ? `&avant=${avant}` : ''}`);
      const lot: Evenement[] = d.evenements || [];
      setEvenements(prev => (avant ? [...prev, ...lot] : lot));
      setFin(lot.length < PAGE);
      setErreur('');
    } catch (e: any) { setErreur(messageErreur(e, t)); }
    finally { setCharge(false); }
  }
  useEffect(() => { page(); }, []);

  const dernier = evenements[evenements.length - 1]?.id;
  return (
    <Section id="gr-journal-complet" titre={t('journal')} sous={t('journalCompletSous')}
      droite={<button className="sc-btn sc-btn-secondary gr-mini" onClick={() => page()} disabled={charge}><span className="ms" aria-hidden="true">refresh</span>{t('actualiser')}</button>}>
      {erreur && <div className="gr-erreur" role="alert" style={{ margin: 12 }}>{erreur}</div>}
      {!evenements.length
        ? <div className="gr-vide">{charge ? t('chargement') : t('journalVide')}</div>
        : <ListeJournal evenements={evenements} t={t} lang={lang} />}
      {!!evenements.length && (
        <div style={{ padding: '12px 15px', borderTop: '1px solid #F6F3EE', display: 'flex', justifyContent: 'center' }}>
          {fin
            ? <span className="gr-petit">{t('debutJournal')}</span>
            : <button className="sc-btn sc-btn-secondary" disabled={charge || !dernier} onClick={() => page(dernier)}>{charge ? '…' : t('plusAnciens')}</button>}
        </div>
      )}
    </Section>
  );
}
