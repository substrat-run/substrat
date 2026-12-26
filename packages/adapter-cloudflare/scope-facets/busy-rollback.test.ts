/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6, "A busy scope"), the way back: a rollback's
 * source is the facet, so the calls the route sends it are held at the supervisor's door, with the same
 * hold and bound a move into the facet uses at the object form's, until the route has moved back.
 *
 * Run through the host's own rollback (`rollbackScopeFromFacetLocal`). A person writes through the app's
 * route just before every seal. Decided by order, never by a time: in an attempt that holds nothing the
 * write is awaited, so it has landed when the seal is tried; in one that holds the calls it waits at the
 * door, which the rollback opens once the facet is sealed and the route is back.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { servingScopeStub } from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());

const hostOver = (supervisedScope: DurableObjectNamespace) => {
  const h = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, permissions, supervisedScope });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
/** The supervisor class as another namespace object, so a host over it holds no moved hint yet. */
const freshSupervised = (): DurableObjectNamespace =>
  new Proxy(e.SCOPE, {
    get: (target, name) => {
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
/** The scope's calls as an app routes them, in an isolate that has learned no moved hint for it yet. */
const unhinted = (s: ScopeId) =>
  servingScopeStub<{ invoke(op: string, input: unknown, principal: PrincipalId, t: TenantId, s: ScopeId): Promise<unknown> }>(
    e.OBJECT_SCOPE, s, freshSupervised(),
  );
/** The app that runs both classes, as it routes a person's call: it learns a moved hint on its first call. */
const routed = hostOver(e.SCOPE);
const invoke = async (h: CloudflareScopeHost, t: TenantId, s: ScopeId, op: string, input: unknown) =>
  (await h.getScope(owner, t, s)).invoke(op, input);
const notes = async (t: TenantId, s: ScopeId) => [await invoke(routed, t, s, 'facets/count', {}), await invoke(routed, t, s, 'facets/sum', {})];

/** A scope moved into its facet, with two notes, each touched once, and the route's hint learned. */
async function movedScope() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await invoke(routed, t, s, 'facets/touch', { noteId });
  await routed.moveScopeIntoFacetLocal(s);
  expect(await notes(t, s)).toEqual([2, 2]);
  return { t, s };
}

/**
 * The supervisor class as the rolling-back host reaches it, with a person's write sent through the route
 * just before every seal of the facet (`wipeCarried`), by `write`. `releaseCalls` is reported to
 * `onRelease` first, and dropped when `keepHold`, so only the hold's own bound can let a held write in.
 * `routeBackAfterMs` keeps a seal that held the calls from answering for that long, so the route moves back
 * that much after the seal: past the hold's bound, the held write meets the sealed facet and the record
 * still naming it.
 */
function writtenBeforeEverySeal(write: (n: number) => Promise<unknown>, opts: { onRelease?: () => Promise<void>; keepHold?: boolean; routeBackAfterMs?: number } = {}) {
  const writes: Promise<unknown>[] = [];
  /** When the hold of the attempt sending the write was asked for, or null when it holds nothing. */
  let heldSince: number | null = null;
  const waited: number[] = [];
  /** How long after its hold began a seal that held the calls answered. */
  const sealedAfter: number[] = [];
  const ns = {
    idFromName: (name: string) => e.SCOPE.idFromName(name),
    get: (id: DurableObjectId) => {
      const stub = e.SCOPE.get(id) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      return new Proxy(stub, {
        get: (target, name) => {
          if (typeof name !== 'string' || name === 'then') return undefined;
          if (name === 'holdCalls') {
            return async (...args: unknown[]) => {
              const asked = Date.now();
              const out = (await target.holdCalls!(...args)) as { held: boolean };
              heldSince = out.held ? asked : null;
              return out;
            };
          }
          if (name === 'releaseCalls') {
            return async (...args: unknown[]) => {
              await opts.onRelease?.();
              return opts.keepHold ? { released: false } : target.releaseCalls!(...args);
            };
          }
          if (name === 'wipeCarried') {
            return async (...args: unknown[]) => {
              const since = heldSince;
              heldSince = null;
              const sent = write(writes.length);
              writes.push(since === null ? sent : sent.then(() => void waited.push(Date.now() - since)));
              if (since === null) await sent;
              const sealed = await target.wipeCarried!(...args);
              if (since !== null) sealedAfter.push(Date.now() - since);
              if (since !== null && opts.routeBackAfterMs) await new Promise((resolve) => setTimeout(resolve, opts.routeBackAfterMs));
              return sealed;
            };
          }
          return (...args: unknown[]) => target[name]!(...args);
        },
      });
    },
  } as unknown as DurableObjectNamespace;
  return { ns, writes, waited, sealedAfter };
}

const routes: [string, (t: TenantId, s: ScopeId) => (n: number) => Promise<unknown>][] = [
  // Under the hint the route learned: straight to the supervisor's door.
  ['with a moved hint', (t, s) => (n) => invoke(routed, t, s, 'facets/touch', { noteId: `w${n}` })],
  // With none: the object form answers that the scope moved, and the call is made at the supervisor's door;
  // past the facet's seal, the object form waits for the route back instead and serves it. The one call alone, as the route sends it, since a host's own reads before it would teach it the hint.
  ['with no hint yet', (t, s) => (n) => unhinted(s).invoke('facets/touch', { noteId: `w${n}` }, owner, t, s)],
];

describe('a busy scope rolled back out of its facet (scope-facets.md §6)', () => {
  it.each(routes)('seals once a try holds the calls at the supervisor, moves the route back before it lets them in, and applies the held write once, a write %s', async (_label, writer) => {
    const { t, s } = await movedScope();
    const routeAtRelease: string[] = [];
    const { ns, writes } = writtenBeforeEverySeal(writer(t, s), {
      onRelease: async () => void routeAtRelease.push(await routed.scopeClassLocal(s)),
    });
    const rolled = await hostOver(ns).rollbackScopeFromFacetLocal(s);
    // The first attempt holds nothing, and its write lands first; the second holds the next at the door
    // until the facet is sealed and the route is back, and that write then runs where the scope is served.
    expect(rolled).toMatchObject({ class: 'object', attempt: 2 });
    expect(routeAtRelease).toEqual(['object']);
    await Promise.all(writes);
    expect(writes).toHaveLength(2);
    expect(await notes(t, s)).toEqual([4, 4]);
  });

  it.each(routes)('holds a write %s until the bound or the route back, when the rollback never releases it', async (label, writer) => {
    const { t, s } = await movedScope();
    const holdMs = 200;
    const { ns, writes, waited, sealedAfter } = writtenBeforeEverySeal(writer(t, s), { keepHold: true });
    expect(await hostOver(ns).rollbackScopeFromFacetLocal(s, { holdCallsMs: holdMs })).toMatchObject({ class: 'object', attempt: 2 });
    await Promise.all(writes);
    // Sent after the hold began. Under the hint it waits at the supervisor's door, and only the bound lets it
    // in. With none, the object form may meet it after the facet's seal and wait for the route back instead:
    // then it runs once the route is back, which is after the seal. Never sooner either way. Lower bounds, so
    // a slow run can only make it later.
    expect(waited).toHaveLength(1);
    expect(waited[0]).toBeGreaterThanOrEqual(label === 'with a moved hint' ? holdMs : Math.min(holdMs, sealedAfter[0]!));
    expect(await notes(t, s)).toEqual([4, 4]);
  });

  it.each(routes)('serves a write %s that its bound lets in between the seal and the route back, once the route is back', async (_label, writer) => {
    const { t, s } = await movedScope();
    const holdMs = 200;
    // The route moves back well past the bound: the held write reaches the sealed facet first, and is then
    // asked of the object form, which waits for the route rather than send it to the facet.
    const { ns, writes, waited } = writtenBeforeEverySeal(writer(t, s), { keepHold: true, routeBackAfterMs: holdMs + 150 });
    expect(await hostOver(ns).rollbackScopeFromFacetLocal(s, { holdCallsMs: holdMs })).toMatchObject({ class: 'object', attempt: 2 });
    await Promise.all(writes);
    expect(waited).toHaveLength(1);
    expect(waited[0]).toBeGreaterThanOrEqual(holdMs);
    expect(await notes(t, s)).toEqual([4, 4]);
  });
});
