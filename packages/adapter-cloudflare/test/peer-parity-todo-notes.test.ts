import { env } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { platformActorId, scopeId, tenantId, type PeerCaller, type ScopeId } from '@substrat-run/contracts';
import { heldVersion } from '@substrat-run/contract-tests';
import { isPrimaryScope, ulid } from '@substrat-run/kernel';
import todoPackage from '../../../demos/todo/package.json' with { type: 'json' };
import notesPackage from '../../../demos/notes/package.json' with { type: 'json' };
import router, { handlePeerCall, type Env } from '../../../apps/router/src/worker.js';
import {
  createPeerCallResolver,
  peerComparisonsIn,
  peerReadEvidence,
  renderPeerReadEvidence,
  type PeerReadModelComparison,
} from '../src/route-resolver.js';
import { RouteMemoryCache } from '../src/route-read-model.js';
import { CloudflareScopeHost } from './test-host.js';
import { warmDurableObject } from './do-warmup.js';

/**
 * K-72's peer row on a LEGITIMATE pair: the two in-repo verticals that declare peer calls to each
 * other, `todo` and `notes` (`substrat.calls` both ways, read from their own package.json), pushed,
 * served and installed in ONE tenant through the host's admin calls a push and an install make —
 * no row is written by hand — as live primary installs with no residency pin.
 *
 * Both directions run through the router's own peer handler (`handlePeerCall`, the body of its
 * `PeerCalls` entrypoint) under `PEER_READ_MODEL=compare`, against the directory with the routing
 * read model on (`ROUTES_CONTROL_PLANE`, publishing to `TEST_ROUTES`). The caller is what egress
 * hands the entrypoint: the five fields of the dispatch parameters the router itself set when a
 * public request for the caller's hostname dispatched it (`apps/vertical-egress` `peerCall`).
 *
 * - **warm**: the router module's own memory, kept across calls, as one isolate keeps it.
 * - **cold**: a fresh isolate, the same resolver `handlePeerCall` builds over an empty memory, which
 *   reads every entry from KV.
 *
 * The router's `compare` lines are captured off `console.log` and judged by `peerComparisonsIn` and
 * `peerReadEvidence`, the reader and judge `apps/router/scripts/peer-read-evidence.mjs` runs over a
 * production export. To read the report:
 *
 *   pnpm --filter @substrat-run/adapter-cloudflare exec vitest run test/peer-parity-todo-notes.test.ts \
 *     --silent=false --disableConsoleIntercept
 *
 * What it cannot show: KV's 60 s edge cache (local KV reads are direct), and traffic from more than
 * one real isolate. Those are the parts only `compare` in an environment shows.
 */

type Slug = 'todo' | 'notes';
const declared: Record<Slug, { calls: string[] }> = {
  todo: { calls: todoPackage.substrat.calls },
  notes: { calls: notesPackage.substrat.calls },
};

const directory = () => env.ROUTES_CONTROL_PLANE.get(env.ROUTES_CONTROL_PLANE.idFromName('control-plane')) as unknown as {
  settleRouteReadModel(): Promise<void>;
  peerCallTarget(t: string, s: string, cv: string, v: string): Promise<{ caller: { state: string }; outcome: string }>;
};

/** The router's `compare` line for every peer comparison, as `console.log` received it. */
const lines: string[] = [];
let logSpy: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  await warmDurableObject(async () => directory().settleRouteReadModel());
  const log = console.log.bind(console);
  logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].includes('"router":"peer-read-model"')) lines.push(args[0]);
    else log(...args);
  });
});

afterAll(() => {
  logSpy.mockRestore();
  vi.useRealTimers();
});

describe('K-72 peer parity on todo ↔ notes, both installed in one tenant', () => {
  it('warm and cold, a promote, and revoked then restored access agree with the directory in both directions', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.ROUTES_CONTROL_PLANE });
    const staff = platformActorId.parse(ulid());
    const tenant = tenantId.parse(ulid());
    const suffix = tenant.toLowerCase();
    await host.admin.createTenant(staff, { id: tenant, slug: `acme-${suffix}`, name: 'Acme' });

    // The push: register, publish the manifest the CLI uploads (the declared `calls`), admit, serve.
    const serving: Record<Slug, string> = { todo: `todo-serving-${suffix}`, notes: `notes-serving-${suffix}` };
    const publish = async (slug: Slug): Promise<string> => {
      const id = ulid();
      await host.admin.publishVersion(staff, await heldVersion({
        id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p',
        migrationDigest: 'g', deploymentRef: `${slug}-${id.toLowerCase()}`,
        manifestJson: JSON.stringify({
          version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01', calls: declared[slug].calls,
          registry: { permissions: [], roles: [], entityGrants: [] }, digests: { manifest: 'm', permission: 'p', migration: 'g' },
        }),
      }));
      await host.admin.admitVersion(staff, id);
      return id;
    };
    const serve = (slug: Slug, versionId: string, expected: { versionId: string } | null) =>
      host.admin.setVerticalServing(
        staff, slug, { ref: serving[slug], versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' },
        expected === null ? null : { ref: serving[slug], versionId: expected.versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' },
      );
    // The install: a primary scope born on the serving script, active, bound to the served version,
    // with a hostname of its own.
    const installs = {} as Record<Slug, { scope: ScopeId; version: string; hostname: string }>;
    for (const slug of ['todo', 'notes'] as const) {
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
      const version = await publish(slug);
      const current = await host.admin.verticalServing(staff, slug);
      await host.admin.setVerticalServing(
        staff, slug, { ref: serving[slug], versionId: version, doClasses: ['ScopeDO'], migrationTag: 'v1' }, current ?? null,
      );
      const scope = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: slug, slug: `${slug}-${suffix}` });
      await host.admin.activateScope(staff, tenant, scope);
      await host.admin.bindScopeVersion(staff, tenant, scope, version);
      const hostname = `${slug}-${suffix}.peer.test.example`;
      await host.admin.bindHostname(staff, { hostname, tenantId: tenant, scopeId: scope, surface: 'app', region: null, canonical: true });
      await host.admin.setHostnameStatus(staff, hostname, 'active');
      installs[slug] = { scope, version, hostname };
    }
    const record = (slug: Slug) => host.admin.getScopeRecord(staff, tenant, installs[slug].scope);
    for (const slug of ['todo', 'notes'] as const) {
      const r = await record(slug);
      // Live and primary (no fork, no preview), and pinned nowhere: `global` pins no storage (K-36).
      expect(r).toMatchObject({ status: 'active', jurisdiction: 'global', vertical: slug });
      expect(isPrimaryScope(r!)).toBe(true);
    }

    // What the router dispatched each install with, on a public request: the caller egress builds.
    const dispatched: Array<{ ref: string; policy: Record<string, unknown> }> = [];
    const routerEnv = (extra: Partial<Record<string, unknown>> = {}) => ({
      CONTROL_PLANE: env.ROUTES_CONTROL_PLANE,
      ROUTES: env.TEST_ROUTES,
      ROUTER_SECRET: 'test-router-credential',
      PLATFORM_SECRET: 'test-platform-credential',
      PEER_READ_MODEL: 'compare',
      DISPATCH: {
        get: (ref: string, _args: unknown, opts: { outbound: { OUTBOUND_POLICY: Record<string, unknown> } }) => {
          dispatched.push({ ref, policy: opts.outbound.OUTBOUND_POLICY });
          return { fetch: async () => new Response(JSON.stringify({ result: { ok: true } }), { headers: { 'content-type': 'application/json' } }) };
        },
      },
      ...extra,
    }) as unknown as Env;
    const callers = {} as Record<Slug, PeerCaller>;
    for (const slug of ['todo', 'notes'] as const) {
      dispatched.length = 0;
      const res = await router.fetch(new Request(`https://${installs[slug].hostname}/`), routerEnv());
      expect(res.status, slug).toBe(200);
      const [{ ref, policy }] = dispatched as [{ ref: string; policy: Record<string, unknown> }];
      expect(ref).toBe(serving[slug]);
      expect(policy).toMatchObject({ slug, tenant, scope: installs[slug].scope, calls: declared[slug].calls, depth: 0, primary: true });
      // `apps/vertical-egress` `peerCall`: the caller is these five fields and nothing else.
      callers[slug] = { vertical: policy['slug'], tenantId: policy['tenant'], scopeId: policy['scope'], calls: policy['calls'] ?? null, depth: policy['depth'] ?? 0 } as PeerCaller;
    }
    expect(declared.todo.calls).toContain('notes');
    expect(declared.notes.calls).toContain('todo');

    // One manual clock for the router's memory, its `compare` lines and the judge.
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.parse('2026-12-01T00:00:00.000Z');
    vi.setSystemTime(start);

    const other: Record<Slug, Slug> = { todo: 'notes', notes: 'todo' };
    type Served = 'dispatch' | 'not_found' | 'forbidden';
    /** One peer call from `from`, through the router's handler (warm) or a fresh isolate's resolver (cold). */
    const call = async (from: Slug, cache: 'warm' | 'cold'): Promise<{ served: Served; line: PeerReadModelComparison }> => {
      const before = lines.length;
      const to = other[from];
      let served: Served;
      if (cache === 'warm') {
        const pending: Promise<unknown>[] = [];
        dispatched.length = 0;
        const outcome = await handlePeerCall(routerEnv(), callers[from], { vertical: to, operation: 'probe' }, undefined, {
          waitUntil: (p) => pending.push(p),
        });
        await Promise.all(pending);
        if (outcome.ok) {
          served = 'dispatch';
          // The target the directory chose, and its own parameters one hop deeper.
          expect(dispatched).toHaveLength(1);
          expect(dispatched[0]).toMatchObject({
            ref: serving[to],
            policy: { slug: to, tenant, scope: installs[to].scope, calls: declared[to].calls, depth: 1, primary: true },
          });
        } else {
          served = outcome.code as Served;
          expect(dispatched).toHaveLength(0);
        }
      } else {
        const decision = await createPeerCallResolver(env.ROUTES_CONTROL_PLANE, {
          kv: env.TEST_ROUTES, cache: new RouteMemoryCache(), mode: 'compare',
        })(callers[from], to);
        served = decision.outcome === 'dispatch' ? 'dispatch' : decision.code as Served;
      }
      expect(lines.length - before, `${from} → ${to}, ${cache}`).toBe(1);
      const [line] = peerComparisonsIn(lines[before]).comparisons;
      return { served, line: line! };
    };

    type Expect = { served: Served; outcome: PeerReadModelComparison['outcome']; path: PeerReadModelComparison['path'] };
    type Step =
      | { at: number; change: string; run: () => Promise<unknown> }
      | { at: number; cache: 'warm' | 'cold'; todo: Expect; notes: Expect };
    const both = (served: Served, outcome: Expect['outcome'], path: Expect['path']) => ({
      todo: { served, outcome, path }, notes: { served, outcome, path },
    });
    let notesServed = installs.notes.version;
    // Seconds from the start. The router keeps an entry 180 s from the read that filled it, and a
    // refusal 60 s (ROUTE_MEMORY_TTL_MS, ROUTE_NEGATIVE_TTL_MS).
    const steps: Step[] = [
      { at: 0, cache: 'warm', ...both('dispatch', 'miss', 'kv') }, // the first ask publishes
      { at: 1, cache: 'warm', ...both('dispatch', 'agree', 'kv') }, // memory filled until 181 s
      { at: 2, cache: 'warm', ...both('dispatch', 'agree', 'memory') },
      { at: 3, cache: 'cold', ...both('dispatch', 'agree', 'kv') },
      {
        at: 10,
        change: 'notes pushed again and promoted: the same declarations, so nothing a call sees moves',
        run: async () => {
          const next = await publish('notes');
          await serve('notes', next, { versionId: notesServed });
          notesServed = next;
        },
      },
      { at: 11, cache: 'warm', ...both('dispatch', 'agree', 'memory') },
      { at: 12, cache: 'cold', ...both('dispatch', 'agree', 'kv') },
      { at: 100, change: 'revoked: the todo install suspended', run: () => host.admin.suspendScope(staff, tenant, installs.todo.scope) },
      // todo → notes: the caller is not live. notes → todo: the target is not installed.
      { at: 101, cache: 'warm', todo: { served: 'forbidden', outcome: 'mismatch', path: 'memory' }, notes: { served: 'not_found', outcome: 'mismatch', path: 'memory' } },
      { at: 102, cache: 'cold', todo: { served: 'forbidden', outcome: 'agree', path: 'kv' }, notes: { served: 'not_found', outcome: 'agree', path: 'kv' } },
      { at: 182, cache: 'warm', todo: { served: 'forbidden', outcome: 'agree', path: 'kv' }, notes: { served: 'not_found', outcome: 'agree', path: 'kv' } },
      { at: 200, change: 'restored: the todo install unsuspended', run: () => host.admin.unsuspendScope(staff, tenant, installs.todo.scope) },
      // No entry, and `compare` keeps no empty read in memory: the directory answers, and is asked to
      // publish. (Under `on` the isolate would hold the directory's refusal up to 60 s, which `compare`
      // does not model: a grant is never published late, only answered late, within D-77.)
      { at: 201, cache: 'warm', ...both('dispatch', 'miss', 'kv') },
      { at: 202, cache: 'cold', ...both('dispatch', 'agree', 'kv') },
      { at: 243, cache: 'warm', ...both('dispatch', 'agree', 'kv') }, // memory filled until 423 s
      { at: 300, change: 'revoked: notes uninstalled (its install archived)', run: () => host.admin.archiveScope(staff, tenant, installs.notes.scope) },
      { at: 301, cache: 'warm', todo: { served: 'not_found', outcome: 'mismatch', path: 'memory' }, notes: { served: 'forbidden', outcome: 'mismatch', path: 'memory' } },
      { at: 302, cache: 'cold', todo: { served: 'not_found', outcome: 'agree', path: 'kv' }, notes: { served: 'forbidden', outcome: 'agree', path: 'kv' } },
      { at: 424, cache: 'warm', todo: { served: 'not_found', outcome: 'agree', path: 'kv' }, notes: { served: 'forbidden', outcome: 'agree', path: 'kv' } },
      { at: 450, change: 'restored: notes unarchived', run: () => host.admin.unarchiveScope(staff, tenant, installs.notes.scope) },
      { at: 451, cache: 'warm', ...both('dispatch', 'miss', 'kv') },
      { at: 452, cache: 'cold', ...both('dispatch', 'agree', 'kv') },
      { at: 485, cache: 'warm', ...both('dispatch', 'agree', 'kv') }, // memory filled until 665 s
      { at: 500, change: 'revoked: the tenant suspended', run: () => host.admin.setTenantStatus(staff, tenant, 'suspended') },
      { at: 501, cache: 'warm', ...both('forbidden', 'mismatch', 'memory') },
      { at: 502, cache: 'cold', ...both('forbidden', 'agree', 'kv') },
      { at: 666, cache: 'warm', ...both('forbidden', 'agree', 'kv') },
    ];

    for (const step of steps) {
      vi.setSystemTime(start + step.at * 1000);
      if ('change' in step) {
        await step.run();
      } else {
        for (const from of ['todo', 'notes'] as const) {
          const { served, line } = await call(from, step.cache);
          const label = `${step.at} s, ${from} → ${other[from]}, ${step.cache}`;
          expect({ served, outcome: line.outcome, path: line.path }, label).toEqual(step[from]);
          expect(line.at, label).toBe(new Date(start + step.at * 1000).toISOString());
          // `compare` served the directory: the line's directory decision is what the call got.
          expect(line.directory.outcome === 'dispatch' ? 'dispatch' : line.directory.code, label).toBe(served);
        }
      }
      await directory().settleRouteReadModel();
    }

    const evidence = peerReadEvidence(peerComparisonsIn(lines));
    const labels = new Map(
      (['todo', 'notes'] as const).map((s) => [`${tenant}/${installs[s].scope}/${s}/${other[s]}`, `${s} → ${other[s]}`] as const),
    );
    const report = renderPeerReadEvidence(evidence, labels);
    console.info(report);
    expect(evidence.parity, report).toBe(true);
    expect(evidence.keys).toBe(2);
    expect(evidence.gaps).toEqual([]);
    expect(evidence.answered.memory).toBeGreaterThan(0);
    expect(evidence.answered.kv).toBeGreaterThan(0);
    expect(evidence.runs.every((r) => r.converged && r.spanMs <= 300_000)).toBe(true);
    // Six revocations (each app's call, three times): stale one warm call, right on the next cold read.
    expect(evidence.revocations.map((r) => [r.verdict, r.staleMs, r.coldAgreeMs])).toEqual(
      Array.from({ length: 6 }, () => ['within-estimate', 0, 1000]),
    );
  });
});
