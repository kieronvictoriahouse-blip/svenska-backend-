'use client';
import { useEffect, useState } from 'react';
import { formatEur, useT, type AdminLang } from '@/lib/admin-i18n';
import { TGR } from '../i18n';
import {
  BandeauCroissance, ErreurApi, FenetreMotif, GR_CSS, ListeJournal, Pastille, TON_RISQUE, TON_STATUT,
  appelerApi, jour, messageErreur, quand, remplir, tx, useToast,
  type Etat, type Evenement, type Tr,
} from '../commun';

/* ═══════════════════════════════════════════════════════════════
   CROISSANCE : FILE D'ACTIONS

   Chaque action proposée par un moteur porte son registre complet
   (justification, objectif, coût, risque, contenu exact…). On la
   valide ou on la refuse ici ; valider n'exécute rien tout de suite :
   le garde-fou la contrôle au prochain passage de l'orchestrateur.
   Le filtre et l'action ouverte suivent l'adresse (?statut=, ?moteur=,
   ?id=), ce qui permet d'y renvoyer depuis le journal.
   ═══════════════════════════════════════════════════════════════ */

const FILTRES = ['ouvertes', 'proposed', 'approved', 'scheduled', 'executing', 'done', 'measuring',
  'closed', 'rejected', 'failed', 'rolled_back', 'expired', ''] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const libelleFiltre = (f: string, t: Tr) => f === 'ouvertes' ? t('ouvertes') : f === '' ? t('toutes') : tx(t, 'statut_', f);

const pct = (n: unknown) => `${Math.round((Number(n) || 0) * 100)} %`;

export default function ActionsPage() {
  const { t, lang } = useT(TGR);
  const [etat, setEtat] = useState<Etat | null>(null);
  const [pret, setPret] = useState(false);
  const [statut, setStatut] = useState<string>('ouvertes');
  const [moteur, setMoteur] = useState('');
  const [liste, setListe] = useState<any[] | null>(null);
  const [erreur, setErreur] = useState('');
  const [ouverte, setOuverte] = useState<string | null>(null);
  const [toast, say] = useToast();

  async function chargerEtat() {
    try { setEtat(await appelerApi('/api/growth/etat')); } catch (e: any) { setErreur(messageErreur(e, t)); }
  }
  async function chargerListe() {
    const q = new URLSearchParams();
    if (statut) q.set('statut', statut);
    if (moteur) q.set('moteur', moteur);
    q.set('limite', '200');
    try {
      const d = await appelerApi(`/api/growth/actions?${q}`);
      setListe(d.actions || []);
      setErreur('');
    } catch (e: any) { setErreur(messageErreur(e, t)); setListe([]); }
  }

  // Filtres et action ouverte lus dans l'adresse au premier affichage.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const s = p.get('statut');
    if (s !== null && (FILTRES as readonly string[]).includes(s)) setStatut(s);
    const m = p.get('moteur');
    if (m && /^[A-Z]{3}$/.test(m)) setMoteur(m);
    const id = p.get('id');
    if (id && UUID.test(id)) setOuverte(id);
    setPret(true);
    chargerEtat();
  }, []);

  useEffect(() => {
    if (!pret) return;
    setListe(null);
    chargerListe();
  }, [pret, statut, moteur]);

  // L'adresse suit l'écran : un rechargement ou un lien partagé retombe au même endroit.
  useEffect(() => {
    if (!pret) return;
    const q = new URLSearchParams();
    if (statut !== 'ouvertes') q.set('statut', statut);
    if (moteur) q.set('moteur', moteur);
    if (ouverte) q.set('id', ouverte);
    const s = q.toString();
    window.history.replaceState(window.history.state, '', s ? `?${s}` : window.location.pathname);
  }, [pret, statut, moteur, ouverte]);

  const moteurs = etat?.moteurs || [];

  return (
    <div className="gr-racine">
      <style dangerouslySetInnerHTML={{ __html: GR_CSS }} />
      <div className="sc-head">
        <div style={{ maxWidth: 780 }}>
          <h1 className="sc-title">{t('titreActions')}</h1>
          <div className="sc-sub">{t('sousTitreActions')}</div>
        </div>
        <div className="sc-actions">
          <button className="sc-btn sc-btn-secondary" onClick={() => { chargerEtat(); chargerListe(); }}><span className="ms" aria-hidden="true">refresh</span>{t('actualiser')}</button>
        </div>
      </div>

      <BandeauCroissance etat={etat} t={t} lang={lang} onChange={chargerEtat} say={say} />

      <div className="gr-filtres">
        <div className="sc-filters" role="group" aria-label={t('filtreStatut')}>
          {FILTRES.map(f => (
            <button key={f || 'toutes'} type="button" className={`sc-chip${statut === f ? ' on' : ''}`} aria-pressed={statut === f}
                    onClick={() => setStatut(f)}>{libelleFiltre(f, t)}</button>
          ))}
        </div>
        <select className="sc-select gr-filtre-moteur" value={moteur} onChange={e => setMoteur(e.target.value)} aria-label={t('filtreMoteur')}>
          <option value="">{t('tousMoteurs')}</option>
          {moteurs.map(m => <option key={m.code} value={m.code}>{m.code} · {m.label}</option>)}
          {moteur && !moteurs.some(m => m.code === moteur) && <option value={moteur}>{moteur}</option>}
        </select>
      </div>

      {erreur && <div className="gr-erreur" role="alert" style={{ marginBottom: 12 }}>{erreur}</div>}

      <div className="sc-card" style={{ overflow: 'hidden' }}>
        {liste === null ? (
          <div style={{ padding: 15, display: 'grid', gap: 8 }}>{[0, 1, 2, 3].map(i => <div key={i} className="sc-skel" style={{ height: 34 }} />)}</div>
        ) : !liste.length ? (
          <div className="sc-empty">{statut === 'ouvertes' && !moteur ? t('fileVide') : t('aucuneActionFiltre')}</div>
        ) : (
          <table className="sc-table sc-stack">
            <thead>
              <tr>
                <th>{t('action')}</th><th>{t('statut')}</th><th>{t('risque')}</th>
                <th className="sc-right">{t('coutEstime')}</th><th className="sc-right">{t('confiance')}</th><th>{t('proposeeLe')}</th><th />
              </tr>
            </thead>
            <tbody>
              {liste.map(a => (
                <tr key={a.id}>
                  <td className="sc-stack-main gr-wrap">
                    <button type="button" className="gr-lien" onClick={() => setOuverte(a.id)}>{a.title}</button>
                    <div className="gr-petit" style={{ fontWeight: 400 }}>
                      <span className="gr-code">{a.engine}</span> {a.action_type}{a.target_ref ? ` · ${a.target_ref}` : ''}
                    </div>
                  </td>
                  <td data-label={t('statut')}>
                    <span className="gr-controle">
                      <Pastille ton={TON_STATUT[a.status] || 'gray'}>{tx(t, 'statut_', a.status)}</Pastille>
                      {a.simulated && <Pastille ton="blue">{t('simulee')}</Pastille>}
                    </span>
                  </td>
                  <td data-label={t('risque')}><Pastille ton={TON_RISQUE[a.risk] || 'gray'} title={tx(t, 'risqueAide_', a.risk)}>{a.risk} · {tx(t, 'risque_', a.risk)}</Pastille></td>
                  <td data-label={t('coutEstime')} className="sc-right sc-num">{formatEur(a.estimated_cost_eur, lang)}</td>
                  <td data-label={t('confiance')} className="sc-right sc-num">{pct(a.confidence)}</td>
                  <td data-label={t('proposeeLe')}>{jour(a.created_at, lang)}</td>
                  <td className="sc-stack-actions" style={{ textAlign: 'right' }}>
                    <button className="sc-btn sc-btn-secondary gr-mini" onClick={() => setOuverte(a.id)}>
                      {a.status === 'proposed' ? t('voirDecider') : t('voir')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {ouverte && (
        <FicheAction id={ouverte} t={t} lang={lang} etat={etat} say={say}
          onFermer={() => setOuverte(null)}
          onDecision={() => { chargerListe(); chargerEtat(); }} />
      )}
      {toast && <div className="sc-toast" role="status">{toast}</div>}
    </div>
  );
}

/* ── Fiche d'une action : registre complet, historique, décision ── */

function FicheAction({ id, t, lang, etat, say, onFermer, onDecision }: {
  id: string; t: Tr; lang: AdminLang; etat: Etat | null; say: (m: string) => void;
  onFermer: () => void; onDecision: () => void;
}) {
  const [fiche, setFiche] = useState<{ action: any; evenements: Evenement[] } | null>(null);
  const [erreur, setErreur] = useState('');
  const [decision, setDecision] = useState<'approuver' | 'rejeter' | null>(null);
  const [conflit, setConflit] = useState(false);

  async function charger() {
    try { setFiche(await appelerApi(`/api/growth/actions/${id}`)); setErreur(''); }
    catch (e: any) { setErreur(e instanceof ErreurApi && e.status === 404 ? t('actionIntrouvable') : messageErreur(e, t)); }
  }
  useEffect(() => { setFiche(null); setConflit(false); charger(); }, [id]);

  useEffect(() => {
    if (decision) return; // la fenêtre de décision gère sa propre touche Échap
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onFermer(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [decision]);

  async function decider(texte: string) {
    const corps = decision === 'approuver'
      ? (texte ? { decision: 'approuver', commentaire: texte } : { decision: 'approuver' })
      : { decision: 'rejeter', motif: texte };
    try {
      await appelerApi(`/api/growth/actions/${id}`, corps);
    } catch (e: any) {
      // Déjà traitée ailleurs (autre onglet, politique, expiration) : on
      // ferme la décision et on montre l'état réel de l'action.
      if (e instanceof ErreurApi && e.status === 409) {
        setDecision(null);
        setConflit(true);
        say(t('dejaTraitee'));
        await charger();
        onDecision();
        return;
      }
      throw e;
    }
    setDecision(null);
    say(decision === 'approuver' ? t('actionValidee') : t('actionRefusee'));
    await charger();
    onDecision();
  }

  const a = fiche?.action;
  const politique = a?.policy_id ? etat?.politiques.find(p => p.id === a.policy_id) : null;
  const peutValider = a?.status === 'proposed';
  const peutRefuser = ['proposed', 'approved', 'scheduled'].includes(a?.status);
  const mesure = a ? [
    a.baseline_value != null ? `${t('valeurDepart')} ${a.baseline_value}` : '',
    a.expected_effect != null ? `${t('effetAttendu')} ${a.expected_effect}` : '',
    a.min_effect != null ? `${t('effetMinimal')} ${a.min_effect}` : '',
    a.measure_window_days ? remplir(t('fenetreJours'), { n: a.measure_window_days }) : '',
    a.measure_method ? `${t('methode')} ${a.measure_method}` : '',
  ].filter(Boolean).join(' · ') : '';

  return (
    <>
    <div className="sc-modal-back" onClick={onFermer}>
      <div className="sc-modal gr-fiche" role="dialog" aria-modal="true" aria-label={a?.title || t('action')} onClick={e => e.stopPropagation()}>
        <div className="sc-modal-head">
          <div style={{ minWidth: 0 }}>
            <div className="gr-fenetre-titre gr-wrap">{a?.title || t('chargement')}</div>
            {a && <div className="gr-petit"><span className="gr-code">{a.engine}</span> {a.action_type}</div>}
          </div>
          <button className="sc-iconbtn" onClick={onFermer} aria-label={t('fermer')}><span className="ms" aria-hidden="true" style={{ fontSize: 20 }}>close</span></button>
        </div>

        <div className="sc-modal-body" style={{ display: 'grid', gap: 14 }}>
          {erreur && <div className="gr-erreur" role="alert">{erreur}</div>}
          {!a && !erreur && [0, 1, 2, 3, 4].map(i => <div key={i} className="sc-skel" style={{ height: 22 }} />)}
          {a && (
            <>
              {conflit && <div className="gr-note" role="alert">{t('dejaTraiteeFiche')}</div>}
              <div className="gr-controle">
                <Pastille ton={TON_STATUT[a.status] || 'gray'}>{tx(t, 'statut_', a.status)}</Pastille>
                <Pastille ton={TON_RISQUE[a.risk] || 'gray'}>{a.risk} · {tx(t, 'risque_', a.risk)}</Pastille>
                {a.simulated && <Pastille ton="blue">{t('simulee')}</Pastille>}
                <Pastille ton={a.reversible ? 'green' : 'orange'}>{a.reversible ? t('reversible') : t('nonReversible')}</Pastille>
              </div>
              <div className="gr-note info">{tx(t, 'explique_', a.status)}</div>

              <dl className="gr-registre">
                <dt>{t('r_opportunite')}</dt><dd>{a.title}</dd>
                <dt>{t('r_justification')}</dt><dd>{a.rationale || '—'}</dd>
                <dt>{t('r_objectif')}</dt><dd>{a.objective || '—'}</dd>
                <dt>{t('r_kpi')}</dt><dd>{a.kpi || '—'}{mesure && <div className="gr-petit">{mesure}</div>}</dd>
                <dt>{t('r_resultatAttendu')}</dt><dd>{a.expected_result || '—'}</dd>
                <dt>{t('r_cout')}</dt>
                <dd>
                  {formatEur(a.estimated_cost_eur, lang)}
                  <div className="gr-petit">{Number(a.estimated_cost_eur) > 0
                    ? (a.budget_id ? remplir(t('surBudget'), { budget: a.budget_id }) : t('sansBudget'))
                    : t('aucuneDepense')}</div>
                </dd>
                <dt>{t('r_risque')}</dt><dd>{a.risk} · {tx(t, 'risqueAide_', a.risk)}</dd>
                <dt>{t('r_confiance')}</dt><dd>{pct(a.confidence)}</dd>
                <dt>{t('r_reversible')}</dt><dd>{a.reversible ? t('reversibleAide') : t('nonReversibleAide')}</dd>
                <dt>{t('r_contenu')}</dt>
                <dd><pre className="gr-pre">{JSON.stringify(a.payload ?? {}, null, 2)}</pre></dd>
                <dt>{t('r_simulee')}</dt><dd>{a.simulated ? t('simuleeOui') : t('simuleeNon')}</dd>
                <dt>{t('r_politique')}</dt>
                <dd>{a.policy_id ? `${a.policy_id}${politique ? ` · ${politique.code}` : ''}` : t('sansPolitique')}</dd>
                {a.target_ref && <><dt>{t('r_cible')}</dt><dd>{a.target_ref}</dd></>}
                {!!a.requires_sources?.length && <><dt>{t('r_sources')}</dt><dd>{a.requires_sources.join(', ')}</dd></>}
                <dt>{t('r_proposee')}</dt><dd>{quand(a.created_at, lang, t)}{a.proposed_by ? ` · ${a.proposed_by}` : ''}</dd>
                {a.approved_at && <><dt>{t('r_validee')}</dt><dd>{quand(a.approved_at, lang, t)}{a.approved_by ? ` · ${a.approved_by}` : ''}</dd></>}
                {a.executed_at && <><dt>{t('r_executee')}</dt><dd>{quand(a.executed_at, lang, t)}</dd></>}
                {a.actual_result && <><dt>{t('r_resultatReel')}</dt><dd>{a.actual_result}</dd></>}
                {a.contribution_eur != null && <><dt>{t('r_contribution')}</dt><dd>{formatEur(a.contribution_eur, lang)}{a.contribution_status ? ` (${a.contribution_status})` : ''}</dd></>}
                {a.decision && <><dt>{t('r_decision')}</dt><dd>{a.decision}{a.decided_by ? ` · ${a.decided_by}` : ''}</dd></>}
              </dl>

              <div>
                <div className="gr-sous-titre">{t('historique')}</div>
                {fiche!.evenements.length
                  ? <div className="sc-card" style={{ overflow: 'hidden' }}><ListeJournal evenements={fiche!.evenements} t={t} lang={lang} liens={false} /></div>
                  : <div className="gr-petit">{t('journalVide')}</div>}
              </div>
            </>
          )}
        </div>

        {(peutValider || peutRefuser) && (
          <div className="sc-modal-foot">
            {peutRefuser && (
              <button className="sc-btn sc-btn-danger" onClick={() => setDecision('rejeter')}>
                <span className="ms" aria-hidden="true">block</span>{peutValider ? t('refuser') : t('refuserAvantExecution')}
              </button>
            )}
            {peutValider && (
              <button className="sc-btn sc-btn-green" onClick={() => setDecision('approuver')}>
                <span className="ms" aria-hidden="true">check</span>{t('valider')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>

      {/* Hors du fond de la fiche : un clic sur le fond de la décision ne
          doit pas fermer la fiche en remontant. */}
      {decision === 'approuver' && (
        <FenetreMotif t={t} titre={t('validerTitre')} intro={t('validerIntro')} motif="facultatif" libelleMotif={t('commentaireFacultatif')}
          bouton={t('valider')} ton="vert" onFermer={() => setDecision(null)} onValider={decider} />
      )}
      {decision === 'rejeter' && (
        <FenetreMotif t={t} titre={t('refuserTitre')} intro={t('refuserIntro')} motif="requis" libelleMotif={t('motifRefus')}
          bouton={t('refuser')} ton="danger" onFermer={() => setDecision(null)} onValider={decider} />
      )}
    </>
  );
}
