/* ═══════════════════════════════════════════════════════════════
   PASSERELLE IA — AUCUNE DONNÉE PERSONNELLE VERS UN FOURNISSEUR

   Les moteurs n'envoient que des agrégats, le catalogue, le calendrier
   et des extraits de sources publiques. Ce contrôle est le dernier
   rempart : une demande qui contient une adresse e-mail, un numéro de
   téléphone, un IBAN, un numéro de carte ou un numéro d'identité est
   refusée avant toute estimation et tout appel. Seule la nature de la
   donnée est journalisée, jamais sa valeur.

   Durcissement du 7/12 (mission du titulaire, § 6) :
     · numéros internationaux écrits sans « + » ni « 00 » (46701234567,
       33612345678) et « 00 » collé (0046701234567) ;
     · lignes fixes suédoises sans séparateur (081234567) ;
     · IBAN en minuscules ou suivi de texte (clé ISO 13616 vérifiée) ;
     · cartes (Luhn), personnummer suédois (Luhn), NIR français (clé 97) ;
     · un seul séparateur par numéro, jamais de retour à la ligne : une
       date suivie d'une heure ou une colonne de chiffres n'est plus un
       téléphone.
   Les codes produits restent reconnus : une suite de 8, 12, 13 ou 14
   chiffres dont la clé GTIN est juste n'est pas un numéro. Le doute
   (code-barres mal saisi) donne un refus : c'est le sens sûr.

   Contre-audit Conversion du 7/12 :
     · dates jj-mm-aaaa, jj mm aaaa, jj.mm.aaaa : jamais des téléphones ;
     · avant la recherche de téléphones, espaces multiples ramenés à un,
       tirets longs et « - » entourés d'espaces ramenés à « - », point
       admis comme séparateur suédois (070.123.45.67) ; IBAN à tirets lus.
   Faux positifs connus, acceptés (refus, donc sans fuite) : un nombre nu
   de 10 chiffres commençant par 3 ou 4 (référence d'article, montant en
   centimes), un code en majuscules de forme IBAN (PO20261207123456).

   Contre-audit Conversion du 8/12 (N1) : adresses e-mail détournées.
   Refusées aussi : espaces autour de « @ » et d'un point précédé d'un
   espace (info @ firma . se), « @ », « at », « snabel-a », « arobase »
   entre crochets, parenthèses ou accolades, « dot », « punkt », « point »
   ou « . » entre crochets (info [at] firma (dot) se). Le mot « at » seul,
   sans crochets, n'est pas lu (trop courant en anglais), ni un point
   suivi d'un espace sans espace avant (fin de phrase : « 25 kr @ butik. Se mer »).
   Jamais de retour à la ligne dans une adresse.
   ═══════════════════════════════════════════════════════════════ */

export type DonneePersonnelle = 'email' | 'telephone' | 'iban' | 'carte' | 'identifiant';

/* Quantificateurs bornés : sans borne, une longue suite de lettres sans « @ »
   faisait un balayage quadratique (98 s pour 160 000 caractères en test). */
const EMAIL = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/;
// Adresses détournées (N1) : espaces bornés, sans retour à la ligne ; mots entre crochets seulement.
const ESP = '[^\\S\\r\\n]{0,3}';
const OUVRE = '[\\[({]';
const FERME = '[\\])}]';
const AROBASE_DETOURNEE = `(?:${ESP}@${ESP}|${ESP}${OUVRE}${ESP}(?:at|@|snabel-?a|arobase)${ESP}${FERME}${ESP})`;
const POINT_DETOURNE = `(?:\\.|[^\\S\\r\\n]{1,3}\\.${ESP}|${ESP}${OUVRE}${ESP}(?:dot|punkt|point|\\.)${ESP}${FERME}${ESP})`;
/* Recherche ancrée sur l'arobase (ou son mot entre crochets) : le texte sans
   arobase ne coûte rien de plus, et chaque arobase n'est suivie que d'un
   domaine borné (lecture collante, jamais un balayage de tout le texte). */
const AROBASES = new RegExp(AROBASE_DETOURNEE, 'gi');
const CAR_LOCAL = /[A-Za-z0-9._%+-]/;
const DOMAINE = new RegExp(`[A-Za-z0-9-]{1,63}(?:${POINT_DETOURNE}[A-Za-z0-9-]{1,63}){0,8}${POINT_DETOURNE}[A-Za-z]{2,24}`, 'iy');

function emailDetourne(t: string): boolean {
  AROBASES.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = AROBASES.exec(t)) !== null) {
    if (m.index === 0 || !CAR_LOCAL.test(t[m.index - 1])) continue;
    DOMAINE.lastIndex = m.index + m[0].length;
    if (DOMAINE.test(t)) return true;
  }
  return false;
}

// Espaces permis dans un numéro : espace, espace insécable, espace fine. Jamais un retour à la ligne.
const SEP = '[ \\u00A0\\u202F]';
// Avec indicatif : +33 6 12 34 56 78, +46 (0)70-123 45 67, 0046 70 123 45 67…
const TEL_INTERNATIONAL = new RegExp(`(?:\\+|\\b00)[1-9](?:[\\d.\\-()]|${SEP}){6,22}\\d`, 'g');
// France : 06 12 34 56 78, 01.23.45.67.89, 0612345678 (même séparateur partout).
const TEL_FRANCE = new RegExp(`(?<!\\d)0[1-9]((?:${SEP}|[.\\-])?)\\d{2}(?:\\1\\d{2}){3}(?!\\d)`);
// Suède : 070-123 45 67, 08-123 456 78, 031 12 34 56.
const TEL_SUEDE = new RegExp(`(?<!\\d)0\\d{1,3}(?:${SEP}|[\\-.])\\d{2,3}(?:(?:${SEP}|[\\-.])?\\d{2,3}){1,3}(?!\\d)`, 'g');
/* Suites de chiffres nues, isolées (ni lettre, ni tiret, ni décimale autour) :
   · 10 à 13 chiffres commençant par un indicatif européen (3x, 4x) ;
   · 8 à 10 chiffres commençant par 0 (ligne suédoise sans séparateur). */
const NU_AVANT = '(?<![\\w.,\\-])';
const NU_APRES = '(?![\\w\\-]|[.,]\\d)';
const TEL_NU_INTERNATIONAL = new RegExp(`${NU_AVANT}[34]\\d{9,12}${NU_APRES}`, 'g');
const TEL_NU_NATIONAL = new RegExp(`${NU_AVANT}0[1-9]\\d{6,8}${NU_APRES}`, 'g');
// IBAN : deux lettres, deux chiffres, puis 11 à 30 caractères (espaces permis), toutes casses.
const IBAN = /\b[A-Za-z]{2}\d{2}(?:[ -]?[A-Za-z0-9]){11,30}\b/g;
// Cartes : 4 groupes de 4 (même séparateur), ou American Express 4-6-5.
const CARTE = /(?<![\w-])(?:\d{4}([ -]?)\d{4}\1\d{4}\1\d{4}|3[47]\d{2}([ -]?)\d{6}\2\d{5})(?![\w-])/g;
// Personnummer : (19|20)AAMMJJ-NNNC, tiret ou « + » facultatif.
const PERSONNUMMER = /(?<![\w-])(?:19|20)?(\d{6})[-+]?(\d{4})(?![\w-])/g;
// NIR (sécurité sociale) : 1 85 05 78 006 084 36, Corse 2A / 2B.
const NIR = /(?<![\w-])[12] ?\d{2} ?(?:0[1-9]|1[0-2]|[2-9]\d) ?(?:\d{2}|2[ABab]) ?\d{3} ?\d{3} ?\d{2}(?![\w-])/g;

const IBAN_LONGUEURS: Record<string, number> = {
  AD: 24, AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20, ES: 24, FI: 18,
  FO: 18, FR: 27, GB: 22, GI: 23, GL: 18, GR: 27, HR: 21, HU: 28, IE: 22, IS: 26, IT: 27, LI: 21,
  LT: 20, LU: 20, LV: 21, MC: 27, MT: 31, NL: 18, NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19,
  SK: 24, SM: 27,
};

const chiffres = (s: string) => s.replace(/\D/g, '');

/** Clé GTIN (EAN-8, UPC-A, EAN-13, GTIN-14) juste ? */
export function gtinValide(code: string): boolean {
  if (!/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return false;
  let somme = 0;
  for (let i = code.length - 2, poids = 3; i >= 0; i--, poids = 4 - poids) somme += Number(code[i]) * poids;
  return (10 - (somme % 10)) % 10 === Number(code[code.length - 1]);
}

function luhn(n: string): boolean {
  let somme = 0;
  for (let i = n.length - 1, double = false; i >= 0; i--, double = !double) {
    let c = Number(n[i]);
    if (double) { c *= 2; if (c > 9) c -= 9; }
    somme += c;
  }
  return somme % 10 === 0;
}

/** Clé ISO 13616 (mod 97) d'un IBAN compact en majuscules. */
function cleIban(compact: string): boolean {
  const r = compact.slice(4) + compact.slice(0, 4);
  let reste = 0;
  for (const ch of r) {
    const v = ch >= '0' && ch <= '9' ? ch : String(ch.charCodeAt(0) - 55);
    for (const c of v) reste = (reste * 10 + Number(c)) % 97;
  }
  return reste === 1;
}

function estIban(m: string): boolean {
  const brut = m.replace(/[ -]/g, '');
  const compact = brut.toUpperCase();
  const longueur = IBAN_LONGUEURS[compact.slice(0, 2)];
  // Pays connu : on lit exactement sa longueur (la suite peut être du texte collé).
  if (longueur && compact.length >= longueur && cleIban(compact.slice(0, longueur))) return true;
  if (compact.length >= 15 && compact.length <= 34 && cleIban(compact)) return true;
  // Majuscules et forme plausible (6 chiffres au moins) : refusé même si la clé est fausse (faute de frappe).
  return brut === compact && compact.length >= 15 && compact.length <= 34
    && /\d{6,}/.test(compact.slice(4).replace(/[A-Z]/g, ''));
}

/** Date jjmmaaaa (07122026) : pas un téléphone. */
const dateCompacte = (d: string) => /^(0[1-9]|[12]\d|3[01])(0[1-9]|1[0-2])(19|20)\d{2}$/.test(d);

function estPersonnummer(date: string, fin: string): boolean {
  const mois = Number(date.slice(2, 4));
  const jour = Number(date.slice(4, 6));
  // Jour + 60 : numéro de coordination (samordningsnummer).
  const jourOk = (jour >= 1 && jour <= 31) || (jour >= 61 && jour <= 91);
  return mois >= 1 && mois <= 12 && jourOk && luhn(date + fin);
}

function estNir(m: string): boolean {
  const c = m.replace(/ /g, '').toUpperCase();
  const corps = c.slice(0, 13).replace('2A', '19').replace('2B', '18');
  if (!/^\d{13}$/.test(corps)) return false;
  return 97 - (Number(corps) % 97) === Number(c.slice(13));
}

/** Forme réduite pour la recherche de téléphones : espaces multiples → un,
 *  tirets longs → « - », « 070 - 123 » → « 070-123 ». Jamais de retour à la ligne. */
const DATE_SEPAREE = /(?<!\d)(?:0[1-9]|[12]\d|3[01])([./ \-])(?:0[1-9]|1[0-2])\1(?:19|20)\d{2}(?!\d)/g;
const reduireTel = (t: string) => t
  // Dates jj-mm-aaaa, jj.mm.aaaa, jj mm aaaa, jj/mm/aaaa : retirées avant tout (07.12.2026 14:30 n'est pas un numéro).
  .replace(/[‐-―−]/g, '-')
  .replace(DATE_SEPAREE, ' date ')
  .replace(/[   ]*-[   ]*/g, '-')
  .replace(/[   ]{2,}/g, ' ');

function telephone(brut: string): boolean {
  const t = reduireTel(brut);
  for (const m of t.match(TEL_INTERNATIONAL) || []) {
    /* « 00 » collé à des chiffres seuls : code produit seulement si la clé GTIN
       est juste ET qu'aucun indicatif ne suit (000…, 001…). 0046701234567 est
       un téléphone. */
    const codeProduit = /^00[01]\d+$/.test(m) && gtinValide(m);
    if (chiffres(m).length >= 8 && !codeProduit) return true;
  }
  if (TEL_FRANCE.test(t)) return true;
  for (const m of t.match(TEL_SUEDE) || []) {
    const n = chiffres(m);
    if (n.length === 8 && dateCompacte(n)) continue; // 07-12-2026, 07 12 2026, 01.12.2026
    if (n.length >= 8 && n.length <= 10) return true;
  }
  for (const m of t.match(TEL_NU_INTERNATIONAL) || []) if (!gtinValide(m)) return true;
  for (const m of t.match(TEL_NU_NATIONAL) || []) {
    if (m.length === 8 && (gtinValide(m) || dateCompacte(m))) continue;
    return true;
  }
  return false;
}

/** Natures de données personnelles trouvées dans un texte (vide = rien trouvé).
 *  Le texte est lu tel quel ET sous sa forme de compatibilité NFKC : « ＠ » et
 *  « ﹫ » deviennent « @ », les chiffres pleine chasse (０７０-１２３ ４５ ６７)
 *  deviennent des chiffres (contre-audit Conversion du 8/12). Union des deux :
 *  la forme réduite ne peut qu'ajouter un refus. */
export function donneesPersonnelles(texte: string): DonneePersonnelle[] {
  const brut = String(texte || '');
  const out = natures(brut);
  const compatible = brut.normalize('NFKC');
  if (compatible !== brut) for (const n of natures(compatible)) if (!out.includes(n)) out.push(n);
  return out;
}

function natures(t: string): DonneePersonnelle[] {
  const out: DonneePersonnelle[] = [];
  if (EMAIL.test(t) || emailDetourne(t)) out.push('email');
  if (telephone(t)) out.push('telephone');
  if ((t.match(IBAN) || []).some(estIban)) out.push('iban');
  if ((t.match(CARTE) || []).some(m => { const n = chiffres(m); return /^[2-6]/.test(n) && luhn(n); })) out.push('carte');
  if (Array.from(t.matchAll(PERSONNUMMER)).some(m => estPersonnummer(m[1], m[2]))
    || (t.match(NIR) || []).some(estNir)) out.push('identifiant');
  return out;
}
