/**
 * One spelling for a union of plain types, whatever zod wrote it.
 *
 * `z.toJSONSchema` writes `z.string().nullable()` as `{ anyOf: [{ type: 'string' }, { type: 'null' }] }`
 * up to zod 4.4 and as `{ type: ['string', 'null'] }` from 4.5. Both say the same thing. A vertical's
 * lockfile decides its zod, and `model.json`, `openapi.json` and `asyncapi.json` are checked in and
 * compared with what re-emitting gives (D-76), so a lockfile that moved zod refused a release whose
 * source had not changed: the first push of every new scaffold, for one.
 *
 * The emitters write the `anyOf` spelling, which is what the files checked in before carry, and
 * whatever compares two emitted files reads both through this first.
 *
 * Only equal meanings are brought together. A zod that also changed what a schema ACCEPTS (a
 * date-time needs its seconds from 4.5, say) still reads as a change, because it is one.
 */

/** Keywords whose value is data, not a schema: a default of `{ type: ['a', 'b'] }` stays as it is. */
const LITERALS = new Set(['default', 'enum', 'const', 'examples', 'example']);
/** Keywords whose keys are names: a field called `default` is a field. */
const NAME_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'schemas', 'responses', 'content', 'entities']);

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The plain types a union of nothing but plain types names, in order, or null for any other schema. */
function plainTypes(schema: Record<string, unknown>): string[] | null {
  if (Array.isArray(schema.type)) {
    return 'anyOf' in schema || !schema.type.every((t) => typeof t === 'string') ? null : (schema.type as string[]);
  }
  if ('type' in schema || !Array.isArray(schema.anyOf)) return null;
  const types: string[] = [];
  for (const branch of schema.anyOf as unknown[]) {
    if (!isRecord(branch) || Object.keys(branch).length !== 1) return null;
    const of = typeof branch.type === 'string' ? [branch.type] : plainTypes(branch);
    if (!of) return null;
    types.push(...of);
  }
  return types;
}

function walk(value: unknown, names: boolean): unknown {
  if (Array.isArray(value)) return value.map((v) => walk(v, false));
  if (!isRecord(value)) return value;
  const named = new Set(names ? null : plainTypes(value));
  // One type is not a union: `type: ['string']` and a lone branch stay as written.
  const types = named.size > 1 ? [...named] : null;
  const entries = Object.entries(value)
    .filter(([k]) => !types || (k !== 'type' && k !== 'anyOf'))
    .map(([k, v]): [string, unknown] => [k, !names && LITERALS.has(k) ? v : walk(v, !names && NAME_MAPS.has(k))]);
  if (!types) return Object.fromEntries(entries);
  // Where zod 4.4 puts it: after a `default`, before everything else.
  const at = entries.findIndex(([k]) => k === 'default') + 1;
  entries.splice(at, 0, ['anyOf', types.map((type) => ({ type }))]);
  return Object.fromEntries(entries);
}

/**
 * `schema`, or a whole emitted document holding schemas, with every union of plain types written as
 * `anyOf`. A new value; the input is untouched. Applying it twice gives what applying it once does.
 */
export function oneSchemaShape<T>(schema: T): T {
  return walk(schema, false) as T;
}
