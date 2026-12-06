'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { adminFetch } from '@/lib/auth-client';
import { T, BADGE, BadgeTone, eur } from '@/lib/admin-theme';
import SyntheseConversion from './SyntheseConversion';

/* ═══════════════════════════════════════════════════════════════
   PANIERS EN COURS  ·  /admin/paniers  (version conforme)

   Deux niveaux, rafraîchis toutes les 15 s :
   - Tous les visiteurs : compteurs anonymes (paniers démarrés, articles
     ajoutés et retirés, produits les plus ajoutés). Aucun identifiant.
   - Visiteurs qui ont accepté la mesure d'audience : leur panier en
     direct (articles, total, type de page, statut), sans lien vers la
     commande. Effacé au retrait de l'accord, et au bout de 7 jours.
   ═══════════════════════════════════════════════════════════════ */

type Article = { id: string; qty: number; name: string; price: number; photo: string | null };
type Statut = 'en_cours' | 'paiement' | 'paye';
type Panier = {
  sid: string; items: Article[]; nb: number; total: number; page_type: string | null; lang: string | null;
  mobile: boolean | null; statut: Statut; created_at: string; updated_at: string;
};
type Agregats = {
  demarres: number; ajouts: number; retraits: number;
  produits: { id: string; nom: string | null; photo: string | null; ajouts: number; retraits: number }[];
};

const FRONT = (process.env.NEXT_PUBLIC_FRONT_URL || 'https://www.swedishcravings.fr').replace(/\/$/, '');
const photo = (p: string | null) => (!p ? null : p.startsWith('/') ? FRONT + p : p);
const PAGES: Record<string, string> = { accueil: 'accueil', boutique: 'boutique', produit: 'fiche produit', panier: 'panier', autre: 'autre page' };

function ilYa(iso: string, maintenant: number) {
  const s = Math.max(0, Math.round((maintenant - +new Date(iso)) / 1000));
  if (s < 60) return 'à l’instant';
  const m = Math.round(s / 60);
  if (m < 60) return `il y a ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `il y a ${h} h ${String(m % 60).padStart(2, '0')}`;
  return new Date(iso).toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

function etat(p: Panier, maintenant: number): { label: string; tone: BadgeTone; vivant: boolean } {
  const min = (maintenant - +new Date(p.updated_at)) / 60000;
  if (p.statut === 'paye') return { label: 'Payé', tone: 'green', vivant: false };
  if (p.statut === 'paiement') {
    return min < 30 ? { label: 'Au paiement', tone: 'blue', vivant: true } : { label: 'Paiement non abouti', tone: 'red', vivant: false };
  }
  if (min < 5) return { label: 'Actif maintenant', tone: 'green', vivant: true };
  if (min < 60) return { label: 'Actif récemment', tone: 'amber', vivant: false };
  return { label: 'Inactif', tone: 'gray', vivant: false };
}

const CSS = `
  .pc-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }
  .pc-kpi { padding: 14px 16px; }
  .pc-kpi-l { font-size: 12px; font-weight: 600; letter-spacing: .5px; text-transform: uppercase; color: ${T.text3}; }
  .pc-kpi-v { font-size: 26px; font-weight: 700; margin-top: 4px; color: ${T.ink}; font-variant-numeric: tabular-nums; }
  .pc-kpi-n { font-size: 12px; color: ${T.text3}; margin-top: 2px; }
  .pc-section { margin: 18px 0 8px; display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .pc-section h2 { margin: 0; font-size: 16px; color: ${T.ink}; }
  .pc-section p { margin: 0; font-size: 13px; color: ${T.text3}; }
  .pc-produits { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr)); gap: 8px; margin-bottom: 14px; }
  .pc-produit { display: flex; align-items: center; gap: 10px; padding: 8px 10px; font-size: 13px; }
  .pc-produit img, .pc-produit .ph { width: 36px; height: 36px; object-fit: contain; border-radius: 6px; background: #F1EADC; flex-shrink: 0; }
  .pc-produit .n { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: ${T.ink}; }
  .pc-produit .c { font-variant-numeric: tabular-nums; color: ${T.text2}; white-space: nowrap; }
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
  @media (max-width: 899px) {
    .pc-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .pc-carte { grid-template-columns: 1fr; }
    .pc-total { text-align: left; }
  }
  @media (prefers-reduced-motion: reduce) { .pc-vivant .pc-point { animation: none; } }
`;

export default function PaniersEnCours() {
  const [paniers, setPaniers] = useState<Panier[]>([]);
  const [agregats, setAgregats] = useState<Agregats | null>(null);
  const [h, setH] = useState(24);
  const [maj, setMaj] = useState<number>(0);
  const [maintenant, setMaintenant] = useState(Date.now());
  const [migration, setMigration] = useState<string | null>(null);
  const [charge, setCharge] = useState(true);

  const charger = useCallback(async () => {
    try {
      const d = await adminFetch(`/api/admin/paniers?h=${h}`).then(r => r.json());
      setPaniers(d.paniers || []);
      setAgregats(d.agregats || null);
      setMigration(d.migration || null);
      setMaj(Date.now());
    } catch { /* réseau : on garde l'affichage */ }
    setCharge(false);
  }, [h]);

  useEffect(() => { setCharge(true); charger(); const t = setInterval(charger, 15000); return () => clearInterval(t); }, [charger]);
  useEffect(() => { const t = setInterval(() => setMaintenant(Date.now()), 5000); return () => clearInterval(t); }, []);

  const k = useMemo(() => {
    const actifs = paniers.filter(p => p.statut !== 'paye' && (maintenant - +new Date(p.updated_at)) < 15 * 60000);
    const enJeu = paniers.filter(p => p.statut !== 'paye').reduce((s, p) => s + p.total, 0);
    const paiement = paniers.filter(p => p.statut !== 'en_cours').length;
    const payes = paniers.filter(p => p.statut === 'paye').length;
    return { actifs: actifs.length, enJeu, paiement, payes };
  }, [paniers, maintenant]);
  const periode = h === 2 ? '2 h' : h === 24 ? '24 h' : '7 j';

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="sc-head">
        <div>
          <div className="sc-title">Paniers en cours</div>
          <div className="sc-sub">
            Ce que les visiteurs mettent dans leur panier · mis à jour {maj ? ilYa(new Date(maj).toISOString(), maintenant) : '…'}
          </div>
        </div>
        <div className="pc-filtres">
          {[[2, '2 h'], [24, '24 h'], [168, '7 jours']].map(([v, l]) => (
            <button key={v} className="sc-btn sc-btn-secondary" aria-pressed={h === v} onClick={() => setH(v as number)}>{l}</button>
          ))}
        </div>
      </div>

      {migration && (
        <div className="sc-card sc-card-pad" style={{ marginBottom: 14, background: BADGE.amber.bg, color: BADGE.amber.fg, borderColor: 'transparent' }}>
          Les tables des paniers ne sont pas à jour : passer la migration supabase/migrations/{migration}.sql dans le SQL Editor de Supabase.
        </div>
      )}

      <div className="pc-kpis">
        {[
          [`Paniers démarrés (${periode})`, agregats ? String(agregats.demarres) : '–', 'tous les visiteurs, anonyme'],
          [`Articles ajoutés (${periode})`, agregats ? String(agregats.ajouts) : '–', agregats ? `${agregats.retraits} retiré${agregats.retraits > 1 ? 's' : ''}` : ''],
          ['En ce moment', String(k.actifs), 'visiteurs avec accord'],
          ['Montant pas encore payé', eur(k.enJeu), `avec accord · ${k.paiement} au paiement, ${k.payes} payé${k.payes > 1 ? 's' : ''}`],
        ].map(([l, v, n]) => (
          <div key={l} className="sc-card pc-kpi">
            <div className="pc-kpi-l">{l}</div>
            <div className="pc-kpi-v">{v}</div>
            {n && <div className="pc-kpi-n">{n}</div>}
          </div>
        ))}
      </div>

      {agregats && agregats.produits.length > 0 && (
        <>
          <div className="pc-section">
            <h2>Produits les plus ajoutés</h2>
            <p>Tous les visiteurs, sur {periode}, sans identifiant</p>
          </div>
          <div className="pc-produits">
            {agregats.produits.map(p => (
              <div key={p.id} className="sc-card pc-produit">
                {photo(p.photo) ? <img src={photo(p.photo)!} alt="" /> : <span className="ph" />}
                <span className="n">{p.nom || 'Produit retiré du catalogue'}</span>
                <span className="c">+{p.ajouts}{p.retraits ? ` · −${p.retraits}` : ''}</span>
              </div>
            ))}
          </div>
        </>
      )}

      <SyntheseConversion />

      <div className="pc-section">
        <h2>Paniers en direct</h2>
        <p>Seuls les visiteurs qui ont accepté la mesure d’audience apparaissent ici. Effacés au retrait de l’accord et après 7 jours.</p>
      </div>
      <div className="pc-list">
        {!charge && !paniers.length && !migration && (
          <div className="sc-card sc-card-pad" style={{ textAlign: 'center', color: T.text3, padding: 40 }}>
            Aucun panier suivi sur cette période. Les compteurs ci-dessus couvrent tous les visiteurs.
          </div>
        )}
        {paniers.map(p => {
          const e = etat(p, maintenant);
          const ton = BADGE[e.tone];
          return (
            <div key={p.sid} className="sc-card pc-carte">
              <div style={{ minWidth: 0 }}>
                <div className="pc-tete">
                  <span className={`pc-pastille${e.vivant ? ' pc-vivant' : ''}`} style={{ background: ton.bg, color: ton.fg }}>
                    <span className="pc-point" aria-hidden="true" />{e.label}
                  </span>
                  <span style={{ fontWeight: 600, color: T.ink }}>Visiteur {p.sid.slice(0, 6)}</span>
                  <span>
                    <span className="ms" style={{ fontSize: 15, verticalAlign: -3 }} aria-hidden="true">{p.mobile ? 'smartphone' : 'computer'}</span>
                    {' '}{p.mobile ? 'mobile' : 'ordinateur'}{p.lang && p.lang !== 'fr' ? ` · ${p.lang.toUpperCase()}` : ''}
                  </span>
                  <span>· {ilYa(p.updated_at, maintenant)}{p.page_type ? ` · sur ${PAGES[p.page_type] || p.page_type}` : ''}</span>
                  <span style={{ color: T.muted }}>· panier commencé {ilYa(p.created_at, maintenant)}</span>
                </div>
                <div className="pc-articles">
                  {p.items.map(a => (
                    <div key={a.id} className="pc-art" title={`${a.qty} × ${a.name} — ${eur(a.price)}`}>
                      {photo(a.photo) ? <img src={photo(a.photo)!} alt="" /> : <span className="ph" />}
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
