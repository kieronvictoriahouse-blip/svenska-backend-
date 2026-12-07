'use client';

import { useEffect, useState } from 'react';
import { T, BADGE, type BadgeTone } from '@/lib/admin-theme';
import { adminFetch } from '@/lib/auth-client';
import type { Decision, EtatDrapeau, Statut, etatDrapeaux } from '@/lib/conversion/drapeaux';

export type InterrupteurVu = {
  code: string; actif: boolean; motif: string | null; decision_allumage?: string | null; modifie_par: string | null; modifie_le: string | null;
  cle_technique: boolean; vitrine?: boolean; activable: boolean; effective: boolean;
};
export type JournalVu = { code: string; actif: boolean; avant: boolean | null; motif: string | null; par: string; le: string };
type Reponse = ReturnType<typeof etatDrapeaux> & { lu_le: string; interrupteurs?: InterrupteurVu[]; journal?: JournalVu[]; moi?: string | null };
type Chargement = { etat: 'en_cours' } | { etat: 'pret'; data: Reponse } | { etat: 'erreur' };
export type Basculer = (code: string, actif: boolean, motif: string) => Promise<string | null>;

const DECISIONS: Record<Decision, { texte: string; ton: BadgeTone }> = {
  en_service: { texte: 'En service', ton: 'green' },
  go: { texte: 'GO', ton: 'green' },
  go_conditions: { texte: 'GO sous conditions', ton: 'amber' },
  no_go: { texte: 'NO-GO', ton: 'gray' },
  interdit: { texte: 'Interdit en production', ton: 'red' },
};

const STATUTS: Record<Statut, { texte: string; ton: BadgeTone }> = {
  active: { texte: 'Allumée', ton: 'green' },
  coupee: { texte: 'Coupée', ton: 'gray' },
  partielle: { texte: 'Incomplète', ton: 'orange' },
  sans_drapeau: { texte: 'Sans drapeau', ton: 'blue' },
  vitrine: { texte: 'Réglée sur la vitrine', ton: 'blue' },
};

const ROLES = { activation: 'interrupteur', secret: 'clé', reglage: 'réglage', recette: 'recette' } as const;

const CSS = `
  .pc-drapeaux { margin-bottom: 14px; }
  .pc-drapeaux h2 { margin: 0; font-size: 17px; color: ${T.ink}; }
  .pc-drapeaux > p, .pc-drapeaux summary + p { margin: 7px 0 0; color: ${T.text2}; font-size: 13px; }
  .pc-drapeaux ol { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 8px; }
  .pc-drapeau { padding: 10px; border: 1px solid ${T.border}; border-radius: 8px; background: ${T.surfaceAlt}; min-width: 0; }
  .pc-drapeau-tete { display: flex; gap: 6px 10px; align-items: baseline; justify-content: space-between; flex-wrap: wrap; }
  .pc-drapeau-tete strong { font-size: 13.5px; color: ${T.ink}; }
  .pc-pastilles { display: flex; gap: 6px; flex-wrap: wrap; }
  .pc-pastille { font-size: 11.5px; font-weight: 600; padding: 2px 8px; border-radius: 999px; white-space: nowrap; }
  .pc-drapeau p { margin: 6px 0 0; font-size: 12.5px; color: ${T.text2}; }
  .pc-drapeau ul { margin: 6px 0 0; padding: 0; list-style: none; display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; }
  .pc-drapeau code { font-size: 11.5px; overflow-wrap: anywhere; }
  .pc-drapeau .pc-alerte { color: ${BADGE.red.fg}; font-weight: 600; }
  .pc-inter { margin-top: 8px; display: flex; gap: 6px 8px; align-items: center; flex-wrap: wrap; font-size: 12.5px; }
  .pc-inter input { flex: 1 1 220px; min-width: 0; font-size: 12.5px; padding: 5px 8px; border: 1px solid ${T.border}; border-radius: 6px; }
  .pc-journal { margin-top: 14px; font-size: 12.5px; color: ${T.text2}; }
  .pc-journal li { padding: 4px 0; border-top: 1px solid ${T.border}; }
`;

function Pastille({ texte, ton }: { texte: string; ton: BadgeTone }) {
  return <span className="pc-pastille" style={{ background: BADGE[ton].bg, color: BADGE[ton].fg }}>{texte}</span>;
}

function marque(c: EtatDrapeau['cles'][number]) {
  if (!c.present) return 'absente';
  if (c.role === 'recette') return 'posée';
  if (c.role === 'activation') return c.conforme ? 'activée' : c.enRecette ? 'mode test' : 'valeur non reconnue';
  return c.conforme ? 'présente' : c.role === 'secret' ? 'trop courte' : 'illisible';
}

const date = (s: string | null) => (s ? new Date(s).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—');

/** Auteur d'un changement : l'identifiant du compte est gardé, jamais l'e-mail. */
const qui = (par: string | null, moi?: string | null) => (!par ? '—' : moi && par === moi ? 'vous' : `un autre compte (${par.slice(0, 8)})`);

function etiquette(i: InterrupteurVu) {
  if (i.effective) return { texte: 'Active (deux clés)', ton: 'green' as BadgeTone };
  if (!i.actif) return { texte: 'Interrupteur éteint', ton: 'gray' as BadgeTone };
  if (!i.cle_technique) return { texte: 'Interrupteur allumé, clé technique absente', ton: 'orange' as BadgeTone };
  return { texte: 'Allumé sous une autre décision : sans effet', ton: 'orange' as BadgeTone };
}

/** Interrupteur commercial (clé 2) d'une fonction. */
function Interrupteur({ i, basculer, moi }: { i: InterrupteurVu; basculer?: Basculer; moi?: string | null }) {
  const [motif, setMotif] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [envoi, setEnvoi] = useState(false);
  const agir = async (actif: boolean) => {
    if (!basculer) return;
    setEnvoi(true);
    setMessage(await basculer(i.code, actif, motif));
    setEnvoi(false);
  };
  return (
    <div className="pc-inter">
      <Pastille {...etiquette(i)} />
      {i.modifie_le && <span>par {qui(i.modifie_par, moi)} le {date(i.modifie_le)}{i.motif ? ` : ${i.motif}` : ''}</span>}
      {i.actif && !i.effective && i.cle_technique && <span>La décision a changé depuis l’allumage : éteignez, puis rallumez avec un nouveau motif si elle le permet.</span>}
      {basculer && !i.actif && i.activable && (
        <>
          <input aria-label={`Motif d’activation : ${i.code}`} placeholder="Motif écrit (10 caractères au moins)" value={motif} onChange={e => setMotif(e.target.value)} />
          <button className="sc-btn sc-btn-secondary" disabled={envoi || motif.trim().length < 10} onClick={() => agir(true)}>Allumer</button>
        </>
      )}
      {basculer && !i.actif && !i.activable && <span>Allumage impossible : {i.cle_technique ? 'décision NO-GO' : 'clé technique absente'}.</span>}
      {basculer && i.actif && <button className="sc-btn sc-btn-secondary" disabled={envoi} onClick={() => agir(false)}>Éteindre</button>}
      {i.vitrine && <span>La vitrine suit sous 2 minutes au plus (cache).</span>}
      {message && <span role="status" className="pc-alerte">{message}</span>}
    </div>
  );
}

export function DrapeauxConversionVue({ data, basculer }: { data: Reponse; basculer?: Basculer }) {
  const alertes = data.drapeaux.reduce((n, d) => n + d.alertes.length, 0);
  const inter = new Map((data.interrupteurs || []).map(i => [i.code, i]));
  return (
    <>
      <p>
        Environnement : <strong>{data.environnement}</strong>. Une fonction n’est active qu’avec deux clés : la variable technique, posée
        par Growth après la recette, et l’interrupteur ci-dessous, journalisé. On n’allume qu’une fonction GO, avec un motif écrit ;
        on peut toujours éteindre. Aucune valeur de variable n’est affichée, seulement sa présence.
        {alertes > 0 && <> <span className="pc-alerte">{alertes} point{alertes > 1 ? 's' : ''} à vérifier.</span></>}
      </p>
      <ol>
        {data.drapeaux.map((d) => (
          <li key={d.code} className="pc-drapeau">
            <div className="pc-drapeau-tete">
              <strong>{d.n}. {d.fonction}</strong>
              <span className="pc-pastilles">
                <Pastille {...STATUTS[d.statut]} />
                <Pastille {...DECISIONS[d.decision]} />
              </span>
            </div>
            {(d.cles.length > 0 || d.vitrine.length > 0) && (
              <ul aria-label="Variables">
                {d.cles.map((c) => <li key={c.nom}><code>{c.nom}</code> ({ROLES[c.role]}) : {marque(c)}</li>)}
                {d.vitrine.map((v) => <li key={v}><code>{v}</code> (vitrine) : à lire dans js/app.js</li>)}
              </ul>
            )}
            <p>{d.motif}</p>
            {d.dependances !== '—' && <p>Dépend de : {d.dependances}</p>}
            {d.alertes.map((a) => <p key={a} className="pc-alerte">{a}</p>)}
            {inter.get(d.code) && <Interrupteur i={inter.get(d.code)!} basculer={basculer} moi={data.moi} />}
          </li>
        ))}
      </ol>
      {data.journal && (
        <div className="pc-journal">
          <strong>Journal des interrupteurs</strong>
          {data.journal.length === 0 ? <p>Aucun changement.</p> : (
            <ul style={{ listStyle: 'none', padding: 0, margin: '6px 0 0' }}>
              {data.journal.map((j, k) => (
                <li key={k}>{date(j.le)} · {j.code} · {j.actif ? 'allumé' : 'éteint'} par {qui(j.par, data.moi)}{j.motif ? ` : ${j.motif}` : ''}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
}

export default function DrapeauxConversion() {
  const [chargement, setChargement] = useState<Chargement>({ etat: 'en_cours' });
  const [tour, setTour] = useState(0);

  useEffect(() => {
    const controle = new AbortController();
    adminFetch('/api/admin/conversion-drapeaux', { signal: controle.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error('indisponible');
        const data = await res.json() as Reponse;
        if (!controle.signal.aborted) setChargement({ etat: 'pret', data });
      })
      .catch(() => { if (!controle.signal.aborted) setChargement({ etat: 'erreur' }); });
    return () => controle.abort();
  }, [tour]);

  const basculer: Basculer = async (code, actif, motif) => {
    try {
      const res = await adminFetch('/api/admin/conversion-drapeaux', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, actif, motif }),
      });
      const r = await res.json().catch(() => ({}));
      if (!res.ok || !r?.ok) return r?.erreur || r?.error || 'Changement refusé';
      setTour(t => t + 1);
      return null;
    } catch {
      return 'Réseau indisponible';
    }
  };

  return (
    <section className="sc-card sc-card-pad pc-drapeaux">
      <style>{CSS}</style>
      <h2>Fonctions du Conversion Engine</h2>
      {chargement.etat === 'en_cours' && <p role="status">Lecture des drapeaux…</p>}
      {chargement.etat === 'erreur' && <p role="status">État des drapeaux indisponible.</p>}
      {chargement.etat === 'pret' && <DrapeauxConversionVue data={chargement.data} basculer={basculer} />}
    </section>
  );
}
