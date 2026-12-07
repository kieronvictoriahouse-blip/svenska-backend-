'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { adminFetch } from '@/lib/auth-client';
import { T, BADGE, BadgeTone, eur } from '@/lib/admin-theme';
import SyntheseConversion from './SyntheseConversion';

/* ═══════════════════════════════════════════════════════════════
   PANIERS  ·  /admin/paniers

   1. Paniers en direct (en tête, rafraîchis toutes les 10 s) : panier par
      panier, avec photos, quantités, prix unitaires, total, heures de
      création et de modification, ajouts et retraits, statut. 7 jours. Ne
      montre que les paniers qu'une base permet de voir (PANIERS_OPERATIONNELS_
      ARCHITECTURE.md) : accord du visiteur, ou mode « tous » s'il est activé.
      Aucun seuil : ce n'est pas une statistique. Aucun lien vers une commande.
   2. Statistiques anonymes de TOUS les visiteurs (mesure exemptée, sauf
      opposition), jamais rapprochées du détail : en ce moment, sur la
      période, après « Payer ». Valeurs et produits masqués sous 3 paniers
      (condition d'anonymat de la mesure).
   ═══════════════════════════════════════════════════════════════ */

type Ligne = { id: string; nom: string | null; photo: string | null; q: number; p: number };
type Mouvement = { t: string; id: string; nom: string | null; d: number };
type PanierDirect = {
  ref: string; source: 'operationnel' | 'accord_v1'; base: 'accord' | 'sans_accord';
  lignes: Ligne[]; nb: number; valeur: number; statut: 'ouvert' | 'paiement' | 'paye';
  cree_le: string; modifie_le: string; paiement_le: string | null; mouvements: Mouvement[] | null;
};
type Direct = { mode: 'off' | 'accord' | 'tous'; migration: string | null; paniers: PanierDirect[] };
type Fiche = { id: string; nom: string | null; photo: string | null };
/* null = masqué (moins de 3 paniers) : jamais affiché comme 0. */
type Maintenant = {
  actifs: number; actifs_valeur: number | null; actifs_articles: number | null; actifs_au_paiement: number | null;
  en_sommeil: number; en_sommeil_valeur: number | null; en_sommeil_au_paiement: number | null;
  tranches: Record<string, number | null>;
  produits: (Fiche & { quantite: number; paniers: number })[];
};
type Periode = {
  masque: boolean;
  demarres: number; ajouts: number; retraits: number; valeur_ajoutee: number | null; valeur_retiree: number | null;
  au_paiement: number; payes_confirmation: number; valeur_payee_confirmation: number | null; vides: number;
  abandonnes: number | null; valeur_abandonnee: number | null;
  produits_ajoutes: (Fiche & { ajouts: number; valeur: number })[] | null;
  produits_retires: (Fiche & { retraits: number; valeur: number })[] | null;
  /* Point de moins de 3 paniers démarrés : ajouts, au_paiement et payes à null (masqués). */
  serie: { t: string; demarres: number; ajouts: number | null; au_paiement: number | null; payes: number | null }[];
};
type Commandes = {
  paiements_commences: number; payes: number; abandonnes: number; en_attente: number;
  valeur_commencee: number; valeur_payee: number; web_rattachees: number;
};
type Historique = { debut: string; fin: string; demarres: number; jours: number };
type Donnees = {
  direct: Direct | null; maintenant: Maintenant | null; periode: Periode | null; commandes: Commandes | null; historique: Historique[];
};

const FRONT = (process.env.NEXT_PUBLIC_FRONT_URL || 'https://www.swedishcravings.fr').replace(/\/$/, '');
const photo = (p: string | null) => (!p ? null : p.startsWith('/') ? FRONT + p : p);
const PERIODES: [number, string][] = [[24, '24 h'], [168, '7 jours'], [720, '30 jours'], [2160, '90 jours']];
const FENETRES: [number, string][] = [[2, '2 h'], [24, '24 h'], [168, '7 jours']];
const TRANCHES: [string, string][] = [['moins_20', '< 20 €'], ['20_40', '20–40 €'], ['40_60', '40–60 €'], ['60_100', '60–100 €'], ['100_plus', '100 € et +']];
const MASQUE = 'moins de 3 paniers';
const RAFRAICHI_S = 10;
const SOMMEIL_MIN = 30;
const pluriel = (n: number, mot: string) => `${n} ${mot}${n > 1 ? 's' : ''}`;
const taux = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)} %` : '–');
const montant = (v: number | null) => (v === null ? MASQUE : eur(v));
const heure = (iso: string) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const jourCourt = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });

function ilYa(iso: string, maintenant: number) {
  const s = Math.max(0, Math.round((maintenant - +new Date(iso)) / 1000));
  if (s < 60) return 'à l’instant';
  const m = Math.round(s / 60);
  if (m < 60) return `il y a ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `il y a ${h} h ${String(m % 60).padStart(2, '0')}`;
  return new Date(iso).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

type Etat = 'actif' | 'sommeil' | 'paiement' | 'paye';
function etatDe(p: PanierDirect, maintenant: number): Etat {
  if (p.statut === 'paye') return 'paye';
  if (p.statut === 'paiement') return 'paiement';
  return (maintenant - +new Date(p.modifie_le)) / 60000 < SOMMEIL_MIN ? 'actif' : 'sommeil';
}
function pastille(p: PanierDirect, maintenant: number): { label: string; tone: BadgeTone; vivant: boolean } {
  const min = (maintenant - +new Date(p.modifie_le)) / 60000;
  switch (etatDe(p, maintenant)) {
    case 'paye': return { label: 'Payé', tone: 'green', vivant: false };
    case 'paiement': return min < SOMMEIL_MIN
      ? { label: 'Paiement commencé', tone: 'blue', vivant: true }
      : { label: 'Paiement commencé, sans suite', tone: 'amber', vivant: false };
    case 'actif': return { label: min < 5 ? 'Actif maintenant' : 'Actif', tone: 'green', vivant: min < 5 };
    default: return { label: 'En sommeil', tone: 'gray', vivant: false };
  }
}
const FILTRES: [Etat | 'tous', string][] = [['tous', 'Tous'], ['actif', 'Actifs'], ['sommeil', 'En sommeil'], ['paiement', 'Paiement commencé']];

const CSS = `
  .pc-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }
  .pc-kpi { padding: 14px 16px; }
  .pc-kpi-l { font-size: 12px; font-weight: 600; letter-spacing: .5px; text-transform: uppercase; color: ${T.text3}; }
  .pc-kpi-v { font-size: 26px; font-weight: 700; margin-top: 4px; color: ${T.ink}; font-variant-numeric: tabular-nums; }
  .pc-kpi-n { font-size: 12px; color: ${T.text3}; margin-top: 2px; }
  .pc-section { margin: 22px 0 8px; display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .pc-section h2 { margin: 0; font-size: 16px; color: ${T.ink}; }
  .pc-section p { margin: 0; font-size: 13px; color: ${T.text3}; }
  .pc-deux { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px; margin-bottom: 14px; }
  .pc-bloc { padding: 12px 14px; }
  .pc-bloc h3 { margin: 0 0 8px; font-size: 13px; font-weight: 600; color: ${T.text2}; }
  .pc-produit { display: flex; align-items: center; gap: 10px; padding: 5px 0; font-size: 13px; border-top: 1px solid ${T.borderFaint2}; }
  .pc-produit:first-of-type { border-top: 0; }
  .pc-produit img, .pc-produit .ph { width: 32px; height: 32px; object-fit: contain; border-radius: 6px; background: #F1EADC; flex-shrink: 0; }
  .pc-produit .n { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: ${T.ink}; }
  .pc-produit .c { font-variant-numeric: tabular-nums; color: ${T.text2}; white-space: nowrap; }
  .pc-tranches { display: flex; gap: 6px; flex-wrap: wrap; }
  .pc-tranche { flex: 1; min-width: 80px; background: ${T.surfaceAlt}; border-radius: 8px; padding: 8px 10px; font-size: 12px; color: ${T.text3}; }
  .pc-tranche b { display: block; font-size: 18px; color: ${T.ink}; font-variant-numeric: tabular-nums; }
  .pc-serie { display: flex; align-items: flex-end; gap: 2px; height: 64px; margin-top: 6px; }
  .pc-barre { flex: 1; min-width: 2px; background: #E6DCC8; border-radius: 2px 2px 0 0; position: relative; }
  .pc-barre i { position: absolute; left: 0; right: 0; bottom: 0; background: ${T.ink}; border-radius: 2px 2px 0 0; }
  .pc-list { display: flex; flex-direction: column; gap: 10px; }
  .pc-carte { display: grid; grid-template-columns: minmax(0, 1fr) 150px; gap: 16px; padding: 14px 16px; }
  .pc-tete { display: flex; align-items: center; gap: 8px 10px; flex-wrap: wrap; font-size: 13px; color: ${T.text2}; }
  .pc-pastille { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; padding: 3px 9px; border-radius: 999px; }
  .pc-point { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
  .pc-vivant .pc-point { animation: pc-pulse 1.6s ease-in-out infinite; }
  @keyframes pc-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .25; } }
  .pc-base { font-size: 11px; color: ${T.text3}; border: 1px solid ${T.borderFaint2}; border-radius: 999px; padding: 1px 8px; }
  .pc-lignes { margin-top: 10px; display: flex; flex-direction: column; }
  .pc-ligne { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto auto; gap: 10px; align-items: center; padding: 5px 0; font-size: 13px; border-top: 1px solid ${T.borderFaint2}; }
  .pc-ligne:first-child { border-top: 0; }
  .pc-ligne img, .pc-ligne .ph { width: 40px; height: 40px; object-fit: contain; border-radius: 6px; background: #F1EADC; }
  .pc-ligne .n { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: ${T.ink}; }
  .pc-ligne .u { color: ${T.text3}; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .pc-ligne .t { font-weight: 600; color: ${T.ink}; white-space: nowrap; font-variant-numeric: tabular-nums; min-width: 64px; text-align: right; }
  .pc-cote { text-align: right; display: flex; flex-direction: column; gap: 2px; }
  .pc-total { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; color: ${T.ink}; }
  .pc-heures { font-size: 12px; color: ${T.text3}; line-height: 1.5; margin-top: 6px; }
  .pc-mvts { margin-top: 8px; font-size: 12px; color: ${T.text2}; }
  .pc-mvts summary { cursor: pointer; color: ${T.text3}; font-weight: 600; }
  .pc-mvts ol { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 4px 12px; }
  .pc-mvts li { white-space: nowrap; font-variant-numeric: tabular-nums; }
  .pc-mvts .plus { color: ${BADGE.green.fg}; font-weight: 600; }
  .pc-mvts .moins { color: ${BADGE.red.fg}; font-weight: 600; }
  .pc-filtres { display: flex; gap: 6px; flex-wrap: wrap; }
  .pc-filtres button[aria-pressed="true"] { background: ${T.ink}; color: #fff; border-color: ${T.ink}; }
  .pc-barre-outils { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
  .pc-note { padding: 10px 14px; font-size: 13px; color: ${T.text2}; margin-bottom: 10px; }
  .pc-vide { text-align: center; color: ${T.text3}; padding: 24px; font-size: 13px; }
  @media screen and (max-width: 899px) {
    .pc-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .pc-deux { grid-template-columns: 1fr; }
    .pc-carte { grid-template-columns: 1fr; }
    .pc-cote { text-align: left; }
    .pc-ligne { grid-template-columns: 40px minmax(0, 1fr) auto; }
    .pc-ligne .u { display: none; }
  }
  @media (prefers-reduced-motion: reduce) { .pc-vivant .pc-point { animation: none; } }
`;

function Kpis({ items }: { items: [string, string, string?][] }) {
  return (
    <div className="pc-kpis">
      {items.map(([l, v, n]) => (
        <div key={l} className="sc-card pc-kpi">
          <div className="pc-kpi-l">{l}</div>
          <div className="pc-kpi-v">{v}</div>
          {n && <div className="pc-kpi-n">{n}</div>}
        </div>
      ))}
    </div>
  );
}

function ListeProduits({ titre, lignes, vide }: { titre: string; lignes: (Fiche & { texte: string })[]; vide: string }) {
  return (
    <div className="sc-card pc-bloc">
      <h3>{titre}</h3>
      {!lignes.length && <div className="pc-vide">{vide}</div>}
      {lignes.map(p => (
        <div key={p.id} className="pc-produit">
          {photo(p.photo) ? <img src={photo(p.photo)!} alt="" /> : <span className="ph" />}
          <span className="n">{p.nom || 'Produit retiré du catalogue'}</span>
          <span className="c">{p.texte}</span>
        </div>
      ))}
    </div>
  );
}

const COUVERTURE: Record<Direct['mode'], string> = {
  off: 'Visiteurs qui ont accepté la mesure d’audience (ancien suivi). Les autres sont comptés plus bas, en statistiques anonymes.',
  accord: 'Visiteurs qui ont accepté la mesure d’audience. Les autres sont comptés plus bas, en statistiques anonymes.',
  tous: 'Tous les visiteurs, sauf ceux qui s’y opposent ou envoient le signal Global Privacy Control.',
};
/* Ce qui efface un panier selon le mode (contre-audit Conversion du 7/12) :
   en « off » et « accord », le retrait de l'accord ; en « tous », l'opposition
   (un retrait d'accord y fait seulement passer le panier en « sans accord »). */
const EFFACEMENT: Record<Direct['mode'], string> = {
  off: 'Effacés au paiement, au vidage, au retrait de l’accord et après 7 jours.',
  accord: 'Effacés au paiement, au vidage, au retrait de l’accord et après 7 jours.',
  tous: 'Effacés au paiement, au vidage, à l’opposition et après 7 jours.',
};

function CartePanier({ p, horloge }: { p: PanierDirect; horloge: number }) {
  const e = pastille(p, horloge);
  const ton = BADGE[e.tone];
  const mvts = p.mouvements || [];
  return (
    <div className="sc-card pc-carte">
      <div style={{ minWidth: 0 }}>
        <div className="pc-tete">
          <span className={`pc-pastille${e.vivant ? ' pc-vivant' : ''}`} style={{ background: ton.bg, color: ton.fg }}>
            <span className="pc-point" aria-hidden="true" />{e.label}
          </span>
          <span style={{ fontWeight: 600, color: T.ink }}>Panier {p.ref}</span>
          <span>modifié {ilYa(p.modifie_le, horloge)}</span>
          <span className="pc-base">
            {p.source === 'accord_v1' ? 'ancien suivi, avec accord' : p.base === 'accord' ? 'avec accord' : 'sans cookie facultatif'}
          </span>
        </div>
        <div className="pc-lignes">
          {p.lignes.map(l => (
            <div key={l.id} className="pc-ligne">
              {photo(l.photo) ? <img src={photo(l.photo)!} alt="" loading="lazy" /> : <span className="ph" />}
              <span className="n" title={l.nom || undefined}>{l.nom || 'Produit retiré du catalogue'}</span>
              <span className="u">{l.q} × {eur(l.p)}</span>
              <span className="t">{eur(Math.round(l.q * l.p * 100) / 100)}</span>
            </div>
          ))}
        </div>
        {mvts.length > 0 && (
          <details className="pc-mvts">
            <summary>Ajouts et retraits ({mvts.length})</summary>
            <ol>
              {mvts.slice().reverse().map((m, i) => (
                <li key={`${m.t}-${m.id}-${i}`}>
                  {heure(m.t)} <span className={m.d > 0 ? 'plus' : 'moins'}>{m.d > 0 ? `+${m.d}` : `−${-m.d}`}</span> {m.nom || 'produit retiré'}
                </li>
              ))}
            </ol>
          </details>
        )}
      </div>
      <div className="pc-cote">
        <div className="pc-total">{eur(p.valeur)}</div>
        <div style={{ fontSize: 13, color: T.text3 }}>{pluriel(p.nb, 'article')}</div>
        <div className="pc-heures">
          Créé le {jourCourt(p.cree_le)} à {heure(p.cree_le)}<br />
          Modifié le {jourCourt(p.modifie_le)} à {heure(p.modifie_le)}
          {p.paiement_le && <><br />Paiement commencé à {heure(p.paiement_le)}</>}
        </div>
      </div>
    </div>
  );
}

export default function Paniers() {
  const [h, setH] = useState(24);
  const [fenetre, setFenetre] = useState(24);
  const [filtre, setFiltre] = useState<Etat | 'tous'>('tous');
  const [d, setD] = useState<Donnees>({ direct: null, maintenant: null, periode: null, commandes: null, historique: [] });
  const [maj, setMaj] = useState<number>(0);
  const [horloge, setHorloge] = useState(Date.now());
  const [migration, setMigration] = useState<string | null>(null);
  const [charge, setCharge] = useState(true);

  const charger = useCallback(async () => {
    try {
      const r = await adminFetch(`/api/admin/paniers?h=${h}`).then(x => x.json());
      setD({ direct: r.direct || null, maintenant: r.maintenant || null, periode: r.periode || null, commandes: r.commandes || null,
        historique: r.historique || [] });
      setMigration(r.migration || null);
      setMaj(Date.now());
    } catch { /* réseau : on garde l'affichage */ }
    setCharge(false);
  }, [h]);

  // Rafraîchi toutes les 10 s, en pause quand l'onglet est caché, aussitôt revenu.
  useEffect(() => {
    setCharge(true);
    charger();
    const t = setInterval(() => { if (document.visibilityState === 'visible') charger(); }, RAFRAICHI_S * 1000);
    const revenu = () => { if (document.visibilityState === 'visible') charger(); };
    document.addEventListener('visibilitychange', revenu);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', revenu); };
  }, [charger]);
  useEffect(() => { const t = setInterval(() => setHorloge(Date.now()), 5000); return () => clearInterval(t); }, []);

  const tous = d.direct?.paniers || [];
  const k = useMemo(() => {
    const etats = tous.map(p => etatDe(p, horloge));
    const nb = (e: Etat) => etats.filter(x => x === e).length;
    const enJeu = tous.filter((p, i) => etats[i] !== 'paye').reduce((s, p) => s + p.valeur, 0);
    return { actifs: nb('actif'), sommeil: nb('sommeil'), paiement: nb('paiement'), enJeu, ouverts: tous.length - nb('paye') };
  }, [tous, horloge]);
  const visibles = tous.filter(p => (horloge - +new Date(p.modifie_le)) <= fenetre * 3600_000
    && (filtre === 'tous' || etatDe(p, horloge) === filtre));

  const libelle = PERIODES.find(([v]) => v === h)?.[1] || `${h} h`;
  const m = d.maintenant;
  const p = d.periode;
  const c = d.commandes;
  const maxSerie = Math.max(1, ...(p?.serie || []).map(s => s.demarres));
  const mode = d.direct?.mode || 'off';

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="sc-head">
        <div>
          <div className="sc-title">Paniers en direct</div>
          <div className="sc-sub">
            Ce que les visiteurs ont dans leur panier · mis à jour {maj ? ilYa(new Date(maj).toISOString(), horloge) : '…'}, toutes les {RAFRAICHI_S} s
          </div>
        </div>
      </div>

      {migration && (
        <div className="sc-card sc-card-pad" style={{ marginBottom: 14, background: BADGE.amber.bg, color: BADGE.amber.fg, borderColor: 'transparent' }}>
          Les tables des paniers ne sont pas à jour : migrations attendues {migration}.
        </div>
      )}
      {d.direct?.migration && (
        <div className="sc-card sc-card-pad" style={{ marginBottom: 14, background: BADGE.amber.bg, color: BADGE.amber.fg, borderColor: 'transparent' }}>
          Paniers en direct activés mais table absente : migration attendue {d.direct.migration}.
        </div>
      )}

      {/* 1. Paniers en direct */}
      <Kpis items={[
        ['En ce moment', String(k.actifs), `modifiés dans les ${SOMMEIL_MIN} dernières minutes`],
        ['En sommeil', String(k.sommeil), `sans changement depuis ${SOMMEIL_MIN} min, 7 jours au plus`],
        ['Paiement commencé', String(k.paiement), 'clic sur « Payer », pas encore payé'],
        ['Valeur en jeu', eur(k.enJeu), `${pluriel(k.ouverts, 'panier')} ${k.ouverts > 1 ? 'ouverts' : 'ouvert'}`],
      ]} />
      <div className="pc-barre-outils">
        <div className="pc-filtres" role="group" aria-label="Statut">
          {FILTRES.map(([v, l]) => (
            <button key={v} className="sc-btn sc-btn-secondary" aria-pressed={filtre === v} onClick={() => setFiltre(v)}>{l}</button>
          ))}
        </div>
        <div className="pc-filtres" role="group" aria-label="Dernière modification">
          {FENETRES.map(([v, l]) => (
            <button key={v} className="sc-btn sc-btn-secondary" aria-pressed={fenetre === v} onClick={() => setFenetre(v)}>{l}</button>
          ))}
        </div>
      </div>
      <div className="sc-card pc-note">{COUVERTURE[mode]} {EFFACEMENT[mode]}</div>
      <div className="pc-list">
        {!charge && !visibles.length && !migration && (
          <div className="sc-card pc-vide">
            {tous.length ? 'Aucun panier ne correspond à ces filtres.' : 'Aucun panier pour l’instant. Un panier apparaît ici dès son premier article.'}
          </div>
        )}
        {visibles.map(x => <CartePanier key={`${x.source}-${x.ref}-${x.cree_le}`} p={x} horloge={horloge} />)}
      </div>

      {/* 2. Statistiques anonymes de tous les visiteurs */}
      <div className="pc-section" style={{ marginTop: 34 }}>
        <h2>Statistiques de tous les visiteurs</h2>
        <div className="pc-filtres">
          {PERIODES.map(([v, l]) => (
            <button key={v} className="sc-btn sc-btn-secondary" aria-pressed={h === v} onClick={() => setH(v)}>{l}</button>
          ))}
        </div>
      </div>
      <p style={{ margin: '0 0 10px', fontSize: 13, color: T.text3 }}>
        Mesure anonyme, sauf opposition, jamais rapprochée des paniers ci-dessus. Montants et produits masqués sous 3 paniers.
      </p>
      {d.historique.length > 0 && (
        <div className="sc-card pc-note">
          Comprend un historique reconstitué en chiffres anonymes :{' '}
          {d.historique.map(x => `${pluriel(x.demarres, 'panier')} du ${jourCourt(x.debut)} au ${jourCourt(x.fin)}`).join(', ')}.
        </div>
      )}

      <div className="pc-section"><h2 style={{ fontSize: 14 }}>En ce moment</h2></div>
      <Kpis items={[
        ['Paniers actifs', m ? String(m.actifs) : '–',
          m ? `activité dans les 30 dernières minutes${m.actifs_articles === null ? '' : ` · ${pluriel(m.actifs_articles, 'article')}`}` : ''],
        ['Valeur des paniers actifs', m ? montant(m.actifs_valeur) : '–',
          m && m.actifs_au_paiement !== null ? `${m.actifs_au_paiement} au paiement` : ''],
        ['Paniers en sommeil', m ? String(m.en_sommeil) : '–', 'sans activité depuis 30 min, ouverts depuis moins de 30 jours'],
        ['Valeur en sommeil', m ? montant(m.en_sommeil_valeur) : '–',
          m && m.en_sommeil_au_paiement !== null ? `${m.en_sommeil_au_paiement} ont atteint le paiement` : ''],
      ]} />
      {m && (
        <div className="pc-deux">
          <div className="sc-card pc-bloc">
            <h3>Paniers ouverts par montant</h3>
            <div className="pc-tranches">
              {TRANCHES.map(([cle, l]) => {
                const n = m.tranches[cle];
                return (
                  <div key={cle} className="pc-tranche" title={n === null ? 'Moins de 3 paniers : chiffre masqué' : undefined}>
                    <b>{n === undefined ? 0 : n === null ? '< 3' : n}</b>{l}
                  </div>
                );
              })}
            </div>
          </div>
          <ListeProduits
            titre="Dans les paniers ouverts"
            vide={m.actifs + m.en_sommeil > 0 ? 'Aucun produit présent dans 3 paniers au moins.' : 'Aucun panier ouvert.'}
            lignes={m.produits.slice(0, 8).map(x => ({ ...x, texte: `${x.quantite} · ${pluriel(x.paniers, 'panier')}` }))}
          />
        </div>
      )}

      <div className="pc-section">
        <h2 style={{ fontSize: 14 }}>Sur {libelle}</h2>
        <p>Valeur au prix du catalogue (prix de base pour une variante).</p>
      </div>
      <Kpis items={[
        ['Paniers démarrés', p ? String(p.demarres) : '–', p ? `${p.vides} vidés par le visiteur` : ''],
        ['Articles ajoutés', p ? String(p.ajouts) : '–',
          p ? (p.masque ? `${p.retraits} retirés · montants : ${MASQUE}` : `${montant(p.valeur_ajoutee)} · ${p.retraits} retirés (${montant(p.valeur_retiree)})`) : ''],
        ['Passés au paiement', p ? String(p.au_paiement) : '–', p ? `${taux(p.au_paiement, p.demarres)} des paniers démarrés` : ''],
        ['Payés (page de confirmation)', p ? String(p.payes_confirmation) : '–',
          p ? `${montant(p.valeur_payee_confirmation)} · vus sur la page de confirmation, les commandes font foi` : ''],
      ]} />
      {p && (
        <div className="sc-card pc-bloc" style={{ marginBottom: 10, fontSize: 13, color: T.text2 }}>
          {p.abandonnes === null
            ? 'Abandons : un panier est compté abandonné après 30 jours sans activité. Choisissez 30 ou 90 jours pour les voir.'
            : `Abandonnés : ${p.abandonnes} (30 jours sans activité)${p.valeur_abandonnee === null ? '' : ` · ${eur(p.valeur_abandonnee)}`}.`}
        </div>
      )}
      {p && (
        <>
          {p.serie.length > 1 && (
            <div className="sc-card pc-bloc" style={{ marginBottom: 10 }}>
              <h3>Paniers démarrés {h <= 48 ? 'par heure' : 'par jour'} · en foncé, passés au paiement</h3>
              <div className="pc-serie" role="img" aria-label={`Paniers démarrés sur ${libelle}`}>
                {p.serie.map(s => (
                  <div key={s.t} className="pc-barre" style={{ height: `${Math.max(3, (s.demarres / maxSerie) * 100)}%` }}
                    title={`${s.t.replace('T', ' ')}${h <= 48 ? ' h' : ''} : ${s.demarres} démarrés${s.au_paiement === null
                      ? ` (détail : ${MASQUE})` : `, ${s.au_paiement} au paiement, ${s.payes ?? 0} payés`}`}>
                    <i style={{ height: `${s.demarres && s.au_paiement !== null ? Math.min(100, (s.au_paiement / s.demarres) * 100) : 0}%` }} />
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="pc-deux">
            <ListeProduits titre="Les plus ajoutés"
              vide={p.produits_ajoutes === null ? `Détail masqué : ${MASQUE} démarrés sur la période.` : 'Aucun ajout sur la période.'}
              lignes={(p.produits_ajoutes || []).map(x => ({ ...x, texte: `+${x.ajouts} · ${eur(x.valeur)}` }))} />
            <ListeProduits titre="Les plus retirés"
              vide={p.produits_retires === null ? `Détail masqué : ${MASQUE} démarrés sur la période.` : 'Aucun retrait sur la période.'}
              lignes={(p.produits_retires || []).map(x => ({ ...x, texte: `−${x.retraits} · ${eur(x.valeur)}` }))} />
          </div>
        </>
      )}

      <div className="pc-section">
        <h2 style={{ fontSize: 14 }}>Après « Payer »</h2>
        <p>Commandes créées au passage au paiement (hors tests, commandes exclues et caisse), par jour entier, TTC.</p>
      </div>
      <Kpis items={[
        ['Paiements commencés', c ? String(c.paiements_commences) : '–', c ? eur(c.valeur_commencee) : ''],
        ['Payées', c ? String(c.payes) : '–', c ? `${eur(c.valeur_payee)} · ${taux(c.payes, c.paiements_commences)}` : ''],
        ['Abandonnées', c ? String(c.abandonnes) : '–', 'paiement non terminé'],
        ['En attente', c ? String(c.en_attente) : '–', 'paiement en cours ou pas encore expiré'],
      ]} />
      {c && c.abandonnes + c.en_attente > 0 && (
        <div className="sc-card pc-bloc" style={{ marginBottom: 14, fontSize: 13, color: T.text2 }}>
          Le détail des commandes non payées est dans{' '}
          <a href="/admin/commandes" style={{ color: T.ink, fontWeight: 600 }}>Commandes</a>, pas ici : cet écran reste en chiffres.
        </div>
      )}

      <SyntheseConversion />
    </>
  );
}
