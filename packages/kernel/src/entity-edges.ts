import {
  ENTITY_LINKED,
  ENTITY_RELINKED,
  entityLinkedPayload,
  entityObjectRef,
  entityRelinkedPayload,
  substratError,
  type DomainEventInput,
  type EntityRef,
  type Instant,
} from '@substrat-run/contracts';
import { liveTupleSql } from './permission-eval.js';
import { PermissionDenied } from './permission-checker.js';
import type { ContextFence } from './entity-requirement.js';
import type { OperationContext, ScopedSql } from './scope-host.js';

/**
 * `ctx.link` and `ctx.relink` (K-16, #1864), written once — both adapters hand the same
 * function the same five things, the way `createCapabilityVerbs` is shared.
 *
 * Neither verb checks a permission. The operation calling it already has (its first line),
 * and a move's authority is vocabulary only the vertical has — `folder:move` on the child,
 * `folder:write` on both parents — so the vertical checks child, `from` and `to` itself.
 * What the kernel holds is the SHAPE of the graph: a ref it can store, a declared relation,
 * an edge that actually exists, no cycle — and one permission rule of its own (K-85): a move
 * off a marked part needs the mark's key, as releasing the mark does (`assertMayLeave`).
 *
 * `ctx.link` refusing a cycle (#1875) is a behaviour change to a shipped verb: a module that
 * already writes one starts failing an operation that used to succeed. A store that already
 * holds a cycle needs nothing done to it — the walk below never revisits a ref (UNION, not
 * UNION ALL), so it terminates on an already-cyclic graph exactly as `relink`'s did before
 * this change; existing rows just sit there unrepaired, same as ever. Its cost grows with the
 * size of the ancestor set it walks, not a depth cap — that belongs to the permission checker's
 * own walk (`permission-eval.ts`, capped at 4), a different mechanism.
 */
export interface EntityEdgeDeps {
  /** RAW spine access inside the operation's own transaction — not the guarded `ctx.sql`. */
  sql: ScopedSql;
  /** child entity type → the parent types some registered module declared for it. */
  relations: ReadonlyMap<string, ReadonlySet<string>>;
  /** The operation's instant — what a tombstone is stamped with. */
  now: Instant;
  /** `ctx.emit` — stamps the actor, K-34 authorization and the operation. */
  emit: (event: DomainEventInput) => void;
  /** K-42's read-only refusal, for the effecting verbs. */
  assertWrites: (verb: string) => void;
  /**
   * Is this entity out of reach as a parent (#119) — its type declares trash, and it is binned or
   * missing (`isUnreachableParent`)? Refused by `link` and as `relink`'s `to`, one answer for both.
   */
  isUnreachableParent: (entity: EntityRef) => boolean;
  /**
   * K-85 (#4855): the marked entities this caller is fenced from, as the readers see them (before
   * the invocation's first check, every mark). Required, so no host can leave a move unguarded.
   */
  fence: () => ContextFence;
  /**
   * K-85: an edge changed, so which marks the caller passes may have too. The host drops what it
   * judged, and its readers fence every mark until its next check judges again.
   */
  edgesChanged: () => void;
}

export type EntityEdgeVerbs = Pick<OperationContext, 'link' | 'relink'>;

export function createEntityEdgeVerbs(deps: EntityEdgeDeps): EntityEdgeVerbs {
  const assertDeclared = (verb: string, child: EntityRef, parent: EntityRef) => {
    if (!deps.relations.get(child.entityType)?.has(parent.entityType)) {
      throw substratError(
        'validation_failed',
        `${verb}: undeclared entity relation: ${child.entityType} → ${parent.entityType} ` +
          `(declare it in a module manifest's entityRelations)`,
      );
    }
  };

  /**
   * A binned entity is gone from everyone's view until it is restored (#119), so nothing new
   * hangs off it. The refusal is the one a MISSING parent of the same type gets, word for word:
   * `link` checks no permission, so a refusal that named the trash would tell a caller who may not
   * see the parent that it exists. An ARCHIVED parent passes: archived is filed away and readable.
   */
  const assertParentReachable = (verb: string, parent: EntityRef) => {
    if (deps.isUnreachableParent(parent)) {
      throw substratError('not_found', `${verb}: ${parent.entityType}:${parent.entityId} not found`);
    }
  };

  /**
   * Refuse when `ancestorCandidate` is `child` itself, or already lies beneath `child` in the
   * live parent graph — shared by `link` (candidate = the new `parent`) and `relink` (candidate
   * = `to`), since both ask the same question: would making `child`'s parent `ancestorCandidate`
   * put `child` below itself? The walk is over live parent edges only, starting at
   * `ancestorCandidate` and going up; UNION, not UNION ALL, so an already-cyclic graph still
   * terminates instead of looping.
   */
  const assertNoCycle = (
    verb: string,
    action: string,
    child: string,
    ancestorCandidate: string,
  ) => {
    const cycle = deps.sql.query(
      `WITH RECURSIVE up(ref) AS (
         SELECT ?
         UNION
         SELECT e.object FROM _substrat_tuples e JOIN up ON e.subject = up.ref
         WHERE e.relation = 'parent' AND ${liveTupleSql('e')}
       )
       SELECT 1 AS hit FROM up WHERE ref = ? LIMIT 1`,
      [ancestorCandidate, deps.now, child],
    );
    if (cycle.length > 0) {
      throw substratError(
        'validation_failed',
        `${verb}: ${ancestorCandidate} is ${child} or lies beneath it — the ${action} would make ${child} its own ancestor`,
      );
    }
  };

  /**
   * K-85 (#4855): moving `child` off `from` takes away every mark on or above `from` from it and
   * from everything beneath it, which is what `ctx.releaseKey` does, so it asks what a release
   * asks: the caller must pass each of those marks. A caller fenced from a mark on or above
   * `from` is refused, whatever the operation checked. The refusal names no marked entity: the
   * caller named `child` and `from`, and learns only that a key it lacks keeps them.
   *
   * Moving INTO a marked part (`link`, or `relink`'s `to`) asks nothing more. It only adds a
   * requirement, so it can narrow who reads the child and never widen it; the operation checks
   * what writing there needs, as it does for any move.
   */
  const assertMayLeave = (c: string, f: string) => {
    const { roots, now } = deps.fence();
    if (roots.length === 0) return;
    const held = deps.sql.query(
      `WITH RECURSIVE up(ref) AS (
         SELECT ?
         UNION
         SELECT e.object FROM _substrat_tuples e JOIN up ON e.subject = up.ref
         WHERE e.relation = 'parent' AND e.revoked_at IS NULL AND (e.expires_at IS NULL OR e.expires_at > ?)
       )
       SELECT 1 AS hit FROM up WHERE ref IN (SELECT value FROM json_each(?)) LIMIT 1`,
      [f, now, JSON.stringify(roots)],
    );
    if (held.length > 0) {
      throw new PermissionDenied(
        `ctx.relink: moving ${c} off ${f} needs a key a mark above it asks for, which the caller does not hold`,
      );
    }
  };

  /**
   * Leave the edge live and PERMANENT, and say whether that was a revive. The primary key is
   * (subject, relation, object), so an edge `relink` moved away from is still a row — `INSERT
   * OR IGNORE` alone would keep it dead while the caller was told it linked. No verb writes a
   * parent expiry, so one can only arrive in a restored dump, and neither verb may keep it:
   * a not-live row is revived with both columns cleared, and a live row that is merely due to
   * expire has its expiry cleared quietly — access never stopped, so there is nothing to
   * record. Separate statements rather than an upsert, because an upsert's `changes` cannot
   * tell a revive from an insert.
   */
  const writeEdge = (child: string, parent: string): { revived: boolean } => {
    const revived = deps.sql.exec(
      `UPDATE _substrat_tuples SET revoked_at = NULL, expires_at = NULL
       WHERE subject = ? AND relation = 'parent' AND object = ? AND NOT (${liveTupleSql()})`,
      [child, parent, deps.now],
    ).changes > 0;
    if (!revived) {
      // Any row left with an expiry is live (the revive took every other one): make it permanent.
      deps.sql.exec(
        `UPDATE _substrat_tuples SET expires_at = NULL
         WHERE subject = ? AND relation = 'parent' AND object = ? AND expires_at IS NOT NULL`,
        [child, parent],
      );
      deps.sql.exec(
        `INSERT OR IGNORE INTO _substrat_tuples (subject, relation, object) VALUES (?, 'parent', ?)`,
        [child, parent],
      );
    }
    return { revived };
  };

  return {
    link(child, parent) {
      deps.assertWrites('ctx.link');
      const c = entityObjectRef(child, 'ctx.link'); // #1856: an edge the walk can read back
      const p = entityObjectRef(parent, 'ctx.link');
      assertDeclared('ctx.link', child, parent);
      assertParentReachable('ctx.link', parent);
      // Refuse a parent that is the child itself or already beneath it (#1875) — same question
      // `relink` asks of `to`, same walk.
      assertNoCycle('ctx.link', 'link', c, p);
      // A first link records nothing, as it never has. A REVIVE resumes access a relink
      // stopped, so it is recorded like the move was — the tombstone it clears is gone.
      const { revived } = writeEdge(c, p);
      deps.edgesChanged();
      if (!revived) return;
      const payload = entityLinkedPayload.parse({ child, parent }); // strips extra keys
      deps.emit({
        type: ENTITY_LINKED,
        schemaVersion: 1,
        entity: payload.child,
        piiClass: 'none',
        payload,
      });
    },

    relink(child, from, to) {
      deps.assertWrites('ctx.relink');
      const c = entityObjectRef(child, 'ctx.relink');
      const f = entityObjectRef(from, 'ctx.relink');
      const t = entityObjectRef(to, 'ctx.relink');
      // `to` is held to link's rule, so a move can never put the child anywhere a link
      // could not. `from` is NOT held to it: the walk expands every live parent edge
      // whether or not its relation is still declared, so an edge that grants must stay
      // movable. What `from` must be is an edge that exists.
      assertDeclared('ctx.relink', child, to);
      assertParentReachable('ctx.relink', to);
      // The walk's own `live` predicate, so "is a parent" means what a check means by it.
      const live = deps.sql.query(
        `SELECT 1 AS live FROM _substrat_tuples
         WHERE subject = ? AND relation = 'parent' AND object = ? AND ${liveTupleSql()}`,
        [c, f, deps.now],
      );
      if (live.length === 0) {
        throw substratError(
          'conflict',
          `ctx.relink: ${f} is not a live parent of ${c} — there is no edge to move`,
        );
      }
      if (f === t) return; // already there: nothing written, nothing emitted
      assertMayLeave(c, f);
      // Refuse a move under the child itself or one of its descendants. The walk would
      // still terminate (it never revisits a ref), but the subtree would lose every
      // ancestor above it at once.
      assertNoCycle('ctx.relink', 'move', c, t);
      // Tombstone (K-21), never DELETE; the walk skips it from the next check on, in this same
      // transaction. The lasting record is the event log, not the row: a later `link` back
      // revives this row in place, and `entity.relinked` / `entity.linked` are what remain.
      deps.sql.exec(
        `UPDATE _substrat_tuples SET revoked_at = ?
         WHERE subject = ? AND relation = 'parent' AND object = ? AND revoked_at IS NULL`,
        [deps.now, c, f],
      );
      writeEdge(c, t);
      deps.edgesChanged();
      const payload = entityRelinkedPayload.parse({ child, from, to }); // strips extra keys
      deps.emit({
        type: ENTITY_RELINKED,
        schemaVersion: 1,
        entity: payload.child,
        piiClass: 'none',
        payload,
      });
    },
  };
}
