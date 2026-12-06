import type { SchemaJson } from './types';

/* ═══════════════════════════════════════════════════════════════
   PASSERELLE IA — SORTIES STRUCTURÉES

   Chaque tâche déclare le schéma de sa sortie. Le modèle reçoit ce schéma
   (sortie structurée), mais la passerelle ne lui fait pas confiance : la
   réponse est relue et validée ici. Une sortie non conforme est rejetée
   et le brouillon est « non généré » (aucune nouvelle tentative cachée :
   l'appelant décide, avec une nouvelle réservation).

   Validateur volontairement réduit au sous-ensemble de JSON Schema que
   l'API Anthropic accepte en sortie structurée (objets fermés, tableaux, chaînes
   bornées, nombres bornés, énumérations).
   ═══════════════════════════════════════════════════════════════ */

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
  const erreurs = valider(schema, j.valeur);
  return erreurs.length ? { ok: false, erreurs } : { ok: true, valeur: j.valeur };
}

/** Schéma conforme au sous-ensemble accepté ? (contrôle des schémas déclarés par les moteurs) */
export function schemaAccepte(s: SchemaJson, profondeur = 0): boolean {
  if (!s || typeof s !== 'object' || profondeur > 8) return false;
  if (!['object', 'array', 'string', 'number', 'integer', 'boolean'].includes(s.type)) return false;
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
