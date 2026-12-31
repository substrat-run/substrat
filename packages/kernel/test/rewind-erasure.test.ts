import type { AdminLogEntry, OwedErasureList, PlatformActorId, ScopeId, TenantId } from '@substrat-run/contracts';
import { errorCodeOf, instant } from '@substrat-run/contracts';
import type { AuditLogFilter } from '../src/scope-host.js';
import { describe, expect, it } from 'vitest';
import { ERASE_MARK_OWED_REASON } from '../src/owed-erasure.js';
import { REWIND_ERASURE_MARGIN_MS, rewindCrossesErasure, rewindErasureRefusal } from '../src/rewind-erasure.js';

const actor = 'staff:test' as PlatformActorId;
const tenantId = 'tenant-a' as TenantId;
const scopeId = 'scope-a' as ScopeId;
const other = 'scope-b' as ScopeId;
const takenAt = '2026-12-01T12:00:00.000Z';
const at = (ms: number) => new Date(Date.parse(takenAt) + ms).toISOString();

const row = (over: Partial<AdminLogEntry>): AdminLogEntry =>
  ({ id: '01', actor, action: 'shredSubject', tenantId, scopeId, vertical: null, before: null, after: null, causedBy: null, at: takenAt, ...over }) as AdminLogEntry;

/**
 * An admin over a fixed log, ledger and set of tombstones, filtering the log the way a host does (scope, action,
 * since). The tombstones come one a page, so the judge has to follow the cursor.
 */
function adminOf(log: AdminLogEntry[], owed: OwedErasureList = { erasures: [], dependents: [] }, tombstones: string[] = []) {
  return {
    listShreddedSubjects: async (_a: PlatformActorId, _t: TenantId, s: ScopeId, cursor?: string) => {
      const mine = s === scopeId ? tombstones : [];
      const i = cursor === undefined ? 0 : mine.indexOf(cursor) + 1;
      return { subjects: mine.slice(i, i + 1), nextCursor: i + 1 < mine.length ? mine[i]! : null };
    },
    auditLog: async (_a: PlatformActorId, f: AuditLogFilter = {}) =>
      log.filter((r) =>
        (f.scopeId === undefined || r.scopeId === f.scopeId) &&
        (f.action === undefined || r.action === f.action) &&
        (f.since === undefined || (r as { at: string }).at >= f.since)),
    owedErasures: async () => owed,
  };
}

const judge = (admin: ReturnType<typeof adminOf>, taken: string | null = takenAt) =>
  rewindErasureRefusal({ admin, actor, tenantId, scopeId, takenAt: taken });

describe('rewindErasureRefusal (#37): a rewind across an erasure', () => {
  it('refuses an erasure after the bookmark, or inside the margin before it, and lets an older one pass', async () => {
    expect(errorCodeOf(await judge(adminOf([row({ at: at(60_000) } as never)])))).toBe('conflict');
    expect(errorCodeOf(await judge(adminOf([row({ at: at(-REWIND_ERASURE_MARGIN_MS + 1000) } as never)])))).toBe('conflict');
    expect(await judge(adminOf([row({ at: at(-REWIND_ERASURE_MARGIN_MS - 1000) } as never)]))).toBeNull();
    // Another scope's erasure is not this scope's.
    expect(await judge(adminOf([row({ scopeId: other, at: at(60_000) } as never)]))).toBeNull();
  });

  it('refuses an erasure at the scope as a dependent app (K-63), named among the outcomes', async () => {
    const dep = (s: ScopeId) =>
      row({ action: 'eraseAtDependents', scopeId: null, at: at(1000), after: { subjectId: 'p', dependents: [{ scopeId: s, outcome: 'erased' }] } } as never);
    expect(errorCodeOf(await judge(adminOf([dep(scopeId)])))).toBe('conflict');
    expect(await judge(adminOf([dep(other)]))).toBeNull();
  });

  it('refuses while an erasure, or a dependent erasure, is owed at the scope, however old the bookmark', async () => {
    const owed = { tenantId, scopeId, subjectId: 'p', attempts: 1, firstAt: instant.parse(takenAt), nextAt: instant.parse(takenAt), reason: 'x' };
    expect(errorCodeOf(await judge(adminOf([], { erasures: [owed], dependents: [] })))).toBe('conflict');
    expect(errorCodeOf(await judge(adminOf([], { erasures: [], dependents: [{ ...owed, vertical: 'todo' }] })))).toBe('conflict');
    expect(await judge(adminOf([], { erasures: [{ ...owed, scopeId: other }], dependents: [] }))).toBeNull();
    // Waiting only for the mark in the sign-in records, which are no part of what a rewind returns.
    expect(await judge(adminOf([], { erasures: [{ ...owed, reason: `${ERASE_MARK_OWED_REASON} 'old' (no-answer)` }], dependents: [] }))).toBeNull();
  });

  it('refuses on a tombstone whose erasure the log does not hold, and lets one through whose erasure it holds before', async () => {
    const old = at(-REWIND_ERASURE_MARGIN_MS - 1000);
    const shred = (subjectId: string) => row({ at: old, after: { subjectId } } as never);
    // A directory restored from a copy taken before the erasure: the tombstone is there, its row is not.
    expect(errorCodeOf(await judge(adminOf([shred('p')], undefined, ['p', 'q'])))).toBe('conflict');
    expect(await judge(adminOf([shred('p'), shred('q')], undefined, ['p', 'q']))).toBeNull();
    // An erasure that reached the scope as a dependent app names its tombstone too.
    const dep = row({ action: 'eraseAtDependents', scopeId: null, at: old, after: { subjectId: 'p', dependents: [{ scopeId, outcome: 'erased' }] } } as never);
    expect(await judge(adminOf([dep], undefined, ['p']))).toBeNull();
    // Tombstones that cannot be read refuse, as any read the judge cannot make.
    const broken = { ...adminOf([]), listShreddedSubjects: async () => { throw new Error('directory down'); } };
    expect(errorCodeOf(await judge(broken as never))).toBe('unavailable');
  });

  it('refuses a bookmark of no known time when the scope ever had an erasure', async () => {
    expect(errorCodeOf(await judge(adminOf([row({ at: '2020-01-01T00:00:00.000Z' } as never)]), null))).toBe('conflict');
    expect(await judge(adminOf([]), null)).toBeNull();
    // A time that does not parse is not known either: any erasure ever refuses.
    expect(errorCodeOf(await judge(adminOf([row({ at: '2020-01-01T00:00:00.000Z' } as never)]), 'not a time'))).toBe('conflict');
  });

  it('refuses when the erasures cannot be read, or the host keeps no owed ledger', async () => {
    const broken = { ...adminOf([]), auditLog: async () => { throw new Error('directory down'); } };
    expect(errorCodeOf(await judge(broken as never))).toBe('unavailable');
    expect(errorCodeOf(await judge({ auditLog: adminOf([]).auditLog } as never))).toBe('unavailable');
  });

  it('names both ways out, and says so when no copy from before the promote is held', async () => {
    const log = [row({ at: at(1000) } as never)];
    const base = { admin: adminOf(log), actor, tenantId, scopeId, takenAt };
    expect((await rewindErasureRefusal(base))?.message).toMatch(/at, after or shortly before.*restore the copy taken before the promote.*promote a new version/);
    expect((await rewindErasureRefusal({ ...base, copy: { capturedAt: at(-5000) } }))?.message).toContain(`restore the copy taken at ${at(-5000)}`);
    expect((await rewindErasureRefusal({ ...base, copy: null }))?.message).toMatch(/no copy from before the promote is held.*promote a new version/);
  });
});

describe('rewindCrossesErasure: the scope judging its own mark', () => {
  it('crosses on an owed flag, a mark inside the margin or later, or a mark with no bookmark time', () => {
    expect(rewindCrossesErasure({ erasedAt: null, owes: true, takenAt })).toBe(true);
    expect(rewindCrossesErasure({ erasedAt: at(-REWIND_ERASURE_MARGIN_MS + 1), owes: false, takenAt })).toBe(true);
    expect(rewindCrossesErasure({ erasedAt: at(-REWIND_ERASURE_MARGIN_MS - 1), owes: false, takenAt })).toBe(false);
    expect(rewindCrossesErasure({ erasedAt: at(-1e9), owes: false, takenAt: null })).toBe(true);
    expect(rewindCrossesErasure({ erasedAt: null, owes: false, takenAt: null })).toBe(false);
    // A time that does not parse, on either side, is judged as no time: it crosses.
    expect(rewindCrossesErasure({ erasedAt: at(-1e9), owes: false, takenAt: 'not a time' })).toBe(true);
    expect(rewindCrossesErasure({ erasedAt: 'not a time', owes: false, takenAt })).toBe(true);
  });
});
