'use client';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { adminFetch, downloadAuth } from '@/lib/auth-client';
import { T, BADGE } from '@/lib/admin-theme';
import { useT } from '@/lib/admin-i18n';
import { libelleMotif } from '@/lib/growth/moteurs/pie/libelles';
import { TPIE } from './i18n';

/* ═══════════════════════════════════════════════════════════════
   CROISSANCE → PRODUITS (moteur PIE, migration 102)

   La liste de la prochaine tournée d'abord, avec un budget qui la
   recalcule ; puis les ventes perdues par rupture, les produits sous
   leur délai de réapprovisionnement et le score de chaque produit,
   composante par composante. Rien ici ne passe de commande.
   ═══════════════════════════════════════════════════════════════ */

const PP_CSS = `
  .pp-kpi { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; padding: 12px 15px; }
  .pp-kpi-v { font-size: 18px; font-weight: 600; color: ${T.ink}; margin-top: 4px; }
  .pp-kpi-l { font-size: 10.5px; color: ${T.muted}; font-weight: 600; }
  .pp-ctrl { display: flex; gap: 10px; align-items: flex-end; flex-wrap: wrap; padding: 12px 15px; border-bottom: 1px solid ${T.borderFaint}; }
  .pp-ctrl label { display: grid; gap: 4px; font-size: 11.5px; color: ${T.muted}; font-weight: 600; min-width: 160px; flex: 1 1 160px; }
  .pp-motifs { display: flex; flex-wrap: wrap; gap: 4px; justify-content: flex-end; }
  .pp-motif { font-size: 11px; color: ${T.text2b}; background: ${T.surfaceAlt}; border: 1px solid ${T.borderFaint2}; border-radius: 5px; padding: 1px 6px; }
  .pp-groupe td { background: ${T.surfaceAlt}; font-weight: 600; color: ${T.ink}; font-size: 12px; }
  .pp-rayon td { color: ${T.muted}; font-size: 11px; text-transform: uppercase; letter-spacing: .6px; padding-top: 10px; }
  .pp-comp { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; padding: 6px 0 4px; }
  .pp-comp > div { border: 1px solid ${T.borderFaint2}; border-radius: 7px; padding: 8px 10px; background: #fff; }
  .pp-barre { height: 5px; border-radius: 3px; background: ${T.borderFaint2}; overflow: hidden; margin: 5px 0; }
  .pp-barre > span { display: block; height: 100%; background: var(--accent); }
  .pp-toast { position: fixed; bottom: 24px; right: 24px; background: ${T.ink}; color: #fff; padding: 10px 18px; border-radius: 7px; font-size: 12.5px; z-index: 300; max-width: 420px; }
  .pp-note { font-size: 12px; color: ${T.text2b}; padding: 10px 15px; border-bottom: 1px solid ${T.borderFaint}; }
  @media screen and (max-width: 899px) {
    .pp-kpi { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .pp-ctrl label { min-width: 0; flex: 1 1 100%; }
    .pp-ctrl .sc-btn { flex: 1 1 auto; justify-content: center; min-height: 44px; }
    .pp-comp { grid-template-columns: minmax(0, 1fr); }
    .sc-scroll-x > .sc-table.sc-stack { min-width: 0; }
    .pp-groupe td, .pp-rayon td { display: block; }
    .pp-detail-btn { min-height: 44px; }
    .pp-toast { left: 12px; right: 12px; bottom: calc(58px + 16px + env(safe-area-inset-bottom)); font-size: 14px; text-align: center; max-width: none; }
  }
`;

const COMPOSANTES = ['demande', 'marge', 'stock', 'conversion', 'seo', 'reachat', 'saisonnalite', 'logistique', 'cout_acquisition'] as const;

export default function ProduitsCroissancePage() {
  const { t, tc, lang } = useT(TPIE);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [budget, setBudget] = useState('');
  const [fournisseur, setFournisseur] = useState('');
  const [requete, setRequete] = useState('');
  const [ouvert, setOuvert] = useState<string | null>(null);

  const loc = lang === 'sv' ? 'sv-SE' : lang === 'en' ? 'en-GB' : 'fr-FR';
  const eur = (n: any) => n === null || n === undefined ? '—' : (Number(n) || 0).toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  const nb = (n: any, d = 1) => n === null || n === undefined ? '—' : (Number(n) || 0).toLocaleString(loc, { maximumFractionDigits: d });
  const jours = (n: any) => n === null || n === undefined ? t('infini') : t('jours').replace('{n}', nb(n, 0));
  const jour = (d?: string | null) => d ? new Date(String(d).slice(0, 10) + 'T12:00:00Z').toLocaleDateString(loc, { timeZone: 'UTC' }) : '—';
  const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 5000); };
  const motif = (m: any) => libelleMotif(m, lang);

  async function charger(qs = '') {
    setLoading(true);
    try {
      const d = await adminFetch('/api/growth/pie' + (qs ? '?' + qs : '')).then(r => r.json());
      if (d.error) throw new Error(d.error);
      setData(d);
      setRequete(qs);
      if (!qs) setBudget(d.reglages?.budget_tournee_eur === null || d.reglages?.budget_tournee_eur === undefined ? '' : String(d.reglages.budget_tournee_eur));
    } catch (e: any) { say(e?.message || t('erreur')); }
    finally { setLoading(false); }
  }
  useEffect(() => { charger(); }, []);

  async function recalculer() {
    const b = budget.trim().replace(',', '.');
    if (b && (!Number.isFinite(Number(b)) || Number(b) < 0)) { say(t('budgetInvalide')); return; }
    const qs = new URLSearchParams({ budget: b || 'aucun', ...(fournisseur ? { fournisseur } : {}) }).toString();
    setBusy(true);
    try { await charger(qs); } finally { setBusy(false); }
  }

  async function exporter() {
    try { await downloadAuth('/api/growth/pie/reassort.csv' + (requete ? '?' + requete : ''), `reassort-${data?.computed_on || 'liste'}.csv`); }
    catch (e: any) { say(e?.message || t('erreur')); }
  }

  const produits: Record<string, any> = data?.produits || {};
  const nom = (id: string) => produits[id]?.nom || id.slice(0, 8);
  const reassort = data?.reassort;

  // Liste regroupée par fournisseur puis par rayon.
  const groupes = useMemo(() => {
    const out: Array<{ fournisseur: string; total: number; rayons: Array<{ rayon: string; lignes: any[] }> }> = [];
    for (const l of reassort?.lines || []) {
      let g = out.find(x => x.fournisseur === l.fournisseur);
      if (!g) { g = { fournisseur: l.fournisseur, total: 0, rayons: [] }; out.push(g); }
      g.total += Number(l.cout_total) || 0;
      let r = g.rayons.find(x => x.rayon === l.rayon);
      if (!r) { r = { rayon: l.rayon, lignes: [] }; g.rayons.push(r); }
      r.lignes.push(l);
    }
    out.sort((a, b) => b.total - a.total);
    for (const g of out) g.rayons.sort((a, b) => a.rayon.localeCompare(b.rayon));
    return out;
  }, [reassort]);

  const aRisque = useMemo(() => (data?.previsions || [])
    .filter((p: any) => Number(p.taux_jour) > 0 && (p.couverture_jours === null ? false : Number(p.couverture_jours) < Number(p.delai_jours || 0)))
    .sort((a: any, b: any) => Number(a.couverture_jours) - Number(b.couverture_jours)), [data]);

  const scores = useMemo(() => (data?.scores || []).slice().sort((a: any, b: any) => Number(b.score) - Number(a.score)), [data]);

  const badge = (ton: keyof typeof BADGE, texte: string) => (
    <span className="sc-badge" style={{ background: BADGE[ton].bg, color: BADGE[ton].fg }}>{texte}</span>
  );
  const tonReco = (r: string): keyof typeof BADGE => r === 'réassort' ? 'amber' : r === 'pousser' ? 'green' : r === 'retirer' ? 'red' : 'gray';
  const entete = (titre: string, droite?: ReactNode) => (
    <div style={{ padding: '12px 15px', borderBottom: `1px solid ${T.border}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
      <div className="sc-card-title">{titre}</div>{droite}
    </div>
  );

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: PP_CSS }} />
      <div className="sc-head">
        <div style={{ maxWidth: 780 }}>
          <div className="sc-title">{t('titre')}</div>
          <div className="sc-sub">{t('sousTitre')}</div>
        </div>
        <div className="sc-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="sc-btn sc-btn-secondary" onClick={() => charger(requete)} disabled={loading}><span className="ms">refresh</span>{t('actualiser')}</button>
          <button className="sc-btn sc-btn-secondary" onClick={exporter} disabled={loading || !reassort}><span className="ms">download</span>{t('exporter')}</button>
        </div>
      </div>

      <div style={{ display: 'grid', gap: 12 }}>
        {/* ── Liste de tournée ─────────────────────────────────── */}
        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('tournee'), data && <span style={{ fontSize: 11.5, color: T.muted }}>{t('calculeLe').replace('{d}', jour(data.computed_on))}{data.live ? ' · ' + t('enDirect') : ''}</span>)}
          <div className="pp-ctrl">
            <label>{t('budget')}
              <input className="sc-input" type="text" inputMode="decimal" value={budget} placeholder={t('sansLimite')}
                     onChange={e => setBudget(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') recalculer(); }} style={{ fontSize: 16 }} />
            </label>
            <label>{t('fournisseur')}
              <select className="sc-select" value={fournisseur} onChange={e => setFournisseur(e.target.value)} style={{ fontSize: 16 }}>
                <option value="">{t('tous')}</option>
                {(data?.fournisseurs || []).map((f: any) => <option key={f.id} value={f.id}>{f.nom}</option>)}
              </select>
            </label>
            <button className="sc-btn sc-btn-primary" onClick={recalculer} disabled={busy || loading}><span className="ms">calculate</span>{busy ? '…' : t('recalculer')}</button>
          </div>
          <div className="pp-kpi">
            {([
              ['lignes', reassort ? nb(reassort.nb_lignes ?? reassort.lines?.length, 0) : '—'],
              ['total', reassort ? eur(reassort.total_eur) : '—'],
              ['margeAttendue', reassort ? eur(reassort.marge_attendue_eur) : '—'],
              ['budgetUtilise', reassort ? (reassort.trip_budget_eur === null || reassort.trip_budget_eur === undefined ? t('sansLimite') : eur(reassort.trip_budget_eur)) : '—'],
            ] as const).map(([k, v]) => (
              <div key={k}><div className="pp-kpi-l">{t(k)}</div><div className="pp-kpi-v sc-num">{loading ? '…' : v}</div></div>
            ))}
          </div>
          {loading ? <div className="sc-empty">{tc('loading')}</div> : !groupes.length ? <div className="sc-empty">{t('aucuneLigne')}</div> : (
            <div className="sc-scroll-x">
              <table className="sc-table sc-stack">
                <thead><tr>
                  <th>{t('produit')}</th><th className="sc-right">{t('quantite')}</th><th className="sc-right">{t('cout')}</th>
                  <th className="sc-right">{t('couverture')}</th><th className="sc-right">{t('margeAttendue')}</th><th>{t('pourquoi')}</th><th>{t('risques')}</th>
                </tr></thead>
                <tbody>
                  {groupes.map(g => (
                    <Fragment key={g.fournisseur}>
                      <tr className="pp-groupe"><td colSpan={7}>{g.fournisseur} · {eur(g.total)}</td></tr>
                      {g.rayons.map(r => (
                        <Fragment key={g.fournisseur + r.rayon}>
                          <tr className="pp-rayon"><td colSpan={7}>{r.rayon}</td></tr>
                          {r.lignes.map((l: any) => (
                            <tr key={l.product_id}>
                              <td className="sc-stack-main">{l.nom}{l.nom_sv ? <div style={{ fontSize: 11, color: T.muted, fontWeight: 400 }}>{l.nom_sv}</div> : null}</td>
                              <td className="sc-right sc-num" data-label={t('quantite')}>{l.quantite}{l.pack > 1 ? <span style={{ color: T.muted }}> ({t('cartons').replace('{n}', String(l.quantite / l.pack)).replace('{p}', String(l.pack))})</span> : null}</td>
                              <td className="sc-right sc-num" data-label={t('cout')}>{eur(l.cout_total)}</td>
                              <td className="sc-right sc-num" data-label={t('couverture')}>{jours(l.couverture_avant)} → {jours(l.couverture_apres)}</td>
                              <td className="sc-right sc-num" data-label={t('margeAttendue')}>{eur(l.marge_attendue)}</td>
                              <td data-label={t('pourquoi')}><div className="pp-motifs">{(l.pourquoi || []).map((m: any, i: number) => <span key={i} className="pp-motif">{motif(m)}</span>)}</div></td>
                              <td data-label={t('risques')}><div className="pp-motifs">{(l.risques || []).map((m: any, i: number) => <span key={i}>{badge(m.code === 'peremption' || m.code === 'cout_manquant' ? 'red' : 'amber', motif(m))}</span>)}</div></td>
                            </tr>
                          ))}
                        </Fragment>
                      ))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!!(reassort?.exclus || []).length && (
            <div className="pp-note" style={{ borderTop: `1px solid ${T.borderFaint}`, borderBottom: 'none' }}>
              <strong>{t('exclus')} :</strong>{' '}
              {reassort.exclus.map((x: any) => `${x.nom || nom(x.id)} (${x.quantite}, ${t(('m_' + x.motif) as any)})`).join(' · ')}
            </div>
          )}
        </div>

        <div className="sc-grid-2" style={{ alignItems: 'start' }}>
          {/* ── Ventes perdues ─────────────────────────────────── */}
          <div className="sc-card" style={{ overflow: 'hidden' }}>
            {entete(t('pertes'))}
            <div className="pp-note">{t('pertesAide').replace('{s}', nb(data?.reglages?.substitution, 2))}</div>
            {loading ? <div className="sc-empty">{tc('loading')}</div> : !(data?.pertes || []).length ? <div className="sc-empty">{t('aucunePerte')}</div> : (
              <div className="sc-scroll-x">
                <table className="sc-table sc-stack">
                  <thead><tr><th>{t('produit')}</th><th className="sc-right">{t('joursRupture')}</th><th className="sc-right">{t('unites')}</th><th className="sc-right">{t('ca')}</th><th className="sc-right">{t('marge')}</th></tr></thead>
                  <tbody>
                    {data.pertes.map((p: any) => (
                      <tr key={p.product_id}>
                        <td className="sc-stack-main">{nom(p.product_id)} {p.en_cours ? badge('red', t('enCours')) : null}</td>
                        <td className="sc-right sc-num" data-label={t('joursRupture')}>{p.jours}</td>
                        <td className="sc-right sc-num" data-label={t('unites')}>{nb(p.unites)}</td>
                        <td className="sc-right sc-num" data-label={t('ca')}>{eur(p.ca_eur)}</td>
                        <td className="sc-right sc-num" data-label={t('marge')}>{eur(p.marge_eur)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* ── Produits à risque ──────────────────────────────── */}
          <div className="sc-card" style={{ overflow: 'hidden' }}>
            {entete(t('aRisque'))}
            {loading ? <div className="sc-empty">{tc('loading')}</div> : !aRisque.length ? <div className="sc-empty">{t('aucunRisque')}</div> : (
              <div className="sc-scroll-x">
                <table className="sc-table sc-stack">
                  <thead><tr><th>{t('produit')}</th><th className="sc-right">{t('couverture')}</th><th className="sc-right">{t('delai')}</th><th className="sc-right">{t('disponible')}</th><th className="sc-right">{t('enRoute')}</th><th className="sc-right">{t('conseille')}</th></tr></thead>
                  <tbody>
                    {aRisque.map((p: any) => (
                      <tr key={p.product_id}>
                        <td className="sc-stack-main">{nom(p.product_id)}</td>
                        <td className="sc-right sc-num" data-label={t('couverture')}>{jours(p.couverture_jours)}</td>
                        <td className="sc-right sc-num" data-label={t('delai')}>{jours(p.delai_jours)}</td>
                        <td className="sc-right sc-num" data-label={t('disponible')}>{p.disponible}</td>
                        <td className="sc-right sc-num" data-label={t('enRoute')}>{p.en_route}</td>
                        <td className="sc-right sc-num" data-label={t('conseille')}>{p.quantite_conseillee}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* ── Scores ───────────────────────────────────────────── */}
        <div className="sc-card" style={{ overflow: 'hidden' }}>
          {entete(t('scores'))}
          {loading ? <div className="sc-empty">{tc('loading')}</div> : !scores.length ? <div className="sc-empty">{t('aucunScore')}</div> : (
            <table className="sc-table sc-stack">
              <thead><tr><th>{t('produit')}</th><th className="sc-right">{t('score')}</th><th className="sc-right">{t('qualite')}</th><th>{t('reco')}</th><th></th></tr></thead>
              <tbody>
                {scores.map((s: any) => (
                  <Fragment key={s.product_id}>
                    <tr>
                      <td className="sc-stack-main">{nom(s.product_id)}</td>
                      <td className="sc-right sc-num" data-label={t('score')}>{nb(Number(s.score) * 100, 0)}</td>
                      <td className="sc-right sc-num" data-label={t('qualite')}>{nb(Number(s.data_quality) * 100, 0)} %</td>
                      <td data-label={t('reco')}>{badge(tonReco(s.recommendation), t(('r_' + s.recommendation) as any))}</td>
                      <td className="sc-stack-actions sc-right">
                        <button className="sc-btn sc-btn-secondary pp-detail-btn" style={{ padding: '4px 10px', fontSize: 11.5 }}
                                aria-expanded={ouvert === s.product_id} onClick={() => setOuvert(ouvert === s.product_id ? null : s.product_id)}>
                          {ouvert === s.product_id ? t('masquer') : t('detail')}
                        </button>
                      </td>
                    </tr>
                    {ouvert === s.product_id && (
                      <tr>
                        <td colSpan={5} style={{ background: T.surfaceAlt }}>
                          <div className="pp-comp">
                            {COMPOSANTES.map(c => {
                              const d = s.explanation?.composantes?.[c];
                              if (!d) return null;
                              return (
                                <div key={c}>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, fontWeight: 600, color: T.ink }}>
                                    <span>{t(('c_' + c) as any)}</span>
                                    <span className="sc-num">{d.valeur === null ? t('neutre') : nb(Number(d.valeur) * 100, 0)}</span>
                                  </div>
                                  <div className="pp-barre"><span style={{ width: `${Math.round((Number(d.utilisee) || 0) * 100)}%`, opacity: d.valeur === null ? 0.35 : 1 }} /></div>
                                  <div style={{ fontSize: 11, color: T.text2b }}>{motif(d.explication)}</div>
                                  <div style={{ fontSize: 10.5, color: T.muted, marginTop: 2 }}>{t('poids').replace('{p}', nb(d.poids, 2))}</div>
                                </div>
                              );
                            })}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {toast && <div className="pp-toast" role="status">{toast}</div>}
    </>
  );
}
