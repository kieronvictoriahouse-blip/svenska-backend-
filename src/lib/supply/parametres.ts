import { validerRepartition } from './achats/budget';
import { versMinor } from './commun';
import { validerReglesBanque } from './finance/banque';
import { VOYAGE_FUTUR_MAX_JOURS } from './transport/reel';
import { validerParamsTournee, validerVoyage } from './transport/tournee';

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
    case 'tresorerie.cout_envoi_commande_eur': {
      // Étiquette + emballage d'une commande web (ex. relais ≈ 4,92 €) : sert aux flux prévus, jamais inventé.
      const n = Number(valeur);
      return Number.isFinite(n) && n >= 0 && n <= 100 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6
        ? { ok: true, valeur: n } : { ok: false, erreur: 'coût d’envoi invalide (euros au centime, 0 à 100)' };
    }
    case 'cotisations.urssaf_payees': {
      // Paiements URSSAF déjà faits, par mois de chiffre d'affaires : { "2026-11": 123.45 }.
      if (!valeur || typeof valeur !== 'object' || Array.isArray(valeur)) return { ok: false, erreur: 'objet { "AAAA-MM": euros } attendu' };
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(valeur)) {
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(k) || k > aujourdhui.slice(0, 7)) return { ok: false, erreur: 'mois invalide ou futur : ' + k };
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0 || n > 1_000_000 || Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return { ok: false, erreur: 'montant invalide pour ' + k };
        out[k] = n;
      }
      return { ok: true, valeur: out };
    }
    case 'banque.regles': {
      // Règles de classement des lignes bancaires du titulaire (sous-chaîne → famille), avant les règles par défaut.
      const r = validerReglesBanque(valeur);
      return r.ok ? { ok: true, valeur: r.valeur } : r;
    }
    case 'compta.comptes': {
      // Comptes Odoo de la banque, de Stripe, du transit et de l'attente (défaut 512001, 512004, 580001, 471000).
      if (!valeur || typeof valeur !== 'object' || Array.isArray(valeur)) return { ok: false, erreur: 'objet { banque, stripe, transit, attente } attendu' };
      const out: Record<string, string> = {};
      for (const k of ['banque', 'stripe', 'transit', 'attente']) {
        if (valeur[k] === undefined) continue;
        if (typeof valeur[k] !== 'string' || !/^[0-9]{3,8}$/.test(valeur[k])) return { ok: false, erreur: 'compte invalide : ' + k };
        out[k] = valeur[k];
      }
      return { ok: true, valeur: out };
    }
    case 'economie.couts_par_commande': {
      // Forfaits par commande (S06) : préparation, autres coûts variables, emballage (caisse, ou web sans coût enregistré). Absent = poste manquant.
      if (!valeur || typeof valeur !== 'object' || Array.isArray(valeur)) return { ok: false, erreur: 'objet { preparation_eur, autres_variables_eur, emballage_caisse_eur, emballage_web_eur } attendu' };
      const out: Record<string, number> = {};
      for (const k of ['preparation_eur', 'autres_variables_eur', 'emballage_caisse_eur', 'emballage_web_eur']) {
        if (valeur[k] === undefined || valeur[k] === null) continue;
        const n = Number(valeur[k]);
        if (!Number.isFinite(n) || n < 0 || n > 100 || Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return { ok: false, erreur: 'montant invalide pour ' + k + ' (euros au centime, 0 à 100)' };
        out[k] = n;
      }
      return { ok: true, valeur: out };
    }
    case 'economie.hypotheses': {
      // Hypothèses provisoires de S06 (§ 3, 7/12), dernier recours avant « manquant ». Absent = les deux appliquées ;
      // false = le poste redevient manquant faute de comptabilité ou de forfait.
      if (!valeur || typeof valeur !== 'object' || Array.isArray(valeur)) return { ok: false, erreur: 'objet { temps_titulaire_non_compte, aucun_autre_cout_variable } attendu' };
      const out: Record<string, boolean> = {};
      for (const k of ['temps_titulaire_non_compte', 'aucun_autre_cout_variable']) {
        if (valeur[k] === undefined) continue;
        if (typeof valeur[k] !== 'boolean') return { ok: false, erreur: 'vrai ou faux attendu pour ' + k };
        out[k] = valeur[k];
      }
      return { ok: true, valeur: out };
    }
    case 'economie.comptes_emballages': {
      // Comptes Odoo que le titulaire confirme comme emballages et consommables d'expédition (S06, N3 du 7/12).
      // Liste vide = aucun (6026 reste compté, par définition du plan comptable).
      if (!Array.isArray(valeur) || valeur.length > 10) return { ok: false, erreur: 'liste de comptes 60xx attendue (10 au plus)' };
      for (const c of valeur) if (typeof c !== 'string' || !/^60\d{2,6}$/.test(c)) return { ok: false, erreur: 'compte invalide : ' + String(c) };
      return { ok: true, valeur: Array.from(new Set(valeur as string[])).sort() };
    }
    case 'conversion.garde_fou_rentabilite': {
      // Plancher du garde-fou de rentabilité des offres (Conversion § 4, lu par lireReglageGardeFou) : contribution minimale
      // d'une commande APRÈS l'offre, et taux minimal facultatif. Absent = toute offre refusée. Bornes identiques à la lecture.
      if (!valeur || typeof valeur !== 'object' || Array.isArray(valeur)) return { ok: false, erreur: 'objet { plancher_contribution_eur, taux_contribution_min? } attendu' };
      const eur = Number(valeur.plancher_contribution_eur);
      if (!Number.isFinite(eur) || eur <= 0 || eur >= 1000 || Math.abs(eur * 100 - Math.round(eur * 100)) > 1e-6) {
        return { ok: false, erreur: 'plancher : euros positifs au centime, moins de 1 000 €' };
      }
      const out: Record<string, number> = { plancher_contribution_eur: eur };
      const t = valeur.taux_contribution_min;
      if (t !== undefined && t !== null && t !== '') {
        const n = Number(t);
        if (!Number.isFinite(n) || n <= 0 || n >= 1) return { ok: false, erreur: 'taux minimal : entre 0 et 1 (0,25 = 25 %)' };
        out.taux_contribution_min = n;
      }
      return { ok: true, valeur: out };
    }
    case 'transport.parametres': {
      // Paramètres de tournée (S05) réglés par le titulaire : mêmes champs et bornes que l'outil « tournee ».
      return validerParamsTournee(valeur);
    }
    case 'transport.voyages': {
      // Type de chaque voyage d'achat, par date (correctif opérationnel du 8/12, point 5) :
      // { "AAAA-MM-JJ": { type: professionnel|personnel|mixte, transport: vehicule|colis, part_pro? (mixte), note? } }.
      // Un voyage PRÉVU se saisit à l'avance (180 jours au plus) : il attend ses bons (rattacherVoyages).
      if (!valeur || typeof valeur !== 'object' || Array.isArray(valeur)) return { ok: false, erreur: 'objet { "AAAA-MM-JJ": { type, transport, part_pro?, note? } } attendu' };
      const entrees = Object.entries(valeur);
      if (entrees.length > 200) return { ok: false, erreur: '200 voyages au plus' };
      const out: Record<string, { type: string; transport: string; part_pro: number | null; note: string | null }> = {};
      const limite = new Date(Date.parse(aujourdhui) + VOYAGE_FUTUR_MAX_JOURS * 86_400_000).toISOString().slice(0, 10);
      for (const [jour, v] of entrees) {
        if (!jourValide(jour) || jour > limite) return { ok: false, erreur: `date de voyage invalide ou à plus de ${VOYAGE_FUTUR_MAX_JOURS} jours : ` + jour };
        const r = validerVoyage(v);
        if (!r.ok) return { ok: false, erreur: `${jour} : ${r.erreur}` };
        const note = (v as any)?.note == null || (v as any).note === '' ? null : String((v as any).note).slice(0, 200);
        out[jour] = { type: r.voyage.type, transport: r.voyage.transport, part_pro: r.voyage.partPro, note };
      }
      return { ok: true, valeur: out };
    }
    case 'direction.paliers_eur': {
      // Objectifs de chiffre d'affaires mensuel du tableau de direction (défaut 3 500 / 5 000 / 10 000 / 25 000 €).
      if (!Array.isArray(valeur) || valeur.length < 1 || valeur.length > 6) return { ok: false, erreur: 'liste de 1 à 6 montants attendue' };
      const n = valeur.map(Number);
      if (n.some(x => !Number.isFinite(x) || x < 100 || x > 1_000_000 || !Number.isInteger(x))) return { ok: false, erreur: 'montants entiers en euros, de 100 à 1 000 000' };
      if (n.some((x, i) => i > 0 && x <= n[i - 1])) return { ok: false, erreur: 'montants strictement croissants' };
      return { ok: true, valeur: n };
    }
    case 'fiscal.franchise_tva':
      return typeof valeur === 'boolean' ? { ok: true, valeur } : { ok: false, erreur: 'vrai ou faux attendu' };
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
