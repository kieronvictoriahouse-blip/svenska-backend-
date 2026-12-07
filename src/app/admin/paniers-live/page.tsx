'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { adminFetch } from '@/lib/auth-client';
import { T, BADGE, eur } from '@/lib/admin-theme';
import { etat, type PanierLive } from '@/lib/paniers-live';

/* ═══════════════════════════════════════════════════════════════
   PANIERS LIVE  ·  /admin/paniers-live

   L'ancien écran « Paniers en cours » (c08fe6a), restauré : même
   présentation, mêmes chiffres en tête, mêmes filtres, même affichage
   sur téléphone, rafraîchi toutes les 15 s.

   Panier par panier : les visiteurs qui ont donné leur accord, et tout
   panier arrivé à « Payer » (sa commande). Les autres visiteurs ne sont
   vus qu'en nombre, sans détail. Pourquoi : PANIERS_LIVE_BASE_JURIDIQUE.md.

   Outil de consultation interne : il n'alimente aucun moteur, aucune IA,
   aucune relance.
   ═══════════════════════════════════════════════════════════════ */

type Reponse = {
  heures: number;
  mode: 'off' | 'accord' | 'tous';
  chiffres: { actifs: number; total: number; paiement: number; payes: number; enJeu: number };
  anonymes: { ouverts: number; en_sommeil: number } | null;
  erreurs: string[];
  paniers: PanierLive[];
};

const FRONT = (process.env.NEXT_PUBLIC_FRONT_URL || 'https://www.swedishcravings.fr').replace(/\/$/, '');
const photo = (p: string | null) => (!p ? null : p.startsWith('/') ? FRONT + p : p);

function ilYa(iso: string, maintenant: number) {
  const s = Math.max(0, Math.round((maintenant - +new Date(iso)) / 1000));
  if (s < 60) return 'à l’instant';
  const m = Math.round(s / 60);
  if (m < 60) return `il y a ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `il y a ${h} h ${String(m % 60).padStart(2, '0')}`;
  return new Date(iso).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

const heure = (iso: string) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

const CSS = `
  .pc-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }
  .pc-kpi { padding: 14px 16px; }
  .pc-kpi-l { font-size: 12px; font-weight: 600; letter-spacing: .5px; text-transform: uppercase; color: ${T.text3}; }
  .pc-kpi-v { font-size: 26px; font-weight: 700; margin-top: 4px; color: ${T.ink}; font-variant-numeric: tabular-nums; }
  .pc-list { display: flex; flex-direction: column; gap: 10px; }
  .pc-carte { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 14px; padding: 14px 16px; align-items: center; }
  .pc-tete { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 13px; color: ${T.text2}; }
  .pc-pastille { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; padding: 3px 9px; border-radius: 999px; }
  .pc-point { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
  .pc-vivant .pc-point { animation: pc-pulse 1.6s ease-in-out infinite; }
  @keyframes pc-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .25; } }
  .pc-articles { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
  .pc-art { display: flex; align-items: center; gap: 8px; background: ${T.surfaceAlt}; border: 1px solid ${T.borderFaint2}; border-radius: 8px; padding: 4px 10px 4px 4px; font-size: 13px; max-width: 320px; }
  .pc-art img, .pc-art .ph { width: 32px; height: 32px; object-fit: contain; border-radius: 6px; background: #F1EADC; flex-shrink: 0; }
  .pc-art span.n { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pc-art span.pu { color: ${T.text3}; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .pc-mvts { display: flex; gap: 6px 12px; flex-wrap: wrap; margin-top: 8px; font-size: 12px; color: ${T.text3}; }
  .pc-mvts .plus { color: ${BADGE.green.fg}; font-weight: 600; }
  .pc-mvts .moins { color: ${BADGE.red.fg}; font-weight: 600; }
  .pc-total { font-size: 22px; font-weight: 700; text-align: right; font-variant-numeric: tabular-nums; }
  .pc-filtres { display: flex; gap: 6px; }
  .pc-filtres button[aria-pressed="true"] { background: ${T.ink}; color: #fff; border-color: ${T.ink}; }
  .pc-note { font-size: 13px; color: ${T.text3}; margin: -4px 0 14px; }
  @media (max-width: 899px) {
    .pc-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .pc-carte { grid-template-columns: 1fr; }
    .pc-total { text-align: left; }
  }
  @media (prefers-reduced-motion: reduce) { .pc-vivant .pc-point { animation: none; } }
`;

export default function PaniersLive() {
  const [r, setR] = useState<Reponse | null>(null);
  const [h, setH] = useState(24);
  const [maj, setMaj] = useState<number>(0);
  const [maintenant, setMaintenant] = useState(Date.now());
  const [charge, setCharge] = useState(true);

  const charger = useCallback(async () => {
    try {
      const d = await adminFetch(`/api/admin/paniers-live?h=${h}`).then(x => x.json());
      if (d && Array.isArray(d.paniers)) { setR(d); setMaj(Date.now()); }
    } catch { /* réseau : on garde l'affichage */ }
    setCharge(false);
  }, [h]);

  useEffect(() => { setCharge(true); charger(); const t = setInterval(charger, 15000); return () => clearInterval(t); }, [charger]);
  useEffect(() => { const t = setInterval(() => setMaintenant(Date.now()), 5000); return () => clearInterval(t); }, []);

  const paniers = r?.paniers || [];
  const k = r?.chiffres || { actifs: 0, total: 0, paiement: 0, payes: 0, enJeu: 0 };
  const anonymes = useMemo(() => {
    if (!r?.anonymes) return null;
    const accord = paniers.filter(p => !p.commande && p.statut === 'ouvert' && maintenant - Date.parse(p.updated_at) < 35 * 60000).length;
    return { ouverts: Math.max(0, r.anonymes.ouverts - accord), en_sommeil: r.anonymes.en_sommeil };
  }, [r, paniers, maintenant]);

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="sc-head">
        <div>
          <div className="sc-title">Paniers Live</div>
          <div className="sc-sub">
            Ce que les visiteurs mettent dans leur panier, en direct · mis à jour {maj ? ilYa(new Date(maj).toISOString(), maintenant) : '…'}
          </div>
        </div>
        <div className="pc-filtres">
          {[[2, '2 h'], [24, '24 h'], [168, '7 jours']].map(([v, l]) => (
            <button key={v} className="sc-btn sc-btn-secondary" aria-pressed={h === v} onClick={() => setH(v as number)}>{l}</button>
          ))}
        </div>
      </div>

      {r && r.erreurs.length > 0 && (
        <div className="sc-card sc-card-pad" style={{ marginBottom: 14, background: BADGE.amber.bg, color: BADGE.amber.fg, borderColor: 'transparent' }}>
          Lecture incomplète : {r.erreurs.join(', ')}. L’écran réessaie toutes les 15 s.
        </div>
      )}

      <div className="pc-kpis">
        {[
          ['En ce moment', String(k.actifs)],
          [h === 2 ? 'Paniers (2 h)' : h === 24 ? 'Paniers (24 h)' : 'Paniers (7 j)', String(k.total)],
          ['Passés au paiement', `${k.paiement} · ${k.payes} payé${k.payes > 1 ? 's' : ''}`],
          ['Montant pas encore payé', eur(k.enJeu)],
        ].map(([l, v]) => (
          <div key={l} className="sc-card pc-kpi">
            <div className="pc-kpi-l">{l}</div>
            <div className="pc-kpi-v">{v}</div>
          </div>
        ))}
      </div>

      {anonymes && (
        <div className="pc-note">
          Visiteurs sans accord : {anonymes.ouverts} panier{anonymes.ouverts > 1 ? 's' : ''} ouvert{anonymes.ouverts > 1 ? 's' : ''} en ce moment
          {anonymes.en_sommeil ? ` et ${anonymes.en_sommeil} en sommeil` : ''}, comptés sans détail.
          Leur panier apparaît ici dès qu’ils cliquent sur « Payer ».
        </div>
      )}

      <div className="pc-list">
        {!charge && !paniers.length && (
          <div className="sc-card sc-card-pad" style={{ textAlign: 'center', color: T.text3, padding: 40 }}>
            Aucun panier sur cette période. Les paniers apparaissent ici dès qu’un visiteur ajoute un article.
          </div>
        )}
        {paniers.map(p => {
          const e = etat(p, maintenant);
          const ton = BADGE[e.tone];
          const mvts = (p.mouvements || []).slice(-8);
          return (
            <div key={`${p.source}-${p.ref}`} className="sc-card pc-carte">
              <div style={{ minWidth: 0 }}>
                <div className="pc-tete">
                  <span className={`pc-pastille${e.vivant ? ' pc-vivant' : ''}`} style={{ background: ton.bg, color: ton.fg }}>
                    <span className="pc-point" aria-hidden="true" />{e.label}
                  </span>
                  <span style={{ fontWeight: 600, color: T.ink }}>
                    {p.commande ? `Commande ${p.commande.order_number}` : `Visiteur ${p.ref}`}
                  </span>
                  {p.lang && p.lang !== 'fr' && <span>{p.lang.toUpperCase()}</span>}
                  <span>· {p.commande ? `paiement commencé ${ilYa(p.created_at, maintenant)}` : ilYa(p.updated_at, maintenant)}</span>
                  {!p.commande && (
                    <span style={{ color: T.muted }}>· panier commencé {ilYa(p.created_at, maintenant)} ({heure(p.created_at)})</span>
                  )}
                </div>
                <div className="pc-articles">
                  {p.items.map(a => (
                    <div key={a.id} className="pc-art" title={`${a.qty} × ${a.name} — ${eur(a.price)} l’unité`}>
                      {photo(a.photo) ? <img src={photo(a.photo)!} alt="" loading="lazy" /> : <span className="ph" />}
                      <b>{a.qty}×</b><span className="n">{a.name}</span><span className="pu">{eur(a.price)}</span>
                    </div>
                  ))}
                </div>
                {mvts.length > 0 && (
                  <div className="pc-mvts" aria-label="Ajouts et retraits">
                    {mvts.map((m, i) => (
                      <span key={`${m.t}-${i}`}>
                        <span className={m.d > 0 ? 'plus' : 'moins'}>{m.d > 0 ? `+${m.d}` : m.d}</span> {m.nom || 'produit'} · {heure(m.t)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <div className="pc-total">{eur(p.total)}</div>
                <div style={{ fontSize: 13, color: T.text3, textAlign: 'right' }}>{p.nb} article{p.nb > 1 ? 's' : ''}</div>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
