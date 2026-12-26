import { PUBLIC_READ_MAX_BYTES_CEILING } from '@substrat-run/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { type Env } from '../src/worker.js';
import { PublicReadBudget, type BudgetDay } from '../src/public-read-budget.js';
import { admitPassRead, PASS_READ_NO_APP, settlePassRead } from '../src/pass-public-reads.js';

/**
 * D-86, owner decision 2026-12-09 (option b): a container pass's public reads are admitted and settled
 * against the egress worker's `PublicReadBudget` through the `PassPublicReads` entrypoint, whose app
 * the uploader writes into the binding's props. These reach the entrypoint's functions with the props
 * as the runtime would hand them (`ctx.props`).
 */

const TENANT = `01J${'0'.repeat(22)}A`;
const SCOPE = `01J${'0'.repeat(22)}B`;
const claim = { tenantId: TENANT, scopeId: SCOPE };

/** A budget namespace over the real `PublicReadBudget`, one in-memory object per name. */
function budgets() {
  const days = new Map<string, BudgetDay>();
  const objects = new Map<string, PublicReadBudget>();
  const ns = {
    idFromName: (name: string) => name,
    get: (name: string) => {
      let o = objects.get(name);
      if (!o) {
        const storage = {
          get: async (k: string) => days.get(`${name}:${k}`),
          put: async (k: string | Record<string, unknown>, v?: unknown) => {
            for (const [key, value] of typeof k === 'string' ? [[k, v] as const] : Object.entries(k)) days.set(`${name}:${key}`, value as BudgetDay);
          },
          delete: async (k: string) => days.delete(`${name}:${k}`),
          deleteAll: async () => {
            for (const key of [...days.keys()]) if (key.startsWith(`${name}:`)) days.delete(key);
          },
        };
        o = new PublicReadBudget({ storage } as unknown as DurableObjectState);
        objects.set(name, o);
      }
      const obj = o;
      return { fetch: (url: string, init: RequestInit) => obj.fetch(new Request(url, init)) };
    },
  };
  return { ns: ns as unknown as DurableObjectNamespace, day: (name: string) => days.get(`${name}:day`), names: () => [...objects.keys()] };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a container pass's public reads, through the egress worker's entrypoint (D-86)", () => {
  it("reserve no more than the platform's ceiling, whatever maximum a hop names", async () => {
    const b = budgets();
    const hop = await admitPassRead({ PUBLIC_READ_BUDGET: b.ns }, { app: 'feeds' }, claim, { maxBytes: Number.MAX_SAFE_INTEGER });
    expect(hop).toMatchObject({ ok: true, reserved: PUBLIC_READ_MAX_BYTES_CEILING });
  });

  it("are charged to the same (tenant, app) budget as the app's worker, hop by hop, and refused past it with when it opens", async () => {
    const b = budgets();
    const env = { PUBLIC_READ_BUDGET: b.ns, PUBLIC_READ_DAILY_REQUESTS: '3' };
    const props = { app: 'feeds' };

    // A hop admitted reserves its maximum; settling gives back what it did not carry.
    const hop = await admitPassRead(env, props, claim, { maxBytes: 64 });
    expect(hop).toMatchObject({ ok: true, reserved: 64 });
    expect(b.day(`${TENANT}/feeds`)).toMatchObject({ requests: 1, bytes: 64 });
    if (!hop.ok) throw new Error('admitted');
    expect(await settlePassRead(env, props, claim, { day: hop.day, hold: hop.hold, bytes: 10 })).toBe(true);
    expect(b.day(`${TENANT}/feeds`)).toMatchObject({ requests: 1, bytes: 10 });

    // The worker's read of the same tenant and app lands in the same object.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('0123')));
    const waits: Promise<unknown>[] = [];
    const read = await worker.fetch(
      new Request('https://feeds.publisher.example/rss'),
      {
        ...env,
        PUBLIC_READ: 'on',
        PLATFORM_BASE_DOMAINS: 'substrat.run',
        ROUTER: { fetch: vi.fn() } as unknown as Fetcher,
        OUTBOUND_POLICY: { slug: 'feeds', tenant: TENANT, hosts: [], publicRead: { maxBytes: 16 } },
      } as Env,
      { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as unknown as ExecutionContext,
    );
    await read.text();
    await Promise.all(waits);
    expect(b.day(`${TENANT}/feeds`)).toMatchObject({ requests: 2, bytes: 14 });

    expect(await admitPassRead(env, props, claim, { maxBytes: 64 })).toMatchObject({ ok: true });
    const spent = await admitPassRead(env, props, claim, { maxBytes: 64 });
    expect(spent).toMatchObject({ ok: false, status: 429, detail: expect.stringMatching(/3 of 3 reads.*00:00 UTC/) });
    expect(!spent.ok && spent.retryAfter).toBeGreaterThan(0);
    expect(b.names()).toEqual([`${TENANT}/feeds`]);
  });

  it("cannot charge another app's budget: the app is the binding's props, and an argument naming one is refused", async () => {
    const b = budgets();
    const env = { PUBLIC_READ_BUDGET: b.ns };

    // A claim that names an app is not read past: it is refused, and nothing is counted.
    expect(await admitPassRead(env, { app: 'feeds' }, { ...claim, app: 'billing' }, { maxBytes: 8 })).toMatchObject({ ok: false, status: 400 });
    expect(await settlePassRead(env, { app: 'feeds' }, { ...claim, app: 'billing' }, { day: '2026-12-09', hold: 'h', bytes: 0 })).toBe(false);
    // A binding with no props an upload wrote counts against nobody, and sends nothing; each says so in one line.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const props of [undefined, {}, { app: 'feeds', tenant: TENANT }, { app: 'Not A Slug' }]) {
      expect(await admitPassRead(env, props, claim, { maxBytes: 8 })).toMatchObject({ ok: false, status: 503 });
    }
    expect(b.names()).toEqual([]);
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual(Array(4).fill({ message: PASS_READ_NO_APP, tenantId: TENANT, scopeId: SCOPE }));
    warn.mockRestore();

    expect(await admitPassRead(env, { app: 'feeds' }, claim, { maxBytes: 8 })).toMatchObject({ ok: true });
    expect(b.names()).toEqual([`${TENANT}/feeds`]);
  });

  it('gives back only what an admit reserved, once: a settle naming no hold it handed out, or one already settled, changes nothing', async () => {
    const b = budgets();
    const env = { PUBLIC_READ_BUDGET: b.ns };
    const props = { app: 'feeds' };
    const hop = await admitPassRead(env, props, claim, { maxBytes: 64 });
    if (!hop.ok) throw new Error('admitted');
    const held = { requests: 1, bytes: 64 };
    expect(b.day(`${TENANT}/feeds`)).toMatchObject(held);

    // The app's own code shares the binding: a settle it makes up gives nothing back.
    await settlePassRead(env, props, claim, { day: hop.day, hold: 'made-up', bytes: 0 });
    expect(b.day(`${TENANT}/feeds`)).toMatchObject(held);

    await settlePassRead(env, props, claim, { day: hop.day, hold: hop.hold, bytes: 4 });
    expect(b.day(`${TENANT}/feeds`)).toMatchObject({ requests: 1, bytes: 4 });
    // The hold is gone once settled: settling it again gives back nothing more.
    await settlePassRead(env, props, claim, { day: hop.day, hold: hop.hold, bytes: 0 });
    expect(b.day(`${TENANT}/feeds`)).toMatchObject({ requests: 1, bytes: 4 });
  });

  it('refuses with a 503, counting nothing, where the egress worker has no budget bound, whatever PUBLIC_READ says', async () => {
    for (const PUBLIC_READ of [undefined, 'on']) {
      expect(await admitPassRead({ PUBLIC_READ } as never, { app: 'feeds' }, claim, { maxBytes: 8 })).toMatchObject({
        ok: false,
        status: 503,
        detail: expect.stringMatching(/no PUBLIC_READ_BUDGET binding/),
      });
    }
  });
});
