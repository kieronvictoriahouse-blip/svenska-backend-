import { validerRepartition } from './achats/budget';
import { versMinor } from './commun';

/* ═══════════════════════════════════════════════════════════════
   RÉGLAGES MODIFIABLES PAR LE TITULAIRE (supply.parametres)

   Liste fermée : toute autre clé est refusée. Les saisies de trésorerie
   (relevé bancaire, dettes fournisseurs) remplacent la lecture bancaire
   tant que l'option D6 n'est pas décidée ; elles portent leur date, et
   vieillissent (fiabilité A → B → D, puis jamais « réelles »).
   ═══════════════════════════════════════════════════════════════ */

const jourValide = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

export function validerParametre(cle: string, valeur: any, aujourdhui: string): { ok: true; valeur: unknown } | { ok: false; erreur: string } {
  switch (cle) {
    case 'tresorerie.banque_releve':
    case 'tresorerie.dettes_fournisseurs': {
      const eur = Number(valeur?.eur);
      if (!Number.isFinite(eur) || Math.abs(eur) > 10_000_000) return { ok: false, erreur: 'montant invalide' };
      if (cle === 'tresorerie.dettes_fournisseurs' && eur < 0) return { ok: false, erreur: 'dettes négatives' };
      if (!jourValide(valeur?.au) || valeur.au > aujourdhui) return { ok: false, erreur: 'date du relevé invalide ou future' };
      return { ok: true, valeur: { minor: versMinor(eur), au: valeur.au, saisi_le: aujourdhui } };
    }
    case 'tresorerie.reserve_eur': {
      const n = Number(valeur);
      return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? { ok: true, valeur: n } : { ok: false, erreur: 'réserve invalide' };
    }
    case 'achats.repartition': {
      const r = validerRepartition(valeur);
      const egal = r.reassort === Number(valeur?.reassort) && r.croissance === Number(valeur?.croissance) && r.tests === Number(valeur?.tests);
      return egal ? { ok: true, valeur: r } : { ok: false, erreur: 'répartition invalide (trois parts ≥ 0, total 1)' };
    }
    case 'achats.minimum_tournee_eur': {
      const n = Number(valeur);
      return Number.isFinite(n) && n >= 0 && n <= 20_000 ? { ok: true, valeur: n } : { ok: false, erreur: 'minimum invalide' };
    }
    case 'stripe.ecarts_expliques': {
      if (!valeur || typeof valeur !== 'object' || Array.isArray(valeur)) return { ok: false, erreur: 'objet { commande: explication } attendu' };
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(valeur)) {
        if (!/^[A-Z]{2}-\d{3,6}$/.test(k)) return { ok: false, erreur: 'numéro de commande invalide : ' + k };
        out[k] = String(v).slice(0, 200);
      }
      return { ok: true, valeur: out };
    }
    default:
      return { ok: false, erreur: 'réglage non modifiable ici' };
  }
}
