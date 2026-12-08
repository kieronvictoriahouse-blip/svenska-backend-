'use client';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { adminFetch } from '@/lib/auth-client';
import { T, BADGE } from '@/lib/admin-theme';
import { useT } from '@/lib/admin-i18n';
import { TMIE } from './i18n';

/* ═══════════════════════════════════════════════════════════════
   CROISSANCE → MARCHÉ (moteur MIE, migration 107)

   Opportunités ouvertes avec leurs preuves (sources, demande, évolution,
   confiance, rentabilité estimée et hypothèses, action recommandée),
   état de chaque source, import CSV Google Trends et correspondances
   incertaines. Tout est proposition : rien n'est exécuté ici.
   ═══════════════════════════════════════════════════════════════ */

const MI_CSS = `
  .mi-ligne td { vertical-align: top; }
  .mi-chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .mi-chip { font-size: 11px; color: ${T.text2b}; background: ${T.surfaceAlt}; border: 1px solid ${T.borderFaint2}; border-radius: 5px; padding: 1px 6px; white-space: nowrap; }
  .mi-detail { background: ${T.surfaceAlt}; font-size: 12px; color: ${T.text2b}; }
  .mi-detail pre { white-space: pre-wrap; word-break: break-word; margin: 0; font-size: 11.5px; }
  .mi-note { font-size: 12px; color: ${T.text2b}; padding: 10px 15px; border-bottom: 1px solid ${T.borderFaint}; }
  .mi-sources { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 8px; padding: 12px 15px; }
  .mi-sources > div { border: 1px solid ${T.borderFaint2}; border-radius: 7px; padding: 8px 10px; background: #fff; font-size: 12px; }
  .mi-toast { position: fixed; bottom: 24px; right: 24px; background: ${T.ink}; color: #fff; padding: 10px 18px; border-radius: 7px; font-size: 12.5px; z-index: 300; max-width: 460px; }
  @media screen and (max-width: 899px) {
    .sc-scroll-x > .sc-table.sc-stack { min-width: 0; }
    .mi-toast { left: 12px; right: 12px; bottom: calc(58px + 16px + env(safe-area-inset-bottom)); font-size: 14px; text-align: center; max-width: none; }
    .mi-actions .sc-btn { min-height: 44px; flex: 1 1 auto; justify-content: center; }
  }
`;

type Cle = keyof typeof TMIE & string;
const badge = (ton: keyof typeof BADGE) => ({ background: BADGE[ton].bg, color: BADGE[ton].fg });

export default function MarcheCroissancePage() {
  const { t, tc, lang } = useT(TMIE);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [ouvert, setOuvert] = useState<string | null>(null);
  const [fichier, setFichier] = useState<File | null>(null);
  const [releves, setReleves] = useState<File | null>(null);

  const loc = lang === 'sv' ? 'sv-SE' : lang === 'en' ? 'en-GB' : 'fr-FR';
  const eur = (n: any) => n === null || n === undefined ? '—' : (Number(n) || 0).toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  const quand = (d?: string | null) => d ? new Date(d).toLocaleString(loc, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
  const jour = (d?: string | null) => d ? new Date(String(d).slice(0, 10) + 'T12:00:00Z').toLocaleDateString(loc, { timeZone: 'UTC' }) : '—';
  const remplir = (s: string, v: Record<string, unknown>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));
  const tt = (cle: string) => (cle in TMIE ? t(cle as Cle) : cle);
  const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 6000); };

  async function charger() {
    setLoading(true);
    try {
      const d = await adminFetch('/api/growth/marche').then(r => r.json());
      if (d.error) throw new Error(d.error);
      setData(d);
    } catch (e: any) { say(e?.message || 'Erreur'); }
    finally { setLoading(false); }
  }
  useEffect(() => { charger(); }, []);

  async function recalculer() {
    setBusy(true);
    try {
      const r = await adminFetch('/api/growth/marche/detection', { method: 'POST' }).then(x => x.json());
      if (r.error) throw new Error(r.error);
      say(remplir(t('detection'), { n: r.opportunites, s: r.sujets, d: jour(r.ref) }));
      await charger();
    } catch (e: any) { say(e?.message || 'Erreur'); }
    finally { setBusy(false); }
  }

  async function importer() {
    if (!fichier) return;
    setBusy(true);
    try {
      const contenu = await fichier.text();
      const r = await adminFetch('/api/growth/marche/trends', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fichier: fichier.name, contenu }),
      }).then(x => x.json());
      if (!r.ok) throw new Error(r.erreur || r.error || 'Import impossible');
      say(r.deja ? t('importDeja') : remplir(t('importOk'), { n: r.points, t: r.termes.join(', ') }));
      setFichier(null);
      await charger();
    } catch (e: any) { say(e?.message || 'Erreur'); }
    finally { setBusy(false); }
  }

  async function importerReleves() {
    if (!releves) return;
    setBusy(true);
    try {
      const contenu = await releves.text();
      const r = await adminFetch('/api/growth/marche/concurrents', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fichier: releves.name, contenu }),
      }).then(x => x.json());
      if (!r.ok) throw new Error(r.erreur || r.error || 'Import impossible');
      say(r.deja ? t('importDeja') : remplir(t('relevesOk'), { n: r.lignes, c: r.concurrents.join(', ') }));
      setReleves(null);
      await charger();
    } catch (e: any) { say(e?.message || 'Erreur'); }
    finally { setBusy(false); }
  }

  async function validerConcurrent(code: string, valide: boolean) {
    setBusy(true);
    try {
      const r = await adminFetch('/api/growth/marche/concurrents/valider', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, valide }),
      }).then(x => x.json());
      if (!r.ok) throw new Error(r.erreur || r.error || 'Erreur');
      await charger();
    } catch (e: any) { say(e?.message || 'Erreur'); }
    finally { setBusy(false); }
  }

  const entete = (titre: string, droite?: ReactNode) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '12px 15px', borderBottom: `1px solid ${T.borderFaint}` }}>
      <div style={{ fontWeight: 600, color: T.ink, fontSize: 13.5 }}>{titre}</div>{droite}
    </div>
  );

  const evolution = (e: any) => {
    if (!e) return '—';
    const parts: string[] = [];
    if (e.emergente) parts.push(t('emergente'));
    if (e.recent) parts.push(remplir(t('vs28'), { x: Number(e.recent).toLocaleString(loc, { maximumFractionDigits: 1 }) }));
    if (e.annuel) parts.push(remplir(t('vsAn'), { x: Number(e.annuel).toLocaleString(loc, { maximumFractionDigits: 1 }) }));
    return `${parts.join(' · ')} (${e.source})`;
  };

  const etatSource = (s: any) => {
    if (!s) return { ton: 'gray', texte: t('nonConfiguree') };
    if (s.last_error && (!s.last_success_at || s.last_error_at > s.last_success_at)) return { ton: 'red', texte: t('enErreur') };
    if (!s.last_success_at) return { ton: 'gray', texte: t('nonConfiguree') };
    return { ton: 'green', texte: t('aJour') };
  };
  const statutDe = (code: string) => (data?.sources || []).find((s: any) => s.source === (code === 'gsc' ? 'mie_gsc' : code));

  const opps: any[] = data?.opportunites || [];

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: MI_CSS }} />
      <div className="sc-head">
        <div style={{ maxWidth: 780 }}>
          <div className="sc-title">{t('titre')}</div>
          <div className="sc-sub">{t('sousTitre')}</div>
        </div>
        <div className="sc-actions mi-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="sc-btn sc-btn-secondary" onClick={charger} disabled={loading}><span className="ms">refresh</span>{t('actualiser')}</button>
          <a className="sc-btn sc-btn-secondary" href="/admin/croissance/veille"><span className="ms">travel_explore</span>{t('veille')}</a>
          <button className="sc-btn sc-btn-primary" onClick={recalculer} disabled={busy || loading}><span className="ms">insights</span>{busy ? '…' : t('recalculer')}</button>
        </div>
      </div>

      <div style={{ display: 'grid', gap: 12 }}>
        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('synthese'), data?.synthese ? (
            <span style={{ fontSize: 11.5, color: T.muted }}>
              {jour(data.synthese.semaine)} · {data.synthese.source === 'ia' ? t('syntheseIA') : t('syntheseCalculee')}
            </span>
          ) : undefined)}
          {loading ? <div className="sc-empty">{tc('loading')}</div> : !data?.synthese ? <div className="sc-empty">{t('syntheseAucune')}</div> : (
            <div className="mi-note" style={{ whiteSpace: 'pre-wrap', color: T.ink, fontSize: 13, borderBottom: 'none' }}>{data.synthese.texte}</div>
          )}
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('opportunites'), <span style={{ fontSize: 11.5, color: T.muted }}>{loading ? '…' : opps.length}</span>)}
          {loading ? <div className="sc-empty">{tc('loading')}</div> : !opps.length ? <div className="sc-empty">{t('aucune')}</div> : (
            <div className="sc-scroll-x">
              <table className="sc-table sc-stack">
                <thead><tr>
                  <th>{t('sujet')}</th><th>{t('sources')}</th><th>{t('demande')}</th><th>{t('evolution')}</th>
                  <th>{t('confiance')}</th><th>{t('rentabilite')}</th><th>{t('action')}</th><th>{t('verifie')}</th>
                </tr></thead>
                <tbody>
                  {opps.map(o => {
                    const s = o.signals || {};
                    const type = String(o.type || '').replace('mie.', 't_');
                    return (
                      <Fragment key={o.id}>
                        <tr className="mi-ligne">
                          <td data-label={t('sujet')}>
                            <div className="mi-chips" style={{ marginBottom: 4 }}>
                              <span className="sc-badge" style={badge(type === 't_reassort' ? 'amber' : type === 't_demande_exprimee' ? 'plum' : type === 't_recherche_sans_produit' ? 'blue' : 'green')}>{tt(type)}</span>
                              <span className="mi-chip">{t('intention')} : {tt('int_' + (s.intention || 'popularite'))}</span>
                            </div>
                            <div style={{ fontWeight: 600, color: T.ink }}>{s.sujet || o.title}</div>
                            {s.catalogue?.produit && <div style={{ fontSize: 11.5, color: T.muted }}>{s.catalogue.produit} · {s.catalogue.correspondance}</div>}
                          </td>
                          <td data-label={t('sources')}><div className="mi-chips">{(s.sources || []).map((x: string) => <span key={x} className="mi-chip">{x}</span>)}</div></td>
                          <td data-label={t('demande')}>{tt('niv_' + (s.demande?.niveau || 'faible'))}</td>
                          <td data-label={t('evolution')}>{evolution(s.evolution)}</td>
                          <td data-label={t('confiance')}>{tt('niv_' + (s.confiance === 'forte' ? 'fort' : s.confiance === 'moyenne' ? 'moyen' : 'faible'))}</td>
                          <td data-label={t('rentabilite')} className="sc-num">{s.rentabilite?.marge_unitaire_eur === null ? t('aChiffrer') : eur(s.rentabilite?.valeur_90j_eur)}</td>
                          <td data-label={t('action')} style={{ minWidth: 240 }}>{s.action_recommandee}</td>
                          <td data-label={t('verifie')}>
                            {quand(s.verifie_le || o.updated_at)}
                            <div><button className="sc-btn sc-btn-ghost" style={{ padding: '2px 6px', fontSize: 11.5 }} onClick={() => setOuvert(ouvert === o.id ? null : o.id)}>{t('details')}</button></div>
                          </td>
                        </tr>
                        {ouvert === o.id && (
                          <tr className="mi-detail"><td colSpan={8}>
                            <div style={{ display: 'grid', gap: 6, padding: '6px 0' }}>
                              <div><b>{t('concurrence')}</b> : {s.concurrence && typeof s.concurrence === 'object' ? `${s.concurrence.concurrents ?? 0} · ${s.concurrence.prix_median_eur != null ? eur(s.concurrence.prix_median_eur) : s.concurrence.enseigne || '—'}` : t('aVenir')} · <b>{t('saisonnalite')}</b> : {s.saison ? `${jour(s.saison.date_pic)} · ${t('limiteStock')} ${jour(s.saison.date_limite_stock)} · ${t('derniereTournee')} ${jour(s.saison.derniere_tournee)}` : t('aVenir')}</div>
                              {s.saison?.sujets?.length > 0 && <div className="mi-chips">{s.saison.sujets.map((x: any) => <span key={x.cle} className="mi-chip">{x.produit || x.cle} · {x.catalogue}{x.profil ? ` · ×${x.profil.coefficient_a_la_fete}` : ''}</span>)}</div>}
                              <div><b>{t('rentabilite')}</b> : {s.rentabilite?.hypotheses} ({s.rentabilite?.origine_marge})</div>
                              <pre>{JSON.stringify(s.demande?.par_source || {}, null, 2)}</pre>
                            </div>
                          </td></tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('saisons'))}
          <div className="mi-note">{t('saisonsAide')}</div>
          {!!(data?.calendrier || []).length && (
            <div className="sc-scroll-x">
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('fete')}</th><th>{t('periode')}</th><th>{t('preparation')}</th><th>{t('sujet')}</th></tr></thead>
                <tbody>{data.calendrier.map((e: any) => (
                  <tr key={e.code + e.year} style={e.actif ? undefined : { opacity: 0.5 }}>
                    <td data-label={t('fete')}><b style={{ color: T.ink }}>{e.name_fr}</b> <span className="mi-chip">{e.marche}</span></td>
                    <td data-label={t('periode')}>{jour(e.date_debut)} → {jour(e.date_pic)}</td>
                    <td data-label={t('preparation')} className="sc-num">{e.lead_days}</td>
                    <td data-label={t('sujet')}><div className="mi-chips">{(e.sujets || []).map((x: string) => <span key={x} className="mi-chip">{x}</span>)}</div></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          {!!(data?.profils || []).length && (
            <>
              <div className="mi-note"><b>{t('profils')}</b> · {t('profilsAide')}</div>
              <div className="mi-chips" style={{ padding: '10px 15px' }}>
                {data.profils.map((p: any) => (
                  <span key={p.sujet_cle} className="mi-chip">{p.sujet_cle} · {t('semainePic')} {p.semaine_pic} · ×{Number(p.coefficient_pic).toLocaleString(loc, { maximumFractionDigits: 2 })} · {p.source} · {t('annees')} {p.annees_observees} ({tt('niv_' + (p.confiance === 'forte' ? 'fort' : p.confiance === 'moyenne' ? 'moyen' : 'faible'))})</span>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('conc'))}
          <div className="mi-note">{t('concAide')}</div>
          <div className="mi-sources">
            {(data?.concurrents || []).map((c: any) => (
              <div key={c.code}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                  <b style={{ color: T.ink }}>{c.nom}</b>
                  <span className="sc-badge" style={badge(c.valide ? 'green' : 'gray')}>{c.valide ? t('valide') : t('propose')}</span>
                </div>
                <div style={{ color: T.muted, marginTop: 4 }}>{c.pays} · {c.role}{c.url ? <> · <a href={c.url} target="_blank" rel="noopener noreferrer">{c.url.replace(/^https:\/\//, '')}</a></> : null}</div>
                {c.positionnement && <div style={{ marginTop: 4 }}>{c.positionnement}</div>}
                <div style={{ marginTop: 4, color: c.collecte_auto_statut === 'interdite' ? '#b42318' : T.muted }}>
                  {c.collecte_auto_statut === 'interdite' ? t('collecteInterdite') : c.collecte_auto_statut === 'non_evaluee' ? t('collecteNonEvaluee') : c.collecte_auto_statut}
                </div>
                <div className="mi-actions" style={{ marginTop: 6 }}>
                  <button className="sc-btn sc-btn-secondary" style={{ padding: '2px 8px', fontSize: 11.5 }} disabled={busy} onClick={() => validerConcurrent(c.code, !c.valide)}>
                    {c.valide ? t('retirer') : t('valider')}
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div className="mi-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '12px 15px', borderTop: `1px solid ${T.borderFaint}` }}>
            <input type="file" accept=".csv,text/csv" onChange={e => setReleves(e.target.files?.[0] || null)} />
            <button className="sc-btn sc-btn-primary" onClick={importerReleves} disabled={!releves || busy}><span className="ms">upload</span>{t('importerReleves')}</button>
          </div>
          {!!(data?.observations || []).length && (
            <div className="sc-scroll-x">
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('dernierReleve')}</th><th>{t('sujet')}</th><th>Prix</th><th>{t('livraison')}</th><th>{t('verifie')}</th></tr></thead>
                <tbody>{data.observations.slice(0, 30).map((o: any, i: number) => (
                  <tr key={o.competitor_code + o.type + o.libelle + i}>
                    <td data-label={t('dernierReleve')}>{o.competitor_nom} <span className="mi-chip">{o.type}</span>{o.nouveaute ? <span className="mi-chip">{t('t_nouveaute_suede')}</span> : null}</td>
                    <td data-label={t('sujet')}>{o.url ? <a href={o.url} target="_blank" rel="noopener noreferrer">{o.libelle}</a> : o.libelle}{o.disponible === false ? ' · ✕' : ''}</td>
                    <td data-label="Prix" className="sc-num">{o.prix_eur !== null ? eur(o.prix_eur) : '—'}{o.prix_barre_eur !== null && o.prix_barre_eur !== undefined ? <> <s style={{ color: T.muted }}>{eur(o.prix_barre_eur)}</s></> : null}</td>
                    <td data-label={t('livraison')}>{o.frais_livraison_eur !== null && o.frais_livraison_eur !== undefined ? eur(o.frais_livraison_eur) : '—'}{o.seuil_livraison_eur !== null && o.seuil_livraison_eur !== undefined ? ` · ≥ ${eur(o.seuil_livraison_eur)}` : ''}</td>
                    <td data-label={t('verifie')}>{jour(o.observe_le)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('registre'))}
          <div className="mi-sources">
            {(data?.registre || []).map((r: any) => {
              const st = statutDe(r.code);
              const e = etatSource(st);
              return (
                <div key={r.code}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <b style={{ color: T.ink }}>{r.nom}</b><span className="sc-badge" style={badge(e.ton as keyof typeof BADGE)}>{e.texte}</span>
                  </div>
                  <div style={{ color: T.muted, marginTop: 4 }}>{r.mesure}</div>
                  {st?.last_success_at && <div style={{ marginTop: 4 }}>{quand(st.last_success_at)}</div>}
                  {st?.last_error && e.ton === 'red' && <div style={{ marginTop: 4, color: '#b42318' }}>{st.last_error}</div>}
                </div>
              );
            })}
          </div>
          <div className="mi-note">
            {(data?.taches || []).map((j: any) => <div key={j.code}>{t('taches')} · {j.code} · {j.cadence} · {j.last_status || '—'} · {quand(j.last_run_at)}{j.last_message ? ' · ' + j.last_message : ''}</div>)}
          </div>
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('trends'))}
          <div className="mi-note">{t('trendsAide')}</div>
          <div className="mi-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '12px 15px' }}>
            <input type="file" accept=".csv,text/csv" onChange={e => setFichier(e.target.files?.[0] || null)} />
            <button className="sc-btn sc-btn-primary" onClick={importer} disabled={!fichier || busy}><span className="ms">upload</span>{t('importer')}</button>
          </div>
          {!!(data?.imports || []).length && (
            <div className="sc-scroll-x">
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('imports')}</th><th>Zone</th><th>Période</th><th>Points</th><th>{t('verifie')}</th></tr></thead>
                <tbody>{data.imports.map((i: any) => (
                  <tr key={i.id}><td>{(i.termes || []).join(', ')}</td><td>{i.geo} · {i.granularite}</td><td>{jour(i.du)} → {jour(i.au)}</td><td className="sc-num">{i.points}</td><td>{quand(i.importe_le)}</td></tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </div>

        {!!(data?.a_confirmer || []).length && (
          <div className="sc-card" style={{ overflow: 'hidden' }}>
            {entete(t('aConfirmer'))}
            <div className="mi-note">{t('aConfirmerAide')}</div>
            <div className="mi-chips" style={{ padding: '12px 15px' }}>
              {data.a_confirmer.map((s: any) => <span key={s.cle} className="mi-chip">{s.libelle}</span>)}
            </div>
          </div>
        )}
      </div>
      {toast && <div className="mi-toast" role="status">{toast}</div>}
    </>
  );
}
