import type { Tache } from '@/lib/growth/types';
import { configMcp } from '../config';

/* Tâche « mcp.agent_cycle » du moteur AGT dans l'orchestrateur Growth
   (migration 502 : moteur et tâche désactivés, simulation). La simulation
   vient du moteur, comme pour tous les moteurs Growth : le titulaire la
   coupe dans l'écran Croissance quand il veut que l'agent agisse.
   Imports paresseux : le registre Growth charge ce fichier ; le MCP (ses
   outils importent des routes Growth) n'est chargé qu'à l'exécution, pour
   ne pas créer de cycle d'import. */

const cycle: Tache = async (ctx) => {
  const config = configMcp();
  if (!config.actif) return { statut: 'ignoré', message: 'Serveur MCP éteint (MCP_ACTIF).' };
  const [{ supabaseAdmin }, { magasinSupabase }, { cycleAgent }, { administrateursMcp }, { creerPont }] = await Promise.all([
    import('@/lib/supabase'), import('../magasin-supabase'), import('./orchestrateur'), import('../administration'), import('../pont'),
  ]);
  const b = await cycleAgent({
    magasin: magasinSupabase,
    mcp: supabaseAdmin.schema('mcp'),
    db: supabaseAdmin,
    config,
    maintenant: ctx.maintenant,
    simulation: ctx.simulation,
    administrateurs: administrateursMcp(),
    pontPour: creerPont,
    async envoyerRapport(destinataires, objet, html) {
      const { envoyer } = await import('@/lib/mail-send');
      await envoyer({ to: destinataires.join(', '), subject: objet, html, signer: false });
    },
  });
  return { statut: b.statut, message: b.message, compteurs: b.compteurs };
};

export const TACHES_AGENT: Record<string, Tache> = { 'mcp.agent_cycle': cycle };
