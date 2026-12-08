/* ═══════════════════════════════════════════════════════════════════
   Minimisation des données personnelles et texte de tiers

   Par conception, aucun outil ne renvoie un e-mail, un téléphone, un nom
   complet ou une adresse postale en clair : l'assistant n'en a pas
   besoin pour piloter, et une conversation d'IA n'est pas un lieu de
   conservation. Le texte venant de tiers est nettoyé, borné et étiqueté
   « texte_externe » (donnée, jamais consigne).
   ═══════════════════════════════════════════════════════════════════ */

export function masquerEmail(e: unknown): string | null {
  const s = typeof e === 'string' ? e.trim().toLowerCase() : '';
  const at = s.indexOf('@');
  if (at < 1) return s ? '***' : null;
  const local = s.slice(0, at);
  const domaine = s.slice(at + 1);
  const point = domaine.lastIndexOf('.');
  const tld = point > 0 ? domaine.slice(point) : '';
  return `${local[0]}***@${domaine[0] || ''}***${tld}`;
}

/** « Marie Dupont » → « Marie D. » ; un seul mot → initiale seule. */
export function masquerNom(n: unknown): string | null {
  const s = typeof n === 'string' ? n.trim().replace(/\s+/g, ' ') : '';
  if (!s) return null;
  const mots = s.split(' ');
  if (mots.length === 1) return mots[0][0].toUpperCase() + '.';
  return `${mots[0]} ${mots[mots.length - 1][0].toUpperCase()}.`;
}

/** Garde ville, code postal (2 premiers chiffres) et pays ; jamais la rue. */
export function localiser(adresse: unknown): { ville: string | null; departement: string | null; pays: string | null } | null {
  if (!adresse) return null;
  let a: any = adresse;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { return { ville: null, departement: null, pays: null }; } }
  if (!a || typeof a !== 'object') return null;
  const cp = String(a.postal_code ?? a.postalCode ?? a.zip ?? a.cp ?? '').replace(/\s/g, '');
  return {
    ville: typeof a.city === 'string' ? a.city.slice(0, 60) : (typeof a.ville === 'string' ? a.ville.slice(0, 60) : null),
    departement: /^\d{4,5}$/.test(cp) ? cp.slice(0, 2) : null,
    pays: typeof a.country === 'string' ? a.country.slice(0, 2).toUpperCase() : (typeof a.pays === 'string' ? a.pays.slice(0, 2).toUpperCase() : null),
  };
}

/* Numéro de carte : 15 à 19 chiffres ET clé de Luhn valide. Les codes
   EAN/GTIN (13–14 chiffres) des fiches produit ne sont pas touchés. */
function luhn(chiffres: string): boolean {
  let s = 0;
  for (let i = 0; i < chiffres.length; i++) {
    let d = Number(chiffres[chiffres.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    s += d;
  }
  return s % 10 === 0;
}

/* IBAN : clé ISO 13616 (mod 97 = 1). Sans elle, « SE » suivi de 16 chiffres
   (une référence, un numéro de lot) était pris pour un IBAN (N1 de Supply). */
function ibanValide(brut: string): boolean {
  const s = brut.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const r = s.slice(4) + s.slice(0, 4);
  let reste = 0;
  for (let i = 0; i < r.length; i++) {
    const c = r[i];
    const v = c >= 'A' && c <= 'Z' ? String(c.charCodeAt(0) - 55) : c;
    for (let j = 0; j < v.length; j++) reste = (reste * 10 + Number(v[j])) % 97;
  }
  return reste === 1;
}

/* Clés et jetons : formats réels seulement (préfixe avec tiret bas, JWT à
   trois segments). « sk »/« pk » suivis de lettres (skatteavdrag_…,
   skumtomtar-original-100g, pkg-…) ne sont pas des secrets (N1 de Supply). */
const SECRETS = new RegExp([
  '\\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}',
  '\\bwhsec_[A-Za-z0-9+/=_-]{16,}',
  '\\bsbp_[A-Za-z0-9_-]{16,}',
  '\\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{16,}',
  '\\bsk-(?:ant|proj)-[A-Za-z0-9_-]{16,}',
  '\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}',
  // Contre-audit Conversion : clés Resend, clés d'API Google, jetons d'accès Google OAuth.
  '\\bre_[A-Za-z0-9]{6,}_[A-Za-z0-9]{16,}',
  '\\bAIza[0-9A-Za-z_-]{35}',
  '\\bya29\\.[A-Za-z0-9_-]{20,}',
  // Jetons du MCP : base64url, donc « - » et « _ » partout, y compris en tête (MCP-01 de Conversion).
  '(?<![A-Za-z0-9])sc[aprcs]_[A-Za-z0-9_-]{16,}',
].join('|'), 'g');

const MOTIFS_SENSIBLES: Array<[RegExp, string | ((m: string) => string)]> = [
  // Secrets EN PREMIER (contre-audit Conversion) : sinon un morceau de jeton qui forme un IBAN valide,
  // un numéro Luhn ou un téléphone est remplacé avant, et le reste du jeton reste visible.
  [SECRETS, '[secret]'],
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[e-mail]'],
  // International : « + », indicatif, puis 7 à 12 chiffres séparés au plus par UN espace, point ou tiret.
  // « +1 234.56 - 2 500 € » (un calcul) n'en est pas un (N1 de Supply). Pas de \b devant « + ».
  [/\+\d{1,3}(?:[\s.-]?\d){7,12}\b(?!\s?(?:€|kr|%|[.,]\d))/g, '[téléphone]'],
  [/\b0[1-9](?:[\s.-]?\d{2}){4}\b/g, '[téléphone]'],
  [/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/gi, (m: string) => (ibanValide(m) ? '[iban]' : m)],
  [/\b(?:\d[ -]?){15,19}\b/g, (m: string) => (luhn(m.replace(/\D/g, '')) ? '[numéro]' : m)],
];

/** Retire ce qui ressemble à une donnée personnelle ou à un secret dans un texte libre. */
export function caviarder(s: string): string {
  let t = s;
  for (const [re, rempl] of MOTIFS_SENSIBLES) t = typeof rempl === 'string' ? t.replace(re, rempl) : t.replace(re, rempl);
  return t;
}

/** Texte écrit par un tiers : nettoyé, caviardé, borné, étiqueté. */
export function texteExterne(s: unknown, max = 400): { texte_externe: string } | null {
  if (typeof s !== 'string' || !s.trim()) return null;
  const propre = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '').replace(/\s+/g, ' ').trim();
  const court = Array.from(caviarder(propre)).slice(0, max).join('');
  return { texte_externe: court + (propre.length > max ? '…' : '') };
}

/** Clés jamais renvoyées, quel que soit l'outil (défense en profondeur). */
const CLES_INTERDITES = /^(customer_email|customer_phone|client_email|email|phone|telephone|shipping_address|billing_address|client_address|address|adresse|smtp_pass|password|secret|token|jeton|api_key|stripe_session_id|recovery_token|payment_link_url|iban|bic|chain_hash|chain_prev|sid|client_hash|ip)$/i;

/** Champs de nom de personne : masqués (« Marie D. »), jamais supprimés. */
const CLES_NOM = /^(customer_name|client_name|nom_client|full_name|shipping_name|billing_name|contact_name|recipient_name|destinataire|last_name|nom_famille)$/i;
const IDENTIFIANT = /^(?:[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?)$/i;

/* Champs financiers (décision du titulaire : coûts, marges, contributions,
   dépenses, trésorerie, cotisations, résultats seulement avec la portée
   mcp:finance). La clé est découpée en mots (snake_case et camelCase) ;
   un mot qui commence par l'un de ces radicaux la fait retirer. */
const RADICAUX_FINANCE = ['cout', 'coût', 'cost', 'marge', 'margin', 'contribution', 'tresor', 'trésor', 'treasur', 'benefice', 'bénéfice', 'profit', 'cotisation', 'dette', 'debt', 'budget', 'plancher', 'depense', 'dépense', 'spend', 'cash', 'rentabilit'];
const MOTS_FINANCE = ['fee', 'fees', 'frais', 'charges', 'roi', 'roas', 'cpa', 'summa', 'delsumma'];
// Achats (B1 de Supply) : totaux de ticket, change, minimum de tournée — prix d'achat, jamais prix de vente.
const COMPOSES_FINANCE = ['prix_achat', 'purchase_price', 'unit_price_eur_achat', 'resultat_net', 'resultat_mensuel',
  'total_ocr', 'total_lines', 'goods_eur', 'exchange_rate', 'change_estime', 'change_realise', 'minimum_tournee'];
export function cleFinanciere(cle: string): boolean {
  const mots = cle.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-zà-ÿ0-9]+/).filter(Boolean);
  const joint = mots.join('_');
  // Un prix en couronnes est un prix d'achat (la boutique vend en euros) : prix_sek, prix_max_sek, dernierPrixSek, senaste_pris_sek…
  const prixSek = mots.indexOf('sek') >= 0 && mots.some(m => m === 'prix' || m === 'pris' || m === 'price' || m === 'total');
  return prixSek || COMPOSES_FINANCE.some(c => joint.indexOf(c) >= 0)
    || mots.some(m => MOTS_FINANCE.indexOf(m) >= 0 || RADICAUX_FINANCE.some(r => m.indexOf(r) === 0));
}
export function retirerFinance<T>(v: T, profondeur = 0): T {
  if (profondeur > 14 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(x => retirerFinance(x, profondeur + 1)) as unknown as T;
  const o: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (cleFinanciere(k)) continue;
    // Faits nommés par une clé (« tresorerie.disponible_prudent ») : la valeur de « cle »/« fait » compte aussi : la ligne entière part.
    if ((k === 'cle' || k === 'fait') && typeof x === 'string' && x.split('.').some(cleFinanciere)) return {} as T;
    o[k] = retirerFinance(x, profondeur + 1);
  }
  return o as T;
}

/* Garde de sortie, appliquée par le protocole à la réponse de CHAQUE
   outil (défense en profondeur, en plus du travail de chaque outil) :
   clés interdites retirées, noms masqués, toute chaîne caviardée (sauf
   identifiants et dates, laissés intacts). */
export function protegerSortie<T>(v: T, profondeur = 0): T {
  if (profondeur > 14 || v === null || v === undefined) return v;
  if (typeof v === 'string') return (IDENTIFIANT.test(v) ? v : caviarder(v)) as unknown as T;
  if (typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(x => protegerSortie(x, profondeur + 1)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (CLES_INTERDITES.test(k)) continue;
    out[k] = CLES_NOM.test(k) && typeof x === 'string' ? masquerNom(x) : protegerSortie(x, profondeur + 1);
  }
  return out as T;
}

export function nettoyer<T>(v: T, profondeur = 0): T {
  if (profondeur > 12 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(x => nettoyer(x, profondeur + 1)) as any;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (CLES_INTERDITES.test(k)) continue;
    out[k] = nettoyer(x, profondeur + 1);
  }
  return out as T;
}
