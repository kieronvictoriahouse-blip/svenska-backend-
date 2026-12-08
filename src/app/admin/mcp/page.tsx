'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { adminFetch } from '@/lib/auth-client';
import { T } from '@/lib/admin-theme';
import { useIsMobile } from '@/lib/use-mobile';

/* ═══════════════════════════════════════════════════════════════
   PARAMÈTRES → ASSISTANTS IA / MCP

   Ce que ChatGPT et Claude peuvent voir et faire dans le back-office :
   arrêt d'urgence, actions à confirmer, connexions actives (révocation
   immédiate), profils (Kieron, Victoria…), réglages, outils, jetons
   personnels, propositions et journal. Tout est contrôlé côté serveur
   (/api/admin/mcp) : cet écran n'affiche que ce que le compte a le droit
   de voir.
   ═══════════════════════════════════════════════════════════════ */

const NIVEAUX = ['Aucun accès', 'Lecture', 'Préparation', 'Exécution', 'Administration'];
const DOMAINES: Record<string, string> = {
  direction: 'Direction', commandes: 'Commandes & SAV', catalogue: 'Catalogue', stocks: 'Stocks', achats: 'Achats',
  finance: 'Finance', croissance: 'Croissance', marche: 'Marché', conversion: 'Conversion', infra: 'Infrastructure', actions: 'Actions',
};

type Etat = any;

function date(s: string | null | undefined) {
  if (!s) return '—';
  return new Date(s).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export default function AssistantsMcpPage() {
  const mobile = useIsMobile();
  const [etat, setEtat] = useState<Etat | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [retour, setRetour] = useState<{ ok: boolean; texte: string } | null>(null);
  const [occupe, setOccupe] = useState(false);
  const [jeton, setJeton] = useState<{ jeton: string; expire_le: string } | null>(null);
  const [cible, setCible] = useState<string | null>(null);
  const [jetonFinance, setJetonFinance] = useState(false);

  const charger = useCallback(async () => {
    const r = await adminFetch('/api/admin/mcp');
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setErreur(d.error || 'Lecture impossible'); return; }
    setErreur(null); setEtat(d);
  }, []);
  useEffect(() => {
    charger();
    setCible(new URLSearchParams(window.location.search).get('action'));
  }, [charger]);

  async function op(corps: Record<string, unknown>, confirmation?: string) {
    if (confirmation && !window.confirm(confirmation)) return null;
    setOccupe(true); setRetour(null);
    try {
      const r = await adminFetch('/api/admin/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
      const d = await r.json().catch(() => ({}));
      setRetour({ ok: r.ok, texte: r.ok ? 'Enregistré.' : (d.erreur || 'Refusé') });
      await charger();
      return r.ok ? d : null;
    } finally { setOccupe(false); }
  }

  const plein = mobile ? { width: '100%', justifyContent: 'center' as const } : {};
  const carte = { padding: mobile ? '12px 14px' : '14px 16px', marginBottom: 14 };
  const h2 = { fontSize: 15, fontWeight: 700, margin: '0 0 10px', color: T.ink } as const;
  const petit = { fontSize: 12, color: T.muted } as const;

  const attente = useMemo(() => (etat?.actions || []).filter((a: any) => a.statut === 'en_attente'), [etat]);
  const outilsParDomaine = useMemo(() => {
    const g: Record<string, any[]> = {};
    for (const o of etat?.outils || []) (g[o.domaine] ||= []).push(o);
    return g;
  }, [etat]);

  if (erreur) return <div className="sc-card" style={carte}><b style={{ color: T.red }}>{erreur}</b><div style={petit}>Si le schéma « mcp » n’existe pas encore, la migration 500 n’est pas appliquée.</div></div>;
  if (!etat) return <div style={{ color: T.muted }}>Chargement…</div>;
  const admin = etat.moi.administrateur;
  const arret = etat.reglages.arret_urgence === true;

  return (
    <div style={{ maxWidth: 960 }}>
      <div className="sc-head">
        <div>
          <div className="sc-title">Assistants IA / MCP</div>
          <div className="sc-sub">ChatGPT, Claude : qui est connecté, ce qu’ils peuvent faire, et ce qui attend votre accord</div>
        </div>
      </div>

      {!etat.serveur.actif && <div className="sc-card" style={{ ...carte, background: '#FFF4E5', color: '#8A5B08' }}>Serveur MCP éteint (MCP_ACTIF absent) : aucun assistant ne peut se connecter. L’écran reste consultable.</div>}
      {retour && <div style={{ marginBottom: 12, padding: '8px 10px', borderRadius: 6, fontSize: 13, background: retour.ok ? '#E9F0E6' : '#FBE7E4', color: retour.ok ? T.green : T.red }}>{retour.texte}</div>}

      {/* Arrêt d'urgence */}
      <div className="sc-card" style={{ ...carte, borderColor: arret ? T.red : undefined }}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 700, color: arret ? T.red : T.green }}>{arret ? '⛔ Arrêt d’urgence actif : aucun outil n’est disponible' : '● Serveur en service'}</div>
            <div style={petit}>Exécution des actions : <b>{etat.reglages['execution.active'] === true ? 'autorisée' : 'coupée'}</b> · {etat.usage_24h.appels_outils ?? 0} appels d’outils sur 24 h (limite {etat.usage_24h.limite_jour} par jour et par personne ; {etat.usage_24h.limites ?? 0} refus pour limite, {etat.usage_24h.refus} refus, {etat.usage_24h.erreurs} erreurs ; {etat.usage_24h.appels} requêtes en tout) · coût IA du serveur : 0 €</div>
          </div>
          {arret
            ? admin && <button className="sc-btn" style={plein} disabled={occupe} onClick={() => op({ op: 'arret_urgence', valeur: false }, 'Remettre le serveur MCP en service ?')}>Remettre en service</button>
            : <button className="sc-btn" style={{ ...plein, background: T.red, color: '#fff', borderColor: T.red }} disabled={occupe} onClick={() => op({ op: 'arret_urgence', valeur: true }, 'Couper immédiatement tous les assistants ?')}>Arrêt d’urgence</button>}
        </div>
      </div>

      {/* Actions en attente */}
      <div className="sc-card" style={carte}>
        <div style={h2}>Actions à confirmer ({attente.length})</div>
        {!attente.length && <div style={petit}>Rien en attente. Un assistant prépare une action ; elle n’est exécutée qu’après votre confirmation ici.</div>}
        {attente.map((a: any) => (
          <div key={a.id} style={{ padding: '10px 0', borderTop: `1px solid ${T.border}`, background: cible === a.id ? '#FFFBEA' : undefined }}>
            <div style={{ fontWeight: 600 }}>{a.resume}</div>
            <ul style={{ margin: '6px 0', paddingLeft: 18, fontSize: 13, color: T.text2 }}>{(a.consequences || []).map((c: string, i: number) => <li key={i}>{c}</li>)}</ul>
            <div style={petit}>{a.type} · préparé par {a.personne} le {date(a.cree_le)} · expire {date(a.expire_le)}{a.montant_minor != null ? ` · ${(a.montant_minor / 100).toFixed(2)} €` : ''}</div>
            {a.a_moi && (
              <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <button className="sc-btn sc-btn-primary" style={plein} disabled={occupe} onClick={() => op({ op: 'confirmer_action', id: a.id, empreinte: a.empreinte }, `Confirmer et exécuter maintenant ?\n\n${a.resume}`)}>Confirmer et exécuter</button>
                <button className="sc-btn" style={plein} disabled={occupe} onClick={() => op({ op: 'annuler_action', id: a.id })}>Annuler</button>
              </div>
            )}
          </div>
        ))}
        {etat.reglages['execution.active'] !== true && attente.length > 0 && <div style={{ ...petit, marginTop: 8 }}>L’exécution est coupée (réglage « execution.active ») : la confirmation sera refusée tant qu’un administrateur ne l’a pas autorisée.</div>}
      </div>

      {/* Rapport de l'agent serveur (lot 3) */}
      <RapportAgent r={etat.agent_rapport} carte={carte} h2={h2} petit={petit} />

      {/* Autorisations permanentes (D2) */}
      <Autorisations etat={etat} admin={admin} occupe={occupe} op={op} carte={carte} h2={h2} petit={petit} plein={plein} />

      {/* Connexions */}
      <div className="sc-card" style={carte}>
        <div style={h2}>Assistants connectés</div>
        {!etat.connexions.length && <div style={petit}>Aucune connexion active.</div>}
        {etat.connexions.map((c: any) => (
          <div key={c.user_id + c.client_id} style={{ display: 'flex', gap: 10, justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderTop: `1px solid ${T.border}`, flexWrap: 'wrap' }}>
            <div>
              <b>{c.nom}</b> <span style={petit}>({c.assistant}{c.type === 'jeton_personnel' ? ', jeton personnel' : ''})</span>
              <div style={petit}>{c.personne} · {(() => { const p = String(c.scope || '').split(' ').filter(Boolean); const n = p.filter((x: string) => x !== 'mcp:finance').length; return (n > 0 ? NIVEAUX[Math.min(4, n)] : '') + (p.includes('mcp:finance') ? ' + données financières' : ''); })()} · dernier usage {date(c.dernier_usage_le)} · jusqu’au {date(c.expire_le)}</div>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button className="sc-btn" disabled={occupe} onClick={() => op({ op: 'revoquer_connexion', user_id: c.user_id, client_id: c.client_id }, 'Révoquer cette connexion ? L’assistant devra se reconnecter.')}>Révoquer</button>
              {admin && c.type !== 'jeton_personnel' && <button className="sc-btn" disabled={occupe} onClick={() => op({ op: 'revoquer_assistant', client_id: c.client_id }, 'Révoquer cet assistant pour tout le monde ?')}>Bloquer l’assistant</button>}
            </div>
          </div>
        ))}
      </div>

      {/* Profils */}
      <Profils etat={etat} admin={admin} occupe={occupe} op={op} carte={carte} h2={h2} petit={petit} />

      {/* Réglages */}
      {admin && (
        <div className="sc-card" style={carte}>
          <div style={h2}>Réglages</div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, margin: '6px 0' }}>
            <input type="checkbox" checked={etat.reglages['execution.active'] === true} disabled={occupe}
                   onChange={e => op({ op: 'reglage', cle: 'execution.active', valeur: e.target.checked }, e.target.checked ? 'Autoriser l’exécution des actions confirmées ?' : undefined)} />
            Exécution des actions confirmées
          </label>
          {[['limite.appels_minute', 'Appels par minute (par assistant)'], ['limite.appels_jour', 'Appels par jour (par personne)'], ['actions.validite_minutes', 'Validité d’une action sensible (minutes)'], ['actions.validite_longue_heures', 'Validité d’un brouillon ou d’une proposition (heures)']].map(([cle, libelle]) => (
            <label key={cle} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, margin: '6px 0', flexWrap: 'wrap' }}>
              <span style={{ minWidth: 230 }}>{libelle}</span>
              <input className="sc-input" style={{ width: 110 }} type="number" defaultValue={String(etat.reglages[cle] ?? '')}
                     onBlur={e => { const v = Math.trunc(Number(e.target.value)); if (v !== etat.reglages[cle]) op({ op: 'reglage', cle, valeur: v }); }} />
            </label>
          ))}
          <div style={{ ...h2, fontSize: 14, marginTop: 14 }}>Types d’action</div>
          {etat.types_actions.map((t: any) => (
            <div key={t.type} style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '6px 0', borderTop: `1px solid ${T.border}`, flexWrap: 'wrap', fontSize: 13 }}>
              <span style={{ flex: '1 1 220px' }}>{t.titre} <span style={petit}>({t.type}, niveau {t.niveau}, validité {t.validite === 'longue' ? 'longue' : 'courte'})</span></span>
              <label><input type="checkbox" checked={t.active} disabled={occupe} onChange={e => op({ op: 'reglage', cle: `actions.${t.type}.active`, valeur: e.target.checked })} /> active</label>
              <label title={t.conversation_possible ? '' : 'Jamais confirmable dans la conversation'}>
                <input type="checkbox" checked={t.conversation} disabled={occupe || !t.conversation_possible}
                       onChange={e => op({ op: 'reglage', cle: `actions.${t.type}.conversation`, valeur: e.target.checked }, e.target.checked ? 'Autoriser la confirmation de ce type d’action directement dans la conversation ?' : undefined)} /> confirmable dans la conversation
              </label>
            </div>
          ))}
        </div>
      )}

      {/* Outils */}
      {admin && (
        <div className="sc-card" style={carte}>
          <div style={h2}>Outils ({etat.outils.length})</div>
          {Object.entries(outilsParDomaine).map(([dom, liste]) => (
            <details key={dom} style={{ borderTop: `1px solid ${T.border}`, padding: '6px 0' }}>
              <summary style={{ cursor: 'pointer', fontSize: 14 }}>{DOMAINES[dom] || dom} <span style={petit}>({liste.filter((o: any) => o.actif).length}/{liste.length} actifs)</span></summary>
              {liste.map((o: any) => (
                <label key={o.nom} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, padding: '4px 0 4px 12px' }}>
                  <input type="checkbox" checked={o.actif} disabled={occupe} onChange={e => op({ op: 'outil', nom: o.nom, actif: e.target.checked })} />
                  <span>{o.titre} <span style={petit}>({o.nom} · niveau {o.niveau}{o.lecture_seule ? ' · lecture' : ''})</span></span>
                </label>
              ))}
            </details>
          ))}
        </div>
      )}

      {/* Jeton personnel */}
      {etat.moi.profil?.actif && (
        <div className="sc-card" style={carte}>
          <div style={h2}>Jeton personnel</div>
          <div style={{ ...petit, marginBottom: 8 }}>Pour Claude Code, l’API Anthropic ou l’API OpenAI, sans écran de connexion. Affiché une seule fois, 90 jours au plus, révocable ci-dessus.</div>
          {jeton
            ? <div><code style={{ wordBreak: 'break-all', fontSize: 12, background: '#F3F4F6', padding: 8, display: 'block', borderRadius: 6 }}>{jeton.jeton}</code><div style={petit}>Expire le {date(jeton.expire_le)}. Copiez-le maintenant : il ne sera plus affiché.</div></div>
            : <div>
                {etat.moi.profil?.domaines?.includes('finance') && (
                  <label style={{ ...petit, display: 'block', marginBottom: 8 }}>
                    <input type="checkbox" checked={jetonFinance} disabled={occupe} onChange={e => setJetonFinance(e.target.checked)} /> Inclure les données financières (coûts, marges, trésorerie). Décoché par défaut.
                  </label>
                )}
                <button className="sc-btn" style={plein} disabled={occupe} onClick={async () => { const fin = jetonFinance && !!etat.moi.profil?.domaines?.includes('finance'); const d = await op({ op: 'jeton_personnel', nom: 'Jeton personnel', niveau: 1, jours: 30, finance: fin }, `Créer un jeton personnel en lecture seule, valable 30 jours, ${fin ? 'AVEC' : 'sans'} données financières ?`); if (d?.jeton) setJeton({ jeton: d.jeton, expire_le: d.expire_le }); }}>Créer un jeton (lecture, 30 jours)</button>
              </div>}
        </div>
      )}

      {/* Propositions */}
      <div className="sc-card" style={carte}>
        <div style={h2}>Propositions des assistants</div>
        {!etat.propositions.length && <div style={petit}>Aucune proposition.</div>}
        {etat.propositions.map((p: any) => (
          <details key={p.id} style={{ borderTop: `1px solid ${T.border}`, padding: '6px 0' }}>
            <summary style={{ cursor: 'pointer', fontSize: 13 }}><b>{p.titre}</b> <span style={petit}>· {p.type} · {p.personne} · {date(p.cree_le)} · {p.statut}</span></summary>
            <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, background: '#F9FAFB', padding: 8, borderRadius: 6, maxHeight: 320, overflow: 'auto' }}>{typeof p.contenu?.texte === 'string' ? p.contenu.texte : JSON.stringify(p.contenu, null, 2)}</pre>
            {p.statut === 'proposee' && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="sc-btn sc-btn-primary" disabled={occupe} onClick={() => op({ op: 'proposition', id: p.id, statut: 'retenue' })}>Retenir</button>
                <button className="sc-btn" disabled={occupe} onClick={() => op({ op: 'proposition', id: p.id, statut: 'ecartee' })}>Écarter</button>
              </div>
            )}
          </details>
        ))}
      </div>

      {/* Journal */}
      <div className="sc-card" style={carte}>
        <div style={h2}>Journal</div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
            <tbody>
              {etat.journal.map((l: any, i: number) => (
                <tr key={i} style={{ borderTop: `1px solid ${T.border}` }}>
                  <td style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>{date(l.le)}</td>
                  <td style={{ padding: '4px 6px' }}>{l.personne ?? '—'}</td>
                  <td style={{ padding: '4px 6px' }}>{l.outil || l.methode}</td>
                  <td style={{ padding: '4px 6px', color: l.resultat === 'ok' ? T.green : l.resultat === 'erreur' ? T.red : '#8A5B08' }}>{l.resultat}</td>
                  <td style={{ padding: '4px 6px', color: T.muted }}>{l.detail || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

const GRAVITES = ['critique', 'haute', 'moyenne', 'basse', 'info'];

/* Dernier rapport quotidien de l'agent : même contenu que l'e-mail. */
function RapportAgent({ r, carte, h2, petit }: any) {
  if (!r) return (
    <div className="sc-card" style={carte}>
      <div style={h2}>Agent opérationnel</div>
      <div style={petit}>Pas encore de rapport. L’agent tourne chaque matin avec la Growth Machine une fois son moteur (« AGT ») allumé dans Croissance ; il commence en simulation.</div>
    </div>
  );
  const c = r.contenu || {};
  const bloc = (titre: string, lignes: string[]) => (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 13, fontWeight: 600 }}>{titre} ({lignes.length})</div>
      {lignes.length ? <ul style={{ margin: '4px 0', paddingLeft: 18, fontSize: 13, color: T.text2 }}>{lignes.slice(0, 12).map((l, i) => <li key={i}>{l}</li>)}</ul> : <div style={petit}>—</div>}
    </div>
  );
  return (
    <div className="sc-card" style={carte}>
      <div style={h2}>Rapport de l’agent — {r.jour}{r.mode === 'simulation' ? ' (simulation)' : ''}</div>
      <div style={petit}>{r.envoye_le ? `Envoyé par e-mail le ${date(r.envoye_le)}` : 'Non envoyé (simulation ou envoi coupé)'}</div>
      {bloc('Décisions qui vous attendent', (c.decisions || []).map((x: any) => `${x.quoi} — ${x.ou}`))}
      {bloc('Prochaines priorités', (c.priorites || []).map((p: any) => `[${GRAVITES[p.gravite] ?? p.gravite}] ${p.libelle}`))}
      {(c.a_venir || []).length > 0 && bloc('À venir (48 h)', c.a_venir)}
      <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: 'pointer', fontSize: 13 }}>Actions, résultats et anomalies</summary>
        {bloc('Actions exécutées (24 h)', (c.actions_executees || []).map((a: any) => `${a.quoi} (${a.par}, ${a.statut})`))}
        {bloc('Résultats', (c.resultats || []).map((x: any) => `${x.quoi} : ${x.detail}`))}
        {bloc('Anomalies', (c.anomalies || []).map((a: any) => `[${GRAVITES[a.gravite] ?? a.gravite}] ${a.libelle}${a.nouveau ? ' (nouveau)' : ''}`))}
        {!!c.initiatives?.prevues?.length && bloc('Aurait prévenu de leur retard', [c.initiatives.prevues.join(', ')])}
        {c.initiatives?.raison && <div style={{ ...petit, marginTop: 6 }}>{c.initiatives.raison}</div>}
      </details>
    </div>
  );
}

const LIBELLES_CATEGORIE: Record<string, string> = {
  retard: 'Retard', suivi: 'Suivi de colis', rupture: 'Rupture', incident: 'Incident', reponse: 'Réponse à un client', information_manquante: 'Information manquante',
};
const LIBELLES_ASSISTANT: Record<string, string> = { claude: 'Claude', chatgpt: 'ChatGPT', serveur: 'Agent serveur (sans conversation)' };

/* Autorisations permanentes : ce que l'agent fait SANS demander à chaque
   fois. Donner : administrateurs MCP. Retirer : eux, ou la personne au
   nom de qui l'autorisation agit. Les mêmes coupe-circuits s'appliquent. */
function Autorisations({ etat, admin, occupe, op, carte, h2, petit, plein }: any) {
  const types = etat.types_delegables || [];
  const profils = (etat.profils || []).filter((p: any) => p.actif);
  const [type, setType] = useState<string>(types[0]?.type || '');
  const t = types.find((x: any) => x.type === type);
  const [qui, setQui] = useState<string>(etat.moi.user_id);
  const [cats, setCats] = useState<string[]>([]);
  const [assistants, setAssistants] = useState<string[]>(['claude', 'serveur']);
  const [plafond, setPlafond] = useState(20);
  const [jours, setJours] = useState(90);
  const [note, setNote] = useState('');
  const enVigueur = (etat.politiques || []).filter((p: any) => p.en_vigueur);
  const anciennes = (etat.politiques || []).filter((p: any) => !p.en_vigueur).slice(0, 10);
  const executees = (etat.actions || []).filter((a: any) => a.canal === 'politique').slice(0, 15);
  const bascule = (liste: string[], v: string) => (liste.includes(v) ? liste.filter(x => x !== v) : [...liste, v]);
  const coupees = etat.reglages['politiques.actives'] !== true || etat.reglages['execution.active'] !== true;
  return (
    <div className="sc-card" style={carte}>
      <div style={h2}>Autorisations permanentes ({enVigueur.length})</div>
      <div style={{ ...petit, marginBottom: 8 }}>Ce que l’agent fait sans vous demander à chaque fois, dans les bornes fixées ici. Les campagnes commerciales, prix importants, remboursements et dépenses restent confirmés au cas par cas.</div>
      {coupees && <div style={{ ...petit, color: '#8A5B08', marginBottom: 8 }}>En pause : {etat.reglages['execution.active'] !== true ? 'l’exécution des actions est coupée' : 'les autorisations sont suspendues'}. Rien ne part sans confirmation.</div>}
      {enVigueur.map((p: any) => (
        <div key={p.id} style={{ display: 'flex', gap: 10, justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderTop: `1px solid ${T.border}`, flexWrap: 'wrap' }}>
          <div>
            <b>{types.find((x: any) => x.type === p.type_action)?.titre || p.type_action}</b>
            <div style={petit}>
              Au nom de {p.personne} · {p.categories?.length ? p.categories.map((c: string) => LIBELLES_CATEGORIE[c] || c).join(', ') : 'toutes catégories'} · {p.assistants.map((a: string) => LIBELLES_ASSISTANT[a] || a).join(', ')} · {p.plafond_jour} par jour · jusqu’au {date(p.expire_le)}{p.note ? ` · ${p.note}` : ''}
            </div>
          </div>
          <button className="sc-btn" style={plein} disabled={occupe} onClick={() => op({ op: 'politique_revoquer', id: p.id }, 'Retirer cette autorisation ? L’agent redemandera une confirmation à chaque envoi.')}>Retirer</button>
        </div>
      ))}
      {admin && t && (
        <details style={{ borderTop: `1px solid ${T.border}`, paddingTop: 8, marginTop: 4 }}>
          <summary style={{ cursor: 'pointer', fontSize: 14, fontWeight: 600 }}>Donner une autorisation</summary>
          <div style={{ display: 'grid', gap: 10, marginTop: 10, fontSize: 13 }}>
            {types.length > 1 && (
              <label>Action <select className="sc-input" value={type} onChange={e => { setType(e.target.value); setCats([]); }}>{types.map((x: any) => <option key={x.type} value={x.type}>{x.titre}</option>)}</select></label>
            )}
            <label>Au nom de <select className="sc-input" value={qui} onChange={e => setQui(e.target.value)}>{profils.map((p: any) => <option key={p.user_id} value={p.user_id} disabled={p.niveau_max < t.niveau}>{p.libelle}{p.niveau_max < t.niveau ? ` (niveau ${p.niveau_max} < ${t.niveau})` : ''}</option>)}</select></label>
            <div>Catégories <span style={petit}>(aucune cochée = toutes)</span>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 4 }}>{t.categories.map((c: string) => (
                <label key={c}><input type="checkbox" checked={cats.includes(c)} onChange={() => setCats(bascule(cats, c))} /> {LIBELLES_CATEGORIE[c] || c}</label>
              ))}</div>
            </div>
            <div>Assistants
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 4 }}>{Object.keys(LIBELLES_ASSISTANT).map(a => (
                <label key={a}><input type="checkbox" checked={assistants.includes(a)} onChange={() => setAssistants(bascule(assistants, a))} /> {LIBELLES_ASSISTANT[a]}</label>
              ))}</div>
            </div>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              <label>Au plus <input className="sc-input" style={{ width: 80 }} type="number" min={1} max={200} value={plafond} onChange={e => setPlafond(Math.trunc(Number(e.target.value)))} /> par jour</label>
              <label>Pendant <input className="sc-input" style={{ width: 80 }} type="number" min={1} max={365} value={jours} onChange={e => setJours(Math.trunc(Number(e.target.value)))} /> jours</label>
            </div>
            <label>Note <input className="sc-input" style={{ width: '100%' }} maxLength={300} value={note} onChange={e => setNote(e.target.value)} placeholder="ex. retards de préparation pendant les fêtes" /></label>
            <button className="sc-btn sc-btn-primary" style={plein} disabled={occupe || !assistants.length}
                    onClick={async () => { const d = await op({ op: 'politique_creer', type_action: t.type, user_id: qui, categories: cats, assistants, plafond_jour: plafond, jours, note }, `Autoriser « ${t.titre} » sans confirmation unitaire, ${plafond} par jour au plus, pendant ${jours} jours ?`); if (d) { setCats([]); setNote(''); } }}>
              Autoriser
            </button>
          </div>
        </details>
      )}
      {!!executees.length && (
        <details style={{ borderTop: `1px solid ${T.border}`, paddingTop: 6, marginTop: 6 }}>
          <summary style={{ cursor: 'pointer', fontSize: 13 }}>Exécutées sous autorisation ({executees.length} dernières)</summary>
          {executees.map((a: any) => <div key={a.id} style={{ ...petit, padding: '3px 0' }}>{date(a.execute_le || a.confirme_le)} · {a.statut === 'executee' ? '✓' : '✗'} {a.resume}{a.erreur ? ` — ${a.erreur}` : ''}</div>)}
        </details>
      )}
      {!!anciennes.length && (
        <details style={{ paddingTop: 6 }}>
          <summary style={{ cursor: 'pointer', ...petit }}>Retirées ou expirées ({anciennes.length})</summary>
          {anciennes.map((p: any) => <div key={p.id} style={{ ...petit, padding: '3px 0' }}>{p.type_action} · {p.personne} · {p.revoque_le ? `retirée le ${date(p.revoque_le)}` : `expirée le ${date(p.expire_le)}`}</div>)}
        </details>
      )}
    </div>
  );
}

function Profils({ etat, admin, occupe, op, carte, h2, petit }: any) {
  const [nouveau, setNouveau] = useState('');
  const sansProfil = (etat.comptes_admin || []).filter((c: any) => !etat.profils.some((p: any) => p.user_id === c.user_id));
  const enregistrer = (p: any, changement: Record<string, unknown>) =>
    op({ op: 'profil', user_id: p.user_id, libelle: p.libelle, niveau_max: p.niveau_max, domaines: p.domaines, outils_interdits: p.outils_interdits, actif: p.actif, ...changement });
  return (
    <div className="sc-card" style={carte}>
      <div style={h2}>Profils</div>
      {!etat.profils.length && <div style={petit}>Aucun profil : aucun compte ne peut encore connecter un assistant.</div>}
      {etat.profils.map((p: any) => (
        <div key={p.user_id} style={{ padding: '10px 0', borderTop: `1px solid ${T.border}` }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <b>{p.libelle}</b> <span style={petit}>{p.email_masque}</span>
            {admin ? (
              <>
                <select className="sc-input" style={{ width: 'auto' }} value={p.niveau_max} disabled={occupe} onChange={e => enregistrer(p, { niveau_max: Number(e.target.value) })}>
                  {NIVEAUX.map((n, i) => <option key={i} value={i}>{i} — {n}</option>)}
                </select>
                <label style={{ fontSize: 13 }}><input type="checkbox" checked={p.actif} disabled={occupe} onChange={e => enregistrer(p, { actif: e.target.checked })} /> actif</label>
              </>
            ) : <span style={petit}>niveau {p.niveau_max} — {NIVEAUX[p.niveau_max]} · {p.actif ? 'actif' : 'inactif'}</span>}
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
            {Object.entries(DOMAINES).map(([k, lib]) => (
              <label key={k} style={{ fontSize: 12 }}>
                <input type="checkbox" checked={p.domaines.includes(k)} disabled={!admin || occupe}
                       onChange={e => enregistrer(p, { domaines: e.target.checked ? [...p.domaines, k] : p.domaines.filter((x: string) => x !== k) })} /> {lib}
              </label>
            ))}
          </div>
        </div>
      ))}
      {admin && sansProfil.length > 0 && (
        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <input className="sc-input" style={{ width: 160 }} placeholder="Prénom (ex. Victoria)" value={nouveau} onChange={e => setNouveau(e.target.value)} />
          {sansProfil.map((c: any) => (
            <button key={c.user_id} className="sc-btn" disabled={occupe || nouveau.trim().length < 2}
                    onClick={() => op({ op: 'profil', user_id: c.user_id, libelle: nouveau.trim(), niveau_max: 1, actif: false }).then(() => setNouveau(''))}>
              Créer pour {c.email_masque}
            </button>
          ))}
          <div style={{ ...petit, width: '100%' }}>Un profil est créé inactif, en lecture : l’activer et choisir son niveau ensuite.</div>
        </div>
      )}
    </div>
  );
}
