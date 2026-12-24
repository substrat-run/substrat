import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, tenantId, type BuilderTurn } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { builderTurnsService, createControlPlaneApi, DEV_ACTOR_HEADER, mintPushToken, pushActorFor, pushTokenBuilderAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';

const turn: BuilderTurn = {
  id: '01JZ0000000000000000TURN01',
  turnId: 'T1',
  tenantId: 'TEAM1',
  projectId: 'P1',
  projectName: 'Our Lists',
  threadId: 'TH1',
  firstSeq: 1,
  lastSeq: 2,
  model: 'anthropic:claude-opus-5',
  phaseStart: 'model',
  phaseEnd: 'model',
  outcome: 'done',
  failure: null,
  gatesOk: false,
  redGates: [{ name: 'model-emit', status: 'failed', line: 'model-diff: spec/model.ts could not be imported' }],
  repairs: 2,
  truncated: false,
  commitSha: 'cfe7cd60',
  inputTokens: 100,
  outputTokens: 10,
  startedAt: '2026-11-03T14:30:00.000Z',
  endedAt: '2026-11-03T14:31:00.000Z',
};

describe('builder turns, relayed for the console', () => {
  let root: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const secret = 'builder-turns-test';
  /** The builder's side of the binding: what it was asked, and what it answers. */
  const builder = vi.fn<(request: Request) => Promise<Response>>();
  const asStaff = { [DEV_ACTOR_HEADER]: staff };

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'builder-turns-'));
    host = new SqliteScopeHost({ dir: root });
    await host.admin.createTenant(staff, { id: tenant, slug: 'acme', name: 'Acme' });
    builder.mockReset();
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: pushTokenBuilderAuth(secret),
      builderTurns: builderTurnsService({ fetch: builder }, 'service-token'),
    });
  });
  afterEach(async () => {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('reads the list and one turn for staff, and refuses a builder credential before asking the builder', async () => {
    builder.mockImplementation(async (request) =>
      new URL(request.url).pathname === '/internal/turns'
        ? Response.json({ entries: [turn], nextCursor: null })
        : Response.json({ turn, events: [{ id: 1, t: 'user-message', text: 'Build it' }], cut: false }),
    );

    const list = await app.request('/builder-turns?troubled=true&redGate=model-emit&actor=ignored', { headers: asStaff });
    expect(list.status, await list.clone().text()).toBe(200);
    expect(await list.json()).toEqual({ entries: [turn], nextCursor: null });
    const asked = builder.mock.calls[0]![0];
    expect(asked.headers.get('x-service-token')).toBe('service-token');
    expect(new URL(asked.url).search).toBe('?redGate=model-emit&troubled=true');

    const one = await app.request('/builder-turns/T1', { headers: asStaff });
    expect(await one.json()).toMatchObject({ turn: { turnId: 'T1' }, events: [{ t: 'user-message' }] });

    const token = await mintPushToken(secret, { actor: await pushActorFor(tenant), tenantId: tenant, tenantSlug: 'acme' });
    builder.mockClear();
    expect((await app.request('/builder-turns', { headers: { 'x-service-token': token } })).status).toBe(403);
    expect((await app.request('/builder-turns/T1', { headers: { 'x-service-token': token } })).status).toBe(403);
    expect(builder).not.toHaveBeenCalled();
  });

  it('answers 404 for a turn the builder does not hold, and 502 for an answer in a shape it does not know', async () => {
    builder.mockResolvedValueOnce(Response.json({ type: 'about:blank', detail: 'no such turn' }, { status: 404 }));
    expect((await app.request('/builder-turns/T9', { headers: asStaff })).status).toBe(404);

    builder.mockResolvedValueOnce(Response.json({ entries: [{ turnId: 'T1' }], nextCursor: null }));
    expect((await app.request('/builder-turns', { headers: asStaff })).status).toBe(502);
  });

  it("relays a staff erasure of one person's studio messages: a dry run by default, and the staff actor with an erasure", async () => {
    const answer = {
      dryRun: true,
      runId: null,
      projects: [{ projectId: 'P1', tenantId: 'TEAM1', threads: 1, messages: 2, historyEntries: 2, titles: 1 }],
      unattributed: { messages: 3, historyEntries: 1, titles: 0 },
      erased: { threads: 0, messages: 0, historyEntries: 0, titles: 0 },
      agents: { visited: 1, busy: 0, failed: 0 },
      agentsNext: null,
      more: false,
    };
    builder.mockImplementation(async () => Response.json(answer));
    const post = (body: unknown, headers: Record<string, string> = asStaff) =>
      app.request('/builder-erasures', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });

    const dry = await post({ subject: 'auth0|anna' });
    expect(dry.status, await dry.clone().text()).toBe(200);
    expect(await dry.json()).toEqual(answer);
    const asked = builder.mock.calls[0]![0];
    expect(new URL(asked.url).pathname).toBe('/internal/sender-erasure');
    expect(asked.headers.get('x-service-token')).toBe('service-token');
    expect(asked.headers.get('x-substrat-actor')).toBe(staff);
    expect(await asked.json()).toEqual({ subject: 'auth0|anna', apply: false });

    builder.mockClear();
    builder.mockImplementation(async () =>
      Response.json({ ...answer, dryRun: false, runId: 'RUN1', erased: { threads: 1, messages: 2, historyEntries: 2, titles: 1 }, more: true, agentsNext: 'ab12' }),
    );
    await post({ subject: 'auth0|anna', apply: true, agentsAfter: 'ab01' });
    expect(await builder.mock.calls[0]![0].json()).toEqual({ subject: 'auth0|anna', apply: true, agentsAfter: 'ab01' });

    // One admin-log row per run, the dry run included: who asked and how much, never whom.
    const rows = await host.admin.auditLog(staff, { action: 'eraseBuilderSender' });
    expect(rows.map((r) => [r.actor, r.tenantId, r.after])).toEqual([
      [staff, null, { runId: null, dryRun: true, projects: 1, threads: 1, messages: 2, historyEntries: 2, titles: 1, unattributed: answer.unattributed, agents: answer.agents, more: false }],
      [staff, null, { runId: 'RUN1', dryRun: false, projects: 1, threads: 1, messages: 2, historyEntries: 2, titles: 1, unattributed: answer.unattributed, agents: answer.agents, more: true }],
    ]);
    expect(JSON.stringify(rows)).not.toContain('anna');

    builder.mockClear();
    expect((await post({ apply: true })).status).toBe(400);
    const token = await mintPushToken(secret, { actor: await pushActorFor(tenant), tenantId: tenant, tenantSlug: 'acme' });
    expect((await post({ subject: 'auth0|anna', apply: true }, { 'x-service-token': token })).status).toBe(403);
    expect(builder).not.toHaveBeenCalled();
  });
});
