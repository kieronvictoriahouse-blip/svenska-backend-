'use client';
import { useCallback, useEffect, useState } from 'react';
import { adminFetch } from '@/lib/auth-client';
import { T, BADGE, eur } from '@/lib/admin-theme';
import { etat, resumeMouvements, type PanierLive } from '@/lib/paniers-live';

/* ═══════════════════════════════════════════════════════════════
   PANIERS LIVE  ·  /admin/paniers-live

   L'ancien écran « Paniers en cours » (c08fe6a), à l'identique (consigne
   du titulaire du 7/12, 14 h 38) : même présentation, mêmes chiffres en
   tête, mêmes filtres, mêmes libellés, même carte (« Visiteur » + 6
   caractères, articles en pastilles, prix à l'unité au survol), même
   affichage sur téléphone, rafraîchi toutes les 15 s.

   Écarts imposés par la loi, et eux seuls : ni appareil ni page consultée
   (jamais collectés), et le numéro d'une commande n'apparaît qu'une fois
   payée, comme avant. Les ajouts et retraits restent lisibles au survol
   de l'heure. Une ligne sous les chiffres dit qui n'est pas vu en détail.

   Panier par panier : les paniers de la voie opérationnelle (PANIERS_OP_MODE :
   « accord » = visiteurs qui ont donné leur accord ; « tous » = tous, sauf
   opposition, décision écrite du titulaire du 8/12), et tout panier arrivé
   à « Payer » (sa commande). Les autres ne sont vus qu'en nombre, sans
   détail. Base juridique : PANIERS_LIVE_BASE_JURIDIQUE.md.

   Outil de consultation interne : il n'alimente aucun moteur, aucune IA,
   aucune relance.
   ═══════════════════════════════════════════════════════════════ */

type Reponse = {
  heures: number;
  mode: 'off' | 'accord' | 'tous';
  chiffres: { actifs: number; total: number; paiement: number; payes: number; enJeu: number };
  anonymes: { ouverts: number; en_sommeil: number; portee: 'visiteurs' | 'sans_accord' | 'hors_detail' } | null;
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
  return new Date(iso).toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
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
  .pc-art { display: flex; align-items: center; gap: 8px; background: ${T.surfaceAlt}; border: 1px solid ${T.borderFaint2}; border-radius: 8px; padding: 4px 10px 4px 4px; font-size: 13px; max-width: 280px; }
  .pc-art img, .pc-art .ph { width: 32px; height: 32px; object-fit: contain; border-radius: 6px; background: #F1EADC; flex-shrink: 0; }
  .pc-art span.n { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
  const anonymes = r?.anonymes || null;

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

      {anonymes && anonymes.portee === 'hors_detail' && (
        <div className="pc-note">
          Tous les paniers sont montrés en détail, sauf ceux des visiteurs qui s’opposent à la mesure : ceux-là n’apparaissent ici qu’au clic sur « Payer ».
          {anonymes.ouverts ? ` Écart avec la mesure anonyme : ${anonymes.ouverts} panier${anonymes.ouverts > 1 ? 's' : ''} compté${anonymes.ouverts > 1 ? 's' : ''} sans détail en ce moment (page encore en cache, par exemple).` : ''}
          {anonymes.en_sommeil ? ` Mesure anonyme : ${anonymes.en_sommeil} panier${anonymes.en_sommeil > 1 ? 's' : ''} en sommeil sur 30 jours.` : ''}
          {' '}Deux clics sur « Payer » pour le même panier ne comptent qu’une fois.
        </div>
      )}
      {anonymes && anonymes.portee !== 'hors_detail' && (
        <div className="pc-note">
          {anonymes.portee === 'visiteurs' ? 'Visiteurs' : 'Visiteurs sans accord'} : {anonymes.ouverts} panier{anonymes.ouverts > 1 ? 's' : ''} ouvert{anonymes.ouverts > 1 ? 's' : ''} en ce moment, comptés sans détail
          {anonymes.en_sommeil ? ` (et ${anonymes.en_sommeil} en sommeil sur 30 jours, tous visiteurs)` : ''}.
          Leur panier apparaît ici dès qu’ils cliquent sur « Payer ». Deux clics sur « Payer » pour le même panier ne comptent qu’une fois.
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
          const mvts = resumeMouvements(p.mouvements, heure);
          return (
            <div key={`${p.source}-${p.ref}`} className="sc-card pc-carte">
              <div style={{ minWidth: 0 }}>
                <div className="pc-tete">
                  <span className={`pc-pastille${e.vivant ? ' pc-vivant' : ''}`} style={{ background: ton.bg, color: ton.fg }}>
                    <span className="pc-point" aria-hidden="true" />{e.label}
                  </span>
                  <span style={{ fontWeight: 600, color: T.ink }}>Visiteur {p.visiteur}</span>
                  {p.lang && p.lang !== 'fr' && <span>{p.lang.toUpperCase()}</span>}
                  <span title={mvts || undefined}>· {ilYa(p.updated_at, maintenant)}</span>
                  {!p.commande && <span style={{ color: T.muted }}>· panier commencé {ilYa(p.created_at, maintenant)}</span>}
                </div>
                <div className="pc-articles">
                  {p.items.map(a => (
                    <div key={a.id} className="pc-art" title={`${a.qty} × ${a.name} — ${eur(a.price)}`}>
                      {photo(a.photo) ? <img src={photo(a.photo)!} alt="" loading="lazy" /> : <span className="ph" />}
                      <b>{a.qty}×</b><span className="n">{a.name}</span>
                    </div>
                  ))}
                </div>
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
