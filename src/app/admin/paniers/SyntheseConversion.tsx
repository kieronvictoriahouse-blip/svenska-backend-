'use client';

import { useEffect, useState } from 'react';
import { T } from '@/lib/admin-theme';
import { adminFetch } from '@/lib/auth-client';
import type { synthetiserCohortePaniers } from '@/lib/conversion/cohorte-paniers';
import type { lirePeriodeSynthese, synthetiserCommandes } from '@/lib/conversion/synthese-commandes';
import { depuisMinor, formatMontant, jourParis } from '@/lib/devise';

type Synthese = ReturnType<typeof synthetiserCommandes> & {
  periode: NonNullable<ReturnType<typeof lirePeriodeSynthese>>;
  cohorte?: ReturnType<typeof synthetiserCohortePaniers> | null;
  isTest?: boolean;
};
type Groupe = Synthese['canaux'][number];
type Mesure = Groupe['montantsParDevise'][number]['totalCommandeActuelTtc'];
type Chargement = { etat: 'en_cours' } | { etat: 'pret'; data: Synthese } | { etat: 'erreur'; message: string };

const PERIODES = [7, 30, 90] as const;
type Duree = typeof PERIODES[number];
const NOMS_CANAUX = { web: 'Web', market: 'Marché', unknown: 'Canal inconnu' } as const;
const FORMAT_JOUR = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeZone: 'UTC' });

const CSS = `
  .pc-synthese { margin-bottom: 14px; }
  .pc-synthese-en-tete { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .pc-synthese h2, .pc-synthese h3 { margin: 0; color: ${T.ink}; }
  .pc-synthese h2 { font-size: 17px; }
  .pc-synthese h3 { font-size: 14px; }
  .pc-synthese h4 { font-size: 12px; margin: 10px 0 0; color: ${T.text2}; }
  .pc-synthese p { margin: 7px 0 0; color: ${T.text2}; font-size: 13px; }
  .pc-synthese-canaux { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 8px; margin-top: 10px; }
  .pc-synthese-canal { min-width: 0; padding: 10px; border: 1px solid ${T.border}; border-radius: 8px; background: ${T.surfaceAlt}; }
  .pc-synthese dl { margin: 5px 0 0; font-size: 13px; }
  .pc-synthese dl > div { display: flex; gap: 5px 8px; justify-content: space-between; flex-wrap: wrap; }
  .pc-synthese dd { margin: 0 0 0 auto; font-variant-numeric: tabular-nums; text-align: right; }
  .pc-synthese small { color: ${T.text2}; }
`;

export function urlSyntheseConversion(jours: Duree, maintenant = new Date()) {
  const to = jourParis(maintenant);
  const debut = Date.parse(`${to}T00:00:00Z`) - jours * 86_400_000;
  const from = new Date(debut).toISOString().slice(0, 10);
  return `/api/admin/conversion-intelligence?${new URLSearchParams({ from, to })}`;
}

function Montant({ nom, mesure, devise }: { nom: string; mesure: Mesure; devise: string }) {
  if (mesure.sommeMinor === null) {
    return <div><dt>{nom}</dt><dd><small>{mesure.renseigne ? 'Somme indisponible' : 'Non documenté'}</small></dd></div>;
  }
  return (
    <div>
      <dt>{nom}</dt>
      <dd>
        {formatMontant(depuisMinor(mesure.sommeMinor, devise), devise)}
        {mesure.manquant > 0 && <><br /><small>{mesure.renseigne} sur {mesure.renseigne + mesure.manquant} documentés</small></>}
      </dd>
    </div>
  );
}

export function SyntheseConversionVue({ data }: { data: Synthese }) {
  const debut = FORMAT_JOUR.format(new Date(data.periode.from));
  const fin = FORMAT_JOUR.format(new Date(data.periode.to));
  const cohorte = data.cohorte;
  const moyenne = cohorte?.contribution.contributionParPanierMinor;
  const devise = cohorte?.contribution.devise;
  return (
    <>
      <p>Commandes créées du {debut} au {fin}, date de fin exclue, heure de Paris.</p>
      <div className="pc-synthese-canaux">
        {data.canaux.map((groupe) => (
          <section className="pc-synthese-canal" key={groupe.canal}>
            <h3>{NOMS_CANAUX[groupe.canal]}</h3>
            <dl>
              <div><dt>Commandes</dt><dd>{groupe.commandes}</dd></div>
              {groupe.commandesLieesATentative > 0 && <div><dt>Rattachées à une tentative</dt><dd>{groupe.commandesLieesATentative}</dd></div>}
              <div><dt>Marquées payées</dt><dd>{groupe.commandesMarqueesPayees}</dd></div>
              <div><dt>Marquées remboursées</dt><dd>{groupe.commandesMarqueesRemboursees}</dd></div>
              {groupe.commandesPayeesSansDevise > 0 && <div><dt>Payées sans devise renseignée</dt><dd>{groupe.commandesPayeesSansDevise}</dd></div>}
            </dl>
            {groupe.montantsParDevise.map((valeurs) => (
              <div key={valeurs.devise}>
                <h4>{valeurs.devise}</h4>
                <dl>
                  <Montant nom="Total TTC enregistré" mesure={valeurs.totalCommandeActuelTtc} devise={valeurs.devise} />
                  <Montant nom="Remboursements enregistrés" mesure={valeurs.remboursementsTtcEnregistres} devise={valeurs.devise} />
                  <Montant nom="Captures Stripe attestées" mesure={valeurs.capturesStripeTtcDocumentees} devise={valeurs.devise} />
                </dl>
              </div>
            ))}
          </section>
        ))}
      </div>
      {data.isTest && <p>Données de recette.</p>}
      {cohorte ? (
        <section className="pc-synthese-canal" style={{ marginTop: 8 }} aria-label="Paniers créés">
          <h3>Cohorte des paniers créés</h3>
          <dl>
            <div><dt>Paniers enregistrés</dt><dd>{cohorte.paniersCrees}</dd></div>
            <div><dt>Paniers avec tentative de paiement</dt><dd>{cohorte.paniersAvecTentative}</dd></div>
            <div><dt>Paniers avec paiement rapproché</dt><dd>{cohorte.paniersPayesRapproches}</dd></div>
            <div><dt>Paniers observés depuis au moins {cohorte.maturationJours} jours</dt><dd>{cohorte.paniersMatures}</dd></div>
            <div><dt>Paniers en observation</dt><dd>{cohorte.paniersRecents}</dd></div>
            <div>
              <dt>Contribution par panier observé</dt>
              <dd>
                {devise && moyenne !== null && moyenne !== undefined
                  ? <>{formatMontant(depuisMinor(moyenne, devise), devise)} <small>({cohorte.contribution.etat})</small></>
                  : 'Indisponible'}
              </dd>
            </div>
            {cohorte.contribution.paniersAvecCoutsManquants > 0 && (
              <div><dt>Paniers payés avec coûts ou règlements incomplets</dt><dd>{cohorte.contribution.paniersAvecCoutsManquants}</dd></div>
            )}
            {cohorte.paniersMaturesNonResolus > 0 && (
              <div><dt>Paniers observés avec paiement à rapprocher</dt><dd>{cohorte.paniersMaturesNonResolus}</dd></div>
            )}
            {cohorte.paniersAvecTentativeSansInscription > 0 && (
              <div><dt>Identifiants de panier avec tentative et sans création enregistrée</dt><dd>{cohorte.paniersAvecTentativeSansInscription}</dd></div>
            )}
          </dl>
        </section>
      ) : <p>Conversion des paniers historiques et contribution indisponibles pour cette période.</p>}
    </>
  );
}

export default function SyntheseConversion() {
  const [jours, setJours] = useState<Duree>(30);
  const [chargement, setChargement] = useState<Chargement>({ etat: 'en_cours' });

  useEffect(() => {
    const controle = new AbortController();
    setChargement({ etat: 'en_cours' });
    async function charger() {
      try {
        const res = await adminFetch(urlSyntheseConversion(jours), { signal: controle.signal });
        if (res.status === 422) {
          if (!controle.signal.aborted) setChargement({ etat: 'erreur', message: 'Période trop volumineuse. Choisissez une période plus courte.' });
          return;
        }
        if (!res.ok) throw new Error('Synthèse indisponible');
        const data = await res.json() as Synthese;
        if (!controle.signal.aborted) setChargement({ etat: 'pret', data });
      } catch {
        if (!controle.signal.aborted) {
          setChargement({ etat: 'erreur', message: 'La synthèse est temporairement indisponible.' });
        }
      }
    }
    void charger();
    return () => controle.abort();
  }, [jours]);

  return (
    <section className="sc-card sc-card-pad pc-synthese" aria-labelledby="pc-synthese-titre">
      {/* Texte brut : en enfant, React échappe « > » en « &gt; » au rendu serveur (sélecteur
          cassé jusqu'à l'hydratation, puis avertissement « Text content did not match »). */}
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="pc-synthese-en-tete">
        <h2 id="pc-synthese-titre">Synthèse des commandes</h2>
        <div className="pc-filtres" role="group" aria-label="Période de la synthèse">
          {PERIODES.map((duree) => (
            <button type="button" className="sc-btn sc-btn-secondary" key={duree} aria-pressed={jours === duree} onClick={() => setJours(duree)}>
              {duree} jours
            </button>
          ))}
        </div>
      </div>
      {chargement.etat === 'en_cours' && <p role="status">Chargement de la synthèse…</p>}
      {chargement.etat === 'erreur' && <p role="status">{chargement.message}</p>}
      {chargement.etat === 'pret' && <SyntheseConversionVue data={chargement.data} />}
    </section>
  );
}
