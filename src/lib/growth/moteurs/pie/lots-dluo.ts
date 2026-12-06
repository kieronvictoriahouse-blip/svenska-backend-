import { ajouterJours } from './commun';

/* ═══════════════════════════════════════════════════════════════
   PIE — SAISIE D'UN LOT AVEC DATE DE DURABILITÉ (growth.stock_lots)

   Il n'existe aucune colonne de DLUO / DDM ailleurs dans la base. Un lot
   est une donnée : quantité entrée, date limite, réception d'origine
   facultative. La saisie au back-office viendra avec G02b ; l'API admin
   utilise déjà cette validation.
   ═══════════════════════════════════════════════════════════════ */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type NouveauLot = {
  product_id: string;
  quantity: number;
  best_before: string;
  reception_id: string | null;
  source: string;
  note: string | null;
};

export function validerLot(corps: any, aujourdhui: string): { ok: true; lot: NouveauLot } | { ok: false; erreur: string } {
  const b = corps && typeof corps === 'object' ? corps : {};
  const product_id = String(b.product_id || '').trim();
  if (!UUID.test(product_id)) return { ok: false, erreur: 'product_id invalide' };
  const quantity = Number(b.quantity);
  if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 100000) return { ok: false, erreur: 'quantity : entier positif attendu' };
  const best_before = String(b.best_before || '').trim();
  if (!DATE.test(best_before) || Number.isNaN(Date.parse(best_before + 'T12:00:00Z')) || new Date(best_before + 'T12:00:00Z').toISOString().slice(0, 10) !== best_before) {
    return { ok: false, erreur: 'best_before : date AAAA-MM-JJ attendue' };
  }
  // Une date passée depuis plus d'un an, ou à plus de dix ans, est une faute de frappe.
  if (best_before < ajouterJours(aujourdhui, -365) || best_before > ajouterJours(aujourdhui, 3660)) {
    return { ok: false, erreur: 'best_before hors de la plage plausible' };
  }
  const reception_id = b.reception_id ? String(b.reception_id).trim() : null;
  if (reception_id && !UUID.test(reception_id)) return { ok: false, erreur: 'reception_id invalide' };
  const source = b.source ? String(b.source).trim().toLowerCase() : 'admin';
  if (!/^[a-z0-9_.:-]{1,40}$/.test(source)) return { ok: false, erreur: 'source invalide' };
  const note = b.note ? String(b.note).trim().slice(0, 500) : null;
  return { ok: true, lot: { product_id, quantity, best_before, reception_id, source, note: note || null } };
}
