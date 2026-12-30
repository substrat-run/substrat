import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, orgId, platformActorId, principalId, scopeId, tenantId, type EmittedModel, type PrincipalId, type ScopeId } from '@substrat-run/contracts';
import { manualClock, ulid, type ManualClock, type OperationHandler } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { EXPLANATION_LIMITS } from '../src/module.js';
import { ASK_MAX_STEPS, ASK_UNEXPOSED, READ_FAILED, exposedReads, toolNameOf } from '../src/ask.js';
import { dashboardRoutes } from '../src/routes.js';
import { SERVICE_TOKEN, tenantPlane } from './tenant-plane.js';

/**
 * (Harness shared in shape with explanations-route.test.ts.) AI-written text in the dashboard (#1749), end to end: the worker driven the way a request
 * reaches it, the real control plane over a SQLite host behind the service binding, and a
 * Workers AI binding that records what it was sent. What these pin is the wiring the pure
 * suite (`explain.test.ts`) cannot see:
 *
 * - each route asks its gate before the plane or the model is reached, and reads only this
 *   team's finding and this team's app;
 * - what reaches the model is the redacted allowlist, never a row;
 * - a page load never calls the model, a written text is filed and served from the team's
 *   scope, and newer evidence marks it as written against older data;
 * - a spent budget is refused BEFORE the model is called, so it costs nothing;
 * - with the flag off, nothing is offered and nothing is called.
 */

const shared = vi.hoisted(() => ({ host: null as unknown }));

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: () => class {},
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  ControlPlaneDO: class {},
  CloudflareScopeHost: class {
    constructor() {
      const target = shared.host as object;
      return new Proxy(target, {
        get(t, key) {
          if (key === 'registerModule' || key === 'registerExecutor') return () => undefined;
          const v = Reflect.get(t, key) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
    }
  },
}));
vi.mock('@substrat-run/oidc-rp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@substrat-run/oidc-rp')>()),
  mountOidcRoutes: () => undefined,
  verifySession: async (_env: unknown, token: string | undefined) => (token ? { id: token } : null),
}));

// Named through a variable: `tsconfig.json` excludes `src/worker.ts` (findings-role-gate.test.ts says why).
const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown, executionCtx?: unknown): Response | Promise<Response> };
};

const PROVIDER = PLATFORM_IDENTITY_PROVIDER;
const staff = platformActorId.parse(ulid());
const SLUG = 'acme/desk';
const HOUR = 3_600_000;
const ANSWER = 'Uploads have failed three times since Monday. The refusals come from a supplier, not from your app.';
const CONCEPT = '# Desk\n\nWork orders for the team.\n\n## Approvals\n\nManagers approve a work order before it is sent. Contact help@example.test.';

const MODEL: EmittedModel = {
  entities: {},
  lifecycles: {
    order: {
      field: 'state',
      initial: 'open',
      states: { open: { on: { 'desk/advance': 'shipped' } }, shipped: { terminal: true } },
    },
  },
};

const emitOrder = (ctx: Parameters<OperationHandler<never, unknown>>[0], id: string, state: string) =>
  ctx.emit({ type: 'order.moved', schemaVersion: 1, entity: { entityType: 'order', entityId: id }, piiClass: 'none', payload: { id, state } });
const openOrder = ((ctx, input: { id: string }) => emitOrder(ctx, input.id, 'open')) as OperationHandler<never, unknown>;
const advanceOrder = ((ctx, input: { id: string; to: string }) => emitOrder(ctx, input.id, input.to)) as OperationHandler<never, unknown>;

type View = {
  available: boolean;
  reason: string | null;
  disclosure: { vendor: string; location: string; sent: string } | null;
  explanation: { text: string; writtenAt: string; current: boolean; provenance: { summary: string; model: string; sources: { kind: string }[] } } | null;
  budget: { person: { used: number; limit: number }; team: { used: number; limit: number } } | null;
};

describe('AI-written text in the dashboard (#1749)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let clock: ManualClock;
  const tenant = tenantId.parse(ulid());
  const otherTenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  let appScope: ScopeId;
  let runningVersion: string;
  let env: Record<string, unknown>;
  /** EVERY request that reached the plane — a refused route leaves this empty. */
  let planeCalls: string[];
  /** Every call the model binding received, with what it was sent. */
  let modelCalls: Array<{ model: string; inputs: unknown }>;
  const people: Record<'owner' | 'viewer' | 'nobody', PrincipalId> = {} as never;
  const subs = { owner: 'sub-owner', viewer: 'sub-viewer', nobody: 'sub-nobody' } as const;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-explanations-'));
    clock = manualClock(new Date());
    host = new SqliteScopeHost({ dir, clock: clock.read });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    host.defineOperation('desk/open', openOrder);
    host.defineOperation('desk/advance', advanceOrder);
    planeCalls = [];
    modelCalls = [];

    people.owner = principalId.parse(ulid());
    people.viewer = principalId.parse(ulid());
    people.nobody = principalId.parse(ulid());
    await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner: people.owner, slug: 'explain', name: 'Explain' });
    await host.admin.createTenant(staff, { id: otherTenant, slug: 'elsewhere', name: 'Elsewhere' });
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    await host.admin.assignRole(staff, { principalId: people.viewer, roleKey: 'viewer', node: { tenantId: tenant, scopeId: null } });
    for (const who of ['owner', 'viewer', 'nobody'] as const) {
      await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: subs[who], principal: people[who], tenantId: tenant, scopeId: dashScope });
    }

    // One app running a version that declares the `order` lifecycle.
    await host.admin.registerVertical(staff, { slug: SLUG, name: 'Desk', source: 'cli', ownerTenant: tenant });
    const version = ulid();
    runningVersion = version;
    await host.admin.publishVersion(staff, {
      id: version,
      verticalSlug: SLUG,
      version: '1.0.0',
      manifestDigest: 'manifest',
      permissionDigest: 'perm',
      migrationDigest: 'mig',
      deploymentRef: null,
      manifestJson: JSON.stringify({
        version: '1.0.0',
        entry: 'index.js',
        compatibilityDate: '2026-07-01',
        registry: { permissions: [], roles: [], entityGrants: [] },
        digests: { manifest: 'manifest', permission: 'perm', migration: 'mig' },
        model: MODEL,
        concept: CONCEPT,
      }),
    });
    await host.admin.admitVersion(staff, version);
    appScope = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: appScope, vertical: SLUG });
    await host.admin.activateScope(staff, tenant, appScope);
    await (await host.getScope(people.owner, tenant, dashScope)).invoke('dashboard/provision-app', { appScopeId: appScope, verticalSlug: SLUG, name: 'Desk' });
    await host.admin.bindScopeVersion(staff, tenant, appScope, version);

    // A finding on this team, from failures whose messages carry a token and an address, and
    // one on another team.
    for (let i = 0; i < 3; i++) {
      await host.admin.recordOpsFailure({
        actor: staff,
        operation: 'deploy.upload',
        tenantId: tenant,
        scopeId: appScope,
        vertical: SLUG,
        origin: 'provider',
        status: 503,
        message: `upstream refused Bearer ${'tok' + 'en'}${'A1b2C3d4E5f6'} for ops@acme.example`,
      });
    }
    await host.admin.recordOpsFailure({ actor: staff, operation: 'deploy.theirs', tenantId: otherTenant, message: 'x' });

    const plane = tenantPlane(host, staff);
    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: SERVICE_TOKEN,
      AI_EXPLANATIONS: '1',
      AI: {
        run: async (model: string, inputs: unknown) => {
          modelCalls.push({ model, inputs });
          return { response: `## Summary\n${ANSWER}` };
        },
      },
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          const path = u.pathname.replace(/^\/api/, '') + u.search;
          planeCalls.push(`${init?.method ?? 'GET'} ${path}`);
          return plane.request(path, init);
        },
      },
    };
  });

  /** What a route handed `waitUntil` (the list-apps reconcile passes), settled before the host closes. */
  const background: Promise<unknown>[] = [];
  const executionCtx = { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined };

  afterEach(async () => {
    await Promise.allSettled(background.splice(0));
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const as = (who: keyof typeof subs, method: string, path: string, body?: unknown) =>
    app.request(
      `/api/teams/${tenant}${path}`,
      {
        method,
        headers: { cookie: `sb_session=${subs[who]}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
      executionCtx as never,
    );
  const ok = async (res: Response | Promise<Response>): Promise<View> => {
    const r = await res;
    expect(r.status, await r.clone().text()).toBe(200);
    return (await r.json()) as View;
  };
  const myFinding = async () => (await host.admin.listFindings(staff, { tenantId: tenant }))[0]!;
  const theirFinding = async () => (await host.admin.listFindings(staff, { tenantId: otherTenant }))[0]!;
  const sent = () => JSON.stringify(modelCalls.map((c) => c.inputs));
  /** The facts the last call carried, parsed back out of its user message. */
  const sentFacts = (): Record<string, unknown> => {
    const { messages } = modelCalls.at(-1)!.inputs as { messages: { role: string; content: string }[] };
    return JSON.parse(messages.find((m) => m.role === 'user')!.content.replace(/^Facts:\n/, '')) as Record<string, unknown>;
  };

  /** A scripted model: each call answers the next entry, and every call's inputs are kept. */
  const script = (...answers: unknown[]) => {
    env.AI = {
      run: async (model: string, inputs: unknown) => {
        modelCalls.push({ model, inputs });
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return next ?? { response: 'out of script' };
      },
    };
  };
  const ask = (who: keyof typeof subs, messages: Array<{ role: 'user' | 'assistant'; text: string }>) =>
    as(who, 'POST', '/assistant/ask', { messages });
  type Ev = { id: number; t: string; [k: string]: unknown };
  const events = async (res: Response | Promise<Response>): Promise<Ev[]> => {
    const r = await res;
    expect(r.status, await r.clone().text()).toBe(200);
    return ((await r.json()) as { events: Ev[] }).events;
  };
  /** What the model was sent on call `n` (1-based), all messages flattened to text. */
  const sentOn = (n: number) => JSON.stringify(modelCalls[n - 1]!.inputs);

  describe('Ask (#2283)', () => {
    it('reads published concept sections through the guarded tools with redacted text and version provenance', async () => {
      script(
        { response: '', tool_calls: [{ id: 'index', name: 'get_app_concept', arguments: { scopeId: appScope } }] },
        { response: '', tool_calls: [{ id: 'section', name: 'get_app_concept', arguments: { scopeId: appScope, section: 's1', versionId: runningVersion } }] },
        { response: 'According to the Approvals section, managers approve work orders before they are sent.' },
      );
      const evs = await events(ask('viewer', [{ role: 'user', text: 'Who approves a work order?' }]));
      expect(sentOn(3)).toContain('Managers approve a work order');
      expect(sentOn(3)).toContain(runningVersion);
      expect(sentOn(3)).not.toContain('help@example.test');
      expect(evs.find((e) => e.t === 'data-provenance')).toMatchObject({ sources: 2 });
      expect(planeCalls.some((p) => p.endsWith(`/versions/${runningVersion}/concept`))).toBe(true);
    });

    it('authorizes the description before reading it and refuses stale section reads', async () => {
      planeCalls.length = 0;
      expect((await as('nobody', 'GET', `/apps/${appScope}/concept`)).status).toBe(403);
      expect(planeCalls).toEqual([]);
      expect((await as('viewer', 'GET', `/apps/${ulid()}/concept`)).status).toBe(404);
      expect(planeCalls.some((p) => p.endsWith('/concept'))).toBe(false);
      expect((await as('viewer', 'GET', `/apps/${appScope}/concept?section=s1&versionId=old`)).status).toBe(409);
      expect((await as('viewer', 'GET', `/apps/${appScope}/concept?section=missing`)).status).toBe(404);
      expect((await as('viewer', 'GET', `/apps/${appScope}/concept?offset=-1`)).status).toBe(400);
    });

    it('reads the pinned version, and reports an unpublished concept after a version change', async () => {
      const next = ulid();
      await host.admin.publishVersion(staff, {
        id: next, verticalSlug: SLUG, version: '2.0.0', manifestDigest: 'm2', permissionDigest: 'p2', migrationDigest: 'g2', deploymentRef: null,
        manifestJson: JSON.stringify({ version: '2.0.0', entry: 'index.js', compatibilityDate: '2026-07-01', registry: { permissions: [], roles: [], entityGrants: [] }, digests: { manifest: 'm2', permission: 'p2', migration: 'g2' } }),
      });
      await host.admin.admitVersion(staff, next);
      await host.admin.promoteVersion(staff, SLUG, 'prod', next);
      // Promotion moves ordinary scopes; explicitly keep this scope on the older release.
      await host.admin.bindScopeVersion(staff, tenant, appScope, runningVersion);
      const current = await as('viewer', 'GET', `/apps/${appScope}/concept?section=s1`);
      expect(await current.json()).toMatchObject({ versionId: runningVersion, unavailable: null, section: { title: 'Approvals' } });
      await host.admin.bindScopeVersion(staff, tenant, appScope, next);
      const changed = await as('viewer', 'GET', `/apps/${appScope}/concept`);
      expect(await changed.json()).toMatchObject({ versionId: next, unavailable: 'not-published', sections: [], section: null });
    });

    it('reads through the tools, answers, and returns the protocol’s events in order', async () => {
      const f = await myFinding();
      script(
        { response: '', tool_calls: [{ id: 'call_1', name: 'list_findings', arguments: { status: 'open' } }] },
        { response: '', tool_calls: [{ id: 'call_2', name: 'finding_evidence', arguments: { id: f.id } }] },
        { response: '**Uploads** keep failing: a supplier refuses them with 503.' },
      );
      const evs = await events(ask('viewer', [{ role: 'user', text: 'Why do uploads fail?' }]));

      expect(evs.map((e) => e.t)).toEqual([
        'user-message', 'turn-start',
        'step-start', 'tool-input', 'tool-output', 'step-end',
        'step-start', 'tool-input', 'tool-output', 'step-end',
        'text-start', 'text-delta', 'text-end', 'data-provenance', 'turn-finish',
      ]);
      expect(evs.map((e) => e.id)).toEqual(evs.map((_, i) => i + 1));
      expect(evs.find((e) => e.t === 'text-delta')).toMatchObject({ delta: 'Uploads keep failing: a supplier refuses them with 503.' });
      expect(evs.find((e) => e.t === 'data-provenance')).toMatchObject({ sources: 2, model: expect.stringContaining('llama') });
      expect(evs.at(-1)).toMatchObject({ t: 'turn-finish', reason: 'done' });
      // The route's own answer, as the Findings page reads it.
      const listed = evs.filter((e) => e.t === 'tool-output')[0]!.output as { entries: Array<Record<string, unknown>> };
      expect(listed.entries.map((x) => x.id)).toEqual([f.id]);

      // The second model call saw the list; the third saw the redacted evidence and nothing more.
      expect(sentOn(2)).toContain(f.id);
      expect(sentOn(3)).toContain('upstream refused Bearer [secret] for [email]');
      // Free text from the apps' own errors stays redacted; the platform's record ids do reach the
      // model (an app's scope id is how it asks about that app), as the privacy policy says.
      const all = JSON.stringify(modelCalls);
      expect(all).not.toContain('ops@acme.example');
      expect(sentOn(2)).toContain(appScope);

      // One unit of budget for the question, however many steps it took.
      expect((await ok(as('viewer', 'GET', '/explanations'))).budget!.person.used).toBe(1);
    });

    it('#1749: the query it ran goes to everyone with a seat, and is withheld from a caller with no roster row, in the host', async () => {
      const f = await myFinding();
      const reads = [
        { response: '', tool_calls: [{ id: 'call_1', name: 'list_findings', arguments: { status: 'open' } }] },
        { response: '', tool_calls: [{ id: 'call_2', name: 'finding_evidence', arguments: { id: f.id } }] },
        { response: 'Uploads keep failing.' },
      ] as const;
      const owner = await host.getScope(people.owner, tenant, dashScope);
      const org = orgId.parse(ulid());
      await host.admin.createOrg(staff, { id: org, tenantId: tenant, slug: 'explain-org', name: 'Explain' });
      await owner.invoke('dashboard/init-team', { orgId: org, ownerEmail: 'owner@acme.test' });

      // A viewer's row is not in this harness's roster, so the role the host reads is stood in.
      const asRole = (role: string) => {
        const real = host.getScope.bind(host);
        return vi.spyOn(host, 'getScope').mockImplementation(async (...args: Parameters<typeof host.getScope>) => {
          const stub = await real(...args);
          return { ...stub, invoke: async (op: string, input?: unknown) => (op === 'dashboard/my-role' ? role : stub.invoke(op, input)) } as typeof stub;
        });
      };
      const spy = asRole('viewer');
      script(...reads);
      const shown = (await events(ask('viewer', [{ role: 'user', text: 'Why?' }]))).find((e) => e.t === 'host-event') as
        | { kind: string; text: string; data: { reads: string[] } }
        | undefined;
      spy.mockRestore();
      expect(shown).toMatchObject({ kind: 'query-ran', text: expect.stringMatching(/^2 steps · .+ · 1 row read$/) });
      expect(shown!.data.reads).toEqual([expect.stringMatching(/^1\. list_findings · 1 row · \d+ ms$/), expect.stringMatching(/^2\. finding_evidence · answered · \d+ ms$/)]);
      // The model host reports no priced usage here, so there is no figure to show: no cost is said.
      expect(shown!.text).not.toContain('$');

      // The owner (a real roster row) and an admin get it too.
      for (const role of [null, 'admin'] as const) {
        const hide = role ? asRole(role) : null;
        script(...reads);
        const evs = await events(ask('owner', [{ role: 'user', text: 'Why?' }]));
        hide?.mockRestore();
        expect(evs.some((e) => e.t === 'host-event')).toBe(true);
      }

      // No roster row: nothing.
      const none = asRole(null as never);
      script(...reads);
      const hidden = await events(ask('viewer', [{ role: 'user', text: 'Why?' }]));
      none.mockRestore();
      expect(hidden.some((e) => e.t === 'host-event')).toBe(false);
      expect(JSON.stringify(hidden)).not.toContain('list_findings ·');
    });

    it('#1749: rows are counted as the read returned them, not as the model was given them', async () => {
      const spy = membersAnswer((real) => ({
        ...(real as object),
        entries: Array.from({ length: 400 }, (_, i) => ({ id: `m${i}`, email: `person${i}@acme.test`, role_key: 'viewer', status: 'active', principal: `p${i}`, invitation_id: `i${i}`, invited_by: 'o@acme.test', invited_at: 'x'.repeat(200), joined_at: 'y'.repeat(200) })),
      }));
      script({ response: '', tool_calls: [{ id: 'call_1', name: 'list_members', arguments: {} }] }, { response: 'Many.' });
      const asRole = vi.spyOn(host, 'getScope');
      const real = spy.getMockImplementation()!;
      asRole.mockImplementation(async (...args: Parameters<typeof host.getScope>) => {
        const stub = await real(...args);
        return { ...stub, invoke: async (op: string, input?: unknown) => (op === 'dashboard/my-role' ? 'viewer' : stub.invoke(op, input)) } as typeof stub;
      });
      const evs = await events(ask('viewer', [{ role: 'user', text: 'Who?' }]));
      const given = (evs.find((e) => e.t === 'tool-output')!.output as { entries: unknown[] }).entries.length;
      expect(given).toBeLessThan(400);
      expect(evs.find((e) => e.t === 'host-event')).toMatchObject({ text: expect.stringContaining('400 rows read') });
    });

    it('every declared read is a tool, and nothing that writes is', async () => {
      script({ response: 'Ok.' });
      await events(ask('viewer', [{ role: 'user', text: 'What can you read?' }]));
      const offered = ((modelCalls[0]!.inputs as { tools: Array<{ function: { name: string } }> }).tools ?? []).map((t) => t.function.name).sort();
      const reads = exposedReads(dashboardRoutes).map(([name]) => toolNameOf(name));
      expect(offered).toEqual([...reads, 'finding_evidence', 'process_map'].sort());
      // Not one route that writes, and not the AI's own records.
      const writes = Object.entries(dashboardRoutes).filter(([, d]) => d.http.method !== 'GET').map(([name]) => toolNameOf(name));
      for (const w of writes) expect(offered).not.toContain(w);
      for (const r of Object.keys(ASK_UNEXPOSED)) expect(offered).not.toContain(toolNameOf(r));
      // #4806: a webhook address holds a mark, and goes to the person who asks for it alone.
      expect(offered).not.toContain(toolNameOf('dashboard/connection-webhook-address'));
      // The team, observability, deployments and findings are all reachable.
      for (const t of ['list_members', 'list_team_audit', 'observability_logs', 'app_requests', 'list_deployments', 'list_findings']) expect(offered).toContain(t);
    });

    it('#2170: the service and scopeId a tool call names reach their handlers, inside the team’s own set', async () => {
      script(
        { response: '', tool_calls: [{ id: 'logs', name: 'observability_logs', arguments: { service: ['not-ours'] } }] },
        { response: '', tool_calls: [{ id: 'traffic', name: 'team_traffic', arguments: { scopeId: [appScope] } }] },
        { response: 'Ok.' },
      );
      const evs = await events(ask('viewer', [{ role: 'user', text: 'How is Desk doing?' }]));
      const [logs, traffic] = evs.filter((e) => e.t === 'tool-output');
      // A named service is a request, not a 400; one the team does not own never reaches the logs read.
      expect(logs).toMatchObject({ output: [] });
      expect(planeCalls.some((p) => p.includes('/observability/logs'))).toBe(false);
      expect(traffic!.output).toMatchObject({ series: [{ scopeId: appScope }] });
      const series = planeCalls.filter((p) => p.includes('/observability/tenant-metrics-series'));
      expect(series).toHaveLength(1);
      expect(new URLSearchParams(series[0]!.split('?')[1]).getAll('scopeId')).toEqual([appScope]);
    });

    it('#2170: a tool call naming another team’s app is refused before the plane is asked', async () => {
      script({ response: '', tool_calls: [{ id: 'traffic', name: 'team_traffic', arguments: { scopeId: [ulid()] } }] }, { response: 'Ok.' });
      const evs = await events(ask('viewer', [{ role: 'user', text: 'How is that app doing?' }]));
      expect(evs.find((e) => e.t === 'tool-output')).toMatchObject({ output: { error: 'app not found' } });
      expect(planeCalls.some((p) => p.includes('/observability/tenant-metrics-series'))).toBe(false);
    });

    /** The query of each plane call whose path holds `path`. */
    const planeQueries = (path: string) =>
      planeCalls.filter((p) => p.includes(`${path}?`)).map((p) => new URLSearchParams(p.split('?')[1]));

    it('#2759: a tool call’s filters and window reach the request and log reads', async () => {
      script(
        { response: '', tool_calls: [{ id: 'reqs', name: 'app_requests', arguments: { scopeId: appScope, level: ['error', 'warn'], hours: '6' } }] },
        { response: '', tool_calls: [{ id: 'logs', name: 'app_observability_logs', arguments: { scopeId: appScope, level: 'error', search: 'refused', hours: '6' } }] },
        { response: 'Ok.' },
      );
      await events(ask('viewer', [{ role: 'user', text: 'Any errors in Desk in the last six hours?' }]));
      const [reqs] = planeQueries('/observability/tenant-requests');
      expect(reqs!.getAll('level')).toEqual(['error', 'warn']);
      expect(reqs!.get('hours')).toBe('6');
      expect(reqs!.get('scopeId')).toBe(appScope);
      const [logs] = planeQueries('/observability/tenant-logs');
      expect([logs!.get('level'), logs!.get('search'), logs!.get('hours')]).toEqual(['error', 'refused', '6']);
    });

    it('#2759: a request read naming another team’s app is refused before the plane is asked', async () => {
      script({ response: '', tool_calls: [{ id: 'reqs', name: 'app_requests', arguments: { scopeId: ulid(), level: ['error'] } }] }, { response: 'Ok.' });
      const evs = await events(ask('viewer', [{ role: 'user', text: 'Any errors in that app?' }]));
      expect(evs.find((e) => e.t === 'tool-output')).toMatchObject({ output: { error: 'app not found' } });
      expect(planeQueries('/observability/tenant-requests')).toEqual([]);
    });

    it('#2759: a team series takes its window from the tool call', async () => {
      script({ response: '', tool_calls: [{ id: 'traffic', name: 'team_traffic', arguments: { hours: '6' } }] }, { response: 'Ok.' });
      await events(ask('viewer', [{ role: 'user', text: 'How was traffic over six hours?' }]));
      expect(planeQueries('/observability/tenant-metrics-series').map((q) => q.get('hours'))).toEqual(['6']);
    });

    it('reads the team’s roster with the members’ addresses, as the Team page shows them', async () => {
      const owner = await host.getScope(people.owner, tenant, dashScope);
      const org = orgId.parse(ulid());
      await host.admin.createOrg(staff, { id: org, tenantId: tenant, slug: 'explain-org', name: 'Explain' });
      await owner.invoke('dashboard/init-team', { orgId: org, ownerEmail: 'owner@acme.test' });
      await owner.invoke('dashboard/invite-member', { email: 'jane@acme.test', roleKey: 'viewer' });
      script(
        { response: '', tool_calls: [{ id: 'call_1', name: 'list_members', arguments: {} }] },
        { response: 'Jane is invited as a viewer.' },
      );
      const evs = await events(ask('viewer', [{ role: 'user', text: 'Who is on the team?' }]));
      const roster = evs.find((e) => e.t === 'tool-output')!.output as { entries: Array<{ email: string; role_key: string; status: string }> };
      expect(roster.entries).toEqual(expect.arrayContaining([expect.objectContaining({ email: 'jane@acme.test', role_key: 'viewer', status: 'invited' })]));
      expect(sentOn(2)).toContain('jane@acme.test');
    });

    /** Wrap the team scope's `list-members` so it answers `answer` (or throws it), and leave every other call alone. */
    const membersAnswer = (answer: (real: unknown) => unknown) => {
      const real = host.getScope.bind(host);
      return vi.spyOn(host, 'getScope').mockImplementation(async (...args: Parameters<typeof host.getScope>) => {
        const stub = await real(...args);
        return {
          ...stub,
          invoke: async (op: string, input?: unknown) =>
            op === 'dashboard/list-members' ? answer(await stub.invoke(op, input)) : stub.invoke(op, input),
        } as typeof stub;
      });
    };

    it('reads what the route publishes: a field the handler returns and the route does not declare never reaches the model', async () => {
      const spy = membersAnswer((real) => {
        const page = real as { entries: Array<Record<string, unknown>> };
        return { ...page, internalNote: 'tenant-internal-zz', entries: page.entries.map((e) => ({ ...e, rowSecret: 'row-internal-zz' })) };
      });
      try {
        script({ response: '', tool_calls: [{ id: 'call_1', name: 'list_members', arguments: {} }] }, { response: 'Ok.' });
        const evs = await events(ask('viewer', [{ role: 'user', text: 'Who is on the team?' }]));
        expect(evs.some((e) => e.t === 'tool-output')).toBe(true);
        expect(JSON.stringify(modelCalls)).not.toContain('internal-zz');
        expect(JSON.stringify(evs)).not.toContain('internal-zz');
      } finally {
        spy.mockRestore();
      }
    });

    it('a read that fails on the platform’s side says so in a fixed sentence, never in its own words', async () => {
      const spy = membersAnswer(() => {
        throw new Error('SQLITE_ERROR: no such column members.secret_column_zz');
      });
      try {
        script({ response: '', tool_calls: [{ id: 'call_1', name: 'list_members', arguments: {} }] }, { response: 'The roster could not be read.' });
        const evs = await events(ask('viewer', [{ role: 'user', text: 'Who is on the team?' }]));
        expect(evs.find((e) => e.t === 'tool-output')).toMatchObject({ output: { error: READ_FAILED } });
        expect(JSON.stringify(modelCalls)).not.toContain('secret_column_zz');
        expect(JSON.stringify(evs)).not.toContain('secret_column_zz');
      } finally {
        spy.mockRestore();
      }
    });

    it('carries the conversation so far to the model', async () => {
      script({ response: 'You have one app.' });
      await events(
        ask('viewer', [
          { role: 'user', text: 'How many apps do I have?' },
          { role: 'assistant', text: 'One, called Desk.' },
          { role: 'user', text: 'Is it running?' },
        ]),
      );
      expect(sentOn(1)).toContain('One, called Desk.');
      expect(sentOn(1)).toContain('Is it running?');
    });

    it('a person who may read the apps but not the findings gets a refusal from the findings tools', async () => {
      // A role holding `dashboard:read` alone: none of the seeded roles is that narrow.
      await host.admin.defineRole(staff, tenant, { key: 'apps-reader', permissions: ['dashboard:read' as never], source: 'vertical' });
      const reader = principalId.parse(ulid());
      await host.admin.assignRole(staff, { principalId: reader, roleKey: 'apps-reader', node: { tenantId: tenant, scopeId: null } });
      await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sub-reader', principal: reader, tenantId: tenant, scopeId: dashScope });
      script(
        { response: '', tool_calls: [{ id: 'call_1', name: 'list_findings', arguments: {} }] },
        { response: '', tool_calls: [{ id: 'call_2', name: 'list_apps', arguments: {} }] },
        { response: 'You can see one app, but not its findings.' },
      );
      const res = await app.request(
        `/api/teams/${tenant}/assistant/ask`,
        { method: 'POST', headers: { cookie: 'sb_session=sub-reader', 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', text: 'What is failing?' }] }) },
        env,
        executionCtx as never,
      );
      const evs = await events(res);
      const outputs = evs.filter((e) => e.t === 'tool-output').map((e) => e.output);
      expect(outputs).toMatchObject([
        { refused: expect.stringContaining('not part of your role') },
        { entries: [expect.objectContaining({ name: 'Desk', vertical_slug: SLUG, status: 'provisioning' })] },
      ]);
      expect(JSON.stringify(modelCalls)).not.toContain('deploy.upload');
    });

    it('a person with no role in the team is refused before anything runs', async () => {
      script({ response: 'never' });
      const res = await ask('nobody', [{ role: 'user', text: 'Anything?' }]);
      expect(res.status).toBe(403);
      expect(modelCalls).toEqual([]);
    });

    it('a spent budget ends the turn on a budget notice, with no model call', async () => {
      const dash = await host.getScope(people.viewer, tenant, dashScope);
      for (let i = 0; i < EXPLANATION_LIMITS.perPersonPerDay; i++) {
        await dash.invoke('dashboard/reserve-explanation', { subject: `finding:filler-${i}` });
      }
      script({ response: 'never' });
      const evs = await events(ask('viewer', [{ role: 'user', text: 'Anything?' }]));
      expect(evs.map((e) => e.t)).toEqual(['user-message', 'turn-start', 'budget-notice', 'turn-finish']);
      expect(evs.at(-1)).toMatchObject({ reason: 'budget' });
      expect(modelCalls).toEqual([]);
    });

    it('a model that fails ends the turn on an error the person can read, and the call still counts', async () => {
      script(new Error('upstream 529 at account 8cbb'));
      const evs = await events(ask('viewer', [{ role: 'user', text: 'Anything?' }]));
      expect(evs.at(-1)).toMatchObject({ t: 'turn-error', code: 'model_unavailable' });
      expect(JSON.stringify(evs)).not.toContain('8cbb');
      expect((await ok(as('viewer', 'GET', '/explanations'))).budget!.person.used).toBe(1);
    });

    it('a model that keeps calling tools is stopped after its steps', async () => {
      script(...Array.from({ length: 10 }, (_, i) => ({ response: '', tool_calls: [{ id: `call_${i}`, name: 'list_apps', arguments: {} }] })));
      await ask('viewer', [{ role: 'user', text: 'Loop.' }]);
      expect(modelCalls).toHaveLength(ASK_MAX_STEPS);
    });

    it('refuses a conversation that does not end with a question, before anything runs', async () => {
      script({ response: 'never' });
      const res = await ask('viewer', [{ role: 'user', text: 'Hi' }, { role: 'assistant', text: 'Hello' }]);
      expect(res.status).toBe(400);
      expect(modelCalls).toEqual([]);
    });

    it('with the flag off, asking is refused and nothing is called', async () => {
      env.AI_EXPLANATIONS = undefined;
      script({ response: 'never' });
      expect((await ask('viewer', [{ role: 'user', text: 'Anything?' }])).status).toBe(409);
      expect(modelCalls).toEqual([]);
    });
  });
});
