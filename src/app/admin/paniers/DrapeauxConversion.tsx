'use client';

import { useEffect, useState } from 'react';
import { T, BADGE, type BadgeTone } from '@/lib/admin-theme';
import { adminFetch } from '@/lib/auth-client';
import type { Decision, EtatDrapeau, Statut, etatDrapeaux } from '@/lib/conversion/drapeaux';

type Reponse = ReturnType<typeof etatDrapeaux> & { lu_le: string };
type Chargement = { etat: 'en_cours' } | { etat: 'pret'; data: Reponse } | { etat: 'erreur' };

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

export function DrapeauxConversionVue({ data }: { data: Reponse }) {
  const alertes = data.drapeaux.reduce((n, d) => n + d.alertes.length, 0);
  return (
    <>
      <p>
        Environnement : <strong>{data.environnement}</strong>. Lecture seule : pour allumer ou couper une fonction, Growth pose la variable
        après la recette et l’accord du titulaire. Aucune valeur n’est affichée, seulement sa présence.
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
          </li>
        ))}
      </ol>
    </>
  );
}

export default function DrapeauxConversion() {
  const [chargement, setChargement] = useState<Chargement>({ etat: 'en_cours' });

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
  }, []);

  return (
    <details className="sc-card sc-card-pad pc-drapeaux">
      <style>{CSS}</style>
      <summary><h2 style={{ display: 'inline' }}>Fonctions du Conversion Engine</h2></summary>
      {chargement.etat === 'en_cours' && <p role="status">Lecture des drapeaux…</p>}
      {chargement.etat === 'erreur' && <p role="status">État des drapeaux indisponible.</p>}
      {chargement.etat === 'pret' && <DrapeauxConversionVue data={chargement.data} />}
    </details>
  );
}
