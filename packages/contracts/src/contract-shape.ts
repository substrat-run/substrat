/**
 * Does an offer fit a use? The comparison of app-contracts.md §4 (D-84, D-89): one function, shared
 * by the push that checks a contract against what is bound to it and the install that binds a use to
 * an offering install. Pure, and it refuses nothing itself: a caller decides what a misfit refuses.
 *
 * A contract's schemas are JSON Schema (2020-12, as `z.toJSONSchema` writes it) restricted to a
 * subset whose comparison can be decided: objects, arrays, strings, numbers, integers, booleans,
 * enums and `const`, null, required and optional fields, local `$ref`s (resolved first), and three
 * shapes the owner admitted on 2026-12-08 (#3977): a tagged union, a nullable field and a record.
 * Bounds, formats and `default` are annotations, ignored when shapes are compared (owner decision
 * 2026-12-10). Anything else is outside the subset, and `contractSchemaOutsideSubset` names the
 * keyword, so a push can refuse it in words.
 *
 * One relation does the work: every value the PRODUCER may send is a value the CONSUMER accepts.
 * Where the use sends (an operation's input), the use produces and the offer consumes. Where the use
 * reads (an operation's output, an event's payload), the offer produces and the use consumes. A
 * field the producer sends and the consumer does not declare is ignored where the use reads, which is
 * the duck typing: a use is usually a subset of the definition, and `additionalProperties: false`,
 * which zod writes on every object it emits as output, is not read as a refusal of more.
 *
 * Where the use sends, a CLOSED offer input is honoured: zod writes `additionalProperties: false` on
 * an input only for a strict object, and the host parses an operation's input with that schema, so a
 * field the use may send and the offer does not declare would be refused on every call that carries it.
 */

/** Which way values travel between the use and the offer. */
export type ContractDirection = 'sends' | 'reads';

/** One reason an offer does not fit a use, at a field path (`''` is the schema itself). */
export interface ContractMisfit {
  readonly path: string;
  readonly reason: string;
}

/** Where a schema leaves the comparable subset, and the keyword that takes it out. */
export interface ContractSchemaProblem {
  readonly path: string;
  readonly keyword: string;
  readonly reason: string;
}

/**
 * Keys that describe or bound a value without changing its shape. A match ignores them, and so does
 * the subset check (owner decision 2026-12-10). `additionalProperties: false` and `true` are handled
 * where objects are, for the reason in the header.
 */
const IGNORED = new Set([
  '$schema',
  '$id',
  '$comment',
  'title',
  'description',
  'examples',
  'default',
  'deprecated',
  'readOnly',
  'writeOnly',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'contentEncoding',
  'contentMediaType',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
]);

type Literal = string | number | boolean;
type Scalar = 'string' | 'number' | 'integer' | 'boolean';

/** A value's shape once a schema is normalised: whether it may be null, and what else it may be. */
interface Shape {
  readonly nullable: boolean;
  /** Null alone when absent. */
  readonly base: Base | null;
}

type Base =
  | { readonly kind: 'scalar'; readonly type: Scalar }
  | { readonly kind: 'enum'; readonly values: readonly Literal[] }
  | { readonly kind: 'array'; readonly items: Shape }
  | ObjectBase
  | RecordBase
  | { readonly kind: 'tagged'; readonly key: string; readonly branches: ReadonlyMap<Literal, ObjectBase> };

interface ObjectBase {
  readonly kind: 'object';
  readonly fields: ReadonlyMap<string, Shape>;
  readonly required: ReadonlySet<string>;
  /** `additionalProperties: false`: a field it does not declare is refused. Read where the use sends. */
  readonly closed: boolean;
}

interface RecordBase {
  readonly kind: 'record';
  /** Any string when null; otherwise the finite set of keys. */
  readonly keys: ReadonlySet<string> | null;
  readonly required: ReadonlySet<string>;
  readonly values: Shape;
}

class OutsideSubset extends Error {
  constructor(
    readonly path: string,
    readonly keyword: string,
    readonly reason: string,
  ) {
    super(`${path || 'the schema'}: ${reason}`);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const at = (path: string, field: string) => (path ? `${path}.${field}` : field);
const show = (v: Literal) => JSON.stringify(v);

/**
 * The schema with every local `$ref` replaced by what it points at, and the definitions dropped. A
 * reference that loops back on itself is left in place, and the subset check refuses it: a recursive
 * shape cannot be compared by unfolding. Whether a contract shares `$defs` across its operations is
 * still open (#3977), so a reference resolves within the one schema that carries it.
 */
function resolveRefs(schema: unknown, root: unknown, seen: readonly string[]): unknown {
  if (Array.isArray(schema)) return schema.map((v) => resolveRefs(v, root, seen));
  if (!isRecord(schema)) return schema;
  const ref = schema.$ref;
  if (typeof ref === 'string' && ref.startsWith('#/') && !seen.includes(ref)) {
    let target: unknown = root;
    for (const part of ref.slice(2).split('/')) {
      target = isRecord(target) ? target[part.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
    }
    if (target !== undefined) {
      const { $ref: _ref, ...siblings } = schema;
      const resolved = resolveRefs(target, root, [...seen, ref]);
      return Object.keys(siblings).length && isRecord(resolved)
        ? { ...resolved, ...(resolveRefs(siblings, root, seen) as Record<string, unknown>) }
        : resolved;
    }
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === '$defs' || k === 'definitions') continue;
    out[k] = resolveRefs(v, root, seen);
  }
  return out;
}

const SCALARS = new Set<string>(['string', 'number', 'integer', 'boolean']);

/** A schema as a `Shape`, or `OutsideSubset` naming the first keyword the comparison cannot decide. */
function normalise(schema: unknown, path: string): Shape {
  if (!isRecord(schema)) throw new OutsideSubset(path, 'schema', 'is not a schema object');
  if ('$ref' in schema) throw new OutsideSubset(path, '$ref', 'refers to itself, or to something not in this schema');
  for (const k of Object.keys(schema)) {
    if (IGNORED.has(k)) continue;
    if (!KNOWN.has(k)) throw new OutsideSubset(path, k, `uses '${k}', which a contract's schema cannot`);
  }

  const union = schema.oneOf ?? schema.anyOf;
  if (union !== undefined) {
    const word = schema.oneOf !== undefined ? 'oneOf' : 'anyOf';
    if (!Array.isArray(union) || union.length === 0) throw new OutsideSubset(path, word, `'${word}' lists no branches`);
    for (const k of Object.keys(schema)) {
      if (k !== word && !IGNORED.has(k)) throw new OutsideSubset(path, k, `has '${k}' beside '${word}'`);
    }
    const branches = union.map((b, i) => normalise(b, `${path}<${i}>`));
    const nullable = branches.some((b) => b.nullable);
    const bases = branches.map((b) => b.base).filter((b): b is Base => b !== null);
    if (bases.length === 0) return { nullable: true, base: null };
    if (bases.length === 1) return { nullable, base: bases[0]! };
    return { nullable, base: tagged(bases, path, word) };
  }

  if ('const' in schema || 'enum' in schema) {
    const raw = 'const' in schema ? [schema.const] : schema.enum;
    if ('const' in schema && 'enum' in schema) throw new OutsideSubset(path, 'enum', "has both 'const' and 'enum'");
    if (!Array.isArray(raw) || raw.length === 0) throw new OutsideSubset(path, 'enum', 'lists no values');
    const values: Literal[] = [];
    let nullable = false;
    for (const v of raw) {
      if (v === null) nullable = true;
      else if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) values.push(v);
      else throw new OutsideSubset(path, 'enum', 'lists a value that is not a string, number, boolean or null');
    }
    if ('type' in schema) {
      const types = typesOf(schema.type, path);
      for (const v of values) {
        if (!types.some((t) => literalIs(v, t))) throw new OutsideSubset(path, 'enum', `lists ${show(v)}, which its 'type' does not admit`);
      }
      if (nullable && !types.includes('null')) throw new OutsideSubset(path, 'enum', "lists null, which its 'type' does not admit");
    }
    return { nullable, base: values.length ? { kind: 'enum', values: [...new Set(values)] } : null };
  }

  if (!('type' in schema)) throw new OutsideSubset(path, 'type', 'says nothing about its type');
  const types = typesOf(schema.type, path);
  const nullable = types.includes('null');
  const rest = types.filter((t) => t !== 'null');
  if (rest.length === 0) return { nullable: true, base: null };
  if (rest.length > 1) throw new OutsideSubset(path, 'type', `may be any of ${rest.join(', ')}, a union with no tag`);
  const type = rest[0]!;
  for (const k of Object.keys(schema)) {
    if (k === 'type' || IGNORED.has(k)) continue;
    if (!(type === 'array' ? ARRAY_KEYS : type === 'object' ? OBJECT_KEYS : new Set<string>()).has(k)) {
      throw new OutsideSubset(path, k, `has '${k}', which a ${type} cannot carry here`);
    }
  }
  if (type === 'array') {
    if (!('items' in schema)) throw new OutsideSubset(path, 'items', 'is an array that says nothing about its items');
    return { nullable, base: { kind: 'array', items: normalise(schema.items, `${path}[]`) } };
  }
  if (type === 'object') return { nullable, base: objectOf(schema, path) };
  return { nullable, base: { kind: 'scalar', type: type as Scalar } };
}

const KNOWN = new Set([
  'type',
  'enum',
  'const',
  'oneOf',
  'anyOf',
  'items',
  'properties',
  'required',
  'additionalProperties',
  'propertyNames',
  '$ref',
  '$defs',
  'definitions',
]);
const ARRAY_KEYS = new Set(['items']);
const OBJECT_KEYS = new Set(['properties', 'required', 'additionalProperties', 'propertyNames']);

function typesOf(type: unknown, path: string): string[] {
  const list = Array.isArray(type) ? type : [type];
  if (list.length === 0) throw new OutsideSubset(path, 'type', 'lists no type');
  for (const t of list) {
    if (typeof t !== 'string' || !(SCALARS.has(t) || t === 'null' || t === 'array' || t === 'object')) {
      throw new OutsideSubset(path, 'type', `names a type, ${JSON.stringify(t)}, a contract cannot use`);
    }
  }
  return list as string[];
}

function literalIs(v: Literal, type: string): boolean {
  if (type === 'string') return typeof v === 'string';
  if (type === 'boolean') return typeof v === 'boolean';
  if (type === 'integer') return typeof v === 'number' && Number.isInteger(v);
  return type === 'number' && typeof v === 'number';
}

function requiredOf(schema: Record<string, unknown>, path: string): Set<string> {
  if (!('required' in schema)) return new Set();
  const r = schema.required;
  if (!Array.isArray(r) || r.some((x) => typeof x !== 'string')) throw new OutsideSubset(path, 'required', 'is not a list of field names');
  return new Set(r as string[]);
}

function objectOf(schema: Record<string, unknown>, path: string): ObjectBase | RecordBase {
  const required = requiredOf(schema, path);
  const extra = schema.additionalProperties;
  // `false`, `true` and `{}` only close or open the object; a schema there is a record's values.
  const valued = isRecord(extra) && Object.keys(extra).some((k) => !IGNORED.has(k));
  if (extra !== undefined && typeof extra !== 'boolean' && !isRecord(extra)) {
    throw new OutsideSubset(path, 'additionalProperties', 'is neither a schema nor a boolean');
  }
  if (valued) {
    if ('properties' in schema) throw new OutsideSubset(path, 'properties', 'has fields beside a schema for every other key');
    let keys: Set<string> | null = null;
    if ('propertyNames' in schema) {
      const names = schema.propertyNames;
      if (!isRecord(names)) throw new OutsideSubset(path, 'propertyNames', 'is not a schema');
      const n = normalise(names, `${path}{}`);
      if (n.nullable || n.base === null) throw new OutsideSubset(path, 'propertyNames', 'admits a key that is not a string');
      if (n.base.kind === 'enum') {
        if (n.base.values.some((v) => typeof v !== 'string')) throw new OutsideSubset(path, 'propertyNames', 'lists a key that is not a string');
        keys = new Set(n.base.values as string[]);
      } else if (!(n.base.kind === 'scalar' && n.base.type === 'string')) {
        throw new OutsideSubset(path, 'propertyNames', 'says something about keys other than a string type or a list of them');
      }
    }
    for (const k of required) {
      if (keys && !keys.has(k)) throw new OutsideSubset(path, 'required', `requires '${k}', a key it does not admit`);
    }
    return { kind: 'record', keys, required, values: normalise(extra, `${path}[*]`) };
  }
  if ('propertyNames' in schema) throw new OutsideSubset(path, 'propertyNames', 'limits keys of an object that has no schema for their values');
  const props = schema.properties ?? {};
  if (!isRecord(props)) throw new OutsideSubset(path, 'properties', 'is not a map of fields');
  const fields = new Map<string, Shape>();
  for (const [name, s] of Object.entries(props)) fields.set(name, normalise(s, at(path, name)));
  for (const k of required) {
    if (!fields.has(k)) throw new OutsideSubset(path, 'required', `requires '${k}', a field it does not declare`);
  }
  return { kind: 'object', fields, required, closed: extra === false };
}

/**
 * Two or more branches, each an object, as a tagged union: one field, required in every branch, a
 * single `const` value in each, and a different value in each. Two branches sharing a value are
 * refused, since a value with both branches' fields would satisfy both, which `oneOf` rejects.
 */
function tagged(bases: Base[], path: string, word: string): Base {
  const objects = bases.filter((b): b is ObjectBase => b.kind === 'object');
  if (objects.length !== bases.length) throw new OutsideSubset(path, word, 'is a union of branches that are not all objects');
  const tagOf = (o: ObjectBase, key: string): Literal | undefined => {
    const f = o.fields.get(key);
    return o.required.has(key) && f && !f.nullable && f.base?.kind === 'enum' && f.base.values.length === 1 ? f.base.values[0] : undefined;
  };
  const candidates = [...objects[0]!.fields.keys()].filter((key) => objects.every((o) => tagOf(o, key) !== undefined)).sort();
  if (candidates.length === 0) throw new OutsideSubset(path, word, 'is a union whose branches carry no common tag');
  for (const key of candidates) {
    const branches = new Map<Literal, ObjectBase>();
    for (const o of objects) branches.set(tagOf(o, key)!, o);
    if (branches.size === objects.length) return { kind: 'tagged', key, branches };
  }
  throw new OutsideSubset(path, word, `is a union in which two branches share a tag value on '${candidates[0]}'`);
}

function parse(schema: unknown): Shape {
  return normalise(resolveRefs(schema, schema, []), '');
}

/**
 * Where `schema` leaves the comparable subset, or null when it is inside it. What a push refuses a
 * contract's schema for, in words.
 */
export function contractSchemaOutsideSubset(schema: unknown): ContractSchemaProblem | null {
  try {
    parse(schema);
    return null;
  } catch (e) {
    if (e instanceof OutsideSubset) return { path: e.path, keyword: e.keyword, reason: e.reason };
    throw e;
  }
}

/** Every value `p` (the producer) may send, `c` (the consumer) accepts. `strict`: see `fits`. */
function compare(p: Shape, c: Shape, path: string, strict: boolean, out: ContractMisfit[]): void {
  const where = path || 'the value';
  if (p.nullable && !c.nullable) out.push({ path, reason: `${where} may be null, which is not accepted` });
  if (p.base === null) return;
  if (c.base === null) {
    out.push({ path, reason: `${where} is not always null, which is all that is accepted` });
    return;
  }
  const pb = p.base;
  const cb = c.base;
  // A union produced: every branch must be accepted. A union consumed: the producer's tag picks one.
  if (pb.kind === 'tagged') {
    if (cb.kind === 'tagged' && cb.key === pb.key) {
      for (const [tag, branch] of pb.branches) {
        const accepted = cb.branches.get(tag);
        if (!accepted) out.push({ path, reason: `${where} may be the branch ${pb.key}=${show(tag)}, which is not accepted` });
        else compareObject(branch, accepted, path, strict, out);
      }
    } else {
      for (const branch of pb.branches.values()) compareBase(branch, cb, path, strict, out);
    }
    return;
  }
  compareBase(pb, cb, path, strict, out);
}

type Untagged = Exclude<Base, { kind: 'tagged' }>;

function compareBase(pb: Untagged, cb: Base, path: string, strict: boolean, out: ContractMisfit[]): void {
  const where = path || 'the value';
  if (cb.kind === 'tagged') {
    const tag = pb.kind === 'object' ? pb.fields.get(cb.key) : undefined;
    const value = pb.kind === 'object' && pb.required.has(cb.key) && tag?.base?.kind === 'enum' && tag.base.values.length === 1 ? tag.base.values[0]! : undefined;
    const branch = value === undefined ? undefined : cb.branches.get(value);
    if (pb.kind !== 'object' || value === undefined) out.push({ path, reason: `${where} carries no '${cb.key}' that picks a branch` });
    else if (!branch) out.push({ path, reason: `${where} is the branch ${cb.key}=${show(value)}, which is not accepted` });
    else compareObject(pb, branch, path, strict, out);
    return;
  }
  if (cb.kind === 'enum') {
    if (pb.kind !== 'enum') {
      out.push({ path, reason: `${where} may be any ${pb.kind === 'scalar' ? pb.type : pb.kind}, and only ${cb.values.map(show).join(', ')} is accepted` });
      return;
    }
    const missing = pb.values.filter((v) => !cb.values.includes(v));
    if (missing.length) out.push({ path, reason: `${where} may be ${missing.map(show).join(', ')}, which is not accepted` });
    return;
  }
  if (cb.kind === 'scalar') {
    if (pb.kind === 'enum') {
      const wrong = pb.values.filter((v) => !literalIs(v, cb.type));
      if (wrong.length) out.push({ path, reason: `${where} may be ${wrong.map(show).join(', ')}, which is not a ${cb.type}` });
      return;
    }
    if (pb.kind !== 'scalar' || !(pb.type === cb.type || (pb.type === 'integer' && cb.type === 'number'))) {
      out.push({ path, reason: `${where} is ${kindOf(pb)}, and ${cb.type} is accepted` });
    }
    return;
  }
  if (cb.kind === 'array') {
    if (pb.kind !== 'array') out.push({ path, reason: `${where} is ${kindOf(pb)}, and an array is accepted` });
    else compare(pb.items, cb.items, `${path}[]`, strict, out);
    return;
  }
  if (cb.kind === 'record') {
    if (pb.kind !== 'record') {
      out.push({ path, reason: `${where} is ${kindOf(pb)}, and a record is accepted` });
      return;
    }
    if (cb.keys !== null) {
      if (pb.keys === null) out.push({ path, reason: `${where} may have any key, and only ${[...cb.keys].sort().join(', ')} are accepted` });
      else {
        const extra = [...pb.keys].filter((k) => !cb.keys!.has(k)).sort();
        if (extra.length) out.push({ path, reason: `${where} may have the key ${extra.join(', ')}, which is not accepted` });
      }
    }
    for (const k of [...cb.required].sort()) {
      if (!pb.required.has(k)) out.push({ path: at(path, k), reason: `${at(path, k)} is required, and may be left out` });
    }
    compare(pb.values, cb.values, `${path}[*]`, strict, out);
    return;
  }
  if (pb.kind !== 'object') {
    out.push({ path, reason: `${where} is ${kindOf(pb)}, and an object is accepted` });
    return;
  }
  compareObject(pb, cb, path, strict, out);
}

function compareObject(pb: ObjectBase, cb: ObjectBase, path: string, strict: boolean, out: ContractMisfit[]): void {
  // Where the use sends, a closed offer input refuses what it does not declare (see the header).
  if (!strict && cb.closed) {
    for (const name of [...pb.fields.keys()].sort()) {
      const field = at(path, name);
      if (!cb.fields.has(name)) out.push({ path: field, reason: `${field} may be sent, and the offer does not accept it` });
    }
  }
  for (const [name, accepted] of [...cb.fields].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const field = at(path, name);
    const sent = pb.fields.get(name);
    if (!sent) {
      if (cb.required.has(name)) out.push({ path: field, reason: `${field} is required, and is never there` });
      else if (strict) out.push({ path: field, reason: `${field} is read, and is never there` });
      continue;
    }
    if (cb.required.has(name) && !pb.required.has(name)) out.push({ path: field, reason: `${field} is required, and may be left out` });
    compare(sent, accepted, field, strict, out);
  }
}

function kindOf(b: Base): string {
  if (b.kind === 'scalar') return `a ${b.type}`;
  if (b.kind === 'enum') return `one of ${b.values.map(show).join(', ')}`;
  if (b.kind === 'tagged') return `a union tagged on '${b.key}'`;
  return `a${b.kind === 'array' ? 'n' : ''} ${b.kind}`;
}

/**
 * Does the offer's schema fit the use's, for values travelling `direction`? An empty list when it
 * does; otherwise every misfit, by field path. Both schemas must be inside the subset: one that is
 * not throws, since a push refuses it before any comparison (`contractSchemaOutsideSubset`).
 *
 * Where the use reads, every field the use declares has to be one the offer carries: a use names
 * what it relies on, so a field it reads that the offer never sends is a misfit even when the use's
 * schema marks it optional. Where the use sends, a field the offer accepts and the use never sends is
 * fine, unless the offer requires it.
 */
export function contractSchemaFits(direction: ContractDirection, use: unknown, offer: unknown): ContractMisfit[] {
  return schemaFits(direction, use, offer, '');
}

/** `contractSchemaFits`, with every path starting at `root`. */
function schemaFits(direction: ContractDirection, use: unknown, offer: unknown, root: string): ContractMisfit[] {
  const u = parsed(use, 'the use');
  const o = parsed(offer, 'the offer');
  const out: ContractMisfit[] = [];
  if (direction === 'sends') compare(u, o, root, false, out);
  else compare(o, u, root, true, out);
  return out;
}

function parsed(schema: unknown, which: string): Shape {
  try {
    return parse(schema);
  } catch (e) {
    if (e instanceof OutsideSubset) throw new Error(`${which}'s schema is outside the comparable subset at ${e.path || 'its root'}: ${e.reason}`);
    throw e;
  }
}

/** An operation of a contract: the schema of its input and of its output. */
export interface ContractOperationShape {
  readonly input: unknown;
  readonly output: unknown;
}

/**
 * Does an offered operation fit a used one? The use sends the input and reads the output, so the
 * offer must accept every input the use may send, and send only outputs the use can read. Each
 * misfit's path starts `input` or `output`.
 */
export function contractOperationFits(use: ContractOperationShape, offer: ContractOperationShape): ContractMisfit[] {
  return [...schemaFits('sends', use.input, offer.input, 'input'), ...schemaFits('reads', use.output, offer.output, 'output')];
}

/** Does an offered event fit a used one? The use reads its payload. */
export function contractEventFits(use: { readonly payload: unknown }, offer: { readonly payload: unknown }): ContractMisfit[] {
  return contractSchemaFits('reads', use.payload, offer.payload);
}

/**
 * What an event of an entity contract says happened (K-75). A merge is one event on each entity:
 * `merged` on the one that goes, `absorbed` on the one that stays.
 */
export const CONTRACT_ENTITY_EVENTS = ['created', 'changed', 'deleted', 'merged', 'absorbed'] as const;
export type ContractEntityEvent = (typeof CONTRACT_ENTITY_EVENTS)[number];

/**
 * What a use of an entity contract must say it handles (K-75): a merge, and an erasure, which empties
 * the payloads of events already sent and not their envelopes. Both always, also against an app that
 * declares no merging today: it may tomorrow, and a copy that cannot follow is then already kept.
 */
export const CONTRACT_ENTITY_HANDLES = ['erasure', 'merge'] as const;
export type ContractEntityHandles = (typeof CONTRACT_ENTITY_HANDLES)[number];

/** An entity as a use relies on it: the list row, and the payload it reads from each kind of event. */
export interface ContractEntityUse {
  readonly identity: string;
  readonly row: unknown;
  readonly events?: Partial<Readonly<Record<ContractEntityEvent, { readonly payload: unknown }>>> | undefined;
  readonly handles?: readonly string[] | undefined;
}

/** An entity as an app offers it: the list that starts a copy, and the event types of each kind. */
export interface ContractEntityOffer {
  readonly identity: string;
  readonly list: { readonly row: unknown };
  readonly events: Partial<Readonly<Record<ContractEntityEvent, readonly { readonly type: string; readonly payload: unknown }[]>>>;
}

/**
 * Does an offered entity fit a used one (K-75)? The use reads the list's rows and every event type of
 * each kind it names, keys its copy by the same field, and handles merge and erasure. A merge the use
 * reads and the offer never sends is no misfit: it handles something that does not happen here.
 */
export function contractEntityFits(use: ContractEntityUse, offer: ContractEntityOffer): ContractMisfit[] {
  const out: ContractMisfit[] = [];
  for (const h of CONTRACT_ENTITY_HANDLES) {
    if (!use.handles?.includes(h)) out.push({ path: 'handles', reason: `the use does not say that it handles ${h}, so its copy could keep what the offering app removed` });
  }
  if (use.identity !== offer.identity) {
    out.push({ path: 'identity', reason: `the use keys its copy by '${use.identity}', and the offer identifies the entity by '${offer.identity}'` });
  }
  out.push(...schemaFits('reads', use.row, offer.list.row, 'row'));
  for (const kind of CONTRACT_ENTITY_EVENTS) {
    const read = use.events?.[kind];
    if (!read) continue;
    const sent = offer.events[kind] ?? [];
    if (sent.length === 0 && kind !== 'merged' && kind !== 'absorbed') out.push({ path: kind, reason: `the offer sends no '${kind}' event` });
    for (const e of sent) out.push(...schemaFits('reads', read.payload, e.payload, `${kind} (${e.type})`));
  }
  return out;
}
