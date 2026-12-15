/**
 * Track B (#3466): Todo's entry with both supervised opt-ins, `substrat.entry.scopes` and
 * `substrat.entry.broker`, in local workerd with `substrat serve`'s bindings
 * (`vitest.supervised-broker.config.ts`). The broker's facet is the actual packaged broker, in the
 * var `serve` passes it in. The scope-only mode, which binds no broker, is `test/workerd/`'s, unchanged; the
 * modes' configs are `packages/cli/test/serve-broker-optin.test.ts`'s.
 *
 * What it holds: a write in a supervised scope commits its events, the scope hands them off through
 * its supervisor to the supervised broker of its (tenant, app), and that broker, running the packaged
 * module, delivers each to every receiver it is owed: the recorder, the live receiver (a no-op for an
 * event) and the lake receiver, which asks the control plane only the broker's supervisor can reach.
 * Nothing becomes a dead letter, and nothing else leaves the script.
 *
 * The scope supervisor runs on serve's own vars: the platform credential serve binds for its local
 * internal routes, serve's local-serve marker, and no control plane, which the suite asks the
 * supervisor itself. Its scope is the dev node serve provisions, where the marker is evidence of a
 * standalone script.
 *
 * The one scope is the dev node, as serve's: storage carries across `it`s in this pool, so keep one.
 */
import { env, SELF } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DEV_NODE_SCOPE_ID,
  DEV_NODE_TENANT_ID,
  principalId,
  scopeId,
  tenantId,
  type PrincipalId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts/wire-headers';
import { brokerName, ulid, type BrokerCountDay, type HandoffMarks } from '@substrat-run/kernel';
import { BROKER_FACET_KEY, CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { MODULES, permissions } from '../../src/provision.js';

interface SupervisedBrokerEnv {
  SCOPE: DurableObjectNamespace;
  SUBSTRAT_DELIVERY_BROKER: DurableObjectNamespace;
  PLATFORM_SECRET: string;
  SUBSTRAT_BROKER_FACET: string;
}
interface BrokerStub {
  marks(tenantId: string, scopeId: string): Promise<HandoffMarks>;
  counts(): Promise<BrokerCountDay[]>;
  deadLetters(): Promise<unknown[]>;
}
const e = env as unknown as SupervisedBrokerEnv;
/** The address the test worker gives the broker's supervisor, and only it. */
const CONTROL_PLANE = 'https://control-plane.todo-broker.test';

const host = new CloudflareScopeHost({ scope: e.SCOPE, permissions });
for (const m of MODULES) host.registerModule(m);
const brokerOf = (t: TenantId) =>
  e.SUBSTRAT_DELIVERY_BROKER.get(e.SUBSTRAT_DELIVERY_BROKER.idFromName(brokerName(t, 'todo'))) as unknown as BrokerStub;

/** The dev node, provisioned through the generated app's own surface, as `substrat serve` does. */
async function devNode(): Promise<{ t: TenantId; s: ScopeId; owner: PrincipalId }> {
  const t = tenantId.parse(DEV_NODE_TENANT_ID);
  const s = scopeId.parse(DEV_NODE_SCOPE_ID);
  const owner = principalId.parse(ulid());
  const res = await SELF.fetch('https://todo.test/internal/provision', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-platform': e.PLATFORM_SECRET },
    body: JSON.stringify({ tenantId: t, scopeId: s, owner }),
  });
  expect(res.status).toBe(201);
  return { t, s, owner };
}

/** The scope's newest committed event: its greatest outbox id, through the platform's read-only query. */
async function newestEvent(s: ScopeId): Promise<string> {
  const res = await SELF.fetch('https://todo.test/internal/query', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-platform': e.PLATFORM_SECRET },
    body: JSON.stringify({ scopeId: s, sql: 'SELECT max(id) FROM _substrat_outbox' }),
  });
  expect(res.status).toBe(200);
  const { rows } = (await res.json()) as { rows: unknown[][] };
  expect(rows[0]?.[0]).toEqual(expect.any(String));
  return rows[0]![0] as string;
}

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 1_500): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The day's counts, by receiver and outcome. */
async function counts(t: TenantId): Promise<Record<string, Record<string, number>>> {
  const out: Record<string, Record<string, number>> = {};
  for (const c of await brokerOf(t).counts()) (out[c.receiver] ??= {})[c.outcome] = (out[c.receiver]?.[c.outcome] ?? 0) + c.n;
  return out;
}

/** What the broker's supervisor asked the control plane, with the platform's secret it sent. */
const asks: { secret: string | null; body: { tenantId: string; scopeId: string; lake?: boolean } }[] = [];
/** Every other request anything in the script sent out: the suite expects none. */
const external: string[] = [];

describe('Todo with a supervised broker beside its supervised scopes (#3466)', () => {
  beforeAll(() => {
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== CONTROL_PLANE) {
        external.push(url.href);
        return realFetch(input, init);
      }
      asks.push({ secret: new Headers(init?.headers).get(PLATFORM_SECRET_HEADER), body: JSON.parse(String(init?.body)) as (typeof asks)[number]['body'] });
      // A control plane that does not hold this scope's lake for the broker: the event stays the drain's.
      return Response.json({});
    });
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });

  it("hands a write's events off to the supervised broker, which delivers each from the packaged module", async () => {
    // The whole packaged broker reaches the supervisor through serve's var, and no Text module stands in.
    expect(e.SUBSTRAT_BROKER_FACET.length).toBeGreaterThan(500_000);
    expect(e.SUBSTRAT_BROKER_FACET).toMatch(/\bBrokerFacet\b/);
    expect((globalThis as Record<symbol, unknown>)[Symbol.for(BROKER_FACET_KEY)]).toBeUndefined();
    const { t, s, owner } = await devNode();
    const scope = await host.getScope(owner, t, s, { verifiedEmail: 'ada@example.com' });
    await scope.invoke('todo/join', { displayName: 'Ada' });
    await host.grantSelfShapesLocal(s, owner);
    await scope.invoke('todo/create-list', { name: 'Groceries' });

    // Handed off through the scope's supervisor, to the broker of its (tenant, app): up to the last
    // event the scope committed, which is create-list's, not only the provision's and join's before it.
    const newest = await newestEvent(s);
    expect((await until(() => brokerOf(t).marks(t, s), (m) => (m.event ?? '') >= newest)).event).toBe(newest);
    // Each event the broker received (its intake count, under no receiver) is delivered once to the
    // recorder, the live receiver and the lake, with no other outcome anywhere.
    const delivered = await until(
      () => counts(t),
      (c) => {
        const n = c['']?.received ?? 0;
        return n > 0 && ['shadow', 'live', 'lake'].every((r) => c[r]?.delivered === n);
      },
    );
    const n = delivered['']!.received!;
    expect(delivered).toEqual({ '': { received: n }, shadow: { delivered: n }, live: { delivered: n }, lake: { delivered: n } });
    expect(asks.filter((a) => a.body.tenantId === t)).toEqual(
      Array.from({ length: n }, () => ({
        secret: e.PLATFORM_SECRET,
        body: expect.objectContaining({ tenantId: t, scopeId: s, lake: true }),
      })),
    );
    expect(await brokerOf(t).deadLetters()).toEqual([]);
    expect(external).toEqual([]);
    // The scope's supervisor ran on serve's vars: the local credential and serve's marker, no control
    // plane. The stub address is the broker's alone.
    const supervisor = e.SCOPE.get(e.SCOPE.idFromName(s)) as unknown as { fixtureManagedConfig(): Promise<string[]> };
    expect(await supervisor.fixtureManagedConfig()).toEqual(['PLATFORM_SECRET', 'SUBSTRAT_LOCAL_SERVE']);
  });
});
