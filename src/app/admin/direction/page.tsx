'use client';
import { useEffect, useState } from 'react';
import { T } from '@/lib/admin-theme';
import { Alerte, appel, Badge, Carte, eur, eurMinor, jour, note, pct, SERIE, table, td, tdNum, th, thNum, Tuile } from '../supply/ui';

/* ═══════════════════════════════════════════════════════════════
   DIRECTION — lecture du matin (mission du 7/12, § 9)

   Une page, pensée pour le téléphone : d'abord ce qu'il y a à faire,
   puis ventes, paliers, bénéfice, trésorerie, dépenses, stock, achats,
   opportunités et état des moteurs. Lecture seule : aucun bouton ne
   paie, n'achète, ne publie ni ne change un prix. Chaque chiffre porte
   son statut (réel, estimé, manquant) ; un manquant n'est jamais 0.
   ═══════════════════════════════════════════════════════════════ */

type Ch = { minor: number | null; statut: 'reel' | 'estime' | 'manquant'; fiabilite: string; source: string; au: string | null;
  perime?: boolean; partielMinor?: number | null; note?: string };

const CSS = `
  .dir { padding: 16px; max-width: 980px; margin: 0 auto; }
  .dir-tuiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 8px; margin-bottom: 8px; }
  .dir-bouton { border: 1px solid ${T.borderField}; background: #fff; border-radius: 8px; padding: 6px 12px; font-size: 13px; cursor: pointer; min-height: 36px; }
  .dir-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .dir-defil { overflow-x: auto; }
  @media screen and (max-width: 899px) {
    .dir { padding: 12px 10px 24px; }
    .dir-cols { grid-template-columns: 1fr; gap: 0; }
    .dir-tuiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .dir-bouton { min-height: 44px; font-size: 14px; }
  }
`;

const valeur = (c: Ch) => c.statut === 'manquant' || c.minor === null ? 'manquant' : eurMinor(c.minor);
const quand = (iso?: string | null) => iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—';

function Sous({ c, avant }: { c: Ch; avant?: React.ReactNode }) {
  const partiel = c.statut === 'manquant' && typeof c.partielMinor === 'number' && c.partielMinor !== 0;
  return (
    <>
      {avant}{avant ? ' · ' : ''}
      {partiel && <>connu : {eurMinor(c.partielMinor)} · </>}
      {c.note && <>{c.note} · </>}
      {c.source}{c.au ? ` · au ${jour(c.au)}` : ''}
      {c.perime && <> · <b style={{ color: T.ink }}>périmé (&gt; 36 h)</b></>}
    </>
  );
}
function TuileC({ libelle, c, avant }: { libelle: string; c: Ch; avant?: React.ReactNode }) {
  return <Tuile libelle={libelle} valeur={valeur(c)} statut={c.statut} sous={<Sous c={c} avant={avant} />} />;
}

/** Jauge d'un palier : une seule série, valeur écrite à côté, jamais la couleur seule. */
function Jauge({ cible, pctAtteint, atteint }: { cible: number; pctAtteint: number | null; atteint: boolean }) {
  const libelle = `${cible.toLocaleString('fr-FR')} € / mois`;
  const texte = pctAtteint === null ? 'manquant' : `${pctAtteint.toLocaleString('fr-FR')} %`;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '108px 1fr 72px', gap: 8, alignItems: 'center', fontSize: 12.5, minHeight: 28 }}
         title={`${libelle} : ${texte}${atteint ? ' (atteint)' : ''}`}>
      <span style={{ color: T.text2, whiteSpace: 'nowrap' }}>{libelle}</span>
      <span role="meter" aria-label={libelle} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pctAtteint ?? undefined}
            style={{ position: 'relative', height: 10, background: T.borderFaint, borderRadius: 5, overflow: 'hidden' }}>
        {pctAtteint !== null && <span style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `max(${pctAtteint}%, 2px)`, background: SERIE[0], borderRadius: 5 }} />}
      </span>
      <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: T.ink, whiteSpace: 'nowrap' }}>
        {atteint && <span aria-hidden className="ms" style={{ fontSize: 15, verticalAlign: '-3px', marginRight: 2 }}>check_circle</span>}
        {atteint ? 'atteint' : texte}
      </span>
    </div>
  );
}

const STATUT_TON = { reel: 'green', estime: 'amber', manquant: 'red' } as const;
const STATUT_LIB = { reel: 'réel', estime: 'estimé', manquant: 'manquant' } as const;
const NIVEAU_LIB: Record<string, string> = { haute: 'forte', forte: 'forte', moyenne: 'moyenne', basse: 'faible', faible: 'faible' };
const STATUT_PROP: Record<string, string> = { proposee: 'en attente de votre décision', attendre: 'attendre', budget_inconnu: 'budget inconnu',
  validee_titulaire: 'validée', envoyee_assistant: 'envoyée à l’acheteuse', commandee_manuellement: 'commandée', abandonnee: 'abandonnée' };
const confiance = (x: number | null) => x === null ? '—' : x <= 1 ? pct(x, 0) : x.toLocaleString('fr-FR');

export default function DirectionPage() {
  const [d, setD] = useState<any>(null);
  const [erreur, setErreur] = useState('');
  const [charge, setCharge] = useState(false);

  async function charger() {
    setCharge(true); setErreur('');
    try { setD(await appel('/api/supply/direction')); } catch (e: any) { setErreur(e.message); }
    setCharge(false);
  }
  useEffect(() => { charger(); }, []);

  return (
    <div className="dir">
      <style>{CSS}</style>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: 10 }}>
        <div>
          <h1 style={{ fontSize: 20, margin: 0, color: T.ink }}>Direction</h1>
          <p style={{ fontSize: 12.5, color: T.text3, margin: '2px 0 0' }}>
            {d ? <>Lecture du {jour(d.au)} · calculée {quand(d.genere_le)}</> : 'Lecture du matin'} · lecture seule
          </p>
        </div>
        <button className="dir-bouton" onClick={charger} disabled={charge}>{charge ? 'Lecture…' : 'Actualiser'}</button>
      </div>

      {erreur && <Carte titre="Tableau indisponible"><p style={{ fontSize: 13 }}>{erreur}</p>
        <p style={note}>Le moteur Supply (migrations 300–314) doit être appliqué et ses tâches passées au moins une fois.</p></Carte>}
      {!d && !erreur && <Carte titre="Chargement"><div className="sc-skel" style={{ height: 120 }} /></Carte>}
      {d && <Contenu d={d} />}
    </div>
  );
}

function Contenu({ d }: { d: any }) {
  const v = d.ventes, b = d.benefice, t = d.tresorerie, p = d.paliers;
  return (
    <>
      {/* ─── À faire ce matin */}
      <Carte titre="À faire ce matin" droite={<Badge tone={d.actions.length ? 'amber' : 'green'}>{d.actions.length || 'rien'}</Badge>}>
        {d.actions.length === 0 ? <p style={{ fontSize: 13, margin: 0 }}>Rien d’urgent selon les règles du moteur.</p>
          : d.actions.map((a: any, i: number) => (
            <Alerte key={i} gravite={a.priorite}>{a.texte} <span style={{ color: T.text3 }}>→ {a.ou}</span></Alerte>
          ))}
        {d.sources_illisibles?.length > 0 && <p style={{ ...note, margin: '6px 0 0' }}>Sources illisibles ce matin : {d.sources_illisibles.join(', ')}.</p>}
      </Carte>

      {/* ─── Ventes */}
      <Carte titre="Ventes (CA TTC encaissé)">
        <div className="dir-tuiles">
          <TuileC libelle="Hier" c={v.veille} />
          <TuileC libelle="Mois en cours" c={v.mois} avant={v.mois.commandes !== null ? `${v.mois.commandes} commande(s)` : undefined} />
          <TuileC libelle="Projection fin de mois" c={v.projection} />
          <TuileC libelle="Mois précédent" c={v.moisPrecedent} />
        </div>
      </Carte>

      {/* ─── Paliers */}
      <Carte titre="Paliers de CA mensuel">
        <p style={note}>Base : {p.base.libelle} = <b style={{ color: T.ink }}>{valeur(p.base)}</b>
          {p.base.statut !== 'manquant' && <> ({STATUT_LIB[p.base.statut as keyof typeof STATUT_LIB]})</>}
          {p.prochain_eur && p.ecartProchainMinor !== null && <> · prochain palier {p.prochain_eur.toLocaleString('fr-FR')} € : il manque {eurMinor(p.ecartProchainMinor)}</>}
        </p>
        <div style={{ display: 'grid', gap: 6 }}>
          {p.paliers.map((x: any) => <Jauge key={x.cible_eur} cible={x.cible_eur} pctAtteint={x.pct} atteint={x.atteint} />)}
        </div>
        <p style={{ ...note, margin: '8px 0 0' }}>{p.note}.</p>
      </Carte>

      <div className="dir-cols">
        {/* ─── Bénéfice et marges */}
        <Carte titre="Bénéfice et marges du mois">
          <div className="dir-tuiles">
            <TuileC libelle="Contribution" c={b.contribution} />
            <TuileC libelle="Charges fixes" c={b.chargesFixes} />
            <TuileC libelle="Bénéfice" c={b.benefice} />
            <Tuile libelle="Taux de marge" valeur={b.tauxMarge === null ? 'manquant' : pct(b.tauxMarge)}
                   statut={b.tauxMarge === null ? 'manquant' : 'estime'}
                   sous={b.couverturePct === null ? 'couverture des coûts inconnue' : `coûts complets sur ${b.couverturePct.toLocaleString('fr-FR')} % des commandes`} />
          </div>
          <p style={note}>Compté : {b.inclus.join(' ; ')}.</p>
          <p style={{ ...note, margin: 0 }}>Non compté : {b.exclus.join(' ; ')}.</p>
        </Carte>

        {/* ─── Trésorerie */}
        <Carte titre="Trésorerie">
          <div className="dir-tuiles">
            <TuileC libelle="Disponible prudent" c={t.disponible} />
            <TuileC libelle="Banque" c={t.banque} avant={t.banque.libelle || undefined} />
            <TuileC libelle="Stripe (à verser)" c={t.stripe} />
            <TuileC libelle="Dettes fournisseurs" c={t.dettes}
                    avant={t.dettes.pieces ? `${t.dettes.pieces} pièce(s)${t.dettes.aLettrer ? `, ${t.dettes.aLettrer} à lettrer` : ''}` : undefined} />
            <TuileC libelle="Provision cotisations" c={t.provision} />
          </div>
          {t.j30 ? (
            <p style={{ ...note, margin: 0 }}>
              À 30 jours (estimé, au {jour(t.j30.au)}) : certain {eurMinor(t.j30.certainMinor)} · probable {eurMinor(t.j30.probableMinor)}
              {t.j30.creuxMinor !== null && <> · point bas {eurMinor(t.j30.creuxMinor)}{t.j30.creuxLe ? ` le ${jour(t.j30.creuxLe)}` : ''}</>}
            </p>
          ) : <p style={{ ...note, margin: 0 }}>Projection à 30 jours : pas encore calculée.</p>}
        </Carte>
      </div>

      {/* ─── Dépenses */}
      <Carte titre="Dépenses du mois" droite={<span style={{ fontSize: 13, fontWeight: 700, color: T.ink }}>{valeur(d.depenses.total)}</span>}>
        <p style={note}>Total : {d.depenses.total.source}{d.depenses.total.statut === 'manquant' && typeof d.depenses.total.partielMinor === 'number'
          ? ` · connu : ${eurMinor(d.depenses.total.partielMinor)}` : ''}.</p>
        <div className="dir-defil">
          <table style={table}>
            <thead><tr><th style={th}>Poste</th><th style={thNum}>Montant</th><th style={th}>Statut</th></tr></thead>
            <tbody>
              {d.depenses.lignes.map((l: any) => (
                <tr key={l.libelle}>
                  <td style={td}>{l.libelle}{l.c.note && <div style={{ fontSize: 11, color: T.text3 }}>{l.c.note}</div>}</td>
                  <td style={tdNum}>{valeur(l.c)}{l.c.statut === 'manquant' && typeof l.c.partielMinor === 'number' && l.c.partielMinor !== 0
                    && <div style={{ fontSize: 11, color: T.text3 }}>connu {eurMinor(l.c.partielMinor)}</div>}</td>
                  <td style={td}><Badge tone={STATUT_TON[l.c.statut as keyof typeof STATUT_TON]}>{STATUT_LIB[l.c.statut as keyof typeof STATUT_LIB]}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {d.depenses.odooParFamille && (
          <p style={{ ...note, margin: '8px 0 0' }}>Odoo par famille : {Object.entries(d.depenses.odooParFamille as Record<string, number>)
            .filter(([, m]) => m).map(([k, m]) => `${k} ${eurMinor(m)}`).join(' · ')}</p>
        )}
      </Carte>

      <div className="dir-cols">
        {/* ─── Stock */}
        <Carte titre="Stock : ruptures et dormants">
          <div className="dir-tuiles">
            <Tuile libelle="Ruptures ou sous 7 jours" valeur={d.stock.ruptures.nombre ?? 'manquant'} statut={d.stock.ruptures.nombre === null ? 'manquant' : 'mesure'} />
            <Tuile libelle="Dormants" valeur={d.stock.dormants ?? 'manquant'} statut={d.stock.dormants === null ? 'manquant' : 'mesure'}
                   sous={<>sans vente depuis 60 j · valeur {valeur(d.stock.valeurDormante)}{d.stock.valeurDormante.perime && <> <b style={{ color: T.ink }}>(périmée)</b></>}</>} />
            {d.stock.attente && (
              <Tuile libelle="Clients en attente" valeur={d.stock.attente.demandes ?? 'manquant'} statut={d.stock.attente.demandes === null ? 'manquant' : 'mesure'}
                     sous={<>« prévenez-moi » sur des produits sans stock{d.stock.attente.horsSuivi ? ` · ${d.stock.attente.horsSuivi} sur des produits retirés` : ''}</>} />
            )}
          </div>
          {d.stock.ruptures.produits.length > 0 && (
            <table style={table}>
              <thead><tr><th style={th}>Produit</th><th style={thNum}>Couverture</th></tr></thead>
              <tbody>{d.stock.ruptures.produits.map((x: any) => (
                <tr key={x.product_id}><td style={td}>{x.nom || x.product_id}</td>
                  <td style={tdNum}>{x.rupture ? 'en rupture' : x.couverture_j === null ? '—' : `${x.couverture_j.toLocaleString('fr-FR')} j`}</td></tr>
              ))}</tbody>
            </table>
          )}
          {d.stock.attente?.produits?.length > 0 && (
            <table style={table}>
              <thead><tr><th style={th}>Attendu par des clients</th><th style={thNum}>Demandes</th><th style={thNum}>En route</th></tr></thead>
              <tbody>{d.stock.attente.produits.map((x: any) => (
                <tr key={x.product_id}><td style={td}>{x.nom || x.product_id}{x.masque && <div style={{ fontSize: 11, color: T.text3 }}>masqué pour rupture</div>}</td>
                  <td style={tdNum}>{x.demandes}</td><td style={tdNum}>{x.en_route > 0 ? x.en_route : '—'}</td></tr>
              ))}</tbody>
            </table>
          )}
        </Carte>

        {/* ─── Achats */}
        <Carte titre="Prochains achats">
          <div className="dir-tuiles">
            <TuileC libelle="Budget d’achat" c={d.achats.budget} />
            {d.achats.derniere
              ? <Tuile libelle={`Proposition n° ${d.achats.derniere.id}`} valeur={eurMinor(d.achats.derniere.depenseMinor)} statut="estime"
                       sous={<>{STATUT_PROP[d.achats.derniere.statut] || d.achats.derniere.statut} ·{jour(d.achats.derniere.le)}{d.achats.derniere.jours !== null ? ` (il y a ${d.achats.derniere.jours} j)` : ''}
                         {d.achats.derniere.lancements ? ` · ${d.achats.derniere.lancements} lancement(s) épuisé(s)` : ''}</>} />
              : <Tuile libelle="Proposition d’achat" valeur="aucune" sous="à calculer dans Supply › Achats" />}
          </div>
          <p style={{ ...note, margin: 0 }}>Une proposition ne commande rien : elle attend votre décision.</p>
        </Carte>
      </div>

      <div className="dir-cols">
        {/* ─── Produits à développer */}
        <Carte titre="Produits à développer">
          {d.aDevelopper.lancements.length === 0 && d.aDevelopper.demande.length === 0 && <p style={{ fontSize: 13, margin: 0 }}>Aucun signal ce matin.</p>}
          {d.aDevelopper.lancements.length > 0 && (
            <>
              <p style={note}>Lancements épuisés vite (opportunité même si le CA historique est faible) :</p>
              <table style={table}>
                <thead><tr><th style={th}>Produit</th><th style={thNum}>Lot</th><th style={thNum}>Écoulé en</th></tr></thead>
                <tbody>{d.aDevelopper.lancements.map((l: any) => (
                  <tr key={l.product_id}><td style={td}>{l.nom || l.product_id}{l.saison && <div style={{ fontSize: 11, color: T.text3 }}>saisonnier : {l.saison}</div>}</td>
                    <td style={tdNum}>{l.quantite}</td><td style={tdNum}>{l.jours} j</td></tr>
                ))}</tbody>
              </table>
            </>
          )}
          {d.aDevelopper.saisonPassee?.length > 0 && (
            <p style={{ ...note, margin: '8px 0 0' }}>Saison passée, pas de réassort forcé : {d.aDevelopper.saisonPassee.map((l: any) => `${l.nom || l.product_id} (${l.saison})`).join(', ')}.</p>
          )}
          {d.aDevelopper.demande.length > 0 && (
            <>
              <p style={{ ...note, marginTop: 8 }}>Demande marché sur des produits du catalogue (MIE) :</p>
              <Opps liste={d.aDevelopper.demande} />
            </>
          )}
        </Carte>

        {/* ─── Opportunités nouvelles */}
        <Carte titre="Opportunités (hors catalogue)">
          {d.opportunites.mieAbsente ? <p style={{ fontSize: 13, margin: 0 }}>Moteur d’intelligence marché non disponible.</p>
            : d.opportunites.nouveaux.length === 0 ? <p style={{ fontSize: 13, margin: 0 }}>Aucune opportunité à étudier.</p>
              : <Opps liste={d.opportunites.nouveaux} />}
        </Carte>
      </div>

      {/* ─── Moteurs */}
      <Carte titre="Résultats des moteurs" droite={<Badge tone={d.moteurs.erreurs ? 'red' : 'green'}>{d.moteurs.erreurs ? `${d.moteurs.erreurs} en erreur` : 'aucune erreur'}</Badge>}>
        <p style={note}>{d.moteurs.actifs} tâche(s) actives · {d.moteurs.ok} ok · {d.moteurs.partiels} partielle(s) · {d.moteurs.jamais} jamais passée(s) · dernier passage {quand(d.moteurs.dernierPassage)}</p>
        {(d.moteurs.alertes || []).map((a: any, i: number) => (
          <Alerte key={'a' + i} gravite={a.gravite === 'critique' ? 'haute' : a.gravite === 'attention' ? 'moyenne' : 'info'}>{a.source} ({quand(a.le)}) : {a.message}</Alerte>
        ))}
        {d.moteurs.enErreur.map((m: any) => (
          <Alerte key={m.code} gravite="haute">{m.code} ({quand(m.le)}) : {m.message || 'sans message'}</Alerte>
        ))}
        {d.moteurs.parMoteur.length > 0 && (
          <table style={table}>
            <thead><tr><th style={th}>Moteur</th><th style={thNum}>Tâches ok</th></tr></thead>
            <tbody>{d.moteurs.parMoteur.map((m: any) => (
              <tr key={m.moteur}><td style={td}>{m.moteur}</td><td style={tdNum}>{m.ok} / {m.total}</td></tr>
            ))}</tbody>
          </table>
        )}
        {d.perimes.length > 0 && <p style={{ ...note, margin: '8px 0 0' }}>Chiffres de plus de 36 h : {d.perimes.join(', ')}.</p>}
      </Carte>
    </>
  );
}

function Opps({ liste }: { liste: any[] }) {
  return (
    <table style={table}>
      <thead><tr><th style={th}>Sujet</th><th style={th}>Demande</th><th style={thNum}>Marge / u.</th></tr></thead>
      <tbody>{liste.map(o => (
        <tr key={o.opportunite_id}>
          <td style={td}>{o.sujet || o.type}<div style={{ fontSize: 11, color: T.text3 }}>{o.type} · confiance {confiance(o.confiance)}</div></td>
          <td style={td}>{NIVEAU_LIB[o.demande_niveau] || o.demande_niveau || '—'}</td>
          <td style={tdNum}>{o.marge_unitaire_estimee_eur === null ? '—' : <>{eur(o.marge_unitaire_estimee_eur)}<div style={{ fontSize: 11, color: T.text3 }}>estimée</div></>}</td>
        </tr>
      ))}</tbody>
    </table>
  );
}
