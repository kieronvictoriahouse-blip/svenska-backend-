import type { User } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { marquerRequeteInterne } from './pont-contexte';
import type { Acteur, AppelRoute, Pont, RouteHandler } from './types';

/* Appelle une route admin existante dans le processus, au nom de
   l'acteur MCP (voir pont-contexte.ts). Seules les routes importées
   explicitement par les outils sont joignables : aucune adresse n'est
   construite à partir d'un argument d'outil. */

const ORIGINE_INTERNE = 'http://mcp.interne';

export function utilisateurSynthetique(a: Acteur): User {
  return {
    id: a.userId,
    /* Les routes tracent leurs décisions avec `user.email || user.id` :
       « mcp:Kieron » dit qui et par quel canal, et n'est pas une adresse
       (aucun envoi ne peut partir vers elle). */
    email: `mcp:${(a.libelle || 'inconnu').replace(new RegExp('[^\\p{L}\\p{N} ._-]', 'gu'), '').slice(0, 40)}`,
    app_metadata: { role: 'admin', provider: 'mcp' },
    user_metadata: { mcp: true, client: a.clientId },
    aud: 'mcp',
    created_at: new Date(0).toISOString(),
  } as unknown as User;
}

export function creerPont(acteur: Acteur): Pont {
  const utilisateur = utilisateurSynthetique(acteur);
  return {
    async appeler(handler: RouteHandler, appel: AppelRoute) {
      const url = new URL(appel.chemin, ORIGINE_INTERNE);
      for (const [k, v] of Object.entries(appel.query || {})) {
        if (v !== null && v !== undefined && v !== '') url.searchParams.set(k, String(v));
      }
      const methode = appel.methode || 'GET';
      const req = new NextRequest(url, {
        method: methode,
        headers: {
          // Présent pour les routes qui distinguent « vue admin » sur l'en-tête ;
          // sa valeur n'est jamais lue : requireAuth reconnaît l'objet requête.
          authorization: 'Bearer interne-mcp',
          'content-type': 'application/json',
          'x-mcp-interne': '1',
        },
        body: methode === 'GET' ? undefined : JSON.stringify(appel.corps ?? {}),
      });
      marquerRequeteInterne(req, utilisateur);
      const res = await handler(req, { params: appel.params || {} });
      const texte = await res.text();
      let json: any = null;
      try { json = texte ? JSON.parse(texte) : null; } catch { json = { brut: texte.slice(0, 500) }; }
      return { statut: res.status, json };
    },
  };
}
