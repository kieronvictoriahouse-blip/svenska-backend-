/* ═══════════════════════════════════════════════════════════════
   MIE — TEXTE LIBRE SANS DONNÉE PERSONNELLE

   Les suggestions clients (« suggérer un produit ») et les requêtes
   Search Console sont du texte libre. Avant d'en garder le libellé dans
   growth.market_signal_points (conservé durablement), une ligne qui
   pourrait contenir une donnée personnelle est ÉCARTÉE en entier : sa
   clé normalisée en dérive aussi, on ne peut donc pas la garder seule
   (contre-revue Growth du 07/12/2026).

   Règle volontairement large, pour du texte de 300 caractères au plus :
     · un « @ » (adresse e-mail, identifiant) ;
     · 8 chiffres ou plus au total : téléphone sous toutes ses formes,
       IBAN (tout IBAN en compte au moins 8), numéro de commande ou de
       carte. Un code-barres aussi : perte acceptée.
   Un nom de personne ne se reconnaît pas ainsi : le formulaire ne
   demande qu'un nom de produit. La règle reste plus stricte que celle
   de la passerelle IA (Growth, `src/lib/ia/confidentialite.ts`) : celle-ci
   laisse passer, par exemple, un numéro international écrit sans « + »
   ni « 00 » (46701234567) ou un IBAN en minuscules (vérifié le 7/12).
   ═══════════════════════════════════════════════════════════════ */

/** Vrai si le texte peut être gardé tel quel ; faux s'il faut écarter la ligne. */
export function texteSansDonneePersonnelle(texte: unknown): boolean {
  const t = String(texte ?? '');
  if (t.includes('@') || t.includes('＠')) return false;
  if ((t.match(/\d/g) || []).length >= 8) return false;
  return true;
}
