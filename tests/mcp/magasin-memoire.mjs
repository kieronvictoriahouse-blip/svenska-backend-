import { randomUUID } from 'node:crypto';

/* Magasin MCP en mémoire, mêmes règles que magasin-supabase.ts : les
   opérations concurrentes sont des transitions conditionnelles. */
export function magasinMemoire(init = {}) {
  const t = {
    reglages: new Map(Object.entries({ arret_urgence: false, 'execution.active': false, 'limite.appels_minute': 30, 'limite.appels_jour': 150, 'limite.octets_reponse': 60000, 'actions.validite_minutes': 15, ...(init.reglages || {}) })),
    outils: new Map(), profils: new Map(), clients: new Map(), demandes: new Map(), codes: new Map(), jetons: new Map(),
    journal: [], actions: new Map(), propositions: new Map(), compteurs: new Map(), politiques: new Map(),
  };
  // Horloge injectable : un test qui balaie les textes à la recherche de montants
  // ne doit pas dépendre de l'heure réelle (« 2.17 » dans un horodatage).
  const maintenant = typeof init.horloge === 'function' ? () => init.horloge().toISOString() : () => new Date().toISOString();
  const m = {
    t,
    async reglages() { return Object.fromEntries(t.reglages); },
    async outilsDesactives() { return new Set([...t.outils.values()].filter(o => o.actif === false).map(o => o.nom)); },
    async profil(id) { return t.profils.get(id) ?? null; },
    async compteAdmin(id) { t.lecturesAdmin = (t.lecturesAdmin || 0) + 1; return !(t.nonAdmins && t.nonAdmins.has(id)); },
    async client(id) { return t.clients.get(id) ?? null; },
    async enregistrerClient(c) { const a = t.clients.get(c.client_id); t.clients.set(c.client_id, { revoque_le: null, ...a, ...c, cree_le: maintenant() }); },
    async toucherClient() {},
    async creerDemande(d) { const id = randomUUID(); t.demandes.set(id, { ...d, id, traitee_le: null }); return id; },
    async demande(id) { return t.demandes.get(id) ?? null; },
    async traiterDemande(id) { const d = t.demandes.get(id); if (!d || d.traitee_le || Date.parse(d.expire_le) < Date.now()) return false; d.traitee_le = maintenant(); return true; },
    async creerCode(c) { t.codes.set(c.empreinte, { ...c, utilise_le: null, famille: null }); },
    async consommerCode(h, famille) {
      const c = t.codes.get(h);
      if (!c) return { code: null, deja: false };
      if (c.utilise_le) return { code: { ...c }, deja: true };
      c.utilise_le = maintenant(); c.famille = famille;
      return { code: { ...c }, deja: false };
    },
    async creerJetons(js) { for (const j of js) t.jetons.set(j.empreinte, { ...j, revoque_le: null, utilise_le: null, dernier_usage_le: null }); },
    async jeton(h) { const j = t.jetons.get(h); return j ? { ...j } : null; },
    async consommerRafraichissement(h) { const j = t.jetons.get(h); if (!j || j.utilise_le || j.revoque_le) return false; j.utilise_le = maintenant(); return true; },
    async revoquerFamille(f, motif) { for (const j of t.jetons.values()) if (j.famille === f && !j.revoque_le) { j.revoque_le = maintenant(); j.revoque_motif = motif; } },
    async revoquerJeton(h, motif) { const j = t.jetons.get(h); if (j && !j.revoque_le) { j.revoque_le = maintenant(); j.revoque_motif = motif; } },
    async toucherJeton(h) { const j = t.jetons.get(h); if (j) j.dernier_usage_le = maintenant(); },
    async compter(cle, secondes, limite) {
      const fenetre = Math.floor(Date.now() / 1000 / secondes);
      const k = cle + '|' + fenetre;
      const n = (t.compteurs.get(k) || 0) + 1;
      t.compteurs.set(k, n);
      return n <= limite;
    },
    // Même règle que mcp.consommer_appel (migration 504) : minute UTC, journée de Paris, refus sans consommation.
    async consommerAppel({ cleMinute, limiteMinute, cleJour, limiteJour }) {
      const d = new Date(maintenant());
      const km = cleMinute + '|' + Math.floor(d.getTime() / 60_000);
      const kj = cleJour ? cleJour + '|' + new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(d) : null;
      const nm = t.compteurs.get(km) || 0, nj = kj ? (t.compteurs.get(kj) || 0) : null;
      if (nm >= limiteMinute) return { refus: 'minute', minute: nm, jour: nj };
      if (kj && nj >= limiteJour) return { refus: 'jour', minute: nm, jour: nj };
      t.compteurs.set(km, nm + 1);
      if (kj) t.compteurs.set(kj, nj + 1);
      return { refus: null, minute: nm + 1, jour: kj ? nj + 1 : null };
    },
    async journaliser(l) { t.journal.push({ ...l, le: maintenant() }); },
    async creerAction(a) {
      if (a.cle_idempotence && [...t.actions.values()].some(x => x.cle_idempotence === a.cle_idempotence)) throw new Error('doublon');
      const x = { ...a, id: randomUUID(), statut: 'en_attente', cree_le: maintenant(), confirme_le: null, confirme_par: null, canal: null, execute_le: null, resultat: null, erreur: null };
      t.actions.set(x.id, x); return { ...x };
    },
    async action(id) { const a = t.actions.get(id); return a ? { ...a } : null; },
    async actionParCle(cle) { const a = [...t.actions.values()].find(x => x.cle_idempotence === cle); return a ? { ...a } : null; },
    async actionsParEmpreinte(h) {
      return [...t.actions.values()].filter(x => x.empreinte === h && ['en_attente', 'en_cours', 'executee'].includes(x.statut))
        .sort((x, y) => String(y.cree_le).localeCompare(String(x.cree_le))).slice(0, 10).map(x => ({ ...x }));
    },
    // Réplique de mcp.prendre_action (migration 500) : refus si une AUTRE action de même empreinte est en cours,
    // ou exécutée depuis moins de 60 minutes (I5). JS est mono-fil : rien ne s'intercale dans ce bloc, comme sous le verrou.
    async prendreAction(id, empreinte, par, canal) {
      const a = t.actions.get(id);
      if (!a || a.statut !== 'en_attente' || a.empreinte !== empreinte || Date.parse(a.expire_le) <= Date.now()) return null;
      const n = Date.parse(maintenant());
      const jumelle = [...t.actions.values()].some(x => x.id !== id && x.empreinte === empreinte
        && ((x.statut === 'en_cours' && !!x.confirme_le && Date.parse(x.confirme_le) > n - 15 * 60_000)
          || (x.statut === 'executee' && !!x.execute_le && Date.parse(x.execute_le) > n - 60 * 60_000)));
      if (jumelle) return null;
      Object.assign(a, { statut: 'en_cours', confirme_le: maintenant(), confirme_par: par, canal });
      return { ...a };
    },
    async terminerAction(id, statut, resultat, erreur) {
      const a = t.actions.get(id);
      const depuis = statut === 'executee' || statut === 'echec' ? 'en_cours' : 'en_attente';
      if (!a || a.statut !== depuis) return false;
      Object.assign(a, { statut, resultat: resultat ?? null, erreur }, depuis === 'en_cours' ? { execute_le: maintenant() } : {});
      return true;
    },
    async politiquesActives(userId, type) {
      const n = Date.now();
      return [...(t.politiques || new Map()).values()].filter(p => p.user_id === userId && p.type_action === type && !p.revoque_le && Date.parse(p.expire_le) > n).map(p => ({ ...p }));
    },
    async listerActions(f) { return [...t.actions.values()].filter(a => (!f.userId || a.user_id === f.userId) && (!f.statut || a.statut === f.statut)).slice(0, f.limite); },
    async creerProposition(p) { const x = { ...p, id: randomUUID(), statut: 'proposee', cree_le: maintenant() }; t.propositions.set(x.id, x); return x; },
    async listerPropositions(f) { return [...t.propositions.values()].filter(p => !f.userId || p.user_id === f.userId).slice(0, f.limite); },
  };
  return m;
}

export const KIERON = '11111111-1111-4111-8111-111111111111';
export const VICTORIA = '22222222-2222-4222-8222-222222222222';
export const DOMAINES = ['direction', 'commandes', 'catalogue', 'stocks', 'achats', 'finance', 'croissance', 'marche', 'conversion', 'infra', 'actions'];

export function profils(m) {
  m.t.profils.set(KIERON, { user_id: KIERON, libelle: 'Kieron', email_masque: 'k***@e***.fr', niveau_max: 4, domaines: DOMAINES, outils_interdits: [], actif: true });
  m.t.profils.set(VICTORIA, { user_id: VICTORIA, libelle: 'Victoria', email_masque: 'v***@e***.fr', niveau_max: 2, domaines: ['commandes', 'catalogue', 'stocks', 'croissance', 'actions'], outils_interdits: [], actif: true });
}

/* Texte à balayer pour y chercher des montants : horodatages, dates, UUID et
   empreintes hexadécimales retirés. Ce ne sont pas des montants, et ils
   dépendent de l'heure ou du hasard (« .750Z », « 600 » dans une empreinte). */
export function balayable(v) {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s
    .replace(/\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g, '[date]')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '[id]')
    .replace(/[0-9a-f]{16,}/gi, '[hex]');
}