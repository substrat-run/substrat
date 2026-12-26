/**
 * A platform request pending long past what its kind waits for is named by the drain and filed once
 * per scope and kind for staff; nothing is settled or dropped for being old, and a healthy drain reads
 * and writes nothing for it.
 */
import { describe, it, expect } from 'vitest';
import { ulid, type OpsFailureFilter, type OpsFailureInput } from '@substrat-run/kernel';
import {
  DELIVER_LOGOUT_KIND,
  PEER_INVOKE_KIND,
  platformRequestId,
  principalId,
  scopeId,
  SEND_EMAIL_KIND,
  tenantId,
  type OpsFailureEntry,
  type PlatformRequest,
} from '@substrat-run/contracts';
import {
  drainScopePlatformRequests,
  fileStaleIntents,
  MAX_PLATFORM_REQUEST_ATTEMPTS,
  shownIntentKind,
  STALE_INTENT_KIND_CHARS,
  staleIntentAfterMs,
  staleIntentOperation,
  STALE_INTENT_AFTER_MS,
  type PlatformRequestHandler,
  type StaleIntentKind,
} from '../src/index.js';

const NOW = Date.parse('2027-01-10T12:00:00.000Z');
const HOUR = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString() as PlatformRequest['requestedAt'];

const ctx = {
  tenantId: tenantId.parse(ulid()),
  scopeId: scopeId.parse(ulid()),
  vertical: 'demo-vert',
  scope: { kind: 'app', forkedFrom: null },
  lifecycle: { scope: 'active', tenant: 'active' },
} as const;

function journalOf(rows: { kind: string; hoursAgo: number; payload?: unknown }[]) {
  const journal = new Map<string, PlatformRequest>();
  for (const r of rows) {
    const id = platformRequestId.parse(ulid());
    journal.set(id, {
      id, kind: r.kind, payload: r.payload ?? {}, requestedBy: principalId.parse(ulid()), status: 'pending', attempts: 0,
      lastError: null, result: null, requestedAt: at(r.hoursAgo), settledAt: null,
    });
  }
  const client = {
    listPlatformRequests: async () => [...journal.values()].filter((r) => r.status === 'pending').map((r) => ({ ...r })),
    settlePlatformRequest: async (_t: unknown, _s: unknown, id: string, o: { status: PlatformRequest['status'] }) => {
      const row = journal.get(id)!;
      journal.set(id, { ...row, status: o.status, attempts: row.attempts + 1 });
    },
  };
  return { journal, client };
}

/** The failure ledger, as `listOpsFailures` reads it: newest first, by scope, operation and time. */
function ledgerOf() {
  const rows: (Omit<OpsFailureInput, 'actor'> & { at: string })[] = [];
  let clock = NOW;
  let reads = 0;
  let failReads = false;
  return {
    rows,
    reads: () => reads,
    failReads: (on: boolean) => { failReads = on; },
    advance: (hours: number) => { clock += hours * HOUR; },
    now: () => new Date(clock),
    list: async (f: OpsFailureFilter) => {
      reads++;
      if (failReads) throw new Error('ledger unavailable');
      return rows
        .filter((r) => r.scopeId === f.scopeId && r.operation === f.operation && (!f.since || r.at >= f.since))
        .slice(0, f.limit) as unknown as OpsFailureEntry[];
    },
    record: async (e: Omit<OpsFailureInput, 'actor'>) => {
      rows.push({ ...e, at: new Date(clock).toISOString() });
    },
  };
}

describe('stale platform requests', () => {
  it('the drain names a kind pending past its threshold, and settles nothing for it', async () => {
    const stuck = SEND_EMAIL_KIND;
    const { journal, client } = journalOf([
      { kind: stuck, hoursAgo: 200 },
      { kind: stuck, hoursAgo: 1 },
      { kind: 'young', hoursAgo: 1 },
      // Old, but settled by this drain: not left waiting.
      { kind: 'settles', hoursAgo: 300 },
    ]);
    const deferred: PlatformRequestHandler = async () => ({ status: 'deferred' });
    const done: PlatformRequestHandler = async () => ({ status: 'done' });
    const handlers = { [stuck]: deferred, young: deferred, settles: done };
    const report = await drainScopePlatformRequests(client, ctx, handlers, { now: () => new Date(NOW), staleAfter: () => 100 * HOUR });
    expect(report.stale).toEqual([{ kind: stuck, oldestAt: at(200), waiting: 2 }]);
    expect([...journal.values()].filter((r) => r.kind === stuck).map((r) => [r.status, r.attempts])).toEqual([['pending', 0], ['pending', 0]]);
    // Without a threshold nothing is judged.
    expect((await drainScopePlatformRequests(client, ctx, handlers, { now: () => new Date(NOW) })).stale).toBeUndefined();
  });

  it('files one row per scope and kind however many drains see it, and again for the next stall', async () => {
    const ledger = ledgerOf();
    const scope = { scopeId: ctx.scopeId, vertical: ctx.vertical };
    const stall: StaleIntentKind = { kind: SEND_EMAIL_KIND, oldestAt: at(100), waiting: 3 };
    // Three drains of the stuck scope, in three isolates (no shared memory): one row.
    for (let i = 0; i < 3; i++) {
      await fileStaleIntents({ ...ledger, scope, stale: [stall], filed: new Set() });
      ledger.advance(0.25);
    }
    expect(ledger.rows).toHaveLength(1);
    const row = ledger.rows[0]!;
    expect(row).toMatchObject({ operation: staleIntentOperation(SEND_EMAIL_KIND), stage: 'stale', tenantId: null, scopeId: ctx.scopeId });
    expect(row.message).toBe(
      `3 platform requests of kind '${SEND_EMAIL_KIND}' pending in this scope; the oldest was requested at ${at(100)}, ` +
        `100 hours ago, past the ${STALE_INTENT_AFTER_MS / HOUR} hours its kind waits at most. Nothing was settled or dropped.`,
    );
    // The same isolate's next drain of the same stall reads nothing.
    const filed = new Set<string>();
    await fileStaleIntents({ ...ledger, scope, stale: [stall], filed });
    const reads = ledger.reads();
    await fileStaleIntents({ ...ledger, scope, stale: [stall], filed });
    expect(ledger.reads()).toBe(reads);
    // A healthy drain reads and writes nothing.
    await fileStaleIntents({ ...ledger, scope, stale: undefined, filed });
    expect([ledger.reads(), ledger.rows.length]).toEqual([reads, 1]);
    // Drained; a request asked for after the row, stuck in turn, is a new stall.
    ledger.advance(200);
    await fileStaleIntents({ ...ledger, scope, stale: [{ kind: SEND_EMAIL_KIND, oldestAt: at(-1), waiting: 1 }], filed });
    expect(ledger.rows).toHaveLength(2);
  });

  it('files no kind a paused team holds, and retries a filing whose ledger read failed', async () => {
    const ledger = ledgerOf();
    const scope = { scopeId: ctx.scopeId, vertical: ctx.vertical };
    const stale: StaleIntentKind[] = [{ kind: SEND_EMAIL_KIND, oldestAt: at(500), waiting: 1 }];
    const filed = new Set<string>();
    await fileStaleIntents({ ...ledger, scope, stale, filed, pausedUntil: async () => '2027-02-01T00:00:00.000Z' });
    expect([ledger.reads(), ledger.rows.length]).toEqual([0, 0]);
    ledger.failReads(true);
    await expect(fileStaleIntents({ ...ledger, scope, stale, filed, pausedUntil: async () => null })).resolves.toBeUndefined();
    ledger.failReads(false);
    await fileStaleIntents({ ...ledger, scope, stale, filed, pausedUntil: async () => null });
    expect(ledger.rows).toHaveLength(1);
  });

  it('a staff row carries a bounded, printable form of the kind module code chose', async () => {
    const ledger = ledgerOf();
    const long = `connector:${'x'.repeat(200)}\u0007\n`;
    await fileStaleIntents({ ...ledger, scope: { scopeId: ctx.scopeId, vertical: ctx.vertical }, stale: [{ kind: long, oldestAt: at(100), waiting: 1 }], filed: new Set() });
    const shown = `${long.slice(0, STALE_INTENT_KIND_CHARS)}…`;
    expect(ledger.rows[0]).toMatchObject({ operation: `intent.stale.${shown}`, message: expect.stringContaining(`of kind '${shown}' pending`) });
    expect(shownIntentKind('a\u0007b\nc')).toBe('a?b?c');
  });

  it('each threshold is past the longest wait its kind is allowed', () => {
    // The default outlasts the attempt ceiling at 30 minutes between attempts, and the 48-hour mail quota wait.
    expect(STALE_INTENT_AFTER_MS).toBe((MAX_PLATFORM_REQUEST_ATTEMPTS * 0.5 + 24) * HOUR);
    expect(staleIntentAfterMs(DELIVER_LOGOUT_KIND)).toBe((MAX_PLATFORM_REQUEST_ATTEMPTS + 24) * HOUR);
    expect(staleIntentAfterMs(PEER_INVOKE_KIND)).toBeGreaterThan(STALE_INTENT_AFTER_MS + 14 * 24 * HOUR);
  });
});
