'use client';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { adminFetch } from '@/lib/auth-client';
import { T, BADGE } from '@/lib/admin-theme';
import { useT } from '@/lib/admin-i18n';
import { TRED } from './i18n';

/* ═══════════════════════════════════════════════════════════════
   CROISSANCE → RÉDACTION (migration 123)

   Rapport du jour, calendrier éditorial, brouillons (blog, Instagram,
   Facebook, fiches, corrections SEO et Google Shopping). Le titulaire
   relit, corrige, valide ou rejette ; « Je l'ai publié » ne fait que
   tenir la trace d'une publication faite par lui. Rien n'est publié ici.
   ═══════════════════════════════════════════════════════════════ */

const RD_CSS = `
  .rd-tuiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 10px; padding: 12px 15px; }
  .rd-tuile { border: 1px solid ${T.borderFaint2}; border-radius: 8px; background: #fff; padding: 10px 12px; }
  .rd-tuile .rd-l { font-size: 11.5px; color: ${T.muted}; }
  .rd-tuile .rd-v { font-size: 19px; font-weight: 700; color: ${T.ink}; margin: 2px 0; }
  .rd-tuile .rd-s { font-size: 11.5px; color: ${T.text2b}; }
  .rd-note { font-size: 12px; color: ${T.text2b}; padding: 10px 15px; border-bottom: 1px solid ${T.borderFaint}; }
  .rd-onglets { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 15px; border-bottom: 1px solid ${T.borderFaint}; }
  .rd-detail { padding: 12px 15px; display: grid; gap: 10px; background: ${T.surfaceAlt}; }
  .rd-detail input, .rd-detail textarea { width: 100%; box-sizing: border-box; font: inherit; font-size: 13px; padding: 8px; border: 1px solid ${T.borderFaint2}; border-radius: 6px; background: #fff; }
  .rd-detail textarea { min-height: 280px; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12.5px; }
  .rd-boutons { display: flex; flex-wrap: wrap; gap: 8px; }
  .rd-meta { font-size: 12px; color: ${T.text2b}; word-break: break-word; }
  .rd-meta img { max-width: 160px; max-height: 160px; border-radius: 6px; border: 1px solid ${T.borderFaint2}; display: block; margin-top: 4px; }
  .rd-ligne td { vertical-align: top; }
  @media screen and (max-width: 899px) {
    .sc-scroll-x > .sc-table.sc-stack { min-width: 0; }
    .rd-tuiles { grid-template-columns: 1fr 1fr; }
    .rd-detail textarea { min-height: 220px; }
  }
`;

type Cle = keyof typeof TRED & string;
const badge = (ton: keyof typeof BADGE) => ({ background: BADGE[ton].bg, color: BADGE[ton].fg });
const STATUTS = ['brouillon', 'valide', 'rejete', 'publie'] as const;
const TON_STATUT: Record<string, keyof typeof BADGE> = { brouillon: 'amber', valide: 'green', rejete: 'gray', publie: 'blue', prevu: 'gray', annule: 'gray' };

export default function RedactionCroissancePage() {
  const { t, lang } = useT(TRED);
  const [statut, setStatut] = useState<string>('brouillon');
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [erreur, setErreur] = useState('');
  const [detail, setDetail] = useState<any>(null);
  const [titre, setTitre] = useState('');
  const [corps, setCorps] = useState('');
  const [motif, setMotif] = useState('');
  const [enCours, setEnCours] = useState(false);
  const [copie, setCopie] = useState(false);

  const loc = lang === 'sv' ? 'sv-SE' : lang === 'en' ? 'en-GB' : 'fr-FR';
  const nb = (n: any, d = 0) => (n === null || n === undefined ? '—' : Number(n).toLocaleString(loc, { maximumFractionDigits: d }));
  const eur = (n: any) => (n === null || n === undefined ? '—' : (Number(n) || 0).toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €');
  const usd = (n: any) => (n === null || n === undefined ? '—' : (Number(n) || 0).toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' $');
  // Répartition web / caisse (rapports écrits avant la séparation : rien d'affiché).
  const parCanal = (v: any) => (v?.web && v?.caisse
    ? ` · ${t('web')} ${nb(v.web.commandes)} (${eur(v.web.total_eur)}) · ${t('caisse')} ${nb(v.caisse.commandes)} (${eur(v.caisse.total_eur)})${v.hors_eur ? ` · ${nb(v.hors_eur)} ${t('horsEur')}` : ''}`
    : '');
  const jour = (d?: string | null) => (d ? new Date(String(d).slice(0, 10) + 'T12:00:00Z').toLocaleDateString(loc, { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: '2-digit' }) : '—');
  const quand = (d?: string | null) => (d ? new Date(d).toLocaleString(loc, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : t('jamais'));
  const tt = (cle: string) => (cle in TRED ? t(cle as Cle) : cle);

  async function charger(s = statut) {
    setLoading(true); setErreur('');
    try {
      const d = await adminFetch(`/api/growth/redaction?statut=${encodeURIComponent(s)}`).then(r => r.json());
      if (d.error) throw new Error(d.error);
      setData(d);
    } catch (e: any) { setErreur(e?.message || 'Erreur'); }
    finally { setLoading(false); }
  }
  useEffect(() => { charger(statut); }, [statut]); // eslint-disable-line react-hooks/exhaustive-deps

  async function ouvrir(id: string) {
    if (detail?.id === id) { setDetail(null); return; }
    setMotif(''); setCopie(false);
    await lire(id);
  }

  async function lire(id: string) {
    setErreur('');
    try {
      const d = await adminFetch(`/api/growth/redaction/${id}`).then(r => r.json());
      if (d.error) throw new Error(d.error);
      setDetail(d); setTitre(d.titre || ''); setCorps(d.corps || '');
    } catch (e: any) { setErreur(e?.message || 'Erreur'); }
  }

  async function envoyer(corpsRequete: Record<string, string>) {
    if (!detail) return;
    setEnCours(true); setErreur('');
    try {
      const r = await adminFetch(`/api/growth/redaction/${detail.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpsRequete),
      }).then(x => x.json());
      if (r.error) throw new Error(r.error);
      if (corpsRequete.statut) setDetail(null); else await lire(detail.id);
      await charger();
    } catch (e: any) { setErreur(e?.message || 'Erreur'); }
    finally { setEnCours(false); }
  }

  async function copier() {
    try { await navigator.clipboard.writeText(`${titre}\n\n${corps}`); setCopie(true); setTimeout(() => setCopie(false), 2000); } catch { /* presse-papiers refusé */ }
  }

  const entete = (titreBloc: string, droite?: ReactNode) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '12px 15px', borderBottom: `1px solid ${T.borderFaint}` }}>
      <div style={{ fontWeight: 600, color: T.ink, fontSize: 13.5 }}>{titreBloc}</div>{droite}
    </div>
  );

  const rap = data?.rapport?.contenu;
  const env = data?.ia?.enveloppe;
  const comptes = data?.comptes || {};
  const total = (s: string) => Object.values(comptes[s] || {}).reduce((a: number, b: any) => a + Number(b), 0);
  const meta = detail?.meta || {};
  const modifiable = detail?.statut === 'brouillon';
  const modifie = !!detail && (titre !== detail.titre || corps !== detail.corps);

  return (
    <div className="sc-page">
      <style>{RD_CSS}</style>
      <div className="sc-head">
        <div style={{ maxWidth: 800 }}>
          <div className="sc-title">{t('titre')}</div>
          <div className="sc-sub">{t('sousTitre')}</div>
        </div>
        <div className="sc-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="sc-btn sc-btn-secondary" onClick={() => charger()} disabled={loading}><span className="ms">refresh</span>{t('actualiser')}</button>
          <a className="sc-btn sc-btn-secondary" href="/admin/croissance/acquisition"><span className="ms">manage_search</span>{t('acquisition')}</a>
        </div>
      </div>

      {erreur && <div className="sc-card" style={{ padding: 12, color: T.red, marginBottom: 12 }}>{erreur}</div>}

      <div style={{ display: 'grid', gap: 12 }}>
        <div className="sc-card" style={{ padding: '10px 15px', fontSize: 12.5, color: T.text2b }}>
          {data?.ia?.actif
            ? <span><span className="sc-badge" style={badge('green')}>{t('iaActive')}</span> {usd(env ? Number(env.reel_usd) + Number(env.engage_usd) : null)} / {usd(env?.plafond_usd)} · {t('depense')}</span>
            : <span><span className="sc-badge" style={badge('gray')}>IA</span> {t('iaCoupee')}</span>}
        </div>

        <div className="sc-card" style={{ padding: 0 }}>
          {entete(`${t('rapport')}${data?.rapport ? ` · ${jour(data.rapport.jour)}` : ''}`)}
          {!rap ? <div className="rd-note">{loading ? '…' : t('aucunRapport')}</div> : (
            <>
              <div className="rd-tuiles">
                <div className="rd-tuile">
                  <div className="rd-l">{t('ventesHier')}</div>
                  <div className="rd-v">{nb(rap.ventes?.hier?.commandes)} <span style={{ fontSize: 12, fontWeight: 500 }}>{t('commandes')}</span></div>
                  <div className="rd-s">{eur(rap.ventes?.hier?.total_eur)}{parCanal(rap.ventes?.hier)}</div>
                </div>
                <div className="rd-tuile">
                  <div className="rd-l">{t('ventes7')}</div>
                  <div className="rd-v">{nb(rap.ventes?.sept_jours?.commandes)} <span style={{ fontSize: 12, fontWeight: 500 }}>{t('commandes')}</span></div>
                  <div className="rd-s">{eur(rap.ventes?.sept_jours?.total_eur)}{parCanal(rap.ventes?.sept_jours)}</div>
                </div>
                <div className="rd-tuile">
                  <div className="rd-l">{t('propositions')}</div>
                  <div className="rd-v">{nb((rap.opportunites || []).reduce((s: number, o: any) => s + o.ouvertes, 0))}</div>
                  <div className="rd-s">{(rap.opportunites || []).map((o: any) => `${o.engine} ${o.ouvertes}${o.nouvelles ? ` (+${o.nouvelles} ${t('nouvelles')})` : ''}`).join(' · ') || '—'}</div>
                </div>
                <div className="rd-tuile">
                  <div className="rd-l">{t('brouillons')}</div>
                  <div className="rd-v">{nb((rap.brouillons || []).reduce((s: number, b: any) => s + b.a_relire, 0))}</div>
                  <div className="rd-s">{rap.actions_en_attente ? `${nb(rap.actions_en_attente)} ${t('actionsAttente')}` : '—'}</div>
                </div>
              </div>
              {rap.ventes && <div className="rd-note" style={{ borderTop: `1px solid ${T.borderFaint}`, fontSize: 11.5, color: T.text2b }}>{t('perimetre')}</div>}
              <div className="rd-note" style={{ borderTop: `1px solid ${T.borderFaint}` }}>
                <strong>{t('alertes')} : </strong>
                {(rap.alertes || []).length ? <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>{rap.alertes.map((a: string) => <li key={a}>{a}</li>)}</ul> : t('aucuneAlerte')}
              </div>
            </>
          )}
        </div>

        <div className="sc-card" style={{ padding: 0 }}>
          {entete(t('brouillons'))}
          <div className="rd-onglets">
            {STATUTS.map(s => (
              <button key={s} className={`sc-btn ${statut === s ? 'sc-btn-primary' : 'sc-btn-secondary'}`} onClick={() => { setDetail(null); setStatut(s); }}>
                {t(`st_${s}` as Cle)} ({nb(total(s))})
              </button>
            ))}
          </div>
          {statut === 'valide' && <div className="rd-note">{t('nePublieRien')}</div>}
          <div className="sc-scroll-x">
            <table className="sc-table sc-stack">
              <thead><tr><th>{t('prevuLe')}</th><th>{t('canal')}</th><th>{t('titreBrouillon')}</th><th>{t('source')}</th><th /></tr></thead>
              <tbody>
                {(data?.brouillons || []).length === 0 && <tr><td colSpan={5} style={{ color: T.muted }}>{loading ? '…' : t('aucunBrouillon')}</td></tr>}
                {(data?.brouillons || []).map((b: any) => (
                  <Fragment key={b.id}>
                    <tr className="rd-ligne">
                      <td data-label={t('prevuLe')}>{jour(b.prevu_le)}</td>
                      <td data-label={t('canal')}><span className="sc-badge" style={badge('blue')}>{tt(`c_${b.canal}`)}</span> <span style={{ fontSize: 11.5, color: T.muted }}>{b.type}</span></td>
                      <td data-label={t('titreBrouillon')}>{b.titre}{b.motif ? <div style={{ fontSize: 11.5, color: T.muted }}>{b.motif}</div> : null}</td>
                      <td data-label={t('source')}>{b.source === 'ia' ? `${t('ia')} · ${b.modele || ''}` : t('modele')}</td>
                      <td><button className="sc-btn sc-btn-secondary" onClick={() => ouvrir(b.id)}>{detail?.id === b.id ? t('fermer') : t('ouvrir')}</button></td>
                    </tr>
                    {detail?.id === b.id && (
                      <tr><td colSpan={5} style={{ padding: 0 }}>
                        <div className="rd-detail">
                          <label className="rd-meta">{t('titreBrouillon')}<input value={titre} onChange={e => setTitre(e.target.value)} disabled={!modifiable} maxLength={200} /></label>
                          <label className="rd-meta">{t('texte')}<textarea value={corps} onChange={e => setCorps(e.target.value)} disabled={!modifiable} maxLength={20000} /></label>
                          {meta.image_url && <div className="rd-meta">{t('visuel')}<img src={String(meta.image_url)} alt="" /></div>}
                          {meta.lien && <div className="rd-meta">{t('lien')} : {String(meta.lien)}</div>}
                          {Array.isArray(meta.liens_internes) && meta.liens_internes.length > 0 && <div className="rd-meta">{t('liens')} : {meta.liens_internes.join(' · ')}</div>}
                          {modifiable && <input placeholder={t('motif')} value={motif} onChange={e => setMotif(e.target.value)} maxLength={500} />}
                          <div className="rd-boutons">
                            <button className="sc-btn sc-btn-secondary" onClick={copier}><span className="ms">content_copy</span>{copie ? t('copie') : t('copier')}</button>
                            {modifiable && modifie && <button className="sc-btn sc-btn-secondary" disabled={enCours} onClick={() => envoyer({ titre, corps })}>{t('enregistrer')}</button>}
                            {modifiable && <button className="sc-btn sc-btn-primary" disabled={enCours || modifie} onClick={() => envoyer({ statut: 'valide' })}>{t('valider')}</button>}
                            {(modifiable || detail.statut === 'valide') && <button className="sc-btn sc-btn-secondary" disabled={enCours || !motif.trim()} onClick={() => envoyer({ statut: 'rejete', motif })}>{t('rejeter')}</button>}
                            {detail.statut === 'valide' && <button className="sc-btn sc-btn-primary" disabled={enCours} onClick={() => envoyer({ statut: 'publie' })}>{t('publie')}</button>}
                            {(detail.statut === 'valide' || detail.statut === 'rejete') && <button className="sc-btn sc-btn-secondary" disabled={enCours} onClick={() => envoyer({ statut: 'brouillon' })}>{t('remettre')}</button>}
                          </div>
                        </div>
                      </td></tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="sc-card" style={{ padding: 0 }}>
          {entete(t('calendrier'))}
          <div className="sc-scroll-x">
            <table className="sc-table sc-stack">
              <thead><tr><th>{t('jour')}</th><th>{t('canal')}</th><th>{t('theme')}</th><th>{t('sujet')}</th><th>{t('etat')}</th></tr></thead>
              <tbody>
                {(data?.calendrier || []).length === 0 && <tr><td colSpan={5} style={{ color: T.muted }}>{loading ? '…' : t('calendrierVide')}</td></tr>}
                {(data?.calendrier || []).map((c: any) => (
                  <tr key={c.id} className="rd-ligne">
                    <td data-label={t('jour')}>{jour(c.jour)}</td>
                    <td data-label={t('canal')}>{tt(`c_${c.canal}`)}</td>
                    <td data-label={t('theme')}>{tt(`t_${c.theme}`)}</td>
                    <td data-label={t('sujet')}>{c.titre}{c.angle ? <div style={{ fontSize: 11.5, color: T.muted }}>{c.angle}</div> : null}</td>
                    <td data-label={t('etat')}><span className="sc-badge" style={badge(TON_STATUT[c.statut] || 'gray')}>{tt(`cal_${c.statut}`)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="sc-card" style={{ padding: 0 }}>
          {entete(t('taches'))}
          <div className="sc-scroll-x">
            <table className="sc-table sc-stack">
              <tbody>
                {(data?.taches || []).map((j: any) => (
                  <tr key={j.code} className="rd-ligne">
                    <td><code>{j.code}</code> <span style={{ fontSize: 11.5, color: T.muted }}>{j.cadence}</span></td>
                    <td><span className="sc-badge" style={badge(j.last_status === 'ok' ? 'green' : j.last_status === 'erreur' ? 'red' : 'gray')}>{j.last_status || '—'}</span> <span style={{ fontSize: 11.5, color: T.muted }}>{t('derniere')} {quand(j.last_run_at)}</span></td>
                    <td style={{ fontSize: 12, color: T.text2b }}>{j.last_message || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
