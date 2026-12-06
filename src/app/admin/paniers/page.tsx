'use client';
import { useCallback, useEffect, useState } from 'react';
import { adminFetch } from '@/lib/auth-client';
import { T, BADGE, BadgeTone, eur } from '@/lib/admin-theme';
import SyntheseConversion from './SyntheseConversion';

/* ═══════════════════════════════════════════════════════════════
   PANIERS  ·  /admin/paniers

   Quatre niveaux, rafraîchis toutes les 15 s, jamais rapprochés entre eux :
   1. En ce moment : tous les paniers ouverts de tous les visiteurs, en
      statistiques anonymes (mesure exemptée de consentement, sauf
      opposition). Valeurs et produits masqués sous 3 paniers.
   2. Sur la période (24 h au moins) : compteurs (démarrés, ajouts, retraits,
      paiement, payés vus sur la page de confirmation, vidés ; abandonnés à
      partir de 30 jours seulement, puisqu'ils sont comptés à 30 jours).
   3. Commandes : ce qui s'est passé après « Payer », en nombres et montants
      (données de commande, caisse exclue). Aucune commande nominative ici :
      la liste est dans Commandes, pour qu'aucun rapprochement ne se fasse à
      l'œil avec la photographie en direct.
   4. Détail panier par panier : seulement les visiteurs qui ont donné leur
      accord, 7 jours au plus, sans lien vers la commande.
   ═══════════════════════════════════════════════════════════════ */

type Article = { id: string; qty: number; name: string; price: number; photo: string | null };
type Statut = 'en_cours' | 'paiement' | 'paye';
type Panier = {
  sid: string; items: Article[]; nb: number; total: number; page_type: string | null; lang: string | null;
  mobile: boolean | null; statut: Statut; created_at: string; updated_at: string;
};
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

const FRONT = (process.env.NEXT_PUBLIC_FRONT_URL || 'https://www.swedishcravings.fr').replace(/\/$/, '');
const photo = (p: string | null) => (!p ? null : p.startsWith('/') ? FRONT + p : p);
const PAGES: Record<string, string> = { accueil: 'accueil', boutique: 'boutique', produit: 'fiche produit', panier: 'panier', autre: 'autre page' };
const PERIODES: [number, string][] = [[24, '24 h'], [168, '7 jours'], [720, '30 jours'], [2160, '90 jours']];
const TRANCHES: [string, string][] = [['moins_20', '< 20 €'], ['20_40', '20–40 €'], ['40_60', '40–60 €'], ['60_100', '60–100 €'], ['100_plus', '100 € et +']];
const MASQUE = 'moins de 3 paniers';
const pluriel = (n: number, mot: string) => `${n} ${mot}${n > 1 ? 's' : ''}`;
const taux = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)} %` : '–');
const montant = (v: number | null) => (v === null ? MASQUE : eur(v));

function ilYa(iso: string, maintenant: number) {
  const s = Math.max(0, Math.round((maintenant - +new Date(iso)) / 1000));
  if (s < 60) return 'à l’instant';
  const m = Math.round(s / 60);
  if (m < 60) return `il y a ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `il y a ${h} h ${String(m % 60).padStart(2, '0')}`;
  return new Date(iso).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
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
  .pc-table { width: 100%; border-collapse: collapse; font-size: 13px; }
  .pc-table td { padding: 7px 4px; border-top: 1px solid ${T.borderFaint2}; }
  .pc-table td.r { text-align: right; font-variant-numeric: tabular-nums; }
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
  .pc-filtres { display: flex; gap: 6px; flex-wrap: wrap; }
  .pc-filtres button[aria-pressed="true"] { background: ${T.ink}; color: #fff; border-color: ${T.ink}; }
  .pc-vide { text-align: center; color: ${T.text3}; padding: 24px; font-size: 13px; }
  @media screen and (max-width: 899px) {
    .pc-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .pc-deux { grid-template-columns: 1fr; }
    .pc-carte { grid-template-columns: 1fr; }
    .pc-total { text-align: left; }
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

export default function Paniers() {
  const [h, setH] = useState(24);
  const [d, setD] = useState<{ maintenant: Maintenant | null; periode: Periode | null; commandes: Commandes | null; paniers: Panier[] }>(
    { maintenant: null, periode: null, commandes: null, paniers: [] });
  const [maj, setMaj] = useState<number>(0);
  const [horloge, setHorloge] = useState(Date.now());
  const [migration, setMigration] = useState<string | null>(null);
  const [charge, setCharge] = useState(true);

  const charger = useCallback(async () => {
    try {
      const r = await adminFetch(`/api/admin/paniers?h=${h}`).then(x => x.json());
      setD({ maintenant: r.maintenant || null, periode: r.periode || null, commandes: r.commandes || null, paniers: r.paniers || [] });
      setMigration(r.migration || null);
      setMaj(Date.now());
    } catch { /* réseau : on garde l'affichage */ }
    setCharge(false);
  }, [h]);

  useEffect(() => { setCharge(true); charger(); const t = setInterval(charger, 15000); return () => clearInterval(t); }, [charger]);
  useEffect(() => { const t = setInterval(() => setHorloge(Date.now()), 5000); return () => clearInterval(t); }, []);

  const libelle = PERIODES.find(([v]) => v === h)?.[1] || `${h} h`;
  const m = d.maintenant;
  const p = d.periode;
  const c = d.commandes;
  const maxSerie = Math.max(1, ...(p?.serie || []).map(s => s.demarres));

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="sc-head">
        <div>
          <div className="sc-title">Paniers</div>
          <div className="sc-sub">
            Tous les paniers de la boutique, en statistiques anonymes · mis à jour {maj ? ilYa(new Date(maj).toISOString(), horloge) : '…'}
          </div>
        </div>
        <div className="pc-filtres">
          {PERIODES.map(([v, l]) => (
            <button key={v} className="sc-btn sc-btn-secondary" aria-pressed={h === v} onClick={() => setH(v)}>{l}</button>
          ))}
        </div>
      </div>

      {migration && (
        <div className="sc-card sc-card-pad" style={{ marginBottom: 14, background: BADGE.amber.bg, color: BADGE.amber.fg, borderColor: 'transparent' }}>
          Les tables des paniers ne sont pas à jour : migrations attendues {migration}.
        </div>
      )}

      {/* 1. En ce moment */}
      <div className="pc-section">
        <h2>En ce moment</h2>
        <p>Statistiques anonymes de tous les visiteurs, sauf ceux qui s’y opposent. Montants et produits masqués sous 3 paniers.</p>
      </div>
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

      {/* 2. Sur la période */}
      <div className="pc-section">
        <h2>Sur {libelle}</h2>
        <p>Statistiques anonymes, valeur au prix du catalogue (prix de base pour une variante).</p>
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

      {/* 3. Commandes */}
      <div className="pc-section">
        <h2>Après « Payer »</h2>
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

      {/* 4. Détail sous accord */}
      <div className="pc-section">
        <h2>Paniers en détail</h2>
        <p>Seuls les visiteurs qui ont accepté la mesure d’audience. Effacés au retrait de l’accord et après 7 jours.</p>
      </div>
      <div className="pc-list">
        {!charge && !d.paniers.length && !migration && (
          <div className="sc-card pc-vide">
            Aucun panier détaillé sur cette période. Les chiffres ci-dessus couvrent tous les visiteurs.
          </div>
        )}
        {d.paniers.map(x => {
          const e = etat(x, horloge);
          const ton = BADGE[e.tone];
          return (
            <div key={x.sid} className="sc-card pc-carte">
              <div style={{ minWidth: 0 }}>
                <div className="pc-tete">
                  <span className={`pc-pastille${e.vivant ? ' pc-vivant' : ''}`} style={{ background: ton.bg, color: ton.fg }}>
                    <span className="pc-point" aria-hidden="true" />{e.label}
                  </span>
                  <span style={{ fontWeight: 600, color: T.ink }}>Visiteur {x.sid.slice(0, 6)}</span>
                  <span>
                    <span className="ms" style={{ fontSize: 15, verticalAlign: -3 }} aria-hidden="true">{x.mobile ? 'smartphone' : 'computer'}</span>
                    {' '}{x.mobile ? 'mobile' : 'ordinateur'}{x.lang && x.lang !== 'fr' ? ` · ${x.lang.toUpperCase()}` : ''}
                  </span>
                  <span>· {ilYa(x.updated_at, horloge)}{x.page_type ? ` · sur ${PAGES[x.page_type] || x.page_type}` : ''}</span>
                  <span style={{ color: T.muted }}>· panier commencé {ilYa(x.created_at, horloge)}</span>
                </div>
                <div className="pc-articles">
                  {x.items.map(a => (
                    <div key={a.id} className="pc-art" title={`${a.qty} × ${a.name} — ${eur(a.price)}`}>
                      {photo(a.photo) ? <img src={photo(a.photo)!} alt="" /> : <span className="ph" />}
                      <b>{a.qty}×</b><span className="n">{a.name}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <div className="pc-total">{eur(x.total)}</div>
                <div style={{ fontSize: 13, color: T.text3, textAlign: 'right' }}>{pluriel(x.nb, 'article')}</div>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
