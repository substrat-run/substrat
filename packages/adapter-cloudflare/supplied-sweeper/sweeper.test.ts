/**
 * The platform-supplied scope sweeper runs a vertical's schedules (#1902) — in workerd, on a
 * fixture vertical that wires none, uploaded the way the control plane uploads it.
 *
 * What it holds, each through the deployed worker the way the platform drives it:
 *
 *   - the worker the vertical wrote exports no sweeper, and the upload gave it one: the
 *     `SWEEPER` binding, and the var that hands its roster to `mountPlatformSurface`;
 *   - `/internal/provision` puts the scope on that sweeper's roster — no hook of the vertical's;
 *   - a pass runs the due schedule on the scope, through the host the vertical registered, and
 *     counts the platform requests it enqueued, kicks one platform drain, and logs nothing
 *     for a routine pass (#2431);
 *   - `/internal/delete-scope` takes the scope off the roster.
 */
import { SELF, env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { principalId, schedulePulseDue, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { SCOPE_SWEEPER_NAME, type ScopeSweepOutcome, type ScopeSweepReport } from '../src/scope-sweeper-do.js';
import * as vertical from './fixture/worker.js';
import { MODULES } from './fixture/perms.js';

interface SweeperStub {
  sweepNow(): Promise<ScopeSweepOutcome>;
}
interface TestEnv {
  SCOPE: DurableObjectNamespace;
  SWEEPER: DurableObjectNamespace;
  SUBSTRAT_SCOPE_SWEEPER?: string;
  PLATFORM_SECRET?: string;
  CONTROL_PLANE_URL?: string;
}
const e = env as unknown as TestEnv;

const t = tenantId.parse(ulid());
const owner = principalId.parse(ulid());

const sweeper = () => e.SWEEPER.get(e.SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as DurableObjectStub & SweeperStub;
const roster = () =>
  runInDurableObject(sweeper() as DurableObjectStub, async (_i, state) =>
    [...(await state.storage.list({ prefix: 'scope:' })).keys()].map((k) => k.slice('scope:'.length)),
  );
const platform = (path: string, body: unknown) =>
  SELF.fetch(`https://fixture.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-platform': e.PLATFORM_SECRET! },
    body: JSON.stringify(body),
  });
const ticksOn = async (s: ScopeId): Promise<number> => {
  const host = new CloudflareScopeHost({ scope: e.SCOPE });
  for (const m of MODULES) host.registerModule(m);
  return (await (await host.getScope(owner, t, s)).invoke('fixture/count')) as number;
};
const asReport = (o: ScopeSweepOutcome): ScopeSweepReport => {
  if ('error' in o) throw new Error(o.error);
  return o;
};
/** The supplied sweeper's own log lines, parsed, from a `console.log` spy's calls. */
const sweepLines = (calls: unknown[][]): unknown[] =>
  calls
    .map(([line]) => (typeof line === 'string' && line.includes('"scope-sweep"') ? JSON.parse(line) : null))
    .filter((line) => line !== null);

describe('the platform-supplied sweeper runs a vertical that wires none (#1902)', () => {
  const s = scopeId.parse(ulid());

  it('the vertical exports no sweeper; the upload binds the platform’s and names it', () => {
    expect(Object.keys(vertical)).not.toContain('SweeperDO');
    expect(e.SUBSTRAT_SCOPE_SWEEPER).toBe('SWEEPER');
    expect(e.SWEEPER).toBeDefined();
  });

  it('provision puts the scope on the supplied sweeper’s roster, and a pass fires its due schedule', async () => {
    const res = await platform('/internal/provision', { tenantId: t, scopeId: s, owner });
    expect(res.status, await res.clone().text()).toBe(201);
    expect(await roster()).toEqual([s]);
    expect(await ticksOn(s)).toBe(0);
    const logged = vi.spyOn(console, 'log');
    try {
      const { report, next, calls } = await runInDurableObject(sweeper(), async (instance) => {
        const calls: { url: string; method: string; credential: string | null; body: unknown }[] = [];
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async (input, init) => {
          const request = new Request(input, init);
          calls.push({
            url: request.url,
            method: request.method,
            credential: request.headers.get('x-substrat-platform'),
            body: await request.json(),
          });
          return new Response(null, { status: 202 });
        };
        try {
          const report = asReport(await (instance as unknown as SweeperStub).sweepNow());
          // The second pass finds the scope idle. In the first minutes of every ten it reports the script's
          // pulse, into this scope (the only carrier) and kicks its drain: a second kick, once a window.
          // Whether it does depends on the clock the pass reads, so the test says which window it ran in. Neither
          // the clock nor the switch can be set from here: the sweeper runs as the platform entry ships it
          // (`scriptPulse: () => true`) and reads the runner's own time, so each run proves the half it is in;
          // `test/sweep-net.test.ts` owns the pulse itself, with its clock and switch both set.
          const inWindow = schedulePulseDue(Date.now());
          const next = asReport(await (instance as unknown as SweeperStub).sweepNow());
          await vi.waitFor(() => expect(calls).toHaveLength(inWindow ? 2 : 1));
          return { report, next, calls: calls.slice(0, 1) };
        } finally {
          globalThis.fetch = originalFetch;
        }
      });
      expect(report.errors).toEqual([]);
      expect(report.schedules.fired).toBeGreaterThan(0);
      expect(await ticksOn(s)).toBe(2);
      expect(report.schedules.platformRequests).toBe(2);
      expect(calls).toEqual([{
        url: `${e.CONTROL_PLANE_URL}/internal/drain-scope`,
        method: 'POST',
        credential: e.PLATFORM_SECRET,
        body: { tenantId: t, scopeId: s, platformRequests: true, exports: false },
      }]);
      expect(sweepLines(logged.mock.calls)).toEqual([]);

      // Not due again for an hour: the next pass leaves it alone, enqueues nothing and logs nothing.
      logged.mockClear();
      expect(await ticksOn(s)).toBe(2);
      expect(next.schedules.platformRequests).toBeUndefined();
      expect(sweepLines(logged.mock.calls)).toEqual([]);
    } finally {
      logged.mockRestore();
    }
  });

  it('a failed drain kick leaves the scheduled pass successful', async () => {
    const failingScope = scopeId.parse(ulid());
    const provision = await platform('/internal/provision', { tenantId: t, scopeId: failingScope, owner });
    expect(provision.status, await provision.clone().text()).toBe(201);
    try {
      const { report, attempts } = await runInDurableObject(sweeper(), async (instance, state) => {
        let attempts = 0;
        const pending: Promise<unknown>[] = [];
        const waitUntil = vi.spyOn(state, 'waitUntil').mockImplementation((promise) => {
          pending.push(promise);
        });
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async () => {
          attempts += 1;
          throw new Error('kick unavailable');
        };
        try {
          const report = asReport(await (instance as unknown as SweeperStub).sweepNow());
          await expect(Promise.all(pending)).resolves.toEqual([undefined]);
          return { report, attempts };
        } finally {
          globalThis.fetch = originalFetch;
          waitUntil.mockRestore();
        }
      });
      expect(report.errors).toEqual([]);
      expect(report.schedules.platformRequests).toBe(2);
      expect(attempts).toBe(1);
      expect(await ticksOn(failingScope)).toBe(2);
    } finally {
      const deleted = await platform('/internal/delete-scope', { tenantId: t, scopeId: failingScope });
      expect(deleted.status, await deleted.clone().text()).toBe(200);
    }
  });

  it.each(['CONTROL_PLANE_URL', 'PLATFORM_SECRET'] as const)(
    'a scheduled write with no %s succeeds without a drain fetch',
    async (missing) => {
      const writeScope = scopeId.parse(ulid());
      const provision = await platform('/internal/provision', { tenantId: t, scopeId: writeScope, owner });
      expect(provision.status, await provision.clone().text()).toBe(201);
      try {
        const { report, fetches, drainUrls } = await runInDurableObject(sweeper(), async (instance, state) => {
          const active = instance as unknown as { env: TestEnv };
          const originalEnv = active.env;
          active.env = Object.create(originalEnv, { [missing]: { value: undefined } }) as TestEnv;
          expect(active.env[missing]).toBeUndefined();
          expect(active.env[missing === 'CONTROL_PLANE_URL' ? 'PLATFORM_SECRET' : 'CONTROL_PLANE_URL']).toBeDefined();
          const pending: Promise<unknown>[] = [];
          const waitUntil = vi.spyOn(state, 'waitUntil').mockImplementation((promise) => {
            pending.push(promise);
          });
          const originalFetch = globalThis.fetch;
          const urlGlobal = globalThis as unknown as { URL: typeof URL };
          const OriginalURL = URL;
          let fetches = 0;
          let drainUrls = 0;
          urlGlobal.URL = class extends OriginalURL {
            constructor(input: string | URL, base?: string | URL) {
              if (input === '/internal/drain-scope') drainUrls += 1;
              super(input, base);
            }
          };
          globalThis.fetch = async () => {
            fetches += 1;
            return new Response(null, { status: 202 });
          };
          try {
            const report = asReport(await (instance as unknown as SweeperStub).sweepNow());
            expect(pending).toHaveLength(1);
            await Promise.all(pending);
            return { report, fetches, drainUrls };
          } finally {
            globalThis.fetch = originalFetch;
            urlGlobal.URL = OriginalURL;
            waitUntil.mockRestore();
            active.env = originalEnv;
          }
        });
        expect(report.errors).toEqual([]);
        expect(report.schedules.platformRequests).toBe(2);
        expect(fetches).toBe(0);
        expect(drainUrls).toBe(0);
        expect(await ticksOn(writeScope)).toBe(2);
      } finally {
        const deleted = await platform('/internal/delete-scope', { tenantId: t, scopeId: writeScope });
        expect(deleted.status, await deleted.clone().text()).toBe(200);
      }
    },
  );

  it('delete-scope takes the scope off the roster', async () => {
    const res = await platform('/internal/delete-scope', { tenantId: t, scopeId: s });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await roster()).toEqual([]);
  });
});
