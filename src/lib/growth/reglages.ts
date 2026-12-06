/* ═══════════════════════════════════════════════════════════════
   DEMANDES DE RÉGLAGE DU BACK-OFFICE (validation pure)

   Chaque changement de gouvernance passe par une demande typée,
   validée ici avant toute écriture. Les règles qui comptent pour le
   propriétaire :
   - sortir un moteur de la simulation, le monter au niveau 3 ou 4,
     relever un budget au-dessus de 0 € ou activer une politique exige
     un motif écrit : rien ne s'allume par mégarde ;
   - une politique active porte une échéance d'au plus un an ;
   - un arrêt porte toujours un motif.
   La base revérifie les mêmes invariants (contraintes CHECK).
   ═══════════════════════════════════════════════════════════════ */

export type DemandeReglage =
  | { type: 'moteur'; code: string; level?: number; enabled?: boolean; simulation?: boolean; motif?: string }
  | { type: 'arret'; scope: string; active: boolean; motif?: string }
  | { type: 'politique'; id: string; active: boolean; valid_until?: string; max_per_day?: number | null; max_per_week?: number | null; motif?: string }
  | { type: 'budget'; id: string; cap_eur: number; motif?: string }
  | { type: 'reglage'; key: string; value: unknown; motif?: string }
  | { type: 'disjoncteur'; code: string; motif?: string };

const UN_AN_MS = 366 * 86_400_000;
const motifPresent = (m: unknown) => typeof m === 'string' && m.trim().length >= 3;
const entierPositif = (v: unknown) => v === null || v === undefined || (Number.isInteger(v) && (v as number) >= 0);

export function erreursReglage(d: any, maintenant: Date = new Date()): string[] {
  const e: string[] = [];
  if (!d || typeof d !== 'object') return ['demande'];
  switch (d.type) {
    case 'moteur': {
      if (!/^[A-Z]{3}$/.test(String(d.code ?? ''))) e.push('code');
      if (d.level !== undefined && !(Number.isInteger(d.level) && d.level >= 1 && d.level <= 4)) e.push('level');
      if (d.enabled !== undefined && typeof d.enabled !== 'boolean') e.push('enabled');
      if (d.simulation !== undefined && typeof d.simulation !== 'boolean') e.push('simulation');
      if (d.level === undefined && d.enabled === undefined && d.simulation === undefined) e.push('rien_a_changer');
      const sensible = d.simulation === false || (Number.isInteger(d.level) && d.level >= 3 && d.level <= 4);
      if (sensible && !motifPresent(d.motif)) e.push('motif');
      break;
    }
    case 'arret': {
      const s = String(d.scope ?? '');
      if (!(s === 'global' || /^engine:[A-Z]{3}$/.test(s) || /^action_type:[a-z0-9_.]+$/.test(s))) e.push('scope');
      if (typeof d.active !== 'boolean') e.push('active');
      if (d.active === true && !motifPresent(d.motif)) e.push('motif');
      break;
    }
    case 'politique': {
      if (!/^P[0-9]{2}$/.test(String(d.id ?? ''))) e.push('id');
      if (typeof d.active !== 'boolean') e.push('active');
      if (!entierPositif(d.max_per_day)) e.push('max_per_day');
      if (!entierPositif(d.max_per_week)) e.push('max_per_week');
      if (d.active === true) {
        const fin = Date.parse(String(d.valid_until ?? ''));
        if (!Number.isFinite(fin) || fin <= maintenant.getTime() || fin - maintenant.getTime() > UN_AN_MS) e.push('valid_until');
        if (!motifPresent(d.motif)) e.push('motif');
      }
      break;
    }
    case 'budget': {
      if (!/^[a-z0-9_.]+$/.test(String(d.id ?? ''))) e.push('id');
      const cap = d.cap_eur;
      // Au centime près, avec une tolérance pour l'arrondi binaire (19.99 × 100 = 1998.9999…).
      if (typeof cap !== 'number' || !Number.isFinite(cap) || cap < 0 || Math.abs(Math.round(cap * 100) - cap * 100) > 1e-6) e.push('cap_eur');
      else if (cap > 0 && !motifPresent(d.motif)) e.push('motif');
      break;
    }
    case 'reglage': {
      const k = String(d.key ?? '');
      if (!/^[a-z0-9_.]+$/.test(k)) e.push('key');
      if (d.value === undefined) e.push('value');
      else {
        try { if (JSON.stringify(d.value).length > 20_000) e.push('value'); } catch { e.push('value'); }
      }
      break;
    }
    case 'disjoncteur': {
      if (!/^[a-z0-9_.]+$/.test(String(d.code ?? ''))) e.push('code');
      if (!motifPresent(d.motif)) e.push('motif');
      break;
    }
    default:
      e.push('type');
  }
  return e;
}
