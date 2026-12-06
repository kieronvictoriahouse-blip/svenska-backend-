/* ═══════════════════════════════════════════════════════════════
   CONVERSION ENGINE — REGISTRE DES DRAPEAUX (module CV2)

   Lecture seule. Pour chaque fonction : les variables qui l'activent,
   leur présence (oui / non) et la décision GO / NO-GO tenue dans
   CONVERSION_FEATURE_FLAGS.md. Aucune valeur n'est jamais renvoyée :
   seulement des booléens calculés ici, côté serveur.

   Les valeurs d'activation reprennent exactement les comparaisons du
   code (« === '1' », « === 'true' », « === 'live' ») ; un test garde
   ce registre aligné sur le code.
   ═══════════════════════════════════════════════════════════════ */

type Env = Record<string, string | undefined>;

export type RoleCle =
  /** Active la fonction sur une valeur exacte. */
  | { role: 'activation'; valeurs: string[]; valeursRecette?: string[] }
  /** Clé secrète : présence et longueur minimale (octets UTF-8). */
  | { role: 'secret'; octetsMin: number }
  /** Réglage : présence ; JSON lisible si `json`. */
  | { role: 'reglage'; json?: boolean }
  /** N'existe qu'en recette : doit être absente en production. */
  | { role: 'recette' };

export type CleDrapeau = { nom: string } & RoleCle;

export type Decision = 'en_service' | 'go' | 'go_conditions' | 'no_go' | 'interdit';

export type Drapeau = {
  n: number;
  code: string;
  fonction: string;
  cles: CleDrapeau[];
  /** Drapeaux de la vitrine (SD_SITE, lus avec === true) : non lisibles d'ici. */
  vitrine: string[];
  dependances: string;
  decision: Decision;
  motif: string;
};

const un = (nom: string): CleDrapeau => ({ nom, role: 'activation', valeurs: ['1'] });
const secret = (nom: string, octetsMin = 32): CleDrapeau => ({ nom, role: 'secret', octetsMin });

export const DRAPEAUX: Drapeau[] = [
  {
    n: 1, code: 'paniers_conformes', fonction: 'Paniers en cours conformes (compteurs anonymes, détail avec accord « mesure d’audience »)',
    cles: [], vitrine: [], dependances: 'Migration paniers conformes (en place)', decision: 'en_service',
    motif: 'En service depuis le lot 2 ; aucun drapeau.',
  },
  {
    n: 2, code: 'achat_direct', fonction: 'Achat direct depuis la fiche produit',
    cles: [], vitrine: ['conversionDirectPurchase'], dependances: 'Panier et devis serveur (lot 2, en service)', decision: 'go_conditions',
    motif: 'Recette visuelle fr / en / sv sur mobile et ordinateur, accord du titulaire, déploiement de la vitrine par Growth.',
  },
  {
    n: 3, code: 'tentatives_checkout', fonction: 'Tentatives de checkout (reprise sans doublon)',
    cles: [un('CONVERSION_CHECKOUT_ATTEMPTS'), secret('CONVERSION_ORDER_VIEW_SECRET'), un('CONVERSION_CHECKOUT_REQUIRE_ATTEMPT')],
    vitrine: ['conversionCheckoutAttempts'], dependances: 'Migration des tentatives (en place)', decision: 'no_go',
    motif: 'Recette hébergée à faire ; ordre : back, vitrine, puis REQUIRE_ATTEMPT 24 h plus tard.',
  },
  {
    n: 4, code: 'file_paiement', fonction: 'File de paiement (frais Stripe réels, rapprochement)',
    cles: [un('CONVERSION_PAYMENT_WORKER')], vitrine: [], dependances: 'Bac à sable Stripe français en EUR ; cron /api/cron/conversion', decision: 'no_go',
    motif: 'Étape « reglement » non prouvée en EUR ; cron non planifié.',
  },
  {
    n: 5, code: 'recu_durable', fonction: 'Reçu durable (lien signé dans le courriel de confirmation)',
    cles: [{ nom: 'CONVERSION_DURABLE_RECEIPT', role: 'activation', valeurs: ['true'] }, secret('CONVERSION_ORDER_VIEW_SECRET')],
    vitrine: [], dependances: 'Gabarit du courriel corrigé (CV5)', decision: 'no_go',
    motif: 'Gabarit à corriger puis rendu vérifié dans Gmail et Outlook.',
  },
  {
    n: 6, code: 'racheter', fonction: 'Racheter ces articles (page de succès)',
    cles: [], vitrine: ['conversionReorder'], dependances: 'n° 3', decision: 'no_go',
    motif: 'Sans effet tant que les tentatives de checkout sont coupées.',
  },
  {
    n: 7, code: 'mesure_recu', fonction: 'Mesure du reçu (audience et publicité, après accord)',
    cles: [{ nom: 'CONVERSION_RECEIPT_MEASUREMENT', role: 'activation', valeurs: ['true'] }, secret('CONVERSION_AUDIENCE_PURCHASE_SECRET', 1), secret('CONVERSION_ADS_PURCHASE_SECRET', 1)],
    vitrine: ['conversionReceiptMeasurement'], dependances: 'Finalités de consentement ; budget publicitaire 0 €', decision: 'no_go',
    motif: 'Finalités à valider par le titulaire ; aucune campagne autorisée.',
  },
  {
    n: 8, code: 'enregistrement_panier', fonction: 'Enregistrement de panier (prépare la reprise)',
    cles: [{ nom: 'CONVERSION_CART_REGISTRATION_MODE', role: 'activation', valeurs: ['live'], valeursRecette: ['test'] }, { nom: 'CONVERSION_CART_ALLOWED_ORIGIN', role: 'reglage' }],
    vitrine: ['conversionCartRegistration'], dependances: 'Finalité « reprise » (n° 9)', decision: 'no_go',
    motif: 'Aucune collecte d’adresse sans finalité active. L’identifiant de panier naît aujourd’hui à la création du panier, sans consentement, et sert à la cohorte panier → commande : hors exemption CNIL. Il doit naître au paiement, ou après consentement, avant tout passage à live (revue commune avec Growth).',
  },
  {
    n: 9, code: 'reprise_relances', fonction: 'Reprise de panier et relances conformes R1 / R2 (C12)',
    cles: [
      { nom: 'CONVERSION_CART_RECOVERY_MODE', role: 'activation', valeurs: ['live'], valeursRecette: ['test'] },
      un('CONVERSION_COMMERCIAL_RECOVERY_ENABLED'), secret('CONVERSION_GROWTH_CONTACT_KEY_SECRET'),
      { nom: 'CONVERSION_CART_RECOVERY_READ_ONLY', role: 'reglage' },
    ],
    vitrine: ['conversionCartRecovery'], dependances: 'Base juridique (opt-in) décidée par le titulaire ; retrait du verrou I3 dans le même lot', decision: 'no_go',
    motif: 'Relances commerciales désactivées tant que consentement et éligibilité ne sont pas validés ; verrou I3 en base.',
  },
  {
    n: 10, code: 'offres', fonction: 'Offres panier et pilote d’offres',
    cles: [{ nom: 'CONVERSION_CATALOGUE_OFFRES', role: 'reglage', json: true }, { nom: 'CONVERSION_PILOTE_OFFRES', role: 'reglage', json: true }, secret('CONVERSION_AFFECTATION_CLE', 1)],
    vitrine: ['conversionOffers'], dependances: 'Garde-fous de rentabilité ; autorisation par incitation', decision: 'no_go',
    motif: 'Promotions non autorisées.',
  },
  {
    n: 11, code: 'offres_livraison', fonction: 'Offres de livraison LogSpher dans le devis',
    cles: [secret('CONVERSION_TRANSPORT_PREUVE_CLE', 1)], vitrine: ['conversionShippingOffers'], dependances: 'Bac à sable LogSpher', decision: 'no_go',
    motif: 'Aucun test réel possible sans bac à sable LogSpher.',
  },
  {
    n: 12, code: 'lecture_growth', fonction: 'Lecture Growth des agrégats Conversion (C06)',
    cles: [secret('CONVERSION_GROWTH_READ_TOKEN'), { nom: 'CONVERSION_GROWTH_BOUTIQUE', role: 'reglage' }],
    vitrine: [], dependances: 'Consommateur Growth', decision: 'go',
    motif: 'Agrégats sans donnée personnelle ; à poser quand Growth branche sa lecture.',
  },
  {
    n: 13, code: 'recette', fonction: 'Recette uniquement',
    cles: [
      { nom: 'CONVERSION_RECIPE_MODE', role: 'recette' }, { nom: 'CONVERSION_OFFRES_RECETTE', role: 'recette' },
      { nom: 'CONVERSION_RECIPE_EMAIL_URL', role: 'recette' }, { nom: 'CONVERSION_RECIPE_STRIPE_API_URL', role: 'recette' },
    ],
    vitrine: ['conversionPilotFixture', 'conversionRecoveryEmailFixture'], dependances: '—', decision: 'interdit',
    motif: 'Jamais en production.',
  },
];

export type EtatCle = {
  nom: string;
  role: RoleCle['role'];
  present: boolean;
  /** activation : valeur d'activation exacte ; secret : longueur suffisante ; réglage JSON : lisible. */
  conforme: boolean;
  /** activation : valeur de recette (« test ») posée. */
  enRecette?: boolean;
};

export type Statut = 'active' | 'coupee' | 'partielle' | 'sans_drapeau' | 'vitrine';

export type EtatDrapeau = Omit<Drapeau, 'cles'> & {
  cles: EtatCle[];
  statut: Statut;
  alertes: string[];
};

function etatCle(c: CleDrapeau, env: Env): EtatCle {
  const brut = env[c.nom];
  const present = typeof brut === 'string' && brut.trim() !== '';
  const base = { nom: c.nom, role: c.role, present };
  if (!present) return { ...base, conforme: false, ...(c.role === 'activation' ? { enRecette: false } : {}) };
  const v = brut as string;
  switch (c.role) {
    case 'activation':
      return { ...base, conforme: c.valeurs.includes(v), enRecette: (c.valeursRecette ?? []).includes(v) };
    case 'secret':
      return { ...base, conforme: Buffer.byteLength(v, 'utf8') >= c.octetsMin };
    case 'reglage':
      if (!c.json) return { ...base, conforme: true };
      try { JSON.parse(v); return { ...base, conforme: true }; } catch { return { ...base, conforme: false }; }
    case 'recette':
      return { ...base, conforme: false };
  }
}

/**
 * État de chaque fonction, calculé sur l'environnement donné.
 * `production` : vrai sur le déploiement de production (VERCEL_ENV).
 */
export function etatDrapeaux(env: Env): { environnement: string; production: boolean; drapeaux: EtatDrapeau[] } {
  const environnement = (env.VERCEL_ENV || (env.VERCEL ? 'vercel' : 'local')).slice(0, 20);
  const production = environnement === 'production';
  const drapeaux = DRAPEAUX.map((d): EtatDrapeau => {
    const cles = d.cles.map(c => etatCle(c, env));
    const alertes: string[] = [];
    let statut: Statut;
    if (d.decision === 'interdit') {
      const poses = cles.filter(c => c.present);
      statut = poses.length ? 'partielle' : 'coupee';
      if (poses.length && production) alertes.push('Variable de recette posée en production : ' + poses.map(c => c.nom).join(', '));
    } else if (!d.cles.length) {
      statut = d.vitrine.length ? 'vitrine' : 'sans_drapeau';
    } else {
      const activations = cles.filter(c => c.role === 'activation');
      const autres = cles.filter(c => c.role === 'secret' || (c.role === 'reglage' && c.present));
      if (activations.length) {
        const actives = activations.filter(c => c.conforme);
        // REQUIRE_ATTEMPT ne s'allume qu'après le reste : il ne compte pas pour dire « active ».
        const principales = activations.filter(c => c.nom !== 'CONVERSION_CHECKOUT_REQUIRE_ATTEMPT');
        const toutes = principales.every(c => c.conforme) && autres.every(c => c.conforme);
        statut = actives.length === 0 ? 'coupee' : toutes ? 'active' : 'partielle';
      } else {
        // Sans interrupteur : la première clé du registre porte la fonction.
        const principale = cles[0];
        const secretsOk = cles.filter(c => c.role === 'secret').every(c => c.conforme);
        statut = !principale.present ? 'coupee' : secretsOk && autres.every(c => c.conforme) ? 'active' : 'partielle';
      }
      for (const c of cles) {
        if (c.role === 'activation' && c.present && !c.conforme && !c.enRecette) alertes.push(`${c.nom} est posée sans valeur d’activation reconnue : la fonction reste coupée`);
        if (c.role === 'activation' && c.enRecette && production) alertes.push(`${c.nom} est en mode test en production`);
        if (c.role === 'secret' && c.present && !c.conforme) alertes.push(`${c.nom} est trop courte`);
        if (c.role === 'reglage' && c.present && !c.conforme) alertes.push(`${c.nom} n’est pas un JSON lisible`);
      }
      if (statut === 'partielle') alertes.push('Activation incomplète : vérifier les clés manquantes');
      if (statut !== 'coupee' && d.decision === 'no_go') alertes.push('Fonction allumée alors que la décision est NO-GO');
      const exigence = cles.find(c => c.nom === 'CONVERSION_CHECKOUT_REQUIRE_ATTEMPT');
      if (exigence?.conforme &&!cles.find(c => c.nom === 'CONVERSION_CHECKOUT_ATTEMPTS')?.conforme) {
        alertes.push('REQUIRE_ATTEMPT posée sans les tentatives : tous les paiements sans tentative sont refusés');
      }
    }
    const { cles: _cles, ...reste } = d;
    return { ...reste, cles, statut, alertes };
  });
  return { environnement, production, drapeaux };
}
