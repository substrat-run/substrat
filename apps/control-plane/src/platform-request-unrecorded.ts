import type { PlatformActorId, Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { NOT_HELD_REFILE_MS } from './event-drain-not-held.js';

/**
 * #4319: the scopes the platform-request drain finds refused as unknown for their tenant, and how
 * rarely the pass asks them again.
 *
 * A CP-less deployment refuses a scope whose storage records no tenant and holds no role rows as it
 * refuses one naming another tenant (#2035), word for word, so the control plane cannot tell the
 * two apart and does not try. Neither can be drained, and nothing here relaxes the refusal or writes
 * into the scope: a tenant is recorded only by a path that already knows it from the directory (a
 * provision or reconcile, a restore or snapshot, a lifecycle delivery to a scope holding data), and
 * a scope that names another tenant stays refused. What changes is how often it is asked.
 *
 * The memory is staff's failure ledger, as for a scope the event drain finds not held (`fileNotHeld`):
 *
 * - the first refusal files ONE row (`sweep.platform-request` / `unrecorded`, no tenant) and writes ONE
 *   line, and the scope is a standing condition of the pass rather than a failed drain;
 * - the row carries the scope's directory stamp (`directoryStampOf`) as the directory held it at the
 *   refusal: its provision receipt, the version and script it is bound to, its lifecycle;
 * - every pass reads the operation's rows once, for the last `UNRECORDED_REFILE_MS`, and the newest
 *   row of each scope decides: a scope whose newest is `unrecorded` is held back, which costs the read
 *   of its directory record the drain makes anyway, and no call to its deployment;
 * - a held-back scope whose stamp moved since (a provision or reconcile wrote its receipt, a bind or
 *   promote moved it, a lifecycle delivery changed its status) is asked on that very pass; so is every
 *   held-back scope in its own slot of the day (`unrecordedAskSlot`, one pass in 96), which catches
 *   what moves no stamp (a restore in place);
 * - a held-back scope that drains when asked files `unrecorded-cleared`, which ends the hold; refused
 *   again with a moved stamp, it is filed again with the new one, and held back on it;
 * - a row older than the window no longer holds the scope back, so a refusal that lasts is filed and
 *   said again weekly.
 *
 * A pass whose ledger read fails asks every scope, as before, and files nothing, so a dead ledger
 * neither silences a scope nor files it again on every pass.
 */

export const UNRECORDED_OPERATION = 'sweep.platform-request';
export const UNRECORDED_STAGE = 'unrecorded';
/** The row that ends a hold: the scope drained in its slot. */
export const UNRECORDED_CLEARED_STAGE = 'unrecorded-cleared';
export const UNRECORDED_CODE = 'not_found' as const;
/** How long a filed refusal holds its scope to its daily slot; then it is asked, and filed, again. */
export const UNRECORDED_REFILE_MS = NOT_HELD_REFILE_MS;
/** The 15-minute passes in a day: a held-back scope is asked in one of them. */
export const UNRECORDED_ASK_SLOTS = 96;
/** The ledger page the pass reads its rows in. */
const UNRECORDED_PAGE = 500;
/** At most this many pages: a ledger beyond it is not read further, and the rest are asked as before. */
const UNRECORDED_MAX_PAGES = 20;

/** Which of the day's passes asks a held-back scope. Spread by its id, so the day's asks are too; not a secret. */
export function unrecordedAskSlot(scopeId: string): number {
  // FNV-1a, 32 bits: every character moves every bit, so ids differing in their last one spread too.
  let h = 0x811c9dc5;
  for (let i = 0; i < scopeId.length; i += 1) h = Math.imul(h ^ scopeId.charCodeAt(i), 0x01000193);
  return (h >>> 0) % UNRECORDED_ASK_SLOTS;
}

/** Which of the day's 15-minute passes `at` falls in, in UTC. */
export function passSlotOf(at: Date): number {
  return Math.floor((at.getUTCHours() * 60 + at.getUTCMinutes()) / 15) % UNRECORDED_ASK_SLOTS;
}

/**
 * What the directory says about a scope that a path recording its tenant moves: the provision receipt
 * (a provision or reconcile), the version and script it is bound to (a bind or promote), its lifecycle
 * (a lifecycle delivery). Ids and a status only: the row it is kept on is staff's.
 */
export function directoryStampOf(scope: Scope): string {
  return [
    scope.status,
    scope.provisionedVersionId ?? '',
    scope.verticalVersionId ?? '',
    scope.servingRef ?? '',
    scope.schemaVersion ?? '',
  ].join('|');
}

/** Where a row keeps the stamp: its `reference`, matched exactly and staff's on a row with no tenant. */
const STAMP_PREFIX = 'directory:';

/** What `drainedOrNotHeld` asks of the pass. */
export interface UnrecordedBackOff {
  /**
   * True when the pass is to leave this scope alone: filed, not its slot, and its directory stamp as
   * filed. Remembered as standing. Reads the record only for a filed scope.
   */
  backsOff(scopeId: ScopeId, record: () => Promise<Scope | undefined>): Promise<boolean>;
  /** The deployment refused this scope as unknown for its tenant, and it is no expiring fork. */
  refuse(tenantId: TenantId, scopeId: ScopeId, record: Scope): void;
  /** The scope drained: a held-back one asked in its slot is cleared. */
  drained(scopeId: ScopeId): void;
}

export interface UnrecordedPass extends UnrecordedBackOff {
  /** Whether this pass held the scope back or found it refused: standing, never a failed drain. */
  standing(scopeId: string): boolean;
  /** File the scopes refused this pass that no row holds yet, and those cleared, a line each. Never throws. */
  file(): Promise<void>;
  /** What the pass's log line says: refused this pass (asked), and held back without a call. */
  summary(): { refused: number; backedOff: number } | null;
}

/** The pass's view of the filed scopes, read once from the ledger. */
export async function unrecordedPassOf(input: {
  admin: Pick<HostAdmin, 'listOpsFailures' | 'recordOpsFailure'>;
  actor: PlatformActorId;
  now: Date;
  log?: (line: unknown) => void;
}): Promise<UnrecordedPass> {
  const log = input.log ?? ((line: unknown) => console.warn(JSON.stringify(line)));
  const slot = passSlotOf(input.now);
  const since = new Date(input.now.getTime() - UNRECORDED_REFILE_MS).toISOString();
  /** The held-back scopes, each with the stamp its row was filed under (null: a row without one). */
  let filed: Map<string, string | null> | null = new Map();
  try {
    // Newest first, so the first row of a scope seen is its newest, across pages too.
    const decided = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < UNRECORDED_MAX_PAGES; page += 1) {
      const rows = await input.admin.listOpsFailures(input.actor, {
        operation: UNRECORDED_OPERATION,
        since,
        limit: UNRECORDED_PAGE,
        order: 'desc',
        ...(cursor ? { cursor } : {}),
      });
      for (const r of rows) {
        if (!r.scopeId || decided.has(r.scopeId)) continue;
        if (r.stage !== UNRECORDED_STAGE && r.stage !== UNRECORDED_CLEARED_STAGE) continue;
        decided.add(r.scopeId);
        if (r.stage === UNRECORDED_STAGE) {
          filed.set(r.scopeId, r.reference?.startsWith(STAMP_PREFIX) ? r.reference.slice(STAMP_PREFIX.length) : null);
        }
      }
      if (rows.length < UNRECORDED_PAGE) break;
      cursor = rows[rows.length - 1]!.id;
    }
  } catch (err) {
    filed = null;
    log({
      substrat: 'platform-request-unrecorded-unread',
      level: 'warn',
      message: 'the ledger of refused scopes could not be read; this pass asks every scope and files none',
      error: err instanceof Error ? err.message : String(err),
    });
  }
  const refused = new Map<string, { tenantId: TenantId; stamp: string }>();
  const backedOff = new Set<string>();
  const cleared = new Set<string>();
  const record = async (scopeId: string, stage: string, message: string, line: Record<string, unknown>, stamp?: string) => {
    try {
      await input.admin.recordOpsFailure({
        actor: input.actor,
        operation: UNRECORDED_OPERATION,
        stage,
        // Staff's row: a tenant-attributed row is the tenant's to read (#2540).
        tenantId: null,
        scopeId: scopeId as ScopeId,
        code: stage === UNRECORDED_STAGE ? UNRECORDED_CODE : null,
        ...(stamp !== undefined ? { reference: `${STAMP_PREFIX}${stamp}` } : {}),
        message,
      });
      log({ level: 'warn', scopeId, ...line });
      return true;
    } catch {
      // deliberately swallowed: not filed, so the next pass asks the scope and files it
      return false;
    }
  };
  return {
    async backsOff(scopeId, read) {
      if (!filed?.has(scopeId) || unrecordedAskSlot(scopeId) === slot) return false;
      const stamp = filed.get(scopeId);
      const now = await read();
      // Moved since it was filed, or gone from the directory: asked now, as any scope is.
      if (!now || (stamp !== null && directoryStampOf(now) !== stamp)) return false;
      backedOff.add(scopeId);
      return true;
    },
    refuse(tenantId, scopeId, now) {
      refused.set(scopeId, { tenantId, stamp: directoryStampOf(now) });
    },
    drained(scopeId) {
      if (filed?.has(scopeId)) cleared.add(scopeId);
    },
    standing: (scopeId) => refused.has(scopeId) || backedOff.has(scopeId),
    async file() {
      if (filed === null) return;
      for (const [scopeId, { tenantId, stamp }] of refused) {
        // Filed under this stamp already: one row and one line, not one per ask.
        if (filed.has(scopeId) && filed.get(scopeId) === stamp) continue;
        const done = await record(
          scopeId,
          UNRECORDED_STAGE,
          'the deployment refuses this active scope as unknown for its tenant (its storage records no tenant, or another), so its platform requests cannot be read; asked once a day, or when its directory record moves, until it records one',
          { substrat: 'platform-request-unrecorded', tenantId, message: 'refused as unknown for its tenant; filed, and asked once a day or when its directory record moves' },
          stamp,
        );
        if (done) filed.set(scopeId, stamp);
      }
      for (const scopeId of cleared) {
        const done = await record(
          scopeId,
          UNRECORDED_CLEARED_STAGE,
          'the deployment drained this scope it had refused as unknown for its tenant; asked on every pass again',
          { substrat: 'platform-request-unrecorded-cleared', message: 'drained again; asked on every pass from now' },
        );
        if (done) filed.delete(scopeId);
      }
    },
    summary: () => (refused.size + backedOff.size > 0 ? { refused: refused.size, backedOff: backedOff.size } : null),
  };
}
