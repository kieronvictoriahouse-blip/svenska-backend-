import { pseudonymeContact, referencePreuve, referenceRelance } from '../../contact-cle';

/* ═══════════════════════════════════════════════════════════════
   RET — CORRESPONDANCES VERS LE SCHÉMA GROWTH (fonctions pures)

   Transforme les sources publiques (désinscriptions, relances R1/R2
   déjà parties, inscrits à la newsletter) en lignes pseudonymisées.
   Aucune adresse, aucun identifiant de commande ne sort d'ici.
   ═══════════════════════════════════════════════════════════════ */

export type Optout = { email: string | null; source?: string | null; created_at: string };
export type BrouillonRelance = {
  id: string; boutique_id: string | null; customer_email: string | null; is_test: boolean | null;
  recovery_1_sent_at: string | null; recovery_2_sent_at: string | null;
};
export type Inscrit = { email: string | null; created_at: string | null; is_active: boolean | null };

export function lignesOppositions(cle: string, optouts: Optout[]) {
  const vus = new Map<string, { contact_key: string; source: string; opposed_at: string }>();
  for (const o of optouts) {
    const k = o.email ? pseudonymeContact(cle, o.email) : null;
    if (!k || vus.has(k)) continue;
    vus.set(k, { contact_key: k, source: 'email_optouts', opposed_at: o.created_at });
  }
  return Array.from(vus.values());
}

export function lignesTouchpoints(cle: string, brouillons: BrouillonRelance[], boutiqueDefaut = 'sc') {
  const out: Array<{ boutique_id: string; contact_key: string; finalite: string; request_ref: string; sent_at: string; source: string }> = [];
  for (const b of brouillons) {
    if (b.is_test) continue;
    const k = b.customer_email ? pseudonymeContact(cle, b.customer_email) : null;
    if (!k) continue;
    const boutique = b.boutique_id || boutiqueDefaut;
    for (const [rang, quand] of [[1, b.recovery_1_sent_at], [2, b.recovery_2_sent_at]] as const) {
      if (!quand) continue;
      out.push({
        boutique_id: boutique, contact_key: k, finalite: rang === 1 ? 'relance_panier_r1' : 'relance_panier_r2',
        request_ref: referenceRelance(cle, boutique, b.id, rang), sent_at: quand, source: 'orders.recovery',
      });
    }
  }
  return out;
}

/* Inscrits à la newsletter : preuve « historique », sans version de
   notice connue. Le réglage contact.preuves.accepter_historique décide
   si elles qualifient une finalité opt-in (faux par défaut). */
export function lignesConsentementsNewsletter(cle: string, inscrits: Inscrit[], boutique = 'sc') {
  const vus = new Map<string, any>();
  for (const i of inscrits) {
    if (i.is_active === false || !i.email || !i.created_at) continue;
    const k = pseudonymeContact(cle, i.email);
    if (!k || vus.has(k)) continue;
    vus.set(k, {
      boutique_id: boutique, contact_key: k, consentement: 'email_commercial', base: 'opt_in',
      preuve_ref: referencePreuve(cle, 'contacts.newsletter', k, i.created_at),
      notice_version: 'historique', source: 'contacts.newsletter', granted_at: i.created_at,
    });
  }
  return Array.from(vus.values());
}
