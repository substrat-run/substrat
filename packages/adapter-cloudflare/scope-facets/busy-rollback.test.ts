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
import { env, runInDurableObject } from 'cloudflare:test';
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
/** Told when a route's call at the supervisor's door is answered that the facet moved on (`watched`). */
let onMovedAnswer: (() => void) | null = null;
/**
 * The supervisor class as the route reaches it, telling `onMovedAnswer` of every "moved" its door answers. A new
 * namespace object each time, so a host over it holds no moved hint yet.
 */
const freshSupervised = (): DurableObjectNamespace =>
  new Proxy(e.SCOPE, {
    get: (target, name) => {
      if (name === 'get') {
        return (id: DurableObjectId) => {
          const stub = target.get(id) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
          return new Proxy(stub, {
            get: (inner, method) => {
              if (typeof method !== 'string' || method === 'then') return undefined;
              if (method !== 'serveCall' && method !== 'serveSigned') return (...args: unknown[]) => inner[method]!(...args);
              return async (...args: unknown[]) => {
                const out = (await inner[method]!(...args)) as { moved?: true };
                if (out.moved) onMovedAnswer?.();
                return out;
              };
            },
          });
        };
      }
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
const routed = hostOver(freshSupervised());
const invoke = async (h: CloudflareScopeHost, t: TenantId, s: ScopeId, op: string, input: unknown) =>
  (await h.getScope(owner, t, s)).invoke(op, input);
const notes = async (t: TenantId, s: ScopeId) => [await invoke(routed, t, s, 'facets/count', {}), await invoke(routed, t, s, 'facets/sum', {})];

/**
 * A rollback following its source round by round holds the calls through its window from its first attempt; the
 * frozen load holds them only from a try's first copy again. Each case runs both ways.
 */
type Mode = 'rounds' | 'frozen';
const MODES: Mode[] = ['rounds', 'frozen'];

/**
 * A scope moved into its facet, with two notes, each touched once, and the route's hint learned. `frozen`: its store
 * also holds a table whose unique key is on a generated column, so its rollback takes the frozen load.
 */
async function movedScope(mode: Mode = 'rounds') {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await invoke(routed, t, s, 'facets/touch', { noteId });
  if (mode === 'frozen') {
    await runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => {
      state.storage.sql.exec('CREATE TABLE fx_gen (id TEXT PRIMARY KEY, n INTEGER NOT NULL, g INTEGER GENERATED ALWAYS AS (n * 2) STORED)');
      state.storage.sql.exec('CREATE UNIQUE INDEX fx_gen_g ON fx_gen (g)');
    });
  }
  await routed.moveScopeIntoFacetLocal(s);
  expect(await notes(t, s)).toEqual([2, 2]);
  return { t, s };
}

/**
 * The supervisor class as the rolling-back host reaches it, with a person's write sent through the route
 * just before every seal of the facet (`wipeCarried`), by `write`. `releaseCalls` is reported to
 * `onRelease` first, and dropped when `keepHold`, so only the hold's own bound can let a held write in.
 * `routeBackAfterMovedAnswers`: a seal that held the calls ends the hold itself as soon as it answers, as a
 * bound lapsing there would, and answers only once the supervisor's door has answered the held write "moved"
 * that many times (or the write settled), so the route moves back after the write met the sealed facet, whatever
 * the runner's speed.
 */
function writtenBeforeEverySeal(write: (n: number) => Promise<unknown>, opts: { onRelease?: () => Promise<void>; keepHold?: boolean; routeBackAfterMovedAnswers?: number } = {}) {
  const writes: Promise<unknown>[] = [];
  /** When the hold of the attempt sending the write was asked for, or null when it holds nothing. */
  let heldSince: number | null = null;
  let holdId: unknown;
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
              holdId = args[0];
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
              if (since !== null && sealed && opts.routeBackAfterMovedAnswers) {
                let left = opts.routeBackAfterMovedAnswers;
                const met = new Promise<void>((resolve) => void (onMovedAnswer = () => void (--left === 0 && resolve())));
                await target.releaseCalls!(holdId);
                await Promise.race([met, sent.then(() => undefined, () => undefined)]);
                onMovedAnswer = null;
              }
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

const CASES = routes.flatMap(([label, writer]) => MODES.map((mode) => [`${label} (${mode})`, writer, mode, label] as const));

describe('a busy scope rolled back out of its facet (scope-facets.md §6)', () => {
  it.each(CASES)('seals once a try holds the calls at the supervisor, moves the route back before it lets them in, and applies the held write once, a write %s', async (_label, writer, mode) => {
    const { t, s } = await movedScope(mode);
    const routeAtRelease: string[] = [];
    const { ns, writes } = writtenBeforeEverySeal(writer(t, s), {
      onRelease: async () => void routeAtRelease.push(await routed.scopeClassLocal(s)),
    });
    const rolled = await hostOver(ns).rollbackScopeFromFacetLocal(s);
    // Rounds: the first attempt holds its write at the door until the facet is sealed and the route is back. Frozen:
    // the first holds nothing, and its write lands first; the second holds the next. The held write then runs where
    // the scope is served.
    const attempts = mode === 'rounds' ? 1 : 2;
    expect(rolled).toMatchObject({ class: 'object', attempt: attempts });
    expect(routeAtRelease).toEqual(['object']);
    await Promise.all(writes);
    expect(writes).toHaveLength(attempts);
    expect(await notes(t, s)).toEqual([2 + attempts, 2 + attempts]);
  });

  it.each(CASES)('holds a write %s until the bound or the route back, when the rollback never releases it', async (_case, writer, mode, label) => {
    const { t, s } = await movedScope(mode);
    // The bound is what lets the write in here, so it has to outlast the rollback's way from its hold to its seal
    // with room to spare: that took 57-158 ms locally, and a bound it outran let the write in before the seal,
    // which copied again. A second, well over a slow runner's, is the bound this case waits out.
    const holdMs = 1_000;
    const { ns, writes, waited, sealedAfter } = writtenBeforeEverySeal(writer(t, s), { keepHold: true });
    const attempts = mode === 'rounds' ? 1 : 2;
    expect(await hostOver(ns).rollbackScopeFromFacetLocal(s, { holdCallsMs: holdMs })).toMatchObject({ class: 'object', attempt: attempts });
    await Promise.all(writes);
    // Sent after the hold began. Under the hint it waits at the supervisor's door, and only the bound lets it
    // in. With none, the object form may meet it after the facet's seal and wait for the route back instead:
    // then it runs once the route is back, which is after the seal. Never sooner either way. Lower bounds, so
    // a slow run can only make it later.
    expect(waited).toHaveLength(1);
    expect(waited[0]).toBeGreaterThanOrEqual(label === 'with a moved hint' ? holdMs : Math.min(holdMs, sealedAfter[0]!));
    expect(await notes(t, s)).toEqual([2 + attempts, 2 + attempts]);
  }, 10_000);

  it.each(CASES)('serves a write %s that the hold lets in between the seal and the route back, once the route is back', async (_case, writer, mode, label) => {
    const { t, s } = await movedScope(mode);
    // The hold ends at the seal and the route moves back only after the held write met the sealed facet: the
    // route then asks the object form again, which finishes or waits for the route back instead of sending
    // the write to the facet, and the write succeeds there. Under the hint the write meets the sealed facet
    // twice before that ask (under the hint it held, then under the one the object form answers with).
    const { ns, writes, waited, sealedAfter } = writtenBeforeEverySeal(writer(t, s), {
      routeBackAfterMovedAnswers: label === 'with a moved hint' ? 2 : 1,
    });
    const attempts = mode === 'rounds' ? 1 : 2;
    expect(await hostOver(ns).rollbackScopeFromFacetLocal(s)).toMatchObject({ class: 'object', attempt: attempts });
    await Promise.all(writes);
    expect(waited).toHaveLength(1);
    expect(waited[0]).toBeGreaterThanOrEqual(sealedAfter[0]!);
    expect(await notes(t, s)).toEqual([2 + attempts, 2 + attempts]);
  });
});
