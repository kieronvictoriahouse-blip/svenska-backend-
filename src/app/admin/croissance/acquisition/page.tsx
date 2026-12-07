'use client';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { adminFetch } from '@/lib/auth-client';
import { T, BADGE } from '@/lib/admin-theme';
import { useT } from '@/lib/admin-i18n';
import { TACQ } from './i18n';

/* ═══════════════════════════════════════════════════════════════
   CROISSANCE → ACQUISITION (moteurs SEO et SHP, migration 120)

   Search Console, Google Shopping (fiches gratuites), GA4, couverture
   de l'index, état Merchant, propositions SEO et Shopping ouvertes, et
   rappel du contrat SEO de la MIE. Lecture seule : rien n'est exécuté.
   ═══════════════════════════════════════════════════════════════ */

const AQ_CSS = `
  .aq-tuiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 10px; }
  .aq-tuile { border: 1px solid ${T.borderFaint2}; border-radius: 8px; background: #fff; padding: 10px 12px; }
  .aq-tuile .aq-l { font-size: 11.5px; color: ${T.muted}; display: flex; justify-content: space-between; gap: 6px; }
  .aq-tuile .aq-v { font-size: 20px; font-weight: 700; color: ${T.ink}; margin: 2px 0; }
  .aq-tuile .aq-s { font-size: 11.5px; color: ${T.text2b}; }
  .aq-chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .aq-chip { font-size: 11px; color: ${T.text2b}; background: ${T.surfaceAlt}; border: 1px solid ${T.borderFaint2}; border-radius: 5px; padding: 1px 6px; white-space: nowrap; }
  .aq-note { font-size: 12px; color: ${T.text2b}; padding: 10px 15px; border-bottom: 1px solid ${T.borderFaint}; }
  .aq-detail { background: ${T.surfaceAlt}; font-size: 12px; color: ${T.text2b}; }
  .aq-detail pre { white-space: pre-wrap; word-break: break-word; margin: 0; font-size: 11.5px; }
  .aq-ligne td { vertical-align: top; }
  .aq-url { word-break: break-all; }
  @media screen and (max-width: 899px) {
    .sc-scroll-x > .sc-table.sc-stack { min-width: 0; }
    .aq-tuiles { grid-template-columns: 1fr 1fr; }
    .aq-tuile .aq-v { font-size: 17px; }
  }
`;

type Cle = keyof typeof TACQ & string;
const badge = (ton: keyof typeof BADGE) => ({ background: BADGE[ton].bg, color: BADGE[ton].fg });
const TON_TYPE: Record<string, keyof typeof BADGE> = {
  'seo.indexation': 'red', 'seo.canonique': 'amber', 'seo.snippet_ctr': 'blue',
  'shp.refus': 'red', 'shp.qualite': 'amber', 'shp.sans_clic': 'blue', 'shp.absent': 'plum', 'shp.masques': 'gray',
};

export default function AcquisitionCroissancePage() {
  const { t, tc, lang } = useT(TACQ);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [erreur, setErreur] = useState('');
  const [ouvert, setOuvert] = useState<string | null>(null);

  const loc = lang === 'sv' ? 'sv-SE' : lang === 'en' ? 'en-GB' : 'fr-FR';
  const nb = (n: any, d = 0) => (n === null || n === undefined ? '—' : Number(n).toLocaleString(loc, { maximumFractionDigits: d }));
  const eur = (n: any) => (n === null || n === undefined ? '—' : (Number(n) || 0).toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €');
  const jour = (d?: string | null) => (d ? new Date(String(d).slice(0, 10) + 'T12:00:00Z').toLocaleDateString(loc, { timeZone: 'UTC' }) : '—');
  const quand = (d?: string | null) => (d ? new Date(d).toLocaleString(loc, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : t('jamais'));
  const tt = (cle: string) => (cle in TACQ ? t(cle as Cle) : cle);
  const ecart = (a: number, b: number) => (b > 0 ? `${a >= b ? '+' : ''}${nb(((a - b) / b) * 100, 0)} %` : '—');
  const chemin = (u: string) => { try { return new URL(u).pathname; } catch { return u; } };

  async function charger() {
    setLoading(true); setErreur('');
    try {
      const d = await adminFetch('/api/growth/acquisition').then(r => r.json());
      if (d.error) throw new Error(d.error);
      setData(d);
    } catch (e: any) { setErreur(e?.message || 'Erreur'); }
    finally { setLoading(false); }
  }
  useEffect(() => { charger(); }, []);

  const entete = (titre: string, droite?: ReactNode) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '12px 15px', borderBottom: `1px solid ${T.borderFaint}` }}>
      <div style={{ fontWeight: 600, color: T.ink, fontSize: 13.5 }}>{titre}</div>{droite}
    </div>
  );
  const nature = (cle: 'reel' | 'estime' | 'manquant') => (
    <span className="sc-badge" style={badge(cle === 'reel' ? 'green' : cle === 'estime' ? 'amber' : 'gray')}>{t(cle)}</span>
  );

  const r = data?.recherche;
  const opps: any[] = data?.opportunites || [];
  const organique = (data?.ga4?.canaux || []).find((c: any) => c.canal === 'Organic Search');

  return (
    <div className="sc-page">
      <style>{AQ_CSS}</style>
      <div className="sc-head">
        <div style={{ maxWidth: 780 }}>
          <div className="sc-title">{t('titre')}</div>
          <div className="sc-sub">{t('sousTitre')}</div>
        </div>
        <div className="sc-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="sc-btn sc-btn-secondary" onClick={charger} disabled={loading}><span className="ms">refresh</span>{t('actualiser')}</button>
          <a className="sc-btn sc-btn-secondary" href="/admin/croissance/marche"><span className="ms">insights</span>{t('marche')}</a>
        </div>
      </div>

      {erreur && <div className="sc-card" style={{ padding: 12, color: T.red, marginBottom: 12 }}>{erreur}</div>}

      <div style={{ display: 'grid', gap: 12 }}>
        <div className="aq-tuiles">
          <div className="aq-tuile">
            <div className="aq-l"><span>{t('recherche')}</span>{nature('reel')}</div>
            <div className="aq-v">{loading ? '…' : nb(r?.actuel?.clics)} <span style={{ fontSize: 12, fontWeight: 500 }}>{t('clics')}</span></div>
            <div className="aq-s">{nb(r?.actuel?.impressions)} {t('impressions')} · {t('position')} {nb(r?.actuel?.position, 1)}</div>
            <div className="aq-s">{ecart(r?.actuel?.clics || 0, r?.precedent?.clics || 0)} {t('vsPrecedent')}{r?.periode ? ` · ${jour(r.periode.du)} → ${jour(r.periode.au)}` : ''}</div>
          </div>
          <div className="aq-tuile">
            <div className="aq-l"><span>{t('shopping')}</span>{nature('reel')}</div>
            <div className="aq-v">{loading ? '…' : nb(data?.shopping?.gratuit?.clics)} <span style={{ fontSize: 12, fontWeight: 500 }}>{t('clics')}</span></div>
            <div className="aq-s">{nb(data?.shopping?.gratuit?.impressions)} {t('impressions')}</div>
            <div className="aq-s">{data?.shopping?.periode ? `${jour(data.shopping.periode.du)} → ${jour(data.shopping.periode.au)}` : '—'}</div>
          </div>
          <div className="aq-tuile">
            <div className="aq-l"><span>{t('ga4')} · Organic Search</span>{nature('reel')}</div>
            <div className="aq-v">{loading ? '…' : nb(organique?.sessions ?? 0)}</div>
            <div className="aq-s">{eur(organique?.ca_eur ?? 0)} · {t('consenties')}</div>
          </div>
          <div className="aq-tuile">
            <div className="aq-l"><span>{t('index')}</span>{nature('reel')}</div>
            <div className="aq-v">{loading ? '…' : `${nb(data?.index?.indexees)} / ${nb(data?.index?.urls)}`}</div>
            <div className="aq-s">{t('couvertureAide')}</div>
          </div>
        </div>
        <div className="aq-note" style={{ border: `1px solid ${T.borderFaint2}`, borderRadius: 8, background: '#fff' }}>{t('nePasAdditionner')}</div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('propositions'), <span style={{ fontSize: 11.5, color: T.muted }}>{loading ? '…' : opps.length}</span>)}
          {loading ? <div className="sc-empty">{tc('loading')}</div> : !opps.length ? <div className="sc-empty">{t('aucune')}</div> : (
            <div className="sc-scroll-x">
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('sujet')}</th><th className="sc-num">{t('valeur90')}</th><th>{t('action')}</th><th /></tr></thead>
                <tbody>
                  {opps.map((o: any) => {
                    const s = o.signals || {};
                    const v = s.valeur || {};
                    return (
                      <Fragment key={o.id}>
                        <tr className="aq-ligne">
                          <td data-label={t('sujet')}>
                            <div className="aq-chips" style={{ marginBottom: 4 }}>
                              <span className="sc-badge" style={badge(TON_TYPE[o.type] || 'gray')}>{tt(o.type)}</span>
                              <span className="aq-chip">{o.engine}</span>
                              {s.probleme && <span className="aq-chip">{tt(s.probleme)}</span>}
                            </div>
                            <div style={{ fontWeight: 600, color: T.ink }} className="aq-url">{o.title}</div>
                          </td>
                          <td data-label={t('valeur90')} className="sc-num">
                            {v.statut === 'estimée' ? <>{eur(o.value_90d_eur)} {nature('estime')}</> : nature('manquant')}
                          </td>
                          <td data-label={t('action')} style={{ minWidth: 240 }}>{s.action || s.constat || '—'}</td>
                          <td><button className="sc-btn sc-btn-ghost" style={{ padding: '2px 6px', fontSize: 11.5 }} onClick={() => setOuvert(ouvert === o.id ? null : o.id)}>{t('details')}</button></td>
                        </tr>
                        {ouvert === o.id && (
                          <tr className="aq-detail"><td colSpan={4}><pre>{JSON.stringify(s, null, 2)}</pre></td></tr>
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
          {entete(t('merchant'), <span style={{ fontSize: 11.5, color: T.muted }}>{jour(data?.merchant?.jour)}</span>)}
          <div className="aq-note">{t('merchantAide')}</div>
          <div className="aq-chips" style={{ padding: '10px 15px' }}>
            {Object.entries(data?.merchant?.statuts || {}).map(([k, n]) => <span key={k} className="aq-chip">{k} · {nb(n)}</span>)}
          </div>
          {(data?.merchant?.motifs || []).length > 0 && (
            <div className="sc-scroll-x">
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('motif')}</th><th className="sc-num">{t('produits')}</th></tr></thead>
                <tbody>
                  {data.merchant.motifs.map((m: any) => (
                    <tr key={m.motif}><td data-label={t('motif')}>{m.motif}</td><td data-label={t('produits')} className="sc-num">{nb(m.produits)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('couverture'), <span style={{ fontSize: 11.5, color: T.muted }}>{nb(data?.index?.urls)} URL</span>)}
          <div className="aq-chips" style={{ padding: '10px 15px' }}>
            <span className="aq-chip">{t('indexees')} · {nb(data?.index?.indexees)}</span>
            {Object.entries(data?.index?.par_probleme || {}).map(([k, n]) => <span key={k} className="aq-chip">{tt(k)} · {nb(n)}</span>)}
          </div>
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('pages'))}
          {!(r?.pages || []).length ? <div className="sc-empty">—</div> : (
            <div className="sc-scroll-x">
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('page')}</th><th className="sc-num">{t('clics')}</th><th className="sc-num">{t('impressions')}</th><th className="sc-num">{t('position')}</th></tr></thead>
                <tbody>
                  {r.pages.map((p: any) => (
                    <tr key={p.page}>
                      <td data-label={t('page')} className="aq-url">{chemin(p.page)}</td>
                      <td data-label={t('clics')} className="sc-num">{nb(p.clics)}</td>
                      <td data-label={t('impressions')} className="sc-num">{nb(p.impressions)}</td>
                      <td data-label={t('position')} className="sc-num">{nb(p.position, 1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('canaux'), <span style={{ fontSize: 11.5, color: T.muted }}>{t('consenties')}</span>)}
          {!(data?.ga4?.canaux || []).length ? <div className="sc-empty">—</div> : (
            <div className="sc-scroll-x">
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('canal')}</th><th className="sc-num">{t('sessions')}</th><th className="sc-num">{t('ca')}</th></tr></thead>
                <tbody>
                  {data.ga4.canaux.map((c: any) => (
                    <tr key={c.canal}>
                      <td data-label={t('canal')}>{c.canal}</td>
                      <td data-label={t('sessions')} className="sc-num">{nb(c.sessions)}</td>
                      <td data-label={t('ca')} className="sc-num">{eur(c.ca_eur)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('mie'), <a className="sc-btn sc-btn-ghost" style={{ padding: '2px 8px', fontSize: 11.5 }} href="/admin/croissance/marche">{t('marche')}</a>)}
          <div className="aq-note">{t('mieAide')}</div>
          {!(data?.mie_seo || []).length ? <div className="sc-empty">—</div> : (
            <div className="aq-chips" style={{ padding: '10px 15px' }}>
              {data.mie_seo.map((m: any) => (
                <span key={m.opportunite_id} className="aq-chip">{m.type} · {m.sujet}{m.page_cible ? ` · ${m.page_cible}` : ''} · {t('score')} {nb(m.score)}</span>
              ))}
            </div>
          )}
        </div>

        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('sources'))}
          <div className="aq-chips" style={{ padding: '10px 15px' }}>
            {(data?.sources || []).map((s: any) => (
              <span key={s.source} className="aq-chip">{s.source} · {t('derniereReussite')} {quand(s.last_success_at)}{s.last_error ? ' · ⚠' : ''}</span>
            ))}
            {(data?.taches || []).map((j: any) => (
              <span key={j.code} className="aq-chip" style={j.enabled ? undefined : { opacity: 0.5 }}>{j.code} · {t('dernierPassage')} {quand(j.last_run_at)} · {j.last_status || '—'}</span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
