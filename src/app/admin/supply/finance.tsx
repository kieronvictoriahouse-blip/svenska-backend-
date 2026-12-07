'use client';
import { useEffect, useMemo, useState } from 'react';
import { T } from '@/lib/admin-theme';
import {
  Alerte, appel, Badge, BarresH, bouton, boutonPlein, Carte, champ, ColonnesMois, eur, eurMinor, grilleTuiles, jour, note, pct,
  table, td, tdNum, th, thNum, Tuile, type Statut,
} from './ui';

/* Onglets financiers de l'écran Supply : stock en euros (S01),
   rentabilité (S06), transport (S05), banque et comptabilité (S07/S10),
   rémunération de l'acheteuse (S12). Lecture et calcul seulement. */

const statutDe = (f: any): Statut => !f || f.statut === 'manquant' ? 'manquant' : f.montant_minor === null && f.quantite !== null ? 'mesure' : f.statut === 'estime' ? 'estime' : 'reel';
const fait = (faits: any[], cle: string) => faits.find(f => f.cle === cle) || null;
const entier = (n: unknown) => n === null || n === undefined ? '—' : Number(n).toLocaleString('fr-FR');

/* ─── S01 · Stock en euros ───────────────────────────────────── */
const TRANCHES: Array<[string, string]> = [['0_30', '0–30 j'], ['31_60', '31–60 j'], ['61_90', '61–90 j'], ['91_180', '91–180 j'], ['plus_180', '+ 180 j'], ['age_inconnu', 'âge inconnu']];

export function StockEuros({ faits }: { faits: any[] }) {
  const capital = fait(faits, 'stock.capital_par_age');
  const dormant = fait(faits, 'stock.valeur_dormante_60j');
  const peremption = fait(faits, 'stock.valeur_risque_peremption');
  const lancements = fait(faits, 'stock.lancements_epuises');
  if (!capital && !dormant && !peremption && !lancements) {
    return <Carte titre="Stock en euros (S01)"><p style={{ fontSize: 13, margin: 0 }}>Pas encore calculé : lancer la tâche « supply.scenarios_demande ».</p></Carte>;
  }
  const tranches = capital?.detail?.tranches || {};
  const sansCout = Number(capital?.detail?.unites_sans_cout) || 0;
  const couvDluo = peremption?.detail?.couverture_dluo;
  const listeLancements: any[] = lancements?.detail?.produits || [];
  return (
    <>
      <div style={grilleTuiles}>
        <Tuile libelle="Capital immobilisé (au coût)" valeur={eurMinor(capital?.montant_minor)} statut={statutDe(capital)}
               sous={`${entier(capital?.quantite)} unités${sansCout ? ` · ${entier(sansCout)} sans coût (non valorisées)` : ''}`} />
        <Tuile libelle="Stock dormant (60 j sans vente)" valeur={eurMinor(dormant?.montant_minor)} statut={statutDe(dormant)} sous={`${entier(dormant?.quantite)} unités`} />
        <Tuile libelle="Risque de péremption" valeur={eurMinor(peremption?.montant_minor)} statut={statutDe(peremption)}
               sous={couvDluo === undefined ? undefined : `DLUO connue pour ${pct(couvDluo, 0)} des unités`} />
        <Tuile libelle="Lancements épuisés (≤ 14 j)" valeur={entier(lancements?.quantite)} statut={statutDe(lancements)} sous="premiers lots, 120 derniers jours" />
      </div>
      {sansCout > 0 && <Alerte gravite="moyenne">{entier(sansCout)} unités en stock n’ont pas de coût d’achat : elles ne sont pas valorisées (jamais comptées à 0 €). Les renseigner dans les fiches produits.</Alerte>}
      {couvDluo !== undefined && Number(couvDluo) < 0.5 && <Alerte gravite="moyenne">DLUO saisie pour seulement {pct(couvDluo, 0)} des unités : le risque de péremption est sous-estimé.</Alerte>}
      {listeLancements.length > 0 && <Alerte gravite="info">{listeLancements.length} lancement(s) vendu(s) en moins de 14 jours : la demande réelle était plus forte que le stock (demande censurée). Prévoir un réassort plus large.</Alerte>}
      <Carte titre="Capital immobilisé par âge du stock" droite={<Badge tone="amber">estimé · coût catalogue</Badge>}>
        <p style={note}>Le stock physique est porté par les lots reçus le plus récemment ; l’excédent sans réception connue est en « âge inconnu ».</p>
        <BarresH titre="Capital immobilisé par tranche d’âge" barres={TRANCHES.map(([k, l]) => ({
          cle: k, libelle: l, valeur: tranches[k] ? Number(tranches[k].minor) : null,
          texte: tranches[k] ? eurMinor(tranches[k].minor) : 'manquant', info: tranches[k] ? `${entier(tranches[k].unites)} unités` : undefined,
        }))} />
        <details style={{ marginTop: 8 }}><summary style={{ fontSize: 12, cursor: 'pointer', color: T.text3 }}>Table et produits les plus immobilisés</summary>
          <table style={{ ...table, marginTop: 6 }}><thead><tr><th style={th}>Tranche</th><th style={thNum}>Valeur</th><th style={thNum}>Unités</th><th style={thNum}>Sans coût</th></tr></thead>
            <tbody>{TRANCHES.map(([k, l]) => <tr key={k}><td style={td}>{l}</td><td style={tdNum}>{eurMinor(tranches[k]?.minor)}</td><td style={tdNum}>{entier(tranches[k]?.unites)}</td><td style={tdNum}>{entier(tranches[k]?.unitesSansCout)}</td></tr>)}</tbody></table>
          <ListeProduits lignes={capital?.detail?.produits || []} colonnes={[['Valeur', (p: any) => eurMinor(p.minor)], ['Unités', (p: any) => entier(p.unites)], ['Âge moyen', (p: any) => p.ageMoyenJours === null ? 'inconnu' : `${p.ageMoyenJours} j`]]} />
        </details>
      </Carte>
      <Carte titre="Stock dormant et péremption">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 12 }}>
          <div><h3 style={{ fontSize: 13, margin: '0 0 4px' }}>Sans vente depuis 60 jours</h3>
            <ListeProduits lignes={dormant?.detail?.produits || []} colonnes={[['Valeur', (p: any) => eurMinor(p.minor)], ['Unités', (p: any) => entier(p.unites)], ['Sans vente', (p: any) => p.joursSansVente === null ? 'jamais vendu' : `${p.joursSansVente} j`]]} /></div>
          <div><h3 style={{ fontSize: 13, margin: '0 0 4px' }}>Unités qui périmeront avant d’être vendues</h3>
            <ListeProduits lignes={peremption?.detail?.produits || []} colonnes={[['Valeur', (p: any) => eurMinor(p.minor)], ['Unités', (p: any) => entier(p.unites)], ['1re DLUO', (p: any) => jour(p.premiereDluo)]]} /></div>
        </div>
      </Carte>
      {listeLancements.length > 0 && (
        <Carte titre="Lancements épuisés (premier lot vendu en ≤ 14 jours)">
          <div style={{ overflowX: 'auto' }}><table style={table}><thead><tr><th style={th}>Produit</th><th style={th}>Reçu</th><th style={thNum}>Quantité</th><th style={th}>Épuisé le</th><th style={thNum}>Jours en vente</th><th style={thNum}>Ventes / jour (plancher)</th></tr></thead>
            <tbody>{listeLancements.map((l: any) => <tr key={l.product_id + l.lot}><td style={td}>{l.nom || l.product_id}</td><td style={td}>{jour(l.recu)}</td><td style={tdNum}>{l.quantite}</td><td style={td}>{jour(l.epuiseLe)}</td><td style={tdNum}>{l.joursExposes}</td><td style={tdNum}>{l.plancherJour}</td></tr>)}</tbody></table></div>
          <p style={{ ...note, marginTop: 6 }}>Le plancher est un minimum : les jours de rupture ont empêché d’observer la vraie demande.</p>
        </Carte>
      )}
    </>
  );
}

function ListeProduits({ lignes, colonnes }: { lignes: any[]; colonnes: Array<[string, (p: any) => string]> }) {
  if (!lignes.length) return <p style={{ fontSize: 12.5, margin: 0, color: T.text3 }}>Aucun produit.</p>;
  return (
    <div style={{ overflowX: 'auto' }}><table style={table}>
      <thead><tr><th style={th}>Produit</th>{colonnes.map(([c]) => <th key={c} style={thNum}>{c}</th>)}</tr></thead>
      <tbody>{lignes.map((p, i) => <tr key={p.id || i}><td style={td}>{p.nom || p.id}{p.masque ? <> <Badge tone="gray">masqué</Badge></> : null}</td>{colonnes.map(([c, f]) => <td key={c} style={tdNum}>{f(p)}</td>)}</tr>)}</tbody>
    </table></div>
  );
}

/* ─── S06 · Rentabilité ──────────────────────────────────────── */
const AXES: Array<[string, string]> = [['produit', 'Produit'], ['categorie', 'Catégorie'], ['fournisseur', 'Fournisseur'], ['canal', 'Canal'], ['mois', 'Mois']];
const POSTES: Record<string, string> = {
  marchandises: 'coût des marchandises', cadeaux: 'coût des cadeaux', transport: 'transport de la commande', emballage: 'emballage',
  fraisPaiement: 'frais de paiement', cotisations: 'cotisations', preparation: 'préparation', autresVariables: 'autres coûts variables',
  creditRetourStock: 'retour en stock après remboursement',
};

export function Rentabilite({ dire }: { dire: (m: string) => void }) {
  const ilYaUnAn = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
  const [f, setF] = useState({ axe: 'produit', du: ilYaUnAn, au: '', canal: '' });
  const [d, setD] = useState<any>(null);
  const [occupe, setOccupe] = useState(false);
  async function charger() {
    setOccupe(true);
    const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as Array<[string, string]>);
    try { setD(await appel('/api/supply/rentabilite?' + q)); } catch (e: any) { dire(e.message); } finally { setOccupe(false); }
  }
  useEffect(() => { charger(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [f.axe]);
  const r = d?.resume;
  const agregats: any[] = d?.agregats || [];
  const nom = (a: any) => a.libelle || (a.cle === 'non_renseigne' ? 'non renseigné' : a.cle === 'market' ? 'marché (caisse)' : a.cle);
  return (
    <>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        <select aria-label="Axe" style={champ} value={f.axe} onChange={e => setF({ ...f, axe: e.target.value })}>{AXES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <label style={{ fontSize: 12.5 }}>du <input style={champ} type="date" value={f.du} onChange={e => setF({ ...f, du: e.target.value })} /></label>
        <label style={{ fontSize: 12.5 }}>au <input style={champ} type="date" value={f.au} onChange={e => setF({ ...f, au: e.target.value })} /></label>
        <select aria-label="Canal" style={champ} value={f.canal} onChange={e => setF({ ...f, canal: e.target.value })}>
          <option value="">tous canaux</option><option value="web">web</option><option value="market">marché (caisse)</option><option value="unknown">inconnu</option>
        </select>
        <button style={boutonPlein} disabled={occupe} onClick={charger}>{occupe ? 'Calcul…' : 'Actualiser'}</button>
      </div>
      {d && !d.disponible && <Carte titre="Rentabilité indisponible"><p style={{ fontSize: 13, margin: 0 }}>{d.note}</p></Carte>}
      {r && (
        <>
          <div style={grilleTuiles}>
            <Tuile libelle="Commandes de la période" valeur={entier(r.commandes)} statut="reel" sous={`recette ${eurMinor(r.recetteMinor)}`} />
            <Tuile libelle="Commandes au coût complet connu" valeur={entier(r.couvertes)} statut={r.couvertes ? 'mesure' : 'manquant'}
                   sous={r.commandes ? `${pct(r.couvertes / r.commandes, 0)} des commandes` : undefined} />
            <Tuile libelle="Contribution (commandes couvertes)" valeur={r.couvertes ? eurMinor(r.contributionMinor) : 'manquant'} statut={!r.couvertes ? 'manquant' : r.estimees ? 'estime' : 'reel'}
                   sous={r.taux === null ? 'aucune commande couverte' : `${pct(r.taux)} de ${eurMinor(r.recetteCouverteMinor)}`} />
            <Tuile libelle="Commandes sans contribution" valeur={entier(r.manquantes)} statut={r.manquantes ? 'manquant' : 'reel'} sous="jamais comptées à 0 €" />
          </div>
          {r.manquantes > 0 && (
            <Alerte gravite={r.couvertes === 0 ? 'haute' : 'moyenne'}>
              {r.manquantes} commande(s) sans contribution calculable. Postes manquants : {(r.postesManquants || []).slice(0, 6).map((p: any) => `${POSTES[p.poste] || p.poste} (${p.commandes})`).join(', ')}.
              {' '}À compléter : forfaits de préparation et d’emballage (Saisies & réglages), coûts d’achat des produits et des coffrets, transport réel des commandes expédiées.
            </Alerte>
          )}
          <Carte titre={`Contribution par ${AXES.find(a => a[0] === d.axe)?.[1].toLowerCase()} (avant acquisition)`} droite={<Badge tone="amber">estimé · C06 v1</Badge>}>
            <p style={note}>{d.note} Classé par recette ; « manquant » = aucune ligne au coût complet connu.</p>
            <BarresH titre="Contribution par axe" barres={agregats.slice(0, 15).map(a => ({
              cle: a.cle, libelle: nom(a), valeur: a.recetteCouverteMinor > 0 ? a.contributionMinor : null,
              texte: a.recetteCouverteMinor > 0 ? `${eurMinor(a.contributionMinor)} · ${pct(a.tauxContribution, 0)}` : 'manquant',
              info: `recette ${eurMinor(a.recetteMinor)}, ${a.commandes} commande(s)`,
            }))} />
            <details style={{ marginTop: 8 }} open={agregats.length <= 15}><summary style={{ fontSize: 12, cursor: 'pointer', color: T.text3 }}>Table complète ({agregats.length})</summary>
              <div style={{ overflowX: 'auto' }}><table style={{ ...table, marginTop: 6 }}>
                <thead><tr><th style={th}>{AXES.find(a => a[0] === d.axe)?.[1]}</th><th style={thNum}>Commandes</th><th style={thNum}>Recette</th><th style={thNum}>Recette couverte</th><th style={thNum}>Contribution</th><th style={thNum}>Taux</th><th style={thNum}>Lignes sans coût</th></tr></thead>
                <tbody>{agregats.map(a => (
                  <tr key={a.cle}><td style={td}>{nom(a)} {a.estimee && <Badge tone="amber">estimé</Badge>}</td><td style={tdNum}>{a.commandes}</td><td style={tdNum}>{eurMinor(a.recetteMinor)}</td>
                    <td style={tdNum}>{eurMinor(a.recetteCouverteMinor)}</td><td style={tdNum}>{a.recetteCouverteMinor > 0 ? eurMinor(a.contributionMinor) : 'manquant'}</td>
                    <td style={tdNum}>{pct(a.tauxContribution)}</td><td style={tdNum}>{a.lignesSansContribution}</td></tr>
                ))}</tbody>
              </table></div>
            </details>
          </Carte>
        </>
      )}
    </>
  );
}

/* ─── S05 · Transport ────────────────────────────────────────── */
export function Transport({ dire }: { dire: (m: string) => void }) {
  const [d, setD] = useState<any>(null);
  useEffect(() => { appel('/api/supply/transport').then(setD).catch((e: any) => dire(e.message)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const sortant: any[] = useMemo(() => [...(d?.sortant?.mois || [])].reverse(), [d]);
  if (!d) return <p style={{ fontSize: 13 }}>Chargement…</p>;
  const ref = d.scenarios.tournee_reference;
  const tournees: any[] = d.entrant.tournees || [];
  const sansPort = tournees.filter(t => t.portEur === null).length;
  const lignes: any[] = d.scenarios.lignes || [];
  const seuil = lignes.find(l => (l.tauxRecale ?? l.tauxModele) <= 0.30);
  return (
    <>
      <div style={grilleTuiles}>
        <Tuile libelle="Port réel, dernière tournée" valeur={d.scenarios.taux_port_reel === null ? 'manquant' : pct(d.scenarios.taux_port_reel)} statut={d.scenarios.taux_port_reel === null ? 'manquant' : 'reel'}
               sous={ref ? `${eur(ref.port_eur)} pour ${eur(ref.marchandises_eur)} (${jour(ref.du)})` : 'aucun port saisi sur les bons'} />
        <Tuile libelle="Valeur minimale d’une tournée (≤ 30 %)" valeur={seuil ? eur(seuil.valeurEur) : 'au-delà de 5 000 €'} statut="estime" sous="rémunération 500 kr + km + port + emballage" />
        <Tuile libelle="Tournées sans port saisi" valeur={entier(sansPort)} statut={sansPort ? 'manquant' : 'reel'} sous={`sur ${tournees.length} tournée(s)`} />
      </div>
      {sansPort > 0 && <Alerte gravite="moyenne">{sansPort} tournée(s) sans frais de port saisis sur les bons d’achat : leur coût de transport est inconnu (pas 0 €).</Alerte>}
      <Carte titre="Coût logistique d’une tournée selon sa valeur" droite={<Badge tone="amber">modèle recalé sur le port réel</Badge>}>
        <p style={note}>{d.scenarios.note}</p>
        <BarresH titre="Coût logistique en % des marchandises" barres={lignes.map(l => ({
          cle: String(l.valeurEur), libelle: eur(l.valeurEur), valeur: (l.tauxRecale ?? l.tauxModele) * 100,
          texte: `${pct(l.tauxRecale ?? l.tauxModele)} · ${eur(l.totalRecaleEur ?? l.totalModeleEur)}`, info: `${l.colis} colis, ${l.kg} kg (poids estimé)`,
        }))} />
        <details style={{ marginTop: 8 }}><summary style={{ fontSize: 12, cursor: 'pointer', color: T.text3 }}>Détail par poste</summary>
          <div style={{ overflowX: 'auto' }}><table style={{ ...table, marginTop: 6 }}>
            <thead><tr><th style={thNum}>Marchandises</th><th style={thNum}>Colis</th><th style={thNum}>Rémunération</th><th style={thNum}>Kilométrage</th><th style={thNum}>Port modèle</th><th style={thNum}>Port recalé</th><th style={thNum}>Emballage</th><th style={thNum}>Total</th><th style={th}>Palette</th></tr></thead>
            <tbody>{lignes.map(l => (
              <tr key={l.valeurEur}><td style={tdNum}>{eur(l.valeurEur)}</td><td style={tdNum}>{l.colis}</td><td style={tdNum}>{eur(l.remunerationEur)}</td><td style={tdNum}>{eur(l.kilometrageEur)}</td>
                <td style={tdNum}>{eur(l.colisEur)}</td><td style={tdNum}>{l.portRecaleEur === null ? 'manquant' : eur(l.portRecaleEur)}</td><td style={tdNum}>{eur(l.emballageEur)}</td>
                <td style={tdNum}><b>{eur(l.totalRecaleEur ?? l.totalModeleEur)}</b></td><td style={td}>{l.palette === 'manquant' ? 'manquant (aucun devis)' : l.palette?.moinsCher}</td></tr>
            ))}</tbody>
          </table></div>
        </details>
      </Carte>
      <Carte titre="Tournées réelles (bons d’achat reçus)">
        <p style={note}>{d.entrant.note}</p>
        <div style={{ overflowX: 'auto' }}><table style={table}>
          <thead><tr><th style={th}>Période</th><th style={th}>Magasins</th><th style={thNum}>Bons</th><th style={thNum}>Marchandises</th><th style={thNum}>Port</th><th style={thNum}>Taux</th><th style={thNum}>Port modèle</th><th style={thNum}>Écart</th></tr></thead>
          <tbody>{tournees.map(t => (
            <tr key={t.du + t.bons[0]}><td style={td}>{jour(t.du)}{t.au !== t.du ? ` → ${jour(t.au)}` : ''}</td><td style={td}>{t.magasins.join(', ')}</td><td style={tdNum}>{t.bons.length}</td>
              <td style={tdNum}>{eur(t.marchandisesEur)}</td><td style={tdNum}>{t.portEur === null ? 'non saisi' : eur(t.portEur)}</td><td style={tdNum}>{pct(t.tauxPort)}</td>
              <td style={tdNum}>{t.modele ? eur(t.modele.portModeleEur) : '—'}</td><td style={tdNum}>{t.modele ? eur(t.modele.ecartEur) : '—'}</td></tr>
          ))}</tbody>
        </table></div>
      </Carte>
      <Carte titre="Étiquettes clients : banque contre commandes">
        {!d.sortant.banque_importee && <Alerte gravite="info">Relevé bancaire non importé : les étiquettes payées sont inconnues (onglet Banque & compta).</Alerte>}
        {sortant.length > 0 && (
          <ColonnesMois titre="Étiquettes payées en banque et transport saisi sur les commandes, par mois" mois={sortant.map(m => m.mois)} format={v => eurMinor(v)}
            series={[{ nom: 'Étiquettes (banque)', valeurs: sortant.map(m => m.etiquettesBanqueMinor) }, { nom: 'Transport saisi sur les commandes', valeurs: sortant.map(m => m.transportCommandesMinor) }]} />
        )}
        <div style={{ overflowX: 'auto' }}><table style={{ ...table, marginTop: 8 }}>
          <thead><tr><th style={th}>Mois</th><th style={thNum}>Étiquettes (banque)</th><th style={thNum}>Transport saisi</th><th style={thNum}>Écart</th><th style={thNum}>Expédiées</th><th style={thNum}>Sans coût saisi</th></tr></thead>
          <tbody>{(d.sortant.mois || []).map((m: any) => (
            <tr key={m.mois}><td style={td}>{m.mois}</td><td style={tdNum}>{eurMinor(m.etiquettesBanqueMinor)}</td><td style={tdNum}>{eurMinor(m.transportCommandesMinor)}</td>
              <td style={tdNum}>{m.ecartMinor === null ? '—' : eurMinor(m.ecartMinor)}</td><td style={tdNum}>{m.commandesExpediees}</td>
              <td style={tdNum}>{m.expedieesSansCout ? <Badge tone="amber">{m.expedieesSansCout}</Badge> : 0}</td></tr>
          ))}</tbody>
        </table></div>
        <p style={{ ...note, marginTop: 6 }}>Un écart positif : des étiquettes payées ne sont rattachées à aucune commande (réexpédition, erreur, envoi hors boutique).</p>
      </Carte>
    </>
  );
}

/* ─── S07 / S10 · Banque et comptabilité ─────────────────────── */
export function Banque({ dire }: { dire: (m: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [indispo, setIndispo] = useState('');
  const [nature, setNature] = useState<'banque' | 'compta'>('banque');
  const [ouverture, setOuverture] = useState('');
  const [fichier, setFichier] = useState<File | null>(null);
  const [resultat, setResultat] = useState<any>(null);
  const [occupe, setOccupe] = useState(false);
  const [mois, setMois] = useState('');
  const [pieces, setPieces] = useState<Record<string, string>>({});
  async function charger() {
    try { setD(await appel('/api/supply/banque')); setIndispo(''); } catch (e: any) { setIndispo(e.message); }
  }
  useEffect(() => { charger(); }, []);
  async function importer() {
    if (!fichier) return;
    if (fichier.size > 3 * 1024 * 1024) { dire('Fichier trop lourd (3 Mo au plus)'); return; }
    setOccupe(true); setResultat(null);
    try {
      const contenu = await fichier.text();
      const corps: Record<string, unknown> = { nature, contenu };
      if (nature === 'banque' && ouverture.trim()) corps.ouverture_eur = Number(ouverture.replace(',', '.'));
      setResultat(await appel('/api/supply/banque', { method: 'POST', body: JSON.stringify(corps) }));
      charger();
    } catch (e: any) { dire(e.message); } finally { setOccupe(false); }
  }
  async function rattacher(ref: string) {
    try { await appel('/api/supply/banque', { method: 'PATCH', body: JSON.stringify({ ref, justificatif_ref: pieces[ref] || '' }) }); dire('Pièce rattachée'); charger(); }
    catch (e: any) { dire(e.message); }
  }
  const resume: any[] = d?.resume || [];
  const tousMois = Array.from(new Set(resume.map(r => r.mois))).sort();
  const familles: Record<string, string> = d?.familles || {};
  const flux = resume.filter(r => r.famille !== 'mouvement_interne');
  const parMois = tousMois.map(m => ({
    mois: m, entrees: flux.filter(r => r.mois === m).reduce((s, r) => s + r.entreesMinor, 0), sorties: flux.filter(r => r.mois === m).reduce((s, r) => s + r.sortiesMinor, 0),
  }));
  const selection = mois ? resume.filter(r => r.mois === mois) : resume;
  const parFamille = Object.keys(familles).map(k => ({
    famille: k, lignes: selection.filter(r => r.famille === k).reduce((s, r) => s + r.lignes, 0),
    entrees: selection.filter(r => r.famille === k).reduce((s, r) => s + r.entreesMinor, 0), sorties: selection.filter(r => r.famille === k).reduce((s, r) => s + r.sortiesMinor, 0),
  })).filter(x => x.lignes > 0).sort((a, b) => (b.sorties + b.entrees) - (a.sorties + a.entrees));
  const ageSolde = d?.solde ? Math.round((Date.now() - Date.parse(d.solde.au)) / 86_400_000) : null;
  const aJustifier: any[] = d?.a_justifier || [];
  return (
    <>
      <Carte titre="Déposer un relevé bancaire ou un export comptable">
        <p style={note}>CSV du relevé (Revolut Business, Qonto ou générique) ou export des écritures Odoo. Lecture seule : rien n’est envoyé à la banque ni à Odoo, aucune IA ne lit le fichier. Un fichier déjà importé est refusé.</p>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <select aria-label="Nature du fichier" style={champ} value={nature} onChange={e => setNature(e.target.value as 'banque' | 'compta')}>
            <option value="banque">Relevé bancaire</option><option value="compta">Écritures Odoo</option>
          </select>
          <input aria-label="Fichier CSV" style={champ} type="file" accept=".csv,text/csv" onChange={e => setFichier(e.target.files?.[0] || null)} />
          {nature === 'banque' && <input style={{ ...champ, width: 200 }} inputMode="decimal" placeholder="Solde avant 1re ligne (facultatif)" value={ouverture} onChange={e => setOuverture(e.target.value)} />}
          <button style={boutonPlein} disabled={!fichier || occupe} onClick={importer}>{occupe ? 'Import…' : 'Importer'}</button>
        </div>
        {resultat && (
          <div style={{ fontSize: 12.5, marginTop: 8 }}>
            {resultat.lignes} ligne(s) du {jour(resultat.du)} au {jour(resultat.au)}{resultat.format ? ` · format ${resultat.format}` : ''}
            {resultat.solde ? ` · solde ${eurMinor(resultat.solde.minor)}` : ''}
            {(resultat.rejets || []).length > 0 && <div style={{ color: T.orange }}>Rejets : {resultat.rejets.map((r: any) => typeof r === 'string' ? r : `ligne ${r.ligne} : ${r.motif}`).join(' ; ')}</div>}
            {(resultat.anomalies || []).length > 0 && <div>Anomalies : {resultat.anomalies.join(' ; ')}</div>}
          </div>
        )}
      </Carte>
      {indispo && <Carte titre="Banque indisponible"><p style={{ fontSize: 13, margin: 0 }}>{indispo}</p><p style={note}>Migration 312 non appliquée, ou aucun import encore.</p></Carte>}
      {d && (
        <>
          <div style={grilleTuiles}>
            <Tuile libelle="Solde du dernier relevé importé" valeur={d.solde ? eurMinor(d.solde.minor) : 'manquant'} statut={!d.solde ? 'manquant' : ageSolde !== null && ageSolde > 7 ? 'estime' : 'reel'}
                   sous={d.solde ? `au ${jour(d.solde.au)}${ageSolde !== null && ageSolde > 7 ? ` · il y a ${ageSolde} jours` : ''}` : 'déposer un relevé'} />
            <Tuile libelle="Lignes bancaires importées" valeur={entier(d.lignes)} statut={d.lignes ? 'reel' : 'manquant'} sous={`${(d.imports || []).length} import(s)`} />
            <Tuile libelle="Virements à justifier" valeur={entier(aJustifier.length)} statut={aJustifier.length ? 'manquant' : 'reel'} sous="sorties vers une personne, sans pièce" />
          </div>
          {ageSolde !== null && ageSolde > 7 && <Alerte gravite="moyenne">Le dernier relevé date de {ageSolde} jours : la trésorerie le compte comme une estimation. Déposer un relevé récent.</Alerte>}
          {aJustifier.length > 0 && <Alerte gravite="moyenne">{aJustifier.length} virement(s) vers une personne sans justificatif : rattacher la facture ou la note (ci-dessous).</Alerte>}
          {parMois.length > 0 && (
            <Carte titre="Entrées et sorties par mois (hors mouvements internes)">
              <ColonnesMois titre="Entrées et sorties bancaires par mois" mois={parMois.map(m => m.mois)} format={v => eurMinor(v)}
                series={[{ nom: 'Entrées', valeurs: parMois.map(m => m.entrees) }, { nom: 'Sorties', valeurs: parMois.map(m => m.sorties) }]} />
              <details style={{ marginTop: 6 }}><summary style={{ fontSize: 12, cursor: 'pointer', color: T.text3 }}>Table</summary>
                <table style={{ ...table, marginTop: 6 }}><thead><tr><th style={th}>Mois</th><th style={thNum}>Entrées</th><th style={thNum}>Sorties</th><th style={thNum}>Net</th></tr></thead>
                  <tbody>{parMois.map(m => <tr key={m.mois}><td style={td}>{m.mois}</td><td style={tdNum}>{eurMinor(m.entrees)}</td><td style={tdNum}>{eurMinor(m.sorties)}</td><td style={tdNum}>{eurMinor(m.entrees - m.sorties)}</td></tr>)}</tbody></table>
              </details>
            </Carte>
          )}
          <Carte titre="Par famille" droite={
            <select aria-label="Mois" style={champ} value={mois} onChange={e => setMois(e.target.value)}>
              <option value="">12 derniers mois</option>{tousMois.slice().reverse().map(m => <option key={m} value={m}>{m}</option>)}
            </select>}>
            <p style={note}>Classement automatique par règles (réglages « banque.regles »), sans IA. Les libellés sont pseudonymisés.</p>
            <div style={{ overflowX: 'auto' }}><table style={table}>
              <thead><tr><th style={th}>Famille</th><th style={thNum}>Lignes</th><th style={thNum}>Entrées</th><th style={thNum}>Sorties</th></tr></thead>
              <tbody>{parFamille.map(x => <tr key={x.famille}><td style={td}>{familles[x.famille] || x.famille}</td><td style={tdNum}>{x.lignes}</td><td style={tdNum}>{eurMinor(x.entrees)}</td><td style={tdNum}>{eurMinor(x.sorties)}</td></tr>)}</tbody>
            </table></div>
          </Carte>
          {aJustifier.length > 0 && (
            <Carte titre="Virements à justifier">
              <div style={{ overflowX: 'auto' }}><table style={table}>
                <thead><tr><th style={th}>Date</th><th style={thNum}>Montant</th><th style={th}>Libellé</th><th style={th}>Pièce (n° de facture, note…)</th></tr></thead>
                <tbody>{aJustifier.slice().reverse().map(l => (
                  <tr key={l.ref}><td style={td}>{jour(l.jour)}</td><td style={tdNum}>{eurMinor(l.montant_minor)}</td><td style={td}>{l.libelle}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>
                      <input aria-label={`Pièce pour ${l.ref}`} style={{ ...champ, width: 170 }} value={pieces[l.ref] || ''} onChange={e => setPieces({ ...pieces, [l.ref]: e.target.value })} />{' '}
                      <button style={bouton} disabled={(pieces[l.ref] || '').trim().length < 2} onClick={() => rattacher(l.ref)}>Rattacher</button>
                    </td></tr>
                ))}</tbody>
              </table></div>
            </Carte>
          )}
          <Carte titre="Imports">
            <div style={{ overflowX: 'auto' }}><table style={table}><thead><tr><th style={th}>Le</th><th style={th}>Nature</th><th style={th}>Format</th><th style={th}>Période</th><th style={thNum}>Lignes</th><th style={thNum}>Rejets</th><th style={thNum}>Solde de fin</th></tr></thead>
              <tbody>{(d.imports || []).map((i: any) => (
                <tr key={i.id}><td style={td}>{jour(i.importe_le)}</td><td style={td}>{i.nature}</td><td style={td}>{i.format}</td><td style={td}>{jour(i.du)} → {jour(i.au)}</td>
                  <td style={tdNum}>{i.lignes}</td><td style={tdNum}>{i.rejets ? <Badge tone="amber">{i.rejets}</Badge> : 0}</td><td style={tdNum}>{i.solde_fin_minor === null ? '—' : eurMinor(i.solde_fin_minor)}</td></tr>
              ))}</tbody></table></div>
          </Carte>
        </>
      )}
    </>
  );
}

/* ─── S12 · Rémunérer la personne qui achète en Suède ─────────── */
const MODES: Record<string, string> = { fskatt: 'Facture F-skatt', salarie: 'Salariée (employeur étranger)', socialavgiftsavtal: 'Accord de cotisations' };

export function Acheteur() {
  const [e, setE] = useState({ remuneration_sek: '500', km: '130', frais_sek: '0', tournees_par_mois: '1', sek_par_eur: '10.8' });
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState('');
  async function comparer() {
    setErr('');
    try { setR(await appel('/api/supply/outils', { method: 'POST', body: JSON.stringify({ outil: 'acheteur', ...Object.fromEntries(Object.entries(e).map(([k, v]) => [k, Number(String(v).replace(',', '.'))])) }) })); }
    catch (x: any) { setErr(x.message); }
  }
  useEffect(() => { comparer(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const libelles: Record<keyof typeof e, string> = { remuneration_sek: 'Rémunération par déplacement (kr)', km: 'Km aller-retour', frais_sek: 'Frais sur justificatif (kr)', tournees_par_mois: 'Tournées par mois', sek_par_eur: 'kr pour 1 €' };
  return (
    <Carte titre="Rémunérer la personne qui achète en Suède (S12)" droite={<Badge tone="amber">comparatif, pas un conseil</Badge>}>
      <p style={note}>Règles revérifiées le 7/12/2026 sur skatteverket.se et impots.gouv.fr. Aucun contrat, aucune déclaration, aucun paiement : à valider avec un comptable ou Skatteverket.</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 6 }}>
        {(Object.keys(e) as Array<keyof typeof e>).map(k => <label key={k} style={{ fontSize: 12 }}>{libelles[k]}<br /><input style={{ ...champ, width: '100%' }} inputMode="decimal" value={e[k]} onChange={x => setE({ ...e, [k]: x.target.value })} /></label>)}
      </div>
      <button style={{ ...boutonPlein, marginTop: 8 }} onClick={comparer}>Comparer</button>
      {err && <p style={{ color: T.orange, fontSize: 13 }}>{err}</p>}
      {r && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 8, marginTop: 10 }}>
          {r.formules.map((f: any) => (
            <div key={f.mode} style={{ border: `1px solid ${T.border}`, borderRadius: 10, padding: 10 }}>
              <div style={{ fontWeight: 700, fontSize: 13 }}>{MODES[f.mode] || f.mode}</div>
              <div style={{ fontSize: 20, fontWeight: 700, margin: '4px 0', fontVariantNumeric: 'tabular-nums' }}>{eur(f.coutTourneeEur)} <span style={{ fontSize: 12, fontWeight: 400, color: T.text3 }}>par tournée</span></div>
              <div style={{ fontSize: 12.5 }}>{eur(f.coutMensuelEur)} par mois · {f.coutTourneeSek.toLocaleString('fr-FR')} kr</div>
              <div style={{ fontSize: 12.5 }}>Net pour elle : {f.netTourneeSek === null ? 'dépend de sa propre entreprise' : `${f.netTourneeSek.toLocaleString('fr-FR')} kr avant impôt final`}</div>
              {f.aConfirmer.length > 0 && <div style={{ marginTop: 4 }}><Badge tone="amber">à confirmer : {f.aConfirmer.join(', ')}</Badge></div>}
              <ul style={{ fontSize: 12, paddingLeft: 16, margin: '6px 0 0', color: T.text2 }}>{f.obligations.map((o: string) => <li key={o}>{o}</li>)}</ul>
            </div>
          ))}
        </div>
      )}
      {r?.note && <p style={{ ...note, marginTop: 8 }}>{r.note}</p>}
    </Carte>
  );
}
