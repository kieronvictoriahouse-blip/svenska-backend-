/* robots.txt (RFC 9309), lu avant toute page d'un concurrent.

   - Groupe retenu : celui qui nomme notre robot, sinon « * ».
   - Règle la plus longue qui correspond au chemin ; à égalité, Allow.
   - Crawl-delay respecté (jamais moins que le délai fixé en base).
   - Fichier absent (4xx) : tout est permis ; serveur en erreur (5xx) ou
     injoignable : rien n'est lu (RFC 9309, § 2.3.1). */

export type RobotsLu = { lisible: boolean; autorise: (chemin: string) => boolean; delaiS: number | null; resume: string };

type Regle = { autorise: boolean; motif: string };
type Groupe = { agents: string[]; regles: Regle[]; delai: number | null };

function motifVersRegExp(motif: string): RegExp {
  const fin = motif.endsWith('$');
  const corps = (fin ? motif.slice(0, -1) : motif).split('*')
    .map(p => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp('^' + corps + (fin ? '$' : ''));
}

export function lireRobots(texte: string, agent: string): RobotsLu {
  const groupes: Groupe[] = [];
  let courant: Groupe | null = null;
  let dansAgents = false;
  for (const brute of texte.replace(/\r\n?/g, '\n').split('\n')) {
    const ligne = brute.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(ligne);
    if (!m) continue;
    const cle = m[1].toLowerCase();
    const valeur = m[2].trim();
    if (cle === 'user-agent') {
      if (!courant || !dansAgents) { courant = { agents: [], regles: [], delai: null }; groupes.push(courant); }
      courant.agents.push(valeur.toLowerCase());
      dansAgents = true;
      continue;
    }
    dansAgents = false;
    if (!courant) continue;
    if (cle === 'allow' || cle === 'disallow') {
      if (valeur === '') continue; // « Disallow: » vide = tout permis
      courant.regles.push({ autorise: cle === 'allow', motif: valeur });
    } else if (cle === 'crawl-delay') {
      const d = Number(valeur.replace(',', '.'));
      if (Number.isFinite(d) && d >= 0) courant.delai = d;
    }
  }
  /* Correspondance sur le jeton produit seul (RFC 9309, § 2.2.1), sans
     tenir compte de la casse : « MIE-Veille/1.0 (+https://…) » donne
     « mie-veille ». Le reste de l'en-tête (version, adresse de contact)
     ne doit pas faire retenir un groupe « https » ou « www ». */
  const jeton = (s: string) => s.trim().split(/[\s/(]/)[0].toLowerCase();
  const nom = jeton(agent);
  const nommes = groupes.filter(g => g.agents.some(a => a !== '*' && nom !== '' && jeton(a) === nom));
  const retenus = nommes.length ? nommes : groupes.filter(g => g.agents.includes('*'));
  const regles = retenus.flatMap(g => g.regles).map(r => ({ ...r, re: motifVersRegExp(r.motif) }));
  const delais = retenus.map(g => g.delai).filter((d): d is number => d !== null);
  const delaiS = delais.length ? Math.max(...delais) : null;
  const autorise = (chemin: string) => {
    let meilleure: { autorise: boolean; longueur: number } | null = null;
    for (const r of regles) {
      if (!r.re.test(chemin)) continue;
      const longueur = r.motif.length;
      if (!meilleure || longueur > meilleure.longueur || (longueur === meilleure.longueur && r.autorise)) meilleure = { autorise: r.autorise, longueur };
    }
    return meilleure ? meilleure.autorise : true;
  };
  const interdits = regles.filter(r => !r.autorise).map(r => r.motif);
  const resume = `${nommes.length ? 'groupe nommé' : retenus.length ? 'groupe *' : 'aucun groupe'} ; ${interdits.length} interdiction${interdits.length > 1 ? 's' : ''}${interdits.length ? ` (${interdits.slice(0, 4).join(', ')}${interdits.length > 4 ? '…' : ''})` : ''}${delaiS !== null ? ` ; délai ${delaiS} s` : ''}`;
  return { lisible: true, autorise, delaiS, resume: resume.slice(0, 300) };
}

/** Réponse HTTP du robots.txt → règles (RFC 9309 pour les codes d'erreur). */
export function robotsDepuisStatut(statut: number, texte: string, agent: string): RobotsLu {
  if (statut >= 200 && statut < 300) return lireRobots(texte, agent);
  if (statut >= 400 && statut < 500) return { lisible: true, autorise: () => true, delaiS: null, resume: `robots.txt absent (HTTP ${statut}) : tout est permis` };
  return { lisible: false, autorise: () => false, delaiS: null, resume: `robots.txt injoignable (HTTP ${statut}) : aucune page lue` };
}
