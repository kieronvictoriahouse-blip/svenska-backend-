import { versMinor } from '../commun';

/* Validation des agrégats envoyés par la tâche Odoo (314). Ils viennent
   d'un agent, pas d'un humain : chaque champ est contrôlé, tout ce qui
   ressemble à une ligne bancaire (libellé, tiers, IBAN) est refusé. */

export type LigneAgregat = { cle: string; montant_minor: number; au: string; libelle: string | null };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MOIS = /^\d{4}-(0[1-9]|1[0-2])$/;
const COMPTE = /^6\d{2,7}$/;
const NUMERO = /^[A-Za-z0-9/_.-]{3,40}$/;
// Un libellé de compte reste court et sans chiffres de compte bancaire.
const IBANISH = /[A-Z]{2}\d{2}[A-Z0-9 ]{10,}|\d{9,}/;
const montant = (v: any) => (v !== null && v !== '' && Number.isFinite(Number(v)) && Math.abs(Number(v)) < 1e9 ? versMinor(Number(v)) : null);
const libelleCompte = (v: any) => {
  if (typeof v !== 'string') return null;
  const t = v.trim().slice(0, 80);
  return t && !IBANISH.test(t) ? t : null;
};

export function validerAgregats(corps: any, aujourdhui: string): { lignes: LigneAgregat[]; rejets: string[] } {
  const lignes: LigneAgregat[] = [];
  const rejets: string[] = [];
  if (!corps || typeof corps !== 'object') return { lignes, rejets: ['corps JSON attendu'] };
  const pasFutur = (d: string) => d <= aujourdhui;

  const b = corps.banque;
  if (b != null) {
    const m = montant(b.solde);
    if (m === null || typeof b.au !== 'string' || !DATE.test(b.au) || !pasFutur(b.au)) rejets.push('banque : solde ou date invalide');
    else lignes.push({ cle: 'banque.solde', montant_minor: m, au: b.au, libelle: null });
    for (const k of Object.keys(b)) if (!['solde', 'au'].includes(k)) rejets.push(`banque : champ « ${k} » refusé (sommes seulement)`);
  }

  const charges = Array.isArray(corps.charges) ? corps.charges.slice(0, 600) : [];
  for (const c of charges) {
    const m = montant(c?.montant);
    if (!c || typeof c.mois !== 'string' || !MOIS.test(c.mois) || typeof c.compte !== 'string' || !COMPTE.test(c.compte) || m === null) {
      rejets.push('charge : mois (AAAA-MM), compte 6xx ou montant invalide'); continue;
    }
    if (c.mois > aujourdhui.slice(0, 7)) { rejets.push(`charge ${c.mois} : mois futur`); continue; }
    const finMois = c.mois === aujourdhui.slice(0, 7) ? aujourdhui : finDeMois(c.mois);
    lignes.push({ cle: `charges:${c.mois}:${c.compte}`, montant_minor: m, au: finMois, libelle: libelleCompte(c.libelle) });
  }

  const achats = Array.isArray(corps.achats) ? corps.achats.slice(0, 500) : [];
  for (const a of achats) {
    const m = montant(a?.reste_du);
    if (!a || typeof a.numero !== 'string' || !NUMERO.test(a.numero) || m === null || m < 0) { rejets.push('achat : numéro ou reste dû invalide'); continue; }
    lignes.push({ cle: `achat_reste:${a.numero}`, montant_minor: m, au: aujourdhui, libelle: null });
  }

  // Une même clé deux fois : la dernière l'emporte, une seule ligne écrite.
  const parCle = new Map(lignes.map(l => [l.cle, l]));
  return { lignes: Array.from(parCle.values()), rejets };
}

function finDeMois(mois: string): string {
  const [a, m] = mois.split('-').map(Number);
  const d = new Date(Date.UTC(a, m, 0));
  return d.toISOString().slice(0, 10);
}
