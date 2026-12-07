import type { SchemaJson } from './types';

/* ═══════════════════════════════════════════════════════════════
   PASSERELLE IA — SORTIES STRUCTURÉES

   Chaque tâche déclare le schéma de sa sortie. Le modèle reçoit ce schéma
   (sortie structurée), mais la passerelle ne lui fait pas confiance : la
   réponse est relue et validée ici. Une sortie non conforme est rejetée
   et le brouillon est « non généré » (aucune nouvelle tentative cachée :
   l'appelant décide, avec une nouvelle réservation).

   Deux versions d'un même schéma (contre-audit Conversion du 07/12/2026) :
   · le schéma COMPLET, avec ses bornes (longueurs, nombre d'éléments,
     minimum, maximum), sert à la validation locale ;
   · la COPIE ENVOYÉE à l'API (schemaPourApi) ne garde que ce que la
     sortie structurée accepte. L'API refuse (400) minLength, maxLength,
     minimum, maximum, multipleOf et les contraintes de tableau au-delà
     de minItems 0 ou 1 ; seules les aides du SDK (parse) les retirent,
     et la passerelle appelle messages.create. Les bornes retirées sont
     redites en clair dans la description, pour guider le modèle.
   La copie est faite par liste blanche : aucun mot-clé inconnu ne part.
   ═══════════════════════════════════════════════════════════════ */

/* Mots-clés que la passerelle connaît. Tout autre mot-clé rend le schéma
   invalide : il ne serait ni envoyé ni vérifié, donc ignoré en silence. */
const MOTS_CLES = new Set([
  'type', 'description', 'properties', 'required', 'additionalProperties', 'items', 'enum',
  'minLength', 'maxLength', 'minItems', 'maxItems', 'minimum', 'maximum',
]);

/** Copie du schéma pour l'API : mots-clés acceptés seulement, bornes redites dans la description. */
export function schemaPourApi(s: SchemaJson): SchemaJson {
  const rappels: string[] = [];
  const borne = (unite: string, min?: number, max?: number) => {
    if (min !== undefined && max !== undefined) rappels.push(`Entre ${min} et ${max} ${unite}.`);
    else if (max !== undefined) rappels.push(`Au plus ${max} ${unite}.`);
    else if (min !== undefined) rappels.push(`Au moins ${min} ${unite}.`);
  };
  if (s.type === 'string') borne('caractères', s.minLength, s.maxLength);
  if (s.type === 'number' || s.type === 'integer') {
    if (s.minimum !== undefined || s.maximum !== undefined) borne('(valeur)', s.minimum, s.maximum);
  }
  if (s.type === 'array') borne('éléments', s.minItems !== undefined && s.minItems > 1 ? s.minItems : undefined, s.maxItems);

  const out: SchemaJson = { type: s.type };
  const description = [s.description, ...rappels].filter(Boolean).join(' ');
  if (description) out.description = description;
  if (s.enum) out.enum = [...s.enum];
  if (s.type === 'object') {
    out.additionalProperties = false;
    out.properties = Object.fromEntries(Object.entries(s.properties || {}).map(([k, v]) => [k, schemaPourApi(v)]));
    if (s.required) out.required = [...s.required];
  }
  if (s.type === 'array') {
    if (s.items) out.items = schemaPourApi(s.items);
    if (s.minItems === 0 || s.minItems === 1) out.minItems = s.minItems;
  }
  return out;
}

/**
 * Jetons de sortie qu'une réponse conforme peut atteindre au plus, d'après
 * les bornes du schéma (2 caractères par jeton, majorant prudent, plus
 * la syntaxe JSON). null si une chaîne ou un tableau n'a pas de borne.
 */
export function sortieMaxJetons(s: SchemaJson): number | null {
  switch (s.type) {
    case 'string': {
      if (s.enum) return 8 + Math.ceil(Math.max(...s.enum.map(x => String(x).length)) / 2);
      return s.maxLength === undefined ? null : 8 + Math.ceil(s.maxLength / 2);
    }
    case 'number':
    case 'integer':
    case 'boolean':
      return 8;
    case 'array': {
      if (s.maxItems === undefined || !s.items) return null;
      const un = sortieMaxJetons(s.items);
      return un === null ? null : 4 + s.maxItems * (un + 1);
    }
    case 'object': {
      let total = 4;
      for (const [k, v] of Object.entries(s.properties || {})) {
        const n = sortieMaxJetons(v);
        if (n === null) return null;
        total += n + 4 + Math.ceil(k.length / 2);
      }
      return total;
    }
  }
  return null;
}

/**
 * Énumérations : la casse n'est pas garantie par la sortie structurée.
 * Une valeur qui ne diffère que par la casse est ramenée à la valeur
 * permise ; la validation se fait ensuite sur la valeur ramenée.
 */
export function normaliser(schema: SchemaJson, v: unknown): unknown {
  if (schema.type === 'string' && schema.enum && typeof v === 'string' && !schema.enum.includes(v)) {
    const trouve = schema.enum.find(x => typeof x === 'string' && x.toLowerCase() === v.toLowerCase());
    return trouve ?? v;
  }
  if (schema.type === 'object' && v && typeof v === 'object' && !Array.isArray(v)) {
    const props = schema.properties || {};
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, props[k] ? normaliser(props[k], x) : x]));
  }
  if (schema.type === 'array' && Array.isArray(v) && schema.items) return v.map(x => normaliser(schema.items as SchemaJson, x));
  return v;
}

/** Erreurs de validation (chemin : problème). Vide = conforme. */
export function valider(schema: SchemaJson, v: unknown, chemin = '$'): string[] {
  const e: string[] = [];
  switch (schema.type) {
    case 'object': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return [`${chemin} : objet attendu`];
      const o = v as Record<string, unknown>;
      for (const k of schema.required || []) if (!(k in o)) e.push(`${chemin}.${k} : manquant`);
      const props = schema.properties || {};
      for (const k of Object.keys(o)) {
        if (props[k]) e.push(...valider(props[k], o[k], `${chemin}.${k}`));
        else if (schema.additionalProperties === false) e.push(`${chemin}.${k} : non prévu`);
      }
      break;
    }
    case 'array': {
      if (!Array.isArray(v)) return [`${chemin} : tableau attendu`];
      if (schema.minItems !== undefined && v.length < schema.minItems) e.push(`${chemin} : au moins ${schema.minItems} éléments`);
      if (schema.maxItems !== undefined && v.length > schema.maxItems) e.push(`${chemin} : au plus ${schema.maxItems} éléments`);
      if (schema.items) v.forEach((x, i) => e.push(...valider(schema.items as SchemaJson, x, `${chemin}[${i}]`)));
      break;
    }
    case 'string': {
      if (typeof v !== 'string') return [`${chemin} : texte attendu`];
      if (schema.minLength !== undefined && v.trim().length < schema.minLength) e.push(`${chemin} : trop court`);
      if (schema.maxLength !== undefined && v.length > schema.maxLength) e.push(`${chemin} : trop long`);
      if (schema.enum && !schema.enum.includes(v)) e.push(`${chemin} : valeur non permise`);
      break;
    }
    case 'number':
    case 'integer': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return [`${chemin} : nombre attendu`];
      if (schema.type === 'integer' && !Number.isInteger(v)) e.push(`${chemin} : entier attendu`);
      if (schema.minimum !== undefined && v < schema.minimum) e.push(`${chemin} : sous le minimum`);
      if (schema.maximum !== undefined && v > schema.maximum) e.push(`${chemin} : au-dessus du maximum`);
      if (schema.enum && !schema.enum.includes(v)) e.push(`${chemin} : valeur non permise`);
      break;
    }
    case 'boolean':
      if (typeof v !== 'boolean') return [`${chemin} : booléen attendu`];
      break;
  }
  return e;
}

/** Lit le JSON d'une réponse : texte brut, ou bloc ```json … ``` si le modèle en a ajouté un. */
export function lireJson(texte: string): { ok: true; valeur: unknown } | { ok: false } {
  const t = String(texte || '').trim();
  const bloc = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  try { return { ok: true, valeur: JSON.parse(bloc ? bloc[1] : t) }; }
  catch { return { ok: false }; }
}

/** Lit puis valide une sortie. */
export function sortieConforme(schema: SchemaJson, texte: string): { ok: true; valeur: unknown } | { ok: false; erreurs: string[] } {
  const j = lireJson(texte);
  if (!j.ok) return { ok: false, erreurs: ['$ : JSON illisible'] };
  const valeur = normaliser(schema, j.valeur);
  const erreurs = valider(schema, valeur);
  return erreurs.length ? { ok: false, erreurs } : { ok: true, valeur };
}

/** Schéma conforme au sous-ensemble accepté ? (contrôle des schémas déclarés par les moteurs) */
export function schemaAccepte(s: SchemaJson, profondeur = 0): boolean {
  if (!s || typeof s !== 'object' || Array.isArray(s) || profondeur > 8) return false;
  if (Object.keys(s).some(k => !MOTS_CLES.has(k))) return false;
  if (!['object', 'array', 'string', 'number', 'integer', 'boolean'].includes(s.type)) return false;
  if (s.enum !== undefined && (!Array.isArray(s.enum) || !s.enum.length)) return false;
  if (s.type === 'object') {
    if (s.additionalProperties !== false || !s.properties) return false;
    const cles = Object.keys(s.properties);
    if ((s.required || []).some(k => !cles.includes(k))) return false;
    return cles.every(k => schemaAccepte(s.properties![k], profondeur + 1));
  }
  if (s.type === 'array') return !!s.items && schemaAccepte(s.items, profondeur + 1);
  return true;
}

/* ─── Schémas communs ─────────────────────────────────────────────
   Les moteurs (G06 contenus, G14 blog) déclarent les leurs ; ceux-ci
   servent de base et de référence aux tests. */

export const SCHEMA_BROUILLON: SchemaJson = {
  type: 'object',
  additionalProperties: false,
  required: ['titre', 'corps'],
  properties: {
    titre: { type: 'string', minLength: 3, maxLength: 140 },
    corps: { type: 'string', minLength: 20, maxLength: 20_000 },
    langue: { type: 'string', enum: ['fr', 'sv', 'en'] },
  },
};

export const SCHEMA_SYNTHESE: SchemaJson = {
  type: 'object',
  additionalProperties: false,
  required: ['points'],
  properties: {
    points: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string', minLength: 3, maxLength: 400 } },
  },
};
