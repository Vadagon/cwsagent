// A small JSON Schema check, enough for publish.schema.json: type (one or a
// list), const, enum, required, properties, additionalProperties, items,
// pattern, maxItems, maxLength, minLength. "format" is not enforced (an empty
// promo video clears it). No dependencies.
import { readFileSync } from 'node:fs';

export const publishSchema = () => JSON.parse(readFileSync(new URL('../schemas/publish.schema.json', import.meta.url), 'utf8'));

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v, t) => t === typeOf(v) || (t === 'number' && typeof v === 'number');

/** Problems as "path: message" strings; empty when the value fits. */
export function validate(value, schema, path = '') {
  const out = [];
  const at = path || '(root)';
  if (schema.const !== undefined && value !== schema.const) out.push(`${at}: must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) out.push(`${at}: must be one of ${schema.enum.join(', ')}`);
  if (schema.type) {
    const types = [schema.type].flat();
    if (!types.some((t) => isType(value, t))) { out.push(`${at}: must be ${types.join(' or ')}, not ${typeOf(value)}`); return out; }
  }
  if (typeof value === 'string') {
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) out.push(`${at}: doesn't match ${schema.pattern}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) out.push(`${at}: ${value.length} characters; the limit is ${schema.maxLength}`);
    if (schema.minLength !== undefined && value.length < schema.minLength) out.push(`${at}: at least ${schema.minLength} characters`);
  }
  if (Array.isArray(value)) {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) out.push(`${at}: ${value.length} items; at most ${schema.maxItems}`);
    if (schema.items) value.forEach((v, i) => out.push(...validate(v, schema.items, `${path}[${i}]`)));
  } else if (value && typeof value === 'object') {
    for (const k of schema.required ?? []) if (value[k] === undefined) out.push(`${at}: ${k} is required`);
    for (const [k, v] of Object.entries(value)) {
      const sub = schema.properties?.[k] ?? (typeof schema.additionalProperties === 'object' ? schema.additionalProperties : null);
      if (sub) out.push(...validate(v, sub, path ? `${path}.${k}` : k));
      else if (schema.additionalProperties === false) out.push(`${at}: unknown key ${k}`);
    }
  }
  return out;
}
