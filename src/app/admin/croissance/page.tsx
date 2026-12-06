'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { LOCALES, useT, type AdminLang } from '@/lib/admin-i18n';
import { TGR } from './i18n';
import {
  BandeauCroissance, FenetreMotif, GR_CSS, ListeJournal, Pastille, ResumeGarde, Section, STATUTS_OUVERTS, TON_STATUT,
  appelerApi, cadenceLisible, envoyerReglage, ilYa, messageErreur, motifOuRien, nomSource, quand, remplir, tx, useToast,
  type Etat, type Evenement, type Moteur, type Source, type Tr,
} from './commun';

/* ═══════════════════════════════════════════════════════════════
   CROISSANCE : VUE D'ENSEMBLE

   Mode (simulation ou production), arrêt général, alertes, file
   d'actions, moteurs (niveau, marche, simulation), sources de données,
   tâches planifiées et dernières lignes du journal. Les réglages fins
   (politiques, budgets, arrêts ciblés) sont dans /reglages.
   ═══════════════════════════════════════════════════════════════ */

type Changement = { m: Moteur; quoi: 'niveau' | 'pause' | 'reel'; niveau?: number };

const JOUR_MS = 86_400_000;

function etatSource(s: Source, t: Tr, lang: AdminLang) {
  if (!s.configured) return <Pastille ton="gray">{t('srcNonConnectee')}</Pastille>;
  if (!s.last_success_at) return <Pastille ton="amber">{t('srcJamais')}</Pastille>;
  const perimee = Date.now() - Date.parse(s.last_success_at) > s.freshness_days * JOUR_MS;
  return perimee
    ? <Pastille ton="amber" title={remplir(t('srcLimite'), { n: s.freshness_days })}>{t('srcPerimee')}</Pastille>
    : <Pastille ton="green">{t('srcAJour')}</Pastille>;
}

export default function CroissancePage() {
  const { t, lang } = useT(TGR);
  const [etat, setEtat] = useState<Etat | null>(null);
  const [journal, setJournal] = useState<Evenement[] | null>(null);
  const [erreur, setErreur] = useState('');
  const [toast, say] = useToast();
  const [chg, setChg] = useState<Changement | null>(null);
  const [occupe, setOccupe] = useState('');

  async function charger() {
    try {
      const [e, j] = await Promise.all([appelerApi('/api/growth/etat'), appelerApi('/api/growth/journal?limite=20')]);
      setEtat(e);
      setJournal(j.evenements || []);
      setErreur('');
    } catch (e: any) { setErreur(messageErreur(e, t)); }
  }
  useEffect(() => { charger(); }, []);

  /* Les changements sans risque partent tout de suite ; les autres
     (niveau 3–4, pause, sortie de simulation) passent par une fenêtre. */
  async function direct(m: Moteur, champs: { level?: number; enabled?: boolean; simulation?: boolean }) {
    setOccupe(m.code);
    try {
      await envoyerReglage({ type: 'moteur', code: m.code, ...champs });
      say(t('enregistre'));
      await charger();
    } catch (e: any) { say(messageErreur(e, t)); }
    finally { setOccupe(''); }
  }

  function choisirNiveau(m: Moteur, n: number) {
    if (n === m.level) return;
    if (n >= 3) setChg({ m, quoi: 'niveau', niveau: n });
    else direct(m, { level: n });
  }

  const arretsMoteur = new Set((etat?.arrets || []).filter(a => a.active && a.scope.startsWith('engine:')).map(a => a.scope.slice(7)));
  const ouvertes = etat?.actionsOuvertes || {};
  const totalOuvertes = Object.values(ouvertes).reduce((s, n) => s + (Number(n) || 0), 0);

  function fenetreMoteur() {
    if (!chg || !etat) return null;
    const { m } = chg;
    const fermer = () => setChg(null);
    const apres = async (msg: string) => { fermer(); say(msg); await charger(); };
    if (chg.quoi === 'niveau') {
      const n = chg.niveau!;
      return (
        <FenetreMotif t={t} titre={remplir(t('niveauTitre'), { code: m.code, n })} motif="requis"
          bouton={remplir(t('niveauBouton'), { n })} onFermer={fermer}
          intro={<><p>{t(n === 4 ? 'niveauIntro4' : 'niveauIntro3')}</p><p>{t('niveauIntroGarde')}</p></>}
          onValider={async motif => {
            await envoyerReglage({ type: 'moteur', code: m.code, level: n, motif });
            await apres(t('enregistre'));
          }}>
          <ResumeGarde etat={etat} code={m.code} t={t} lang={lang} />
        </FenetreMotif>
      );
    }
    if (chg.quoi === 'pause') {
      return (
        <FenetreMotif t={t} titre={remplir(t('pauseTitre'), { code: m.code })} motif="facultatif" bouton={t('mettreEnPause')}
          intro={t('pauseIntro')} onFermer={fermer}
          onValider={async motif => {
            await envoyerReglage({ type: 'moteur', code: m.code, enabled: false, ...motifOuRien(motif) });
            await apres(t('enregistre'));
          }} />
      );
    }
    return (
      <FenetreMotif t={t} titre={remplir(t('reelTitre'), { code: m.code })} motif="requis" bouton={t('passerEnReel')} ton="danger"
        onFermer={fermer}
        intro={<>
          <p>{t('reelIntro')}</p>
          {etat.mode === 'simulation' && <div className="gr-note info">{t('reelServeurSimu')}</div>}
        </>}
        onValider={async motif => {
          await envoyerReglage({ type: 'moteur', code: m.code, simulation: false, motif });
          await apres(t('enregistre'));
        }}>
        <ResumeGarde etat={etat} code={m.code} t={t} lang={lang} />
      </FenetreMotif>
    );
  }

  return (
    <div className="gr-racine">
      <style dangerouslySetInnerHTML={{ __html: GR_CSS }} />
      <div className="sc-head">
        <div style={{ maxWidth: 780 }}>
          <h1 className="sc-title">{t('titreVue')}</h1>
          <div className="sc-sub">{t('sousTitreVue')}</div>
        </div>
        <div className="sc-actions">
          <Link className="sc-btn sc-btn-secondary" href="/admin/croissance/reglages"><span className="ms" aria-hidden="true">tune</span>{t('reglages')}</Link>
          <button className="sc-btn sc-btn-secondary" onClick={charger}><span className="ms" aria-hidden="true">refresh</span>{t('actualiser')}</button>
        </div>
      </div>

      <BandeauCroissance etat={etat} t={t} lang={lang} onChange={charger} say={say} />

      {erreur && (
        <div className="gr-erreur" role="alert" style={{ marginBottom: 12 }}>
          {erreur} <button className="sc-btn sc-btn-secondary gr-mini" onClick={charger}>{t('reessayer')}</button>
        </div>
      )}

      {!etat ? (
        !erreur && <div className="gr-pile">{[0, 1, 2].map(i => <div key={i} className="sc-skel" style={{ height: 140 }} />)}</div>
      ) : (
        <div className="gr-pile">
          <div className="sc-grid-2" style={{ alignItems: 'start' }}>
            {/* ── Alertes ouvertes ─────────────────────────────── */}
            <Section id="gr-alertes" titre={`${t('alertes')} (${etat.alertes.length})`} sous={t('alertesSous')}>
              {!etat.alertes.length ? <div className="gr-vide">{t('aucuneAlerte')}</div> : (
                <table className="sc-table sc-stack gr-titre-dabord">
                  <thead><tr><th style={{ width: 100 }}>{t('gravite')}</th><th>{t('message')}</th><th style={{ width: 120 }}>{t('depuis')}</th></tr></thead>
                  <tbody>
                    {etat.alertes.map(a => (
                      <tr key={a.id}>
                        <td data-label={t('gravite')}>
                          <Pastille ton={a.severity === 'critique' ? 'red' : a.severity === 'attention' ? 'amber' : 'blue'}>{tx(t, 'grav_', a.severity)}</Pastille>
                        </td>
                        <td className="sc-stack-main gr-wrap">
                          {a.message}
                          <div className="gr-petit">{nomSource(a.source)}{a.subject_ref ? ` · ${a.subject_ref}` : ''}</div>
                        </td>
                        <td data-label={t('depuis')} title={quand(a.opened_at, lang, t)}>{ilYa(a.opened_at, lang)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Section>

            {/* ── File d'actions ───────────────────────────────── */}
            <Section id="gr-file" titre={`${t('actionsOuvertes')} (${totalOuvertes})`} sous={t('actionsOuvertesSous')}
              droite={<Link className="sc-btn sc-btn-secondary gr-mini" href="/admin/croissance/actions">{t('ouvrirFile')}</Link>}>
              <div className="gr-tuiles">
                {STATUTS_OUVERTS.map(s => {
                  const n = Number(ouvertes[s]) || 0;
                  return (
                    <Link key={s} href={`/admin/croissance/actions?statut=${s}`} className={`gr-tuile${n ? '' : ' vide'}`}>
                      <div className="gr-tuile-n">{n}</div>
                      <div className="gr-tuile-l"><Pastille ton={n ? TON_STATUT[s] : 'gray'}>{tx(t, 'statut_', s)}</Pastille></div>
                    </Link>
                  );
                })}
              </div>
              {!totalOuvertes && <div className="gr-vide" style={{ paddingTop: 0 }}>{t('fileVide')}</div>}
            </Section>
          </div>

          {/* ── Moteurs ──────────────────────────────────────── */}
          <Section id="gr-moteurs" titre={t('moteurs')} sous={t('moteursSous')}>
            <table className="sc-table sc-stack">
              <thead><tr><th>{t('moteur')}</th><th>{t('niveau')}</th><th>{t('marche')}</th><th>{t('simulation')}</th></tr></thead>
              <tbody>
                {etat.moteurs.map(m => (
                  <tr key={m.code}>
                    <td className="sc-stack-main">
                      <span className="gr-code">{m.code}</span> {m.label}
                      {arretsMoteur.has(m.code) && <> <Pastille ton="red">{t('arrete')}</Pastille></>}
                      {!m.enabled && m.paused_reason && <div className="gr-petit gr-wrap" style={{ fontWeight: 400 }}>{t('enPauseMotif')} {m.paused_reason}</div>}
                    </td>
                    <td data-label={t('niveau')}>
                      <span className="gr-controle">
                        <select className="sc-select gr-select-niveau" value={m.level} disabled={occupe === m.code || m.max_level <= 1}
                                aria-label={remplir(t('niveauDe'), { code: m.code })}
                                onChange={e => choisirNiveau(m, Number(e.target.value))}>
                          {Array.from({ length: m.max_level }, (_, i) => i + 1).map(n => (
                            <option key={n} value={n}>{n} · {tx(t, 'niveau_', n)}</option>
                          ))}
                        </select>
                        <span className="gr-petit">{remplir(t('surMax'), { max: m.max_level })}</span>
                      </span>
                    </td>
                    <td data-label={t('marche')}>
                      <span className="gr-controle">
                        <Pastille ton={m.enabled ? 'green' : 'gray'}>{m.enabled ? t('actif') : t('enPause')}</Pastille>
                        <button className="sc-btn sc-btn-secondary gr-mini" disabled={occupe === m.code}
                                onClick={() => m.enabled ? setChg({ m, quoi: 'pause' }) : direct(m, { enabled: true })}>
                          {m.enabled ? t('mettreEnPause') : t('reactiver')}
                        </button>
                      </span>
                    </td>
                    <td data-label={t('simulation')}>
                      <span className="gr-controle">
                        <Pastille ton={m.simulation ? 'blue' : 'orange'}>{m.simulation ? t('enSimulation') : t('enReel')}</Pastille>
                        <button className="sc-btn sc-btn-secondary gr-mini" disabled={occupe === m.code}
                                onClick={() => m.simulation ? setChg({ m, quoi: 'reel' }) : direct(m, { simulation: true })}>
                          {m.simulation ? t('passerEnReel') : t('repasserSimulation')}
                        </button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          {/* ── Sources de données ───────────────────────────── */}
          <Section id="gr-sources" titre={t('sources')} sous={t('sourcesSous')}>
            {!etat.sources.length ? <div className="gr-vide">{t('aucuneSource')}</div> : (
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('source')}</th><th>{t('etat')}</th><th>{t('dernierSucces')}</th><th>{t('derniereErreur')}</th></tr></thead>
                <tbody>
                  {etat.sources.map(s => (
                    <tr key={s.source}>
                      <td className="sc-stack-main">{nomSource(s.source)}</td>
                      <td data-label={t('etat')}>{etatSource(s, t, lang)}</td>
                      <td data-label={t('dernierSucces')} title={quand(s.last_success_at, lang, t)}>
                        <div>
                          {s.last_success_at ? ilYa(s.last_success_at, lang) : t('jamais')}
                          <div className="gr-petit">{remplir(t('srcLimite'), { n: s.freshness_days })}</div>
                        </div>
                      </td>
                      <td data-label={t('derniereErreur')} className="gr-wrap">
                        {s.last_error
                          ? <div><span style={{ color: '#B03A2E' }}>{s.last_error}</span><div className="gr-petit">{quand(s.last_error_at, lang, t)}</div></div>
                          : <span className="gr-petit">{t('aucune')}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>

          {/* ── Tâches planifiées ────────────────────────────── */}
          <Section id="gr-taches" titre={t('taches')} sous={t('tachesSous')}>
            {!etat.taches.length ? <div className="gr-vide">{t('aucuneTache')}</div> : (
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('tache')}</th><th>{t('dernierPassage')}</th><th>{t('statut')}</th><th>{t('message')}</th></tr></thead>
                <tbody>
                  {etat.taches.map(j => (
                    <tr key={j.code}>
                      <td className="sc-stack-main">
                        <span className="gr-code">{j.code}</span>
                        <div className="gr-petit" style={{ fontWeight: 400 }}>{j.engine} · {cadenceLisible(j.cadence, t, lang)}</div>
                      </td>
                      <td data-label={t('dernierPassage')}>{quand(j.last_run_at, lang, t)}</td>
                      <td data-label={t('statut')}>
                        <span className="gr-controle">
                          {!j.enabled && <Pastille ton="gray">{t('desactivee')}</Pastille>}
                          <Pastille ton={j.last_status === 'ok' ? 'green' : j.last_status === 'erreur' ? 'red' : j.last_status === 'partiel' ? 'amber' : 'gray'}>
                            {j.last_status ? tx(t, 'job_', j.last_status) : t('jamaisLancee')}
                          </Pastille>
                        </span>
                      </td>
                      <td data-label={t('message')} className="gr-wrap">
                        <div>
                          {j.last_message || <span className="gr-petit">—</span>}
                          {j.last_duration_ms != null && <div className="gr-petit">{remplir(t('duree'), {
                            s: j.last_duration_ms < 1000 ? `${j.last_duration_ms} ms`
                              : `${(j.last_duration_ms / 1000).toLocaleString(LOCALES[lang], { maximumFractionDigits: 1 })} s`,
                          })}</div>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>

          {/* ── Journal ──────────────────────────────────────── */}
          <Section id="gr-journal" titre={t('journalRecent')} sous={t('journalSous')}
            droite={<Link className="sc-btn sc-btn-secondary gr-mini" href="/admin/croissance/reglages?onglet=journal">{t('toutLeJournal')}</Link>}>
            {!journal?.length ? <div className="gr-vide">{t('journalVide')}</div> : <ListeJournal evenements={journal} t={t} lang={lang} />}
          </Section>
        </div>
      )}

      {fenetreMoteur()}
      {toast && <div className="sc-toast" role="status">{toast}</div>}
    </div>
  );
}
