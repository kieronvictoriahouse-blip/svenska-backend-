import { normaliserSujet } from './normaliser';

/* ═══════════════════════════════════════════════════════════════
   MIE M2 — CALENDRIER DES FÊTES (source « calendrier »)

   Dates calculées par règle, sans IA ni source externe : Pâques par le
   calcul grégorien (algorithme anonyme de Meeus/Jones/Butcher), les
   autres fêtes par jour fixe ou par « n-ième jour de la semaine ».

   date_debut : début de la période où l'on vend et où l'on publie.
   date_pic   : jour de la fête.
   lead_days  : préparation avant date_debut (contenu, mise en avant).
   La date limite de stock et la dernière tournée d'achat sont calculées
   par le détecteur D3 (saisons.ts), avec le délai de tournée en réglage.
   ═══════════════════════════════════════════════════════════════ */

export type EvenementCalendrier = {
  code: string;
  year: number;
  date_debut: string;
  date_pic: string;
  name_fr: string;
  name_sv: string | null;
  name_en: string | null;
  marche: 'SE' | 'FR';
  lead_days: number;
  sujets: string[];
  products_tags: string[];
  content_angles: string[];
};

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (a: number, m: number, j: number) => new Date(Date.UTC(a, m - 1, j));
export const ajouterJoursIso = (jour: string, n: number) => iso(new Date(Date.parse(jour + 'T00:00:00Z') + n * 86_400_000));

/** Dimanche de Pâques (calendrier grégorien). */
export function paques(annee: number): string {
  const a = annee % 19, b = Math.floor(annee / 100), c = annee % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mois = Math.floor((h + l - 7 * m + 114) / 31), jour = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(utc(annee, mois, jour));
}

/** n-ième jour `js` (0 = dimanche … 6 = samedi) du mois ; n = -1 pour le dernier. */
export function nemeJour(annee: number, mois: number, js: number, n: number): string {
  if (n > 0) {
    const premier = utc(annee, mois, 1).getUTCDay();
    return iso(utc(annee, mois, 1 + ((js - premier + 7) % 7) + (n - 1) * 7));
  }
  const dernier = utc(annee, mois + 1, 0);
  return iso(utc(annee, mois, dernier.getUTCDate() - ((dernier.getUTCDay() - js + 7) % 7)));
}

/** Midsommarafton : le vendredi entre le 19 et le 25 juin. */
export const midsommarafton = (annee: number) => iso(utc(annee, 6, 19 + ((5 - utc(annee, 6, 19).getUTCDay() + 7) % 7)));

/** Fête des mères (France) : dernier dimanche de mai, ou premier de juin s'il tombe à la Pentecôte. */
export function feteDesMeres(annee: number): string {
  const d = nemeJour(annee, 5, 0, -1);
  return d === ajouterJoursIso(paques(annee), 49) ? nemeJour(annee, 6, 0, 1) : d;
}

type Regle = {
  code: string; name_fr: string; name_sv?: string; name_en?: string; marche: 'SE' | 'FR';
  pic: (a: number) => string; debut: (pic: string, a: number) => string; lead_days: number;
  sujets?: string[]; tags?: string[]; angles?: string[];
};

const avant = (n: number) => (pic: string) => ajouterJoursIso(pic, -n);

/* Les sujets sont des clés MIE (normalisées) ; ils relient l'événement
   aux séries de signaux et au catalogue. Liste modifiable par une ligne
   « manuel » dans growth.calendar_events, jamais écrasée par la règle. */
export const REGLES_CALENDRIER: Regle[] = [
  { code: 'chandeleur', name_fr: 'Chandeleur', name_en: 'Candlemas', marche: 'FR', pic: a => iso(utc(a, 2, 2)), debut: avant(7), lead_days: 14,
    sujets: ['crepes'], angles: ['Crêpes et pannkakor suédoises'] },
  { code: 'fettisdagen', name_fr: 'Fettisdagen (jour de la semla)', name_sv: 'Fettisdagen', name_en: 'Shrove Tuesday', marche: 'SE',
    pic: a => ajouterJoursIso(paques(a), -47), debut: avant(28), lead_days: 28,
    sujets: ['semla', 'mandelmassa', 'kardemumma'], angles: ['Recette de la semla', 'Histoire de la semla'] },
  { code: 'vaffeldagen', name_fr: 'Jour de la gaufre', name_sv: 'Våffeldagen', name_en: 'Waffle Day', marche: 'SE',
    pic: a => iso(utc(a, 3, 25)), debut: avant(7), lead_days: 21, sujets: ['vaffla'], angles: ['Gaufres suédoises et confitures'] },
  { code: 'pask', name_fr: 'Pâques suédoises', name_sv: 'Påsk', name_en: 'Swedish Easter', marche: 'SE',
    pic: a => paques(a), debut: avant(14), lead_days: 35, sujets: ['paskmust', 'paskgodis', 'pask'], angles: ['Påskbord et påskmust', 'Påskris et œufs de bonbons'] },
  { code: 'paques_fr', name_fr: 'Pâques', name_en: 'Easter (France)', marche: 'FR',
    pic: a => paques(a), debut: avant(21), lead_days: 28, sujets: ['chocolat paques'] },
  { code: 'valborg', name_fr: 'Nuit de Walpurgis', name_sv: 'Valborgsmässoafton', name_en: 'Walpurgis Night', marche: 'SE',
    pic: a => iso(utc(a, 4, 30)), debut: avant(7), lead_days: 21, sujets: ['valborg'] },
  { code: 'fete_des_meres', name_fr: 'Fête des mères', name_en: 'Mother’s Day (France)', marche: 'FR',
    pic: feteDesMeres, debut: avant(14), lead_days: 21, sujets: ['coffret cadeau'], tags: ['coffret'] },
  { code: 'midsommar', name_fr: 'Midsommar', name_sv: 'Midsommarafton', name_en: 'Midsummer Eve', marche: 'SE',
    pic: midsommarafton, debut: avant(14), lead_days: 35, sujets: ['midsommar', 'sill', 'knackebrod'], angles: ['Table de midsommar', 'Sill et knäckebröd'] },
  { code: 'kraftskiva', name_fr: 'Kräftskiva (fête des écrevisses)', name_sv: 'Kräftskiva', name_en: 'Crayfish party', marche: 'SE',
    pic: a => nemeJour(a, 8, 5, 2), debut: (_p, a) => iso(utc(a, 8, 1)), lead_days: 35, sujets: ['kraftskiva', 'kraftor'] },
  { code: 'surstromming', name_fr: 'Ouverture du surströmming', name_sv: 'Surströmmingspremiären', name_en: 'Surströmming premiere', marche: 'SE',
    pic: a => nemeJour(a, 8, 4, 3), debut: avant(3), lead_days: 30, sujets: ['surstromming'] },
  { code: 'kanelbullens_dag', name_fr: 'Jour de la kanelbulle', name_sv: 'Kanelbullens dag', name_en: 'Cinnamon Bun Day', marche: 'SE',
    pic: a => iso(utc(a, 10, 4)), debut: avant(7), lead_days: 28, sujets: ['kanelbulle'], angles: ['Recette de la kanelbulle', 'La fika'] },
  { code: 'kladdkakans_dag', name_fr: 'Jour de la kladdkaka', name_sv: 'Kladdkakans dag', name_en: 'Kladdkaka Day', marche: 'SE',
    pic: a => iso(utc(a, 11, 7)), debut: avant(7), lead_days: 21, sujets: ['kladdkaka'] },
  { code: 'black_friday', name_fr: 'Black Friday', name_en: 'Black Friday', marche: 'FR',
    pic: a => ajouterJoursIso(nemeJour(a, 11, 4, 4), 1), debut: avant(7), lead_days: 21, sujets: [] },
  { code: 'lucia', name_fr: 'Sainte-Lucie', name_sv: 'Lucia', name_en: 'Saint Lucy’s Day', marche: 'SE',
    pic: a => iso(utc(a, 12, 13)), debut: avant(14), lead_days: 35, sujets: ['lussekatt', 'saffran', 'pepparkakor', 'sainte lucie'], tags: ['noel'],
    angles: ['Lussekatter au safran', 'Le cortège de Lucia'] },
  { code: 'jul', name_fr: 'Noël suédois', name_sv: 'Julafton', name_en: 'Swedish Christmas Eve', marche: 'SE',
    pic: a => iso(utc(a, 12, 24)), debut: (_p, a) => iso(utc(a, 12, 1)), lead_days: 49, sujets: ['julmust', 'pepparkakor', 'glogg', 'julbord'], tags: ['noel'],
    angles: ['Julbord à la maison', 'Julmust et glögg'] },
  { code: 'noel_fr', name_fr: 'Noël', name_en: 'Christmas (France)', marche: 'FR',
    pic: a => iso(utc(a, 12, 25)), debut: (_p, a) => iso(utc(a, 12, 1)), lead_days: 49, sujets: ['cadeau gourmand'], tags: ['noel'] },
];

export function evenementsAnnee(annee: number): EvenementCalendrier[] {
  return REGLES_CALENDRIER.map(r => {
    const pic = r.pic(annee);
    return {
      code: r.code, year: annee, date_debut: r.debut(pic, annee), date_pic: pic,
      name_fr: r.name_fr, name_sv: r.name_sv ?? null, name_en: r.name_en ?? null, marche: r.marche, lead_days: r.lead_days,
      sujets: Array.from(new Set((r.sujets ?? []).map(s => normaliserSujet(s).cle).filter(Boolean))),
      products_tags: r.tags ?? [], content_angles: r.angles ?? [],
    };
  }).sort((x, y) => x.date_pic.localeCompare(y.date_pic) || x.code.localeCompare(y.code));
}

/** Événements dont la fête tombe dans [du, du + jours]. */
export function evenementsAVenir(du: string, jours: number): EvenementCalendrier[] {
  const au = ajouterJoursIso(du, jours);
  const a0 = Number(du.slice(0, 4)), a1 = Number(au.slice(0, 4));
  const out: EvenementCalendrier[] = [];
  for (let a = a0; a <= a1; a++) out.push(...evenementsAnnee(a).filter(e => e.date_pic >= du && e.date_pic <= au));
  return out;
}
