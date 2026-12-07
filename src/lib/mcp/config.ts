/* ═══════════════════════════════════════════════════════════════════
   MCP « AI Control Center » — configuration

   Le serveur est éteint tant que MCP_ACTIF ≠ '1' : la route répond 404,
   les métadonnées OAuth aussi. MCP_ORIGINE fixe l'identifiant canonique
   de la ressource (RFC 8707) : jamais déduit de l'en-tête Host, qu'un
   client peut choisir. Production et recette ont chacune leur base, donc
   leurs propres jetons : un jeton de recette ne vaut rien en production.
   ═══════════════════════════════════════════════════════════════════ */

export const VERSION_SERVEUR = '1.0.0';
export const VERSION_CONTRAT = 'mcp-sc/1';

/** Versions du protocole MCP acceptées, la plus récente d'abord. */
export const VERSIONS_PROTOCOLE = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;

export type Niveau = 0 | 1 | 2 | 3 | 4;

/** Portées OAuth → niveau d'accès. */
export const PORTEES: Record<string, Niveau> = {
  'mcp:lecture': 1,
  'mcp:preparation': 2,
  'mcp:execution': 3,
  'mcp:administration': 4,
};
/* Données financières (coûts d'achat, marges, contributions, trésorerie,
   résultats) : portée À PART, jamais comprise dans un niveau. Accordée
   seulement si l'assistant la demande, que la personne la coche à l'écran
   de consentement (décochée par défaut) et que son profil a le domaine
   finance. Décision du titulaire : réservé aux assistants qu'il autorise
   nommément. */
export const PORTEE_FINANCE = 'mcp:finance';
export const PORTEES_LISTE = Object.keys(PORTEES).concat(PORTEE_FINANCE);

export function aFinance(scope: string | null | undefined): boolean {
  return String(scope || '').split(/\s+/).indexOf(PORTEE_FINANCE) >= 0;
}

export const LIBELLES_NIVEAU: Record<number, string> = {
  0: 'Aucun accès',
  1: 'Lecture',
  2: 'Préparation',
  3: 'Exécution',
  4: 'Administration',
};

export function porteePourNiveau(n: number): string {
  return Object.keys(PORTEES).filter(p => PORTEES[p] <= n).join(' ');   // jamais mcp:finance
}

export function niveauDePortee(scope: string | null | undefined): Niveau {
  let n: Niveau = 0;
  for (const p of String(scope || '').split(/\s+/)) {
    const v = PORTEES[p];
    if (v !== undefined && v > n) n = v;
  }
  return n;
}

export const DUREES = {
  demandeSecondes: 600,          // écran de consentement
  codeSecondes: 120,             // code d'autorisation
  accesSecondes: 3600,           // jeton d'accès
  rafraichissementJours: 30,     // jeton de rafraîchissement (rotation)
  personnelJoursMax: 90,         // jeton personnel (API, Claude Code sans navigateur)
};

/* Adresses de retour autorisées à l'inscription dynamique (RFC 7591) :
   les assistants connus, et la boucle locale (Claude Code, Claude
   Desktop, MCP Inspector). Un code ne part jamais ailleurs. */
export const HOTES_RETOUR = ['claude.ai', 'claude.com', 'chatgpt.com', 'chat.openai.com', 'platform.openai.com'];
export const HOTES_BOUCLE = ['localhost', '127.0.0.1', '[::1]'];

/* Documents d'identité de client (CIMD) : lus seulement sur ces hôtes,
   en HTTPS, sans redirection, 16 Ko au plus. */
export const HOTES_CIMD = ['claude.ai', 'claude.com', 'chatgpt.com', 'openai.com'];

export type ConfigMcp = { actif: boolean; origine: string | null; ressource: string | null; originesNavigateur: string[] };

export function configMcp(env: Record<string, string | undefined> = process.env): ConfigMcp {
  const brute = (env.MCP_ORIGINE || '').trim().replace(/\/+$/, '');
  let origine: string | null = null;
  try {
    const u = new URL(brute);
    const local = HOTES_BOUCLE.includes(u.hostname);
    if ((u.protocol === 'https:' || (local && u.protocol === 'http:')) && u.pathname === '/' && !u.search && !u.hash) origine = u.origin;
  } catch { origine = null; }
  const actif = env.MCP_ACTIF === '1' && origine !== null;
  const originesNavigateur = (env.MCP_ORIGINES_NAVIGATEUR || '').split(',').map(s => s.trim()).filter(Boolean);
  return { actif, origine, ressource: origine ? origine + '/api/mcp' : null, originesNavigateur };
}

/** Assistant reconnu à partir de l'adresse de retour (affichage et statistiques seulement). */
export function assistantDeRetour(uris: string[]): 'claude' | 'chatgpt' | 'autre' {
  for (const u of uris) {
    try {
      const h = new URL(u).hostname;
      if (h === 'claude.ai' || h === 'claude.com') return 'claude';
      if (h === 'chatgpt.com' || h.endsWith('openai.com')) return 'chatgpt';
    } catch { /* ignoré */ }
  }
  return 'autre';
}
