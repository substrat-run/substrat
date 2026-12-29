/**
 * K-69, step 4.2 (#3376): the switch that hands each connection's sweep to its own object, the pass's
 * check, and one run of one connection's sweep (`src/connection-sweep.ts`).
 */
import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { TENANT_DUE_INDEX_NAME, type TenantDueIndexDo } from '@substrat-run/adapter-cloudflare';
import { connectionId, platformActorId, tenantId, type Connection } from '@substrat-run/contracts';
import type { ScopeHost, SweepRunInput } from '@substrat-run/kernel';
import {
  checkConnectionSweeps,
  checkOverdueConnectionSweeps,
  CONNECTOR_INDEX_PAGES,
  connectorSweepCheckOf,
  connectorSweepOwnerOf,
  connectorSweepReceiptOf,
  connectorWakeEvidenceOf,
  ownsConnectionSweep,
  sweepOwnConnection,
  walksConnectionsThisPass,
} from '../src/connection-sweep.js';

const ACTOR = platformActorId.parse('01JZ00000000000000000000SV');
const T = tenantId.parse('01JZ00000000000000000000TN');
let n = 0;
const conn = (provider = 'acme', revokedAt: string | null = null) =>
  ({ id: connectionId.parse('01K' + String(++n).padStart(23, '0')), tenantId: T, vertical: 'crm', provider, revokedAt, ownerScopeId: null }) as unknown as Connection;
const refOf = (c: Connection) => ({ id: c.id, tenantId: c.tenantId, vertical: c.vertical, provider: c.provider });

describe('CONNECTOR_SWEEP_OWNER', () => {
  it('leaves the sweep with the pass unless it says connection and the objects are bound', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(connectorSweepOwnerOf(undefined, true)).toBe('pass');
    expect(connectorSweepOwnerOf(' connection ', true)).toBe('connection');
    expect(connectorSweepOwnerOf('connection', false)).toBe('pass');
    expect(connectorSweepOwnerOf('connections', true)).toBe('pass');
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('accepts one exact connection ID and leaves all others with the pass', () => {
    const [pilot, other] = [conn(), conn()];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const owner = connectorSweepOwnerOf(`connection:${pilot.id}`, true);
      expect(ownsConnectionSweep(owner, pilot.id)).toBe(true);
      expect(ownsConnectionSweep(owner, other.id)).toBe(false);
      expect(connectorSweepOwnerOf(`connection:${pilot.id}`, false)).toBe('pass');
      expect(connectorSweepOwnerOf(`connection:${pilot.id},${other.id}`, true)).toBe('pass');
      expect(connectorSweepOwnerOf('connection:all', true)).toBe('pass');
    } finally {
      warn.mockRestore();
    }
  });
});

describe("the pass's check", () => {
  it('counts what each live object answered, and hands back the connections whose object it could not reach', async () => {
    const [held, started, overdue, lost] = [conn(), conn(), conn(), conn()];
    const revoked = conn('acme', '2026-11-20T00:00:00.000Z');
    const answers = new Map<string, string>([[held.id, 'held'], [started.id, 'started'], [overdue.id, 'overdue']]);
    const asked: string[] = [];
    const ns = {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        ensure: async (ref: { id: string }) => {
          asked.push(name);
          const a = answers.get(ref.id);
          if (!a) throw new Error('unreachable');
          return a;
        },
      }),
    } as unknown as DurableObjectNamespace;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { check, sweepInPass } = await checkConnectionSweeps(ns, [held, started, overdue, lost, revoked]);
    warn.mockRestore();
    expect(check).toEqual({ held: 1, started: 1, overdue: 1, fallback: 1 });
    expect(sweepInPass).toEqual([lost]);
    // A revoked connection's object is not woken: it is terminal, and its object clears itself.
    expect(asked).not.toContain(`connection:${revoked.id}`);
  });

  it('checks one pilot alarm and includes it in the pass only if its check fails', async () => {
    const [pilot, other] = [conn(), conn()];
    const ensure = vi.fn(async (_ref: unknown) => 'held');
    const ns = { idFromName: (name: string) => name, get: () => ({ ensure }) } as unknown as DurableObjectNamespace;
    const owner = { connectionId: pilot.id };
    const first = await checkConnectionSweeps(ns, [pilot, other], owner);
    expect(ensure).toHaveBeenCalledExactlyOnceWith(refOf(pilot));
    expect(first).toEqual({ check: { held: 1, started: 0, overdue: 0, fallback: 0 }, sweepInPass: [other] });
    ensure.mockRejectedValueOnce(new Error('unreachable'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const failed = await checkConnectionSweeps(ns, [pilot, other], owner);
      expect(failed).toEqual({ check: { held: 0, started: 0, overdue: 0, fallback: 1 }, sweepInPass: [other, pilot] });
    } finally {
      warn.mockRestore();
    }
  });
});

describe("one run of a connection's own sweep", () => {
  function hostWith(rows: Connection[]) {
    const filters: unknown[] = [];
    const ledger: SweepRunInput[] = [];
    const summary: string[] = [];
    const host = {
      admin: {
        listConnections: async (_a: unknown, f: unknown) => (filters.push(f), rows),
        listSweepRuns: async () => [],
        listScopes: async () => [],
        summarizeAccess: async () => void summary.push('open'),
        flushAccessSummary: async () => (summary.push('flush'), null),
      },
    } as unknown as ScopeHost;
    return { host, filters, ledger, summary };
  }

  it('sweeps its one connection with the pass options, and is gone once the connection is revoked', async () => {
    const c = conn('hourly');
    const w = hostWith([c]);
    const swept: string[] = [];
    let settled = 0;
    const deps = {
      host: w.host,
      actor: ACTOR,
      settle: async () => void (settled += 1),
      options: {
        actor: ACTOR,
        fetch: (() => Promise.reject(new Error('unused'))) as never,
        sweepers: { hourly: async (_h: unknown, id: string) => void swept.push(id) },
        sweepEveryMinutes: { hourly: 60 },
        recordSweepRun: async (e: SweepRunInput) => void w.ledger.push(e),
      },
    };
    expect(await sweepOwnConnection(deps, refOf(c))).toEqual({ intervalMs: 60 * 60_000 });
    expect(swept).toEqual([c.id]);
    expect(w.ledger).toEqual([expect.objectContaining({ kind: 'connector', unit: c.id, outcome: 'ok' })]);
    expect(w.filters).toEqual([{ tenantId: T, vertical: 'crm', provider: 'hourly', includeRevoked: true }]);
    expect(settled).toBe(1);
    expect(w.summary).toEqual(['open', 'flush']);

    const revoked = { ...c, revokedAt: '2026-11-20T00:00:00.000Z' } as Connection;
    expect(await sweepOwnConnection({ ...deps, host: hostWith([revoked]).host }, refOf(c))).toEqual({ gone: true });
    expect(await sweepOwnConnection({ ...deps, host: hostWith([]).host }, refOf(c))).toEqual({ gone: true });
    expect(swept).toHaveLength(1);
  });
  it("#4315: cleans up the connection's expired uploads after its sweep, and a failed clean-up does not fail the run", async () => {
    const c = conn('hourly');
    const order: string[] = [];
    const deps = {
      host: hostWith([c]).host,
      actor: ACTOR,
      settle: async () => void order.push('settle'),
      options: {
        actor: ACTOR,
        fetch: (() => Promise.reject(new Error('unused'))) as never,
        sweepers: { hourly: async () => void order.push('sweep') },
        sweepEveryMinutes: { hourly: 60 },
        recordSweepRun: async () => undefined,
      },
    };
    await sweepOwnConnection({ ...deps, cleanUpUploads: async (x: Connection) => void order.push(`clean ${x.id}`) }, refOf(c));
    expect(order).toEqual(['sweep', 'settle', `clean ${c.id}`]);
    const failing = { ...deps, cleanUpUploads: async () => Promise.reject(new Error('the provider is down')) };
    expect(await sweepOwnConnection(failing, refOf(c))).toEqual({ intervalMs: 60 * 60_000 });
  });
});

describe("the pilot's receipts in the tenant due index's evidence (#3376)", () => {
  it('keeps a selected connection\'s outcomes under the path that ran them, and the pass\'s wake counts, apart from the reserve', async () => {
    const [pilot, other] = [conn(), conn()];
    const owner = { connectionId: pilot.id };
    const at = Date.parse('2026-01-07T10:00:00.000Z');
    const run = (c: Connection, outcome: SweepRunInput['outcome'], kind: SweepRunInput['kind'] = 'connector') =>
      ({ kind, connectionId: c.id, outcome, tenantId: T });
    // Nothing while the pass owns every sweep, for a connection the switch leaves with the pass, or for another kind of row.
    expect(connectorSweepReceiptOf('pass', run(pilot, 'ok'), 'pass', at)).toBeUndefined();
    expect(connectorSweepReceiptOf(owner, run(other, 'ok'), 'pass', at)).toBeUndefined();
    expect(connectorSweepReceiptOf(owner, run(pilot, 'ok', 'schedule'), 'alarm', at)).toBeUndefined();

    const entries = [
      connectorSweepReceiptOf(owner, run(pilot, 'ok'), 'alarm', at)!,
      connectorSweepReceiptOf(owner, run(pilot, 'failed'), 'alarm', at + 1)!,
      // The pass sweeping a selected connection is its fallback.
      connectorSweepReceiptOf('connection', run(pilot, 'ok'), 'pass', at + 2)!,
      connectorWakeEvidenceOf({ held: 1, started: 0, overdue: 0, fallback: 0 }, at + 3),
      connectorWakeEvidenceOf({ held: 0, started: 0, overdue: 0, fallback: 1 }, at + 4),
    ];
    const ns = Reflect.get(env, 'TENANT_DUE_INDEX') as DurableObjectNamespace;
    const index = ns.get(ns.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo;
    for (const e of entries) await index.record(e);

    const read = await index.evidence({ since: '2026-01-07' });
    expect(read.totals).toEqual({
      'connector-alarm': { ok: 1, failed: 1 },
      'connector-pass': { ok: 1 },
      'connector-wake': { checks: 2, held: 1, fallback: 1 },
    });
    expect(Object.values(read.reserve).every((n) => n === 0)).toBe(true);
    expect(read.named).toEqual([
      expect.objectContaining({ source: 'connector-alarm', tenantId: T, verdict: 'failed', times: 2, firstAt: at, lastAt: at + 1 }),
      expect.objectContaining({ source: 'connector-pass', tenantId: T, verdict: 'ok', times: 1 }),
    ]);
  });
});

describe("the pass's read of the due index instead of the walk (#3376)", () => {
  it('walks unless CONNECTOR_SWEEP_CHECK says otherwise, and under `index` only in the first quarter of an hour', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect([undefined, 'walk', ' compare ', 'index', 'indexes'].map(connectorSweepCheckOf)).toEqual(['walk', 'walk', 'compare', 'index', 'walk']);
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
    const at = (hhmm: string) => Date.parse(`2026-12-05T${hhmm}:00.000Z`);
    expect(walksConnectionsThisPass('compare', at('10:30'))).toBe(true);
    expect(walksConnectionsThisPass('index', at('10:00'))).toBe(true);
    expect(walksConnectionsThisPass('index', at('10:15'))).toBe(false);
    // A failed read of the index brings the walk back: it is then the pass's only check.
    expect(walksConnectionsThisPass('index', at('10:15'), { readFailed: 0 })).toBe(false);
    expect(walksConnectionsThisPass('index', at('10:15'), { readFailed: 1 })).toBe(true);
    // A pass whose time is unknown walks.
    expect(walksConnectionsThisPass('index', undefined)).toBe(true);
  });

  it('ensures every connection the index calls overdue, page by page, and counts what it could not reach or read', async () => {
    const [a, b, lost] = [conn(), conn(), conn()];
    const entry = (c: Connection) => ({ ...refOf(c), nextAt: 0, lagMs: 2 * 60 * 60_000 });
    const answers = new Map<string, string>([[a.id, 'overdue'], [b.id, 'held']]);
    const ensured: unknown[] = [];
    const ns = {
      idFromName: (name: string) => name,
      get: () => ({
        ensure: async (ref: { id: string }) => {
          ensured.push(ref);
          const answer = answers.get(ref.id);
          if (!answer) throw new Error('unreachable');
          return answer;
        },
      }),
    } as unknown as DurableObjectNamespace;
    const pages = [{ connections: [entry(a)], next: 'p2' }, { connections: [entry(b), entry(lost)], next: null }];
    const asked: (string | undefined)[] = [];
    const index = { overdueConnections: async (q: { after?: string }) => (asked.push(q.after), pages[asked.length - 1]!) };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await checkOverdueConnectionSweeps(index, ns, 0)).toEqual({ selected: 3, held: 1, started: 0, overdue: 1, failed: 1, truncated: 0, readFailed: 0 });
      expect(asked).toEqual([undefined, 'p2']);
      expect(ensured).toEqual([refOf(a), refOf(b), refOf(lost)]);

      // Past the pages one pass reads, the rest wait for the next; a read that fails leaves the walk to check.
      const endless = { overdueConnections: async () => ({ connections: [], next: 'more' }) };
      expect((await checkOverdueConnectionSweeps(endless, ns, 0)).truncated).toBe(1);
      let reads = 0;
      const counting = { overdueConnections: async () => ((reads += 1), { connections: [], next: 'more' }) };
      await checkOverdueConnectionSweeps(counting, ns, 0);
      expect(reads).toBe(CONNECTOR_INDEX_PAGES);
      const broken = { overdueConnections: async () => Promise.reject(new Error('index down')) };
      expect((await checkOverdueConnectionSweeps(broken, ns, 0)).readFailed).toBe(1);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });
});
