'use client';
import { useEffect, useState } from 'react';
import { T } from '@/lib/admin-theme';
import { Acheteur, Banque, Rentabilite, StockEuros, Transport } from './finance';
import { appel, Badge, bouton, boutonPlein, Carte, champ, eur, eurMinor, FIAB, GRAV, jour, table, td, th } from './ui';

/* ═══════════════════════════════════════════════════════════════
   SUPPLY CHAIN & FINANCE (moteur S00–S13)

   Un seul écran à onglets. Tout ce qui s'affiche vient du schéma
   supply (faits datés, sourcés, avec leur fiabilité). Rien ici ne paie,
   ne commande, ne déclare : les boutons calculent, enregistrent une
   décision du titulaire, ou lancent une tâche de calcul à la main.
   Un chiffre manquant s'affiche « manquant », jamais 0.
   ═══════════════════════════════════════════════════════════════ */

type Onglet = 'synthese' | 'anomalies' | 'stock' | 'rentabilite' | 'achats' | 'transport' | 'banque' | 'opportunites' | 'depenses' | 'outils' | 'questions' | 'assistant' | 'taches' | 'reglages';
const ONGLETS: Array<[Onglet, string]> = [
  ['synthese', 'Synthèse'], ['anomalies', 'Anomalies'], ['stock', 'Stock & demande'], ['rentabilite', 'Rentabilité'], ['achats', 'Achats'],
  ['transport', 'Transport'], ['banque', 'Banque & compta'], ['opportunites', 'Opportunités'], ['depenses', 'Dépenses'],
  ['outils', 'Simulations'], ['questions', 'Questions'], ['assistant', 'Assistant d’achat'], ['taches', 'Tâches'], ['reglages', 'Saisies & réglages'],
];

export default function SupplyPage() {
  const [onglet, setOnglet] = useState<Onglet>('synthese');
  const [d, setD] = useState<any>(null);
  const [erreur, setErreur] = useState('');
  const [message, setMessage] = useState('');
  const dire = (m: string) => { setMessage(m); setTimeout(() => setMessage(''), 5000); };

  async function charger() {
    setErreur('');
    try { setD(await appel('/api/supply/tableau')); } catch (e: any) { setErreur(e.message); }
  }
  useEffect(() => { charger(); }, []);

  return (
    <div style={{ padding: 16, maxWidth: 1200, margin: '0 auto' }}>
      <h1 style={{ fontSize: 20, margin: '0 0 4px', color: T.ink }}>Supply Chain & Finance</h1>
      <p style={{ fontSize: 12.5, color: T.text3, margin: '0 0 12px' }}>
        Calculs et propositions seulement : aucun achat, paiement, virement ni déclaration n’est exécuté par le moteur.
      </p>
      <nav style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {ONGLETS.map(([k, l]) => (
          <button key={k} onClick={() => setOnglet(k)} style={k === onglet ? boutonPlein : bouton}>{l}</button>
        ))}
      </nav>
      {message && <div style={{ background: '#EEF4EC', border: `1px solid ${T.border}`, padding: 8, borderRadius: 8, marginBottom: 10, fontSize: 13 }}>{message}</div>}
      {erreur && <Carte titre="Moteur indisponible"><p style={{ fontSize: 13 }}>{erreur}</p>
        <p style={{ fontSize: 12, color: T.text3 }}>Migrations 300–309 non appliquées, ou schéma « supply » non exposé dans l’API Supabase.</p></Carte>}
      {d && onglet === 'synthese' && <Synthese d={d} />}
      {d && onglet === 'anomalies' && <Anomalies d={d} recharger={charger} dire={dire} />}
      {d && onglet === 'stock' && <Stock d={d} />}
      {onglet === 'rentabilite' && <Rentabilite dire={dire} />}
      {onglet === 'achats' && <Achats dire={dire} />}
      {onglet === 'transport' && <Transport dire={dire} />}
      {onglet === 'banque' && <Banque dire={dire} />}
      {onglet === 'opportunites' && <Opportunites dire={dire} />}
      {onglet === 'depenses' && <Depenses dire={dire} />}
      {onglet === 'outils' && <Outils />}
      {onglet === 'questions' && <Questions />}
      {onglet === 'assistant' && <Assistant dire={dire} />}
      {d && onglet === 'taches' && <Taches d={d} recharger={charger} />}
      {d && onglet === 'reglages' && <Reglages d={d} recharger={charger} dire={dire} />}
    </div>
  );
}

/* ─── Synthèse ───────────────────────────────────────────────── */
function Synthese({ d }: { d: any }) {
  const tr = d.tresorerie;
  const bloc = d.rapport?.bloc;
  const faits: any[] = d.faits || [];
  return (
    <>
      <Carte titre={`Trésorerie au ${jour(tr?.au)}`} droite={tr && <Badge tone={FIAB[tr.fiabilite] || 'gray'}>fiabilité {tr.fiabilite}</Badge>}>
        {!tr ? <p style={{ fontSize: 13 }}>Pas encore calculée : lancer la tâche « supply.tresorerie ».</p> : (
          <>
            <div style={{ fontSize: 22, fontWeight: 700 }}>{eurMinor(tr.disponible_minor)}</div>
            <div style={{ fontSize: 12, color: T.text3, marginBottom: 8 }}>
              Disponible prudent {tr.statut === 'manquant' ? `— partiel connu : ${eurMinor(tr.partiel_minor)} ; manque : ${(tr.manquants || []).join(', ')}` : ''}
            </div>
            <table style={table}><tbody>
              {(tr.composantes || []).map((c: any, i: number) => (
                <tr key={i}><td style={td}>{c.signe < 0 ? '−' : '+'} {c.libelle}</td><td style={td}>{eurMinor(c.minor)}</td>
                  <td style={td}><Badge tone={FIAB[c.fiabilite] || 'gray'}>{c.statut} · {c.fiabilite}</Badge></td><td style={{ ...td, color: T.text3 }}>{c.source}{c.ref ? ` (${c.ref})` : ''}</td></tr>
              ))}
            </tbody></table>
            {(tr.projection || []).length > 0 && (
              <table style={{ ...table, marginTop: 10 }}>
                <thead><tr><th style={th}>Horizon</th><th style={th}>Certain</th><th style={th}>Certain + probable</th><th style={th}>Point bas (certain)</th><th style={th}>Point bas (avec probable)</th><th style={th}>Pipeline (hors calcul)</th></tr></thead>
                <tbody>{tr.projection.map((p: any) => (
                  <tr key={p.horizon}><td style={td}>{p.horizon} j</td><td style={td}>{eurMinor(p.soldeCertainMinor)}</td><td style={td}>{eurMinor(p.soldeProbableMinor)}</td>
                    <td style={td}>{p.creuxCertainMinor === undefined ? '—' : `${eurMinor(p.creuxCertainMinor)} le ${jour(p.creuxCertainLe)}`}</td>
                    <td style={td}>{eurMinor(p.creuxMinor)} le {jour(p.creuxLe)}</td><td style={td}>{eurMinor(p.pipelineMinor)}</td></tr>
                ))}</tbody>
              </table>
            )}
            {tr.projection?.[0]?.base_ventes && (
              <p style={{ fontSize: 12, color: T.text3, margin: '6px 0 0' }}>
                Ventes prévues : moyenne {tr.projection[0].base_ventes === '90j' ? 'sur 90 jours' : 'sur 28 jours'} (la plus basse des deux).
                {(tr.projection[0].limites || []).length ? ` Non compté : ${tr.projection[0].limites.join(' ; ')}.` : ''}
              </p>
            )}
          </>
        )}
      </Carte>
      {bloc && (
        <Carte titre={`Bloc du rapport du matin — ${jour(bloc.jour)}`}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 8, fontSize: 13 }}>
            <div>CA veille<br /><b>{eurMinor(bloc.caVeilleMinor)}</b></div>
            <div>CA du mois<br /><b>{eurMinor(bloc.caMoisMinor)}</b></div>
            <div>Provision URSSAF<br /><b>{eurMinor(bloc.provisionUrssafMinor)}</b></div>
            <div>Budget d’achat<br /><b>{eurMinor(bloc.budgetAchatMinor)}</b></div>
            <div>Ruptures imminentes<br /><b>{bloc.rupturesImminentes == null ? 'manquant' : bloc.rupturesImminentes}</b></div>
            <div>Stocks dormants (60 j)<br /><b>{bloc.stocksDormants == null ? 'manquant' : bloc.stocksDormants}</b></div>
            <div>Anomalies hautes / moyennes<br /><b>{bloc.anomaliesOuvertes?.haute} / {bloc.anomaliesOuvertes?.moyenne}</b></div>
            {'capitalStockMinor' in bloc && <>
              <div>Capital en stock<br /><b>{eurMinor(bloc.capitalStockMinor)}</b> <Badge tone="amber">estimé</Badge></div>
              <div>Stock dormant<br /><b>{eurMinor(bloc.stockDormantMinor)}</b> <Badge tone="amber">estimé</Badge></div>
              <div>Solde bancaire importé<br /><b>{eurMinor(bloc.soldeBanqueMinor)}</b></div>
              <div>Résultat Odoo<br /><b>{eurMinor(bloc.resultatOdooMinor)}</b></div>
              <div>Commandes au coût connu<br /><b>{bloc.couvertureContributionPct === null ? 'manquant' : `${Number(bloc.couvertureContributionPct).toLocaleString('fr-FR')} %`}</b></div>
              <div>Port entrant réel<br /><b>{bloc.tauxPortEntrantPct === null ? 'manquant' : `${Number(bloc.tauxPortEntrantPct).toLocaleString('fr-FR')} %`}</b></div>
            </>}
          </div>
          {bloc.manquants?.length > 0 && <p style={{ fontSize: 12, color: T.text3 }}>Manquants : {bloc.manquants.join(', ')}</p>}
          {bloc.perimes?.length > 0 && <p style={{ fontSize: 12, color: T.text3, margin: '0 0 6px' }}>Périmés (dernier calcul de plus de 36 h, tâche à vérifier) : {bloc.perimes.join(', ')}</p>}
          {bloc.estimes?.length > 0 && <p style={{ fontSize: 12, color: T.text3, margin: 0 }}>Estimations (pas de la comptabilité) : {bloc.estimes.join(', ')}</p>}
        </Carte>
      )}
      <Carte titre={`Faits (${faits.length})`}>
        <div style={{ overflowX: 'auto' }}><table style={table}>
          <thead><tr><th style={th}>Clé</th><th style={th}>Valeur</th><th style={th}>Statut</th><th style={th}>Source</th><th style={th}>Période</th><th style={th}>Mis à jour</th></tr></thead>
          <tbody>{faits.map(f => (
            <tr key={f.id}><td style={td}>{f.cle}</td>
              <td style={td}>{f.montant_minor !== null ? eurMinor(f.montant_minor) : f.quantite !== null ? Number(f.quantite).toLocaleString('fr-FR') : 'manquant'}</td>
              <td style={td}><Badge tone={FIAB[f.fiabilite] || 'gray'}>{f.statut} · {f.fiabilite}</Badge></td>
              <td style={{ ...td, color: T.text3 }}>{f.source}</td><td style={td}>{f.periode_debut ? jour(f.periode_debut) + ' → ' : ''}{jour(f.periode_fin)}</td><td style={td}>{jour(f.maj_le)}</td></tr>
          ))}</tbody>
        </table></div>
      </Carte>
    </>
  );
}

/* ─── Anomalies ──────────────────────────────────────────────── */
function Anomalies({ d, recharger, dire }: { d: any; recharger: () => void; dire: (m: string) => void }) {
  async function qualifier(id: number, etat: string) {
    const explication = etat === 'expliquee' ? window.prompt('Explication (sans donnée personnelle) :') : null;
    if (etat === 'expliquee' && !explication) return;
    try { await appel('/api/supply/anomalies', { method: 'POST', body: JSON.stringify({ id, etat, explication }) }); dire('Anomalie mise à jour'); recharger(); }
    catch (e: any) { dire(e.message); }
  }
  const liste: any[] = d.anomalies || [];
  return (
    <Carte titre={`Anomalies ouvertes ou expliquées (${liste.length})`}>
      <p style={{ fontSize: 12, color: T.text3, marginTop: 0 }}>Le moteur ne corrige jamais une source. « Corrigée » signifie que vous l’avez corrigée vous-même.</p>
      <div style={{ overflowX: 'auto' }}><table style={table}>
        <thead><tr><th style={th}>Gravité</th><th style={th}>Objet</th><th style={th}>Montant</th><th style={th}>Vue</th><th style={th}>État</th><th style={th}></th></tr></thead>
        <tbody>{liste.map(a => (
          <tr key={a.id}>
            <td style={td}><Badge tone={GRAV[a.gravite] || 'gray'}>{a.gravite}</Badge></td>
            <td style={td}>{a.objet}<details><summary style={{ fontSize: 11, color: T.text3, cursor: 'pointer' }}>preuve</summary>
              <pre style={{ fontSize: 11, whiteSpace: 'pre-wrap', margin: 0 }}>{JSON.stringify(a.preuve, null, 1)}</pre></details>
              {a.explication && <div style={{ fontSize: 11.5, color: T.text2 }}>Explication : {a.explication}</div>}</td>
            <td style={td}>{a.montant_minor === null ? '—' : eurMinor(a.montant_minor)}</td>
            <td style={td}>{jour(a.vue_premiere)} → {jour(a.vue_derniere)}</td>
            <td style={td}>{a.etat}</td>
            <td style={{ ...td, whiteSpace: 'nowrap' }}>
              <button style={bouton} onClick={() => qualifier(a.id, 'expliquee')}>Expliquer</button>{' '}
              <button style={bouton} onClick={() => qualifier(a.id, 'corrigee_titulaire')}>Corrigée</button>{' '}
              <button style={bouton} onClick={() => qualifier(a.id, 'ignoree')}>Ignorer</button>
            </td>
          </tr>
        ))}</tbody>
      </table></div>
    </Carte>
  );
}

/* ─── Stock & demande ────────────────────────────────────────── */
function Stock({ d }: { d: any }) {
  const ds = d.disponibilite || {};
  return (
    <>
      <StockEuros faits={d.faits || []} />
      <Carte titre="Disponibilité (journal de publication + stock rejoué)">
        <p style={{ fontSize: 13, margin: 0 }}>
          Produits suivis : {ds.produits ?? 0}. État actuel : {Object.entries(ds.etatsActuels || {}).map(([k, v]) => `${k} ${v}`).join(' · ') || '—'}.
        </p>
        <p style={{ fontSize: 13 }}>Jours-produits sur 90 jours : {Object.entries(ds.jours90 || {}).map(([k, v]) => `${k} ${v}`).join(' · ')}.</p>
        <p style={{ fontSize: 12, color: T.text3 }}>« unknown » : du stock, aucune vente, et une publication encore inconnue (avant la mise en place du journal).</p>
      </Carte>
      <Carte titre="Demande à 30 jours (scénarios sur la prévision PIE)">
        <div style={{ overflowX: 'auto' }}><table style={table}>
          <thead><tr><th style={th}>Produit</th><th style={th}>Prudent</th><th style={th}>Central</th><th style={th}>Optimiste</th><th style={th}>Confiance</th><th style={th}>Censurée</th></tr></thead>
          <tbody>{(d.scenarios || []).map((s: any) => (
            <tr key={s.product_id}><td style={td}>{s.nom}</td><td style={td}>{s.prudent}</td><td style={td}><b>{s.central}</b></td><td style={td}>{s.optimiste}</td>
              <td style={td}><Badge tone={s.confiance === 'haute' ? 'green' : s.confiance === 'moyenne' ? 'amber' : 'red'}>{s.confiance}</Badge></td>
              <td style={td}>{s.censure ? 'oui (plancher)' : 'non'}</td></tr>
          ))}</tbody>
        </table></div>
      </Carte>
    </>
  );
}

/* ─── Achats ─────────────────────────────────────────────────── */
function Achats({ dire }: { dire: (m: string) => void }) {
  const [liste, setListe] = useState<any[]>([]);
  const [budget, setBudget] = useState('');
  const [calcul, setCalcul] = useState<any>(null);
  const [occupe, setOccupe] = useState(false);
  async function charger() { try { setListe((await appel('/api/supply/achats')).propositions || []); } catch (e: any) { dire(e.message); } }
  useEffect(() => { charger(); }, []);
  async function proposer() {
    setOccupe(true);
    try {
      const r = await appel('/api/supply/achats', { method: 'POST', body: JSON.stringify(budget ? { budget_eur: Number(budget.replace(',', '.')) } : {}) });
      setCalcul(r); charger();
    } catch (e: any) { dire(e.message); } finally { setOccupe(false); }
  }
  async function decider(id: number, statut: string) {
    if (!window.confirm(`Passer la proposition ${id} en « ${statut} » ?`)) return;
    try { await appel(`/api/supply/achats/${id}`, { method: 'POST', body: JSON.stringify({ statut }) }); charger(); } catch (e: any) { dire(e.message); }
  }
  const suivants: Record<string, string[]> = {
    proposee: ['validee_titulaire', 'abandonnee'], attendre: ['validee_titulaire', 'abandonnee'], budget_inconnu: ['abandonnee'],
    validee_titulaire: ['envoyee_assistant', 'commandee_manuellement', 'abandonnee'], envoyee_assistant: ['commandee_manuellement', 'abandonnee'],
  };
  return (
    <>
      <Carte titre="Calculer une proposition d’achat">
        <p style={{ fontSize: 12.5, color: T.text3, marginTop: 0 }}>Budget vide = budget calculé par la trésorerie (S07). Répartition 65 / 25 / 10 (réassort, croissance, tests). Le moteur ne commande rien.</p>
        <input style={champ} placeholder="Budget en € (facultatif)" value={budget} onChange={e => setBudget(e.target.value)} />{' '}
        <button style={boutonPlein} disabled={occupe} onClick={proposer}>{occupe ? 'Calcul…' : 'Proposer'}</button>
        {calcul && (
          <div style={{ marginTop: 10, fontSize: 13 }}>
            <b>{calcul.statut}</b> — dépense {eur(calcul.depense)} sur {eur(calcul.budget)} {calcul.motif ? `(${calcul.motif})` : ''}
            <table style={{ ...table, marginTop: 6 }}><thead><tr><th style={th}>Produit</th><th style={th}>Enveloppe</th><th style={th}>Qté</th><th style={th}>Coût</th><th style={th}>Marge attendue</th></tr></thead>
              <tbody>{(calcul.choix || []).map((c: any) => (
                <tr key={c.id}><td style={td}>{c.nom}</td><td style={td}>{c.enveloppe}</td><td style={td}>{c.quantite}</td><td style={td}>{eur(c.cout)}</td><td style={td}>{eur(c.margeAttendue)}</td></tr>
              ))}</tbody></table>
          </div>
        )}
      </Carte>
      <Carte titre="Propositions récentes">
        <table style={table}><thead><tr><th style={th}>N°</th><th style={th}>Du</th><th style={th}>Statut</th><th style={th}>Dépense / budget</th><th style={th}>Lignes</th><th style={th}>Décision</th></tr></thead>
          <tbody>{liste.map(p => (
            <tr key={p.id}><td style={td}>{p.id}</td><td style={td}>{jour(p.calcule_le)}</td><td style={td}>{p.statut}</td>
              <td style={td}>{eurMinor(p.depense_minor)} / {eurMinor(p.budget_minor)}</td><td style={td}>{(p.lignes || []).length}</td>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>{(suivants[p.statut] || []).map(s => <button key={s} style={{ ...bouton, marginRight: 4 }} onClick={() => decider(p.id, s)}>{s}</button>)}</td></tr>
          ))}</tbody></table>
      </Carte>
      <PrixFournisseurs dire={dire} />
    </>
  );
}

/* ─── Prix fournisseurs (S04) ────────────────────────────────── */
function PrixFournisseurs({ dire }: { dire: (m: string) => void }) {
  const [p, setP] = useState<any>(null);
  useEffect(() => { appel('/api/supply/prix').then(setP).catch((e: any) => dire(e.message)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const pct = (v: number | null) => v === null ? '—' : `${v > 0 ? '+' : ''}${Math.round(v * 100)} %`;
  return (
    <Carte titre="Prix en Suède (tickets validés et relevés de l’assistant)" droite={p && <span style={{ fontSize: 12, color: T.text3 }}>{p.releves} relevés</span>}>
      {!p?.produits?.length ? <p style={{ fontSize: 13, margin: 0 }}>Aucun relevé : lancer la tâche « supply.prix_fournisseurs ».</p> : (
        <table style={table}><thead><tr><th style={th}>Produit</th><th style={th}>Dernier prix</th><th style={th}>Magasin</th><th style={th}>Moins cher</th><th style={th}>Variation</th><th style={th}>Relevés</th></tr></thead>
          <tbody>{p.produits.slice(0, 100).map((x: any) => (
            <tr key={x.productId}><td style={td}>{x.nom ?? x.productId}</td><td style={td}>{x.dernierPrixSek} kr</td><td style={td}>{x.dernierMagasin}</td>
              <td style={td}>{x.meilleurPrixSek} kr · {x.meilleurMagasin}</td>
              <td style={td}>{x.variation !== null && x.variation >= 0.1 ? <Badge tone="amber">{pct(x.variation)}</Badge> : pct(x.variation)}</td><td style={td}>{x.releves}</td></tr>
          ))}</tbody></table>
      )}
    </Carte>
  );
}

/* ─── Dépenses (S11) ─────────────────────────────────────────── */
function Depenses({ dire }: { dire: (m: string) => void }) {
  const [d, setD] = useState<any>(null);
  const aujourdhui = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ fournisseur: '', categorie: 'abonnement_logiciel', le: aujourdhui, eur: '', paye_par: 'entreprise', ref: '', justificatif_ref: '' });
  async function charger() { try { setD(await appel('/api/supply/depenses')); } catch (e: any) { dire(e.message); } }
  useEffect(() => { charger(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  async function ajouter() {
    try {
      const r = await appel('/api/supply/depenses', { method: 'POST', body: JSON.stringify(f) });
      dire(`Dépense enregistrée (${r.ref}).`);
      setF({ ...f, fournisseur: '', eur: '', ref: '', justificatif_ref: '' });
      charger();
    } catch (e: any) { dire(e.message); }
  }
  const maj = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <>
      <Carte titre="Saisir une dépense">
        <p style={{ fontSize: 12.5, color: T.text3, marginTop: 0 }}>Y compris ce qui est payé à titre personnel pour l’activité (« personnel »). Analyse seulement : rien n’est payé ni résilié.</p>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <input style={champ} placeholder="Fournisseur" value={f.fournisseur} onChange={maj('fournisseur')} />
          <select style={champ} value={f.categorie} onChange={maj('categorie')}>{(d?.categories || ['abonnement_logiciel']).map((c: string) => <option key={c} value={c}>{c}</option>)}</select>
          <input style={champ} type="date" value={f.le} max={aujourdhui} onChange={maj('le')} />
          <input style={{ ...champ, width: 110 }} inputMode="decimal" placeholder="Montant €" value={f.eur} onChange={maj('eur')} />
          <select style={champ} value={f.paye_par} onChange={maj('paye_par')}><option value="entreprise">entreprise</option><option value="personnel">personnel</option></select>
          <input style={champ} placeholder="Référence (facultatif)" value={f.ref} onChange={maj('ref')} />
          <input style={champ} placeholder="Justificatif (facultatif)" value={f.justificatif_ref} onChange={maj('justificatif_ref')} />
          <button style={boutonPlein} onClick={ajouter}>Enregistrer</button>
        </div>
      </Carte>
      {d && (
        <>
          <Carte titre="Totaux">
            <p style={{ fontSize: 13, margin: 0 }}>
              Mois en cours : {eurMinor(d.mois_en_cours.totalMinor)} (dont personnel {eurMinor(d.mois_en_cours.personnelMinor)}) · 12 mois : {eurMinor(d.douze_mois.totalMinor)} (dont personnel {eurMinor(d.douze_mois.personnelMinor)})
            </p>
          </Carte>
          <Carte titre={`Abonnements détectés (${d.abonnements.length})`}>
            {!d.abonnements.length ? <p style={{ fontSize: 13, margin: 0 }}>Il faut au moins deux échéances du même fournisseur.</p> : (
              <table style={table}><thead><tr><th style={th}>Fournisseur</th><th style={th}>Périodicité</th><th style={th}>Coût mensuel</th><th style={th}>Dernière</th><th style={th}>Payé par</th></tr></thead>
                <tbody>{d.abonnements.map((a: any) => (
                  <tr key={a.fournisseur}><td style={td}>{a.fournisseur}</td><td style={td}>{a.periodicite}</td><td style={td}>{eurMinor(a.coutMensuelMinor)}</td><td style={td}>{jour(a.derniereDate)}</td><td style={td}>{a.payePar}</td></tr>
                ))}</tbody></table>
            )}
          </Carte>
          {[...d.hausses, ...d.inhabituelles].length > 0 && (
            <Carte titre="À regarder">
              {[...d.hausses, ...d.inhabituelles].map((a: any) => <div key={a.cle} style={{ fontSize: 13, padding: '4px 0' }}><Badge tone={GRAV[a.gravite] || 'gray'}>{a.gravite}</Badge> {a.objet} · {eurMinor(a.montantMinor)}</div>)}
            </Carte>
          )}
          <Carte titre={`Dernières dépenses (${d.total_lignes})`}>
            <table style={table}><thead><tr><th style={th}>Date</th><th style={th}>Fournisseur</th><th style={th}>Catégorie</th><th style={th}>Montant</th><th style={th}>Payé par</th><th style={th}>Réf.</th></tr></thead>
              <tbody>{d.liste.map((l: any) => (
                <tr key={l.ref}><td style={td}>{jour(l.le)}</td><td style={td}>{l.fournisseur}</td><td style={td}>{l.categorie}</td><td style={td}>{eurMinor(l.montant_minor)}</td><td style={td}>{l.paye_par}</td><td style={td}>{l.ref}</td></tr>
              ))}</tbody></table>
          </Carte>
        </>
      )}
    </>
  );
}

/* ─── Opportunités de la Market Intelligence (contrat v1) ────── */
// Types sans historique de ventes ici : un volume à 0 veut dire « inconnu », jamais « aucune demande ».
const SANS_VOLUME = new Set(['saison', 'ecart_concurrence', 'nouveaute_suede', 'rupture_concurrents']);
function Opportunites({ dire }: { dire: (m: string) => void }) {
  const [d, setD] = useState<any>(null);
  async function charger() { try { setD(await appel('/api/supply/opportunites')); } catch (e: any) { dire(e.message); } }
  useEffect(() => { charger(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  async function decider(id: string, decision: string) {
    let motif: string | null = null;
    if (decision === 'ecartee') {
      motif = window.prompt('Motif : marge, tresorerie, fournisseur_indisponible, dluo, transport, demande_insuffisante, autre', 'demande_insuffisante');
      if (!motif) return;
    }
    try { await appel('/api/supply/opportunites', { method: 'POST', body: JSON.stringify({ opportunite_id: id, decision, motif_code: motif }) }); charger(); } catch (e: any) { dire(e.message); }
  }
  const val = (v: any, suffixe = '') => v === null || v === undefined ? 'manquant' : `${v}${suffixe}`;
  if (!d) return null;
  return (
    <Carte titre="Opportunités d’approvisionnement (MIE)">
      {d.note && <p style={{ fontSize: 13, marginTop: 0 }}>{d.note}. La liste se remplira dès sa livraison.</p>}
      {!d.opportunites.length ? <p style={{ fontSize: 13, margin: 0 }}>Aucune opportunité ouverte.</p> : (
        <table style={table}><thead><tr><th style={th}>Sujet</th><th style={th}>Type</th><th style={th}>Demande</th><th style={th}>Volume 90 j</th><th style={th}>Marge estimée</th><th style={th}>Stock avant</th><th style={th}>Décision</th></tr></thead>
          <tbody>{d.opportunites.map((o: any) => (
            <tr key={o.opportunite_id}>
              <td style={td}>{o.sujet}{o.action_recommandee ? <div style={{ fontSize: 11.5, color: T.text3 }}>{o.action_recommandee}</div> : null}</td>
              <td style={td}>{o.type}</td><td style={td}>{val(o.demande_niveau)}</td>
              <td style={td}>{SANS_VOLUME.has(o.type) && !Number(o.volume_unites_90j) ? 'manquant' : val(o.volume_unites_90j)}</td>
              <td style={td}>{o.marge_unitaire_estimee_eur === null ? 'manquant' : eur(o.marge_unitaire_estimee_eur)}</td>
              <td style={td}>{o.date_limite_stock ? jour(o.date_limite_stock) : '—'}</td>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>
                {o.decision ? <Badge tone="blue">{o.decision.decision}{o.decision.motif_code ? ` · ${o.decision.motif_code}` : ''}</Badge> : null}{' '}
                {['a_etudier', 'retenue', 'ecartee'].map(x => <button key={x} style={{ ...bouton, marginRight: 4 }} onClick={() => decider(o.opportunite_id, x)}>{x}</button>)}
              </td>
            </tr>
          ))}</tbody></table>
      )}
    </Carte>
  );
}

/* ─── Outils : tournée et simulation ─────────────────────────── */
const LIBELLES_SIMULATION: Record<string, string> = {
  tauxAchat: 'Coût des marchandises ÷ CA, hors port',
  tauxFraisPaiement: 'Frais de paiement ÷ CA',
  tauxExpedition: 'Expédition client nette ÷ CA',
  tauxEmballage: 'Emballage ÷ CA',
  chargesFixesMensuelles: 'Charges fixes par mois (€)',
  panierMoyen: 'Panier moyen (€)',
  valeurTournee: 'Marchandises par tournée (€)',
  minutesPreparationCommande: 'Préparation par commande (min)',
  tauxPortEntrant: 'Port Suède → France ÷ marchandises (facultatif)',
  coutFixeTourneeEur: 'Coût fixe par tournée (€, facultatif)',
};

function Outils() {
  const [valeur, setValeur] = useState('750');
  const [kg, setKg] = useState('');
  const [tournee, setTournee] = useState<any>(null);
  const [h, setH] = useState<Record<string, string>>({
    tauxAchat: '0.52', tauxFraisPaiement: '0.0257', tauxExpedition: '0.05', tauxEmballage: '0.02',
    chargesFixesMensuelles: '150', panierMoyen: '35', valeurTournee: '750', minutesPreparationCommande: '6',
    tauxPortEntrant: '0.149', coutFixeTourneeEur: '91.67',
  });
  const [sim, setSim] = useState<any>(null);
  const [err, setErr] = useState('');
  async function calculerTournee() {
    setErr('');
    try { setTournee(await appel('/api/supply/outils', { method: 'POST', body: JSON.stringify({ outil: 'tournee', valeur_eur: Number(valeur), kg: kg ? Number(kg.replace(',', '.')) : null }) })); }
    catch (e: any) { setErr(e.message); }
  }
  async function simuler() {
    setErr('');
    try { setSim(await appel('/api/supply/outils', { method: 'POST', body: JSON.stringify({ outil: 'simulation', hypotheses: Object.fromEntries(Object.entries(h).map(([k, v]) => [k, String(v).trim() === '' ? null : Number(String(v).replace(',', '.'))])) }) })); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <>
      {err && <p style={{ color: T.orange, fontSize: 13 }}>{err}</p>}
      <Carte titre="Coût d’une tournée Suède → France (S05)">
        <input style={champ} value={valeur} onChange={e => setValeur(e.target.value)} /> € de marchandises{' '}
        <input style={champ} placeholder="poids pesé en kg (facultatif)" value={kg} onChange={e => setKg(e.target.value)} />{' '}
        <button style={boutonPlein} onClick={calculerTournee}>Calculer</button>
        {tournee && (
          <div style={{ fontSize: 13, marginTop: 8 }}>
            Poids {tournee.cout.kg} kg ({tournee.poids_statut}) · {tournee.cout.colis} colis · kilométrage {eur(tournee.cout.kilometrageEur)} · rémunération {eur(tournee.cout.remunerationEur)} ·
            colis {eur(tournee.cout.colisEur)} · emballage {eur(tournee.cout.emballageEur)} → <b>{eur(tournee.cout.totalEur)}</b> ({(tournee.cout.tauxLogistique * 100).toFixed(1)} %)
            <br />Palette : {tournee.cout.palette === 'manquant' ? 'manquant (aucun devis palette)' : JSON.stringify(tournee.cout.palette)}
            <br />Grille : minimum à 30 % = {eur(tournee.grille.minimumEur)} · optimum = {eur(tournee.grille.optimumEur)}
          </div>
        )}
      </Carte>
      <Carte titre="Simulation par niveau de chiffre d’affaires (S12)">
        <p style={{ fontSize: 12, color: T.text3, marginTop: 0 }}>
          Les valeurs préremplies sont des hypothèses, à remplacer par vos chiffres. Mesurés : frais Stripe 2,57 % ; port entrant 14,9 % (tournée du 11/11).
          Le coût d’achat s’entend <b>hors port</b> : le port est compté à part. 0,52 correspond à 0,60 (coût du catalogue, port compris) divisé par 1,149.
          Le coût fixe par tournée vaut 91,67 € en facture F-skatt, la formule la plus chère (85,09 € en salariée, 76,39 € avec un accord de cotisations ; voir le comparatif de l’acheteuse).
          Un champ facultatif laissé vide devient un poste « non modélisé ».
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 6 }}>
          {Object.keys(h).map(k => <label key={k} style={{ fontSize: 12 }}>{LIBELLES_SIMULATION[k] || k}<br /><input style={{ ...champ, width: '100%' }} value={h[k]} onChange={e => setH({ ...h, [k]: e.target.value })} /></label>)}
        </div>
        <button style={{ ...boutonPlein, marginTop: 8 }} onClick={simuler}>Simuler</button>
        {sim && (
          <div style={{ overflowX: 'auto' }}><table style={{ ...table, marginTop: 8 }}>
            <thead><tr><th style={th}>CA / mois</th><th style={th}>Commandes</th><th style={th}>Tournées</th><th style={th}>Logistique entrante</th><th style={th}>URSSAF</th><th style={th}>Marge contributive</th><th style={th}>Résultat</th><th style={th}>Alertes</th></tr></thead>
            <tbody>{sim.resultats.map((r: any) => (
              <tr key={r.caMensuel}><td style={td}>{eur(r.caMensuel)}</td><td style={td}>{r.commandesMois}</td><td style={td}>{r.tourneesMois}</td>
                <td style={td}>{r.logistiqueEntranteMois == null ? 'non modélisée' : eur(r.logistiqueEntranteMois)}</td><td style={td}>{eur(r.urssafMois)}</td>
                <td style={td}>{eur(r.margeContributiveMois)}</td><td style={td}><b>{eur(r.resultatMois)}</b></td>
                <td style={td}>{r.alertes.map((a: any) => <div key={a.code + a.regle} style={{ fontSize: 11.5 }}>{a.message}</div>)}</td></tr>
            ))}</tbody>
          </table></div>
        )}
        {sim?.resultats?.[0]?.nonModelise?.length > 0 && <p style={{ fontSize: 12, color: T.text3, margin: '6px 0 0' }}>Non compté : {sim.resultats[0].nonModelise.join(' ; ')}.</p>}
      </Carte>
      <Acheteur />
    </>
  );
}

/* ─── Questions de direction ─────────────────────────────────── */
function Questions() {
  const [q, setQ] = useState('');
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState('');
  async function demander() {
    setErr('');
    try { setR(await appel('/api/supply/question', { method: 'POST', body: JSON.stringify({ question: q }) })); } catch (e: any) { setErr(e.message); }
  }
  return (
    <Carte titre="Poser une question">
      <p style={{ fontSize: 12, color: T.text3, marginTop: 0 }}>Réponse calculée à partir des faits. Si l’IA est active, elle la reformule seulement : une reformulation qui ajoute un chiffre, perd un montant ou efface une réserve est écartée. Exemples : « Combien dois-je provisionner pour l’URSSAF ? », « Combien puis-je investir cette semaine ? ».</p>
      <input style={{ ...champ, width: '100%' }} value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => e.key === 'Enter' && demander()} />
      <button style={{ ...boutonPlein, marginTop: 6 }} onClick={demander}>Demander</button>
      {err && <p style={{ color: T.orange }}>{err}</p>}
      {r && <pre style={{ whiteSpace: 'pre-wrap', fontSize: 13, background: T.surfaceAlt, padding: 10, borderRadius: 8 }}>{r.texte}</pre>}
      {r && <p style={{ fontSize: 12, color: T.text3, margin: '4px 0 0' }}>{r.ia ? 'Reformulée par l’IA à partir du texte calculé (mêmes chiffres, contrôlés).' : 'Texte calculé, sans IA.'}</p>}
      {r?.ia && r.texte_calcule && (
        <details style={{ fontSize: 12, marginTop: 4 }}>
          <summary style={{ cursor: 'pointer', color: T.text3 }}>Voir le texte calculé</summary>
          <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, background: T.surfaceAlt, padding: 10, borderRadius: 8 }}>{r.texte_calcule}</pre>
        </details>
      )}
    </Carte>
  );
}

/* ─── Assistant d'achat : jetons ─────────────────────────────── */
function Assistant({ dire }: { dire: (m: string) => void }) {
  const [etat, setEtat] = useState<any>(null);
  const [f, setF] = useState({ acheteur_id: 'acheteuse-se', prenom: '', langue: 'sv', appareil: 'telephone-1', jours: '7' });
  const [lien, setLien] = useState('');
  async function charger() { try { setEtat(await appel('/api/supply/inkop/jetons')); } catch (e: any) { dire(e.message); } }
  useEffect(() => { charger(); }, []);
  async function emettre() {
    try { const r = await appel('/api/supply/inkop/jetons', { method: 'POST', body: JSON.stringify({ ...f, jours: Number(f.jours) }) }); setLien(window.location.origin + r.lien); charger(); }
    catch (e: any) { dire(e.message); }
  }
  async function revoquer(e: string) {
    if (!window.confirm('Révoquer ce jeton ? Le téléphone perdra l’accès.')) return;
    try { await appel('/api/supply/inkop/jetons?empreinte=' + e, { method: 'DELETE' }); charger(); } catch (x: any) { dire(x.message); }
  }
  async function toutRevoquer(acheteur: string, desactiver: boolean) {
    if (!window.confirm(desactiver ? `Révoquer tous les jetons de ${acheteur} et désactiver cet accès ?` : `Révoquer tous les jetons de ${acheteur} ?`)) return;
    try {
      const r = await appel(`/api/supply/inkop/jetons?acheteur=${encodeURIComponent(acheteur)}${desactiver ? '&desactiver=1' : ''}`, { method: 'DELETE' });
      dire(`${r.revoques} jeton(s) révoqué(s)${r.desactive ? ', accès désactivé' : ''}.`); charger();
    } catch (x: any) { dire(x.message); }
  }
  const acheteurs = Array.from(new Set<string>((etat?.jetons || []).map((j: any) => j.acheteur_id)));
  return (
    <>
      <Carte titre="Accès de la personne qui achète en Suède">
        {etat && !etat.configure && <p style={{ fontSize: 13, color: T.orange }}>Non configuré : variable SUPPLY_INKOP_SECRET absente côté serveur.</p>}
        <p style={{ fontSize: 12, color: T.text3, marginTop: 0 }}>Jeton de 7 jours par défaut (une tournée), 30 jours au plus, limité à la liste d’achat et aux saisies. Il n’est montré qu’une fois. Plafond : 2 000 saisies et 60 tickets par 24 heures.</p>
        {(['acheteur_id', 'prenom', 'appareil'] as const).map(k => <input key={k} style={{ ...champ, marginRight: 6 }} placeholder={k} value={(f as any)[k]} onChange={e => setF({ ...f, [k]: e.target.value })} />)}
        <select style={champ} value={f.langue} onChange={e => setF({ ...f, langue: e.target.value })}><option value="sv">sv</option><option value="fr">fr</option><option value="en">en</option></select>{' '}
        <select style={champ} value={f.jours} onChange={e => setF({ ...f, jours: e.target.value })} aria-label="Durée du jeton">
          {['3', '7', '14', '30'].map(j => <option key={j} value={j}>{j} jours</option>)}</select>{' '}
        <button style={boutonPlein} onClick={emettre}>Émettre un jeton</button>
        {lien && <p style={{ fontSize: 12.5, wordBreak: 'break-all' }}>Lien à ouvrir sur le téléphone (une seule fois) : <b>{lien}</b></p>}
      </Carte>
      <Carte titre="Jetons émis">
        <table style={table}><thead><tr><th style={th}>Empreinte</th><th style={th}>Acheteur</th><th style={th}>Appareil</th><th style={th}>Expire</th><th style={th}>Révoqué</th><th style={th}></th></tr></thead>
          <tbody>{(etat?.jetons || []).map((j: any) => (
            <tr key={j.empreinte_complete}><td style={td}>{j.empreinte}</td><td style={td}>{j.acheteurs?.prenom || j.acheteur_id}</td><td style={td}>{j.appareil}</td>
              <td style={td}>{jour(j.expire_le)}</td><td style={td}>{j.revoque_le ? jour(j.revoque_le) : '—'}</td>
              <td style={td}>{!j.revoque_le && <button style={bouton} onClick={() => revoquer(j.empreinte_complete)}>Révoquer</button>}</td></tr>
          ))}</tbody></table>
        {acheteurs.length > 0 && <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {acheteurs.map(a => <span key={a} style={{ display: 'inline-flex', gap: 6 }}>
            <button style={bouton} onClick={() => toutRevoquer(a, false)}>Tout révoquer · {a}</button>
            <button style={bouton} onClick={() => toutRevoquer(a, true)}>Révoquer et désactiver · {a}</button></span>)}
        </div>}
      </Carte>
    </>
  );
}

/* ─── Tâches ─────────────────────────────────────────────────── */
function Taches({ d, recharger }: { d: any; recharger: () => void }) {
  const [res, setRes] = useState<Record<string, any>>({});
  async function lancer(code: string, simulation: boolean) {
    setRes(r => ({ ...r, [code]: { statut: '…' } }));
    try { const x = await appel('/api/supply/taches', { method: 'POST', body: JSON.stringify({ code, simulation }) }); setRes(r => ({ ...r, [code]: x })); if (!simulation) recharger(); }
    catch (e: any) { setRes(r => ({ ...r, [code]: { statut: 'erreur', message: e.message } })); }
  }
  return (
    <Carte titre="Tâches du moteur">
      <p style={{ fontSize: 12, color: T.text3, marginTop: 0 }}>Aucune n’est planifiée tant que l’orchestrateur Growth ne les a pas inscrites (growth.jobs, moteur SUP). « Essai » calcule sans rien écrire.</p>
      {(d.controles || []).length > 0 && <p style={{ color: T.orange, fontSize: 12.5 }}>Contrôles : {d.controles.join(' ; ')}</p>}
      <table style={table}><thead><tr><th style={th}>Tâche</th><th style={th}>Module</th><th style={th}>Cadence</th><th style={th}></th><th style={th}>Dernier résultat</th></tr></thead>
        <tbody>{(d.taches || []).map((t: any) => (
          <tr key={t.code}><td style={td}>{t.code}<div style={{ fontSize: 11, color: T.text3 }}>{t.description}</div></td><td style={td}>{t.module}</td><td style={td}>{t.cadence}</td>
            <td style={{ ...td, whiteSpace: 'nowrap' }}><button style={bouton} onClick={() => lancer(t.code, true)}>Essai</button>{' '}<button style={boutonPlein} onClick={() => lancer(t.code, false)}>Lancer</button></td>
            <td style={{ ...td, fontSize: 11.5 }}>{res[t.code] ? `${res[t.code].statut}${res[t.code].message ? ' — ' + res[t.code].message : ''}${res[t.code].compteurs ? ' ' + JSON.stringify(res[t.code].compteurs) : ''}` : '—'}</td></tr>
        ))}</tbody></table>
    </Carte>
  );
}

/* ─── Saisies et réglages ────────────────────────────────────── */
function Reglages({ d, recharger, dire }: { d: any; recharger: () => void; dire: (m: string) => void }) {
  const auj = new Date().toISOString().slice(0, 10);
  const [banque, setBanque] = useState({ eur: '', au: auj });
  const [dettes, setDettes] = useState({ eur: '', au: auj });
  const [reserve, setReserve] = useState('');
  const [plancher, setPlancher] = useState({ eur: '', taux: '' });
  async function enregistrer(cle: string, valeur: unknown) {
    try { await appel('/api/supply/parametres', { method: 'POST', body: JSON.stringify({ cle, valeur }) }); dire('Enregistré : ' + cle); recharger(); }
    catch (e: any) { dire(e.message); }
  }
  const p = Object.fromEntries((d.parametres || []).map((x: any) => [x.cle, x.valeur]));
  const forfaitsActuels = p['economie.couts_par_commande'] || {};
  const CHAMPS_FORFAITS: Array<[string, string]> = [
    ['preparation_eur', 'Préparation d’une commande'], ['autres_variables_eur', 'Autres coûts variables'],
    ['emballage_web_eur', 'Emballage d’un colis web'], ['emballage_caisse_eur', 'Sac ou emballage au marché'],
  ];
  const [forfaits, setForfaits] = useState<Record<string, string>>(() => Object.fromEntries(CHAMPS_FORFAITS.map(([k]) => [k, forfaitsActuels[k] != null ? String(forfaitsActuels[k]) : ''])));
  function enregistrerForfaits() {
    const v: Record<string, number> = {};
    for (const [k] of CHAMPS_FORFAITS) if (forfaits[k].trim() !== '') v[k] = Number(forfaits[k].replace(',', '.'));
    enregistrer('economie.couts_par_commande', v);
  }
  const hyp = p['economie.hypotheses'] || {};
  const comptesEmb: string[] = Array.isArray(p['economie.comptes_emballages']) ? p['economie.comptes_emballages'] : [];
  const HYPOTHESES: Array<[string, string]> = [
    ['temps_titulaire_non_compte', 'Préparation : votre temps n’est pas compté (aucun salarié), comme dans tout le moteur'],
    ['aucun_autre_cout_variable', 'Autres coûts variables : aucun en dehors des postes nommés'],
  ];
  return (
    <>
      <Carte titre="Coûts par commande (rentabilité S06) · facultatif">
        <p style={{ fontSize: 12, color: T.text3, marginTop: 0 }}>Rien à ressaisir : sans valeur ici, le moteur prend la comptabilité Odoo (emballages : compte 6026, et 606800 seulement si vous le confirmez ci-dessous, répartis sur toutes les commandes, retrait et marché compris ; charges de personnel) répartie par commande, puis les hypothèses provisoires ci-dessous. Une valeur saisie passe avant la comptabilité. Sans aucune des trois, le poste reste « manquant » (jamais 0 €). Prend effet au prochain calcul de « supply.economie_lignes ».</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 6 }}>
          {CHAMPS_FORFAITS.map(([k, l]) => <label key={k} style={{ fontSize: 12 }}>{l}<br />
            <input style={{ ...champ, width: '100%' }} inputMode="decimal" placeholder="manquant" value={forfaits[k]} onChange={e => setForfaits({ ...forfaits, [k]: e.target.value })} /></label>)}
        </div>
        <button style={{ ...boutonPlein, marginTop: 8 }} onClick={enregistrerForfaits}>Enregistrer</button>
        <div style={{ fontSize: 12, marginTop: 6 }}>Saisis : {CHAMPS_FORFAITS.map(([k, l]) => `${l.toLowerCase()} ${forfaitsActuels[k] != null ? eur(forfaitsActuels[k]) : 'comptabilité ou hypothèse'}`).join(' · ')}</div>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44, marginTop: 10, fontSize: 12.5 }}>
          <input type="checkbox" checked={comptesEmb.includes('606800')}
            onChange={e => enregistrer('economie.comptes_emballages', e.target.checked ? Array.from(new Set([...comptesEmb, '606800'])) : comptesEmb.filter(c => c !== '606800'))} />
          <span>Le compte 606800 (autres matières et fournitures) ne contient que des emballages et consommables d’expédition <span style={{ color: T.text3 }}>· {comptesEmb.includes('606800') ? 'confirmé' : 'non confirmé : pas compté en emballage (en décembre, il porte un réassort)'}</span></span>
        </label>
        <div style={{ marginTop: 10, fontSize: 12.5 }}>
          <strong>Hypothèses provisoires</strong> (réversibles ; marquées « estimé » sur chaque commande)
          {HYPOTHESES.map(([k, l]) => (
            <label key={k} style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44 }}>
              <input type="checkbox" checked={hyp[k] !== false} onChange={e => enregistrer('economie.hypotheses', { ...hyp, [k]: e.target.checked })} />
              <span>{l} <span style={{ color: T.text3 }}>· {hyp[k] === true ? 'confirmée' : hyp[k] === false ? 'désactivée' : 'provisoire, appliquée par défaut, à confirmer'}</span></span>
            </label>
          ))}
        </div>
      </Carte>
      <Carte titre="Solde bancaire (relevé)">
        <p style={{ fontSize: 12, color: T.text3, marginTop: 0 }}>Solde du relevé saisi à la main. Un relevé importé plus récent (onglet Banque & compta) l’emporte. Au-delà de 7 jours, le solde ne compte plus comme réel.</p>
        <input style={champ} placeholder="Solde en €" value={banque.eur} onChange={e => setBanque({ ...banque, eur: e.target.value })} />{' '}
        <input style={champ} type="date" value={banque.au} onChange={e => setBanque({ ...banque, au: e.target.value })} />{' '}
        <button style={boutonPlein} onClick={() => enregistrer('tresorerie.banque_releve', { eur: Number(banque.eur.replace(',', '.')), au: banque.au })}>Enregistrer</button>
        <div style={{ fontSize: 12, marginTop: 6 }}>Actuel : {p['tresorerie.banque_releve'] ? `${eurMinor(p['tresorerie.banque_releve'].minor)} au ${jour(p['tresorerie.banque_releve'].au)}` : 'aucun'}</div>
      </Carte>
      <Carte titre="Factures fournisseurs ouvertes">
        <input style={champ} placeholder="Total dû en €" value={dettes.eur} onChange={e => setDettes({ ...dettes, eur: e.target.value })} />{' '}
        <input style={champ} type="date" value={dettes.au} onChange={e => setDettes({ ...dettes, au: e.target.value })} />{' '}
        <button style={boutonPlein} onClick={() => enregistrer('tresorerie.dettes_fournisseurs', { eur: Number(dettes.eur.replace(',', '.')), au: dettes.au })}>Enregistrer</button>
        <div style={{ fontSize: 12, marginTop: 6 }}>Actuel : {p['tresorerie.dettes_fournisseurs'] ? `${eurMinor(p['tresorerie.dettes_fournisseurs'].minor)} au ${jour(p['tresorerie.dettes_fournisseurs'].au)}` : 'aucun (la trésorerie reste « manquante »)'}</div>
      </Carte>
      <Carte titre="Réserve de sécurité">
        <input style={champ} placeholder="€" value={reserve} onChange={e => setReserve(e.target.value)} />{' '}
        <button style={boutonPlein} onClick={() => enregistrer('tresorerie.reserve_eur', Number(reserve.replace(',', '.')))}>Enregistrer</button>
        <div style={{ fontSize: 12, marginTop: 6 }}>Actuelle : {p['tresorerie.reserve_eur'] != null ? eur(p['tresorerie.reserve_eur']) : 'non réglée (0)'}</div>
      </Carte>
      <Carte titre="Plancher des offres (garde-fou de rentabilité)">
        <p style={{ fontSize: 12, color: T.text3, marginTop: 0 }}>Une offre (remise, livraison offerte) n’est permise que si la commande, après l’offre, garde au moins cette contribution, calculée avec les coûts de la rentabilité S06. Sans plancher, toute offre est refusée. Le taux minimal est facultatif (0,25 = 25 % de l’encaissement).</p>
        <input style={champ} inputMode="decimal" placeholder="Plancher en €" value={plancher.eur} onChange={e => setPlancher({ ...plancher, eur: e.target.value })} />{' '}
        <input style={champ} inputMode="decimal" placeholder="Taux minimal (facultatif)" value={plancher.taux} onChange={e => setPlancher({ ...plancher, taux: e.target.value })} />{' '}
        <button style={boutonPlein} onClick={() => enregistrer('conversion.garde_fou_rentabilite', {
          plancher_contribution_eur: Number(plancher.eur.replace(',', '.')),
          ...(plancher.taux.trim() ? { taux_contribution_min: Number(plancher.taux.replace(',', '.')) } : {}),
        })}>Enregistrer</button>
        <div style={{ fontSize: 12, marginTop: 6 }}>Actuel : {p['conversion.garde_fou_rentabilite']
          ? `${eur(p['conversion.garde_fou_rentabilite'].plancher_contribution_eur)}${p['conversion.garde_fou_rentabilite'].taux_contribution_min != null ? ` et ${Math.round(p['conversion.garde_fou_rentabilite'].taux_contribution_min * 100)} % minimum` : ''}`
          : 'non fixé : toute offre est refusée'}</div>
      </Carte>
      <Carte titre="Sources et règles fiscales">
        <table style={table}><tbody>{(d.sources || []).map((s: any) => (
          <tr key={s.code}><td style={td}>{s.code}</td><td style={td}>{s.systeme}</td><td style={td}><Badge tone={s.etat === 'active' ? 'green' : 'gray'}>{s.etat}</Badge></td></tr>
        ))}</tbody></table>
        <div style={{ overflowX: 'auto' }}><table style={{ ...table, marginTop: 8 }}><tbody>{(d.hypotheses || []).map((h: any) => (
          <tr key={h.cle + h.valable_du}><td style={{ ...td, wordBreak: 'break-word' }}>{h.cle}</td><td style={td}>{Number(h.valeur).toLocaleString('fr-FR')}</td><td style={{ ...td, color: T.text3 }}>{h.source} · vérifiée le {jour(h.verifiee_le)}</td>
            <td style={td}>{h.a_confirmer && <Badge tone="amber">à confirmer</Badge>}</td></tr>
        ))}</tbody></table></div>
      </Carte>
    </>
  );
}
