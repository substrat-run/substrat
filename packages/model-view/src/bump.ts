/**
 * The semver bump a vertical's change calls for, computed from its artifacts of record (#2364).
 *
 * Choosing a bump is a judgement an agent makes with confidence and gets wrong, and a breaking
 * change marked `patch` looks exactly like a green release. A vertical already checks in every
 * fact the judgement needs — `model.json` (`lint:model`), `openapi.json` (`lint:api`) and
 * `PERMISSIONS.md` (`lint:permissions`), each held to the source by a `--check` re-emit — so the
 * bump is read off the diff of those three files instead of asked for. A fourth, `asyncapi.json`
 * (`lint:asyncapi`), carries what the vertical sends and receives and each message's delivery
 * policy (K-74); its rules are {@link classifyAsyncApi}'s, and a caller that does not hold it (a
 * host ranking a listed promote) leaves it out.
 *
 * The rules, one level per change, the bump being the highest. An INPUT is what a caller sends
 * (parameters, request bodies); an OUTPUT is what a caller reads (responses, stored rows in
 * `model.json`, event payloads).
 *
 *   - **major**: something removed or narrowed. An operation, field, entity, state, transition,
 *     response, media type, enum value, parent edge, derived handler or export; an input that
 *     became required, tighter (`minLength` up, `maxLength` down, …), closed to unnamed
 *     properties or `readOnly`; an output that may now be omitted, looser, or `writeOnly`; a
 *     type, key, table, initial state or `operationId` changed; trash terms changed.
 *   - **minor**: something added. An operation, field, entity, state, transition, enum value,
 *     response or stamp; an input that became optional or looser; an output that became required
 *     or tighter; a `default` added, changed or dropped (a caller who omits the value gets other
 *     behaviour); `readOnly`/`writeOnly` dropped, or set in the direction that does not use the
 *     field; `erasable` gained or lost (lost is flagged). Every permission change is at least
 *     minor and FLAGGED for the human checkpoint (CLAUDE.md, "Two human checkpoints") — a
 *     narrowing and a widening alike, since a key gaining a role is the risk surface it exists for.
 *   - **patch**: only what describes: the schema keywords `description`, `title`, `examples`,
 *     `example`, `$comment`, `deprecated` and any `x-*`; an operation's `summary`, `description`,
 *     `tags`, `externalDocs` and `deprecated`; `info`; a permission key's description.
 *
 * **What it cannot read is major.** A keyword, section or key this module does not know is
 * judged as a breaking change, never skipped. The CI check refuses a changeset that declares
 * LESS than this, so an unknown shape that read as "no change" would let a real break ship as a
 * patch. A false major costs a reviewed override line in the changeset; a false patch costs a
 * broken consumer. Teach this file the new shape instead.
 *
 * **Alternatives are a set** (#3569). `anyOf`, `oneOf` and `allOf` branches are matched whatever
 * order they are written in, so a reorder ranks no change, and only the branches left over are
 * ranked: an alternative removed from what a caller sends, or added to what a caller reads, is
 * major; the other way round is minor; an `allOf` branch, being a constraint, the opposite. A
 * `oneOf` change ranks below major only where its branches provably cannot overlap
 * (`compareBranches`). A promote of a listed app has no override (K-65), so a false major here is
 * a refused release: fix it in this file, never by ranking a real narrowing lower.
 *
 * One known limit, stated rather than fixed:
 *
 *   - **A component renamed with identical content ranks none.** `$ref`s are resolved before
 *     comparing, so `#/components/schemas/A` → `B` is invisible, although a client generated from
 *     `openapi.json` names its types after components. Nothing a caller sends or reads changed,
 *     and this repo's browser client is generated from `spec/model.ts`, not from component names.
 *
 * Pure: two texts in, a classification out. The filesystem and git half is the CLI's
 * `changeset.ts`. It reads the artifacts, never the TypeScript, which is what keeps it valid
 * across a change of authoring notation (`tools/model-diff.mts`). The same classifier is what
 * `substrat changeset` writes, what `--check` holds a hand-written changeset to, what a status
 * line can show, and what a promote of a LISTED app is ranked by (K-65, #3539): both hosts import
 * it from here, which is why it lives in this Apache-2.0 package and not in the CLI. It is its own
 * subpath (`@substrat-run/model-view/bump`), so a host importing it pulls in none of the renderer.
 */
import { oneSchemaShape } from '@substrat-run/contracts';
import { pluginWidening } from './plugin-widening.js';

export { pluginWidening, type PluginWideningChange } from './plugin-widening.js';
import {
  operationsTableProblem,
  operationsUnknownFor,
  permissionsSections,
  readRegistryTable,
  readRolesSection,
} from './concept.js';

export type Level = 'patch' | 'minor' | 'major';
export type Bump = 'none' | Level;
export type Artifact = 'model' | 'openapi' | 'permissions' | 'asyncapi' | 'manifest';

export interface Change {
  readonly level: Level;
  readonly artifact: Artifact;
  /** Where in the artifact, as a reader would name it (`POST /api/lists`, `entities.item.fields.text`). */
  readonly path: string;
  readonly detail: string;
  /** A permission change the human checkpoint must read, whatever the bump. */
  readonly flagged?: boolean;
}

export interface Classification {
  readonly bump: Bump;
  readonly changes: readonly Change[];
}

const ORDER: readonly Bump[] = ['none', 'patch', 'minor', 'major'];

export const rank = (b: Bump): number => ORDER.indexOf(b);
export const maxBump = (a: Bump, b: Bump): Bump => (rank(a) >= rank(b) ? a : b);
export const isBump = (s: string): s is Bump => (ORDER as readonly string[]).includes(s);

/** The highest level among the changes; `none` when there are none. */
function bumpOf(changes: readonly Change[]): Bump {
  return changes.reduce<Bump>((acc, c) => maxBump(acc, c.level), 'none');
}

const classification = (changes: Change[]): Classification => ({ bump: bumpOf(changes), changes });

// ─── JSON Schema ──────────────────────────────────────────────────────────────────────────────

/** Keywords that describe a schema without constraining it. A change to one is documentation. */
const ANNOTATIONS = new Set(['description', 'title', 'examples', 'example', '$comment', 'deprecated']);

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Keywords whose keys are NAMES (a field called `title`), never keywords to strip. */
const NAME_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'schemas', 'responses', 'content']);
/**
 * Keywords whose value is DATA (an enum member, a constant, a default): compared verbatim — nothing
 * stripped, nothing sorted. A default of `{ enum: ['a', 'b'] }` is a value, not a schema.
 */
const LITERALS = new Set(['enum', 'const', 'default']);
/**
 * Keywords whose array value is a SET: order carries no meaning, so it is sorted before comparing.
 * The emitter writes `required` and `enum` in declaration order, so moving a field or a member
 * in `spec/model.ts` reorders them without changing anything — and the enum's consumers read it
 * as a set too (`emit-sql`'s `CHECK (col IN (…))`, `emit-client`'s `'a' | 'b'` union).
 */
const SET_VALUED = new Set(['required', 'enum', 'type']);
/**
 * Keywords whose branches are a SET of schemas (#3569): `anyOf` accepts a value one branch
 * accepts, `allOf` one every branch accepts, `oneOf` one exactly one branch accepts — none of them
 * reads the order. Sorted before comparing, like {@link SET_VALUED}; a branch written twice counts
 * once in `anyOf` and `allOf`, where a second copy accepts nothing the first does not. Not in
 * `oneOf`: there a value matching a duplicated branch matches two branches and is refused, so the
 * copy is a real narrowing and stays counted.
 */
const SCHEMA_SETS = new Set(['anyOf', 'oneOf', 'allOf']);
const DUPLICATES_COUNT_ONCE = new Set(['anyOf', 'allOf']);
const byJson = (a: unknown, b: unknown): number => {
  const [sa, sb] = [JSON.stringify(a), JSON.stringify(b)];
  return sa < sb ? -1 : sa > sb ? 1 : 0;
};
/** `false` is these keywords' default: written out, it says nothing more than absent. */
const FALSE_IS_ABSENT = new Set(['readOnly', 'writeOnly']);

/** A value as a comparable string, keys sorted, optionally without annotations at any depth. */
function canon(v: unknown, stripAnnotations: boolean): string {
  type Mode = 'schema' | 'names' | 'literal';
  const walk = (x: unknown, mode: Mode = 'schema'): unknown => {
    if (Array.isArray(x)) return x.map((y) => walk(y, mode === 'literal' ? 'literal' : 'schema'));
    if (!isRecord(x)) return x;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(x).sort()) {
      if (mode === 'schema' && stripAnnotations && (ANNOTATIONS.has(k) || k.startsWith('x-'))) continue;
      if (mode === 'schema' && FALSE_IS_ABSENT.has(k) && x[k] === false) continue;
      const next: Mode =
        mode === 'literal' ? 'literal' : mode === 'names' ? 'schema' : LITERALS.has(k) ? 'literal' : NAME_MAPS.has(k) ? 'names' : 'schema';
      const value = walk(x[k], next);
      if (mode === 'schema' && SCHEMA_SETS.has(k) && Array.isArray(value)) {
        const sorted = [...value].sort(byJson);
        out[k] = DUPLICATES_COUNT_ONCE.has(k)
          ? sorted.filter((b, i) => i === 0 || JSON.stringify(b) !== JSON.stringify(sorted[i - 1]))
          : sorted;
        continue;
      }
      out[k] = mode === 'schema' && SET_VALUED.has(k) && Array.isArray(value) ? [...value].sort(byJson) : value;
    }
    return out;
  };
  return JSON.stringify(walk(v)) ?? 'undefined';
}

/**
 * Every local `$ref` (`#/…`) replaced by its target, recursively, against `root`. Compared
 * unresolved, a break inside a shared component reads as an unchanged `{"$ref": …}` on both
 * sides. A reference that loops back is left as the reference.
 */
export function resolveRefs(node: unknown, root: unknown = node, seen: readonly string[] = []): unknown {
  if (Array.isArray(node)) return node.map((v) => resolveRefs(v, root, seen));
  if (!isRecord(node)) return node;
  const ref = node.$ref;
  if (typeof ref === 'string' && ref.startsWith('#/') && !seen.includes(ref)) {
    let target: unknown = root;
    for (const part of ref.slice(2).split('/')) {
      target = isRecord(target) ? target[part.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
    }
    if (target !== undefined) {
      const { $ref: _ref, ...siblings } = node;
      const resolved = resolveRefs(target, root, [...seen, ref]);
      return Object.keys(siblings).length && isRecord(resolved)
        ? { ...resolved, ...(resolveRefs(siblings, root, seen) as object) }
        : resolved;
    }
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === '$defs' || k === 'definitions') continue;
    out[k] = resolveRefs(v, root, seen);
  }
  return out;
}

/**
 * Which way a schema's values travel. An `input` is what a caller SENDS: requiring more of it
 * breaks the caller, accepting more does not. An `output` is what a caller READS (a response, a
 * stored row, an event payload): promising less of it breaks the reader, promising more does not.
 * A `matched` schema is an output read through a contract: the match (contracts'
 * `contractOperationFits`) refuses an offer that may send a value the use does not list, so there
 * an added enum value breaks too.
 */
export type Direction = 'input' | 'output' | 'matched';

/**
 * Numeric limits, and which way is tighter. A lower bound rising or an upper bound falling
 * accepts less: that breaks a caller sending it (input) and is safe for a reader (output).
 */
const LOWER_BOUNDS = new Set(['minLength', 'minItems', 'minProperties', 'minimum', 'exclusiveMinimum']);
const UPPER_BOUNDS = new Set(['maxLength', 'maxItems', 'maxProperties', 'maximum', 'exclusiveMaximum']);
const COMPOSITIONS = ['anyOf', 'oneOf', 'allOf'] as const;

/** The keywords `compareSchema` judges on their meaning. Any other constraint change is major. */
const UNDERSTOOD = new Set([
  'type', 'enum', 'properties', 'required', 'additionalProperties', 'items', 'default', 'readOnly', 'writeOnly',
  ...LOWER_BOUNDS, ...UPPER_BOUNDS, ...COMPOSITIONS,
]);

const requiredOf = (s: Record<string, unknown>): Set<string> =>
  new Set(Array.isArray(s.required) ? s.required.filter((x): x is string => typeof x === 'string') : []);
const propertiesOf = (s: Record<string, unknown>): Record<string, unknown> =>
  isRecord(s.properties) ? s.properties : {};

/**
 * One schema against its base, keyword by keyword, pushing a change for each difference. `push`
 * carries the artifact; `path` names the place for a reader. Both schemas must be resolved.
 */
function compareSchema(
  push: (level: Level, path: string, detail: string) => void,
  dir: Direction,
  path: string,
  base: unknown,
  head: unknown,
): void {
  if (canon(base, false) === canon(head, false)) return;
  if (canon(base, true) === canon(head, true)) {
    push('patch', path, 'documentation only');
    return;
  }
  if (!isRecord(base) || !isRecord(head)) {
    push('major', path, `changed from ${canon(base, true)} to ${canon(head, true)}`);
    return;
  }

  // The safety net, checked at the end: the two schemas differ in more than documentation, so
  // if no rule below ranked anything, the difference is one this classifier did not read (a
  // `required` naming a property declared in another `allOf` branch, say) — and that is major.
  const outer = push;
  let ranked = false;
  push = (level, at, detail) => {
    ranked = true;
    outer(level, at, detail);
  };

  // Compared under its key, so an array `type` is compared as the set it is.
  if (canon({ type: base.type }, false) !== canon({ type: head.type }, false)) {
    push('major', path, `type changed from ${canon(base.type, false)} to ${canon(head.type, false)}`);
  }

  if (Array.isArray(base.enum) || Array.isArray(head.enum)) {
    if (!Array.isArray(base.enum) || !Array.isArray(head.enum)) {
      // An enum appearing narrows the values to a list; one disappearing loses the promise.
      push('major', path, Array.isArray(head.enum) ? 'is now restricted to an enum' : 'is no longer an enum');
    } else {
      const b = new Set(base.enum.map((v) => canon(v, false)));
      const h = new Set(head.enum.map((v) => canon(v, false)));
      const removed = [...b].filter((v) => !h.has(v));
      const added = [...h].filter((v) => !b.has(v));
      if (removed.length) push('major', path, `enum value(s) removed: ${removed.join(', ')}`);
      if (added.length) push(dir === 'matched' ? 'major' : 'minor', path, `enum value(s) added: ${added.join(', ')}`);
    }
  }

  const bp = propertiesOf(base);
  const hp = propertiesOf(head);
  const br = requiredOf(base);
  const hr = requiredOf(head);
  const at = (field: string) => (path ? `${path}.${field}` : field);
  for (const field of Object.keys(bp).sort()) {
    if (!(field in hp)) push('major', at(field), 'removed');
    else compareSchema(push, dir, at(field), bp[field], hp[field]);
  }
  for (const field of Object.keys(hp).sort()) {
    if (field in bp) continue;
    if (dir === 'input' && hr.has(field)) push('major', at(field), 'added as a required input — a caller that omits it is refused');
    else push('minor', at(field), 'added');
  }
  for (const field of [...hr].sort()) {
    if (br.has(field) || !(field in bp) || !(field in hp)) continue;
    push(dir === 'input' ? 'major' : 'minor', at(field), 'is now required');
  }
  for (const field of [...br].sort()) {
    if (hr.has(field) || !(field in hp)) continue;
    push(dir === 'input' ? 'minor' : 'major', at(field), dir === 'input' ? 'is now optional' : 'may now be omitted');
  }

  const ba = base.additionalProperties;
  const ha = head.additionalProperties;
  if (canon(ba, false) !== canon(ha, false)) {
    if (isRecord(ba) && isRecord(ha)) {
      compareSchema(push, dir, `${path}[*]`, ba, ha);
    } else if (dir === 'input' && ha === false) {
      push('major', path, 'no longer accepts properties it does not name');
    } else if (isRecord(ba) || isRecord(ha)) {
      push('major', `${path}[*]`, `value schema changed from ${canon(ba, true)} to ${canon(ha, true)}`);
    } else {
      push('minor', path, `additionalProperties changed from ${canon(ba, false)} to ${canon(ha, false)}`);
    }
  }

  if (base.items !== undefined || head.items !== undefined) {
    if (base.items === undefined || head.items === undefined) push('major', `${path}[]`, 'items changed');
    else compareSchema(push, dir, `${path}[]`, base.items, head.items);
  }

  // `default` is what a caller who omits the value gets: changed, added or dropped, every such
  // caller now sees different behaviour without having broken any contract — minor.
  // Under its key, so the value is walked as the data it is (LITERALS), never as a schema.
  if (canon({ default: base.default }, false) !== canon({ default: head.default }, false)) {
    push('minor', path, `default changed from ${canon(base.default, false)} to ${canon(head.default, false)}`);
  }
  // `readOnly` is never sent, `writeOnly` is never returned. Each narrows one direction: a
  // field becoming readOnly can no longer be sent (input), becoming writeOnly is no longer read
  // (output). The reverse flip, or a flip in the direction that does not use the field, is minor.
  for (const [k, narrows] of [['readOnly', 'input'], ['writeOnly', 'output']] as const) {
    if (!!base[k] === !!head[k]) continue;
    push((dir === 'input' ? 'input' : 'output') === narrows && head[k] ? 'major' : 'minor', path, head[k] ? `became ${k}` : `is no longer ${k}`);
  }

  for (const k of [...LOWER_BOUNDS, ...UPPER_BOUNDS]) {
    const bv = base[k];
    const hv = head[k];
    if (bv === hv) continue;
    if ((bv !== undefined && typeof bv !== 'number') || (hv !== undefined && typeof hv !== 'number')) {
      push('major', path, `'${k}' changed from ${canon(bv, false)} to ${canon(hv, false)}`);
      continue;
    }
    // An absent bound is no limit at all: the loosest value there is.
    const lower = LOWER_BOUNDS.has(k);
    const loose = lower ? -Infinity : Infinity;
    const b = (bv as number | undefined) ?? loose;
    const h = (hv as number | undefined) ?? loose;
    const tighter = lower ? h > b : h < b;
    const breaks = dir === 'input' ? tighter : !tighter;
    push(breaks ? 'major' : 'minor', path, `'${k}' ${tighter ? 'tightened' : 'loosened'} from ${bv ?? 'none'} to ${hv ?? 'none'}`);
  }

  // Alternatives are a set, whatever order they are written in (#3569): see compareBranches.
  for (const k of COMPOSITIONS) {
    const ba = base[k];
    const ha = head[k];
    if (ba === undefined && ha === undefined) continue;
    if (!Array.isArray(ba) || !Array.isArray(ha)) {
      if (canon(ba, true) !== canon(ha, true)) push('major', path, `'${k}' alternatives changed`);
      continue;
    }
    compareBranches(push, dir, path, k, ba, ha);
  }

  for (const k of [...new Set([...Object.keys(base), ...Object.keys(head)])].sort()) {
    if (UNDERSTOOD.has(k) || ANNOTATIONS.has(k) || k.startsWith('x-')) continue;
    if (canon(base[k], true) !== canon(head[k], true)) {
      push('major', path, `'${k}' changed — not a change this classifier can rank, so judged as breaking`);
    }
  }
  if (!ranked) outer('major', path, 'changed in a way no rule here reads, so judged as breaking');
}

type Composition = (typeof COMPOSITIONS)[number];

/** The single JSON type a schema names, or `null` when it names none or several. */
const soleType = (s: Record<string, unknown>): string | null =>
  typeof s.type === 'string' ? s.type : Array.isArray(s.type) && s.type.length === 1 && typeof s.type[0] === 'string' ? s.type[0] : null;

/**
 * Whether no value can match both schemas, by one of two shapes this classifier can prove: each
 * names a single JSON type and the two differ (`integer` and `number` overlap), or each requires a
 * property whose `const` differs — the discriminator of a tagged union. Anything else may overlap.
 */
function disjoint(a: unknown, b: unknown): boolean {
  if (!isRecord(a) || !isRecord(b)) return false;
  const [ta, tb] = [soleType(a), soleType(b)];
  const numeric = new Set(['integer', 'number']);
  if (ta && tb && ta !== tb && !(numeric.has(ta) && numeric.has(tb))) return true;
  const [pa, pb, ra, rb] = [propertiesOf(a), propertiesOf(b), requiredOf(a), requiredOf(b)];
  return Object.keys(pa).some((p) => {
    const [x, y] = [pa[p], pb[p]];
    return ra.has(p) && rb.has(p) && isRecord(x) && isRecord(y) && 'const' in x && 'const' in y &&
      canon({ const: x.const }, false) !== canon({ const: y.const }, false);
  });
}

/**
 * The alternatives of one `anyOf`, `oneOf` or `allOf`, compared as the set they are (#3569). The
 * order carries no meaning, so a reorder is no change at all, and a branch written twice counts
 * once in `anyOf` and `allOf` (see {@link DUPLICATES_COUNT_ONCE}).
 *
 *   1. Each base branch equal to a head branch after normalisation (annotations aside) is matched
 *      to it, and ranks at most a documentation change.
 *   2. If as many branches are left on each side, each base branch is paired with the head branch
 *      it changed into — the one whose comparison ranks lowest — and the pair is compared as any
 *      schema is. Every pair being sound, the set is: in an input each head branch then accepts all
 *      its base branch did. A wrong pairing can only rank too high, never too low.
 *   3. Otherwise each branch left over is removed or added. Which way that bends depends on the
 *      keyword and on the direction: a removed `anyOf` alternative accepts less (major for an
 *      input, minor for an output), an added one accepts more (minor for an input, major for an
 *      output); an `allOf` branch is a constraint, so the other way round.
 *
 * `oneOf` refuses a value two branches match, so the branches are not independent: one that
 * accepts more can get another branch's values refused, and one that accepts less (or is gone)
 * can get values two branches shared accepted. A `oneOf` change that would otherwise rank below
 * major ranks major unless the branches it touches are provably {@link disjoint} from every other
 * branch on their side — the tagged union the emitter writes is.
 */
function compareBranches(
  push: (level: Level, path: string, detail: string) => void,
  dir: Direction,
  path: string,
  k: Composition,
  base: readonly unknown[],
  head: readonly unknown[],
): void {
  type Branch = { readonly schema: unknown; readonly i: number; readonly key: string };
  const once = DUPLICATES_COUNT_ONCE.has(k);
  const branches = (xs: readonly unknown[]): Branch[] => {
    const out: Branch[] = [];
    xs.forEach((schema, i) => {
      const key = canon(schema, true);
      if (once && out.some((b) => b.key === key)) return;
      out.push({ schema, i, key });
    });
    return out;
  };
  const at = (b: Branch) => `${path}|${k}[${b.i}]`;
  const oneOf = k === 'oneOf';
  const alone = (b: Branch, side: readonly unknown[]) => side.every((s, i) => i === b.i || disjoint(b.schema, s));

  // 1. Equal after normalisation: the same alternative, wherever it is written.
  const headLeft = branches(head);
  const baseLeft: Branch[] = [];
  for (const b of branches(base)) {
    const j = headLeft.findIndex((h) => h.key === b.key);
    if (j < 0) {
      baseLeft.push(b);
      continue;
    }
    const [h] = headLeft.splice(j, 1);
    compareSchema(push, dir, at(h!), b.schema, h!.schema);
  }

  // 2. As many left on each side: each base branch against the head branch it changed into.
  if (baseLeft.length === headLeft.length) {
    for (const b of baseLeft) {
      let best: { j: number; top: number; changes: [Level, string, string][] } | null = null;
      headLeft.forEach((h, j) => {
        const changes: [Level, string, string][] = [];
        compareSchema((level, p, detail) => changes.push([level, p, detail]), dir, at(h), b.schema, h.schema);
        const top = changes.reduce((acc, [level]) => Math.max(acc, rank(level)), 0);
        if (!best || top < best.top) best = { j, top, changes };
      });
      const { j, top, changes } = best!;
      const [h] = headLeft.splice(j, 1);
      for (const [level, p, detail] of changes) push(level, p, detail);
      // Accepting more can newly overlap; accepting less frees values another branch shared.
      if (oneOf && top === rank('minor') && !(alone(b, base) && alone(h!, head))) {
        push('major', at(h!), "changed in a 'oneOf' it may now overlap, and a value two branches match is refused");
      }
    }
    return;
  }

  // 3. Different counts: what is left over was removed or added.
  const way = dir === 'input' ? 'input' : 'output';
  const anyway = k === 'allOf' ? { removed: 'output', added: 'input' } : { removed: 'input', added: 'output' };
  for (const b of baseLeft) {
    const level: Level =
      way === anyway.removed || (oneOf && !alone(b, base)) ? 'major' : 'minor';
    push(level, at(b), `'${k}' alternative removed: ${b.key}`);
  }
  for (const h of headLeft) {
    const level: Level =
      way === anyway.added || (oneOf && !alone(h, head)) ? 'major' : 'minor';
    push(level, at(h), `'${k}' alternative added: ${h.key}`);
  }
}

// ─── shared helpers ───────────────────────────────────────────────────────────────────────────

type Push = (level: Level, path: string, detail: string, flagged?: boolean) => void;

function pusher(artifact: Artifact, out: Change[]): Push {
  return (level, path, detail, flagged) =>
    out.push({ level, artifact, path, detail, ...(flagged ? { flagged: true } : {}) });
}

/** Removed keys → `removed`, added → `added`, both sides present → `both`. Sorted. */
function keyed<T>(
  base: Record<string, T>,
  head: Record<string, T>,
  on: { removed: (k: string, b: T) => void; added: (k: string, h: T) => void; both: (k: string, b: T, h: T) => void },
): void {
  for (const k of Object.keys(base).sort()) {
    if (!(k in head)) on.removed(k, base[k]!);
    else on.both(k, base[k]!, head[k]!);
  }
  for (const k of Object.keys(head).sort()) if (!(k in base)) on.added(k, head[k]!);
}

const recordOf = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});

/** A value judged whole: annotations → patch, anything else → major. The unrecognised fallback. */
function wholeValue(push: Push, path: string, base: unknown, head: unknown, what = 'changed'): void {
  if (canon(base, false) === canon(head, false)) return;
  if (canon(base, true) === canon(head, true)) push('patch', path, 'documentation only');
  else push('major', path, `${what} (not a shape this classifier reads, so judged as breaking)`);
}

function setDiff(base: unknown, head: unknown): { removed: string[]; added: string[] } {
  const b = new Set(Array.isArray(base) ? base.map(String) : []);
  const h = new Set(Array.isArray(head) ? head.map(String) : []);
  return { removed: [...b].filter((x) => !h.has(x)).sort(), added: [...h].filter((x) => !b.has(x)).sort() };
}

function parseJson(text: string | null, what: string): Record<string, unknown> | null {
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`${what} does not parse as JSON: ${(err as Error).message}`);
  }
  if (!isRecord(parsed)) throw new Error(`${what} is not a JSON object`);
  // A lockfile that moved zod may respell a union of plain types (`oneSchemaShape`): not a change.
  return oneSchemaShape(parsed);
}

/**
 * The artifact appearing or disappearing, judged before its contents: a vertical gaining its
 * first `openapi.json` adds a surface (minor), one losing it removes one (major).
 */
function presence(artifact: Exclude<Artifact, 'manifest'>, base: unknown, head: unknown, out: Change[]): boolean {
  if (base === null && head === null) return true;
  const file = { model: 'model.json', openapi: 'openapi.json', permissions: 'PERMISSIONS.md', asyncapi: 'asyncapi.json' }[artifact];
  if (base === null) {
    out.push({ level: 'minor', artifact, path: file, detail: 'added', ...(artifact === 'permissions' ? { flagged: true } : {}) });
    return true;
  }
  if (head === null) {
    out.push({ level: 'major', artifact, path: file, detail: 'removed', ...(artifact === 'permissions' ? { flagged: true } : {}) });
    return true;
  }
  return false;
}

// ─── model.json ───────────────────────────────────────────────────────────────────────────────

/** Top-level `model.json` keys this classifier reads. Any other key changing is judged major. */
const MODEL_KEYS = new Set(['entities', 'lifecycles', 'handlers', 'exports', 'version', 'contracts', 'offers', 'uses', 'plugin']);
/** Entity keys read on their meaning. */
const ENTITY_KEYS = new Set([
  'table', 'fields', 'erasable', 'erasure', 'parents', 'key', 'primaryKey', 'archive', 'trash', 'stamps', 'outsideText',
  'holdsNoPeople', 'keepsPeople',
]);

export function classifyModel(baseText: string | null, headText: string | null): Classification {
  const out: Change[] = [];
  const base = parseJson(baseText, 'model.json (base)');
  const head = parseJson(headText, 'model.json');
  const push = pusher('model', out);
  if (presence('model', base, head, out)) {
    // A model's first version can carry claims, and each is for the reader as a later one is.
    if (base === null && head !== null) {
      for (const [name, entity] of Object.entries(recordOf(head.entities))) classifyPeopleClaims(push, `entities.${name}`, {}, recordOf(entity));
    }
    return classification(out);
  }
  const b = base!;
  const h = head!;

  const baseEntities = recordOf(b.entities);
  keyed(baseEntities, recordOf(h.entities), {
    removed: (name) => push('major', `entities.${name}`, 'entity removed'),
    added: (name, he) => {
      push('minor', `entities.${name}`, 'entity added');
      classifyPeopleClaims(push, `entities.${name}`, {}, recordOf(he));
    },
    both: (name, be, he) => classifyEntity(push, `entities.${name}`, recordOf(be), recordOf(he)),
  });

  keyed(recordOf(b.lifecycles), recordOf(h.lifecycles), {
    removed: (name) => push('major', `lifecycles.${name}`, 'lifecycle removed — its states are no longer enforced'),
    // A state machine on an entity that existed without one refuses operations it used to accept.
    added: (name) =>
      name in baseEntities
        ? push('major', `lifecycles.${name}`, 'an existing entity gained a lifecycle, which refuses transitions it used to allow')
        : push('minor', `lifecycles.${name}`, 'lifecycle added with its entity'),
    both: (name, bl, hl) => classifyLifecycle(push, `lifecycles.${name}`, recordOf(bl), recordOf(hl)),
  });

  keyed(recordOf(b.handlers), recordOf(h.handlers), {
    removed: (op) => push('major', `handlers.${op}`, 'derived handler removed'),
    added: (op) => push('minor', `handlers.${op}`, 'derived handler added'),
    both: (op, bh, hh) => {
      if (canon(bh, false) === canon(hh, false)) return;
      // `authored` holds the reason a handler is written by hand. Two reasons are prose.
      const authored = (v: unknown) => isRecord(v) && Object.keys(v).length === 1 && typeof v.authored === 'string';
      if (authored(bh) && authored(hh)) push('patch', `handlers.${op}`, 'documentation only');
      // The same operation answered by a different implementation: todo's `list-shares` went
      // from answering a missing list with a 404 to answering it with an empty page this way.
      else push('major', `handlers.${op}`, `implementation changed from ${canon(bh, false)} to ${canon(hh, false)}`);
    },
  });

  keyed(recordOf(b.exports), recordOf(h.exports), {
    removed: (type) => push('major', `exports.${type}`, 'exported event removed'),
    added: (type) => push('minor', `exports.${type}`, 'exported event added'),
    both: (type, bx, hx) => {
      const be = recordOf(bx);
      const he = recordOf(hx);
      if (be.schemaVersion !== he.schemaVersion) {
        // K-39: a bump is a replace, and a consumer on the old version stops receiving it.
        push('major', `exports.${type}`, `schemaVersion changed from ${String(be.schemaVersion)} to ${String(he.schemaVersion)}`);
        return;
      }
      compareSchema(push, 'output', `exports.${type}.payload`, resolveRefs(be.payload), resolveRefs(he.payload));
      const { schemaVersion: _a, payload: _b, ...bRest } = be;
      const { schemaVersion: _c, payload: _d, ...hRest } = he;
      wholeValue(push, `exports.${type}`, bRest, hRest);
    },
  });

  classifyAppContracts(push, b, h);

  // `version` is an engine's manifest version: the RESULT of a bump, never a reason for one.
  for (const k of [...new Set([...Object.keys(b), ...Object.keys(h)])].sort()) {
    if (!MODEL_KEYS.has(k)) wholeValue(push, k, b[k], h[k]);
  }
  return classification(out);
}

/**
 * An app's contracts (app-contracts §3–§4), ranked by who relies on each. An OFFER is relied on by
 * every install bound to it, so it is ranked as an operation or an exported event is: a contract or
 * member gained is minor, one lost or a shape narrowed is major. A USE is relied on by this app's own
 * installs: one added has no binding on an install made before it, so it is major; one dropped
 * relies on less. The plugin marker changes how the app is installed. A definition is what another
 * app copies a use from; a match never reads it (§3), so any change to one is minor.
 */
function classifyAppContracts(push: Push, b: Record<string, unknown>, h: Record<string, unknown>): void {
  keyed(recordOf(b.offers), recordOf(h.offers), {
    removed: (name) => push('major', `offers.${name}`, 'offered contract removed — an install bound for it is refused its calls'),
    added: (name) => push('minor', `offers.${name}`, 'offered contract added'),
    both: (name, bo, ho) => {
      const path = `offers.${name}`;
      keyed(recordOf(recordOf(bo).operations), recordOf(recordOf(ho).operations), {
        removed: (m) => push('major', `${path}.operations.${m}`, 'member no longer offered'),
        added: (m) => push('minor', `${path}.operations.${m}`, 'member offered'),
        both: (m, bm, hm) => {
          const [be, he] = [recordOf(bm), recordOf(hm)];
          compareSchema(push, 'input', `${path}.operations.${m}.input`, resolveRefs(be.input), resolveRefs(he.input));
          compareSchema(push, 'matched', `${path}.operations.${m}.output`, resolveRefs(be.output), resolveRefs(he.output));
          if (be.operation !== he.operation) push('minor', `${path}.operations.${m}`, `served by ${String(he.operation)} in place of ${String(be.operation)}`);
          // D-89 (row 14 step 3-3): a field newly withheld no longer reaches a bound use without
          // personal data, which may rely on it; one no longer withheld is a widening PERMISSIONS.md flags.
          const withheld = setDiff(be.personal, he.personal);
          if (withheld.added.length) push('major', `${path}.operations.${m}`, `${withheld.added.join(', ')} now withheld from a use without personal data`);
          if (withheld.removed.length) push('minor', `${path}.operations.${m}`, `${withheld.removed.join(', ')} no longer withheld`);
        },
      });
      keyed(recordOf(recordOf(bo).events), recordOf(recordOf(ho).events), {
        removed: (m) => push('major', `${path}.events.${m}`, 'member no longer offered'),
        added: (m) => push('minor', `${path}.events.${m}`, 'member offered'),
        both: (m, bm, hm) => {
          const [be, he] = [recordOf(bm), recordOf(hm)];
          if (be.type !== he.type) push('major', `${path}.events.${m}`, `carried by ${String(he.type)} in place of ${String(be.type)}`);
          compareSchema(push, 'matched', `${path}.events.${m}.payload`, resolveRefs(be.payload), resolveRefs(he.payload));
        },
      });
      keyed(recordOf(recordOf(bo).entities), recordOf(recordOf(ho).entities), {
        removed: (m) => push('major', `${path}.entities.${m}`, 'entity no longer offered — the copies other apps keep of it stop'),
        added: (m) => push('minor', `${path}.entities.${m}`, 'entity offered'),
        both: (m, bm, hm) => classifyOfferedEntity(push, `${path}.entities.${m}`, recordOf(bm), recordOf(hm)),
      });
    },
  });
  keyed(recordOf(b.uses), recordOf(h.uses), {
    removed: (name) => push('minor', `uses.${name}`, 'contract no longer used'),
    // D-89 (2026-12-17): an optional use asks nothing of an install made before, which runs without it.
    added: (name, hu) =>
      recordOf(hu).optional === true
        ? push('minor', `uses.${name}`, 'contract used, optionally — an install made before runs without it until one is bound')
        : push('major', `uses.${name}`, 'contract used — an install made before has no binding for it'),
    both: (name, bu, hu) => {
      // D-89 Q3: whom the use acts as, and whether personal data reaches it, are not what it relies
      // on: a move of either is a permission change, flagged where PERMISSIONS.md is classified.
      const { as: bAs, personalData: bPd, optional: bOpt, ...bMembers } = recordOf(bu);
      const { as: hAs, personalData: hPd, optional: hOpt, ...hMembers } = recordOf(hu);
      if (canon(bMembers, false) !== canon(hMembers, false)) push('major', `uses.${name}`, 'what the use relies on changed — a bound install is judged against it again');
      if (bAs !== hAs || bPd !== hPd) push('minor', `uses.${name}`, 'whom the use acts as, or whether personal data reaches it, changed');
      if (bOpt === true && hOpt !== true) push('major', `uses.${name}`, 'the use is no longer optional — an install left without it has no binding for it');
      if (bOpt !== true && hOpt === true) push('minor', `uses.${name}`, 'the use became optional');
    },
  });
  if (b.plugin !== h.plugin) push('major', 'plugin', h.plugin ? 'now a plugin: installed under a host it binds to' : 'no longer a plugin');
  keyed(recordOf(b.contracts), recordOf(h.contracts), {
    removed: (name) => push('minor', `contracts.${name}`, 'definition removed'),
    added: (name) => push('minor', `contracts.${name}`, 'definition added'),
    both: (name, bd, hd) => {
      if (canon(bd, false) !== canon(hd, false)) push('minor', `contracts.${name}`, 'definition changed');
    },
  });
}

/**
 * An entity other apps keep copies of (K-75). A copying app imports its events by type, so a type
 * gained is as major as one lost: the copies made before it do not hear it.
 */
function classifyOfferedEntity(push: Push, path: string, b: Record<string, unknown>, h: Record<string, unknown>): void {
  for (const k of ['entity', 'identity'] as const) {
    if (b[k] !== h[k]) push('major', `${path}.${k}`, `${k} changed from ${String(b[k])} to ${String(h[k])}`);
  }
  const [bl, hl] = [recordOf(b.list), recordOf(h.list)];
  if (bl.operation !== hl.operation) push('minor', `${path}.list`, `served by ${String(hl.operation)} in place of ${String(bl.operation)}`);
  compareSchema(push, 'matched', `${path}.list.row`, resolveRefs(bl.row), resolveRefs(hl.row));
  const typesOf = (events: unknown) =>
    Object.fromEntries(Object.entries(recordOf(events)).flatMap(([kind, list]) => (list as { type: string; payload: unknown }[]).map((e) => [`${kind}.${e.type}`, e.payload])));
  keyed(typesOf(b.events), typesOf(h.events), {
    removed: (t) => push('major', `${path}.events.${t}`, 'event no longer part of the entity'),
    added: (t) => push('major', `${path}.events.${t}`, 'event joined the entity — a copy kept by an install made before does not hear it'),
    both: (t, bp, hp) => compareSchema(push, 'matched', `${path}.events.${t}.payload`, resolveRefs(bp), resolveRefs(hp)),
  });
}

/** A claim that nothing is to be erased here is the owner's to read, so a new or reworded one is flagged, on a new entity too. */
function classifyPeopleClaims(push: Push, path: string, b: Record<string, unknown>, h: Record<string, unknown>): void {
  for (const word of ['holdsNoPeople', 'keepsPeople'] as const) {
    if (b[word] !== h[word]) push('minor', `${path}.${word}`, h[word] === undefined ? `${word} no longer declared` : `${word}: ${String(h[word])}`, h[word] !== undefined);
  }
}

function classifyEntity(push: Push, path: string, b: Record<string, unknown>, h: Record<string, unknown>): void {
  if (b.table !== h.table) push('major', `${path}.table`, `table renamed from ${String(b.table)} to ${String(h.table)}`);
  compareSchema(push, 'output', `${path}.fields`, resolveRefs(b.fields), resolveRefs(h.fields));

  const erasable = setDiff(b.erasable, h.erasable);
  if (erasable.added.length) push('minor', `${path}.erasable`, `now erasable: ${erasable.added.join(', ')}`);
  if (erasable.removed.length) {
    push('minor', `${path}.erasable`, `no longer erasable — a subject erasure stops reaching: ${erasable.removed.join(', ')}`, true);
  }
  if (canon(b.erasure, false) !== canon(h.erasure, false)) push('minor', `${path}.erasure`, 'subject erasure declaration changed');
  classifyPeopleClaims(push, path, b, h);

  const parents = setDiff(b.parents, h.parents);
  if (parents.removed.length) push('major', `${path}.parents`, `parent edge removed: ${parents.removed.join(', ')}`);
  if (parents.added.length) push('minor', `${path}.parents`, `parent edge added: ${parents.added.join(', ')}`);

  for (const k of ['key', 'primaryKey'] as const) {
    if (canon(b[k], false) !== canon(h[k], false)) push('major', `${path}.${k}`, `${k} changed`);
  }
  for (const k of ['archive', 'trash'] as const) {
    if (b[k] === undefined && h[k] !== undefined) push('minor', `${path}.${k}`, `${k} declared`);
    else if (b[k] !== undefined && h[k] === undefined) push('major', `${path}.${k}`, `${k} no longer declared`);
    // Its permission, its purge horizon or its purge floor: each decides who loses what, when.
    else if (canon(b[k], false) !== canon(h[k], false)) {
      push('major', `${path}.${k}`, `${k} terms changed from ${canon(b[k], false)} to ${canon(h[k], false)}`);
    }
  }

  // Columns the kernel fills: a new one is a fact added, a dropped or re-pointed one is taken away.
  keyed(recordOf(b.stamps), recordOf(h.stamps), {
    removed: (col) => push('major', `${path}.stamps.${col}`, 'no longer stamped'),
    added: (col) => push('minor', `${path}.stamps.${col}`, 'stamped by the kernel'),
    both: (col, bs, hs) => {
      if (bs !== hs) push('major', `${path}.stamps.${col}`, `stamp changed from ${String(bs)} to ${String(hs)}`);
    },
  });
  // Who wrote a field's text: a declaration about provenance, which keeps the field off events.
  const outside = setDiff(b.outsideText, h.outsideText);
  if (outside.added.length || outside.removed.length) {
    push('minor', `${path}.outsideText`, `outside-written text: +[${outside.added.join(', ')}] -[${outside.removed.join(', ')}]`);
  }
  for (const k of [...new Set([...Object.keys(b), ...Object.keys(h)])].sort()) {
    if (!ENTITY_KEYS.has(k)) wholeValue(push, `${path}.${k}`, b[k], h[k]);
  }
}

const LIFECYCLE_KEYS = new Set(['field', 'initial', 'states']);
const STATE_KEYS = new Set(['on', 'onEvent', 'allow', 'terminal']);

function classifyLifecycle(push: Push, path: string, b: Record<string, unknown>, h: Record<string, unknown>): void {
  if (b.field !== h.field) push('major', `${path}.field`, `state field changed from ${String(b.field)} to ${String(h.field)}`);
  if (b.initial !== h.initial) push('major', `${path}.initial`, `initial state changed from ${String(b.initial)} to ${String(h.initial)}`);
  keyed(recordOf(b.states), recordOf(h.states), {
    removed: (s) => push('major', `${path}.states.${s}`, 'state removed'),
    added: (s) => push('minor', `${path}.states.${s}`, 'state added'),
    both: (s, bs, hs) => {
      const at = `${path}.states.${s}`;
      const bS = recordOf(bs);
      const hS = recordOf(hs);
      keyed(recordOf(bS.on), recordOf(hS.on), {
        removed: (op) => push('major', `${at}.on.${op}`, 'transition removed'),
        added: (op) => push('minor', `${at}.on.${op}`, 'transition added'),
        both: (op, bt, ht) => {
          if (bt !== ht) push('major', `${at}.on.${op}`, `now leads to ${String(ht)} instead of ${String(bt)}`);
        },
      });
      // #3824: an edge a registered consumer performs ranks as an operation's edge does.
      keyed(recordOf(bS.onEvent), recordOf(hS.onEvent), {
        removed: (ev) => push('major', `${at}.onEvent.${ev}`, 'event transition removed'),
        added: (ev) => push('minor', `${at}.onEvent.${ev}`, 'event transition added'),
        both: (ev, bt, ht) => {
          if (bt !== ht) push('major', `${at}.onEvent.${ev}`, `now leads to ${String(ht)} instead of ${String(bt)}`);
        },
      });
      const allow = setDiff(bS.allow, hS.allow);
      if (allow.removed.length) push('major', `${at}.allow`, `no longer allowed here: ${allow.removed.join(', ')}`);
      if (allow.added.length) push('minor', `${at}.allow`, `now allowed here: ${allow.added.join(', ')}`);
      if (!!bS.terminal !== !!hS.terminal) {
        push(hS.terminal ? 'major' : 'minor', `${at}.terminal`, hS.terminal ? 'became terminal' : 'is no longer terminal');
      }
      for (const k of [...new Set([...Object.keys(bS), ...Object.keys(hS)])].sort()) {
        if (!STATE_KEYS.has(k)) wholeValue(push, `${at}.${k}`, bS[k], hS[k]);
      }
    },
  });
  for (const k of [...new Set([...Object.keys(b), ...Object.keys(h)])].sort()) {
    if (!LIFECYCLE_KEYS.has(k)) wholeValue(push, `${path}.${k}`, b[k], h[k]);
  }
}

// ─── openapi.json ─────────────────────────────────────────────────────────────────────────────

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
/** Operation keys that only describe it. `operationId` is NOT one: a generated client is named by it. */
const OP_DOCS = new Set(['summary', 'description', 'tags', 'externalDocs', 'deprecated']);
const OP_KEYS = new Set([...OP_DOCS, 'parameters', 'requestBody', 'responses', 'operationId']);

export function classifyOpenApi(baseText: string | null, headText: string | null): Classification {
  const out: Change[] = [];
  const base = parseJson(baseText, 'openapi.json (base)');
  const head = parseJson(headText, 'openapi.json');
  if (presence('openapi', base, head, out)) return classification(out);
  const push = pusher('openapi', out);
  const b = base!;
  const h = head!;

  /** Each operation, refs resolved, plus whatever else a path item carries (path-level parameters). */
  const surface = (doc: Record<string, unknown>) => {
    const ops: Record<string, Record<string, unknown>> = {};
    const extras: Record<string, Record<string, unknown>> = {};
    for (const [p, item] of Object.entries(recordOf(doc.paths))) {
      for (const [m, op] of Object.entries(recordOf(resolveRefs(item, doc)))) {
        if (METHODS.includes(m)) ops[`${m.toUpperCase()} ${p}`] = recordOf(resolveRefs(op, doc));
        else (extras[p] ??= {})[m] = op;
      }
    }
    return { ops, extras };
  };
  const bs = surface(b);
  const hs = surface(h);

  keyed(bs.ops, hs.ops, {
    removed: (op) => push('major', op, 'operation removed'),
    added: (op) => push('minor', op, 'operation added'),
    both: (op, bo, ho) => classifyOperation(push, op, bo, ho),
  });
  for (const p of [...new Set([...Object.keys(bs.extras), ...Object.keys(hs.extras)])].sort()) {
    wholeValue(push, p, bs.extras[p], hs.extras[p]);
  }

  // `info` describes the document. `paths` was judged above, and `components` is judged where
  // it is referenced (an unreferenced component reaches no caller), except its security schemes,
  // which change how every call authenticates.
  if (canon(b.info, false) !== canon(h.info, false)) push('patch', 'info', 'documentation only');
  wholeValue(push, 'components.securitySchemes', recordOf(b.components).securitySchemes, recordOf(h.components).securitySchemes);
  for (const k of [...new Set([...Object.keys(b), ...Object.keys(h)])].sort()) {
    if (k === 'paths' || k === 'components' || k === 'info') continue;
    wholeValue(push, k, b[k], h[k]);
  }
  return classification(out);
}

function classifyOperation(push: Push, op: string, b: Record<string, unknown>, h: Record<string, unknown>): void {
  if (b.operationId !== h.operationId) {
    push('major', `${op} operationId`, `renamed from ${String(b.operationId)} to ${String(h.operationId)}`);
  }
  for (const k of OP_DOCS) {
    if (canon(b[k], false) !== canon(h[k], false)) push('patch', `${op} ${k}`, 'documentation only');
  }

  // Parameters, keyed by where they travel and their name.
  const params = (o: Record<string, unknown>): Record<string, Record<string, unknown>> => {
    const found: Record<string, Record<string, unknown>> = {};
    for (const p of Array.isArray(o.parameters) ? o.parameters : []) {
      const r = recordOf(p);
      found[`${String(r.in)} ${String(r.name)}`] = r;
    }
    return found;
  };
  keyed(params(b), params(h), {
    removed: (p) => push('major', `${op} parameter ${p}`, 'removed'),
    added: (p, hp) =>
      hp.required === true
        ? push('major', `${op} parameter ${p}`, 'added as required — a caller that omits it is refused')
        : push('minor', `${op} parameter ${p}`, 'added'),
    both: (p, bp, hp) => {
      const at = `${op} parameter ${p}`;
      if (!!bp.required !== !!hp.required) push(hp.required ? 'major' : 'minor', at, hp.required ? 'is now required' : 'is now optional');
      compareSchema(push, 'input', at, bp.schema, hp.schema);
      const { schema: _a, required: _b, ...bRest } = bp;
      const { schema: _c, required: _d, ...hRest } = hp;
      wholeValue(push, at, bRest, hRest);
    },
  });

  // The request body: what the caller sends.
  const bb = b.requestBody === undefined ? undefined : recordOf(b.requestBody);
  const hb = h.requestBody === undefined ? undefined : recordOf(h.requestBody);
  const body = `${op} requestBody`;
  if (bb && !hb) push('major', body, 'removed');
  else if (!bb && hb) push(hb.required ? 'major' : 'minor', body, hb.required ? 'added as required' : 'added');
  else if (bb && hb) {
    if (!!bb.required !== !!hb.required) push(hb.required ? 'major' : 'minor', body, hb.required ? 'is now required' : 'is now optional');
    classifyContent(push, 'input', body, bb.content, hb.content);
    const { content: _a, required: _b, ...bRest } = bb;
    const { content: _c, required: _d, ...hRest } = hb;
    wholeValue(push, body, bRest, hRest);
  }

  // Responses: what the caller reads.
  keyed(recordOf(b.responses), recordOf(h.responses), {
    removed: (status) => push('major', `${op} ${status}`, 'response removed'),
    added: (status) => push('minor', `${op} ${status}`, 'response added'),
    both: (status, br, hr) => {
      const at = `${op} ${status}`;
      const bR = recordOf(br);
      const hR = recordOf(hr);
      classifyContent(push, 'output', at, bR.content, hR.content);
      const { content: _a, ...bRest } = bR;
      const { content: _b, ...hRest } = hR;
      wholeValue(push, at, bRest, hRest);
    },
  });

  for (const k of [...new Set([...Object.keys(b), ...Object.keys(h)])].sort()) {
    if (!OP_KEYS.has(k)) wholeValue(push, `${op} ${k}`, b[k], h[k]);
  }
}

function classifyContent(push: Push, dir: Direction, at: string, base: unknown, head: unknown): void {
  keyed(recordOf(base), recordOf(head), {
    removed: (type) => push('major', `${at} ${type}`, 'media type removed'),
    added: (type) => push('minor', `${at} ${type}`, 'media type added'),
    both: (type, bm, hm) => {
      const bM = recordOf(bm);
      const hM = recordOf(hm);
      compareSchema(push, dir, `${at} ${type}`, bM.schema, hM.schema);
      const { schema: _a, ...bRest } = bM;
      const { schema: _b, ...hRest } = hM;
      wholeValue(push, `${at} ${type}`, bRest, hRest);
    },
  });
}

// ─── PERMISSIONS.md ───────────────────────────────────────────────────────────────────────────

/**
 * The parts of `PERMISSIONS.md` that carry a fact: one map per section, from a row's first
 * cell (a key, a role, an entity type, a scheduled operation) to the row.
 */
export interface PermissionSnapshot {
  /** Permission key → its description and declaring module, and whether it is reserved to a system principal. */
  readonly registry: Record<string, { terms: string[]; reserved: boolean }>;
  /**
   * The Registry table is not one the emitter writes ({@link readRegistryTable}, the judgement
   * model-view shares). Judged major, never read as nothing reserved.
   */
  registryUnreadable?: string;
  /** Role → the keys it holds: the roles a person can be given. */
  readonly roles: Record<string, string[]>;
  /** System-held role (K-55, a platform host's standing principal) → the keys it holds. */
  readonly systemRoles: Record<string, string[]>;
  /** Entity type → keys granted per entity, then its remaining cells as written. */
  readonly grantShapes: Record<string, { keys: string[]; terms: string[] }>;
  /** Scheduled operation → the keys its system principal holds, then the remaining cells. */
  readonly schedules: Record<string, { keys: string[]; terms: string[] }>;
  /** Peer vertical and its declaring module (#1706) → the keys it holds here, then what it may invoke. */
  readonly peers: Record<string, { keys: string[]; terms: string[] }>;
  /** An offer and its declaring module → held keys, permitted operations and received event types. */
  /** `withheld`: D-89 (row 14 step 3-3), `<operation>.<field>` per field a use without personal data is answered without. */
  readonly offers: Record<string, { keys: string[]; terms: string[]; events: string[]; withheld: string[] }>;
  /** #3161: an app that may act for a person here, and its declaring module → the keys it may act with, and its channels. */
  readonly delegations: Record<string, { keys: string[]; channels: string[] }>;
  /** D-89 Q3: a used contract and its declaring module → whether it acts as the person, and receives personal data. */
  readonly uses: Record<string, { person: boolean; personalData: boolean }>;
  /**
   * Operation → the key it declares it checks, then how it narrows and who declares it (#2384).
   * `undefined` when the artifact has no Operations section: an emitter that predates it.
   */
  operations?: Record<string, { keys: string[]; terms: string[] }>;
  /**
   * The Operations heading is present but its table is not the one the emitter writes — header
   * gone or renamed, a row with the wrong number of cells, or no rows and no "none" line. What
   * cannot be read is judged major, never read as every operation removed.
   */
  operationsUnreadable?: string;
  /** Modules the section says are registered as a bare manifest, so their operations are not known. */
  operationsUnknownFor?: string[];
  /**
   * #3649 (K-64): the declared scope types, by name, as §"Scope types" lists them. `undefined` when
   * the vertical declares none: it then has one implicit `home` type running every module and role.
   */
  scopeTypes?: Record<string, ScopeTypeRow>;
  /** #3649: each key → the scope types it exists on (§"Keys by scope type"). Set with {@link scopeTypes}. */
  scopeTypeKeys?: Record<string, string[]>;
  /** #3649: the Scope types section is not the one the emitter writes. Judged major, never read as no types. */
  scopeTypesUnreadable?: string;
  /** #3649: the Scope types section as written, so an unreadable one that did not change ranks nothing. */
  scopeTypesText?: string;
  /** Sections this parser does not read, by heading, with their text: judged whole. */
  readonly unread: Record<string, string>;
}

/**
 * Sections whose content is derived from, or says nothing beyond, the ones read above: §3
 * Coverage is §2 inverted, and the "not covered" notes are prose about the artifact itself.
 */
const DERIVED_SECTIONS = [/^Coverage\b/, /^Not covered by this artifact/, /^No permission surface/];

const codesIn = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]!).sort();

/** Every row of the section's table, header first, separator dropped. */
function tableOf(section: string): string[][] {
  const rows: string[][] = [];
  for (const line of section.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('|')) continue;
    // Split on UNESCAPED pipes, and unescape the rest: a declared reason may carry `\|` (#2384),
    // and model-view's reader honours the escape the same way, so the two read one row alike.
    const cells = t
      .replace(/^\|/, '')
      .replace(/(?<!\\)\|$/, '')
      .split(/(?<!\\)\|/)
      .map((c) => c.trim().replace(/\\\|/g, '|'));
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue; // the separator
    rows.push(cells);
  }
  return rows;
}

const rowsOf = (section: string): string[][] => tableOf(section).slice(1); // the header row

/** One scope type as §"Scope types" lists it (#3649). `accepts` is `direct`/`parent`/`app`, as declared. */
export interface ScopeTypeRow {
  readonly modules: string[];
  readonly roles: string[];
  readonly stores: string[];
  readonly children: string[];
  readonly accepts: string[];
  /** #3962: the role its owner is seated in, or `null` for the app's one owner role (no column, or `—`). */
  readonly ownerRole: string | null;
}

const SCOPE_TYPES_HEADER = ['Type', 'Modules', 'Roles', 'Stores', 'Children', 'Reached'];
/** #3962: the column `lint:permissions` adds once a type names its owner role. */
const OWNER_ROLE_COLUMN = 'Owner role';
const SCOPE_TYPE_KEYS_HEADER = ['Key', 'Exists on'];
const REACHED: Record<string, string> = { directly: 'direct', 'through its parent': 'parent', 'as the app through its parent': 'app' };

/** A list cell as the emitter writes it: `—`, or code spans joined by `, `. Anything else is `undefined`. */
function listCell(cell: string): string[] | undefined {
  if (cell === '—') return [];
  const codes = codesIn(cell);
  return codes.length > 0 && cell === [...cell.matchAll(/`[^`]+`/g)].map((m) => m[0]).join(', ') ? codes : undefined;
}

/**
 * §"Scope types" and its §"Keys by scope type" (#3649), read against the headers
 * `lint:permissions` writes: the types by name and the types each key exists on, or why the
 * section is not that. Only a vertical that declares types has the section.
 */
function readScopeTypes(
  body: string,
  keysBody: string | undefined,
): { types: Record<string, ScopeTypeRow>; keys: Record<string, string[]> } | { unreadable: string } {
  const [header = [], ...rows] = tableOf(body);
  const owners = header.length === SCOPE_TYPES_HEADER.length + 1 && header[header.length - 1] === OWNER_ROLE_COLUMN;
  const columns = owners ? header.slice(0, -1) : header;
  if (columns.join('|') !== SCOPE_TYPES_HEADER.join('|')) return { unreadable: `its header is not | ${SCOPE_TYPES_HEADER.join(' | ')} |` };
  if (rows.length === 0) return { unreadable: 'its table has no rows' };
  const types: Record<string, ScopeTypeRow> = {};
  for (const cells of rows) {
    if (cells.length !== header.length) return { unreadable: `a row has ${cells.length} cells, not ${header.length}` };
    const [name, ...lists] = cells.slice(0, 5).map(listCell);
    if (name?.length !== 1 || lists.some((l) => l === undefined)) return { unreadable: `the row ${cells[0]} is not a type and its lists` };
    const accepts = cells[5]!.split(', ').map((w) => REACHED[w]);
    if (accepts.some((a) => a === undefined)) return { unreadable: `the type ${name[0]} is reached in a way this classifier does not know (${cells[5]})` };
    const [modules, roles, stores, children] = lists as string[][];
    const owner = owners ? listCell(cells[6]!) : [];
    if (owner === undefined || owner.length > 1) return { unreadable: `the type ${name[0]}'s owner role is not one role or — (${cells[6]})` };
    types[name[0]!] = {
      modules: modules!,
      roles: roles!,
      stores: stores!,
      children: children!,
      accepts: (accepts as string[]).sort(),
      ownerRole: owner[0] ?? null,
    };
  }
  if (keysBody === undefined) return { unreadable: 'it has no Keys by scope type table' };
  const [keysHeader = [], ...keyRows] = tableOf(keysBody);
  if (keysHeader.join('|') !== SCOPE_TYPE_KEYS_HEADER.join('|')) return { unreadable: `its Keys by scope type header is not | ${SCOPE_TYPE_KEYS_HEADER.join(' | ')} |` };
  const keys: Record<string, string[]> = {};
  for (const cells of keyRows) {
    const [key, on] = [listCell(cells[0] ?? ''), listCell(cells[1] ?? '')];
    if (cells.length !== 2 || key?.length !== 1 || on === undefined) return { unreadable: `the Keys by scope type row ${cells[0]} is not a key and its types` };
    keys[key[0]!] = on;
  }
  return { types, keys };
}

/**
 * The words an earlier emitter wrote where a heading is matched or a section is compared as text
 * (D-75). A version pushed before the emitter said app keeps its file, and the base of a diff may
 * be one: read in today's words, the same surface is the same snapshot, never a renamed section
 * ranked as breaking. Prose inside a section read by its table is never compared, so it is not here.
 */
const EARLIER_WORDS: readonly (readonly [string, string])[] = [
  // outward-words-allow: the heading an earlier emitter wrote, read as today's
  ['Other verticals — what each may do here', 'Other apps — what each may do here'],
  // outward-words-allow: the heading an earlier emitter wrote, read as today's
  ['Exported events — what leaves this vertical', 'Exported events — what leaves this app'],
  // outward-words-allow: an earlier emitter's line of a section compared as text
  ['Another vertical of the SAME tenant receives', 'Another app of the SAME tenant receives'],
  // outward-words-allow: the heading an earlier emitter wrote, read as today's
  ['Imported events — what this vertical receives from others', 'Imported events — what this app receives from others'],
  // outward-words-allow: an earlier emitter's line of a section compared as text
  ["Delivered from the named vertical's one instance", "Delivered from the named app's one instance"],
  // outward-words-allow: an earlier emitter's line of a section compared as text
  ['its grant to this vertical decides', 'its grant to this app decides'],
  // outward-words-allow: an earlier emitter's line of a section compared as text
  ['in a tenant where this vertical is installed is', 'in a tenant where this app is installed is'],
];

/** `text` with each of `EARLIER_WORDS` in today's. */
export const inTodaysWords = (text: string): string =>
  EARLIER_WORDS.reduce((t, [earlier, today]) => t.split(earlier).join(today), text);

/**
 * Parse a `PERMISSIONS.md` that `tools/permission-diff.mts` emitted. Sections are found by
 * their heading's words, not their number: the numbering shifts with which sections a vertical
 * has (§4 is grant shapes in one file and "not covered" in another). They are split by
 * model-view's `permissionsSections`, so each table here is the one model-view reads under the
 * same heading; a sub-section no branch below claims is judged whole, like an unknown section.
 */
export function parsePermissions(text: string): PermissionSnapshot {
  text = inTodaysWords(text);
  const snap = {
    registry: {} as PermissionSnapshot['registry'],
    roles: {} as Record<string, string[]>,
    systemRoles: {} as Record<string, string[]>,
    grantShapes: {} as Record<string, { keys: string[]; terms: string[] }>,
    schedules: {} as Record<string, { keys: string[]; terms: string[] }>,
    peers: {} as Record<string, { keys: string[]; terms: string[] }>,
    offers: {} as PermissionSnapshot['offers'],
    delegations: {} as Record<string, { keys: string[]; channels: string[] }>,
    uses: {} as Record<string, { person: boolean; personalData: boolean }>,
    unread: {} as Record<string, string>,
  } as PermissionSnapshot;
  for (const section of permissionsSections(text)) {
    const { title: heading, body } = section;
    let unclaimed = section.subsections;
    // The FIRST code span names the row: a schedule's cell reads "`op` — purges a trashed `list`".
    const firstKey = (cells: string[]) => /`([^`]+)`/.exec(cells[0] ?? '')?.[1] ?? cells[0] ?? '';
    if (/^Registry\b/.test(heading)) {
      const read = readRegistryTable(body);
      if ('unreadable' in read) snap.registryUnreadable = read.unreadable;
      else for (const r of read.rows) snap.registry[r.key] = { terms: [...r.terms], reserved: r.reserved };
    } else if (/^Roles\b/.test(heading)) {
      const read = readRolesSection(section);
      for (const r of read.roles) snap.roles[r.role] = [...r.keys].sort();
      for (const r of read.systemRoles) snap.systemRoles[r.role] = [...r.keys].sort();
      unclaimed = read.unknown;
    } else if (/^Entity-narrowed grant shapes\b/.test(heading)) {
      for (const cells of rowsOf(body)) snap.grantShapes[firstKey(cells)] = { keys: codesIn(cells[1] ?? ''), terms: cells.slice(2) };
    } else if (/^Scheduled work\b/.test(heading)) {
      // | Operation | Cadence | System principal | Permissions |
      for (const cells of rowsOf(body)) {
        snap.schedules[firstKey(cells)] = { keys: codesIn(cells[cells.length - 1] ?? ''), terms: cells.slice(0, -1) };
      }
    } else if (/^Other apps\b/.test(heading)) {
      // | App | Declared by | May invoke | Holds | — one row per declaring module, so the
      // entry is named by both: two modules naming one app are two declarations.
      for (const cells of rowsOf(body)) {
        snap.peers[`${firstKey(cells)} (declared by ${firstKey(cells.slice(1))})`] = {
          keys: codesIn(cells[cells.length - 1] ?? ''),
          terms: cells.slice(2, -1),
        };
      }
    } else if (/^Offered to bound installs\b/.test(heading)) {
      // Receives appears only when some offer releases events. Each entry names the event
      // first, then the read key the binding skips. Neither is a held key. Withheld (D-89, row 14
      // step 3-3) appears only when some offer withholds a person's data, so both are found by header.
      const header = tableOf(body)[0] ?? [];
      const receivesAt = header.indexOf('Receives');
      const withheldAt = header.indexOf('Withheld');
      for (const cells of rowsOf(body)) {
        snap.offers[`${firstKey(cells)} (declared by ${firstKey(cells.slice(1))})`] = {
          keys: codesIn(cells[3] ?? ''),
          terms: cells.slice(2, 3),
          events: receivesAt < 0 ? [] : (cells[receivesAt] ?? '').split(',').flatMap((entry) => /^`([^`]+)`/.exec(entry.trim())?.[1] ?? []),
          withheld: withheldAt < 0
            ? []
            : (cells[withheldAt] ?? '').split(';').flatMap((entry) => {
                // In written order: the operation, then its fields (`codesIn` sorts).
                const [op, ...fields] = [...entry.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
                return op === undefined ? [] : fields.map((f) => `${op}.${f}`);
              }),
        };
      }
    } else if (/^Delegations\b/.test(heading)) {
      // | Actor | Declared by | May act with | Channels | — one row per declaring module, named by both, as a peer's is.
      for (const cells of rowsOf(body)) {
        snap.delegations[`${firstKey(cells)} (declared by ${firstKey(cells.slice(1))})`] = {
          keys: codesIn(cells[2] ?? ''),
          channels: codesIn(cells[3] ?? ''),
        };
      }
    } else if (/^Used through a binding\b/.test(heading)) {
      // | Contract | Declared by | Acts as | Personal data | — named by both, as an offer's row is.
      for (const cells of rowsOf(body)) {
        snap.uses[`${firstKey(cells)} (declared by ${firstKey(cells.slice(1))})`] = {
          person: /person/.test(cells[2] ?? ''),
          personalData: /received/.test(cells[3] ?? ''),
        };
      }
    } else if (/^Operations\b/.test(heading)) {
      // | Operation | Key | Checked on | Declared by | — the key cell's prose ("checked in code,
      // not declared") is a term, so an operation losing its declaration is still a change.
      const why = operationsTableProblem(body);
      if (why !== undefined) {
        snap.operationsUnreadable = why;
      } else {
        const ops: Record<string, { keys: string[]; terms: string[] }> = {};
        for (const cells of rowsOf(body)) ops[firstKey(cells)] = { keys: codesIn(cells[1] ?? ''), terms: cells.slice(1) };
        snap.operations = ops;
        snap.operationsUnknownFor = operationsUnknownFor(body);
      }
    } else if (/^Scope types\b/.test(heading)) {
      // #3649 (K-64): the types, and the keys each one has, read as one, since the second is the first's.
      const keysSub = section.subsections.find((sub) => /^Keys by scope type\b/.test(sub.title));
      unclaimed = section.subsections.filter((sub) => sub !== keysSub);
      snap.scopeTypesText = [body, keysSub?.body ?? ''].join('\n').trim();
      const read = readScopeTypes(body, keysSub?.body);
      if ('unreadable' in read) snap.scopeTypesUnreadable = read.unreadable;
      else {
        snap.scopeTypes = read.types;
        snap.scopeTypeKeys = read.keys;
      }
    } else if (!DERIVED_SECTIONS.some((re) => re.test(heading))) {
      snap.unread[heading] = body.trim();
    }
    for (const sub of unclaimed) snap.unread[`${heading} › ${sub.title}`] = sub.body.trim();
  }
  if (snap.scopeTypeKeys && snap.registryUnreadable === undefined) {
    const missing = Object.keys(snap.registry).filter((key) => !Object.hasOwn(snap.scopeTypeKeys!, key)).sort();
    if (missing.length) snap.scopeTypesUnreadable = `Keys by scope type has no row for ${missing.join(', ')}`;
  }
  return snap;
}

export function classifyPermissions(baseText: string | null, headText: string | null): Classification {
  const out: Change[] = [];
  if (presence('permissions', baseText, headText, out)) return classification(out);
  const b = parsePermissions(baseText!);
  const h = parsePermissions(headText!);
  const push = pusher('permissions', out);
  // Every permission change is at least minor and flagged: the human checkpoint reads both ways.
  const flag = (path: string, detail: string) => push('minor', path, detail, true);

  if (b.registryUnreadable !== undefined || h.registryUnreadable !== undefined) {
    const side = h.registryUnreadable !== undefined ? 'now' : 'at the base';
    push('major', 'registry', `section cannot be read ${side} (${h.registryUnreadable ?? b.registryUnreadable}) — judged as breaking`, true);
  } else {
    keyed(b.registry, h.registry, {
      removed: (k) => flag(`key ${k}`, 'removed from the registry — whoever held it loses what it gated'),
      added: (k, hd) => flag(`key ${k}`, hd.reserved ? 'added to the registry, reserved to a system principal' : 'added to the registry'),
      both: (k, bd, hd) => {
        if (canon(bd.terms, false) !== canon(hd.terms, false)) push('patch', `key ${k}`, 'description or declaring module changed');
        // Reserved to a system principal means no person may be given the key: losing that widens
        // who may hold it, as a role gaining a key does, and gaining it narrows.
        if (!bd.reserved && hd.reserved) flag(`key ${k}`, "now reserved to a system principal — narrowing: no person's role or grant shape may hold it");
        if (bd.reserved && !hd.reserved) flag(`key ${k}`, "no longer reserved to a system principal — widening: a person's role or grant shape may now hold it");
      },
    });
  }

  const holders = (what: string, base: Record<string, string[]>, head: Record<string, string[]>) =>
    keyed(base, head, {
      removed: (name, keys) => flag(`${what} ${name}`, `removed (held: ${keys.join(', ') || 'nothing'}) — narrowing`),
      added: (name, keys) => flag(`${what} ${name}`, `added (holds: ${keys.join(', ') || 'nothing'}) — widening`),
      both: (name, bk, hk) => {
        const d = setDiff(bk, hk);
        if (d.removed.length) flag(`${what} ${name}`, `no longer holds ${d.removed.join(', ')} — narrowing`);
        if (d.added.length) flag(`${what} ${name}`, `now holds ${d.added.join(', ')} — widening`);
      },
    });
  holders('role', b.roles, h.roles);
  // A platform host's standing principal is ranked as a person's role is: what it may do is the
  // keys shown, so it gaining one widens, and a key leaving it for a person's role is that role's
  // widening, each flagged.
  holders('system-held role', b.systemRoles, h.systemRoles);
  const keysOf = (m: Record<string, { keys: string[] }>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.keys]));
  holders('entity grant shape', keysOf(b.grantShapes), keysOf(h.grantShapes));
  holders('scheduled operation', keysOf(b.schedules), keysOf(h.schedules));
  // Another app of the tenant is ranked as a role is: what it may do here is the keys shown.
  holders('peer app', keysOf(b.peers), keysOf(h.peers));
  // An offered contract is ranked as a peer app is: what any install bound for it may do here is the
  // keys shown. Taking one away from a bound install is refused at push (app-contracts step 4).
  holders('offered contract', keysOf(b.offers), keysOf(h.offers));
  for (const name of new Set([...Object.keys(b.offers), ...Object.keys(h.offers)])) {
    const d = setDiff(b.offers[name]?.events ?? [], h.offers[name]?.events ?? []);
    if (d.removed.length) flag(`offered contract ${name}`, `no longer receives ${d.removed.join(', ')} — narrowing`);
    if (d.added.length) flag(`offered contract ${name}`, `now receives ${d.added.join(', ')} — widening`);
    // D-89 (row 14 step 3-3): a field no longer withheld reaches a use without personal data.
    const w = setDiff(b.offers[name]?.withheld ?? [], h.offers[name]?.withheld ?? []);
    if (w.removed.length) flag(`offered contract ${name}`, `${w.removed.join(', ')} now reach a use without personal data — widening`);
    if (w.added.length) flag(`offered contract ${name}`, `${w.added.join(', ')} now withheld from a use without personal data — narrowing`);
  }
  for (const [what, bm, hm] of [
    ['entity grant shape', b.grantShapes, h.grantShapes],
    ['scheduled operation', b.schedules, h.schedules],
    ['peer app', b.peers, h.peers],
    ['offered contract', b.offers, h.offers],
  ] as const) {
    for (const name of Object.keys(bm)) {
      if (name in hm && canon(bm[name]!.terms, false) !== canon(hm[name]!.terms, false)) {
        flag(`${what} ${name}`, 'its terms changed (how it is given, bound or scheduled, or what it may invoke)');
      }
    }
  }

  // #3161: another app acting for the people here. Gaining a key or a channel widens what it may do
  // as them, flagged minor like any widening. Losing one, or the delegation going, breaks the app
  // that acts: its calls are refused from the next promote, so that is major.
  // D-89 Q3: a use acting as the person, or receiving a person's data, is a widening the checkpoint
  // reads. Every move of either is flagged minor: what a use relies on is the model's to rank.
  const usesWords = (u: { person: boolean; personalData: boolean }) =>
    `as ${u.person ? 'the person' : 'the app'}, personal data ${u.personalData ? 'received' : 'withheld'}`;
  keyed(b.uses, h.uses, {
    removed: (name, u) => flag(`use ${name}`, `no longer declared (was ${usesWords(u)})`),
    added: (name, u) => flag(`use ${name}`, `declared (${usesWords(u)})${u.person || u.personalData ? ' — widening' : ''}`),
    both: (name, bu, hu) => {
      if (bu.person !== hu.person) flag(`use ${name}`, hu.person ? 'now acts as the person — widening' : 'now acts as the app — narrowing');
      if (bu.personalData !== hu.personalData) flag(`use ${name}`, hu.personalData ? "now receives a person's data — widening" : "no longer receives a person's data — narrowing");
    },
  });
  keyed(b.delegations, h.delegations, {
    removed: (name, d) => push('major', `delegation ${name}`, `removed (acted with: ${d.keys.join(', ')}) — the acting app's calls are refused`, true),
    added: (name, d) => flag(`delegation ${name}`, `added (may act with: ${d.keys.join(', ')}; over ${d.channels.join(', ')}) — widening`),
    both: (name, bd, hd) => {
      // #3360: `own` (the person's own keys) is a form, not a key. Moving onto it widens the
      // ceiling to everything the person holds; moving off it narrows it to the listed keys.
      const own = (keys: string[]) => keys.length === 1 && keys[0] === 'own';
      if (own(bd.keys) !== own(hd.keys)) {
        if (own(hd.keys)) flag(`delegation ${name}`, `may now act with the person's own keys, in place of ${bd.keys.join(', ')} — widening`);
        else push('major', `delegation ${name}`, `may no longer act with the person's own keys, only with ${hd.keys.join(', ')} — the acting app's calls with any other key are refused`, true);
      }
      const keys = own(bd.keys) !== own(hd.keys) ? { removed: [], added: [] } : setDiff(bd.keys, hd.keys);
      const channels = setDiff(bd.channels, hd.channels);
      if (keys.removed.length) push('major', `delegation ${name}`, `may no longer act with ${keys.removed.join(', ')} — the acting app's calls with it are refused`, true);
      if (channels.removed.length) push('major', `delegation ${name}`, `no longer over ${channels.removed.join(', ')} — the acting app's calls over it are refused`, true);
      if (keys.added.length) flag(`delegation ${name}`, `may now act with ${keys.added.join(', ')} — widening`);
      if (channels.added.length) flag(`delegation ${name}`, `now over ${channels.added.join(', ')} — widening`);
      // #3360: the person's own keys reach no peer call (every peer door refuses the form; `peer`
      // beside it admits only the person exchange), so with `peer` declared on both sides a move
      // onto them ends the acting app's peer calls, and a move off them starts them again.
      if (own(bd.keys) !== own(hd.keys) && bd.channels.includes('peer') && hd.channels.includes('peer')) {
        if (own(hd.keys)) push('major', `delegation ${name}`, `its peer calls are refused: the person's own keys reach none — the acting app's peer calls are refused`, true);
        else flag(`delegation ${name}`, `its peer calls are admitted again, with ${hd.keys.join(', ')} — widening`);
      }
    },
  });

  // #2384: which key each operation checks. An operation moved to another key, or checked on
  // something else, is a permission change the checkpoint reads — never an unread section.
  if (b.operationsUnreadable !== undefined || h.operationsUnreadable !== undefined) {
    const side = h.operationsUnreadable !== undefined ? 'now' : 'at the base';
    push('major', 'operations', `section cannot be read ${side} (${h.operationsUnreadable ?? b.operationsUnreadable}) — judged as breaking`, true);
  } else if (b.operations && h.operations) {
    // A module whose operations stop or start being knowable: what it lets anyone do is no longer,
    // or now for the first time, in the artifact — either way the checkpoint reads it.
    const unknown = setDiff(b.operationsUnknownFor ?? [], h.operationsUnknownFor ?? []);
    for (const m of unknown.removed) flag(`operations of ${m}`, 'now known (it registers its operation map)');
    for (const m of unknown.added) flag(`operations of ${m}`, 'no longer known (registered as a bare manifest)');
    keyed(b.operations, h.operations, {
      removed: (op, o) => flag(`operation ${op}`, `removed (checked: ${o.keys.join(', ') || 'no declared key'})`),
      added: (op, o) => flag(`operation ${op}`, `added (checks: ${o.keys.join(', ') || 'no declared key'})`),
      both: (op, bo, ho) => {
        if (canon(bo.keys, false) !== canon(ho.keys, false)) {
          flag(`operation ${op}`, `now checks ${ho.keys.join(', ') || 'no declared key'} (was ${bo.keys.join(', ') || 'no declared key'})`);
        } else if (canon(bo.terms, false) !== canon(ho.terms, false)) {
          flag(`operation ${op}`, 'its check changed (what it narrows to, or whether it is declared)');
        }
      },
    });
  } else if (h.operations) {
    // The base's emitter had no such section: nothing to compare, and nothing about an operation moved.
    push('patch', 'operations', 'section added — the artifact now names the key each operation checks');
  } else if (b.operations) {
    push('major', 'operations', 'section removed — which key each operation checks can no longer be compared', true);
  }

  classifyScopeTypes(b, h, baseText!, push);

  for (const heading of [...new Set([...Object.keys(b.unread), ...Object.keys(h.unread)])].sort()) {
    if (b.unread[heading] !== h.unread[heading]) {
      push('major', `section "${heading}"`, 'changed (not a section this classifier reads, so judged as breaking)', true);
    }
  }
  if (out.length === 0 && baseText !== headText) push('patch', 'PERMISSIONS.md', 'prose only');
  return classification(out);
}

/**
 * #3649 (K-64): the declared scope types. A type added, or one gaining a module, role, store, child
 * or way in, is a flagged minor (a widening the checkpoint reads). A type removed, or one losing any
 * of those, is major: a scope's type is fixed for its life, so a scope of it loses what it was
 * provisioned with, and a type that may no longer hold a child, or be reached a way it was, refuses
 * what an app did against it. A key no longer existing on a type is the same narrowing. The role a
 * type seats its owner in moving (#3962) is a flagged minor: no seat is taken back, and a reconcile
 * seats the owner in the new role beside the old one.
 *
 * A vertical that declares no types has one implicit `home` type running every module and role,
 * and its artifact has no section. Declaring types for the first time is ranked against that: below
 * major only when the declared `home` provably keeps everything the implicit one ran. The base's
 * modules are read from the keys and operations it declares, and believed only when they account for
 * its whole module count; its stores are not in this artifact, so a store a type declares that `home`
 * does not have cannot be shown to be new, and ranks major.
 */
function classifyScopeTypes(b: PermissionSnapshot, h: PermissionSnapshot, baseText: string, push: Push): void {
  if (b.scopeTypesText === h.scopeTypesText && b.scopeTypesUnreadable === h.scopeTypesUnreadable) return;
  const flag = (path: string, detail: string) => push('minor', path, detail, true);
  const breaks = (path: string, detail: string) => push('major', path, detail, true);
  if (b.scopeTypesUnreadable !== undefined || h.scopeTypesUnreadable !== undefined) {
    const side = h.scopeTypesUnreadable !== undefined ? 'now' : 'at the base';
    breaks('scope types', `section cannot be read ${side} (${h.scopeTypesUnreadable ?? b.scopeTypesUnreadable}) — judged as breaking`);
    return;
  }
  const reach = (a: readonly string[]) =>
    a.map((x) => Object.keys(REACHED).find((words) => REACHED[words] === x) ?? x).join(', ');
  const listed = (xs: readonly string[]) => xs.join(', ') || 'nothing';

  if (b.scopeTypes === undefined && h.scopeTypes !== undefined) {
    // Declared for the first time. The one implicit `home` scope type ran everything.
    const home = h.scopeTypes[HOME];
    const roles = [...Object.keys(b.roles), ...Object.keys(b.systemRoles)];
    const modules = modulesOf(b, baseText);
    if (home === undefined) {
      breaks(`scope type ${HOME}`, 'not declared — every existing scope is of it');
    } else {
      const lostRoles = roles.filter((r) => !home.roles.includes(r)).sort();
      if (lostRoles.length) breaks(`scope type ${HOME}`, `does not have role ${lostRoles.join(', ')}, which every scope had — narrowing`);
      if (typeof modules === 'string') breaks(`scope type ${HOME}`, `declared for the first time, and ${modules} — judged as breaking`);
      else {
        const lost = modules.filter((m) => !home.modules.includes(m)).sort();
        if (lost.length) breaks(`scope type ${HOME}`, `does not run ${lost.join(', ')}, which every scope ran — narrowing`);
      }
      const stores = [...new Set(Object.values(h.scopeTypes).flatMap((t) => t.stores))].filter((s) => !home.stores.includes(s)).sort();
      if (stores.length) {
        breaks(`scope type ${HOME}`, `does not have store ${stores.join(', ')}, and whether every scope had it is not in this artifact — judged as breaking`);
      }
      if (!home.accepts.includes('direct')) breaks(`scope type ${HOME}`, 'is no longer reached directly — narrowing');
      const assignments = h.scopeTypeKeys ?? {};
      for (const key of Object.keys(b.registry).sort()) {
        if (Object.hasOwn(h.registry, key) && !assignments[key]?.includes(HOME)) {
          breaks(`key ${key}`, `no longer exists on scope type ${HOME} — narrowing`);
        }
      }
      flag(`scope type ${HOME}`, 'declared, where the one implicit type ran every module and role');
    }
    for (const [name, t] of Object.entries(h.scopeTypes).sort()) {
      if (name !== HOME) flag(`scope type ${name}`, `added (runs ${listed(t.modules)}; reached ${reach(t.accepts)}) — widening`);
    }
    return;
  }
  if (b.scopeTypes !== undefined && h.scopeTypes === undefined) {
    // No longer declared: the one implicit `home` type runs every module and role, so only a type
    // other than `home` is lost.
    const others = Object.keys(b.scopeTypes).filter((n) => n !== HOME).sort();
    for (const name of others) breaks(`scope type ${name}`, 'removed (types are no longer declared) — a scope of it runs nothing it was provisioned with');
    if (others.length === 0) flag(`scope type ${HOME}`, 'no longer declared: the one implicit type runs every module and role');
    return;
  }
  if (b.scopeTypes === undefined || h.scopeTypes === undefined) return;

  const parentsOf = (types: Record<string, ScopeTypeRow>, child: string) => Object.keys(types).filter((p) => types[p]!.children.includes(child));
  keyed(b.scopeTypes, h.scopeTypes, {
    removed: (name) => breaks(`scope type ${name}`, 'removed — a scope of it runs nothing it was provisioned with'),
    added: (name, t) => flag(`scope type ${name}`, `added (runs ${listed(t.modules)}; reached ${reach(t.accepts)}) — widening`),
    both: (name, bt, ht) => {
      const parts = [
        ['modules', 'run', 'their tables, operations and keys leave its scopes'],
        ['roles', 'have role', 'whoever holds it on a scope of this type loses it'],
        ['stores', 'have store', 'its scopes lose the binding'],
        ['accepts', 'be reached', 'a request that reached it that way is refused'],
      ] as const;
      for (const [part, verb, why] of parts) {
        const fmt = (xs: string[]) => (part === 'accepts' ? reach(xs) : xs.join(', '));
        const d = setDiff(bt[part], ht[part]);
        if (d.removed.length) breaks(`scope type ${name}`, `may no longer ${verb} ${fmt(d.removed)} — narrowing: ${why}`);
        if (d.added.length) flag(`scope type ${name}`, `may now ${verb} ${fmt(d.added)} — widening`);
      }
      // A type's parents are the types naming it as a child: one dropping it narrows where it may be provisioned.
      const parents = setDiff(parentsOf(b.scopeTypes!, name), parentsOf(h.scopeTypes!, name));
      if (parents.removed.length) breaks(`scope type ${name}`, `may no longer be a child of ${parents.removed.join(', ')} — narrowing its parent`);
      if (parents.added.length) flag(`scope type ${name}`, `may now be a child of ${parents.added.join(', ')} — widening`);
      // #3962: who the platform seats as a new scope's owner, and in what, moving is a permission change.
      if (bt.ownerRole !== ht.ownerRole) {
        const said = (r: string | null) => r ?? "the app's owner role";
        flag(`scope type ${name}`, `seats its owner in ${said(ht.ownerRole)}, was ${said(bt.ownerRole)}`);
      }
    },
  });
  // A key moving between types without a module doing so (its declaring module changed).
  const bk = b.scopeTypeKeys ?? {};
  const hk = h.scopeTypeKeys ?? {};
  for (const key of Object.keys(bk).filter((k) => k in hk).sort()) {
    const d = setDiff(bk[key], hk[key]);
    // A type removed already ranked; what it took with it is not ranked twice.
    const removed = d.removed.filter((t) => t in h.scopeTypes!);
    if (removed.length) breaks(`key ${key}`, `no longer exists on scope type ${removed.join(', ')} — narrowing`);
    const added = d.added.filter((t) => t in b.scopeTypes!);
    if (added.length) flag(`key ${key}`, `now exists on scope type ${added.join(', ')} — widening`);
  }
}

/** contracts' `HOME_SCOPE_TYPE`, written out: this subpath imports nothing at run time but `concept.ts`. */
const HOME = 'home';

/**
 * The modules a vertical with no declared types registers, read off its `PERMISSIONS.md`: the
 * modules its keys and its operations name as declaring them. Believed only when they number what
 * the header line counts; otherwise the sentence saying why they cannot be read.
 */
function modulesOf(snap: PermissionSnapshot, text: string): string[] | string {
  const count = /^\d+ keys · (\d+) modules · \d+ roles$/m.exec(text);
  if (!count) return 'the module count line cannot be read';
  const named = new Set<string>();
  for (const r of Object.values(snap.registry)) for (const m of codesIn(r.terms[1] ?? '')) named.add(m);
  for (const o of Object.values(snap.operations ?? {})) for (const m of codesIn(o.terms[2] ?? '')) named.add(m);
  for (const m of snap.operationsUnknownFor ?? []) named.add(m);
  if (named.size !== Number(count[1])) {
    return `which modules its one implicit type ran cannot all be read from this artifact (${named.size} named, ${count[1]} counted)`;
  }
  return [...named].sort();
}

// ─── asyncapi.json ────────────────────────────────────────────────────────────────────────────

/**
 * Top-level `asyncapi.json` keys this classifier reads. Any other key changing is judged major. The
 * document is `deliveryContractOf`'s (kernel, #3488): what a vertical sends and receives, and the
 * delivery policy each travels under (K-74).
 */
const ASYNCAPI_KEYS = new Set(['asyncapi', 'info', 'defaultContentType', 'channels', 'operations', 'x-substrat-platform']);
/** A send's terms (`senderTerms`): what every receiver of the message is promised. */
const SENDER_TERMS = new Set(['key', 'ttlMinutes', 'repeatSafe', 'unknownOutcome']);

/** Equal as stated, `x-*` included: here an `x-substrat-*` key is the declaration, not documentation. */
const same = (a: unknown, b: unknown): boolean => canon(a, false) === canon(b, false);

/**
 * `asyncapi.json` (K-74). The rules, and why each:
 *
 *   - A **send or receive** added is minor, removed is major: a receiver of a send stops getting the
 *     message, and a producer exporting to a receive no longer has the subscriber. A message
 *     reference moving (a `schemaVersion` replaced, K-39) is major for the same reason.
 *   - A send's **ordering key, time to live or repeat-safety** changed is major: every receiver
 *     relies on what the sender promised. Ordered by an entity, a message may arrive out of order
 *     once the key goes; a time to live sends a late delivery to dead letter; a send no longer
 *     repeat-safe may be dead-lettered on an unknown outcome instead of retried.
 *   - A receive's **own policy** (`x-substrat-dispatch.policy`: attempts, backoff, jitter, order) is
 *     patch: it moves only how hard the platform retries into this app, which no other app reads.
 *   - **`x-substrat-platform`** is patch: the platform's own defaults restated, which this vertical
 *     does not declare and a kernel upgrade moves on every vertical at once.
 *   - **`info`**, and a payload's statement that it is undeclared (`x-substrat-payload`), are patch.
 *   - A **payload** is ranked as what a receiver reads (an output); stated where it was not is
 *     minor, no longer stated is major. An **export** on a channel added is minor; changed or
 *     removed is major, as `model.json`'s `exports` ranks it.
 *   - Anything else, here as everywhere in this file, is judged major.
 */
export function classifyAsyncApi(baseText: string | null, headText: string | null): Classification {
  const out: Change[] = [];
  const base = parseJson(baseText, 'asyncapi.json (base)');
  const head = parseJson(headText, 'asyncapi.json');
  if (presence('asyncapi', base, head, out)) return classification(out);
  const push = pusher('asyncapi', out);
  const b = base!;
  const h = head!;
  const actionOf = (op: unknown) => (recordOf(op).action === 'receive' ? 'receive' : 'send');

  keyed(recordOf(b.operations), recordOf(h.operations), {
    removed: (id, op) => push('major', `operations.${id}`, `${actionOf(op)} removed`),
    added: (id, op) => push('minor', `operations.${id}`, `${actionOf(op)} added`),
    both: (id, bo, ho) => classifyAsyncOperation(push, `operations.${id}`, recordOf(bo), recordOf(ho)),
  });

  keyed(recordOf(b.channels), recordOf(h.channels), {
    removed: (type) => push('major', `channels.${type}`, 'channel removed'),
    added: (type) => push('minor', `channels.${type}`, 'channel added'),
    both: (type, bc, hc) => classifyChannel(push, `channels.${type}`, recordOf(bc), recordOf(hc)),
  });

  if (!same(b['x-substrat-platform'], h['x-substrat-platform'])) {
    push('patch', 'x-substrat-platform', "the platform's defaults, restated: nothing this app declares");
  }
  if (!same(b.info, h.info)) push('patch', 'info', 'documentation only');
  for (const k of [...new Set([...Object.keys(b), ...Object.keys(h)])].sort()) {
    if (ASYNCAPI_KEYS.has(k) && k !== 'asyncapi' && k !== 'defaultContentType') continue;
    if (!same(b[k], h[k])) push('major', k, 'changed (not a shape this classifier reads, so judged as breaking)');
  }
  return classification(out);
}

function classifyAsyncOperation(push: Push, path: string, b: Record<string, unknown>, h: Record<string, unknown>): void {
  if (same(b, h)) return;
  const { 'x-substrat-delivery': bd, 'x-substrat-dispatch': bx, messages: bm, ...bRest } = b;
  const { 'x-substrat-delivery': hd, 'x-substrat-dispatch': hx, messages: hm, ...hRest } = h;
  if (!same(bm, hm)) push('major', `${path}.messages`, `message changed from ${canon(bm, false)} to ${canon(hm, false)}`);
  // The sender's half: every receiver relies on it.
  if (!same(bd, hd)) {
    const bt = recordOf(bd);
    const ht = recordOf(hd);
    for (const k of [...new Set([...Object.keys(bt), ...Object.keys(ht)])].sort()) {
      if (same(bt[k], ht[k])) continue;
      const what = SENDER_TERMS.has(k) ? 'changed — every receiver relies on it' : 'changed (not a term this classifier reads, so judged as breaking)';
      push('major', `${path}.x-substrat-delivery.${k}`, `${what}: ${canon(bt[k], false)} → ${canon(ht[k], false)}`);
    }
  }
  // The receiver's half: its own policy is its own; where it is relayed from is the edge itself.
  if (!same(bx, hx)) {
    const { policy: bp, ...bEdge } = recordOf(bx);
    const { policy: hp, ...hEdge } = recordOf(hx);
    if (!same(bEdge, hEdge)) push('major', `${path}.x-substrat-dispatch`, `dispatch changed from ${canon(bEdge, false)} to ${canon(hEdge, false)}`);
    if (!same(bp, hp)) push('patch', `${path}.x-substrat-dispatch.policy`, "the receiver's own delivery policy: no other app reads it");
  }
  if (!same(bRest, hRest)) push('major', path, `changed from ${canon(bRest, false)} to ${canon(hRest, false)}`);
}

function classifyChannel(push: Push, path: string, b: Record<string, unknown>, h: Record<string, unknown>): void {
  if (same(b, h)) return;
  const { messages: bm, 'x-substrat-export': bx, ...bRest } = b;
  const { messages: hm, 'x-substrat-export': hx, ...hRest } = h;
  keyed(recordOf(bm), recordOf(hm), {
    removed: (id) => push('major', `${path}.messages.${id}`, 'message removed'),
    added: (id) => push('minor', `${path}.messages.${id}`, 'message added'),
    both: (id, bmsg, hmsg) => {
      const at = `${path}.messages.${id}`;
      const { payload: bp, 'x-substrat-payload': bu, ...bOther } = recordOf(bmsg);
      const { payload: hp, 'x-substrat-payload': hu, ...hOther } = recordOf(hmsg);
      if (bp === undefined && hp !== undefined) push('minor', `${at}.payload`, 'payload stated');
      else if (bp !== undefined && hp === undefined) push('major', `${at}.payload`, 'payload no longer stated — a receiver can no longer rely on its shape');
      else if (bp !== undefined) compareSchema(push, 'output', `${at}.payload`, resolveRefs(bp), resolveRefs(hp));
      if (!same(bu, hu) && (bu !== undefined) === (hu !== undefined)) push('patch', `${at}.x-substrat-payload`, 'documentation only');
      if (!same(bOther, hOther)) push('major', at, `changed from ${canon(bOther, false)} to ${canon(hOther, false)}`);
    },
  });
  if (bx === undefined && hx !== undefined) push('minor', `${path}.x-substrat-export`, 'exported');
  else if (bx !== undefined && hx === undefined) push('major', `${path}.x-substrat-export`, 'no longer exported');
  else if (!same(bx, hx)) push('major', `${path}.x-substrat-export`, `export changed from ${canon(bx, false)} to ${canon(hx, false)}`);
  if (!same(bRest, hRest)) push('major', path, `changed from ${canon(bRest, false)} to ${canon(hRest, false)}`);
}

// ─── together ─────────────────────────────────────────────────────────────────────────────────

/** One vertical's artifacts as text, `null` where the file does not exist. */
export interface Artifacts {
  readonly model: string | null;
  readonly openapi: string | null;
  readonly permissions: string | null;
  /**
   * `asyncapi.json` (K-74). Optional: a caller that does not hold it (a host ranking a listed
   * promote, which stores the other three per version) leaves it out on both sides, and it is not
   * judged. Left out on ONE side only, it is judged as absent there.
   */
  readonly asyncapi?: string | null;
  /**
   * The version's stored deploy manifest, as JSON text (D-84, #3615). Optional: only a host ranking
   * a listed promote holds it, and a side that leaves it out is not judged. With both, a plugin that
   * widens what its install review showed ({@link pluginWidening}) is ranked major.
   */
  readonly manifest?: string | null;
}

export function classify(base: Artifacts, head: Artifacts): Classification {
  const changes = [
    ...classifyModel(base.model, head.model).changes,
    ...classifyOpenApi(base.openapi, head.openapi).changes,
    ...classifyPermissions(base.permissions, head.permissions).changes,
    ...(base.asyncapi === undefined && head.asyncapi === undefined
      ? []
      : classifyAsyncApi(base.asyncapi ?? null, head.asyncapi ?? null).changes),
    ...pluginWidening(base.manifest, head.manifest),
  ];
  return classification(changes);
}
