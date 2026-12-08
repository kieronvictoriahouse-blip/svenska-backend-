/* Textes des initiatives de l'agent serveur, dans la langue de la commande.
   Opérationnels seulement (aucune promotion, aucun code, aucun lien) : ils
   passent le même filtre que les e-mails préparés par un assistant. Pas de
   prénom : l'agent n'en a pas besoin et ne le fige pas dans ses actions. */

export type Langue = 'fr' | 'en' | 'sv';

export function langueDe(l: unknown): Langue {
  const s = String(l || '').toLowerCase().slice(0, 2);
  return s === 'en' || s === 'sv' ? s : 'fr';
}

export function emailRetard(numero: string, lang: unknown): { objet: string; texte: string } {
  switch (langueDe(lang)) {
    case 'en':
      return {
        objet: `Your order ${numero}: a short delay`,
        texte: `Hello,\n\nYour order ${numero} is taking a little longer than planned to prepare. We are doing our best to ship it as soon as possible, and we will send you the tracking number as soon as it leaves.\n\nWe apologise for the delay and thank you for your patience.\n\nKind regards,`,
      };
    case 'sv':
      return {
        objet: `Din beställning ${numero}: en kort försening`,
        texte: `Hej,\n\nDin beställning ${numero} tar lite längre tid än planerat att förbereda. Vi gör vårt bästa för att skicka den så snart som möjligt och skickar spårningsnumret så fort paketet har lämnat oss.\n\nVi ber om ursäkt för förseningen och tackar för ditt tålamod.\n\nVänliga hälsningar,`,
      };
    default:
      return {
        objet: `Votre commande ${numero} : un petit délai`,
        texte: `Bonjour,\n\nVotre commande ${numero} prend un peu plus de temps que prévu à préparer. Nous faisons le nécessaire pour qu’elle parte au plus vite, et nous vous enverrons le numéro de suivi dès son expédition.\n\nToutes nos excuses pour ce délai, et merci de votre patience.\n\nBien cordialement,`,
      };
  }
}
