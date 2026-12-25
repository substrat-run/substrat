/**
 * A second key on part of a scope (K-85, #4855): an entity marked as needing a key, which every
 * check on it, or on anything beneath it, then needs as well.
 *
 * It ADDS a requirement and never denies one (K-2 holds: there are still no negative grants).
 * A check that would have allowed still needs its proof; a marked entity above the checked one
 * asks for a second proof beside it, of the marked key on the marked entity, by the ordinary
 * check. A principal who holds the marked key at the scope, or on the marked entity, or on
 * anything above it, passes; nobody else does, whatever else they hold.
 *
 * Stored on the scope's tuple spine beside the parent edges it is judged along, so a mark is
 * transactional with the operation that writes it and needs no table of its own:
 *
 * | subject                        | relation       | object            |
 * |--------------------------------|----------------|-------------------|
 * | `requires:<entityType>:<id>`   | `required-key` | `granted:<key>`   |
 *
 * The `requires:` prefix keeps every mark in one range of the primary key, so "does this scope
 * have any mark at all" is one indexed read, and a scope with none pays only that read. A release
 * TOMBSTONES (K-21), as a revoke does: the row stays readable as evidence that the mark was taken
 * off.
 *
 * The walk upward is NOT depth-bounded the way a grant's reach is (`ENTITY_WALK_DEPTH`). A grant
 * that stops reaching fails closed; a requirement that stopped being seen would fail open, so a
 * file five folders below a marked one must still need the mark. The walk visits each ancestor
 * once and refuses past `REQUIREMENT_WALK_LIMIT` distinct ancestors rather than answer.
 */
import type { Decision, EntityRef, PermissionKey } from '@substrat-run/contracts';
import { PermissionDenied } from './permission-checker.js';
import type { ScopedSql } from './scope-host.js';

/** The relation a mark is stored under. */
export const REQUIRED_KEY_RELATION = 'required-key';
/** The subject prefix every mark carries, so all marks sit in one primary-key range. */
export const REQUIREMENT_SUBJECT_PREFIX = 'requires:';
/** The prefix's upper bound: `;` is the character after `:`. */
const REQUIREMENT_SUBJECT_END = 'requires;';
/**
 * The most distinct ancestors a requirement walk visits before it refuses. Far past any real
 * folder tree; a graph that needs more is answered with a refusal, never with an allow.
 */
export const REQUIREMENT_WALK_LIMIT = 1_000;

/** One live mark: `entity` (an `entityType:entityId` ref) needs `permission`. */
export interface Requirement {
  readonly entity: string;
  readonly permission: PermissionKey;
}

/** The tuple subject a mark on `entityRef` (`entityType:entityId`) is stored under. */
export const requirementSubject = (entityRef: string): string => `${REQUIREMENT_SUBJECT_PREFIX}${entityRef}`;

const refOf = (entity: EntityRef): string => `${entity.entityType}:${entity.entityId}`;

/** An `entityType:entityId` ref back as an `EntityRef`. */
export const entityOfRef = (ref: string): EntityRef => {
  const colon = ref.indexOf(':');
  return { entityType: ref.slice(0, colon), entityId: ref.slice(colon + 1) };
};

/**
 * The marks on ONE entity, live or not, as tuple rows. One spelling for both adapters' readers.
 * Binds the subject.
 */
export const REQUIREMENTS_OF_QUERY =
  `SELECT subject, relation, object, expires_at, revoked_at FROM _substrat_tuples
   WHERE subject = ? AND relation = '${REQUIRED_KEY_RELATION}'`;

/** Is there any live mark in this scope? One primary-key range read, no parameters but the bounds. */
export function anyRequirementQuery(): { sql: string; params: [string, string, string] } {
  return {
    sql: `SELECT 1 AS one FROM _substrat_tuples
          WHERE subject >= ? AND subject < ? AND relation = ? AND revoked_at IS NULL LIMIT 1`,
    params: [REQUIREMENT_SUBJECT_PREFIX, REQUIREMENT_SUBJECT_END, REQUIRED_KEY_RELATION],
  };
}

/** Every live mark in this scope, as `{ entity, permission }` rows. */
export function allRequirementsQuery(): { sql: string; params: [string, string, string] } {
  return {
    sql: `SELECT substr(subject, ${REQUIREMENT_SUBJECT_PREFIX.length + 1}) AS entity,
                 substr(object, ${'granted:'.length + 1}) AS permission
          FROM _substrat_tuples
          WHERE subject >= ? AND subject < ? AND relation = ? AND revoked_at IS NULL
          ORDER BY subject, object`,
    params: [REQUIREMENT_SUBJECT_PREFIX, REQUIREMENT_SUBJECT_END, REQUIRED_KEY_RELATION],
  };
}

/** Mark `entity` as needing `permission`: insert it, or bring a released mark back. */
export function requireKeySql(entity: EntityRef, permission: PermissionKey): { sql: string; params: [string, string, string] } {
  return {
    sql: `INSERT INTO _substrat_tuples (subject, relation, object) VALUES (?, ?, ?)
          ON CONFLICT (subject, relation, object) DO UPDATE SET revoked_at = NULL, expires_at = NULL
          WHERE _substrat_tuples.revoked_at IS NOT NULL`,
    params: [requirementSubject(refOf(entity)), REQUIRED_KEY_RELATION, `granted:${permission}`],
  };
}

/** Take a mark off: a tombstone (K-21). A repeat release, or one of a mark never made, changes nothing. */
export function releaseKeySql(
  entity: EntityRef,
  permission: PermissionKey,
  at: string,
): { sql: string; params: [string, string, string, string] } {
  return {
    sql: `UPDATE _substrat_tuples SET revoked_at = ?
          WHERE subject = ? AND relation = ? AND object = ? AND revoked_at IS NULL`,
    params: [at, requirementSubject(refOf(entity)), REQUIRED_KEY_RELATION, `granted:${permission}`],
  };
}

type MaybePromise<T> = T | Promise<T>;
interface WalkRow {
  subject: string;
  relation: string;
  object: string;
  expires_at: string | null;
  revoked_at: string | null;
}
const live = (row: WalkRow, now: string): boolean =>
  (row.expires_at === null || row.expires_at > now) && row.revoked_at === null;

/** What a requirement walk reads: the parent edges and the marks. */
export interface RequirementReader {
  parents(object: string): MaybePromise<WalkRow[]>;
  requirements(object: string): MaybePromise<WalkRow[]>;
}

/**
 * Every live mark on `start` (an `entityType:entityId` ref) and on every entity above it, along
 * live parent edges, at any depth. `undefined` when the walk would pass `REQUIREMENT_WALK_LIMIT`
 * ancestors: the caller refuses.
 */
export async function requirementsAbove(
  reader: RequirementReader,
  start: string,
  now: string,
): Promise<Requirement[] | undefined> {
  const out: Requirement[] = [];
  const visited = new Set<string>([start]);
  let frontier = [start];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const ref of frontier) {
      for (const row of await reader.requirements(requirementSubject(ref))) {
        if (row.relation === REQUIRED_KEY_RELATION && live(row, now) && row.object.startsWith('granted:')) {
          out.push({ entity: ref, permission: row.object.slice('granted:'.length) as PermissionKey });
        }
      }
      for (const edge of await reader.parents(ref)) {
        if (!live(edge, now) || visited.has(edge.object)) continue;
        visited.add(edge.object);
        if (visited.size > REQUIREMENT_WALK_LIMIT) return undefined;
        next.push(edge.object);
      }
    }
    frontier = next;
  }
  return out;
}

/**
 * The rows a fenced caller may not see, as a predicate for a kernel-composed read (`ctx.page`,
 * `ctx.search`): the row's ref is none of `roots` and lies beneath none of them along live parent
 * edges, at any depth. `idExpr` is the row's id column as the composing query names it.
 *
 * `roots` are the marked entities this caller does not pass. Empty roots compose nothing, so a
 * scope with no mark, or a caller who passes every mark, reads exactly what it read before.
 * Three bound parameters: the type prefix, the roots as ONE JSON array (a Durable Object allows
 * 100 parameters a statement, #1776) and the instant edges are judged live at.
 */
export function fencedRowsPredicate(
  entityType: string,
  idExpr: string,
  roots: readonly string[],
  now: string,
): { sql: string; params: string[] } | undefined {
  const fence = fencedRefsPredicate(`(? || ${idExpr})`, roots, now);
  return fence && { sql: fence.sql, params: [`${entityType}:`, ...fence.params] };
}

/**
 * `fencedRowsPredicate` over a row whose whole `entityType:entityId` ref is `refExpr` — a read over
 * rows of several types (the attachment search). Two bound parameters: the roots as one JSON array
 * and the instant.
 */
export function fencedRefsPredicate(
  refExpr: string,
  roots: readonly string[],
  now: string,
): { sql: string; params: string[] } | undefined {
  if (roots.length === 0) return undefined;
  return {
    sql:
      `${refExpr} NOT IN (WITH RECURSIVE fenced(ref) AS (` +
      `SELECT value FROM json_each(?) UNION ` +
      `SELECT t.subject FROM _substrat_tuples t JOIN fenced f ON t.object = f.ref ` +
      `WHERE t.relation = 'parent' AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > ?)` +
      `) SELECT ref FROM fenced)`,
    params: [JSON.stringify(roots), now],
  };
}

/** What a context's fence answers: the roots it is fenced from, and the instant edges are judged at. */
export interface ContextFence {
  readonly roots: readonly string[];
  readonly now: string;
}

/** What a host registers for a context: the fence judged now (async), and as it stands (sync). */
export interface ContextFenceSource {
  /** Judged by the context's own check if it has not been yet. */
  readonly judged: () => Promise<ContextFence>;
  /** As it stands: before the context's first check, every live mark fences. */
  readonly current: () => ContextFence;
}

/**
 * The fence of each live operation context, registered by the host that built it. A kernel read
 * handed a context (the attachment search, a scope-wide walk) asks here rather than on `ctx`, so
 * module code has no verb that tells it whom a mark keeps out.
 */
const contextFences = new WeakMap<object, ContextFenceSource>();

/** Register `ctx`'s fence. Host code only. */
export function registerContextFence(ctx: object, fence: ContextFenceSource): void {
  contextFences.set(ctx, fence);
}

/** `ctx`'s fence, or `undefined` for a context no host registered one for. */
export function contextFence(ctx: object): ContextFenceSource | undefined {
  return contextFences.get(ctx);
}

/**
 * The fence a synchronous kernel read over `sql` applies for `ctx`: the registered one as it
 * stands, or, for a reader no host registered (a harness's `{ sql }`), every live mark, with no
 * edge judged expired (`''` sorts before every instant). Wider, so closed.
 */
export function currentFenceOf(ctx: object, sql: Pick<ScopedSql, 'query'>): ContextFence {
  const registered = contextFences.get(ctx);
  if (registered) return registered.current();
  const all = allRequirementsQuery();
  return { roots: [...new Set(sql.query<{ entity: string }>(all.sql, all.params).map((r) => r.entity))], now: '' };
}

/**
 * The marked entities `decide` refuses, out of `marks`: what a caller is fenced from. `decide` is
 * the caller's own check, so every wrapper around it (a delegation's ceiling, a peer's bound, a
 * withheld key) speaks here as it does on any other check. A check that throws fences.
 */
export async function fencedRootsOf(
  marks: readonly Requirement[],
  decide: (permission: PermissionKey, entity: EntityRef) => Promise<{ allowed: boolean }>,
): Promise<string[]> {
  const roots = new Set<string>();
  for (const mark of marks) {
    if (roots.has(mark.entity)) continue;
    const allowed = await decide(mark.permission, entityOfRef(mark.entity)).then((d) => d.allowed, () => false);
    if (!allowed) roots.add(mark.entity);
  }
  return [...roots];
}

/**
 * `ctx.requireKey` and `ctx.releaseKey`'s guardrail: the caller holds the key on the entity. One
 * wording for both adapters. Placing a mark you do not pass would shut you out of what you just
 * marked; taking one off widens who reads beneath it, which only a holder may do.
 */
export function assertHeldForMark(
  decision: Decision,
  verb: 'mark' | 'release',
  permission: PermissionKey,
  entity: EntityRef,
): void {
  if (decision.allowed) return;
  throw new PermissionDenied(
    `cannot ${verb} '${permission}' on ${refOf(entity)} — the caller does not hold it there`,
  );
}
