import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid, type ExecutorOwed } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { registerDashboardMembership } from '../src/membership.js';
import { membershipCopiesOwedPage, redriveOwedCopy, type MembershipCopiesOwedAnswer } from '../src/scope-membership-owed.js';

/**
 * `GET /api/internal/scope-membership-owed` (#1343 step 3, K-82): the read the switch-off step waits
 * on. Driven through the WORKER. The SQLite host underneath stands for the team scopes and the
 * sweeper, whose roles are their own and which deliver the copies. The host the worker builds is a
 * view of it that declares and mounts only what the worker asked for, as a fresh host per request does.
 */
const shared = vi.hoisted(() => ({
  host: null as unknown,
  /** The Cloudflare host's re-drive, which the SQLite host has no twin of: held to what it is asked. */
  redrive: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true),
  /** Rows the owed read answers instead of the host's own: a copy that gave up. */
  owed: null as unknown[] | null,
}));

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: () => class {},
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  ControlPlaneDO: class {},
  CloudflareScopeHost: class {
    constructor(options: { ownRoles?: boolean }) {
      const mounted = new Set<string>();
      return new Proxy(shared.host as object, {
        get(t, key) {
          if (key === 'registerModule') return () => undefined;
          if (key === 'declaresOwnRoles') return () => options.ownRoles === true;
          if (key === 'registerExecutor') return (id: string) => void mounted.add(id);
          if (key === 'retryOwnExecutorDeliveryLocal') return shared.redrive;
          const v = Reflect.get(t, key) as unknown;
          if (typeof v !== 'function') return v;
          return (...a: unknown[]) => {
            if (key === 'executorOwed' && !mounted.has(a[2] as string)) throw new Error(`no executor '${String(a[2])}' is registered on this host`);
            if (key === 'executorOwed' && shared.owed) return Promise.resolve(shared.owed);
            return (v as (...x: unknown[]) => unknown).apply(t, a);
          };
        },
      });
    }
  },
}));

const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

const TOKEN = 'convert-credential';
const ON = { SCOPE_MEMBERSHIP_CONVERT_TOKEN: TOKEN, DASHBOARD_SCOPE_MEMBERSHIP: 'on' };
const OFF = { SCOPE_MEMBERSHIP_CONVERT_TOKEN: TOKEN };

let dir: string;
let host: SqliteScopeHost;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'substrat-scope-membership-owed-'));
  host = new SqliteScopeHost({ dir, ownRoles: true });
  for (const m of MODULES) host.registerModule(m);
  registerDashboardMembership(host, { ownRoles: true });
  shared.host = host;
  shared.owed = null;
  shared.redrive.mockClear();
});

afterEach(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A team made with the switch on: its owner's seat at the scope records a write that owes a copy. */
async function team(): Promise<{ id: TenantId; scope: ScopeId }> {
  const id = tenantId.parse(ulid());
  const scope = scopeId.parse(ulid());
  await provisionDashboard(host, { tenantId: id, scopeId: scope, owner: principalId.parse(ulid()), slug: `t-${id.slice(-6).toLowerCase()}`, name: 'Team' });
  return { id, scope };
}

const read = (env: Record<string, unknown>, authorization: string | null = `Bearer ${TOKEN}`) =>
  app.request('/api/internal/scope-membership-owed', { headers: authorization ? { authorization } : {} }, { SCOPE: {}, CONTROL_PLANE: {}, ...env });
const answer = async (env: Record<string, unknown>): Promise<MembershipCopiesOwedAnswer> => {
  const res = await read(env);
  expect(res.status).toBe(200);
  return (await res.json()) as MembershipCopiesOwedAnswer;
};

describe('GET /api/internal/scope-membership-owed (#1343 step 3)', () => {
  it('does not exist without the conversion’s credential', async () => {
    for (const [env, auth] of [
      [{}, `Bearer ${TOKEN}`],
      [OFF, null],
      [OFF, 'Bearer wrong'],
      [{ PROJECTION_RECONCILE_TOKEN: TOKEN }, `Bearer ${TOKEN}`],
    ] as const) {
      expect((await read(env, auth)).status).toBe(404);
    }
  });

  it('names a copy that has not landed, with the switch on and off alike, delivers nothing itself, and owes nothing once it lands', async () => {
    const { id, scope } = await team();
    const owed = [{ teamId: id, scopeId: scope, eventId: expect.any(String), attempts: 0, error: null, nextAttemptAt: null, state: 'waiting' }];
    const rest = { checked: 1, inactive: 0, noScope: [], failed: [], nextCursor: null };
    expect(await answer(ON)).toEqual({ switchOn: true, ...rest, owed });
    // Switched off with the copy still owed: the read must say so, not refuse or answer empty.
    expect(await answer(OFF)).toEqual({ switchOn: false, ...rest, owed });

    await host.drainDue(id, scope);
    expect(await answer(ON)).toEqual({ switchOn: true, ...rest, owed: [] });
  });
});

describe('POST /api/internal/scope-membership-redrive (#1343 step 3)', () => {
  const post = (env: Record<string, unknown>, body: unknown, authorization = `Bearer ${TOKEN}`) =>
    app.request(
      '/api/internal/scope-membership-redrive',
      { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(body) },
      { SCOPE: {}, CONTROL_PLANE: {}, ...env },
    );
  const dead: ExecutorOwed = { eventId: 'e-dead', attempts: 5, error: 'directory unavailable', nextAttemptAt: null };

  it('does not exist without the conversion’s credential, and takes one named copy', async () => {
    const { id } = await team();
    shared.owed = [dead];
    for (const [env, auth] of [[{ DASHBOARD_SCOPE_MEMBERSHIP: 'on' }, `Bearer ${TOKEN}`], [ON, 'Bearer wrong']] as const) {
      expect((await post(env, { teamId: id, eventId: 'e-dead' }, auth)).status).toBe(404);
    }
    expect((await post(ON, { teamId: id })).status).toBe(400);
    expect(shared.redrive).not.toHaveBeenCalled();
  });

  it('re-drives the membership copy alone, enrolled for the sweeper first, and writes who asked', async () => {
    const { id, scope } = await team();
    shared.owed = [dead];
    const steps: string[] = [];
    shared.redrive.mockImplementationOnce(async () => (steps.push('redrive'), true));
    const SWEEPER = { idFromName: () => 'sweeper', get: () => ({ noteScope: async (...at: unknown[]) => void steps.push(`enroll ${at.join('/')}`) }) };
    const res = await post({ ...ON, SWEEPER }, { teamId: id, eventId: 'e-dead' });
    expect(await res.json()).toMatchObject({ moved: true });
    expect(steps).toEqual([`enroll ${id}/${scope}`, 'redrive']);
    expect(shared.redrive.mock.calls).toEqual([[id, scope, 'e-dead', 'membership-copy']]);
    const rows = await host.admin.auditLog(platformActorId.parse(ulid()), { tenantId: id, action: 'redriveDelivery' });
    expect(rows.map((r) => r.after)).toEqual([{ eventId: 'e-dead', executorId: 'membership-copy', moved: true }]);
  });
});

describe('redriveOwedCopy', () => {
  const row = (eventId: string, over: Partial<ExecutorOwed>): ExecutorOwed => ({ eventId, attempts: 0, error: null, nextAttemptAt: null, ...over });
  it.each([
    ['the switch off', { switchOn: false }, 'dead', /switch is off/],
    ['a team with no dashboard scope', { dashboardScope: async () => null }, 'dead', /no dashboard scope/],
    ['a write whose copy landed', {}, 'landed', /owes no copy/],
    ['a copy never tried', {}, 'waiting', /is waiting/],
    ['a copy still retried', {}, 'retrying', /is retrying/],
  ])('moves nothing for %s', async (_case, over, eventId, why) => {
    const redrive = vi.fn(async () => true);
    const answer = await redriveOwedCopy(
      {
        switchOn: true,
        dashboardScope: async () => 's1',
        owed: async () => [row('dead', { attempts: 5, error: 'x' }), row('waiting', {}), row('retrying', { attempts: 1, error: 'x', nextAttemptAt: '2026-12-19T00:00:00.000Z' })],
        redrive,
        ...over,
      },
      { teamId: 't1', eventId },
    );
    expect(answer).toEqual({ moved: false, why: expect.stringMatching(why) });
    expect(redrive).not.toHaveBeenCalled();
  });
});

describe('membershipCopiesOwedPage', () => {
  it('tells a copy that gave up from one that retries, and a team that did not answer from one that owes nothing', async () => {
    const row = (eventId: string, over: Partial<ExecutorOwed>): ExecutorOwed => ({ eventId, attempts: 0, error: null, nextAttemptAt: null, ...over });
    const scopes: Record<string, readonly ExecutorOwed[] | null> = {
      t1: [row('e1', {}), row('e2', { attempts: 2, error: 'unavailable', nextAttemptAt: '2026-12-18T00:00:00.000Z' }), row('e3', { attempts: 5, error: 'unavailable' })],
      t2: [],
      t3: null,
    };
    const page = await membershipCopiesOwedPage(
      {
        switchOn: true,
        teams: async () => [
          { id: 't1', status: 'active' },
          { id: 't2', status: 'active' },
          { id: 't3', status: 'active' },
          { id: 't4', status: 'active' },
          { id: 't5', status: 'deleting' },
        ],
        dashboardScope: async (id) => (id === 't4' ? null : `s-${id}`),
        owed: async (id) => scopes[id] ?? Promise.reject(new Error('scope unavailable')),
      },
      { limit: 5 },
    );
    expect(page).toMatchObject({ checked: 2, inactive: 1, noScope: ['t4'], failed: [{ teamId: 't3', detail: 'scope unavailable' }], nextCursor: 't5' });
    expect(page.owed.map((o) => [o.teamId, o.scopeId, o.eventId, o.state])).toEqual([
      ['t1', 's-t1', 'e1', 'waiting'],
      ['t1', 's-t1', 'e2', 'retrying'],
      ['t1', 's-t1', 'e3', 'gave-up'],
    ]);
  });
});
