'use client';
import { useEffect, useState } from 'react';
import { adminFetch } from '@/lib/auth-client';
import { T, BADGE } from '@/lib/admin-theme';
import { useT } from '@/lib/admin-i18n';
import { TOD } from './i18n';

/* ═══════════════════════════════════════════════════════════════
   COMPTABILITÉ → ODOO (lib/odoo, migration 071)

   Réglages du connecteur, file des pièces qui partent vers Odoo, et ce
   que la tâche Claude a relevé au retour : pièces validées ou en
   anomalie, factures fournisseurs reçues par la plateforme agréée.
   ═══════════════════════════════════════════════════════════════ */

const OD_CSS = `
  .od-toast { position: fixed; bottom: 24px; right: 24px; background: ${T.ink}; color: #fff; padding: 10px 18px; border-radius: 7px; font-size: 12.5px; z-index: 300; max-width: 420px; }
  .od-code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; background: ${T.surfaceAlt}; border: 1px solid ${T.border}; border-radius: 6px; padding: 8px 10px; overflow-wrap: anywhere; }
  @media screen and (max-width: 899px) {
    .od-grid { grid-template-columns: minmax(0, 1fr) !important; }
    .od-actions .sc-btn { min-height: 44px; font-size: 14px !important; }
    .od-toast { left: 12px; right: 12px; bottom: calc(58px + 16px + env(safe-area-inset-bottom)); font-size: 14px; text-align: center; max-width: none; }
  }
`;

const eur = (n: any) => (Number(n) || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';

export default function OdooPage() {
  const { t, tc, lang } = useT(TOD);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState('');
  const [form, setForm] = useState({ aliasVentes: '', aliasAchats: '', aliasStripe: '', depuis: '2026-01-01', url: '' });
  const [jeton, setJeton] = useState('');
  const [progres, setProgres] = useState('');

  const loc = lang === 'sv' ? 'sv-SE' : lang === 'en' ? 'en-GB' : 'fr-FR';
  const jour = (d?: string | null) => d ? new Date(String(d).slice(0, 10) + 'T12:00:00Z').toLocaleDateString(loc, { timeZone: 'UTC' }) : '—';
  const quand = (d?: string | null) => d ? new Date(d).toLocaleString(loc, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : t('jamais');
  const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 5000); };

  async function load() {
    setLoading(true);
    try {
      const d = await adminFetch('/api/odoo').then(r => r.json());
      if (d.error) throw new Error(d.error);
      setData(d);
      setForm({ aliasVentes: d.config.aliasVentes || '', aliasAchats: d.config.aliasAchats || '', aliasStripe: d.config.aliasStripe || '', depuis: d.config.depuis || '2026-01-01', url: d.config.url || '' });
    } catch (e: any) { say(e?.message || t('erreur')); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);

  async function poster(corps: any) {
    const r = await adminFetch('/api/odoo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps),
    }).then(x => x.json());
    if (r.error) throw new Error(r.error);
    return r;
  }

  async function enregistrer(actif?: boolean) {
    setBusy('config');
    try {
      await poster({ action: 'config', ...form, ...(actif !== undefined ? { actif } : {}) });
      say(t('enregistre'));
      await load();
    } catch (e: any) { say(e?.message || t('erreur')); }
    finally { setBusy(''); }
  }

  /* Le serveur envoie par lots de 15 (une fonction serverless a un
     temps limité) : on rappelle tant qu'il en reste et que ça avance. */
  async function envoyer() {
    setBusy('envoyer');
    let total = 0;
    try {
      for (let tour = 0; tour < 60; tour++) {
        const r = await adminFetch('/api/odoo/envoyer', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ limite: 15 }),
        }).then(x => x.json());
        if (r.error) throw new Error(r.error);
        if (r.message) { say(r.message); break; }
        total += r.envoyes;
        setProgres(t('envoiEnCours').replace('{n}', String(total)).replace('{r}', String(r.restants)));
        if (!r.restants || (!r.envoyes && r.erreurs?.length)) break;
      }
      say(t('envoiFini').replace('{n}', String(total)));
    } catch (e: any) { say(e?.message || t('erreur')); }
    finally { setBusy(''); setProgres(''); await load(); }
  }

  async function renvoyer(e: any) {
    try { await poster({ action: 'renvoyer', type_piece: e.type_piece, piece_id: e.piece_id }); await load(); }
    catch (err: any) { say(err?.message || t('erreur')); }
  }

  async function nouveauJeton() {
    if (data?.config?.jetonRetour && !window.confirm(t('confirmerJeton'))) return;
    setBusy('jeton');
    try { const r = await poster({ action: 'jeton' }); setJeton(r.jeton); await load(); }
    catch (e: any) { say(e?.message || t('erreur')); }
    finally { setBusy(''); }
  }

  const copier = (s: string) => { navigator.clipboard?.writeText(s).then(() => say(t('copie'))).catch(() => {}); };

  const cfg = data?.config;
  const c = data?.compteurs || {};
  const lien = (id?: number | null) => cfg?.url && id ? `${cfg.url}/odoo/account.move/${id}` : '';
  const badge = (ton: keyof typeof BADGE, texte: string) => (
    <span className="sc-badge" style={{ background: BADGE[ton].bg, color: BADGE[ton].fg }}>{texte}</span>
  );
  const etatEnvoi = (e: any) => {
    if (e.odoo_anomalie) return badge('red', t('anomalies'));
    if (!e.odoo_vu_le) return badge('gray', t('e_attente'));
    if (!e.odoo_id) return badge('amber', t('e_introuvable'));
    if (e.odoo_etat === 'posted') return badge('green', t('e_posted') + (e.odoo_paiement ? ' · ' + t(('p_' + e.odoo_paiement) as any) : ''));
    return badge(e.odoo_etat === 'cancel' ? 'gray' : 'blue', t(('e_' + (e.odoo_etat || 'draft')) as any));
  };
  const commandeSetx = jeton ? `setx ODOO_RETOUR_TOKEN "${jeton}"` : '';

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: OD_CSS }} />
      <div className="sc-head">
        <div style={{ maxWidth: 780 }}>
          <div className="sc-title">{t('titre')}</div>
          <div className="sc-sub">{t('sousTitre')}</div>
        </div>
        <button className="sc-btn sc-btn-secondary" onClick={load}><span className="ms">refresh</span>{t('actualiser')}</button>
      </div>

      <div className="od-grid" style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 12, alignItems: 'start' }}>
        <div style={{ display: 'grid', gap: 12 }}>

          {/* ── Réglages ─────────────────────────────────────────── */}
          <div className="sc-card" style={{ overflow: 'hidden' }}>
            <div style={{ padding: '12px 15px', borderBottom: `1px solid ${T.border}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 12.5, fontWeight: 600, color: T.ink }}>
                {t('connecteur')}{' '}
                <span style={{ marginLeft: 6 }}>{loading ? '…' : badge(cfg?.actif ? 'green' : 'gray', cfg?.actif ? t('actif') : t('inactif'))}</span>
              </div>
              {!loading && (
                <button className={`sc-btn ${cfg?.actif ? 'sc-btn-secondary' : 'sc-btn-primary'}`} disabled={!!busy}
                        style={{ padding: '5px 12px', fontSize: 11.5 }} onClick={() => enregistrer(!cfg?.actif)}>
                  {cfg?.actif ? t('desactiver') : t('activer')}
                </button>
              )}
            </div>
            <div style={{ padding: '12px 15px', display: 'grid', gap: 10 }}>
              {([['aliasVentes', 'email'], ['aliasAchats', 'email'], ['aliasStripe', 'email'], ['url', 'url']] as const).map(([k, type]) => (
                <label key={k} style={{ display: 'grid', gap: 4, fontSize: 11.5, color: T.muted, fontWeight: 600 }}>
                  {t(k)}
                  <input className="sc-input" type={type} inputMode={type === 'email' ? 'email' : 'url'} value={form[k]} autoComplete="off"
                         onChange={e => setForm({ ...form, [k]: e.target.value })} style={{ fontSize: 16 }} />
                </label>
              ))}
              <label style={{ display: 'grid', gap: 4, fontSize: 11.5, color: T.muted, fontWeight: 600 }}>
                {t('depuis')}
                <input className="sc-input" type="date" value={form.depuis} onChange={e => setForm({ ...form, depuis: e.target.value })} style={{ fontSize: 16 }} />
              </label>
            </div>
            <div className="od-actions" style={{ padding: '12px 15px', borderTop: `1px solid ${T.borderFaint}`, display: 'flex', gap: 8 }}>
              <button className="sc-btn sc-btn-primary" disabled={!!busy} onClick={() => enregistrer()}>{busy === 'config' ? '…' : t('enregistrer')}</button>
            </div>
          </div>

          {/* ── Retour d'Odoo ────────────────────────────────────── */}
          <div className="sc-card" style={{ overflow: 'hidden' }}>
            <div style={{ padding: '12px 15px', borderBottom: `1px solid ${T.border}`, fontSize: 12.5, fontWeight: 600, color: T.ink }}>{t('retour')}</div>
            <div style={{ padding: '12px 15px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 10 }}>
              <div>
                <div style={{ fontSize: 10.5, color: T.muted, fontWeight: 600 }}>{t('dernierPassage')}</div>
                <div className="sc-num" style={{ fontSize: 14, fontWeight: 600, color: T.ink, marginTop: 4 }}>{loading ? '…' : quand(cfg?.dernierRetour)}</div>
              </div>
              <div>
                <div style={{ fontSize: 10.5, color: T.muted, fontWeight: 600 }}>{t('jeton')}</div>
                <div style={{ marginTop: 5 }}>{loading ? '…' : badge(cfg?.jetonRetour ? 'green' : 'amber', cfg?.jetonRetour ? t('jetonOk') : t('jetonAbsent'))}</div>
              </div>
            </div>
            {jeton && (
              <div style={{ padding: '0 15px 12px', display: 'grid', gap: 8 }}>
                <div style={{ fontSize: 12, color: T.text2b }}>{t('jetonUneFois')}</div>
                <div className="od-code">{commandeSetx}</div>
                <div><button className="sc-btn sc-btn-secondary" onClick={() => copier(commandeSetx)}><span className="ms">content_copy</span>{t('copier')}</button></div>
              </div>
            )}
            <div className="od-actions" style={{ padding: '12px 15px', borderTop: `1px solid ${T.borderFaint}` }}>
              <button className="sc-btn sc-btn-secondary" disabled={!!busy} onClick={nouveauJeton}><span className="ms">key</span>{t('genererJeton')}</button>
            </div>
            {!!(data?.anomalies || []).length && (
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('piece')}</th><th>{t('anomalies')}</th></tr></thead>
                <tbody>
                  {data.anomalies.map((e: any) => (
                    <tr key={e.type_piece + e.piece_id}>
                      <td className="sc-stack-main">{e.numero}</td>
                      <td data-label={t('anomalies')} style={{ overflowWrap: 'anywhere', color: T.text2b }}>{e.odoo_anomalie}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        <div style={{ display: 'grid', gap: 12 }}>
          {/* ── Envois ───────────────────────────────────────────── */}
          <div className="sc-card" style={{ overflow: 'hidden' }}>
            <div style={{ padding: '12px 15px', borderBottom: `1px solid ${T.border}`, fontSize: 12.5, fontWeight: 600, color: T.ink }}>{t('envois')}</div>
            <div style={{ padding: '12px 15px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(110px,1fr))', gap: 10 }}>
              {([['enAttente', c.enAttente], ['envoyees', c.envoyees], ['confirmees', c.confirmees], ['erreurs', c.erreurs], ['anomalies', c.anomalies]] as const).map(([k, v]) => (
                <div key={k}>
                  <div style={{ fontSize: 10.5, color: T.muted, fontWeight: 600 }}>{t(k)}</div>
                  <div className="sc-num" style={{ fontSize: 18, fontWeight: 600, color: k === 'erreurs' && v ? BADGE.red.fg : T.ink, marginTop: 4 }}>{loading ? '…' : v ?? 0}</div>
                </div>
              ))}
            </div>
            {!!(data?.annuleesApresEnvoi || []).length && (
              <div style={{ margin: '0 15px 12px', padding: '10px 12px', borderRadius: 6, background: BADGE.amber.bg, color: BADGE.amber.fg, fontSize: 12 }}>
                {t('annulees')} {data.annuleesApresEnvoi.join(', ')}
              </div>
            )}
            <div className="od-actions" style={{ padding: '12px 15px', borderTop: `1px solid ${T.borderFaint}`, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <button className="sc-btn sc-btn-primary" disabled={!!busy || !cfg?.actif || !c.enAttente} onClick={envoyer}>
                <span className="ms">send</span>{busy === 'envoyer' ? '…' : t('envoyerMaintenant')}
              </button>
              {progres && <span style={{ fontSize: 12, color: T.text2b }}>{progres}</span>}
            </div>
            {loading ? <div className="sc-empty">{tc('loading')}</div> : (
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('piece')}</th><th style={{ width: 90 }}>{t('date')}</th><th className="sc-right" style={{ width: 90 }}>{t('montant')}</th><th style={{ width: 170 }}>{t('etat')}</th></tr></thead>
                <tbody>
                  {(data?.erreurs || []).map((e: any) => (
                    <tr key={'err' + e.type_piece + e.piece_id}>
                      <td className="sc-stack-main">{t(('t_' + e.type_piece) as any)} {e.numero}<div style={{ fontSize: 11, color: BADGE.red.fg, overflowWrap: 'anywhere' }}>{e.derniere_erreur}</div></td>
                      <td data-label={t('date')}>{jour(e.date_piece)}</td>
                      <td className="sc-right sc-num" data-label={t('montant')}>{eur(e.montant)}</td>
                      <td data-label={t('etat')}>
                        {badge('red', `${t('erreurs')} (${e.tentatives})`)}{' '}
                        <button className="sc-btn sc-btn-secondary" style={{ padding: '3px 9px', fontSize: 11 }} onClick={() => renvoyer(e)}>{t('renvoyer')}</button>
                      </td>
                    </tr>
                  ))}
                  {(data?.prochaines || []).map((p: any) => (
                    <tr key={'att' + p.type + p.id}>
                      <td className="sc-stack-main">{t(('t_' + p.type) as any)} {p.numero}</td>
                      <td data-label={t('date')}>{jour(p.date)}</td>
                      <td className="sc-right sc-num" data-label={t('montant')}>{eur(p.montant)}</td>
                      <td data-label={t('etat')}>{badge('amber', t('enAttente'))}</td>
                    </tr>
                  ))}
                  {(data?.recentes || []).map((e: any) => (
                    <tr key={'env' + e.type_piece + e.piece_id}>
                      <td className="sc-stack-main">{t(('t_' + e.type_piece) as any)} {e.numero}{e.odoo_numero && e.odoo_numero !== e.numero ? <span style={{ color: T.muted }}> · {e.odoo_numero}</span> : null}</td>
                      <td data-label={t('date')}>{jour(e.date_piece)}</td>
                      <td className="sc-right sc-num" data-label={t('montant')}>{eur(e.montant)}</td>
                      <td data-label={t('etat')}>{etatEnvoi(e)}</td>
                    </tr>
                  ))}
                  {!(data?.erreurs || []).length && !(data?.prochaines || []).length && !(data?.recentes || []).length && (
                    <tr><td colSpan={4} className="sc-empty">{t('aucune')}</td></tr>
                  )}
                </tbody>
              </table>
            )}
          </div>

          {/* ── Factures fournisseurs relevées dans Odoo ─────────── */}
          <div className="sc-card" style={{ overflow: 'hidden' }}>
            <div style={{ padding: '12px 15px', borderBottom: `1px solid ${T.border}`, fontSize: 12.5, fontWeight: 600, color: T.ink }}>{t('fournisseurs')}</div>
            {loading ? <div className="sc-empty">{tc('loading')}</div> : !(data?.fournisseurs || []).length ? (
              <div className="sc-empty">{t('aucunFournisseur')}</div>
            ) : (
              <table className="sc-table sc-stack">
                <thead><tr><th>{t('fournisseur')}</th><th style={{ width: 90 }}>{t('date')}</th><th className="sc-right" style={{ width: 100 }}>{t('montant')}</th><th style={{ width: 150 }}>{t('etat')}</th></tr></thead>
                <tbody>
                  {data.fournisseurs.map((f: any) => (
                    <tr key={f.odoo_id}>
                      <td className="sc-stack-main">
                        {lien(f.odoo_id) ? <a href={lien(f.odoo_id)} target="_blank" rel="noopener noreferrer" title={t('ouvrir')} style={{ color: T.ink }}>{f.fournisseur || '—'}</a> : (f.fournisseur || '—')}
                        <div style={{ fontSize: 11, color: T.muted }}>
                          {[f.type_piece === 'avoir' ? t('t_avoir') : '', f.numero ? `${t('numero')} ${f.numero}` : '', f.origine ? t(('o_' + f.origine) as any) : ''].filter(Boolean).join(' · ')}
                        </div>
                      </td>
                      <td data-label={t('date')}>{jour(f.date_facture)}</td>
                      <td className="sc-right sc-num" data-label={t('montant')}>{f.devise && f.devise !== 'EUR' ? `${(Number(f.montant) || 0).toFixed(2)} ${f.devise}` : eur(f.montant)}</td>
                      <td data-label={t('etat')}>
                        {badge(f.etat === 'posted' ? 'green' : f.etat === 'cancel' ? 'gray' : 'blue', t(('e_' + (f.etat || 'draft')) as any))}
                        {f.paiement ? <> {badge(f.paiement === 'paid' ? 'green' : 'amber', t(('p_' + f.paiement) as any))}</> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      {toast && <div className="od-toast" role="status">{toast}</div>}
    </>
  );
}
