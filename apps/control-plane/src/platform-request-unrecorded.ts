import { opsFailureFingerprint, type PlatformActorId, type ScopeId, type TenantId } from '@substrat-run/contracts';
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
 * - every pass reads those rows once, by fingerprint, for the last `UNRECORDED_REFILE_MS`; a scope
 *   with one is asked only in its own slot of the day (`unrecordedAskSlot`), one pass in 96, and the
 *   others neither call its deployment nor read its record;
 * - a row older than that no longer holds the scope back, so a refusal that lasts is filed and said
 *   again weekly, and a scope that converged (a push reconciled it) drains in its next slot.
 *
 * A pass whose ledger read fails asks every scope, as before, and files nothing, so a dead ledger
 * neither silences a scope nor files it again on every pass.
 */

export const UNRECORDED_OPERATION = 'sweep.platform-request';
export const UNRECORDED_STAGE = 'unrecorded';
export const UNRECORDED_CODE = 'not_found' as const;
/** How long a filed refusal holds its scope to its daily slot; then it is asked, and filed, again. */
export const UNRECORDED_REFILE_MS = NOT_HELD_REFILE_MS;
/** The 15-minute passes in a day: a held-back scope is asked in one of them. */
export const UNRECORDED_ASK_SLOTS = 96;
/** The ledger page the pass reads its rows in. */
const UNRECORDED_PAGE = 500;
/** At most this many pages: a ledger beyond it is not read further, and the rest are asked as before. */
const UNRECORDED_MAX_PAGES = 20;

const FINGERPRINT = opsFailureFingerprint({ operation: UNRECORDED_OPERATION, stage: UNRECORDED_STAGE, code: UNRECORDED_CODE });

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

/** What `drainedOrNotHeld` asks of the pass. */
export interface UnrecordedBackOff {
  /** True when the pass is to leave this scope alone: filed, and not its slot. Remembered as standing. */
  backsOff(scopeId: ScopeId): boolean;
  /** The deployment refused this scope as unknown for its tenant, and it is no expiring fork. */
  refuse(tenantId: TenantId, scopeId: ScopeId): void;
}

export interface UnrecordedPass extends UnrecordedBackOff {
  /** Whether this pass held the scope back or found it refused: standing, never a failed drain. */
  standing(scopeId: string): boolean;
  /** File the scopes refused this pass that no row holds yet, a line each. Never throws. */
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
  let filed: Set<string> | null = new Set();
  try {
    let cursor: string | undefined;
    for (let page = 0; page < UNRECORDED_MAX_PAGES; page += 1) {
      const rows = await input.admin.listOpsFailures(input.actor, {
        fingerprint: FINGERPRINT,
        since,
        limit: UNRECORDED_PAGE,
        ...(cursor ? { cursor } : {}),
      });
      for (const r of rows) if (r.scopeId) filed.add(r.scopeId);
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
  const refused = new Map<string, TenantId>();
  const backedOff = new Set<string>();
  return {
    backsOff(scopeId) {
      if (!filed?.has(scopeId) || unrecordedAskSlot(scopeId) === slot) return false;
      backedOff.add(scopeId);
      return true;
    },
    refuse(tenantId, scopeId) {
      refused.set(scopeId, tenantId);
    },
    standing: (scopeId) => refused.has(scopeId) || backedOff.has(scopeId),
    async file() {
      if (filed === null) return;
      for (const [scopeId, tenantId] of refused) {
        if (filed.has(scopeId)) continue;
        try {
          await input.admin.recordOpsFailure({
            actor: input.actor,
            operation: UNRECORDED_OPERATION,
            stage: UNRECORDED_STAGE,
            // Staff's row: a tenant-attributed row is the tenant's to read (#2540).
            tenantId: null,
            scopeId: scopeId as ScopeId,
            code: UNRECORDED_CODE,
            message:
              'the deployment refuses this active scope as unknown for its tenant (its storage records no tenant, or another), so its platform requests cannot be read; asked once a day until it records one',
          });
          filed.add(scopeId);
          log({
            substrat: 'platform-request-unrecorded',
            level: 'warn',
            tenantId,
            scopeId,
            message: 'refused as unknown for its tenant; filed, and asked once a day from now',
          });
        } catch {
          // deliberately swallowed: not filed, so the next pass asks the scope and files it
        }
      }
    },
    summary: () => (refused.size + backedOff.size > 0 ? { refused: refused.size, backedOff: backedOff.size } : null),
  };
}
