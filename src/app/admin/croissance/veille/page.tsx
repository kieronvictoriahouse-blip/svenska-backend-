'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { adminFetch } from '@/lib/auth-client';
import { T, BADGE } from '@/lib/admin-theme';
import { useT } from '@/lib/admin-i18n';
import { TVEI } from './i18n';

/* ═══════════════════════════════════════════════════════════════
   CROISSANCE → VEILLE CONCURRENTIELLE (MIE, migration 118)

   Positionnement de chaque produit relevé chez un concurrent validé,
   mouvements du marché, décisions du titulaire (verdicts, autorisation
   de lecture automatique, pages suivies, domaines découverts) et
   rapports hebdomadaires. Aucune action ici ne modifie nos prix.
   ═══════════════════════════════════════════════════════════════ */

const VE_CSS = `
  .ve-chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .ve-chip { font-size: 11px; color: ${T.text2b}; background: ${T.surfaceAlt}; border: 1px solid ${T.borderFaint2}; border-radius: 5px; padding: 1px 6px; white-space: nowrap; }
  .ve-note { font-size: 12px; color: ${T.text2b}; padding: 10px 15px; border-bottom: 1px solid ${T.borderFaint}; }
  .ve-grille { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 8px; padding: 12px 15px; }
  .ve-grille > div { border: 1px solid ${T.borderFaint2}; border-radius: 7px; padding: 8px 10px; background: #fff; font-size: 12px; }
  .ve-form { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; padding: 12px 15px; border-top: 1px solid ${T.borderFaint}; }
  .ve-form input, .ve-form select { font-size: 12.5px; padding: 6px 8px; border: 1px solid ${T.borderFaint2}; border-radius: 6px; min-width: 0; }
  .ve-rapport { white-space: pre-wrap; word-break: break-word; font-size: 12px; margin: 0; padding: 12px 15px; background: ${T.surfaceAlt}; max-height: 520px; overflow: auto; }
  .ve-toast { position: fixed; bottom: 24px; right: 24px; background: ${T.ink}; color: #fff; padding: 10px 18px; border-radius: 7px; font-size: 12.5px; z-index: 300; max-width: 460px; }
  .ve-ligne td { vertical-align: top; }
  @media screen and (max-width: 899px) {
    .sc-scroll-x > .sc-table.sc-stack { min-width: 0; }
    .ve-toast { left: 12px; right: 12px; bottom: calc(58px + 16px + env(safe-area-inset-bottom)); font-size: 14px; text-align: center; max-width: none; }
    .ve-actions .sc-btn, .ve-form .sc-btn { min-height: 44px; flex: 1 1 auto; justify-content: center; }
    .ve-form input, .ve-form select { flex: 1 1 100%; min-height: 44px; font-size: 16px; }
  }
`;

type Cle = keyof typeof TVEI & string;
const badge = (ton: keyof typeof BADGE) => ({ background: BADGE[ton].bg, color: BADGE[ton].fg });
const TON_RECO: Record<string, keyof typeof BADGE> = { hausse_possible: 'green', baisse_possible: 'amber', differenciation: 'blue', maintenir: 'gray', a_documenter: 'gray' };
const TON_VERDICT: Record<string, keyof typeof BADGE> = { auto_possible: 'green', manuel_seul: 'amber', a_relire: 'gray', interdit: 'red' };

export default function VeilleConcurrentiellePage() {
  const { t, tc, lang } = useT(TVEI);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [filtre, setFiltre] = useState('');
  const [rapport, setRapport] = useState<string | null>(null);
  const [cible, setCible] = useState({ competitor_code: '', url: '', product_id: '' });

  const loc = lang === 'sv' ? 'sv-SE' : lang === 'en' ? 'en-GB' : 'fr-FR';
  const eur = (n: any) => n === null || n === undefined ? '—' : Number(n).toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  const pct = (n: any) => n === null || n === undefined ? '—' : `${Number(n) > 0 ? '+' : ''}${Number(n).toLocaleString(loc, { maximumFractionDigits: 1 })} %`;
  const jour = (d?: string | null) => d ? new Date(String(d).slice(0, 10) + 'T12:00:00Z').toLocaleDateString(loc, { timeZone: 'UTC' }) : '—';
  const quand = (d?: string | null) => d ? new Date(d).toLocaleString(loc, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
  const remplir = (s: string, v: Record<string, unknown>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));
  const tt = (cle: string) => (cle in TVEI ? t(cle as Cle) : cle);
  const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 6000); };

  async function charger() {
    setLoading(true);
    try {
      const d = await adminFetch('/api/growth/marche/veille').then(r => r.json());
      if (d.error) throw new Error(d.error);
      setData(d);
    } catch (e: any) { say(e?.message || 'Erreur'); }
    finally { setLoading(false); }
  }
  useEffect(() => { charger(); }, []);

  async function agir(corps: Record<string, unknown>, ok?: (r: any) => string) {
    setBusy(true);
    try {
      const r = await adminFetch('/api/growth/marche/veille', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps),
      }).then(x => x.json());
      if (!r.ok) throw new Error(r.erreur || r.error || 'Erreur');
      if (ok) say(ok(r));
      await charger();
      return r;
    } catch (e: any) { say(e?.message || 'Erreur'); return null; }
    finally { setBusy(false); }
  }

  async function ouvrirRapport(semaine: string) {
    if (rapport && rapport.startsWith(semaine)) { setRapport(null); return; }
    const r = await adminFetch('/api/growth/marche/veille?semaine=' + encodeURIComponent(semaine)).then(x => x.json()).catch(() => null);
    if (r?.texte) setRapport(semaine + '\n' + r.texte); else say(r?.error || 'Erreur');
  }

  function autoriser(c: any) {
    if (c.collecte_auto_statut === 'autorisee') return agir({ action: 'autoriser', code: c.code, autoriser: false });
    const ok = window.confirm(remplir(t('confirmerAuto'), { n: c.nom, v: tt('v_' + c.cgu_verdict), s: c.delai_entre_pages_s }));
    if (ok) return agir({ action: 'autoriser', code: c.code, autoriser: true });
  }

  const entete = (titre: string, droite?: ReactNode) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '12px 15px', borderBottom: `1px solid ${T.borderFaint}` }}>
      <div style={{ fontWeight: 600, color: T.ink, fontSize: 13.5 }}>{titre}</div>{droite}
    </div>
  );
  const etatSource = (s: any) => {
    if (s?.last_error && (!s.last_success_at || s.last_error_at > s.last_success_at)) return { ton: s.configured ? 'red' : 'gray', texte: s.configured ? t('enErreur') : t('nonConfiguree') };
    if (!s?.last_success_at) return { ton: 'gray', texte: t('nonConfiguree') };
    return { ton: 'green', texte: t('aJour') };
  };

  const positions: any[] = (data?.positions || []).filter((p: any) => !filtre || p.recommandation === filtre);
  const comptes: Record<string, number> = {};
  for (const p of data?.positions || []) comptes[p.recommandation] = (comptes[p.recommandation] || 0) + 1;
  const autoCodes: any[] = (data?.concurrents || []).filter((c: any) => c.domaine && c.code !== 'google_shopping');

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: VE_CSS }} />
      <div className="sc-head">
        <div style={{ maxWidth: 780 }}>
          <div className="sc-title">{t('titre')}</div>
          <div className="sc-sub">{t('sousTitre')}</div>
        </div>
        <div className="sc-actions ve-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="sc-btn sc-btn-secondary" onClick={charger} disabled={loading}><span className="ms">refresh</span>{t('actualiser')}</button>
          <button className="sc-btn sc-btn-secondary" disabled={busy || loading} onClick={() => agir({ action: 'rapport' }, r => remplir(t('rapportOk'), { d: jour(r.semaine) }))}><span className="ms">description</span>{t('regenerer')}</button>
          <button className="sc-btn sc-btn-primary" disabled={busy || loading} onClick={() => agir({ action: 'positions' }, r => remplir(t('positionsOk'), { n: r.positions, p: r.propositions }))}><span className="ms">insights</span>{busy ? '…' : t('recalculer')}</button>
        </div>
      </div>

      <div style={{ display: 'grid', gap: 12 }}>
        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('positions'), <span style={{ fontSize: 11.5, color: T.muted }}>{data?.jour ? remplir(t('positionsDu'), { d: jour(data.jour) }) : ''}</span>)}
          <div className="ve-note ve-chips">
            <button className="sc-btn sc-btn-ghost" style={{ padding: '2px 8px', fontSize: 11.5, fontWeight: filtre ? 400 : 700 }} onClick={() => setFiltre('')}>{t('tous')} · {(data?.positions || []).length}</button>
            {Object.keys(TON_RECO).map(k => (
              <button key={k} className="sc-btn sc-btn-ghost" style={{ padding: '2px 8px', fontSize: 11.5, fontWeight: filtre === k ? 700 : 400 }} onClick={() => setFiltre(k)}>{tt('reco_' + k)} · {comptes[k] || 0}</button>
            ))}
          </div>
          {loading ? <div className="sc-empty">{tc('loading')}</div> : !positions.length ? <div className="sc-empty">{t('aucunePosition')}</div> : (
            <div className="sc-scroll-x">
              <table className="sc-table sc-stack">
                <thead><tr>
                  <th>{t('produit')}</th><th>{t('notrePrix')}</th><th>{t('marche')}</th><th>{t('position')}</th>
                  <th>{t('marge')}</th><th>{t('reco')}</th><th>{t('effet')}</th>
                </tr></thead>
                <tbody>
                  {positions.map((p: any) => {
                    const d = p.details || {};
                    return (
                      <tr key={p.product_id} className="ve-ligne">
                        <td data-label={t('produit')}>
                          <div style={{ fontWeight: 600, color: T.ink }}>{p.nom}</div>
                          <div className="ve-chips" style={{ marginTop: 3 }}>
                            <span className="ve-chip">{tt('base_' + p.base_comparaison)}</span>
                            <span className="ve-chip">{p.concurrents} {t('releves')} · {p.concurrents_en_stock} {t('enStock')}</span>
                            {!p.en_stock && <span className="ve-chip" style={{ color: '#b42318' }}>✕ {t('enStock')}</span>}
                          </div>
                        </td>
                        <td data-label={t('notrePrix')} className="sc-num">
                          {eur(p.notre_prix_eur)}
                          <div style={{ fontSize: 11, color: T.muted }}>{t('livre')} {eur(p.notre_livre_eur)}{p.notre_prix_kg_l != null ? ` · ${eur(p.notre_prix_kg_l)}/kg` : ''}</div>
                        </td>
                        <td data-label={t('marche')} className="sc-num">
                          {eur(d.median)}
                          <div style={{ fontSize: 11, color: T.muted }}>
                            {p.livre_min_eur != null ? `${t('livre')} ${eur(p.livre_min_eur)} → ${eur(p.livre_max_eur)}` : ''}
                            {p.prix_kg_l_median != null ? ` · ${eur(p.prix_kg_l_median)}/kg` : ''}
                          </div>
                        </td>
                        <td data-label={t('position')}>
                          {tt('pos_' + p.position)}{p.ecart_median_pct != null ? ` (${pct(p.ecart_median_pct)})` : ''}
                          {p.rang ? <div style={{ fontSize: 11, color: T.muted }}>#{p.rang}</div> : null}
                        </td>
                        <td data-label={t('marge')} className="sc-num">
                          {p.marge_unitaire_eur != null ? eur(p.marge_unitaire_eur) : '—'}
                          <div style={{ fontSize: 11, color: T.muted }}>{p.marge_pct != null ? `${Number(p.marge_pct).toLocaleString(loc)} % · ` : ''}{p.marge_source === 'reelle_c06' ? t('reelle') : p.marge_source === 'estimee_c06' ? t('estimeeC06') : p.marge_source === 'estimee_cout_achat' ? t('estimee') : t('inconnue')}</div>
                        </td>
                        <td data-label={t('reco')} style={{ minWidth: 200 }}>
                          <span className="sc-badge" style={badge(TON_RECO[p.recommandation] || 'gray')}>{tt('reco_' + p.recommandation)}</span>
                          {p.prix_propose_eur != null && <div style={{ marginTop: 3 }}>{eur(p.notre_prix_eur)} → <b>{eur(p.prix_propose_eur)}</b></div>}
                          {p.seuil_volume_pct != null && <div style={{ fontSize: 11, color: T.muted }}>{remplir(t(p.recommandation === 'hausse_possible' ? 'volumePerdable' : 'volumeAGagner'), { x: Number(p.seuil_volume_pct).toLocaleString(loc) })}</div>}
                          {(d.motifs || []).length > 0 && <div style={{ fontSize: 11, color: T.muted }}>{d.motifs.join(' ; ')}</div>}
                        </td>
                        <td data-label={t('effet')} className="sc-num">{p.effet_90j_eur != null ? eur(p.effet_90j_eur) : '—'}<div style={{ fontSize: 11, color: T.muted }}>{Number(p.unites_90j || 0).toLocaleString(loc)} u.</div></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className="ve-note" style={{ borderBottom: 0 }}>{t('precaution')}</div>
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('evenements'), <span style={{ fontSize: 11.5, color: T.muted }}>{(data?.evenements || []).length}</span>)}
          {!(data?.evenements || []).length ? <div className="sc-empty">{t('aucunEvenement')}</div> : (
            <div className="sc-scroll-x">
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('etat')}</th><th>{t('concurrent')}</th><th>{t('produit')}</th><th>{t('notrePrix')}</th></tr></thead>
                <tbody>{data.evenements.slice(0, 80).map((e: any, i: number) => (
                  <tr key={i}>
                    <td data-label={t('etat')}>{jour(e.observe_le)} <span className="ve-chip">{tt('ev_' + e.evenement)}</span></td>
                    <td data-label={t('concurrent')}>{e.competitor_nom}</td>
                    <td data-label={t('produit')}>{e.url ? <a href={e.url} target="_blank" rel="noopener noreferrer">{e.libelle}</a> : e.libelle}</td>
                    <td data-label={t('notrePrix')} className="sc-num">{e.prix_avant != null ? `${eur(e.prix_avant)} → ` : ''}{eur(e.prix_apres)}{e.variation_pct != null ? ` (${pct(e.variation_pct)})` : ''}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('concurrents'))}
          <div className="ve-note">{t('concurrentsAide')}</div>
          <div className="ve-grille">
            {(data?.concurrents || []).map((c: any) => (
              <div key={c.code}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                  <b style={{ color: T.ink }}>{c.nom}</b>
                  <span className="sc-badge" style={badge(c.valide ? 'green' : 'gray')}>{c.valide ? t('valide') : t('nonValide')}</span>
                </div>
                <div style={{ color: T.muted, marginTop: 4 }}>{c.domaine || c.url || '—'} · {c.role}</div>
                <div className="ve-chips" style={{ marginTop: 4, alignItems: 'center' }}>
                  <span className="sc-badge" style={badge(TON_VERDICT[c.cgu_verdict] || 'gray')}>{tt('v_' + c.cgu_verdict)}</span>
                  {c.cgu_relu_le && <span className="ve-chip">{jour(c.cgu_relu_le)}</span>}
                  <select aria-label={t('verdict')} value={c.cgu_verdict} disabled={busy} style={{ fontSize: 11.5, marginLeft: 'auto' }}
                    onChange={e => { const v = e.target.value; const note = window.prompt(t('noteVerdict'), c.cgu_note || ''); if (note !== null) agir({ action: 'verdict', code: c.code, verdict: v, note }); }}>
                    {Object.keys(TON_VERDICT).map(v => <option key={v} value={v}>{tt('v_' + v)}</option>)}
                  </select>
                </div>
                {c.cgu_note && <div style={{ marginTop: 4 }}>{c.cgu_note}</div>}
                {c.robots_resume && <div style={{ marginTop: 4, color: T.muted }}>{t('robots')} : {c.robots_resume} ({quand(c.robots_verifie_le)})</div>}
                {c.collecte_auto_statut === 'autorisee' && <div style={{ marginTop: 4, color: '#3E5238' }}>{remplir(t('autorise'), { d: jour(c.auto_autorise_le) })}</div>}
                {(c.cgu_verdict === 'auto_possible' && c.valide) && (
                  <div className="ve-actions" style={{ marginTop: 6 }}>
                    <button className="sc-btn sc-btn-secondary" style={{ padding: '2px 8px', fontSize: 11.5 }} disabled={busy} onClick={() => autoriser(c)}>
                      {c.collecte_auto_statut === 'autorisee' ? t('retirerAuto') : t('autoriser')}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('cibles'), <span style={{ fontSize: 11.5, color: T.muted }}>{(data?.cibles || []).length}</span>)}
          <div className="ve-note">{t('ciblesAide')}</div>
          {!!(data?.cibles || []).length && (
            <div className="sc-scroll-x">
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('concurrent')}</th><th>{t('adresse')}</th><th>{t('etat')}</th><th></th></tr></thead>
                <tbody>{data.cibles.map((c: any) => (
                  <tr key={c.id}>
                    <td data-label={t('concurrent')}>{c.competitor_code}</td>
                    <td data-label={t('adresse')} style={{ wordBreak: 'break-all' }}><a href={c.url} target="_blank" rel="noopener noreferrer">{c.url.replace(/^https:\/\//, '')}</a>{c.product_id ? <div style={{ fontSize: 11, color: T.muted }}>{c.product_id}</div> : null}</td>
                    <td data-label={t('etat')}>{c.dernier_statut || '—'} · {quand(c.derniere_collecte_le)}{c.dernier_message ? <div style={{ fontSize: 11, color: T.muted }}>{c.dernier_message}</div> : null}</td>
                    <td><button className="sc-btn sc-btn-ghost" style={{ padding: '2px 8px', fontSize: 11.5 }} disabled={busy} onClick={() => agir({ action: 'retirer_cible', id: c.id })}>{t('retirer')}</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <div className="ve-form">
            <select value={cible.competitor_code} onChange={e => setCible({ ...cible, competitor_code: e.target.value })}>
              <option value="">{t('concurrent')}</option>
              {autoCodes.map((c: any) => <option key={c.code} value={c.code}>{c.nom}</option>)}
            </select>
            <input style={{ flex: '2 1 260px' }} placeholder={t('adresse')} value={cible.url} onChange={e => setCible({ ...cible, url: e.target.value })} />
            <input style={{ flex: '1 1 200px' }} placeholder={t('produitId')} value={cible.product_id} onChange={e => setCible({ ...cible, product_id: e.target.value })} />
            <button className="sc-btn sc-btn-primary" disabled={busy || !cible.competitor_code || !cible.url}
              onClick={async () => { const r = await agir({ action: 'cible', ...cible, product_id: cible.product_id.trim() || null }); if (r) setCible({ competitor_code: cible.competitor_code, url: '', product_id: '' }); }}>
              <span className="ms">add</span>{t('ajouter')}
            </button>
          </div>
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('candidats'), <span style={{ fontSize: 11.5, color: T.muted }}>{(data?.candidats || []).length}</span>)}
          <div className="ve-note">{t('candidatsAide')}</div>
          {!(data?.candidats || []).length ? <div className="sc-empty">{t('aucunCandidat')}</div> : (
            <div className="ve-grille">
              {data.candidats.map((c: any) => (
                <div key={c.domaine}>
                  <b style={{ color: T.ink }}>{c.domaine}</b>
                  <div style={{ color: T.muted, marginTop: 4 }}>{jour(c.premiere_vue)} → {jour(c.derniere_vue)} · {c.vues}×{c.indicateurs?.recouvrement != null ? ` · ${Math.round(c.indicateurs.recouvrement * 100)} %` : ''}</div>
                  <div className="ve-actions" style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                    <button className="sc-btn sc-btn-secondary" style={{ padding: '2px 8px', fontSize: 11.5 }} disabled={busy} onClick={() => agir({ action: 'candidat', domaine: c.domaine, decision: 'ajoute' })}>{t('ajouterListe')}</button>
                    <button className="sc-btn sc-btn-ghost" style={{ padding: '2px 8px', fontSize: 11.5 }} disabled={busy} onClick={() => agir({ action: 'candidat', domaine: c.domaine, decision: 'ignore' })}>{t('ignorer')}</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('rapports'))}
          {!(data?.rapports || []).length ? <div className="sc-empty">{t('aucunRapport')}</div> : (
            <div className="ve-note ve-chips" style={{ borderBottom: rapport ? undefined : 0 }}>
              {data.rapports.map((r: any) => (
                <button key={r.semaine} className="sc-btn sc-btn-ghost" style={{ padding: '2px 8px', fontSize: 11.5 }} onClick={() => ouvrirRapport(String(r.semaine).slice(0, 10))}>
                  {remplir(t('semaineDu'), { d: jour(r.semaine) })}
                </button>
              ))}
            </div>
          )}
          {rapport && <pre className="ve-rapport">{rapport.slice(rapport.indexOf('\n') + 1)}</pre>}
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('sources'))}
          <div className="ve-grille">
            {(data?.sources || []).map((s: any) => {
              const e = etatSource(s);
              return (
                <div key={s.source}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <b style={{ color: T.ink }}>{s.source}</b><span className="sc-badge" style={badge(e.ton as keyof typeof BADGE)}>{e.texte}</span>
                  </div>
                  {s.last_success_at && <div style={{ marginTop: 4 }}>{quand(s.last_success_at)}</div>}
                  {s.last_error && <div style={{ marginTop: 4, color: e.ton === 'red' ? '#b42318' : T.muted }}>{s.last_error}</div>}
                </div>
              );
            })}
          </div>
          <div className="ve-note" style={{ borderBottom: 0 }}>
            {(data?.taches || []).map((j: any) => <div key={j.code}>{j.code} · {j.cadence} · {j.last_status || '—'} · {quand(j.last_run_at)}{j.last_message ? ' · ' + j.last_message : ''}</div>)}
          </div>
        </div>
      </div>
      {toast && <div className="ve-toast">{toast}</div>}
    </>
  );
}
