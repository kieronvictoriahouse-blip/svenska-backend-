/* ═══════════════════════════════════════════════════════════════
   071 — CONNECTEUR ODOO (comptabilité)

   Odoo tient la comptabilité ; le back-office reste l'outil des
   commandes, du stock et de la facturation. L'abonnement Odoo gratuit
   n'ouvre pas l'API, d'où deux sens qui passent par deux chemins :

   · back-office → Odoo : chaque facture, avoir et ticket d'achat part
     par e-mail vers l'adresse d'import du journal Odoo, en Factur-X
     (PDF + XML). Odoo lit le XML et crée la pièce. Table odoo_envois.

   · Odoo → back-office : une tâche Claude lit Odoo (connecteur MCP) et
     renvoie l'état des pièces et les factures fournisseurs reçues par
     la plateforme agréée sur /api/odoo/retour. Table
     odoo_factures_fournisseurs.

   Réglages (company_settings) : odoo_alias_ventes, odoo_alias_achats,
   odoo_depuis, odoo_actif, odoo_url, odoo_retour_jeton (empreinte
   SHA-256 du jeton de la tâche Claude, jamais le jeton lui-même),
   odoo_retour_dernier. Les adresses d'import ne sont pas écrites ici :
   le dépôt est public.
   ═══════════════════════════════════════════════════════════════ */

create table if not exists odoo_envois (
  id              uuid primary key default gen_random_uuid(),
  type_piece      text not null check (type_piece in ('facture', 'avoir', 'achat')),
  -- invoices.id (facture, avoir) ou purchase_tickets.id (achat)
  piece_id        text not null,
  numero          text,
  date_piece      date,
  montant         numeric(12,2),
  statut          text not null default 'en_cours' check (statut in ('en_cours', 'envoye', 'erreur')),
  tentatives      integer not null default 0,
  derniere_erreur text,
  envoye_le       timestamptz,
  -- Retour de la tâche Claude : ce qu'Odoo a fait de la pièce
  odoo_id         integer,
  odoo_numero     text,
  odoo_etat       text,
  odoo_paiement   text,
  odoo_anomalie   text,
  odoo_vu_le      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (type_piece, piece_id)
);

create index if not exists odoo_envois_statut_idx on odoo_envois (statut, updated_at);
create index if not exists odoo_envois_numero_idx on odoo_envois (numero);

alter table odoo_envois enable row level security;

create table if not exists odoo_factures_fournisseurs (
  odoo_id           integer primary key,
  type_piece        text not null default 'facture' check (type_piece in ('facture', 'avoir')),
  fournisseur       text,
  fournisseur_siren text,
  numero            text,
  odoo_numero       text,
  date_facture      date,
  echeance          date,
  montant           numeric(12,2),
  devise            text not null default 'EUR',
  montant_eur       numeric(12,2),
  etat              text,
  paiement          text,
  -- 'plateforme' (reçue par la plateforme agréée), 'email', 'manuel', 'back-office'
  origine           text,
  recu_le           timestamptz,
  maj_le            timestamptz not null default now(),
  created_at        timestamptz not null default now()
);

create index if not exists odoo_ff_date_idx on odoo_factures_fournisseurs (date_facture desc);

alter table odoo_factures_fournisseurs enable row level security;

comment on table odoo_envois is
  'Pièces envoyées à Odoo par e-mail (Factur-X) et leur état côté Odoo, relevé par la tâche Claude.';
comment on table odoo_factures_fournisseurs is
  'Factures fournisseurs présentes dans Odoo (plateforme agréée, e-mail, saisie), relevées par la tâche Claude.';
