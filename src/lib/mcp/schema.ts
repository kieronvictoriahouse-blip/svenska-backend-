/* ═══════════════════════════════════════════════════════════════════
   Validation stricte des entrées d'outils (sous-ensemble de JSON Schema
   2020-12) : type, enum, const, bornes, longueurs, motif, format date,
   tableaux, objets fermés (additionalProperties: false obligatoire).

   Écrite ici plutôt qu'importée : zéro dépendance ajoutée au dépôt
   public, et le même schéma sert à la fois à la découverte (tools/list)
   et au contrôle côté serveur, à chaque appel.
   ═══════════════════════════════════════════════════════════════════ */

export type Schema = {
  type?: 'object' | 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'null' | Array<'string' | 'integer' | 'number' | 'boolean' | 'null' | 'object' | 'array'>;
  description?: string;
  title?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  enum?: Array<string | number | boolean | null>;
  const?: unknown;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: 'date' | 'uuid';
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  default?: unknown;
  examples?: unknown[];
};

const JOUR = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function typeDe(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

function accepte(attendu: string, reel: string): boolean {
  return attendu === reel || (attendu === 'number' && reel === 'integer');
}

/** Renvoie la liste des erreurs (vide si valide). */
export function valider(schema: Schema, valeur: unknown, chemin = 'arguments', erreurs: string[] = []): string[] {
  if (erreurs.length >= 10) return erreurs;
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const reel = typeDe(valeur);
    if (!types.some(t => accepte(t, reel))) {
      erreurs.push(`${chemin} : type ${reel} reçu, ${types.join(' ou ')} attendu`);
      return erreurs;
    }
  }
  if (schema.const !== undefined && valeur !== schema.const) erreurs.push(`${chemin} : valeur imposée ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(valeur as any)) erreurs.push(`${chemin} : valeur hors liste (${schema.enum.join(', ')})`);
  if (typeof valeur === 'number') {
    if (!Number.isFinite(valeur)) erreurs.push(`${chemin} : nombre non fini`);
    if (schema.minimum !== undefined && valeur < schema.minimum) erreurs.push(`${chemin} : minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && valeur > schema.maximum) erreurs.push(`${chemin} : maximum ${schema.maximum}`);
    if (schema.exclusiveMinimum !== undefined && valeur <= schema.exclusiveMinimum) erreurs.push(`${chemin} : doit dépasser ${schema.exclusiveMinimum}`);
  }
  if (typeof valeur === 'string') {
    const n = Array.from(valeur).length;
    if (schema.minLength !== undefined && n < schema.minLength) erreurs.push(`${chemin} : ${schema.minLength} caractères au moins`);
    if (schema.maxLength !== undefined && n > schema.maxLength) erreurs.push(`${chemin} : ${schema.maxLength} caractères au plus`);
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(valeur)) erreurs.push(`${chemin} : format invalide`);
    if (schema.format === 'date' && (!JOUR.test(valeur) || Number.isNaN(Date.parse(valeur + 'T00:00:00Z')))) erreurs.push(`${chemin} : date AAAA-MM-JJ attendue`);
    if (schema.format === 'uuid' && !UUID.test(valeur)) erreurs.push(`${chemin} : identifiant UUID attendu`);
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(valeur)) erreurs.push(`${chemin} : caractère de contrôle interdit`);
  }
  if (Array.isArray(valeur)) {
    if (schema.minItems !== undefined && valeur.length < schema.minItems) erreurs.push(`${chemin} : ${schema.minItems} éléments au moins`);
    if (schema.maxItems !== undefined && valeur.length > schema.maxItems) erreurs.push(`${chemin} : ${schema.maxItems} éléments au plus`);
    if (schema.uniqueItems && new Set(valeur.map(v => JSON.stringify(v))).size !== valeur.length) erreurs.push(`${chemin} : éléments en double`);
    if (schema.items) valeur.forEach((v, i) => valider(schema.items!, v, `${chemin}[${i}]`, erreurs));
  }
  if (typeDe(valeur) === 'object') {
    const o = valeur as Record<string, unknown>;
    for (const r of schema.required || []) if (!(r in o) || o[r] === undefined) erreurs.push(`${chemin}.${r} : obligatoire`);
    const props = schema.properties || {};
    for (const [k, v] of Object.entries(o)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') { erreurs.push(`${chemin} : clé interdite ${k}`); continue; }
      if (props[k]) valider(props[k], v, `${chemin}.${k}`, erreurs);
      else if (schema.additionalProperties === false || schema.additionalProperties === undefined) erreurs.push(`${chemin}.${k} : propriété inconnue`);
      else if (typeof schema.additionalProperties === 'object') valider(schema.additionalProperties, v, `${chemin}.${k}`, erreurs);
    }
  }
  return erreurs;
}

/** Applique les valeurs par défaut de premier niveau (copie). */
export function avecDefauts(schema: Schema, args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...args };
  for (const [k, s] of Object.entries(schema.properties || {})) {
    if (out[k] === undefined && s.default !== undefined) out[k] = s.default;
  }
  return out;
}

/** Contrôle de cohérence des schémas déclarés (appelé par les tests et au démarrage). */
export function schemaFerme(schema: Schema, chemin = 'schema'): string[] {
  const e: string[] = [];
  if (schema.type === 'object') {
    if (schema.additionalProperties !== false) e.push(`${chemin} : additionalProperties doit valoir false`);
    for (const [k, s] of Object.entries(schema.properties || {})) e.push(...schemaFerme(s, `${chemin}.${k}`));
    for (const r of schema.required || []) if (!schema.properties?.[r]) e.push(`${chemin} : requis inconnu ${r}`);
  }
  if (schema.type === 'string' && schema.maxLength === undefined && !schema.enum && !schema.format && schema.const === undefined) {
    e.push(`${chemin} : chaîne sans maxLength`);
  }
  if (schema.type === 'array') {
    if (schema.maxItems === undefined) e.push(`${chemin} : tableau sans maxItems`);
    if (schema.items) e.push(...schemaFerme(schema.items, `${chemin}[]`));
  }
  return e;
}

/* Raccourcis de déclaration. */
export const S = {
  objet(props: Record<string, Schema>, requis: string[] = []): Schema {
    return { type: 'object', properties: props, required: requis, additionalProperties: false };
  },
  texte(description: string, max = 200, extra: Partial<Schema> = {}): Schema {
    return { type: 'string', description, maxLength: max, ...extra };
  },
  entier(description: string, min: number, max: number, defaut?: number): Schema {
    return { type: 'integer', description, minimum: min, maximum: max, ...(defaut !== undefined ? { default: defaut } : {}) };
  },
  nombre(description: string, min: number, max: number): Schema {
    return { type: 'number', description, minimum: min, maximum: max };
  },
  booleen(description: string, defaut?: boolean): Schema {
    return { type: 'boolean', description, ...(defaut !== undefined ? { default: defaut } : {}) };
  },
  choix(description: string, valeurs: string[], defaut?: string): Schema {
    return { type: 'string', description, enum: valeurs, ...(defaut !== undefined ? { default: defaut } : {}) };
  },
  date(description: string): Schema {
    return { type: 'string', format: 'date', description };
  },
  uuid(description: string): Schema {
    return { type: 'string', format: 'uuid', description };
  },
  liste(description: string, items: Schema, max: number, min = 0): Schema {
    return { type: 'array', description, items, maxItems: max, minItems: min };
  },
};
