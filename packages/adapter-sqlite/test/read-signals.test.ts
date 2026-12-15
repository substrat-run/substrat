/**
 * The signal socket on the node host (#4591): the shared suite, over a host with `readSignals` on and
 * one without. The node host hands back the socket for the runtime to attach (`AcceptedReadSignals`);
 * here the page's end is a pair of callbacks, each delivery a turn later, as a socket's would be.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { moduleManifest } from '@substrat-run/contracts';
import type Database from 'better-sqlite3';
import { LIVE_MODE_HEADER, permissionKey, platformActorId, principalId, scopeId as scopeIdOf, tenantId as tenantIdOf } from '@substrat-run/contracts';
import { assertAllowed, isAcceptedReadSignals, ulid, type ModuleRegistration, type OperationHandler, type ReadSignalSession, type ScopeStub } from '@substrat-run/kernel';
import { READ_SIGNALS_SUITE_LIMITS, readSignalsContractSuite, testOperations } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

/** What the suite reaches inside a scope: its runtime as the host keeps it. */
interface Inside {
  db: Database.Database;
  signals?: { session: ReadSignalSession; raw: Database.Database };
}

const upgrade = { headers: new Headers({ upgrade: 'websocket' }) };
const later = (fn: () => void) => setTimeout(fn, 0);

readSignalsContractSuite('adapter-sqlite', async () => {
  const dirs = [mkdtempSync(join(tmpdir(), 'substrat-signals-')), mkdtempSync(join(tmpdir(), 'substrat-signals-off-'))];
  const on = new SqliteScopeHost({ dir: dirs[0]!, readSignals: true, readSignalLimits: READ_SIGNALS_SUITE_LIMITS });
  const off = new SqliteScopeHost({ dir: dirs[1]! });
  return {
    on,
    // A scope's checks read its own tables and the directory, and this host watches both.
    local: on,
    off,
    grantsOutside: false,
    open: async (stub, table, listener) => {
      const accepted = await stub.watchReads!(upgrade, table);
      if (!isAcceptedReadSignals(accepted)) {
        const refused = accepted as Response;
        return { status: refused.status, mode: refused.headers.get(LIVE_MODE_HEADER) };
      }
      const channel = accepted.attach({
        send: (text) => later(() => listener.message(text)),
        close: (code) => later(() => listener.close(code)),
      });
      return {
        send: (text) => later(() => channel.message(text)),
        close: () => channel.closed(),
      };
    },
    inside: async (host, scopeId, fn) => {
      const rt = (host as unknown as { scopesById: Map<string, Inside> }).scopesById.get(scopeId);
      if (!rt?.signals) throw new Error(`no scope ${scopeId} with signals on this host`);
      const { signals } = rt;
      fn({
        signals: signals.session,
        write: (sql) => void rt.db.exec(sql),
        writeBehindNotes: (sql) => void signals.raw.exec(sql),
      });
    },
    cleanup: async () => {
      await on.close();
      await off.close();
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    },
  };
});

/** Runs parked by the gated reads, each released by the test; none park once `parking` is spent. */
const parked: (() => void)[] = [];
let parking = 0;
const park = async () => {
  if (parking === 0) return;
  parking--;
  await new Promise<void>((release) => parked.push(release));
};
const GATED_USE = permissionKey.parse('gated:use');
type Ctx = Parameters<OperationHandler<never, unknown>>[0];
const handler = (fn: (ctx: Ctx) => Promise<unknown>) => fn as unknown as OperationHandler<never, unknown>;
const gatedMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@test/gated',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'gated:use', description: 'read the gated fixture' }],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'gated',
  }),
  migrations: [],
  ...testOperations({
    // Checks, then waits: its grant reads are made before another run starts.
    'gated/early': handler(async (ctx) => {
      const { allowed } = await ctx.check(GATED_USE);
      await park();
      return { allowed };
    }),
    // Waits, then checks: its grant reads are made after another run has come and gone.
    'gated/late': handler(async (ctx) => {
      await park();
      const { allowed } = await ctx.check(GATED_USE);
      return { allowed };
    }),
  }),
};

describe('the node host records each scope\'s directory reads into its own run (#4591)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-signals-two-'));
  const host = new SqliteScopeHost({ dir, readSignals: true, readSignalLimits: READ_SIGNALS_SUITE_LIMITS });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const tokenOf = (answer: unknown) => (answer as { token: string }).token;
  const TABLE = { 'gated/early': { paged: false, takesInput: false }, 'gated/late': { paged: false, takesInput: false } };

  /** A page on `stub` watching `read` with the answer `have`, collecting what it is told is stale. */
  async function watching(stub: ScopeStub, read: Record<string, unknown>, have: string) {
    const stale: string[][] = [];
    const accepted = await stub.watchReads!(upgrade, TABLE);
    if (!isAcceptedReadSignals(accepted)) throw new Error('refused');
    const channel = accepted.attach({
      send: (text) => later(() => {
        const frame = JSON.parse(text) as { stale?: string[] };
        if (frame.stale) stale.push(frame.stale);
      }),
      close: () => undefined,
    });
    later(() => channel.message(JSON.stringify({ v: 1, watch: [{ ...read, have }] })));
    const told = async () => {
      for (const until = Date.now() + 1_000; Date.now() < until && stale.length === 0; ) await sleep(5);
      return stale.splice(0);
    };
    return { told, close: () => channel.closed() };
  }
  const parkedAt = async (n: number) => {
    for (const until = Date.now() + 1_000; parked.length < n && Date.now() < until; ) await sleep(5);
    expect(parked).toHaveLength(n);
  };

  // Each scope's actor runs one thing at a time, but two scopes' watched runs interleave across an
  // await. Here the second scope's run starts while the first's is parked, and makes its grant read
  // after the first has ended: that read is its own, so a tenant-wide role given to the person tells
  // the second page too.
  it('tells a page when a tenant-wide role is given, though another scope\'s run came and went around its check', async () => {
    const staff = platformActorId.parse(ulid());
    const dave = principalId.parse(ulid());
    const t = tenantIdOf.parse(ulid());
    host.registerModule(gatedMod);
    await host.admin.createTenant(staff, { id: t, slug: `gated-${t.slice(-6).toLowerCase()}`, name: 'Gated' });
    await host.admin.grantEntitlement(staff, t, 'gated');
    await host.admin.defineRole(staff, t, { key: 'reader', permissions: [GATED_USE], source: 'vertical' });
    const stubs: ScopeStub[] = [];
    for (let i = 0; i < 2; i++) {
      const s = scopeIdOf.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'gated-vertical' });
      await host.admin.activateScope(staff, t, s);
      stubs.push(await host.getScope(dave, t, s));
    }
    const reads = [{ id: 'gated', operation: 'gated/early' }, { id: 'gated', operation: 'gated/late' }];
    const given: unknown[] = [];
    for (const [i, stub] of stubs.entries()) given.push((await stub.readTogether!([reads[i]!]))[0]);

    // A watch runs its read in the scope's pass: the first scope's run parks after its check, the
    // second's before it. The first is let go, then the second.
    parking = 2;
    const pages = [await watching(stubs[0]!, reads[0]!, tokenOf(given[0]))];
    await parkedAt(1);
    pages.push(await watching(stubs[1]!, reads[1]!, tokenOf(given[1])));
    await parkedAt(2);
    parked.shift()!();
    await sleep(20);
    parked.shift()!();
    await sleep(50);

    await host.admin.assignRole(staff, { principalId: dave, roleKey: 'reader', node: { tenantId: t, scopeId: null } });
    expect(await pages[1]!.told()).toEqual([['gated']]);
    for (const p of pages) p.close();
  });
});
