import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, scopeId, tenantId, type Scope } from '@substrat-run/contracts';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import { ControlPlaneError, createControlPlaneApi, DEV_ACTOR_HEADER, erasePersonAtScope, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { settleAppMachineClient, type AppMachineClientDeps } from '../src/app-machine-client.js';
import { AUDITED_CALL_DEADLINE_MS } from '../src/vertical-client.js';
import { removeManagedSignIn, unlistManagedTenant, type ManagedSignInDeps } from '../src/managed-sign-in.js';
import { registerManagedSignIn } from '../src/platform-drain.js';
import { changePeople, deliverSettings, ISSUER_MOVING, SCOPE_MOVING, SIGN_IN_DELIVERY_DEADLINE_MS, seatInstance, UNDER_MARK_MS, whileNotMoving } from '../src/sign-in-record.js';
import { lex } from '../../../tools/bare-regexp.mjs';

/**
 * Every delivery to an app, and every change to its people, runs while the app is not being moved, and goes to the
 * script it runs on then (`deliverSettings`, `changePeople`).
 */
const actor = platformActorId.parse(ulid());
const newTenant = () => tenantId.parse(ulid());
const newScope = () => scopeId.parse(ulid());

/** A directory that marks scopes: those in `moving` are given no mark, and what each is bound to is `v2` after a move. */
function directory() {
  const moving = new Set<string>();
  const moved = new Set<string>();
  const open = new Set<string>();
  const marks: string[] = [];
  return {
    moving, moved, open, marks,
    admin: {
      markScopeSettings: async (_a: unknown, _t: unknown, s: string) => {
        if (moving.has(s)) return null;
        const mark = `settings:${ulid()}`;
        open.add(mark);
        marks.push(s);
        return { mark, versionId: moved.has(s) ? 'v2' : null, servingRef: null };
      },
      releaseScopeSettings: async (_a: unknown, _t: unknown, _s: unknown, mark: string) => void open.delete(mark),
    } as unknown as Pick<HostAdmin, 'markScopeSettings' | 'releaseScopeSettings'>,
  };
}

describe('every call that writes to an app goes through the one door', () => {
  const WRITES = new Set(['configureInstance', 'inviteMember', 'changeMemberRole', 'removeMember', 'takeBackRoleSeat', 'transferOwner', 'mintOwnerClaim', 'erasePerson', 'provisionInstance', 'reconcileInstance', 'seatEnvironment',
    'ensureManagedClient', 'removeManagedClient', 'pauseManagedClient', 'ensureStudioClient', 'removeStudioClient', 'ensureMachineClient', 'removeMachineClient',
    'pauseMachineClient', 'mintPreviewClient', 'retirePreviewClients', 'startIssuerRewind', 'settleIssuerRewind', 'endIssuerRewind']);
  const DOORS = new Set(['deliverSettings', 'changePeople', 'changeClients', 'atIssuer', 'auditedMemberChange', 'seatInstance', 'reconcileThenReassert']);
  /** Clients of the control plane's own HTTP routes: the route they reach is the one that marks. */
  const OVER_HTTP = ['tenant-plane.ts', 'person-install.ts', 'app-install.ts'];

  /** `file:line: name` of every write in `source` that is not inside the brackets of a door's call. */
  function pastTheDoor(name: string, source: string): string[] {
    const tokens = lex(source) as { kind: string; text: string; line: number }[];
    const found: string[] = [];
    const open: boolean[] = [];
    tokens.forEach(({ kind, text, line }, i) => {
      if (kind === 'punct' && text === '(') open.push(tokens[i - 1]?.kind === 'word' && DOORS.has(tokens[i - 1]!.text));
      else if (kind === 'punct' && text === ')') open.pop();
      else if (kind === 'word' && WRITES.has(text) && tokens[i + 1]?.text === '(' && ['.', '?.'].includes(tokens[i - 1]?.text ?? '') && !open.includes(true)) {
        found.push(`${name}:${line}: ${text}`);
      }
    });
    expect(open).toEqual([]);
    return found;
  }

  it('and one that does not is named', () => {
    const past = ['../src', '../../../apps/control-plane/src'].flatMap((dir) => {
      const src = join(__dirname, dir);
      const files = readdirSync(src).filter((f) => f.endsWith('.ts') && !f.includes('.generated.') && !OVER_HTTP.includes(f));
      return files.flatMap((f) => pastTheDoor(f, readFileSync(join(src, f), 'utf8')));
    });
    expect(past).toEqual([]);
    expect(pastTheDoor('a.ts', 'await client.configureInstance({});\nawait changePeople(d, t, s, at, (i) => i.removeMember({}));\nawait whileNotMoving(d, t, s, () => client.erasePerson({}));')).toEqual(['a.ts:1: configureInstance', 'a.ts:3: erasePerson']);
  });
});

describe('deliverSettings', () => {
  const [t, s] = [newTenant(), newScope()];
  const entries = [{ key: 'GREETING', value: 'hi' }];

  it('takes no mark to ask what an instance enforces, one to deliver, and one to remove', async () => {
    const d = directory();
    const deps = { admin: d.admin, actor, moveWaitMs: 0 };
    const seen: number[] = [];
    await deliverSettings(deps, t, s, [], async (ms) => seen.push(ms()));
    expect(d.marks).toEqual([]);
    await deliverSettings(deps, t, s, entries, async (ms) => seen.push(ms()));
    await deliverSettings(deps, t, s, [], async (ms) => seen.push(ms()), { removes: true });
    expect([d.marks.length, d.open.size]).toEqual([2, 0]);
    expect(seen).toEqual([SIGN_IN_DELIVERY_DEADLINE_MS, SIGN_IN_DELIVERY_DEADLINE_MS, SIGN_IN_DELIVERY_DEADLINE_MS]);
  });

  it('keeps the mark of a call that timed out, which may still be carried out, and releases one the app refused', async () => {
    for (const [status, left] of [[504, 1], [0, 1], [500, 1], [422, 0], [501, 0]] as const) {
      const d = directory();
      await expect(deliverSettings({ admin: d.admin, actor }, t, s, entries, async () => { throw new ControlPlaneError(status, 'no'); })).rejects.toMatchObject({ status });
      expect([status, d.open.size]).toEqual([status, left]);
    }
  });

  it('under a mark already held takes no second one, even once a move waits, and stays inside its time', async () => {
    const d = directory();
    const deps = { admin: d.admin, actor, moveWaitMs: 0 };
    let ms = 0;
    await whileNotMoving(deps, t, s, async (under) => {
      d.moving.add(s);
      expect(under!.until - Date.now()).toBeLessThanOrEqual(UNDER_MARK_MS);
      await deliverSettings({ ...deps, under: { ...under!, until: Date.now() + 1_000 } }, t, s, entries, async (deadline) => { ms = deadline(); });
      await expect(deliverSettings({ ...deps, under: { ...under!, until: Date.now() } }, t, s, entries, async (deadline) => { deadline(); ms = -1; })).rejects.toMatchObject({ status: 503 });
    });
    expect(d.marks).toHaveLength(1);
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThanOrEqual(1_000);
  });
});

describe('no call starts that could go on past its mark', () => {
  const [t, s] = [newTenant(), newScope()];
  const entries = [{ key: 'GREETING', value: 'hi' }];
  let now = 0;
  beforeEach(() => {
    now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => void vi.restoreAllMocks());

  it('a settings delivery gets only what is left once its instance is found', async () => {
    const d = directory();
    const deps = { admin: d.admin, actor };
    const seen: number[] = [];
    const found = (after: number) => deliverSettings(deps, t, s, entries, async (deadlineMs) => {
      now += after;
      seen.push(deadlineMs());
    });
    await found(20_000);
    await found(30_000);
    await expect(found(UNDER_MARK_MS)).rejects.toMatchObject({ status: 503 });
    expect(seen).toEqual([45_000, 40_000]);
  });

  it("a change to an app's people is not sent with less than its own deadline left, and frees the scope", async () => {
    const d = directory();
    const sent: number[] = [];
    const change = (after: number) => changePeople({ admin: d.admin, actor }, t, s, async () => { now += after; }, async () => sent.push(after));
    await change(UNDER_MARK_MS - AUDITED_CALL_DEADLINE_MS);
    await expect(change(UNDER_MARK_MS - AUDITED_CALL_DEADLINE_MS + 1)).rejects.toMatchObject({ status: 409 });
    expect(sent).toEqual([10_000]);
    expect(d.open.size).toBe(0);
  });

  it('counts from before the mark was asked for, so a slow directory leaves less time and never more', async () => {
    const d = directory();
    const slow = { ...d.admin, markScopeSettings: async (...a: [never, never, never]) => { now += 5_000; return d.admin.markScopeSettings!(...a); } };
    const until = await whileNotMoving({ admin: slow, actor }, t, s, async (mark) => mark!.until);
    expect(until).toBe(1_000_000 + UNDER_MARK_MS);
  });
});

describe('the routes, while an app is being moved', () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const [t, s] = [newTenant(), newScope()];
  const d = directory();
  let dir: string;
  let host: SqliteScopeHost;
  let plane: ReturnType<typeof createControlPlaneApi>;
  const calls: string[] = [];
  const running = (at: string) => ({
    configureInstance: async () => { calls.push(`${at} configure`); return { enforces: [] }; },
    transferOwner: async () => { calls.push(`${at} transfer`); return { outcome: 'transferred', fromRevoked: true }; },
    takeBackRoleSeat: async (b: { principal: string; roleKey: string }) => { calls.push(`${at} take-back`); return { principal: b.principal, roleKey: b.roleKey }; },
    mintOwnerClaim: async () => { calls.push(`${at} claim`); return { claimUrl: 'https://todo.acme.test/claim' }; },
  }) as unknown as VerticalClient;
  const [before, after] = [running('old'), running('new')];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-settings-delivery-'));
    host = new SqliteScopeHost({ dir });
    Object.assign(host.admin, d.admin);
    plane = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVertical: async () => (d.moved.has(s) ? after : before),
      settingsMoveWaitMs: 300,
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'todo' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.bindHostname(staff, { hostname: 'todo.acme.test', tenantId: t, scopeId: s, surface: 'app', region: null, canonical: true });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    d.moving.clear();
    d.moved.clear();
    calls.length = 0;
  });

  const post = (path: string, body: unknown = {}) =>
    plane.request(`/tenants/${t}/scopes/${s}/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const [from, to] = [ulid(), ulid()];
  const ROUTES: [string, string, unknown][] = [
    ['configure', 'configure', { entries: [{ key: 'GREETING', value: 'hi' }] }],
    ['owner-transfer', 'transfer', { from, to }],
    ['role-seats/take-back', 'take-back', { principal: from, roleKey: 'member' }],
    ['owner-claim', 'claim', {}],
  ];

  it.each(ROUTES)('%s waits for the move and goes to the script the app runs on then', async (path, name, body) => {
    d.moving.add(s);
    const done = post(path, body);
    setTimeout(() => { d.moved.add(s); d.moving.delete(s); }, 50);
    expect((await done).status).toBeLessThan(300);
    expect(calls).toEqual([`new ${name}`]);
  });

  it.each(ROUTES)('%s is refused with a 409 when the move goes on, and the app was not asked', async (path, _name, body) => {
    d.moving.add(s);
    const refused = await post(path, body);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ detail: SCOPE_MOVING });
    expect(calls).toEqual([]);
  });
});

describe('seatInstance', () => {
  const found = (status = 'active', verticalVersionId: string | null = null) =>
    ({ id: newScope(), tenantId: newTenant(), status, verticalVersionId, servingRef: null }) as unknown as Scope;

  it.each(['provision', 'reconcile'] as const)('a %s waits for a move and is refused while it goes on, and goes nowhere for an app that moved', async (kind) => {
    const d = directory();
    const deps = { admin: d.admin, actor, moveWaitMs: 0 };
    const scope = found();
    const sent: string[] = [];
    const seat = () => seatInstance(deps, scope, kind, async () => void sent.push(kind));
    d.moving.add(scope.id);
    await expect(seat()).rejects.toMatchObject({ status: 409, message: SCOPE_MOVING });
    d.moving.clear();
    d.moved.add(scope.id);
    await expect(seat()).rejects.toMatchObject({ status: 409 });
    expect([sent, d.open.size]).toEqual([[], 0]);
    d.moved.clear();
    await seat();
    expect([sent, d.open.size]).toEqual([[kind], 0]);
  });

  it('a provision of an app in use ends inside its mark, and one nobody answered keeps the mark; a first one and a reconcile do neither', async () => {
    const seen: unknown[] = [];
    for (const [kind, status] of [['provision', 'active'], ['provision', 'provisioning'], ['reconcile', 'active']] as const) {
      const d = directory();
      await expect(seatInstance({ admin: d.admin, actor }, found(status), kind, async ({ deadlineMs }) => {
        seen.push([kind, status, deadlineMs === undefined ? null : deadlineMs > UNDER_MARK_MS - 5_000 && deadlineMs <= UNDER_MARK_MS]);
        throw new ControlPlaneError(504, 'no answer');
      })).rejects.toMatchObject({ status: 504 });
      seen.push(d.open.size);
    }
    expect(seen).toEqual([['provision', 'active', true], 1, ['provision', 'provisioning', null], 1, ['reconcile', 'active', null], 0]);
  });
});

describe('a person erased from an app that is being moved', () => {
  it('is not erased and not counted, stays owed for a reason that passes, and the next try goes where the app runs then', async () => {
    const d = directory();
    const [t, s] = [newTenant(), newScope()];
    const calls: string[] = [];
    const erase = erasePersonAtScope({
      admin: {
        ...d.admin,
        getScopeRecord: async () => ({ id: s, tenantId: t, verticalVersionId: d.moved.has(s) ? 'v2' : null, servingRef: null }) as unknown as Scope,
        bumpScopeErasureEpoch: async () => void calls.push('epoch'),
      } as unknown as Parameters<typeof erasePersonAtScope>[0]['admin'],
      actor,
      moveWaitMs: 0,
      deploymentOf: async (scope) => ({ erasePerson: async () => void calls.push(`erased at ${scope.verticalVersionId}`) }) as unknown as VerticalClient,
    });
    d.moving.add(s);
    // Not `door-missing`: that waits for another version of the app.
    await expect(erase({ tenantId: t, scopeId: s }, 'p')).rejects.toThrow(new RegExp(`^${SCOPE_MOVING}`));
    expect(calls).toEqual([]);
    d.moving.clear();
    d.moved.add(s);
    await erase({ tenantId: t, scopeId: s }, 'p');
    expect(calls).toEqual(['erased at v2', 'epoch']);
  });

  it('is erased where the app runs now when it moved between the read of its scope and the mark', async () => {
    const d = directory();
    const [t, s] = [newTenant(), newScope()];
    const calls: string[] = [];
    await erasePersonAtScope({
      admin: {
        ...d.admin,
        markScopeSettings: async (...a: [never, never, never]) => { d.moved.add(s); return d.admin.markScopeSettings!(...a); },
        getScopeRecord: async () => ({ id: s, tenantId: t, verticalVersionId: d.moved.has(s) ? 'v2' : 'v1', servingRef: null }) as unknown as Scope,
        bumpScopeErasureEpoch: async () => void calls.push('epoch'),
      } as unknown as Parameters<typeof erasePersonAtScope>[0]['admin'],
      actor,
      deploymentOf: async (scope) => ({ erasePerson: async () => void calls.push(`erased at ${scope.verticalVersionId}`) }) as unknown as VerticalClient,
    })({ tenantId: t, scopeId: s }, 'p');
    expect(calls).toEqual(['erased at v2', 'epoch']);
  });
});

describe('a secret made for an app', () => {
  it.each([['the app', 0, SCOPE_MOVING], ['its auth-server', 1, ISSUER_MOVING]] as const)('is not made while %s is being moved, at an issuer or by a rotation, so the one the app holds stays good', async (_what, which, message) => {
    const d = directory();
    const [t, app, issuer] = [newTenant(), newScope(), newScope()];
    const held = [app, issuer][which]!;
    d.moving.add(held);
    const made: string[] = [];
    const client = {
      ensureManagedClient: async () => (made.push('managed'), { clientId: 'c', clientSecret: 'x' }),
      ensureMachineClient: async () => (made.push('machine'), { clientId: 'm', scopes: ['a:read'], withheld: [] }),
      configureInstance: async () => ({ enforces: [] }),
    } as unknown as VerticalClient;
    await expect(registerManagedSignIn(
      { host: { admin: d.admin as HostAdmin }, actor, moveWaitMs: 0 },
      { issuer: 'https://auth.acme.test', tenantId: t, scopeId: issuer, client, clientAt: async () => client },
      { tenantId: t, scopeId: app, hostname: 'todo.acme.test', name: 'Todo', verticalAt: async () => client },
    )).rejects.toMatchObject({ status: 409, message });

    const scopes = new Map([app, issuer].map((id) => [id as string, {
      id, tenantId: t, status: 'active', name: 'Todo', vertical: id === app ? 'todo' : 'auth-server', verticalVersionId: 'v1', servingRef: null, parentScopeId: null,
    } as unknown as Scope]));
    const deps = {
      admin: {
        ...d.admin,
        getTenant: async () => ({ id: t, status: 'active' }),
        listVerticals: async () => [{ slug: 'auth-server', provides: ['oidc-issuer'] }],
        resolveHostname: async () => ({ tenantId: t, scopeId: issuer, verticalSlug: 'auth-server' }),
        getScopeRecord: async (_a: unknown, _t: unknown, id: string) => scopes.get(id),
        scopeSignIn: async () => ({ issuer: 'https://auth.acme.test', clientId: 'c' }),
        verticalServing: async () => null,
        versionManifest: async () => JSON.stringify({ issuerScopes: ['a:read'], registry: { issuerScopes: ['a:read'] } }),
      },
      actor,
      moveWaitMs: 0,
      resolveVerticalForScope: async () => client,
    } as unknown as AppMachineClientDeps;
    await expect(settleAppMachineClient(deps, t, app, { rotate: true })).rejects.toMatchObject({ status: 409, message });
    expect([made, d.open.size]).toEqual([[], 0]);
    // A settle that has nothing to deliver marks the auth-server alone.
    d.moving.delete(issuer);
    const marked = d.marks.length;
    expect(await settleAppMachineClient(deps, t, app)).toMatchObject({ status: 'ensured', delivered: false });
    expect([made, d.marks.slice(marked)]).toEqual([['machine'], [issuer]]);
  });
});

describe('a tenant taken off its manager’s auth servers', () => {
  it('is told to every one that is not being moved, and the one that is is named for the retry', async () => {
    const d = directory();
    const [manager, t] = [newTenant(), newTenant()];
    const issuers = [newScope(), newScope(), newScope()];
    d.moving.add(issuers[0]!);
    const told: string[] = [];
    const deps = {
      admin: {
        ...d.admin,
        getTenant: async () => ({ id: t, provisionedByTenant: manager }),
        listVerticals: async () => [{ slug: 'auth-server', provides: ['oidc-issuer'] }],
        listScopes: async () => issuers.map((id) => ({ id, tenantId: manager, verticalVersionId: null, servingRef: null })),
      },
      actor,
      moveWaitMs: 0,
      resolveVerticalForScope: async (scope: Scope) => ({ configureInstance: async () => void told.push(scope.id) }) as unknown as VerticalClient,
    } as unknown as ManagedSignInDeps;
    await expect(unlistManagedTenant(deps, t)).rejects.toMatchObject({ failed: [{ issuerScopeId: issuers[0], reason: SCOPE_MOVING }] });
    expect(told).toEqual(issuers.slice(1));
  });

  it('has its client removed at every one that is not being moved, and is owed the removal where the one that was runs then', async () => {
    const d = directory();
    const [manager, t, app] = [newTenant(), newTenant(), newScope()];
    const issuers = [newScope(), newScope()];
    d.moving.add(issuers[0]!);
    const removed: string[] = [];
    const row = (id: string) => ({ id, tenantId: manager, verticalVersionId: null, servingRef: null });
    const deps = {
      admin: {
        ...d.admin,
        getTenant: async () => ({ id: t, provisionedByTenant: manager }),
        listVerticals: async () => [{ slug: 'auth-server', provides: ['oidc-issuer'] }],
        listScopes: async () => issuers.map(row),
        getScopeRecord: async (_a: unknown, _t: unknown, id: string) => (id === app ? undefined : { ...row(id), verticalVersionId: 'v2' }),
      },
      actor,
      moveWaitMs: 0,
      resolveVerticalForScope: async (scope: Scope) => {
        const runs = scope.verticalVersionId ?? 'v1';
        return {
          removeManagedClient: async () => (removed.push(`${scope.id} ${runs}`), { removed: 'c' }),
          removeStudioClient: async () => ({ removed: null }),
        } as unknown as VerticalClient;
      },
    } as unknown as ManagedSignInDeps;
    await expect(removeManagedSignIn(deps, t, app)).rejects.toMatchObject({ failed: [{ issuerScopeId: issuers[0], reason: ISSUER_MOVING }] });
    expect(removed).toEqual([`${issuers[1]} v1`]);

    // It was moved after the retry read it: found again once it is marked.
    d.moving.clear();
    d.moved.add(issuers[0]!);
    expect(await removeManagedSignIn(deps, t, app)).toMatchObject({ reached: issuers });
    expect(removed.slice(1)).toEqual([`${issuers[0]} v2`, `${issuers[1]} v1`]);
  });
});
