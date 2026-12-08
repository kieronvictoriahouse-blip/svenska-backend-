'use client';
import { useCallback, useEffect, useState } from 'react';
import { adminFetch } from '@/lib/auth-client';
import { T, BADGE, eur, type BadgeTone } from '@/lib/admin-theme';
import type { Etape, PanierEnCours, Periode } from '@/lib/paniers-en-cours';

/* ═══════════════════════════════════════════════════════════════
   PANIERS EN COURS  ·  /admin/paniers-en-cours

   Chaque panier, un par un, sans rien qui désigne une personne (fiche du
   titulaire du 8/12) : « Panier n° 7 du 08/12 », articles, prix, total,
   heures à la minute, étape, produits retirés. Ni identifiant, ni appareil,
   ni page, ni lien avec une commande. Lecture seule, sans export.
   Règles : lib/paniers-en-cours.ts.
   ═══════════════════════════════════════════════════════════════ */

type Reponse = {
  genere_le: string;
  periode: Periode;
  etape: Etape | 'tous';
  mode: 'off' | 'accord' | 'tous';
  conservation_jours: number | null;
  badge: { actifs: number; valeur: number };
  compteurs: Record<Etape, number>;
  total: number;
  paniers: PanierEnCours[];
  erreurs: string[];
};

const ETIQUETTES: Record<Etape, { label: string; tone: BadgeTone }> = {
  ouvert: { label: 'Ouvert', tone: 'green' },
  sommeil: { label: 'En sommeil', tone: 'gray' },
  paiement: { label: 'Paiement commencé', tone: 'blue' },
  vide: { label: 'Vidé', tone: 'amber' },
  converti: { label: 'Converti', tone: 'plum' },
};
const ORDRE: Etape[] = ['ouvert', 'sommeil', 'paiement', 'vide', 'converti'];

const FRONT = (process.env.NEXT_PUBLIC_FRONT_URL || 'https://www.swedishcravings.fr').replace(/\/$/, '');
const photo = (p: string | null) => (!p ? null : p.startsWith('/') ? FRONT + p : p);
const heure = (iso: string) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
const jourHeure = (iso: string) => new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
const jourParis = (iso: string) => new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date(iso));
const quand = (iso: string, reference: string) => (jourParis(iso) === jourParis(reference) ? heure(iso) : jourHeure(iso));

const CSS = `
  .pe-badge { display: flex; align-items: baseline; gap: 8px 28px; flex-wrap: wrap; padding: 14px 16px; margin-bottom: 12px; }
  .pe-badge b { font-size: 26px; color: ${T.ink}; font-variant-numeric: tabular-nums; }
  .pe-badge span { font-size: 14px; color: ${T.text2}; }
  .pe-filtres { display: flex; gap: 6px; flex-wrap: wrap; }
  .pe-filtres button[aria-pressed="true"] { background: ${T.ink}; color: #fff; border-color: ${T.ink}; }
  .pe-etapes { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
  .pe-note { font-size: 13px; color: ${T.text3}; margin: 0 0 14px; }
  .pe-liste { display: flex; flex-direction: column; gap: 10px; }
  .pe-carte { padding: 14px 16px; }
  .pe-tete { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 13px; color: ${T.text2}; }
  .pe-nom { font-weight: 700; color: ${T.ink}; font-size: 15px; }
  .pe-pastille { display: inline-flex; align-items: center; font-size: 12px; font-weight: 600; padding: 3px 9px; border-radius: 999px; }
  .pe-total { margin-left: auto; text-align: right; }
  .pe-total b { font-size: 20px; color: ${T.ink}; font-variant-numeric: tabular-nums; }
  .pe-total div { font-size: 12px; color: ${T.text3}; }
  .pe-table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 13px; table-layout: fixed; }
  .pe-table .c-q { width: 56px; } .pe-table .c-pu { width: 110px; } .pe-table .c-t { width: 90px; }
  .pe-produit span:last-child { overflow-wrap: anywhere; }
  .pe-table th { text-align: left; font-weight: 600; color: ${T.text3}; font-size: 12px; padding: 4px 6px; border-bottom: 1px solid ${T.borderFaint2}; }
  .pe-table td { padding: 5px 6px; border-bottom: 1px solid ${T.borderFaint2}; vertical-align: middle; }
  .pe-table .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .pe-produit { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .pe-produit img, .pe-produit .ph { width: 28px; height: 28px; object-fit: contain; border-radius: 6px; background: #F1EADC; flex-shrink: 0; }
  .pe-retires { margin-top: 8px; font-size: 13px; color: ${T.text3}; }
  @media screen and (max-width: 899px) {
    .pe-total { margin-left: 0; text-align: left; width: 100%; }
    .pe-table .pu { display: none; }
  }
`;

export default function PaniersEnCours() {
  const [r, setR] = useState<Reponse | null>(null);
  const [periode, setPeriode] = useState<Periode>('aujourdhui');
  const [etape, setEtape] = useState<Etape | 'tous'>('tous');
  const [charge, setCharge] = useState(true);

  const charger = useCallback(async () => {
    try {
      const d = await adminFetch(`/api/admin/paniers-en-cours?periode=${periode}&etape=${etape}`).then(x => x.json());
      if (d && Array.isArray(d.paniers)) setR(d);
    } catch { /* réseau : on garde l'affichage */ }
    setCharge(false);
  }, [periode, etape]);

  useEffect(() => { setCharge(true); charger(); const t = setInterval(charger, 30000); return () => clearInterval(t); }, [charger]);

  const paniers = r?.paniers || [];
  const tousCompteurs = r ? ORDRE.reduce((s, e) => s + (r.compteurs[e] || 0), 0) : 0;

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="sc-head">
        <div>
          <div className="sc-title">Paniers en cours</div>
          <div className="sc-sub">
            Chaque panier, un par un, sans rien qui désigne le visiteur{r ? ` · mis à jour à ${heure(r.genere_le)}` : ''}
          </div>
        </div>
        <div className="pe-filtres">
          {([['aujourdhui', 'Aujourd’hui'], ['7j', '7 derniers jours']] as [Periode, string][]).map(([v, l]) => (
            <button key={v} className="sc-btn sc-btn-secondary" aria-pressed={periode === v} onClick={() => setPeriode(v)}>{l}</button>
          ))}
        </div>
      </div>

      {r && r.erreurs.length > 0 && (
        <div className="sc-card sc-card-pad" style={{ marginBottom: 12, background: BADGE.amber.bg, color: BADGE.amber.fg, borderColor: 'transparent' }}>
          Lecture incomplète : {r.erreurs.join(', ')}.
        </div>
      )}

      <div className="sc-card pe-badge">
        <div>
          <b>{r ? r.badge.actifs : '–'}</b>{' '}
          <span>panier{r && r.badge.actifs > 1 ? 's' : ''} actif{r && r.badge.actifs > 1 ? 's' : ''} en ce moment</span>
        </div>
        <div>
          <b>{r ? eur(r.badge.valeur) : '–'}</b>{' '}
          <span>en jeu (activité dans les 30 dernières minutes)</span>
        </div>
      </div>

      <div className="pe-etapes">
        <button className="sc-btn sc-btn-secondary" aria-pressed={etape === 'tous'} onClick={() => setEtape('tous')}>Toutes ({tousCompteurs})</button>
        {ORDRE.map(e => (
          <button key={e} className="sc-btn sc-btn-secondary" aria-pressed={etape === e} onClick={() => setEtape(e)}>
            {ETIQUETTES[e].label} ({r?.compteurs[e] ?? 0})
          </button>
        ))}
      </div>

      {r && (
        <p className="pe-note">
          {r.mode === 'tous' ? 'Tous les visiteurs, sauf ceux qui se sont opposés à la mesure.'
            : r.mode === 'accord' ? 'Seulement les visiteurs qui ont donné leur accord à la mesure d’audience.'
            : 'Voie fermée : aucun panier n’est enregistré.'}
          {' '}Détail gardé {r.conservation_jours ?? 7} jours après la dernière activité, puis effacé. « Converti » vient du panier lui-même : aucun lien avec une commande.
          {r.total > paniers.length ? ` ${paniers.length} paniers affichés sur ${r.total}.` : ''}
        </p>
      )}

      <div className="pe-liste">
        {!charge && !paniers.length && (
          <div className="sc-card sc-card-pad" style={{ textAlign: 'center', color: T.text3, padding: 40 }}>
            Aucun panier sur cette période.
          </div>
        )}
        {paniers.map(p => {
          const e = ETIQUETTES[p.etape];
          const ton = BADGE[e.tone];
          return (
            <div key={`${p.jour}-${p.numero}`} className="sc-card pe-carte">
              <div className="pe-tete">
                <span className="pe-nom">{p.libelle}</span>
                <span className="pe-pastille" style={{ background: ton.bg, color: ton.fg }}>{e.label}</span>
                <span>créé à {heure(p.cree_le)} · dernière activité {quand(p.derniere_activite, p.cree_le)}</span>
                <div className="pe-total">
                  <b>{eur(p.total)}</b>
                  <div>{p.nb_articles} article{p.nb_articles > 1 ? 's' : ''}</div>
                </div>
              </div>
              {p.articles.length > 0 && (
                <table className="pe-table">
                  <thead><tr><th>Produit</th><th className="num c-q">Qté</th><th className="num pu c-pu">Prix unitaire</th><th className="num c-t">Total</th></tr></thead>
                  <tbody>
                    {p.articles.map((a, i) => (
                      <tr key={i}>
                        <td><div className="pe-produit">{photo(a.photo) ? <img src={photo(a.photo)!} alt="" loading="lazy" /> : <span className="ph" />}<span>{a.nom}</span></div></td>
                        <td className="num">{a.quantite}</td>
                        <td className="num pu">{eur(a.prix_unitaire)}</td>
                        <td className="num">{eur(a.total_ligne)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {p.retires.length > 0 && (
                <div className="pe-retires">Retirés : {p.retires.map(x => `${x.quantite} × ${x.nom}`).join(', ')}</div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
