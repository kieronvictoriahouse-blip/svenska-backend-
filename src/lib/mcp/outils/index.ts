import { schemaFerme } from '../schema';
import type { Outil } from '../types';
import { outilsAchats } from './achats';
import { outilsAgent } from './agent';
import { outilsActions } from './actions';
import { outilsApprovisionnement } from './approvisionnement';
import { outilsCatalogue } from './catalogue';
import { outilsCommandes } from './commandes';
import { outilsConversion } from './conversion';
import { outilsCroissance } from './croissance';
import { outilsDirection } from './direction';
import { outilsFinance } from './finance';
import { outilsInfra } from './infra';
import { outilsMarche } from './marche';
import { outilsMarketing } from './marketing';
import { outilsMemoire } from './memoire';
import { outilsOffresContenu } from './offres-contenu';
import { outilsPilotage } from './pilotage';
import { outilsServiceClient } from './service-client';
import { outilsSocial } from './social';
import { outilsStocks } from './stocks';

/* Registre des outils (contrat mcp-sc/1). Ajouter un outil = l'ajouter à
   son module ; retirer ou renommer un outil change le contrat (version
   majeure). Le registre refuse au chargement un nom dupliqué ou un schéma
   d'entrée ouvert (propriétés inconnues, texte ou liste sans borne). */

export const OUTILS: readonly Outil[] = [
  ...outilsDirection, ...outilsCommandes, ...outilsServiceClient, ...outilsCatalogue, ...outilsOffresContenu, ...outilsStocks, ...outilsAchats, ...outilsApprovisionnement,
  ...outilsFinance, ...outilsCroissance, ...outilsMarketing, ...outilsMarche, ...outilsConversion, ...outilsInfra, ...outilsActions, ...outilsAgent, ...outilsMemoire, ...outilsSocial, ...outilsPilotage,
];

export function verifierRegistre(outils: readonly Outil[] = OUTILS): string[] {
  const erreurs: string[] = [];
  const vus = new Set<string>();
  for (const o of outils) {
    if (!/^[a-z][a-z0-9_]{2,63}$/.test(o.nom)) erreurs.push(`${o.nom} : nom invalide`);
    if (vus.has(o.nom)) erreurs.push(`${o.nom} : nom dupliqué`);
    vus.add(o.nom);
    if (o.niveau === 1 && !o.lectureSeule && o.nom !== 'direction_question') erreurs.push(`${o.nom} : niveau 1 non lecture seule`);
    if (o.niveau >= 3 && o.lectureSeule) erreurs.push(`${o.nom} : niveau ${o.niveau} déclaré lecture seule`);
    if (o.description.length > 1200) erreurs.push(`${o.nom} : description trop longue`);
    for (const e of schemaFerme(o.entree, o.nom)) erreurs.push(e);
  }
  return erreurs;
}

const ERREURS = verifierRegistre();
if (ERREURS.length) throw new Error('Registre MCP invalide : ' + ERREURS.join(' ; '));

export const OUTILS_PAR_NOM: ReadonlyMap<string, Outil> = new Map(OUTILS.map(o => [o.nom, o]));
