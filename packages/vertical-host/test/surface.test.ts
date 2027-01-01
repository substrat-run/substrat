import { createHash } from 'node:crypto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { NO_APPLICATION_DETAIL, PROBLEM_CONTENT_TYPE, permissionKey, projectedConnectionGrant, PLATFORM_SECRET_HEADER, RUNNING_VERSION_HEADER, SCOPE_DUE_HOST_KEY, SCOPE_DUMP_PAGE_MAX_BYTES, SCOPE_GATE_REASONS, jsonTables, substratError, WORLD_BUILD_FAILED } from '@substrat-run/contracts';
import { ATTACHMENT_TEXT_TAKE_MAX_ROWS, ORPHAN_SWEEP_UNLICENSED, ROLE_NOT_ON_SCOPE_TYPE, roleNotOnScopeType, scopeNotHeldRefusal, verifiedStream, type ByteBody } from '@substrat-run/kernel';
import { mountPlatformSurface, type VerticalScopeHost } from '../src/index.js';
import { registeredScopeSweepHost } from '../src/scope-sweep-host.js';

const SECRET = 'sekret';
// Valid 26-char ULIDs (Crockford base32 — no I/L/O/U).
const SCOPE = '01JZ0000000000000000SCP001';
const TENANT = '01JZ0000000000000000TEN001';
// Any principal — the denial filter takes the LOGICAL actor, not its stored JSON spelling.
const ACTOR_ULID = '01JZ0000000000000000PRN001';
const OWNER = '01JZ0000000000000000PRN001';
// The record whose history the #1235 read walks — any id; the route only forwards it.
const ENTITY = '01JZ0000000000000000WO0001';
const EVENT = '01JZ0000000000000000EVT001';

// #1686: the capability the fake scope holds, and the operator who revokes it.
const CAPABILITY = '01JZ0000000000000000CAP001';
const OPERATOR = '01JZ0000000000000000ACT001';
const LIVE_LINK = {
  id: CAPABILITY,
  mode: 'act',
  label: 'client review',
  mintedBy: OWNER,
  mintedAt: '2026-10-01T00:00:00.000Z',
  expiresAt: null,
  maxUses: null,
  uses: 2,
  lastUsedAt: '2026-10-02T00:00:00.000Z',
  revokedAt: null,
  entity: { entityType: 'folder', entityId: 'F1' },
  permissions: ['doc:read'],
  operations: null,
} as const;

type Env = { PLATFORM_SECRET: string };

/** A host whose methods all record their call and return a benign value — except the ones a
 *  test overrides to throw, exercising the error envelope. */
function fakeHost(overrides: Partial<VerticalScopeHost> = {}): VerticalScopeHost & { calls: string[] } {
  const calls: string[] = [];
  const note = <T>(name: string, v: T) => {
    calls.push(name);
    return v;
  };
  const base: VerticalScopeHost = {
    provisionScopeLocal: async () => note('provisionScopeLocal', undefined),
    restoreScopeLocal: async () => note('restoreScopeLocal', { tables: 3 }),
    markCopyLocal: async () => note('markCopyLocal', { marked: true }),
    clearCopyMarkLocal: async () => note('clearCopyMarkLocal', { cleared: true }),
    projectRolesLocal: async () => note('projectRolesLocal', undefined),
    exportScopeLocal: async () => note('exportScopeLocal', []),
    snapshotScopeLocal: async () => note('snapshotScopeLocal', { tables: 3 }),
    deleteScopeLocal: async () => note('deleteScopeLocal', undefined),
    migrationBookmarksLocal: async () => note('migrationBookmarksLocal', []),
    appliedMigrationsLocal: async () => note('appliedMigrationsLocal', []),
    // #1334: the drain's far end echoes what it was asked, like the reads around it.
    undrainedEventsLocal: async (_s: unknown, limit?: unknown) => note('undrainedEventsLocal', [{ limit }]) as never,
    markEventsDrainedLocal: async (_s: unknown, ids?: unknown, at?: unknown) =>
      note('markEventsDrainedLocal', (ids as string[]).length + (at === '2026-09-14T00:00:00.000Z' ? 0 : 1000)),
    // Answers 7 only when the instant arrives verbatim, so the route cannot quietly drop it.
    redrainEventsLocal: async (_s: unknown, before?: unknown) =>
      note('redrainEventsLocal', before === '2026-09-16T00:00:00.000Z' ? 7 : -1),
    // #1545: the read-only half, on the same "only with the exact instant" rule. 11, so a
    // reply that came from the reopen above is recognisable as the wrong verb.
    redrainCountLocal: async (_s: unknown, before?: unknown) =>
      note('redrainCountLocal', before === '2026-09-16T00:00:00.000Z' ? 11 : -1),
    pruneDrainedEventsLocal: async (_s: unknown, before?: unknown, limit?: unknown) =>
      note('pruneDrainedEventsLocal', before === '2026-09-16T00:00:00.000Z' && limit === 500 ? 3 : -1),
    loadMarkerLocal: async () => note('loadMarkerLocal', { loadStamp: 'st', revision: null }),
    // #5260
    exportAttachmentTextPageLocal: async () => note('exportAttachmentTextPageLocal', { rows: [], next: null }),
    takeAttachmentTextLocal: async () => note('takeAttachmentTextLocal', { taken: 0, marker: { loadStamp: 's', revision: '1' } }),
    keptCopyLocal: async () => note('keptCopyLocal', { carriedTo: 'v2-script', keptAt: '2026-10-03T00:00:00.000Z', revision: '4' }),
    releaseKeptCopyLocal: async (_s: unknown, revision?: unknown, _copy?: unknown, stamp?: unknown, mark?: { keptAt: string }) =>
      note('releaseKeptCopyLocal', revision === '9' || (stamp === 'st' && mark?.keptAt === 'then') ? ({ released: true } as const) : ({ refused: 'changed' } as const)),
    discardKeptCopyLocal: async (_s: unknown, revision?: unknown) =>
      note('discardKeptCopyLocal', revision === '9' ? ({ discarded: true } as const) : ({ refused: 'changed' } as const)),
    // #1722: refuses unless the stamp and the tombstone arrive verbatim.
    wipeCarriedLocal: async (_s: unknown, stamp?: unknown, away?: unknown) =>
      note(
        'wipeCarriedLocal',
        stamp === 'stamp-1' && JSON.stringify(away) === JSON.stringify({ to: 'v2-script', at: '2026-10-03T00:00:00.000Z' }),
      ),
    entityHistoryLocal: async (_s: unknown, input?: unknown) =>
      note('entityHistoryLocal', { entries: [input], nextCursor: null }) as never,
    facetEventsLocal: async (_s: unknown, input?: unknown) =>
      note('facetEventsLocal', { buckets: [{ value: JSON.stringify(input), count: 1 }], erased: 0, total: 1, truncated: false }) as never,
    // #1237: echoes the parsed input back, like the two around it — the point of this
    // surface suite is that the route parses and forwards, not what the walk answers.
    eventCauseLocal: async (_s: unknown, input?: unknown) =>
      note('eventCauseLocal', { chain: [], terminal: JSON.stringify(input) }) as never,
    eventEffectsLocal: async (_s: unknown, input?: unknown) =>
      note('eventEffectsLocal', { root: null, terminal: JSON.stringify(input), count: 0 }) as never,
    invocationEventsLocal: async (_s: unknown, input?: unknown) =>
      note('invocationEventsLocal', { events: [input], truncated: false }) as never,
    deadLettersLocal: async (_s: unknown, input?: unknown) =>
      note('deadLettersLocal', { entries: [input], nextCursor: null }) as never,
    lifecycleFlowLocal: async (_s: unknown, input?: unknown) => note('lifecycleFlowLocal', { echoed: input }) as never,
    operationSeriesLocal: async (_s: unknown, input?: unknown) => note('operationSeriesLocal', { echoed: input }) as never,
    rewindScopeLocal: async () => note('rewindScopeLocal', { rewindingTo: 'bm' }),
    introspectScopeTables: async () => note('introspectScopeTables', []),
    introspectScopeTable: async () => note('introspectScopeTable', { rows: [] }),
    readTombstoneTable: async () => note('readTombstoneTable', { rows: [] }),
    introspectScopeQuery: async () => note('introspectScopeQuery', { columns: [], rows: [] }) as never,
    listDenialsLocal: async (_s: unknown, filter?: unknown) => note('listDenialsLocal', [filter]) as never,
    summarizeDenialsLocal: async (_s: unknown, filter?: unknown) =>
      note('summarizeDenialsLocal', { buckets: [filter] }) as never,
    listCapabilitiesLocal: async (_s: unknown, filter?: unknown) => note('listCapabilitiesLocal', { entries: [filter], nextCursor: null }) as never,
    // #1686: the one capability this scope holds answers its record as it stood; any other id, null.
    revokeCapabilityLocal: async (s: unknown, id: unknown, actor: unknown) =>
      note('revokeCapabilityLocal', s === SCOPE && id === CAPABILITY && actor ? { ...LIVE_LINK, revokedBy: null, undeclared: 'dropped' } : null) as never,
    listPlatformRequests: async () => note('listPlatformRequests', []),
    listPlatformRequestPage: async (_t: unknown, _s: unknown, after: string | null) =>
      note('listPlatformRequestPage', { requests: [], next: after, pending: 0 }),
    getPendingPlatformRequest: async (_t: unknown, _s: unknown, id: string) =>
      note('getPendingPlatformRequest', id === 'known' ? ({ id } as never) : null),
    listPlatformRequestHistory: async (_t: unknown, _s: unknown, filter?: unknown) =>
      note('listPlatformRequestHistory', [filter]) as never,
    settlePlatformRequest: async () => note('settlePlatformRequest', undefined),
    connectorInvokeLocal: async () => note('connectorInvokeLocal', { ok: true }),
    connectorAttachmentUploadLocal: async () => note('connectorAttachmentUploadLocal', { id: 'att1' }),
    connectorAttachmentOpenLocal: async () => note('connectorAttachmentOpenLocal', null),
    connectorGrantLocal: async () => note('connectorGrantLocal', undefined),
  };
  return Object.assign(base, overrides, { calls }) as VerticalScopeHost & { calls: string[] };
}

function appWith(
  host: VerticalScopeHost,
  deps: Partial<Parameters<typeof mountPlatformSurface<Env>>[1]> = {},
) {
  const app = new Hono<{ Bindings: Env }>();
  mountPlatformSurface<Env>(app, {
    platformSecret: (env) => env.PLATFORM_SECRET,
    hostFor: () => host,
    roles: [],
    ownerRoleKey: 'admin',
    ...deps,
  });
  return app;
}

const ENV: Env = { PLATFORM_SECRET: SECRET };
const authed = (extra: Record<string, string> = {}) => ({ [PLATFORM_SECRET_HEADER]: SECRET, ...extra });

describe('mountPlatformSurface — the platform-secret gate', () => {
  it('403s an /internal call with no platform secret', async () => {
    const res = await appWith(fakeHost()).request('/internal/export?scopeId=' + SCOPE, {}, ENV);
    expect(res.status).toBe(403);
  });

  it('403s an /internal call with the wrong secret', async () => {
    const res = await appWith(fakeHost()).request(
      '/internal/export?scopeId=' + SCOPE,
      { headers: { [PLATFORM_SECRET_HEADER]: 'nope' } },
      ENV,
    );
    expect(res.status).toBe(403);
  });

  it('admits a correctly-signed call', async () => {
    const res = await appWith(fakeHost()).request(
      '/internal/export?scopeId=' + SCOPE,
      { headers: authed() },
      ENV,
    );
    expect(res.status).toBe(200);
  });
});

describe('a restore judges the role set its repair defines before it imports anything (#2447 round 1)', () => {
  const post = (host: VerticalScopeHost, path: string, body: object) =>
    appWith(host).request(path, { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify(body) }, ENV);

  it('refuses with a 409 and imports nothing, on /internal/restore and /internal/restore-staged; its twin restores and repairs', async () => {
    for (const [path, body, restorer] of [
      ['/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables: [] }, 'restoreScopeLocal'],
      ['/internal/restore-staged', { tenantId: TENANT, scopeId: SCOPE, stageId: 'stage-1' }, 'restoreStagedScopeLocal'],
    ] as const) {
      const refusing = fakeHost({
        restoreStagedScopeLocal: async () => ({ tables: 3 }) as never,
        roleSetRefusalLocal: async () => "role 'staff' is a person's role and would hold rsv:run",
      });
      const res = await post(refusing, path, body);
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toMatch(/the app's roles cannot be defined here: role 'staff'.*Nothing was restored/);
      expect(refusing.calls).not.toContain(restorer);
      expect(refusing.calls).not.toContain('projectRolesLocal');
      const admitting = fakeHost({
        restoreStagedScopeLocal: async () => {
          admitting.calls.push('restoreStagedScopeLocal');
          return { tables: 3 } as never;
        },
        roleSetRefusalLocal: async () => null,
      });
      expect((await post(admitting, path, body)).status).toBe(200);
      expect(admitting.calls).toEqual(expect.arrayContaining([restorer, 'projectRolesLocal']));
    }
  });

  it('names the scope the dump was captured from as the one holding the seats it was judged on (#3721)', async () => {
    const SOURCE = '01JZ0000000000000000SCP002';
    const refusing = fakeHost({ roleSetRefusalLocal: async () => "role 'feeder' is held by a principal (stored with no holder, from before holders were recorded (#2480))" });
    const res = await post(refusing, '/internal/restore', { tenantId: TENANT, scopeId: SCOPE, sourceScopeId: SOURCE, tables: [] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe(
      `scope ${SCOPE}: the app's roles cannot be defined here: role 'feeder' is held by a principal (stored with no holder, ` +
        `from before holders were recorded (#2480)). The roles and seats it was judged against are those of scope ${SOURCE}, ` +
        `whose data this restore would load into scope ${SCOPE}: a seat it speaks of is held in scope ${SOURCE}, not in scope ` +
        `${SCOPE}. Nothing was restored.`,
    );
    // Twin: a restore of the scope's own data names no other scope.
    const own = await post(refusing, '/internal/restore', { tenantId: TENANT, scopeId: SCOPE, sourceScopeId: SCOPE, tables: [] });
    expect(((await own.json()) as { error: string }).error).toMatch(/\(#2480\)\)\. Nothing was restored\.$/);
  });

  it('hands the whole restore’s dump to the pre-check, so it is judged against the dump’s roles and seats (round 2)', async () => {
    const seen: unknown[] = [];
    const host = fakeHost({
      roleSetRefusalLocal: async (_s, _r, dump) => {
        seen.push(dump);
        return null;
      },
    });
    const tables = [{ name: '_substrat_tuples', ddl: 'CREATE TABLE _substrat_tuples (x)', columns: ['subject'], rows: [['principal:p']] }];
    expect((await post(host, '/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables })).status).toBe(200);
    expect(seen).toEqual([{ tenantId: TENANT, tables }]);
  });
});

describe('a restore hands its role repair to the load, which judges and projects it in its transaction (#2531)', () => {
  const ROLES = [{ key: 'staff', permissions: [permissionKey.parse('doc:read')], source: 'vertical' as const }];
  const post = (host: VerticalScopeHost, path: string, body: object) =>
    appWith(host, { roles: ROLES }).request(path, { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify(body) }, ENV);
  const ROUTES = [
    ['/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables: [] }, 'restoreScopeLocal'],
    ['/internal/restore-staged', { tenantId: TENANT, scopeId: SCOPE, stageId: 'stage-1' }, 'restoreStagedScopeLocal'],
  ] as const;
  const loader = (answer: { tables: number; rolesProjected?: true }, seen: unknown[]) => async (_s: unknown, _t: unknown, opts?: unknown) => {
    seen.push((opts as { roles?: unknown }).roles);
    return answer;
  };

  it('a load that says it projected the roles leaves no repair to make; the vertical’s roles ride the load', async () => {
    for (const [path, body] of ROUTES) {
      const seen: unknown[] = [];
      const host = fakeHost({ restoreScopeLocal: loader({ tables: 3, rolesProjected: true }, seen), restoreStagedScopeLocal: loader({ tables: 3, rolesProjected: true }, seen) });
      expect((await post(host, path, body)).status).toBe(200);
      expect(seen).toEqual([ROLES]);
      expect(host.calls).not.toContain('projectRolesLocal');
    }
  });

  it('twin: a load with no such answer (a host built before it, or a retry answered as applied) is repaired by projectRolesLocal', async () => {
    for (const [path, body] of ROUTES) {
      const seen: unknown[] = [];
      const host = fakeHost({ restoreScopeLocal: loader({ tables: 3 }, seen), restoreStagedScopeLocal: loader({ tables: 3 }, seen) });
      expect((await post(host, path, body)).status).toBe(200);
      expect(host.calls.filter((c) => c === 'projectRolesLocal')).toHaveLength(1);
    }
  });

  it('a load refused in its unit answers 409 with its sentence, and no repair is attempted after it', async () => {
    for (const [path, body] of ROUTES) {
      const refusing = async () => {
        throw substratError(
          'conflict',
          "the vertical's roles cannot be defined here: role 'staff' is refused by the reserved-key rule, judged against the roles and seats this scope holds as the write lands (K-55); nothing was written",
        );
      };
      const host = fakeHost({ restoreScopeLocal: refusing, restoreStagedScopeLocal: refusing });
      const res = await post(host, path, body);
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toMatch(/role 'staff' is refused by the reserved-key rule.*nothing was written/);
      expect(host.calls).not.toContain('projectRolesLocal');
    }
  });
});

describe('mountPlatformSurface — the error envelope (#510 regression)', () => {
  it('renders a thrown route as { error: <real message> }, never bare "Internal Server Error"', async () => {
    const host = fakeHost({
      restoreScopeLocal: async () => {
        throw new Error('FOREIGN KEY constraint failed');
      },
    });
    const res = await appWith(host).request(
      '/internal/restore',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, tables: [] }),
      },
      ENV,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe('FOREIGN KEY constraint failed');
    expect(await new Response(JSON.stringify(body)).text()).not.toBe('Internal Server Error');
  });

  it('maps an "invalid transition" throw to 409', async () => {
    const host = fakeHost({
      exportScopeLocal: async () => {
        throw new Error('invalid transition from draft to closed');
      },
    });
    const res = await appWith(host).request('/internal/export?scopeId=' + SCOPE, { headers: authed() }, ENV);
    expect(res.status).toBe(409);
  });

  it('answers a DO SQLite redacted fault ("internal error; reference = …") with 502, message intact (#559)', async () => {
    const host = fakeHost({
      restoreScopeLocal: async () => {
        throw new Error('internal error; reference = 242sg7l0st8ldln5uqu8ei58');
      },
    });
    const res = await appWith(host).request(
      '/internal/restore',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, tables: [] }),
      },
      ENV,
    );
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe('internal error; reference = 242sg7l0st8ldln5uqu8ei58');
  });

  it('answers a workerd-flagged transient (retryable) with 502 regardless of message', async () => {
    const host = fakeHost({
      exportScopeLocal: async () => {
        throw Object.assign(new Error('Durable Object reset because its code was updated.'), {
          retryable: true,
        });
      },
    });
    const res = await appWith(host).request('/internal/export?scopeId=' + SCOPE, { headers: authed() }, ENV);
    expect(res.status).toBe(502);
  });

  it('leaves an APP error that merely mentions "internal error" mid-sentence as 400', async () => {
    const host = fakeHost({
      exportScopeLocal: async () => {
        throw new Error('column check failed: expected no internal error marker');
      },
    });
    const res = await appWith(host).request('/internal/export?scopeId=' + SCOPE, { headers: authed() }, ENV);
    expect(res.status).toBe(400);
  });

  it('maps a "permission denied" throw to 403', async () => {
    const host = fakeHost({
      exportScopeLocal: async () => {
        throw new Error('permission denied for scope');
      },
    });
    const res = await appWith(host).request(
      '/internal/export?scopeId=' + SCOPE,
      { headers: authed() },
      ENV,
    );
    expect(res.status).toBe(403);
  });

  it('honours a vertical-supplied mapError before the default', async () => {
    const host = fakeHost({
      exportScopeLocal: async () => {
        throw new Error('teapot');
      },
    });
    const res = await appWith(host, {
      mapError: (e) => (e instanceof Error && e.message === 'teapot' ? { status: 418, message: 'short and stout' } : undefined),
    }).request('/internal/export?scopeId=' + SCOPE, { headers: authed() }, ENV);
    expect(res.status).toBe(418);
    expect(((await res.json()) as { error: string }).error).toBe('short and stout');
  });
  // #2563: `held=1` is the Data view's, and strict. Without it the read is the carry's (a control
  // plane that predates the flag keeps the behaviour it always had); a value that is not '1' is not it.
  describe('/internal/tables/:table — the held flag', () => {
    const read = async (query: string) => {
      const called: string[] = [];
      const host = fakeHost({
        introspectScopeTable: async () => (called.push('introspectScopeTable'), { rows: [] }),
        readTombstoneTable: async () => (called.push('readTombstoneTable'), { rows: [] }),
      });
      const res = await appWith(host).request(`/internal/tables/_substrat_meta?scopeId=${SCOPE}${query}`, { headers: authed() }, ENV);
      expect(res.status).toBe(200);
      return called;
    };

    it('held=1 reads through the guarded form', async () => expect(await read('&held=1')).toEqual(['introspectScopeTable']));
    it('no flag (an older control plane) reads as the carry does', async () => expect(await read('')).toEqual(['readTombstoneTable']));
    it.each(['&held=0', '&held=true', '&held=', '&held=11', '&held=yes'])('%s is not the flag', async (q) =>
      expect(await read(q)).toEqual(['readTombstoneTable']),
    );
  });

  // #113: the console's read-only gate is recognised by its code, not its sentence. The route
  // re-throws it as the caller's 400 before a vertical's `mapError` is consulted; a mapper that
  // claims every throw the route did NOT classify shows which ones it did.
  describe('/internal/query — the read-only gate\'s refusal, by its code', () => {
    const query = (refusal: Error) =>
      appWith(
        fakeHost({
          introspectScopeQuery: async () => {
            throw refusal;
          },
        }),
        { mapError: (e) => (e instanceof HTTPException ? undefined : { status: 418, message: 'claimed by the vertical' }) },
      ).request(
        '/internal/query',
        { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ scopeId: SCOPE, sql: 'DELETE FROM t' }) },
        ENV,
      );

    it('a validation_failed refusal is the caller\'s 400, with its sentence', async () => {
      const res = await query(substratError('validation_failed', 'read-only console: statement is not read-only'));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { detail: string }).detail).toBe('read-only console: statement is not read-only');
    });

    it('the twin: the same sentence with no code is not recognised by its words', async () => {
      const res = await query(new Error('read-only console: statement is not read-only'));
      expect(res.status).toBe(418);
    });
  });
});

describe('mountPlatformSurface — the full route set is mounted', () => {
  const cases: [string, RequestInit][] = [
    ['/internal/export?scopeId=' + SCOPE, { headers: authed() }],
    ['/internal/bookmarks?scopeId=' + SCOPE, { headers: authed() }],
    ['/internal/tables?scopeId=' + SCOPE, { headers: authed() }],
    ['/internal/tables/some_table?scopeId=' + SCOPE, { headers: authed() }],
    ['/internal/platform-requests?tenantId=' + TENANT + '&scopeId=' + SCOPE, { headers: authed() }],
    ['/internal/platform-requests/history?tenantId=' + TENANT + '&scopeId=' + SCOPE, { headers: authed() }],
    [
      `/internal/history?scopeId=${SCOPE}&entityType=work-order&entityId=${ENTITY}`,
      { headers: authed() },
    ],
    [`/internal/facets?scopeId=${SCOPE}&groupBy=type`, { headers: authed() }],
    [`/internal/cause?scopeId=${SCOPE}&eventId=${EVENT}`, { headers: authed() }],
    [`/internal/effects?scopeId=${SCOPE}&eventId=${EVENT}`, { headers: authed() }],
    [`/internal/invocation?scopeId=${SCOPE}&invocationId=${EVENT}`, { headers: authed() }],
    [`/internal/dead-letters?scopeId=${SCOPE}`, { headers: authed() }],
    ['/internal/migrations?scopeId=' + SCOPE, { headers: authed() }],
    ['/internal/undrained-events?scopeId=' + SCOPE, { headers: authed() }],
    ['/internal/denials?scopeId=' + SCOPE, { headers: authed() }],
    ['/internal/denials/summary?scopeId=' + SCOPE, { headers: authed() }],
    ['/internal/capabilities?scopeId=' + SCOPE, { headers: authed() }],
  ];
  it.each(cases)('GET %s is served (not 404)', async (path, init) => {
    const res = await appWith(fakeHost()).request(path, init, ENV);
    expect(res.status).not.toBe(404);
    expect(res.status).toBeLessThan(500);
  });

  // #1334: the Tier-2 drain's two verbs. The read's `limit` is parsed and bounded at this
  // door — a platform asking for 5000 gets 400, not an unbounded page — and the stamp
  // carries the platform's instant through unchanged, so its admin receipt and the rows
  // it stamped name the same time.
  it('serves the drain read with a bounded limit, and the stamp with the instant carried through', async () => {
    const host = fakeHost();
    const read = await appWith(host).request(`/internal/undrained-events?scopeId=${SCOPE}&limit=50`, { headers: authed() }, ENV);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual([{ limit: 50 }]);
    const unbounded = await appWith(host).request(`/internal/undrained-events?scopeId=${SCOPE}&limit=5000`, { headers: authed() }, ENV);
    expect(unbounded.status).toBe(400);
    const stamp = await appWith(host).request('/internal/mark-drained', {
      method: 'POST',
      headers: { ...authed(), 'content-type': 'application/json' },
      body: JSON.stringify({ scopeId: SCOPE, eventIds: ['e1', 'e2'], drainedAt: '2026-09-14T00:00:00.000Z' }),
    }, ENV);
    expect(stamp.status).toBe(200);
    // 2 = both ids, and the instant arrived verbatim (the fake adds 1000 otherwise).
    expect(await stamp.json()).toEqual({ drained: 2 });
    expect(host.calls).toEqual(expect.arrayContaining(['undrainedEventsLocal', 'markEventsDrainedLocal']));
  });

  // #1636: what the read stepped over has to CROSS this hop to reach the sweep's report, and a
  // property on an array does not survive `c.json`. So a caller that asks (`withSkipped=1`)
  // gets `{ events, skipped? }`, and one that does not — a platform deployed before this —
  // gets the bare array it parses, exactly as before.
  it('carries the drain read’s skip across the hop only to a caller that asks for it', async () => {
    const events = [{ id: 'e2' }];
    const skipped = { count: 1, eventIds: ['e1'] };
    const host = fakeHost({
      undrainedEventsLocal: async () => Object.assign([...events], { skipped }) as never,
    });
    const url = `/internal/undrained-events?scopeId=${SCOPE}&limit=50`;
    const asked = await appWith(host).request(`${url}&withSkipped=1`, { headers: authed() }, ENV);
    expect(await asked.json()).toEqual({ events, skipped });
    const old = await appWith(host).request(url, { headers: authed() }, ENV);
    expect(await old.json()).toEqual(events);

    // The positive twin: a clean read that was asked says nothing about skips at all.
    const clean = fakeHost({ undrainedEventsLocal: async () => [...events] as never });
    const cleanAnswer = await appWith(clean).request(`${url}&withSkipped=1`, { headers: authed() }, ENV);
    expect(await cleanAnswer.json()).toEqual({ events });
  });

  it('#4479: hands the offset to the host and echoes what the read started at', async () => {
    const asked: unknown[] = [];
    const host = fakeHost({
      undrainedEventsLocal: async (_s: unknown, _limit: unknown, offset?: unknown) => (asked.push(offset), Object.assign([{ id: 'e3' }], { offset })) as never,
    });
    const answer = await appWith(host).request(`/internal/undrained-events?scopeId=${SCOPE}&limit=2&offset=2&withSkipped=1`, { headers: authed() }, ENV);
    expect(await answer.json()).toEqual({ events: [{ id: 'e3' }], offset: 2 });
    const refused = await appWith(host).request(`/internal/undrained-events?scopeId=${SCOPE}&offset=-1`, { headers: authed() }, ENV);
    expect(refused.status).toBe(400);
    expect(asked).toEqual([2]);
  });

  // #1334: the stamp's inverse. The instant is the guard against reopening rows that already
  // reached a rebuilt table, so a body without one is refused HERE rather than reaching a
  // host that would reopen everything.
  it('serves the redrain with the instant carried through, and refuses one without it', async () => {
    const host = fakeHost();
    const post = (body: unknown) =>
      appWith(host).request('/internal/redrain-events', {
        method: 'POST',
        headers: { ...authed(), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }, ENV);
    const ok = await post({ scopeId: SCOPE, drainedBefore: '2026-09-16T00:00:00.000Z' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ redrained: 7 });
    expect((await post({ scopeId: SCOPE })).status).toBe(400);
    expect((await post({ scopeId: SCOPE, drainedBefore: 'yesterday' })).status).toBe(400);
    // #1545: `countOnly` is REFUSED here rather than stripped by the Zod boundary. Stripping
    // it would reopen the window for a caller that asked to count it — silently, which is
    // the whole failure the separate count route exists to prevent.
    const flagged = await post({ scopeId: SCOPE, drainedBefore: '2026-09-16T00:00:00.000Z', countOnly: true });
    expect(flagged.status).toBe(400);
    expect((await flagged.json()).error).toMatch(/redrain-count/);
    expect(host.calls.filter((c) => c === 'redrainEventsLocal')).toHaveLength(1);
  });

  // #1545: the count is its OWN route, and that is the point of it. A `countOnly` field on
  // the route above would be stripped by a deployment built before this — which would reopen
  // the window and answer with a number the caller would print as a dry run's count. A path
  // that deployment does not serve refuses instead, and a host without the method answers
  // 501 rather than reaching for something that is not there.
  it('serves the redrain count as a route of its own, and 501s on a host that cannot count', async () => {
    const host = fakeHost();
    const post = (h: ReturnType<typeof fakeHost>, body: unknown) =>
      appWith(h).request('/internal/redrain-count', {
        method: 'POST',
        headers: { ...authed(), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }, ENV);
    const ok = await post(host, { scopeId: SCOPE, drainedBefore: '2026-09-16T00:00:00.000Z' });
    expect(ok.status).toBe(200);
    // `redrainable`, not `redrained`: the field name says nothing moved.
    expect(await ok.json()).toEqual({ redrainable: 11 });
    // The instant is the guard for the count as for the reopen — a count over a different
    // window is a rehearsal of a run that will not happen.
    expect((await post(host, { scopeId: SCOPE })).status).toBe(400);
    expect((await post(host, { scopeId: SCOPE, drainedBefore: 'yesterday' })).status).toBe(400);
    // And the reopen was never reached: a count that fell through to it would be the exact
    // failure this route exists to make impossible.
    expect(host.calls.filter((c) => c === 'redrainEventsLocal')).toHaveLength(0);
    expect(host.calls.filter((c) => c === 'redrainCountLocal')).toHaveLength(1);

    const older = fakeHost({ redrainCountLocal: undefined });
    const refused = await post(older, { scopeId: SCOPE, drainedBefore: '2026-09-16T00:00:00.000Z' });
    expect(refused.status).toBe(501);
    expect(older.calls).toHaveLength(0);
  });

  // #1334: the retention prune, its own route, so a deployment built before it answers 404; a
  // host without the verb answers 501. Both read as "cannot prune" on the platform's side.
  it('serves the prune with the instant and batch carried through, and 501s on a host that cannot prune', async () => {
    const post = (h: ReturnType<typeof fakeHost>, body: unknown) =>
      appWith(h).request('/internal/prune-drained', {
        method: 'POST',
        headers: { ...authed(), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }, ENV);
    const host = fakeHost();
    const ok = await post(host, { scopeId: SCOPE, drainedBefore: '2026-09-16T00:00:00.000Z', limit: 500 });
    expect(await ok.json()).toEqual({ pruned: 3 });
    expect((await post(host, { scopeId: SCOPE, drainedBefore: '2026-09-16T00:00:00.000Z', limit: 5000 })).status).toBe(400);
    // A future horizon would prune inside the retention window, so this door refuses it too.
    expect((await post(host, { scopeId: SCOPE, drainedBefore: new Date(Date.now() + 60_000).toISOString(), limit: 500 })).status).toBe(400);
    const older = fakeHost({ pruneDrainedEventsLocal: undefined });
    expect((await post(older, { scopeId: SCOPE, drainedBefore: '2026-09-16T00:00:00.000Z', limit: 500 })).status).toBe(501);
    expect(older.calls).toHaveLength(0);
    // #3540: a pass that compares gets the scope's alarm prune beside its own; a host without the
    // comparing verb prunes plainly, which reads on the platform's side as an older bundle.
    const compare = { scopeId: SCOPE, drainedBefore: '2026-09-16T00:00:00.000Z', limit: 500, alarmCompare: true };
    const comparing = fakeHost({ pruneDrainedEventsComparedLocal: async () => ({ pruned: 3, alarm: { state: 'armed' } }) });
    expect(await (await post(comparing, compare)).json()).toEqual({ pruned: 3, alarm: { state: 'armed' } });
    expect(comparing.calls).toEqual([]);
    expect(await (await post(host, compare)).json()).toEqual({ pruned: 3 });
    // Settled mail: what the pass asks for reaches each verb, and its answer comes back beside the prune's. A word
    // this version does not know is dropped, so it clears nothing.
    const settledMail = { due: 1, dueMore: false };
    const asked: unknown[] = [];
    const mailing = fakeHost({
      pruneDrainedEventsReportingLocal: async (_s, _b, _l, _d, storedMail) => (asked.push(storedMail), { pruned: 3, settledMail }),
      pruneDrainedEventsComparedLocal: async (_s, _b, _l, _d, storedMail) => (asked.push(storedMail), { pruned: 3, alarm: {}, settledMail }),
      takeOutboxPruneHandOffLocal: async (_s, _h, _b, _l, _d, storedMail) => (asked.push(storedMail), { pruned: 3, handedOver: true, settledMail }),
    });
    const visit = { scopeId: SCOPE, drainedBefore: '2026-09-16T00:00:00.000Z', limit: 500, due: true, storedMail: 'clear' };
    for (const body of [visit, { ...visit, alarmCompare: true }, { ...visit, handOff: { versionId: 'v', leaseMs: 1000 } }]) {
      expect(await (await post(mailing, body)).json()).toMatchObject({ pruned: 3, settledMail });
    }
    expect((await post(mailing, { ...visit, storedMail: 'everything' })).status).toBe(200);
    expect(asked).toEqual(['clear', 'clear', 'clear', undefined]);
  });

  // #1722: the fenced wipe of a carried copy. Its own route, so a deployment built before it
  // answers 404 rather than stripping a field and wiping unconditionally; a host without the
  // method answers 501. Both read as "cannot fence" on the platform's side.
  it('serves the fenced wipe with the stamp carried through, and 501s on a host that cannot fence', async () => {
    const post = (h: ReturnType<typeof fakeHost>, body: unknown) =>
      appWith(h).request('/internal/wipe-carried', {
        method: 'POST',
        headers: { ...authed(), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }, ENV);
    const body = { scopeId: SCOPE, expectLoadStamp: 'stamp-1', carriedTo: 'v2-script', at: '2026-10-03T00:00:00.000Z' };
    const host = fakeHost();
    const ok = await post(host, body);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ wiped: true });
    // A stamp is required, even if it is null: an absent one would read as "wipe whatever is there".
    expect((await post(host, { ...body, expectLoadStamp: undefined })).status).toBe(400);
    expect((await post(host, { ...body, expectLoadStamp: null })).status).toBe(200);
    expect(host.calls.filter((c) => c === 'wipeCarriedLocal')).toHaveLength(2);
    // The write revision the export read, the protect flag and the directory's classification
    // (#2005, Codex #2008 r10) ride through to the host.
    let seen: unknown;
    const revising = fakeHost({
      wipeCarriedLocal: async (_s, _st, _a, opts) => {
        seen = opts;
        return true;
      },
    });
    const lineage = { kind: 'preview', forkedFrom: null };
    expect((await post(revising, { ...body, expectRevision: '42', protectIfChanged: true, markCopy: lineage })).status).toBe(200);
    expect(seen).toEqual({ expectRevision: '42', protectIfChanged: true, markCopy: lineage });
    expect((await post(revising, body)).status).toBe(200);
    expect(seen).toEqual({});
    expect((await post(revising, { ...body, markCopy: { kind: 'preview' } })).status).toBe(400);
    // Behind the platform gate like every sibling.
    const unsigned = await appWith(host).request('/internal/wipe-carried', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }, ENV);
    expect(unsigned.status).toBe(403);
    const older = fakeHost({ wipeCarriedLocal: undefined });
    expect((await post(older, body)).status).toBe(501);
    expect(older.calls).toHaveLength(0);
  });

  // #1722: the load stamp rides the export as a header, beside the unchanged table list, and a
  // restore hands the stamp a carry names to the host.
  it('serves the export with its load stamp, and forwards a carry\'s stamp on restore', async () => {
    const stamped = fakeHost({
      exportScopeStampedLocal: async () => ({ tables: [], loadStamp: 'stamp-7', revision: '42' }),
    });
    const res = await appWith(stamped).request(`/internal/export?scopeId=${SCOPE}&stamp=1`, { headers: authed() }, ENV);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-substrat-load-stamp')).toBe('stamp-7');
    expect(res.headers.get('x-substrat-write-revision')).toBe('42');
    expect(await res.json()).toEqual([]);
    expect(stamped.calls).toEqual([]);
    // Any other export (a pull, a snapshot) reads only: it never mints a stamp in the store.
    const plain = await appWith(stamped).request('/internal/export?scopeId=' + SCOPE, { headers: authed() }, ENV);
    expect(plain.headers.get('x-substrat-load-stamp')).toBeNull();
    expect(stamped.calls).toEqual(['exportScopeLocal']);
    // A host without the stamped read answers the bare export, with no stamp to fence on.
    const older = await appWith(fakeHost()).request('/internal/export?scopeId=' + SCOPE, { headers: authed() }, ENV);
    expect(older.headers.get('x-substrat-load-stamp')).toBeNull();

    let opts: unknown;
    const restoring = fakeHost({
      restoreScopeLocal: async (_s, _t, o) => {
        opts = o;
        return { tables: 0 };
      },
    });
    const restore = await appWith(restoring).request('/internal/restore', {
      method: 'POST',
      headers: authed({ 'content-type': 'application/json' }),
      body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, tables: [], loadStamp: 'stamp-8' }),
    }, ENV);
    expect(restore.status).toBe(200);
    expect(opts).toMatchObject({ loadStamp: 'stamp-8' });

    // The marker a carry's restore expects, sent back as `expect`.
    const fenced = await appWith(restoring).request('/internal/restore', {
      method: 'POST',
      headers: authed({ 'content-type': 'application/json' }),
      body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, tables: [], expect: { loadStamp: null, revision: 'ev-9' } }),
    }, ENV);
    expect(fenced.status).toBe(200);
    expect(opts).toMatchObject({ expect: { loadStamp: null, revision: 'ev-9' } });

    // The copy move's lease, forwarded whole for the store to enforce; a malformed one is refused.
    const fence = { moveId: 'move-1', notAfter: '2026-10-09T12:00:00.000Z', erasureEpoch: 2 };
    const leased = await appWith(restoring).request('/internal/restore', {
      method: 'POST',
      headers: authed({ 'content-type': 'application/json' }),
      body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, tables: [], fence }),
    }, ENV);
    expect(leased.status).toBe(200);
    expect(opts).toMatchObject({ fence });
    const malformed = await appWith(restoring).request('/internal/restore', {
      method: 'POST',
      headers: authed({ 'content-type': 'application/json' }),
      body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, tables: [], fence: { ...fence, notAfter: 'whenever' } }),
    }, ENV);
    expect(malformed.status).toBe(400);
  });

  it('serves the kept-copy read and discard behind the gate, and 501s on a host that keeps no copies (#1722)', async () => {
    const host = fakeHost();
    const read = await appWith(host).request('/internal/kept-copy?scopeId=' + SCOPE, { headers: authed() }, ENV);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ kept: { carriedTo: 'v2-script', keptAt: '2026-10-03T00:00:00.000Z', revision: '4' } });
    const discard = (h: ReturnType<typeof fakeHost>, body: unknown, headers: Record<string, string> = authed({ 'content-type': 'application/json' })) =>
      appWith(h).request('/internal/kept-copy/discard', { method: 'POST', headers, body: JSON.stringify(body) }, ENV);
    const body = { scopeId: SCOPE, revision: '9', carriedTo: 'v2-script', at: '2026-10-03T00:00:00.000Z' };
    expect(await (await discard(host, body)).json()).toEqual({ discarded: true });
    expect(await (await discard(host, { ...body, revision: '8' })).json()).toEqual({ refused: 'changed' });
    expect((await discard(host, { ...body, revision: undefined })).status).toBe(400);
    expect((await discard(host, body, { 'content-type': 'application/json' })).status).toBe(403);
    expect((await appWith(host).request('/internal/kept-copy?scopeId=' + SCOPE, {}, ENV)).status).toBe(403);
    const release = (h: ReturnType<typeof fakeHost>, b: unknown) =>
      appWith(h).request('/internal/kept-copy/release', { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify(b) }, ENV);
    expect(await (await release(host, { scopeId: SCOPE, revision: '9' })).json()).toEqual({ released: true });
    expect(await (await release(host, { scopeId: SCOPE, revision: '8' })).json()).toEqual({ refused: 'changed' });
    // The platform's own release names the mark it read, and the store compares that one.
    const mark = { carriedTo: 'v2-script', keptAt: 'then', revision: '4' };
    expect(await (await release(host, { scopeId: SCOPE, revision: '8', loadStamp: 'st', mark })).json()).toEqual({ released: true });
    const older = fakeHost({ keptCopyLocal: undefined, discardKeptCopyLocal: undefined, releaseKeptCopyLocal: undefined });
    expect((await appWith(older).request('/internal/kept-copy?scopeId=' + SCOPE, { headers: authed() }, ENV)).status).toBe(501);
    expect((await discard(older, body)).status).toBe(501);
    expect((await release(older, { scopeId: SCOPE, revision: '9' })).status).toBe(501);
    expect(older.calls).toHaveLength(0);
  });

  it('serves the load marker behind the gate, and 501s on a host that cannot fence a restore (#1722)', async () => {
    const host = fakeHost();
    const ok = await appWith(host).request('/internal/load-marker?scopeId=' + SCOPE, { headers: authed() }, ENV);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ loadStamp: 'st', revision: null });
    expect((await appWith(host).request('/internal/load-marker?scopeId=' + SCOPE, {}, ENV)).status).toBe(403);
    const older = fakeHost({ loadMarkerLocal: undefined });
    expect((await appWith(older).request('/internal/load-marker?scopeId=' + SCOPE, { headers: authed() }, ENV)).status).toBe(501);
    expect(older.calls).toHaveLength(0);
  });

  it('hands a move its hold on the store behind the gate, and 501s on a host that has none', async () => {
    const seen: unknown[] = [];
    const host = fakeHost({ moveSealLocal: async (...args: unknown[]) => { seen.push(args); return { done: true }; } });
    const ask = (h: typeof host, body: object, headers = authed()) =>
      appWith(h).request('/internal/move-seal', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ scopeId: SCOPE, ...body }) }, ENV);
    const seal = { act: 'seal', moveId: 'm1', ms: 60_000, expect: { loadStamp: 'st', revision: null } };
    expect(await (await ask(host, seal)).json()).toEqual({ done: true });
    expect(seen).toEqual([[SCOPE, seal]]);
    expect((await ask(host, seal, {} as ReturnType<typeof authed>)).status).toBe(403);
    // Longer than a store may be asked to hold.
    expect((await ask(host, { ...seal, ms: 5 * 60_000 + 1 })).status).toBe(400);
    expect(seen).toHaveLength(1);
    expect((await ask(fakeHost(), seal)).status).toBe(501);
  });

  it('hands a restore that says it carries attachment text to the host as such, whole and staged (#5260)', async () => {
    const seen: unknown[] = [];
    const host = fakeHost({
      restoreScopeLocal: async (_s: unknown, _t: unknown, opts?: unknown) => (seen.push(opts), { tables: 0 }),
      restoreStagedScopeLocal: async (_s: unknown, _t: unknown, opts?: unknown) => (seen.push(opts), { tables: 0 }),
    });
    const post = (path: string, extra: Record<string, unknown>) =>
      appWith(host).request(path, { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, ...extra }) }, ENV);
    expect((await post('/internal/restore', { tables: [], carriesAttachmentText: true })).status).toBe(200);
    expect((await post('/internal/restore-staged', { stageId: 'stage-1', carriesAttachmentText: true })).status).toBe(200);
    expect((await post('/internal/restore-staged', { stageId: 'stage-1' })).status).toBe(200);
    expect(seen.map((o) => (o as { carriesAttachmentText?: boolean }).carriesAttachmentText)).toEqual([true, true, undefined]);
  });

  it('serves a scope’s attachment text and takes it, behind the gate, and 501s on a host that does neither (#5260)', async () => {
    const page = { rows: [], next: null };
    const host = fakeHost();
    const read = await appWith(host).request(`/internal/attachment-text?scopeId=${SCOPE}&after=a1`, { headers: authed() }, ENV);
    expect(await read.json()).toEqual(page);
    const take = (h: ReturnType<typeof fakeHost>, body: unknown, headers: Record<string, string> = authed({ 'content-type': 'application/json' })) =>
      appWith(h).request('/internal/attachment-text', { method: 'POST', headers, body: JSON.stringify(body) }, ENV);
    const body = { scopeId: SCOPE, rows: [], first: true, last: true, expect: { loadStamp: 's', revision: '1' } };
    expect(await (await take(host, body)).json()).toEqual({ taken: 0, marker: { loadStamp: 's', revision: '1' } });
    expect(host.calls).toEqual(['exportAttachmentTextPageLocal', 'takeAttachmentTextLocal']);
    expect((await take(host, { ...body, first: undefined })).status).toBe(400);
    // Bounded: a page no larger than a dump page is asked for, and no more rows than one can hold.
    const big = await appWith(host).request(`/internal/attachment-text?scopeId=${SCOPE}&maxBytes=${SCOPE_DUMP_PAGE_MAX_BYTES + 1}`, { headers: authed() }, ENV);
    expect(big.status).toBe(400);
    const row = { attachmentId: 'a', status: 'indexed', extractor: null, body: null, bodyBytes: null, truncated: false, detail: null, updatedAt: 'now' };
    expect((await take(host, { ...body, rows: Array.from({ length: ATTACHMENT_TEXT_TAKE_MAX_ROWS + 1 }, () => row) })).status).toBe(400);
    expect((await take(host, { ...body, rows: [{ ...row, body: 'x'.repeat(33 * 1024 * 1024) }] })).status).toBe(413);
    // A body that is not JSON is answered with a fixed message, never the parser's, which quotes the body.
    const garbled = await appWith(host).request('/internal/attachment-text', { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: 'confidential text' }, ENV);
    expect(garbled.status).toBe(400);
    expect(await garbled.text()).not.toContain('confidential');
    // A body that says it is too large is refused without being read.
    const declared = await appWith(host).request('/internal/attachment-text', { method: 'POST', headers: authed({ 'content-type': 'application/json', 'content-length': String(33 * 1024 * 1024) }), body: '{}' }, ENV);
    expect(declared.status).toBe(413);
    expect((await take(host, body, { 'content-type': 'application/json' })).status).toBe(403);
    expect((await appWith(host).request('/internal/attachment-text?scopeId=' + SCOPE, {}, ENV)).status).toBe(403);
    const older = fakeHost({ exportAttachmentTextPageLocal: undefined, takeAttachmentTextLocal: undefined });
    expect((await appWith(older).request('/internal/attachment-text?scopeId=' + SCOPE, { headers: authed() }, ENV)).status).toBe(501);
    expect((await take(older, body)).status).toBe(501);
  });

  // #2446: what a promote judges the incoming version's roles against. Behind the same gate as every
  // sibling, read-only, and a host without the method answers 501, which the platform reads as a
  // failed read (the route exists), never as "predates the route".
  it('serves a scope’s role state behind the gate, and 501s on a host that cannot report one', async () => {
    const url = `/internal/role-state?tenantId=${TENANT}&scopeId=${SCOPE}`;
    const asked: string[] = [];
    const state = { roles: [{ key: 'member', permissions: ['a:use'], holder: 'person' as const }], seated: ['member'] };
    const host = fakeHost({
      roleStateLocal: async (t, s) => {
        asked.push(`${t}/${s}`);
        return state;
      },
    });
    const ok = await appWith(host).request(url, { headers: authed() }, ENV);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual(state);
    expect(asked).toEqual([`${TENANT}/${SCOPE}`]);

    expect((await appWith(host).request(url, {}, ENV)).status).toBe(403);
    expect((await appWith(host).request(url, { headers: { [PLATFORM_SECRET_HEADER]: 'nope' } }, ENV)).status).toBe(403);
    expect((await appWith(host).request(`/internal/role-state?tenantId=${TENANT}&scopeId=nope`, { headers: authed() }, ENV)).status).toBe(400);
    expect((await appWith(host).request(url, { method: 'POST', headers: authed() }, ENV)).status).toBe(404);
    expect(asked).toHaveLength(1);

    const refused = await appWith(fakeHost()).request(url, { headers: authed() }, ENV);
    expect(refused.status).toBe(501);
    expect((await refused.json()).error).toMatch(/cannot report its role state/);
  });

  // B5: the router's ask whether a store call's proof was spent by this scope's door. Behind the gate;
  // the host's refusal is a 403, and a host that predates the method answers 501.
  it('confirms a store proof behind the gate, answers a refused one 403, and 501s on a host that cannot ask', async () => {
    const proof = 'sbsp_' + 'A'.repeat(43);
    const body = (p: string) => JSON.stringify({ scopeId: SCOPE, proof: p, binding: 'GRAPH', operation: 'increment' });
    const post = (headers: Record<string, string>, p = proof) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: body(p) });
    const asked: string[] = [];
    const host = fakeHost({
      storeProofConfirmLocal: async (s, input) => {
        asked.push(`${s}/${input.binding}/${input.operation}`);
        if (input.proof !== proof) throw substratError('forbidden', 'store call refused', { reason: 'store_proof_refused' });
      },
    });
    const ok = await appWith(host).request('/internal/store-proof-confirm', post(authed()), ENV);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ confirmed: true });
    expect(asked).toEqual([`${SCOPE}/GRAPH/increment`]);
    expect((await appWith(host).request('/internal/store-proof-confirm', post(authed(), 'sbsp_' + 'B'.repeat(43)), ENV)).status).toBe(403);
    expect((await appWith(host).request('/internal/store-proof-confirm', post({}), ENV)).status).toBe(403);
    expect((await appWith(host).request('/internal/store-proof-confirm', post(authed(), 'not-a-proof'), ENV)).status).toBe(400);
    expect(asked).toHaveLength(2);
    const older = await appWith(fakeHost()).request('/internal/store-proof-confirm', post(authed()), ENV);
    expect(older.status).toBe(501);
  });

  // #4315: the platform redeems a person's read proof in the scope that minted it, then settles the
  // row. Behind the gate; the host's refusal is a 403, a host that predates the methods answers 501.
  it('redeems and settles a source read behind the gate, answers a refused proof 403, and 501s on an older host', async () => {
    const proof = 'sbsr_' + 'A'.repeat(43);
    const redeemBody = (p: string) => JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, proof: p, provider: 'acme.files', connectionId: 'conn-1', itemId: 'a/b.pdf' });
    const post = (headers: Record<string, string>, body: string) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
    const redeemed = { readId: 'R1', mintedBy: 'P1', entity: { entityType: 'file', entityId: 'f1' }, audience: 'browser', inline: false };
    const settled: unknown[] = [];
    const host = fakeHost({
      sourceReadRedeemLocal: async (s, input) => {
        if (s !== SCOPE || input.proof !== proof) throw substratError('forbidden', 'source read refused', { reason: 'source_read_refused' });
        return redeemed as never;
      },
      sourceReadSettleLocal: async (s, input) => (settled.push([s, input]), true),
    });
    const ok = await appWith(host).request('/internal/source-read/redeem', post(authed(), redeemBody(proof)), ENV);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual(redeemed);
    expect((await appWith(host).request('/internal/source-read/redeem', post(authed(), redeemBody('sbsr_' + 'B'.repeat(43))), ENV)).status).toBe(403);
    expect((await appWith(host).request('/internal/source-read/redeem', post({}, redeemBody(proof)), ENV)).status).toBe(403);
    expect((await appWith(host).request('/internal/source-read/redeem', post(authed(), redeemBody('sbsp_' + 'A'.repeat(43))), ENV)).status).toBe(400);
    const settle = JSON.stringify({ scopeId: SCOPE, readId: 'R1', outcome: 'issued', linkExpiresAt: '2026-12-24T12:01:00.000Z' });
    const done = await appWith(host).request('/internal/source-read/settle', post(authed(), settle), ENV);
    expect(await done.json()).toEqual({ settled: true });
    expect(settled).toEqual([[SCOPE, { readId: 'R1', outcome: 'issued', linkExpiresAt: '2026-12-24T12:01:00.000Z' }]]);
    expect((await appWith(host).request('/internal/source-read/settle', post({}, settle), ENV)).status).toBe(403);
    expect((await appWith(fakeHost()).request('/internal/source-read/redeem', post(authed(), redeemBody(proof)), ENV)).status).toBe(501);
    expect((await appWith(fakeHost()).request('/internal/source-read/settle', post(authed(), settle), ENV)).status).toBe(501);
  });

  // #1524: the size behind the on-demand storage reading. It sits behind the same
  // platform-secret gate as every sibling, and a host that predates the method answers
  // 501 rather than 0, because a 0 would be summed into a tenant's storage as a real scope.
  it('serves a scope database size behind the gate, and 501s on a host that cannot read one', async () => {
    const url = `/internal/database-size?scopeId=${SCOPE}`;
    const host = fakeHost({ databaseSizeLocal: async (s) => (s === SCOPE ? 12_288 : -1) });
    const ok = await appWith(host).request(url, { headers: authed() }, ENV);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ bytes: 12_288 });

    expect((await appWith(host).request(url, {}, ENV)).status).toBe(403);
    expect((await appWith(host).request(url, { headers: { [PLATFORM_SECRET_HEADER]: 'nope' } }, ENV)).status).toBe(403);
    expect((await appWith(host).request('/internal/database-size?scopeId=nope', { headers: authed() }, ENV)).status).toBe(400);

    const older = fakeHost();
    const refused = await appWith(older).request(url, { headers: authed() }, ENV);
    expect(refused.status).toBe(501);
    expect((await refused.json()).error).toMatch(/database size/);
  });

  // #3316: the object id this deployment derives for a scope, behind the same gate; a host that
  // predates the read answers 501, which the platform's ledger records as a failed attempt.
  it('names a scope object id behind the gate, and 501s on a host that cannot', async () => {
    const url = `/internal/scope-object-id?scopeId=${SCOPE}`;
    const host = fakeHost({ scopeObjectIdLocal: (s) => (s === SCOPE ? 'a'.repeat(64) : '') });
    const ok = await appWith(host).request(url, { headers: authed() }, ENV);
    expect(await ok.json()).toEqual({ objectId: 'a'.repeat(64) });
    // Where both scope classes run (#3466), the scope's object in each.
    const both = fakeHost({ scopeObjectIdLocal: () => 'a'.repeat(64), supervisedScopeObjectIdLocal: () => 'b'.repeat(64) });
    expect(await (await appWith(both).request(url, { headers: authed() }, ENV)).json()).toEqual({ objectId: 'a'.repeat(64), supervisedObjectId: 'b'.repeat(64) });
    expect((await appWith(host).request(url, {}, ENV)).status).toBe(403);
    expect((await appWith(fakeHost()).request(url, { headers: authed() }, ENV)).status).toBe(501);
  });

  // Track B (scope-facets.md §6): a move into a facet, as the platform asks a deployed app for it. The
  // scope's answer crosses parsed; a host that predates the move answers 501, and an answer of another
  // shape is a 500, never passed on.
  it('registers, reads, withdraws and rolls back a scope move behind the gate, and 501s on a host that cannot', async () => {
    const tenant = '01KTENANT0000000000000000A';
    const moving = { scopeId: SCOPE, requestedAt: '2026-12-16T00:00:00.000Z', attempts: 0 };
    const host = fakeHost({
      requestFacetMoveLocal: async (s) => ({ registered: { scopeId: s, requestedAt: '2026-12-16T00:00:00.000Z', attempts: 0 } }),
      facetMoveStateLocal: async () => ({ class: 'object', registration: moving, progress: { phase: 'loading', try: 1, copy: 2, pages: 40, loadSteps: 3, lastEventAt: '2026-12-16T00:00:01.000Z' } }),
      withdrawFacetMoveLocal: async () => ({ refused: 'in-flight' }),
      rollbackScopeFromFacetLocal: async (_s, opts) => ({ class: 'object', attempt: opts?.tenantId === tenant ? 1 : 0, pages: 2, batches: 1, check: {} } as never),
      // The scope's own record also names the move it undoes, which stays here.
      requestFacetRollbackLocal: async () => ({ registered: { ...moving, move: { since: 'x' } } }) as never,
      withdrawFacetRollbackLocal: async () => ({ refused: 'sealed' }),
    });
    const post = (app: ReturnType<typeof appWith>, path: string, body: unknown) =>
      app.request(path, { method: 'POST', headers: { ...authed(), 'content-type': 'application/json' }, body: JSON.stringify(body) }, ENV);
    const app = appWith(host);
    expect(await (await post(app, '/internal/facet-move', { scopeId: SCOPE })).json()).toEqual({
      registered: { scopeId: SCOPE, requestedAt: '2026-12-16T00:00:00.000Z', attempts: 0 },
    });
    // How far a move under way has come crosses with it.
    expect(await (await app.request(`/internal/facet-move?scopeId=${SCOPE}`, { headers: authed() }, ENV)).json()).toEqual({
      class: 'object',
      registration: moving,
      progress: { phase: 'loading', try: 1, copy: 2, pages: 40, loadSteps: 3, lastEventAt: '2026-12-16T00:00:01.000Z' },
    });
    expect(await (await post(app, '/internal/facet-move/withdraw', { scopeId: SCOPE })).json()).toEqual({ refused: 'in-flight' });
    expect(await (await post(app, '/internal/facet-rollback', { scopeId: SCOPE, tenantId: tenant })).json()).toEqual({ class: 'object', attempt: 1, pages: 2, batches: 1 });
    expect(await (await post(app, '/internal/facet-rollback/request', { scopeId: SCOPE })).json()).toEqual({ registered: moving });
    expect(await (await post(app, '/internal/facet-rollback/withdraw', { scopeId: SCOPE })).json()).toEqual({ refused: 'sealed' });
    // A host that rolls back in the call and no other way never takes a request for one as that.
    const { requestFacetRollbackLocal: _r, withdrawFacetRollbackLocal: _w, ...before } = host;
    for (const path of ['request', 'withdraw']) {
      expect((await post(appWith(before as typeof host), `/internal/facet-rollback/${path}`, { scopeId: SCOPE })).status).toBe(501);
    }
    expect((await app.request('/internal/facet-move', { method: 'POST', body: JSON.stringify({ scopeId: SCOPE }) }, ENV)).status).toBe(403);
    expect((await post(appWith(fakeHost()), '/internal/facet-move', { scopeId: SCOPE })).status).toBe(501);
    const odd = fakeHost({ facetMoveStateLocal: async () => ({ class: 'elsewhere' }) as never });
    expect((await appWith(odd).request(`/internal/facet-move?scopeId=${SCOPE}`, { headers: authed() }, ENV)).status).toBe(500);
  });

  // Every rewind hold of the deployment (#1819), which the platform reads before it changes the class
  // behind `SCOPE`: a hold lives in an object of that class. A host that cannot say so never reads as none.
  it('reads the rewind holds behind the gate, and 501s on a host that cannot', async () => {
    const holds = [{ scopeId: SCOPE, moduleId: 'todo' }, { scopeId: SCOPE, moduleId: 'vertical:sibling' }];
    const answer = { class: 'object' as const, holds };
    const read = (host: VerticalScopeHost, headers: Record<string, string> = authed()) => appWith(host).request('/internal/switch-holds', { headers }, ENV);
    expect(await (await read(fakeHost({ switchHoldsLocal: async () => answer }))).json()).toEqual(answer);
    expect(await (await read(fakeHost({ switchHoldsLocal: async () => ({ class: 'supervised', holds: [] }) }))).json()).toEqual({ class: 'supervised', holds: [] });
    expect((await read(fakeHost({ switchHoldsLocal: async () => answer }), {})).status).toBe(403);
    expect((await read(fakeHost())).status).toBe(501);
    // A hold it cannot read, and an answer that does not say which class it read.
    for (const odd of [{ class: 'object', holds: [{ scope: SCOPE }] }, { holds: [] }]) {
      expect((await read(fakeHost({ switchHoldsLocal: async () => odd as never }))).status).toBe(500);
    }
  });

  // #2541: a scope the deployment does not hold is the host's refusal, and the route lets it through
  // as a 409 on both size reads: not a 404, which the platform reads as "this deployment predates
  // the route", and not a 200 with a size of 0.
  it.each(['database-size', 'attachment-size'])('answers 409 on /internal/%s for a scope the host does not hold', async (route) => {
    const refuse = async (): Promise<number> => {
      throw substratError('conflict', scopeNotHeldRefusal(SCOPE));
    };
    const host = fakeHost({ databaseSizeLocal: refuse, attachmentSizeLocal: refuse });
    const res = await appWith(host).request(`/internal/${route}?scopeId=${SCOPE}`, { headers: authed() }, ENV);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(scopeNotHeldRefusal(SCOPE));
  });

  // #2501: a scope's attachment bytes for the storage gauge, behind exactly the gate its siblings
  // sit behind, with no path of its own. A host that predates the read answers 501, never 0.
  it('serves a scope attachment size behind the gate, and 501s on a host that cannot read one', async () => {
    const url = `/internal/attachment-size?scopeId=${SCOPE}`;
    const host = fakeHost({ attachmentSizeLocal: async (s) => (s === SCOPE ? 2_048 : -1) });
    const ok = await appWith(host).request(url, { headers: authed() }, ENV);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ bytes: 2_048 });

    expect((await appWith(host).request(url, {}, ENV)).status).toBe(403);
    expect((await appWith(host).request(url, { headers: { [PLATFORM_SECRET_HEADER]: 'nope' } }, ENV)).status).toBe(403);
    expect((await appWith(host).request('/internal/attachment-size?scopeId=nope', { headers: authed() }, ENV)).status).toBe(400);

    const older = fakeHost();
    const refused = await appWith(older).request(url, { headers: authed() }, ENV);
    expect(refused.status).toBe(501);
    expect((await refused.json()).error).toMatch(/attachment bytes/);
  });

  // #2314: one orphan-attachment pass, asked of THIS deployment by the platform's sweep. The body is
  // parsed here: `dryRun` must be said, `copiesSettled` must be the platform's `true`, and no
  // instant crosses (a `now` is stripped, so the host's own clock is the only one the pass sees).
  it('runs an orphan-attachment pass behind the gate, on its own clock, and 501s on a host that cannot', async () => {
    const seen: unknown[] = [];
    const report = { listed: 1, candidates: 1, orphans: 1, deleted: 0, keys: ['k'], dryRun: true };
    const host = fakeHost({
      sweepOrphanAttachments: async (...args: unknown[]) => (seen.push(args), report),
    });
    const post = (h: VerticalScopeHost, body: unknown, headers: Record<string, string> = authed()) =>
      appWith(h).request('/internal/attachment-sweep', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }, ENV);
    const body = { tenantId: TENANT, scopeId: SCOPE, dryRun: true, copiesSettled: true, expectedVersionId: 'v1' };

    const ok = await post(host, { ...body, now: '2099-01-01T00:00:00.000Z' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual(report);
    expect(seen).toEqual([[TENANT, SCOPE, { dryRun: true, copiesSettled: true, expectedVersionId: 'v1' }]]);

    // A destructive pass writes its own log line, keys and all; a dry run writes none.
    const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let destructive: Response;
    try {
      await post(host, body);
      expect(logged).not.toHaveBeenCalled();
      destructive = await post(host, { ...body, dryRun: false, limit: 10 });
      expect(logged).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(logged.mock.calls[0]![0]))).toEqual({
        host: 'orphan-attachment-sweep', tenantId: TENANT, scopeId: SCOPE, listed: 1, candidates: 1, orphans: 1, deleted: 0, keys: ['k'],
      });
    } finally {
      logged.mockRestore();
    }
    expect(destructive.status).toBe(200);
    expect(seen[2]).toEqual([TENANT, SCOPE, { dryRun: false, copiesSettled: true, expectedVersionId: 'v1', limit: 10 }]);

    expect((await post(host, body, {})).status).toBe(403);
    // A pass whose mode is not said, or that does not carry the platform's word on the ledger, is refused.
    expect((await post(host, { tenantId: TENANT, scopeId: SCOPE, copiesSettled: true, expectedVersionId: 'v1' })).status).toBe(400);
    expect((await post(host, { ...body, copiesSettled: false })).status).toBe(400);
    expect((await post(host, { tenantId: TENANT, scopeId: SCOPE, dryRun: true, expectedVersionId: 'v1' })).status).toBe(400);
    // Nor a pass that does not say which version it was routed to.
    expect((await post(host, { tenantId: TENANT, scopeId: SCOPE, dryRun: true, copiesSettled: true })).status).toBe(400);
    expect(seen).toHaveLength(3);

    const refused = await post(fakeHost(), body);
    expect(refused.status).toBe(501);
    expect((await refused.json()).error).toMatch(/orphan attachments/);
  });

  // #2350: a destructive pass that could not bring the scope's licence up to date says so in the
  // deployment's own line too, beside the keys it deleted.
  it("names a failed licence update in a destructive pass's log line", async () => {
    const report = { listed: 1, candidates: 1, orphans: 1, deleted: 1, keys: ['k'], dryRun: false, consumeFailed: true as const };
    const host = fakeHost({ sweepOrphanAttachments: async () => report });
    const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const res = await appWith(host).request('/internal/attachment-sweep', {
        method: 'POST',
        headers: { ...authed(), 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, dryRun: false, copiesSettled: true, expectedVersionId: 'v1' }),
      }, ENV);
      expect(res.status).toBe(200);
      expect(JSON.parse(String(logged.mock.calls[0]![0]))).toMatchObject({ host: 'orphan-attachment-sweep', deleted: 1, consumeFailed: true, keys: ['k'] });
    } finally {
      logged.mockRestore();
    }
  });

  // #2350: a destructive pass the scope refuses for want of its own dry-run licence answers a 409
  // whose problem document carries the reason, which is what the platform's phase reads to dry-run
  // the scope in the same visit instead of counting it refused.
  it('answers an unlicensed destructive pass with a conflict that carries its reason', async () => {
    const host = fakeHost({
      sweepOrphanAttachments: async () => {
        throw substratError('conflict', 'refused: this scope holds no orphan-sweep dry run', { reason: ORPHAN_SWEEP_UNLICENSED });
      },
    });
    const res = await appWith(host).request('/internal/attachment-sweep', {
      method: 'POST',
      headers: { ...authed(), 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, dryRun: false, copiesSettled: true, expectedVersionId: 'v1' }),
    }, ENV);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'conflict', reason: ORPHAN_SWEEP_UNLICENSED });
  });

  // #618: the journal read is the platform's door to a settled intent's full `last_error`,
  // which lives in THIS deployment's DO. The query string is the filter — parsed here, not
  // trusted onward — so a console can ask for one provider's traffic.
  it('passes the history filter through to the host', async () => {
    const host = fakeHost();
    const res = await appWith(host).request(
      `/internal/platform-requests/history?tenantId=${TENANT}&scopeId=${SCOPE}&kind=connector:scrive&status=failed&limit=5`,
      { headers: authed() },
      ENV,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ kind: 'connector:scrive', status: 'failed', limit: 5 }]);
  });

  // #4183: a drain that pages asks for one page and hands back the cursor; one that does not gets
  // the whole list, as a control plane from before pages reads it.
  it('answers a page, or one request by id, only when asked for', async () => {
    const host = fakeHost();
    const base = `/internal/platform-requests?tenantId=${TENANT}&scopeId=${SCOPE}`;
    const paged = await appWith(host).request(`${base}&page=1&after=42`, { headers: authed() }, ENV);
    expect(await paged.json()).toEqual({ requests: [], next: '42', pending: 0 });
    const first = await appWith(host).request(`${base}&page=1`, { headers: authed() }, ENV);
    expect(await first.json()).toEqual({ requests: [], next: null, pending: 0 });
    const whole = await appWith(host).request(base, { headers: authed() }, ENV);
    expect(await whole.json()).toEqual([]);
    // One request by id, in the whole list's shape: itself alone, or nothing.
    const known = await appWith(host).request(`${base}&id=known`, { headers: authed() }, ENV);
    expect(await known.json()).toEqual([{ id: 'known' }]);
    const gone = await appWith(host).request(`${base}&id=gone`, { headers: authed() }, ENV);
    expect(await gone.json()).toEqual([]);
    expect(host.calls.filter((c) => /PlatformRequest(s|Page)?$/.test(c) && !c.includes('History'))).toEqual([
      'listPlatformRequestPage', 'listPlatformRequestPage', 'listPlatformRequests', 'getPendingPlatformRequest', 'getPendingPlatformRequest',
    ]);
  });

  it('refuses a malformed history filter rather than widening it', async () => {
    const res = await appWith(fakeHost()).request(
      `/internal/platform-requests/history?tenantId=${TENANT}&scopeId=${SCOPE}&status=nonsense`,
      { headers: authed() },
      ENV,
    );
    expect(res.status).toBe(400);
  });

  // #867: the denial log lives in THIS deployment's DO, so the platform pulls it the same
  // way it pulls the intent journal — and the query string is the filter, parsed here
  // rather than forwarded, because what it narrows is a SQL read of the scope's own log.
  it('passes the denial filter through to the host, on both reads', async () => {
    const host = fakeHost();
    const q = `scopeId=${SCOPE}&actor=${ACTOR_ULID}&permission=perm:use&limit=5`;
    const rows = await appWith(host).request(`/internal/denials?${q}`, { headers: authed() }, ENV);
    expect(rows.status).toBe(200);
    expect(await rows.json()).toEqual([{ actor: ACTOR_ULID, permission: 'perm:use', limit: 5 }]);
    // The same filter reaches the bucketed read — one spelling, two routes.
    const sum = await appWith(host).request(`/internal/denials/summary?${q}`, { headers: authed() }, ENV);
    expect(sum.status).toBe(200);
    expect(await sum.json()).toEqual({
      buckets: [{ actor: ACTOR_ULID, permission: 'perm:use', limit: 5 }],
    });
  });

  // #1235: one record's history. Scope bytes DO cross here, so the query string is
  // parsed at this door rather than forwarded — what it names is the entity whose
  // payloads come back.
  it('passes the entity and the cursor page through to the host', async () => {
    const host = fakeHost();
    const res = await appWith(host).request(
      `/internal/history?scopeId=${SCOPE}&entityType=work-order&entityId=${ENTITY}&limit=5&cursor=01JZ0000000000000000EVT001`,
      { headers: authed() },
      ENV,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      entries: [
        {
          entityType: 'work-order',
          entityId: ENTITY,
          limit: 5,
          cursor: '01JZ0000000000000000EVT001',
        },
      ],
      nextCursor: null,
    });
    // Proof the read went to the HOST, not to an accidentally-empty default.
    expect(host.calls).toContain('entityHistoryLocal');
  });

  // #1239: facets over the scope's outbox. Counts and grouped VALUES cross here, so the
  // query string is parsed at this door rather than forwarded — what it names decides
  // which column, or which payload field, is read out of the spine.
  it('passes the whole facet query through to the host', async () => {
    const host = fakeHost();
    const res = await appWith(host).request(
      `/internal/facets?scopeId=${SCOPE}&field=currency&type=order.placed` +
        `&since=2026-09-01T00:00:00.000Z&until=2026-09-08T00:00:00.000Z&limit=25`,
      { headers: authed() },
      ENV,
    );
    expect(res.status).toBe(200);
    // The fake echoes its input back as the bucket value, so this is the input the host saw.
    const body = (await res.json()) as { buckets: { value: string }[] };
    expect(JSON.parse(body.buckets[0]!.value)).toEqual({
      groupBy: { kind: 'payload', field: 'currency' },
      type: 'order.placed',
      since: '2026-09-01T00:00:00.000Z',
      until: '2026-09-08T00:00:00.000Z',
      limit: 25,
    });
    expect(host.calls).toContain('facetEventsLocal');
  });

  /**
   * An envelope grouping is a NAMED dimension, not a column name — the route turns
   * `groupBy` into `{ kind }` and the contract's enum is what keeps the query shape
   * fixed. A `field` wins when both are present, which is the transport's one piece of
   * precedence and is pinned here so it cannot drift into the opposite rule.
   */
  it('reads an envelope dimension as a kind, and lets a payload field win over one', async () => {
    const host = fakeHost();
    const dimension = await appWith(host).request(
      `/internal/facets?scopeId=${SCOPE}&groupBy=operation`,
      { headers: authed() },
      ENV,
    );
    const dimensionBody = (await dimension.json()) as { buckets: { value: string }[] };
    expect(JSON.parse(dimensionBody.buckets[0]!.value).groupBy).toEqual({ kind: 'operation' });

    const both = await appWith(host).request(
      `/internal/facets?scopeId=${SCOPE}&groupBy=operation&field=currency`,
      { headers: authed() },
      ENV,
    );
    const bothBody = (await both.json()) as { buckets: { value: string }[] };
    expect(JSON.parse(bothBody.buckets[0]!.value).groupBy).toEqual({ kind: 'payload', field: 'currency' });
  });

  it('refuses a malformed facet input rather than widening it', async () => {
    const host = fakeHost();
    // A dimension the enum does not name — never a column spliced into the query.
    const unknown = await appWith(host).request(
      `/internal/facets?scopeId=${SCOPE}&groupBy=payload_json`,
      { headers: authed() },
      ENV,
    );
    expect(unknown.status).toBe(400);
    // A payload field that is not a bare name — the JSON path is bound, and the name's
    // own pattern is what keeps it one level deep.
    const nested = await appWith(host).request(
      `/internal/facets?scopeId=${SCOPE}&field=order.currency`,
      { headers: authed() },
      ENV,
    );
    expect(nested.status).toBe(400);
    // Over the contract ceiling. Refused at the boundary, never silently clamped.
    const wide = await appWith(host).request(
      `/internal/facets?scopeId=${SCOPE}&groupBy=type&limit=5000`,
      { headers: authed() },
      ENV,
    );
    expect(wide.status).toBe(400);
    expect(host.calls).not.toContain('facetEventsLocal');
  });

  // #1237: the causal walk. Payloads cross here — every step is a history entry — so
  // the query is parsed at this door like the two reads above it: the event id has
  // to be one, and the depth cap is the contract's, refused rather than clamped.
  it('passes the event and the depth cap through to the host', async () => {
    const host = fakeHost();
    const res = await appWith(host).request(
      `/internal/cause?scopeId=${SCOPE}&eventId=${EVENT}&maxDepth=5`,
      { headers: authed() },
      ENV,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { chain: unknown[]; terminal: string };
    expect(body.chain).toEqual([]);
    // The fake echoes the parsed input as `terminal`: `maxDepth` arrived as a number,
    // not the string the query carried.
    expect(JSON.parse(body.terminal)).toEqual({ eventId: EVENT, maxDepth: 5 });
    expect(host.calls).toContain('eventCauseLocal');
  });

  it('refuses a malformed cause input rather than widening it', async () => {
    const host = fakeHost();
    // No event named — a walk has to start somewhere.
    const bare = await appWith(host).request(`/internal/cause?scopeId=${SCOPE}`, { headers: authed() }, ENV);
    expect(bare.status).toBe(400);
    // Not an id at all.
    const junk = await appWith(host).request(
      `/internal/cause?scopeId=${SCOPE}&eventId=not-an-event`,
      { headers: authed() },
      ENV,
    );
    expect(junk.status).toBe(400);
    // Over the contract ceiling, and below the floor. Neither is clamped.
    for (const depth of ['5000', '0', '-1', 'ten']) {
      const res = await appWith(host).request(
        `/internal/cause?scopeId=${SCOPE}&eventId=${EVENT}&maxDepth=${depth}`,
        { headers: authed() },
        ENV,
      );
      expect(res.status, `maxDepth=${depth}`).toBe(400);
    }
    expect(host.calls).not.toContain('eventCauseLocal');
  });

  // #1237: one call's events. Payloads cross here too, so the id and the cap are parsed at
  // this door — and a missing id is refused, because a read matching nothing-in-particular
  // is the one that would gather every unattributed event under one imaginary call.
  it('passes the invocation and the cap through to the host', async () => {
    const host = fakeHost();
    const res = await appWith(host).request(
      `/internal/invocation?scopeId=${SCOPE}&invocationId=${EVENT}&limit=5`,
      { headers: authed() },
      ENV,
    );
    expect(res.status).toBe(200);
    // The fake echoes the parsed input: `limit` arrived as a number, not the query's string.
    expect(await res.json()).toEqual({ events: [{ invocationId: EVENT, limit: 5 }], truncated: false });
    expect(host.calls).toContain('invocationEventsLocal');
  });

  it('refuses a malformed invocation input rather than widening it', async () => {
    const host = fakeHost();
    const bare = await appWith(host).request(`/internal/invocation?scopeId=${SCOPE}`, { headers: authed() }, ENV);
    expect(bare.status).toBe(400);
    for (const limit of ['5000', '0', 'ten']) {
      const res = await appWith(host).request(
        `/internal/invocation?scopeId=${SCOPE}&invocationId=${EVENT}&limit=${limit}`,
        { headers: authed() },
        ENV,
      );
      expect(res.status, `limit=${limit}`).toBe(400);
    }
    expect(host.calls).not.toContain('invocationEventsLocal');
  });

  // #1525: the scope's dead letters. Paged, so the cap and the cursor are parsed at this
  // door — a request for a page bigger than the ceiling is refused, not quietly clipped.
  it('passes the dead-letter page through to the host', async () => {
    const host = fakeHost();
    const cursor = `${EVENT}|@test/doomed`;
    const res = await appWith(host).request(
      `/internal/dead-letters?scopeId=${SCOPE}&limit=5&cursor=${encodeURIComponent(cursor)}`,
      { headers: authed() },
      ENV,
    );
    expect(res.status).toBe(200);
    // The fake echoes the parsed input: `limit` arrived as a number, the cursor whole.
    expect(await res.json()).toEqual({ entries: [{ limit: 5, cursor }], nextCursor: null });
    expect(host.calls).toContain('deadLettersLocal');
  });

  // #1744: the lifecycle replay. POST — the declaration is the body — and parsed here, so a
  // window that is not an instant, or a machine bigger than any declared, never reaches it.
  const FLOW = {
    entityType: 'conversation',
    lifecycle: { field: 'state', initial: 'new', states: { new: { on: { 'desk/open': 'open' } }, open: { terminal: true } } },
    since: '2026-09-01T00:00:00Z',
    until: '2026-09-08T00:00:00Z',
  };
  const postFlow = (host: VerticalScopeHost, body: unknown) =>
    appWith(host).request(
      '/internal/lifecycle-flow',
      { method: 'POST', headers: { ...authed(), 'content-type': 'application/json' }, body: JSON.stringify(body) },
      ENV,
    );

  it('passes a lifecycle replay through to the host', async () => {
    const host = fakeHost();
    const res = await postFlow(host, { scopeId: SCOPE, ...FLOW });
    expect(res.status).toBe(200);
    // The scope id is the route's; only the replay's own input reaches the host.
    expect(await res.json()).toEqual({ echoed: FLOW });
    expect(host.calls).toContain('lifecycleFlowLocal');
  });

  it('refuses a malformed lifecycle replay rather than running it', async () => {
    const host = fakeHost();
    const huge = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`s${i}`, {}]));
    for (const body of [
      { scopeId: SCOPE, ...FLOW, since: 'last tuesday' },
      { scopeId: SCOPE, ...FLOW, lifecycle: { ...FLOW.lifecycle, states: huge } },
      { ...FLOW },
    ]) {
      expect((await postFlow(host, body)).status).toBe(400);
    }
    expect(host.calls).not.toContain('lifecycleFlowLocal');
  });

  // #1750: business volumes per bucket. POST — the pairs are the body — and parsed here, so
  // a window past the cap or a fractional anchor never reaches the scope.
  const SERIES = {
    moves: [{ entityType: 'conversation', operation: 'desk/close' }],
    since: '2026-09-01T00:00:00.000Z',
    until: '2026-09-02T00:00:00.000Z',
    bucketMinutes: 30,
  };
  const postSeries = (host: VerticalScopeHost, body: unknown) =>
    appWith(host).request(
      '/internal/operation-series',
      { method: 'POST', headers: { ...authed(), 'content-type': 'application/json' }, body: JSON.stringify(body) },
      ENV,
    );

  it('passes an operation series through to the host, without the scope id', async () => {
    const host = fakeHost();
    const res = await postSeries(host, { scopeId: SCOPE, ...SERIES });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ echoed: SERIES });
    expect(host.calls).toContain('operationSeriesLocal');
  });

  it('refuses a malformed operation series rather than running it', async () => {
    const host = fakeHost();
    for (const body of [
      { scopeId: SCOPE, ...SERIES, until: '2026-09-09T00:00:01.000Z' },
      { scopeId: SCOPE, ...SERIES, since: '2026-09-01T00:00:00.500Z' },
      { scopeId: SCOPE, ...SERIES, moves: [] },
      { ...SERIES },
    ]) {
      expect((await postSeries(host, body)).status).toBe(400);
    }
    expect(host.calls).not.toContain('operationSeriesLocal');
  });

  it('refuses a malformed dead-letter page rather than widening it', async () => {
    const host = fakeHost();
    for (const limit of ['5000', '0', 'ten']) {
      const res = await appWith(host).request(
        `/internal/dead-letters?scopeId=${SCOPE}&limit=${limit}`,
        { headers: authed() },
        ENV,
      );
      expect(res.status, `limit=${limit}`).toBe(400);
    }
    expect(host.calls).not.toContain('deadLettersLocal');
  });

  it('refuses a malformed history input rather than widening it', async () => {
    const host = fakeHost();
    // No entity named at all — a history read with no subject would walk the whole outbox.
    const bare = await appWith(host).request(`/internal/history?scopeId=${SCOPE}`, { headers: authed() }, ENV);
    expect(bare.status).toBe(400);
    // Over the contract ceiling. Refused at the boundary, never silently clamped.
    const wide = await appWith(host).request(
      `/internal/history?scopeId=${SCOPE}&entityType=work-order&entityId=${ENTITY}&limit=5000`,
      { headers: authed() },
      ENV,
    );
    expect(wide.status).toBe(400);
    expect(host.calls).not.toContain('entityHistoryLocal');
  });

  // #1686: the operator's capability read. The query string is the filter, decoded by the
  // contracts decoder (the same one the control plane's staff route uses), and the route sits
  // behind the platform secret like every /internal read.
  describe('the capability directory read (#1686)', () => {
    const path = (q = '') => `/internal/capabilities?scopeId=${SCOPE}${q}`;

    it('passes the filter through to the host, decoded', async () => {
      const host = fakeHost();
      const res = await appWith(host).request(
        path('&entityType=folder&entityId=F1&includeRevoked=true&limit=5&cursor=01JZ0000000000000000CPC001'),
        { headers: authed() },
        ENV,
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        entries: [{ entity: { entityType: 'folder', entityId: 'F1' }, includeRevoked: true, limit: 5, cursor: '01JZ0000000000000000CPC001' }],
        nextCursor: null,
      });
      // The twin: an unnarrowed read forwards an empty filter, not an invented one.
      const bare = await appWith(host).request(path(), { headers: authed() }, ENV);
      expect(await bare.json()).toEqual({ entries: [{}], nextCursor: null });
    });

    it('is behind the platform secret, and reads nothing without it', async () => {
      const host = fakeHost();
      expect((await appWith(host).request(path(), {}, ENV)).status).toBe(403);
      expect((await appWith(host).request(path(), { headers: { [PLATFORM_SECRET_HEADER]: 'nope' } }, ENV)).status).toBe(403);
      expect(host.calls).not.toContain('listCapabilitiesLocal');
      expect((await appWith(host).request(path(), { headers: authed() }, ENV)).status).toBe(200);
    });

    it('refuses a malformed filter rather than widening it', async () => {
      const host = fakeHost();
      for (const bad of ['&limit=201', '&limit=0', '&cursor=nope', '&entityType=folder', '&entityId=F1', '&includeRevoked=maybe']) {
        const res = await appWith(host).request(path(bad), { headers: authed() }, ENV);
        expect([bad, res.status]).toEqual([bad, 400]);
      }
      expect(host.calls).not.toContain('listCapabilitiesLocal');
    });
  });

  describe('the operator’s capability revoke (#1686)', () => {
    const revoke = (
      body: unknown,
      headers: Record<string, string> = authed({ 'content-type': 'application/json' }),
      host = fakeHost(),
    ) => {
      const res = appWith(host).request(
        '/internal/capabilities/revoke',
        { method: 'POST', headers, body: JSON.stringify(body) },
        ENV,
      );
      return { host, res };
    };

    it('revokes in the host and answers the record as it stood, naming the operator to the host', async () => {
      const args: unknown[][] = [];
      const host = fakeHost();
      const original = host.revokeCapabilityLocal.bind(host);
      host.revokeCapabilityLocal = async (...a) => {
        args.push(a);
        return original(...a);
      };
      const { res } = revoke({ scopeId: SCOPE, capabilityId: CAPABILITY, actor: OPERATOR }, undefined, host);
      const answer = await res;
      expect(answer.status).toBe(200);
      // A control plane from before the tenant rode the call names none, and the host is told none.
      expect(args).toEqual([[SCOPE, CAPABILITY, OPERATOR, undefined]]);
      // The answer is parsed on the way out: the record, and nothing a record does not declare.
      expect(await answer.json()).toEqual({ before: { ...LIVE_LINK, revokedBy: null } });
      // The tenant the platform revokes for rides the query, for the host to hold the scope to.
      const withTenant = await appWith(host).request(
        `/internal/capabilities/revoke?tenantId=${TENANT}`,
        { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ scopeId: SCOPE, capabilityId: CAPABILITY, actor: OPERATOR }) },
        ENV,
      );
      expect(withTenant.status).toBe(200);
      expect(args[1]).toEqual([SCOPE, CAPABILITY, OPERATOR, TENANT]);
    });

    it('a capability the scope does not hold is `{ before: null }` with a 200, never a 404', async () => {
      const { res } = revoke({ scopeId: SCOPE, capabilityId: '01JZ0000000000000000CAP999', actor: OPERATOR });
      const answer = await res;
      expect(answer.status).toBe(200);
      expect(await answer.json()).toEqual({ before: null });
    });

    it('is behind the platform secret, and revokes nothing without it', async () => {
      const body = { scopeId: SCOPE, capabilityId: CAPABILITY, actor: OPERATOR };
      const unauthed: Record<string, string>[] = [
        { 'content-type': 'application/json' },
        { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: 'nope' },
      ];
      for (const headers of unauthed) {
        const { host, res } = revoke(body, headers);
        expect((await res).status).toBe(403);
        expect(host.calls).not.toContain('revokeCapabilityLocal');
      }
      // The twin: the same body with the secret does reach the host.
      const { host, res } = revoke(body);
      expect((await res).status).toBe(200);
      expect(host.calls).toContain('revokeCapabilityLocal');
    });

    it('refuses a malformed body before the host is reached', async () => {
      for (const body of [
        { scopeId: SCOPE, capabilityId: CAPABILITY },
        { scopeId: SCOPE, capabilityId: 'nope', actor: OPERATOR },
        { scopeId: 'nope', capabilityId: CAPABILITY, actor: OPERATOR },
        { scopeId: SCOPE, capabilityId: CAPABILITY, actor: OPERATOR, tenantId: TENANT },
      ]) {
        const { host, res } = revoke(body);
        expect([body, (await res).status]).toEqual([body, 400]);
        expect(host.calls).not.toContain('revokeCapabilityLocal');
      }
    });
  });

  it('refuses a malformed denial filter rather than widening it', async () => {
    // Over the contract ceiling. Refused at the boundary, never silently clamped — the
    // log's volume is attacker-influenceable, so an unbounded read is the wrong default.
    const res = await appWith(fakeHost()).request(
      `/internal/denials?scopeId=${SCOPE}&limit=5000`,
      { headers: authed() },
      ENV,
    );
    expect(res.status).toBe(400);
  });

  it('restore re-projects roles for the tenant it names', async () => {
    const host = fakeHost();
    await appWith(host).request(
      '/internal/restore',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, tables: [] }),
      },
      ENV,
    );
    expect(host.calls).toContain('restoreScopeLocal');
    expect(host.calls).toContain('projectRolesLocal');
  });

  it("restore hands the host the dump's source scope and exactness, and nothing when the platform sends none (#1869)", async () => {
    const seen: unknown[] = [];
    const host = fakeHost({
      restoreScopeLocal: async (_s, _t, opts) => {
        seen.push([opts?.sourceScopeId, opts?.exact]);
        return { tables: 0 };
      },
    });
    const SOURCE = '01JZ0000000000000000SCP002';
    // The last one is malformed, and refused rather than passed on.
    const cases = [
      [{ sourceScopeId: SOURCE, exact: true }, 200],
      [{}, 200],
      [{ sourceScopeId: 'scope:x' }, 400],
      // `exact` vouches for a named source: without one it is refused, never passed on.
      [{ exact: true }, 400],
    ] as const;
    for (const [extra, status] of cases) {
      const res = await appWith(host).request(
        '/internal/restore',
        {
          method: 'POST',
          headers: authed({ 'content-type': 'application/json' }),
          body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, tables: [], ...extra }),
        },
        ENV,
      );
      expect(res.status).toBe(status);
    }
    expect(seen).toEqual([
      [SOURCE, true],
      [undefined, undefined],
    ]);
  });
});

describe('mountPlatformSurface — flavored routes and their hooks', () => {
  it('provision runs the host then the onProvision hook, 201', async () => {
    const host = fakeHost();
    let hooked: string | null = null;
    const res = await appWith(host, {
      onProvision: async (_env, b) => {
        hooked = b.owner;
      },
    }).request(
      '/internal/provision',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, owner: OWNER }),
      },
      ENV,
    );
    expect(res.status).toBe(201);
    expect(host.calls).toContain('provisionScopeLocal');
    expect(hooked).toBe(OWNER);
  });

  it('a provision naming ownerEmail (#3202) is refused unless the hook reports the seat reserved for it', async () => {
    type Hook = NonNullable<Parameters<typeof mountPlatformSurface<Env>>[1]['onProvision']>;
    const provision = (host: ReturnType<typeof fakeHost>, onProvision?: Hook) =>
      appWith(host, onProvision ? { onProvision } : {}).request(
        '/internal/provision',
        {
          method: 'POST',
          headers: authed({ 'content-type': 'application/json' }),
          body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, owner: OWNER, ownerEmail: 'founder@example.com' }),
        },
        ENV,
      );
    // A hook that drops the address (and so opens a first-sign-in window) is not a success.
    const dropped = await provision(fakeHost(), async () => {});
    expect(dropped.status).toBe(501);
    // One that reserved it says so, and the answer carries its word to the platform.
    const reserved = await provision(fakeHost(), async () => ({ ownerAddressReserved: true }));
    expect(reserved.status).toBe(201);
    expect(await reserved.json()).toMatchObject({ ownerAddressReserved: true });
    // With no hook nothing can reserve it, so nothing is written.
    const bare = fakeHost();
    expect((await provision(bare)).status).toBe(501);
    expect(bare.calls).not.toContain('provisionScopeLocal');
  });

  it("hands on the caller's word that the scope exists, and answers the host's refusal as a 409", async () => {
    const seen: unknown[] = [];
    const host = fakeHost({
      provisionScopeLocal: async (input) => {
        seen.push(input.existing);
        if (input.existing) throw substratError('conflict', scopeNotHeldRefusal(SCOPE));
      },
    });
    const app = appWith(host, { resolveOwner: async () => OWNER as never });
    const send = async (path: string, body: object) =>
      (await app.request(path, { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, owner: OWNER, ...body }) }, ENV)).status;
    expect([await send('/internal/provision', { existing: true }), await send('/internal/reconcile', { existing: true })]).toEqual([409, 409]);
    expect([await send('/internal/provision', {}), await send('/internal/reconcile', {})]).toEqual([201, 200]);
    expect(seen).toEqual([true, true, undefined, undefined]);
  });

  it('provision and reconcile hand the delivered connection grants to the host (#592)', async () => {
    const seen: unknown[] = [];
    const host = fakeHost({
      provisionScopeLocal: async (input) => {
        seen.push(input.connectionGrants);
      },
    });
    const grants = [{ connectionId: '01JZ0000000000000000CON001', permission: 'protocol:record-signature' }];
    const provision = await appWith(host).request(
      '/internal/provision',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, owner: OWNER, connectionGrants: grants }),
      },
      ENV,
    );
    expect(provision.status).toBe(201);
    const reconcile = await appWith(host, { resolveOwner: async () => OWNER as never }).request(
      '/internal/reconcile',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, connectionGrants: grants }),
      },
      ENV,
    );
    expect(reconcile.status).toBe(200);
    expect(seen).toEqual([grants, grants]);
  });

  it("provision hands a child's link to the host and answers back the one it holds (#2995)", async () => {
    const PARENT = '01JZ0000000000000000PARNT1';
    const seen: unknown[] = [];
    const host = fakeHost({
      provisionScopeLocal: async (input) => {
        seen.push(input.parentScopeId);
        return input.parentScopeId === undefined ? {} : { parentScopeId: input.parentScopeId };
      },
    });
    const provision = (body: Record<string, unknown>) =>
      appWith(host).request(
        '/internal/provision',
        {
          method: 'POST',
          headers: authed({ 'content-type': 'application/json' }),
          body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, owner: OWNER, ...body }),
        },
        ENV,
      );
    // A sibling's `parentScopeId` names the scope that asked; only `childOf` is a link.
    const sibling = await provision({ parentScopeId: PARENT });
    expect(await sibling.json()).not.toHaveProperty('childOf');
    const child = await provision({ parentScopeId: PARENT, childOf: PARENT });
    expect(child.status).toBe(201);
    expect(await child.json()).toMatchObject({ childOf: PARENT });
    expect(seen).toEqual([undefined, PARENT]);
  });

  it("reconcile tells the hook which child it runs for, as the child's provision did (#4137)", async () => {
    const PARENT = '01JZ0000000000000000PARNT1';
    // What the scope holds: fixed by the first provision, answered again to a call that names neither.
    const held: { scopeType?: string; parentScopeId?: string } = {};
    const hooked: Record<string, unknown>[] = [];
    const host = fakeHost({
      provisionScopeLocal: async (input) => {
        held.scopeType ??= input.scopeType;
        held.parentScopeId ??= input.parentScopeId;
        return held;
      },
    });
    const post = (path: string, body: Record<string, unknown>) =>
      appWith(host, {
        resolveOwner: async () => OWNER as never,
        onProvision: async (_env, { scopeType, parentScopeId, childOf }) => void hooked.push({ scopeType, parentScopeId, childOf }),
      }).request(
        path,
        { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, ...body }) },
        ENV,
      );
    const child = { scopeType: 'record', parentScopeId: PARENT, childOf: PARENT };
    expect((await post('/internal/provision', { owner: OWNER, ...child })).status).toBe(201);
    expect((await post('/internal/reconcile', {})).status).toBe(200);
    expect(hooked).toEqual([child, child]);
  });

  it("a hook seating a role its scope type lacks answers the refusal as itself, after the kernel's seat ran (#4137)", async () => {
    const steps: string[] = [];
    const host = fakeHost({
      provisionScopeLocal: async () => void steps.push('seat'),
      noteServedLocal: async () => (steps.push('noted'), { noted: true }),
    });
    const res = await appWith(host, {
      resolveOwner: async () => OWNER as never,
      onProvision: async () => {
        steps.push('hook');
        throw roleNotOnScopeType("role 'parent-only' does not exist on a 'record' scope: the app declares it on other scope types only");
      },
    }).request(
      '/internal/reconcile',
      { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE }) },
      { ...ENV, SUBSTRAT_VERSION_ID: 'v4' },
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'forbidden', reason: ROLE_NOT_ON_SCOPE_TYPE });
    // The refusal says which version refused, so the platform ends the ask only for the version it is due.
    expect(res.headers.get(RUNNING_VERSION_HEADER)).toBe('v4');
    // The kernel's seat is committed before the app's hook runs; the roster word still follows the hook (#1902).
    expect(steps).toEqual(['seat', 'hook']);
  });

  it('a reconcile answer names the version the deployment runs, and nothing when the platform bound none (#4137)', async () => {
    const reconcile = (env: Env) =>
      appWith(fakeHost(), { resolveOwner: async () => OWNER as never }).request(
        '/internal/reconcile',
        { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE }) },
        env,
      );
    const named = await reconcile({ ...ENV, SUBSTRAT_VERSION_ID: 'v4' } as Env);
    expect(named.status).toBe(200);
    expect(named.headers.get(RUNNING_VERSION_HEADER)).toBe('v4');
    expect((await reconcile(ENV)).headers.has(RUNNING_VERSION_HEADER)).toBe(false);
  });

  it.each([
    ['with an owner', { resolveOwner: async () => OWNER as never }, {}],
    ['of an environment without one', { resolveOwner: async () => null }, { ownerless: 'seat', environment: true }],
  ])('a reconcile %s says when the store here is marked a kept copy, and nothing otherwise', async (_of, deps, body) => {
    const reconcile = async (noted: { noted: boolean; keptCopy?: true }) =>
      (await appWith(fakeHost({ noteServedLocal: async () => noted, seatScopeLocal: async () => undefined }), deps).request(
        '/internal/reconcile',
        { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, ...body }) },
        ENV,
      )).json();
    expect(await reconcile({ noted: false, keptCopy: true })).toMatchObject({ scopeId: SCOPE, keptCopy: true });
    expect(await reconcile({ noted: true })).not.toHaveProperty('keptCopy');
  });

  /**
   * The repair has to include the vertical's OWN half, or it repairs nothing a vertical
   * created for itself. An install that predates a new service principal has no other
   * route to one: `/internal/provision` is called at install and never again.
   */
  it('reconcile runs onProvision with the resolved owner', async () => {
    const seen: unknown[] = [];
    const res = await appWith(fakeHost(), {
      resolveOwner: async () => OWNER as never,
      onProvision: async (_env, body) => {
        seen.push(body);
      },
    }).request(
      '/internal/reconcile',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE }),
      },
      ENV,
    );
    expect(res.status).toBe(200);
    // The owner it was handed is the RE-SOURCED one — the body carries none.
    expect(seen).toEqual([{ tenantId: TENANT, scopeId: SCOPE, owner: OWNER }]);
  });

  it('reconcile 501s when no resolveOwner is supplied', async () => {
    const res = await appWith(fakeHost()).request(
      '/internal/reconcile',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE }),
      },
      ENV,
    );
    expect(res.status).toBe(501);
  });

  it('reconcile 409s when the owner-of-record is missing', async () => {
    const res = await appWith(fakeHost(), { resolveOwner: async () => null }).request(
      '/internal/reconcile',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE }),
      },
      ENV,
    );
    expect(res.status).toBe(409);
  });

  /**
   * #2263: with no owner of record, a caller that accepts it gets the ownerless reconcile — the
   * version's declared tuples seated, the recorded-off carry re-applied, and nothing else. The
   * twins: without `ownerless` the refusal is what it always was (an entitlements delivery must
   * never read a seat as its projection), and a host built before `seatScopeLocal` refuses too.
   */
  /**
   * D-83: a named environment's scope is seated through its own route, with its peers capped. A host
   * that cannot apply the cap is refused before anything is seated, so no declared peer is seated
   * uncapped; the reconcile route no longer carries a cap at all.
   */
  describe('the environment seat (D-83)', () => {
    const seat = (host: VerticalScopeHost, body: Record<string, unknown>) =>
      appWith(host, { resolveOwner: async () => null }).request(
        '/internal/environment-seat',
        { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, ...body }) },
        ENV,
      );
    const peerCap = { 'acme/notes': ['doc:read'] };

    it('seats ownerless with the cap and its own sealing keys, and runs no provision', async () => {
      const key = { connectionId: 'conn-own', provider: 'acme', keyId: 'k1', publicKey: 'pk' };
      const seen: Parameters<NonNullable<VerticalScopeHost['seatScopeLocal']>>[0][] = [];
      const host = fakeHost({
        appliesPeerCap: true,
        seatScopeLocal: async (input) => (seen.push(input), { sealingKeys: input.connectionKeys?.length, peerCapped: true as const }),
      });
      const res = await seat(host, { peerCap, connectionKeys: [key] });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ scopeId: SCOPE, owner: null, peerCapped: true, sealingKeys: 1 });
      expect(seen.map((s) => [s.peerCap, s.connectionKeys])).toEqual([[peerCap, [key]]]);
      expect(host.calls).not.toContain('provisionScopeLocal');
    });

    it('refuses, seating nothing, a host that cannot apply the cap, and a body with no cap', async () => {
      const seen: unknown[] = [];
      const old = fakeHost({ seatScopeLocal: async (input) => void seen.push(input) });
      expect((await seat(old, { peerCap })).status).toBe(501);
      const capable = fakeHost({ appliesPeerCap: true, seatScopeLocal: async (input) => (seen.push(input), { peerCapped: true as const }) });
      expect((await seat(capable, {})).status).toBeGreaterThanOrEqual(400);
      expect(seen).toEqual([]);
    });
  });

  describe('the ownerless reconcile (#2263)', () => {
    const reconcile = (host: VerticalScopeHost, deps: Parameters<typeof appWith>[1], extra: Record<string, unknown> = {}) =>
      appWith(host, deps).request(
        '/internal/reconcile',
        {
          method: 'POST',
          headers: authed({ 'content-type': 'application/json' }),
          body: JSON.stringify({
            tenantId: TENANT,
            scopeId: SCOPE,
            entitlements: [],
            identityLinks: [],
            connectionKeys: [],
            connectionGrants: [{ connectionId: 'conn-1', permission: 'x:read' }],
            switchedOffPeers: ['acme/board-room'],
            // A shape that retires a key: the ownerless path must never reach a retirement.
            entityGrants: [{ entityType: 'room', permissions: ['x:read'], retired: ['x:old'], bootstrap: true, holder: 'grantee' }],
            ...extra,
          }),
        },
        ENV,
      );
    const seatingHost = () => {
      const seen: unknown[] = [];
      const host = fakeHost({
        seatScopeLocal: async (input) => {
          seen.push(input);
          return { switchedOff: [] };
        },
      });
      return { host, seen };
    };

    it('no resolveOwner: seats only, answers owner null, and runs neither the provision nor onProvision', async () => {
      const { host, seen } = seatingHost();
      const hooked: unknown[] = [];
      const res = await reconcile(host, { onProvision: async (_e, b) => void hooked.push(b) }, { ownerless: 'seat' });
      expect(res.status).toBe(200);
      const answer = (await res.json()) as Record<string, unknown>;
      expect(answer).toMatchObject({ tenantId: TENANT, scopeId: SCOPE, owner: null });
      // No retirement or bound-shape report: the platform's receipt reads it as not finished.
      expect(answer).not.toHaveProperty('retirementsLeftOpen');
      expect(answer).not.toHaveProperty('boundShapeTypes');
      // The seat carries the grants, the carry and the entitlements (#3721), and none of the rest
      // of the projection: no identity links, sealing keys or entity-grant shapes.
      expect(seen).toEqual([
        {
          tenantId: TENANT,
          scopeId: SCOPE,
          connectionGrants: [{ connectionId: 'conn-1', permission: 'x:read' }],
          switchedOffPeers: ['acme/board-room'],
          entitlements: [],
        },
      ]);
      expect(host.calls).not.toContain('provisionScopeLocal');
      expect(hooked).toEqual([]);
    });

    /**
     * A vertical that KEEPS an owner of record and found none for this scope (an unclaimed seat)
     * is owed the full reconcile once the record exists. Seating it and answering 200 would let
     * the platform record the version as reconciled and never come back, so it stays the 409.
     */
    it('resolveOwner finds none: 409 with or without ownerless, and nothing seated or provisioned', async () => {
      const { host, seen } = seatingHost();
      // The last: an environment whose caller did not accept the ownerless reconcile.
      for (const extra of [{ ownerless: 'seat' }, {}, { environment: true }]) {
        const res = await reconcile(host, { resolveOwner: async () => null }, extra);
        expect(res.status).toBe(409);
        expect(((await res.json()) as { error: string }).error).toMatch(/no owner of record for scope .*do not run the install again/);
      }
      expect(seen).toEqual([]);
      expect(host.calls).not.toContain('provisionScopeLocal');
    });

    /**
     * D-83: an environment's script holds no owner record, because nothing installed the app there.
     * Its scope is seated with its own connection's sealing keys, and no owner is made up: the
     * provision, which seats one, never runs. An app that keeps no record gets the keys there too.
     */
    it('an environment with no owner of record: seated ownerless, with its own sealing keys', async () => {
      const key = { connectionId: 'conn-own', provider: 'acme', keyId: 'k1', publicKey: 'pk' };
      const seen: Parameters<NonNullable<VerticalScopeHost['seatScopeLocal']>>[0][] = [];
      const host = fakeHost({ seatScopeLocal: async (input) => (seen.push(input), { sealingKeys: input.connectionKeys?.length }) });
      const hooked: unknown[] = [];
      const onProvision = async (_e: unknown, b: unknown) => void hooked.push(b);
      for (const deps of [{ resolveOwner: async () => null, onProvision }, { onProvision }]) {
        const res = await reconcile(host, deps, { ownerless: 'seat', environment: true, connectionKeys: [key] });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ scopeId: SCOPE, owner: null, sealingKeys: 1 });
      }
      expect(seen.map((s) => s.connectionKeys)).toEqual([[key], [key]]);
      expect(host.calls).not.toContain('provisionScopeLocal');
      expect(hooked).toEqual([]);
    });

    it('twin: without ownerless, no resolveOwner is the 501 it always was', async () => {
      const { host, seen } = seatingHost();
      expect((await reconcile(host, {})).status).toBe(501);
      expect(seen).toEqual([]);
    });

    it('twin: a host built before seatScopeLocal refuses an ownerless reconcile as before', async () => {
      const host = fakeHost();
      expect((await reconcile(host, {}, { ownerless: 'seat' })).status).toBe(501);
      expect(host.calls).toEqual([]);
    });

    it('twin: with an owner of record, ownerless changes nothing — the full reconcile runs', async () => {
      const { host, seen } = seatingHost();
      const res = await reconcile(host, { resolveOwner: async () => OWNER as never }, { ownerless: 'seat' });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { owner: unknown }).owner).toBe(OWNER);
      expect(host.calls).toContain('provisionScopeLocal');
      expect(seen).toEqual([]);
    });
  });

  it('reconcile re-provisions with the resolved owner', async () => {
    const host = fakeHost();
    const res = await appWith(host, { resolveOwner: async () => OWNER as never }).request(
      '/internal/reconcile',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE }),
      },
      ENV,
    );
    expect(res.status).toBe(200);
    expect(host.calls).toContain('provisionScopeLocal');
  });

  /**
   * #2185: how many retirements the reconcile left open is what the platform records beside its
   * receipt. It never reached the platform before, so a retirement left open read as done.
   */
  it('reconcile answers how many retirements the host left open, and none when the host reports none or nonsense', async () => {
    const answers: unknown[] = [{ retirementsLeftOpen: 0 }, { retirementsLeftOpen: 2 }, undefined, { retirementsLeftOpen: -1 }];
    const host = fakeHost({ provisionScopeLocal: async () => answers.shift() as never });
    const leftOpen: unknown[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await appWith(host, { resolveOwner: async () => OWNER as never }).request(
        '/internal/reconcile',
        {
          method: 'POST',
          headers: authed({ 'content-type': 'application/json' }),
          body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE }),
        },
        ENV,
      );
      expect(res.status).toBe(200);
      leftOpen.push(((await res.json()) as { retirementsLeftOpen?: number }).retirementsLeftOpen);
    }
    expect(leftOpen).toEqual([0, 2, undefined, undefined]);
  });

  /**
   * #2184: likewise the types the scope has ever bound, which the platform records beside its
   * receipt for the binding-shape gate. A list that does not parse is left out: unknown.
   */
  it('reconcile answers the types the scope has ever bound, and none when the host reports none or nonsense', async () => {
    const answers: unknown[] = [{ boundShapeTypes: ['contact'] }, { boundShapeTypes: [] }, undefined, { boundShapeTypes: [7] }, { boundShapeTypes: [''] }, { boundShapeTypes: 'contact' }];
    const host = fakeHost({ provisionScopeLocal: async () => answers.shift() as never });
    const bound: unknown[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await appWith(host, { resolveOwner: async () => OWNER as never }).request(
        '/internal/reconcile',
        {
          method: 'POST',
          headers: authed({ 'content-type': 'application/json' }),
          body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE }),
        },
        ENV,
      );
      expect(res.status).toBe(200);
      bound.push(((await res.json()) as { boundShapeTypes?: string[] }).boundShapeTypes);
    }
    expect(bound).toEqual([['contact'], [], undefined, undefined, undefined, undefined]);
  });

  /**
   * #2430: a delivered connection grant the host skipped, naming a key reserved to a system
   * principal, is reported in the answer of each route that seats them — the provision, the full
   * reconcile and the ownerless one — so the platform reads it where it reads the rest. Empty or
   * nonsense is left out.
   */
  it('provision and both reconciles answer the connection grants the host skipped, and none when it skipped none', async () => {
    const skipped = [{ connectionId: 'conn-1', permission: 'x:run' }];
    // The provision's answer, then the full reconcile's four: reported, empty, none, nonsense.
    const answers: unknown[] = [
      { skippedConnectionGrants: skipped },
      { skippedConnectionGrants: skipped },
      { skippedConnectionGrants: [] },
      undefined,
      { skippedConnectionGrants: [{ connectionId: 7 }] },
    ];
    const host = fakeHost({
      provisionScopeLocal: async () => answers.shift() as never,
      seatScopeLocal: async () => ({ skippedConnectionGrants: skipped }),
    });
    const post = (path: string, deps: Parameters<typeof appWith>[1], body: Record<string, unknown>) =>
      appWith(host, deps).request(
        path,
        { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, ...body }) },
        ENV,
      );
    const reported = async (res: Response) => ((await res.json()) as { skippedConnectionGrants?: unknown }).skippedConnectionGrants;
    expect(await reported(await post('/internal/provision', {}, { owner: OWNER }))).toEqual(skipped);
    for (const expected of [skipped, undefined, undefined, undefined]) {
      expect(await reported(await post('/internal/reconcile', { resolveOwner: async () => OWNER as never }, {}))).toEqual(expected);
    }
    expect(await reported(await post('/internal/reconcile', {}, { ownerless: 'seat' }))).toEqual(skipped);
  });

  /**
   * App contracts step 5b: the contract bindings the platform delivers reach the host on the
   * provision and both reconciles, and the host's counts come back in the answer. A body without
   * the field hands the host none, so its markers stay as they are.
   */
  it('provision and both reconciles hand the host the delivered contract bindings, and answer what it did', async () => {
    const bindings = [{ callerScopeId: '01JZ0000000000000000SCP002', vertical: 'acme/notes', contracts: ['@acme/board.notes@1'] }];
    const handed: unknown[] = [];
    const applied = { bound: 1, unbound: 0 };
    const host = fakeHost({
      provisionScopeLocal: async (input) => (handed.push(input.contractBindings), { contractBindings: applied }),
      seatScopeLocal: async (input) => (handed.push(input.contractBindings), { contractBindings: applied }),
    });
    const post = (path: string, deps: Parameters<typeof appWith>[1], body: Record<string, unknown>) =>
      appWith(host, deps).request(
        path,
        { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, ...body }) },
        ENV,
      );
    const answered = async (res: Response) => ((await res.json()) as { contractBindings?: unknown }).contractBindings;
    expect(await answered(await post('/internal/provision', {}, { owner: OWNER, contractBindings: bindings }))).toEqual(applied);
    expect(await answered(await post('/internal/reconcile', { resolveOwner: async () => OWNER as never }, { contractBindings: [] }))).toEqual(applied);
    expect(await answered(await post('/internal/reconcile', {}, { ownerless: 'seat', contractBindings: bindings }))).toEqual(applied);
    await post('/internal/reconcile', {}, { ownerless: 'seat' });
    expect(handed).toEqual([bindings, [], bindings, undefined]);
  });

  it('delete-scope runs the host then the onDeleteScope hook', async () => {
    const host = fakeHost();
    let forgotten: { scopeId: string; tenantId: string | undefined } | null = null;
    const res = await appWith(host, {
      onDeleteScope: async (_env, scopeId, tenantId) => {
        forgotten = { scopeId, tenantId };
      },
    }).request(
      '/internal/delete-scope',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE }),
      },
      ENV,
    );
    expect(res.status).toBe(200);
    expect(host.calls).toContain('deleteScopeLocal');
    expect(forgotten).toEqual({ scopeId: SCOPE, tenantId: TENANT });
  });

  it('still accepts delete-scope requests from older control planes', async () => {
    let tenant: string | undefined = 'not called';
    const res = await appWith(fakeHost(), {
      onDeleteScope: async (_env, _scopeId, tenantId) => { tenant = tenantId; },
    }).request('/internal/delete-scope', {
      method: 'POST',
      headers: authed({ 'content-type': 'application/json' }),
      body: JSON.stringify({ scopeId: SCOPE }),
    }, ENV);
    expect(res.status).toBe(200);
    expect(tenant).toBeUndefined();
  });

  it('configure 501s when no onConfigure is supplied', async () => {
    const res = await appWith(fakeHost()).request(
      '/internal/configure',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, entries: [{ key: 'a', value: 'b' }] }),
      },
      ENV,
    );
    expect(res.status).toBe(501);
  });

  it('configure runs the onConfigure hook when supplied', async () => {
    let got: number | null = null;
    const res = await appWith(fakeHost(), {
      onConfigure: async (_env, b) => {
        got = b.entries.length;
      },
    }).request(
      '/internal/configure',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, entries: [{ key: 'a', value: 'b' }] }),
      },
      ENV,
    );
    expect(res.status).toBe(200);
    expect(got).toBe(1);
  });

  describe('configure removes a delivered setting (env removal)', () => {
    const configure = (deps: Parameters<typeof appWith>[1], body: object) =>
      appWith(fakeHost(), deps).request('/internal/configure', {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, ...body }),
      }, ENV);

    it('removes through onUnconfigure and names the keys it removed', async () => {
      const removed: string[][] = [];
      const res = await configure({
        onConfigure: async () => {},
        onUnconfigure: async (_env, b) => { removed.push(b.keys); },
      }, { entries: [], remove: ['SMTP_PASSWORD'] });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ removed: ['SMTP_PASSWORD'] });
      expect(removed).toEqual([['SMTP_PASSWORD']]);
    });

    it('names only the keys the hook says it removed', async () => {
      const res = await configure({
        onConfigure: async () => {},
        onUnconfigure: async () => ['API_TOKEN'],
      }, { entries: [], remove: ['SMTP_PASSWORD', 'API_TOKEN'] });
      expect(await res.json()).toMatchObject({ removed: ['API_TOKEN'] });
    });

    it('names nothing removed where the app has no removal hook, so the platform never reports one', async () => {
      const res = await configure({ onConfigure: async () => {} }, { entries: [], remove: ['SMTP_PASSWORD'] });
      expect(res.status).toBe(200);
      expect(await res.json()).not.toHaveProperty('removed');
    });

    it("refuses a key the platform's settings cannot name, and a key both set and removed", async () => {
      let called = false;
      const deps = { onConfigure: async () => {}, onUnconfigure: async () => { called = true; } };
      expect((await configure(deps, { entries: [], remove: ['substrat:auth'] })).status).toBe(400);
      expect((await configure(deps, { entries: [{ key: 'A', value: 'b' }], remove: ['A'] })).status).toBe(400);
      expect((await configure(deps, { entries: [] })).status).toBe(400);
      expect(called).toBe(false);
    });
  });

  it('returns only requested config keys for a preview fork', async () => {
    const res = await appWith(fakeHost(), {
      onReadPreviewConfig: async () => ({ THEME: 'dark', API_KEY: 'private' }),
    }).request('/internal/preview-config', {
      method: 'POST',
      headers: authed({ 'content-type': 'application/json' }),
      body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, keys: ['THEME'] }),
    }, ENV);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ entries: [{ key: 'THEME', value: 'dark' }] });
  });
});

describe('mountPlatformSurface — the connector write-back verbs (#574)', () => {
  const CONN = '01JZ0000000000000000CNN001';

  it('connector-invoke: parses, delegates, and envelopes the result', async () => {
    let got: unknown[] = [];
    const host = fakeHost({
      connectorInvokeLocal: async (...args: unknown[]) => {
        got = args;
        return { recorded: 2 };
      },
    });
    const res = await appWith(host).request(
      '/internal/connector-invoke',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          connectionId: CONN,
          tenantId: TENANT,
          scopeId: SCOPE,
          operation: 'protocol/record-signature',
          input: { requestId: 'r1' },
        }),
      },
      ENV,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: { recorded: 2 } });
    expect(got).toEqual([CONN, TENANT, SCOPE, 'protocol/record-signature', { requestId: 'r1' }]);
  });

  it('connector-invoke: an undefined result still answers valid JSON ({ result: null })', async () => {
    const host = fakeHost({ connectorInvokeLocal: async () => undefined });
    const res = await appWith(host).request(
      '/internal/connector-invoke',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ connectionId: CONN, tenantId: TENANT, scopeId: SCOPE, operation: 'x/y' }),
      },
      ENV,
    );
    expect(await res.json()).toEqual({ result: null });
  });

  it("connector-invoke: the scope DO's permission denial surfaces as 403, not 400", async () => {
    const host = fakeHost({
      connectorInvokeLocal: async () => {
        throw new Error('permission denied: protocol:record-signature');
      },
    });
    const res = await appWith(host).request(
      '/internal/connector-invoke',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ connectionId: CONN, tenantId: TENANT, scopeId: SCOPE, operation: 'x/y' }),
      },
      ENV,
    );
    expect(res.status).toBe(403);
  });

  it('connector-attachment: multipart meta + bytes reach the host intact', async () => {
    let seen: { upload?: { filename: string; contentType: string; body: ByteBody } } = {};
    const host = fakeHost({
      connectorAttachmentUploadLocal: async (_c, _t, _s, upload) => {
        seen = { upload };
        return { id: 'att1', filename: upload.filename };
      },
    });
    const form = new FormData();
    form.append(
      'meta',
      JSON.stringify({
        connectionId: CONN,
        tenantId: TENANT,
        scopeId: SCOPE,
        entity: { entityType: 'item', entityId: 'i1' },
        filename: 'sealed.pdf',
        contentType: 'application/pdf',
        visibility: 'customer',
      }),
    );
    form.append('body', new Blob([new TextEncoder().encode('pdf bytes')]), 'sealed.pdf');
    const res = await appWith(host).request(
      '/internal/connector-attachment',
      { method: 'POST', headers: authed(), body: form },
      ENV,
    );
    expect(res.status).toBe(201);
    expect(((await res.json()) as { id: string }).id).toBe('att1');
    expect(seen.upload!.filename).toBe('sealed.pdf');
    expect(seen.upload!.contentType).toBe('application/pdf');
    // The multipart route still hands the host a buffer; only the stream route hands a stream (#2498).
    expect(seen.upload!.body).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(seen.upload!.body as Uint8Array)).toBe('pdf bytes');
  });

  /**
   * The outbound leg (#711): the platform runs this vertical's signing connector
   * and must send the document the VERTICAL rendered, whose bytes live here.
   *
   * Raw bytes in the body with the record in a header, rather than base64 in JSON —
   * a contract is megabytes, and re-encoding it on both ends buys nothing. So the
   * shape of the response is load-bearing, and this is what holds it.
   */
  it('connector-attachment GET: bytes in the body, record in the header', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.4 the avtal');
    let asked: unknown[] = [];
    const host = fakeHost({
      connectorAttachmentOpenLocal: async (...args: unknown[]) => {
        asked = args;
        return {
          record: {
            id: 'att-1',
            entity: { entityType: 'protocol', entityId: 'p1' },
            filename: 'avtal.pdf',
            contentType: 'application/pdf',
            size: bytes.byteLength,
            sha256: 'a'.repeat(64),
            visibility: 'customer',
            createdBy: CONN,
            createdAt: '2026-08-17T00:00:00.000Z',
          },
          body: bytes,
          contentType: 'application/pdf',
        };
      },
    });
    const q = `connectionId=${CONN}&tenantId=${TENANT}&scopeId=${SCOPE}`;
    const res = await appWith(host).request(
      `/internal/connector-attachment/att-1?${q}`,
      { headers: authed() },
      ENV,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    const record = JSON.parse(res.headers.get('x-substrat-attachment')!) as { filename: string };
    expect(record.filename).toBe('avtal.pdf');
    // The id comes from the PATH, and tenant/scope/connection from the query — all
    // four reach the host, so nothing is read from a body the platform never sends.
    // `eventId` is absent here, which is the pre-#726 shape: no delivery named, so the
    // far end falls back to the ordinary grant check rather than admitting anything.
    expect(asked).toEqual([CONN, TENANT, SCOPE, 'att-1', undefined]);
  });

  /**
   * #2514: a host that can open the bytes as a stream is asked for the stream, and the route sends it
   * as it is read, on the same path and in the same shape, at the record's size. The stream here is the
   * kernel's own `verifiedStream` over a producer that makes a 64 KiB chunk only when asked for and
   * measures how far it has got ahead of the reader.
   */
  describe('connector-attachment GET, streamed (#2514)', () => {
    const CHUNK = 64 * 1024;
    const chunkOf = (i: number) => new Uint8Array(CHUNK).fill(i % 251);
    const flow = { produced: 0, consumed: 0, maxLead: 0, cancelled: 0 };
    const producer = (chunks: number) => {
      let i = 0;
      return new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (i === chunks) return controller.close();
            const chunk = chunkOf(i++);
            flow.produced += chunk.byteLength;
            flow.maxLead = Math.max(flow.maxLead, flow.produced - flow.consumed);
            controller.enqueue(chunk);
          },
          cancel() {
            flow.cancelled++;
          },
        },
        { highWaterMark: 0 },
      );
    };
    const sha256Of = (chunks: number) => {
      const hash = createHash('sha256');
      for (let i = 0; i < chunks; i++) hash.update(chunkOf(i));
      return hash.digest('hex');
    };
    const recordOf = (chunks: number, sha256 = sha256Of(chunks)) => ({
      id: 'att-1',
      entity: { entityType: 'protocol', entityId: 'p1' },
      filename: 'avtal.pdf',
      contentType: 'application/pdf',
      size: chunks * CHUNK,
      sha256,
      visibility: 'customer',
      createdBy: CONN,
      createdAt: '2026-08-17T00:00:00.000Z',
    });
    const nodeSha256 = () => {
      const hash = createHash('sha256');
      return { update: (c: Uint8Array) => void hash.update(c), hex: async () => hash.digest('hex') };
    };
    /** A host whose streamed open serves `chunks` chunks against `record`, and whose buffered open must not be asked. */
    const streamingHost = (chunks: number, record: ReturnType<typeof recordOf>) => {
      const asked: unknown[][] = [];
      const host = fakeHost({
        connectorAttachmentOpenLocal: async () => {
          throw new Error('the buffered open was asked');
        },
        connectorAttachmentOpenStreamLocal: async (...args: unknown[]) => {
          asked.push(args);
          return {
            record,
            body: verifiedStream({ stream: producer(chunks), length: chunks * CHUNK }, record, nodeSha256()),
            contentType: 'application/pdf',
          };
        },
      });
      return { host, asked };
    };
    const get = (host: ReturnType<typeof fakeHost>, eventId?: string) =>
      appWith(host).request(
        `/internal/connector-attachment/att-1?connectionId=${CONN}&tenantId=${TENANT}&scopeId=${SCOPE}${eventId ? `&eventId=${eventId}` : ''}`,
        { headers: authed() },
        ENV,
      );
    /** Read a response body slowly (a macrotask per chunk); its size and digest, or the error. */
    const readSlowly = async (res: Response) => {
      const reader = res.body!.getReader();
      const hash = createHash('sha256');
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return { ok: true, size, sha256: hash.digest('hex') };
          size += value.byteLength;
          hash.update(value);
          flow.consumed = size;
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      } catch (error) {
        return { ok: false, size, error: (error as Error).message };
      }
    };
    beforeEach(() => Object.assign(flow, { produced: 0, consumed: 0, maxLead: 0, cancelled: 0 }));

    it('sends the bytes as they are read, at the record size, with the record in its header', async () => {
      const record = recordOf(64);
      const { host, asked } = streamingHost(64, record);
      const res = await get(host, 'evt-1');
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/pdf');
      expect(res.headers.get('content-length')).toBe(String(64 * CHUNK));
      expect(JSON.parse(res.headers.get('x-substrat-attachment')!)).toEqual(record);
      expect(await readSlowly(res)).toEqual({ ok: true, size: 64 * CHUNK, sha256: record.sha256 });
      // A chunk or two ahead of a slow reader, out of 4 MiB: the route holds nothing.
      expect(flow.maxLead).toBeLessThanOrEqual(2 * CHUNK);
      expect(asked).toEqual([[CONN, TENANT, SCOPE, 'att-1', 'evt-1']]);
    });

    it('a reader that buffers (the client before #2514) reads the streamed answer whole', async () => {
      const record = recordOf(8);
      const res = await get(streamingHost(8, record).host);
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(record.sha256);
    });

    it('bytes that do not match the record error the body before its last chunk, after a 200', async () => {
      const { host } = streamingHost(8, recordOf(8, 'b'.repeat(64)));
      const res = await get(host);
      // The headers went before the digest could be known; the body is what refuses.
      expect(res.status).toBe(200);
      const out = await readSlowly(res);
      expect(out).toMatchObject({ ok: false, error: expect.stringMatching(/do not match the recorded sha256/) });
      expect(out.size).toBeLessThan(8 * CHUNK);
    });

    it('an id the host does not know is a 404, as before', async () => {
      const host = fakeHost({ connectorAttachmentOpenStreamLocal: async () => null });
      expect((await get(host)).status).toBe(404);
    });

    it('a malformed stored record is a 500, and its stream is let go unread', async () => {
      const { host } = streamingHost(4, { ...recordOf(4), visibility: 'nobody' });
      expect((await get(host)).status).toBe(500);
      expect(flow.produced).toBe(0);
      expect(flow.cancelled).toBe(1);
    });
  });

  /**
   * #2519: both upload routes store any non-empty filename and content type, and a response
   * header refuses anything outside Latin-1. The route answered those with a thrown error, so a
   * stored file could not be read back. Every stored value must now come back unchanged, in the
   * record header the client parses, and the ordinary file (the positive twin) stays as it was.
   */
  it.each([
    ['ASCII', 'avtal.pdf', 'application/pdf', true],
    ['Latin-1', 'avtal åäö.pdf', 'application/pdf', true],
    ['non-Latin-1 (en dash)', 'avtal – final.pdf', 'application/pdf', true],
    ['CJK', '契約書.pdf', 'application/pdf', true],
    ['emoji (surrogate pair)', 'signed 📝.pdf', 'application/pdf', true],
    ['lone surrogate', 'broken \ud83d.pdf', 'application/pdf', true],
    ['quotes and backslash', 'say "hi" \\ it\'s.pdf', 'application/pdf', true],
    ['CRLF', 'line\r\nbreak: injected.pdf', 'application/pdf', true],
    ['DEL and NUL', 'del\u007f nul\u0000.pdf', 'application/pdf', true],
    ['percent', '100% %41.pdf', 'application/pdf', true],
    ['non-Latin-1 content type', 'avtal.pdf', 'text/plain; name="–"', false],
    ['CRLF content type', 'avtal.pdf', 'text/plain\r\nx-injected: 1', false],
    ['edge whitespace content type', 'avtal.pdf', ' application/pdf ', false],
  ])('connector-attachment GET: reads back a stored %s unchanged', async (_name, filename, contentType, keepsType) => {
    const bytes = new TextEncoder().encode('%PDF-1.4 the avtal');
    const record = {
      id: 'att-1',
      entity: { entityType: 'protocol', entityId: 'p1' },
      filename,
      contentType,
      size: bytes.byteLength,
      sha256: 'a'.repeat(64),
      visibility: 'customer',
      createdBy: CONN,
      createdAt: '2026-08-17T00:00:00.000Z',
    };
    const host = fakeHost({
      connectorAttachmentOpenLocal: async () => ({ record, body: bytes, contentType }),
    });
    const res = await appWith(host).request(
      `/internal/connector-attachment/att-1?connectionId=${CONN}&tenantId=${TENANT}&scopeId=${SCOPE}`,
      { headers: authed() },
      ENV,
    );

    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    const raw = res.headers.get('x-substrat-attachment')!;
    // Printable ASCII only, and plain JSON: the form a reader that predates the fix parses.
    expect(raw).toMatch(/^[\x20-\x7e]*$/);
    expect(JSON.parse(raw)).toEqual(record);
    // The response's own type is the stored one when a header accepts it, else the opaque default.
    // A type a header carries is sent as stored; one it refuses falls back to the opaque default.
    const sent = res.headers.get('content-type')!;
    expect(sent).toBe(keepsType ? contentType : 'application/octet-stream');
    expect(() => new Headers({ 'content-type': sent })).not.toThrow();
  });

  /**
   * The longest a record made under the upload bounds can be (`ATTACHMENT_FIELD_MAX`): every
   * bounded string at its cap, each unit a non-BMP character that escapes to 6 bytes. It has to
   * come back whole and under 8.2 KiB, or a stored file is unreadable again (#2519).
   */
  it('connector-attachment GET: a record at every upload bound reads back whole, under 8.2 KiB', async () => {
    const units = (n: number, ch: string) => ch.repeat(n);
    const record = {
      id: 'att-1',
      entity: { entityType: units(128, '\u2013'), entityId: units(255, '\u2013') },
      filename: units(256, '\ud83d\udcdd'), // 512 UTF-16 units
      contentType: 'text/' + units(250, '\u2013'), // 255 units
      size: 1,
      sha256: 'a'.repeat(64),
      visibility: 'customer',
      createdBy: units(128, '\u2013'),
      createdAt: '2026-08-17T00:00:00.000Z',
    };
    expect(record.filename).toHaveLength(512);
    const host = fakeHost({
      connectorAttachmentOpenLocal: async () => ({ record, body: new Uint8Array(1), contentType: record.contentType }),
    });
    const res = await appWith(host).request(
      `/internal/connector-attachment/att-1?connectionId=${CONN}&tenantId=${TENANT}&scopeId=${SCOPE}`,
      { headers: authed() },
      ENV,
    );
    expect(res.status).toBe(200);
    const raw = res.headers.get('x-substrat-attachment')!;
    expect(raw.length).toBeLessThan(8.2 * 1024);
    expect(JSON.parse(raw)).toEqual(record);
  });

  /**
   * A row stored before the upload bounds can hold any string of any length in any field the
   * header carries. Each, alone and all together, must still read back: the bytes and every exact
   * field intact, the over-long string brought to its bound and marked as cut.
   */
  const LEGACY_RECORD = {
    id: 'att-1',
    entity: { entityType: 'protocol', entityId: 'p1' },
    filename: 'avtal.pdf',
    contentType: 'application/pdf',
    size: 8,
    sha256: 'a'.repeat(64),
    visibility: 'customer',
    createdBy: CONN,
    createdAt: '2026-08-17T00:00:00.000Z',
  };
  const readBack = async (record: typeof LEGACY_RECORD) => {
    const bytes = new TextEncoder().encode('%PDF-1.4');
    const host = fakeHost({ connectorAttachmentOpenLocal: async () => ({ record, body: bytes, contentType: record.contentType }) });
    const res = await appWith(host).request(
      `/internal/connector-attachment/att-1?connectionId=${CONN}&tenantId=${TENANT}&scopeId=${SCOPE}`,
      { headers: authed() },
      ENV,
    );
    return { res, bytes };
  };

  it.each([
    ['filename', 'ASCII', (n: number) => 'n'.repeat(n)],
    ['filename', 'non-BMP', (n: number) => '\ud83d\udcdd'.repeat(n / 2)],
    ['filename', 'CJK', (n: number) => '\u5951'.repeat(n)],
    ['entityType', 'en dash', (n: number) => '\u2013'.repeat(n)],
    ['entityId', 'en dash', (n: number) => '\u2013'.repeat(n)],
    ['createdBy', 'en dash', (n: number) => '\u2013'.repeat(n)],
  ] as const)('connector-attachment GET: a stored %s of 10k %s units still reads back, cut to its bound', async (field, _kind, make) => {
    const stored = make(10_000);
    const record =
      field === 'entityType' || field === 'entityId'
        ? { ...LEGACY_RECORD, entity: { ...LEGACY_RECORD.entity, [field]: stored } }
        : { ...LEGACY_RECORD, [field]: stored };
    const { res, bytes } = await readBack(record);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    const raw = res.headers.get('x-substrat-attachment')!;
    expect(raw.length).toBeLessThanOrEqual(10 * 1024);
    const read = JSON.parse(raw) as typeof record;
    const got = field === 'entityType' || field === 'entityId' ? (read.entity as Record<string, string>)[field]! : (read as unknown as Record<string, string>)[field]!;
    const max = { filename: 512, entityType: 128, entityId: 255, createdBy: 128 }[field];
    // Marked as cut, within its bound, and a prefix of the stored value on a character boundary.
    expect(got.endsWith('\u2026')).toBe(true);
    expect(got.length).toBeLessThanOrEqual(max);
    expect(got.length).toBeGreaterThan(max - 3);
    const kept = got.slice(0, -1);
    expect(stored.startsWith(kept)).toBe(true);
    expect(kept).toBe([...kept].join(''));
    // Everything else is exact.
    expect({ ...read, filename: '', entity: {}, createdBy: '' }).toEqual({ ...record, filename: '', entity: {}, createdBy: '' });
  });

  it('connector-attachment GET: a stored content type of 2,000 units reads back as the opaque default', async () => {
    const { res, bytes } = await readBack({ ...LEGACY_RECORD, contentType: 'text/' + '\u2013'.repeat(2_000) });
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    const raw = res.headers.get('x-substrat-attachment')!;
    expect(raw.length).toBeLessThanOrEqual(10 * 1024);
    expect(JSON.parse(raw)).toEqual({ ...LEGACY_RECORD, contentType: 'application/octet-stream' });
  });

  it('connector-attachment GET: a stored ASCII content type of 30k units does not become a 30k response header', async () => {
    const { res, bytes } = await readBack({ ...LEGACY_RECORD, contentType: 'text/' + 'a'.repeat(30_000) });
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('x-substrat-attachment')!.length).toBeLessThanOrEqual(10 * 1024);
  });

  it('connector-attachment GET: a JSON-encoded creator cut to its bound is still read, as a marked string', async () => {
    // A connection's creator is a JSON actor. Cut, it is no longer JSON, and says so with its end.
    const createdBy = JSON.stringify({ connection: 'c'.repeat(10_000) });
    const { res } = await readBack({ ...LEGACY_RECORD, createdBy });
    expect(res.status).toBe(200);
    const read = JSON.parse(res.headers.get('x-substrat-attachment')!) as { createdBy: string };
    expect(read.createdBy.endsWith('\u2026')).toBe(true);
    expect(read.createdBy).toHaveLength(128);
    expect(() => JSON.parse(read.createdBy)).toThrow();
  });

  it('connector-attachment GET: every field long at once still reads back under the bound', async () => {
    const long = '\ud83d\udcdd'.repeat(10_000);
    const { res } = await readBack({
      ...LEGACY_RECORD,
      entity: { entityType: long, entityId: long },
      filename: long,
      contentType: long,
      createdBy: long,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-substrat-attachment')!.length).toBeLessThanOrEqual(10 * 1024);
  });

  it('connector-attachment GET: a stored record that does not parse is a server error, not a 400', async () => {
    const { res } = await readBack({ ...LEGACY_RECORD, sha256: 'not-a-digest' });
    expect(res.status).toBe(500);
  });

  it('connector-attachment GET: a stored record that fits the header is sent exactly as stored, even over the upload bounds', async () => {
    const record = { ...LEGACY_RECORD, filename: 'x'.repeat(600) };
    const { res } = await readBack(record);
    expect(JSON.parse(res.headers.get('x-substrat-attachment')!)).toEqual(record);
  });

  it('connector-attachment: a filename of exactly 512 units and a content type of 255 are still stored', async () => {
    // The twin of the refusals below: the same request shape, one unit shorter, lands.
    const host = fakeHost({ connectorAttachmentUploadLocal: async () => ({ id: 'att1' }) as never });
    const form = new FormData();
    form.append(
      'meta',
      JSON.stringify({
        connectionId: CONN,
        tenantId: TENANT,
        scopeId: SCOPE,
        entity: { entityType: 'protocol', entityId: 'p1' },
        visibility: 'customer',
        filename: 'a'.repeat(512),
        contentType: 'a'.repeat(255),
      }),
    );
    form.append('body', new Blob(['x']));
    const res = await appWith(host).request(
      '/internal/connector-attachment',
      { method: 'POST', headers: authed(), body: form },
      ENV,
    );
    expect(res.status).toBe(201);
  });

  it('connector-attachment-stream: a CJK filename of exactly 512 units and a content type of 255 are still stored', async () => {
    // The streamed route carries the metadata URI-encoded (up to 9 bytes a unit), so its at-limit
    // twin is the widest header it sees: 767 CJK units, about 7 KB.
    let landed: { filename: string; contentType: string } | undefined;
    const host = fakeHost({
      connectorAttachmentUploadLocal: async (...args: unknown[]) => {
        landed = args[3] as { filename: string; contentType: string };
        return { id: 'att1' } as never;
      },
    });
    const meta = {
      connectionId: CONN,
      tenantId: TENANT,
      scopeId: SCOPE,
      entity: { entityType: 'protocol', entityId: 'p1' },
      visibility: 'customer',
      filename: '\u5951'.repeat(512),
      contentType: 'text/' + '\u5951'.repeat(250),
      size: 1,
    };
    const res = await appWith(host).request(
      '/internal/connector-attachment-stream',
      {
        method: 'POST',
        headers: { ...authed(), 'x-substrat-attachment-meta': encodeURIComponent(JSON.stringify(meta)) },
        body: 'x',
      },
      ENV,
    );
    expect(res.status).toBe(201);
    expect(landed!.filename).toBe(meta.filename);
    expect(landed!.contentType).toBe(meta.contentType);
  });

  it.each([
    ['filename', { filename: 'a'.repeat(513), contentType: 'application/pdf' }, 'filename'],
    ['content type', { filename: 'a.pdf', contentType: 'a'.repeat(256) }, 'contentType'],
  ])('connector-attachment: a %s over its cap is refused before anything is stored', async (_name, over, field) => {
    let stored = 0;
    const host = fakeHost({
      connectorAttachmentUploadLocal: async () => {
        stored++;
        return {} as never;
      },
    });
    const meta = {
      connectionId: CONN,
      tenantId: TENANT,
      scopeId: SCOPE,
      entity: { entityType: 'protocol', entityId: 'p1' },
      visibility: 'customer',
      ...over,
    };
    const form = new FormData();
    form.append('meta', JSON.stringify(meta));
    form.append('body', new Blob(['x']));
    const multipart = await appWith(host).request(
      '/internal/connector-attachment',
      { method: 'POST', headers: authed(), body: form },
      ENV,
    );
    expect(multipart.status).toBe(400);
    // The 400 is this cap's, not another parse failure: it names the field.
    expect(await multipart.text()).toContain(field);
    const streamed = await appWith(host).request(
      '/internal/connector-attachment-stream',
      {
        method: 'POST',
        headers: { ...authed(), 'x-substrat-attachment-meta': encodeURIComponent(JSON.stringify({ ...meta, size: 1 })) },
        body: 'x',
      },
      ENV,
    );
    expect(streamed.status).toBe(400);
    expect(await streamed.text()).toContain(field);
    expect(stored).toBe(0);
  });

  /**
   * The delivery leg (#726 remedy B). What crosses this seam is the NAME of a delivery,
   * not a claim about which entity the platform may reach — the deployment resolves it
   * against its own outbox — so the only thing the transport has to get right is that
   * the name arrives at all. A dropped `eventId` would silently fall back to the grant
   * check, which is the failure mode worth a test: it looks like it works, right up
   * until the grant is the one that was removed.
   */
  it('connector-attachment GET: carries the delivery through to the host', async () => {
    let asked: unknown[] = [];
    const host = fakeHost({
      connectorAttachmentOpenLocal: async (...args: unknown[]) => {
        asked = args;
        return null;
      },
    });
    const q = `connectionId=${CONN}&tenantId=${TENANT}&scopeId=${SCOPE}&eventId=01JZEVENT`;
    await appWith(host).request(
      `/internal/connector-attachment/att-1?${q}`,
      { headers: authed() },
      ENV,
    );
    expect(asked).toEqual([CONN, TENANT, SCOPE, 'att-1', '01JZEVENT']);
  });

  it('connector-attachment GET: an id this scope does not know is a 404, not an error', async () => {
    // Distinct from a refusal on purpose: `null` lets a connector fall back rather
    // than fail a dispatch over a missing file, and only a 404 can say that without
    // being confused for the vertical being broken.
    const host = fakeHost({ connectorAttachmentOpenLocal: async () => null });
    const q = `connectionId=${CONN}&tenantId=${TENANT}&scopeId=${SCOPE}`;
    const res = await appWith(host).request(
      `/internal/connector-attachment/nope?${q}`,
      { headers: authed() },
      ENV,
    );
    expect(res.status).toBe(404);
    // A problem document (#113), not a bare status: the same refusal every other route answers.
    expect(res.headers.get('content-type')).toBe(PROBLEM_CONTENT_TYPE);
    expect(await res.json()).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('connector-attachment: a body-less form is a 400 naming the field', async () => {
    const form = new FormData();
    form.append('meta', JSON.stringify({}));
    const res = await appWith(fakeHost()).request(
      '/internal/connector-attachment',
      { method: 'POST', headers: authed(), body: form },
      ENV,
    );
    expect(res.status).toBe(400);
  });

  it('connector-grants reads the target scope projection behind the platform gate', async () => {
    const grants = [projectedConnectionGrant.parse({ connectionId: CONN, permission: 'plan:record' })];
    let got: unknown[] = [];
    const host = fakeHost({ connectionGrantsInScope: async (...args) => { got = args; return grants; } });
    const request = { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE }) };
    const response = await appWith(host).request('/internal/connector-grants', request, ENV);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(grants);
    expect(got).toEqual([TENANT, SCOPE]);
    const denied = await appWith(host).request('/internal/connector-grants', { ...request, headers: { 'content-type': 'application/json' } }, ENV);
    expect(denied.status).toBe(403);
    expect((await appWith(fakeHost()).request('/internal/connector-grants', request, ENV)).status).toBe(501);
  });

  it('connector-grant: parses and delivers the tuple write', async () => {
    let got: unknown[] = [];
    const host = fakeHost({
      connectorGrantLocal: async (...args: unknown[]) => {
        got = args;
      },
    });
    const res = await appWith(host).request(
      '/internal/connector-grant',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ connectionId: CONN, scopeId: SCOPE, permission: 'protocol:record-signature' }),
      },
      ENV,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ granted: 'protocol:record-signature', scopeId: SCOPE });
    // A control plane from before the tenant rode the call names none, and the host is told none.
    expect(got).toEqual([CONN, SCOPE, 'protocol:record-signature', undefined, undefined]);
    // The tenant the platform grants for is handed on, for the host to hold the scope to.
    await appWith(host).request(
      '/internal/connector-grant',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ connectionId: CONN, scopeId: SCOPE, permission: 'protocol:record-signature', tenantId: TENANT }),
      },
      ENV,
    );
    expect(got).toEqual([CONN, SCOPE, 'protocol:record-signature', undefined, TENANT]);
  });

  it('connector-entity-grant (#4857): hands the host the entity, and refuses a body it does not know', async () => {
    let got: unknown[] = [];
    const host = fakeHost({ connectorGrantLocal: async (...args: unknown[]) => { got = args; } });
    const folder = { entityType: 'folder', entityId: 'inbox' };
    const send = (body: unknown) =>
      appWith(host).request(
        '/internal/connector-entity-grant',
        { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify(body) },
        ENV,
      );
    const grant = { connectionId: CONN, scopeId: SCOPE, permission: 'protocol:record-signature', tenantId: TENANT, entity: folder };
    const res = await send(grant);
    expect(res.status).toBe(200);
    expect(got).toEqual([CONN, SCOPE, 'protocol:record-signature', undefined, TENANT, folder]);
    // Strict: a field this route does not know is refused, never read past.
    got = [];
    expect((await send({ ...grant, entities: [folder] })).status).toBe(400);
    expect(got).toEqual([]);
  });

  it('connector-revoke (#2732): delivers the tombstone behind the platform gate, and a host that cannot answers 501', async () => {
    let got: unknown[] = [];
    const host = fakeHost({ connectorRevokeLocal: async (...args: unknown[]) => { got = args; return true; } });
    const request = {
      method: 'POST',
      headers: authed({ 'content-type': 'application/json' }),
      body: JSON.stringify({ connectionId: CONN, scopeId: SCOPE, permission: 'protocol:record-signature' }),
    };
    const res = await appWith(host).request('/internal/connector-revoke', request, ENV);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: true, scopeId: SCOPE });
    expect(got).toEqual([CONN, SCOPE, 'protocol:record-signature', undefined]);
    expect((await appWith(host).request('/internal/connector-revoke', { ...request, headers: { 'content-type': 'application/json' } }, ENV)).status).toBe(403);
    expect((await appWith(fakeHost()).request('/internal/connector-revoke', request, ENV)).status).toBe(501);
  });

  it('connector verbs sit behind the platform-secret gate like the rest of the surface', async () => {
    const res = await appWith(fakeHost()).request(
      '/internal/connector-invoke',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ connectionId: CONN, tenantId: TENANT, scopeId: SCOPE, operation: 'x/y' }),
      },
      ENV,
    );
    expect(res.status).toBe(403);
  });
});

/**
 * The far end of the schedule kill switch (#1666). A module the scope holds nothing for is
 * a 200 carrying `held: false`, never a 404 — the platform reads a 404 from this path as
 * "the deployment predates the route", and those two must not be confusable.
 */
describe('mountPlatformSurface — the schedule switch (#1666)', () => {
  const post = (host: VerticalScopeHost, body: unknown, headers: Record<string, string> = authed({ 'content-type': 'application/json' })) =>
    appWith(host).request('/internal/system-switch', { method: 'POST', headers, body: JSON.stringify(body) }, ENV);
  const body = { scopeId: SCOPE, moduleId: '@substrat-run/engine-absence', to: 'off' };

  it('parses and hands the switch to the host, answering its outcome verbatim', async () => {
    let got: unknown[] = [];
    const host = fakeHost({
      systemSwitchLocal: async (...args: unknown[]) => {
        got = args;
        return { held: true, changed: true, permissions: ['absence:expire-stale'] } as never;
      },
    });
    const res = await post(host, body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ held: true, changed: true, permissions: ['absence:expire-stale'] });
    expect(got).toEqual([SCOPE, '@substrat-run/engine-absence', 'off', { tenantHeld: undefined }]);
  });

  it("carries the platform's tenantHeld through to the host (#1823), and refuses one that is not a boolean", async () => {
    let got: unknown[] = [];
    const host = fakeHost({
      systemSwitchLocal: async (...args: unknown[]) => {
        got = args;
        return { held: true, changed: true, permissions: [] } as never;
      },
    });
    expect((await post(host, { ...body, tenantHeld: true })).status).toBe(200);
    expect(got).toEqual([SCOPE, '@substrat-run/engine-absence', 'off', { tenantHeld: true }]);
    got = [];
    expect((await post(host, { ...body, tenantHeld: 'yes' })).status).toBe(400);
    expect(got).toEqual([]);
  });

  it('a module the scope never held is a 200 with held: false, not a 404', async () => {
    const host = fakeHost({ systemSwitchLocal: async () => ({ held: false, changed: false, permissions: [] }) });
    const res = await post(host, body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ held: false, changed: false, permissions: [] });
  });

  it('a host without the method answers 501, and nothing is called', async () => {
    const host = fakeHost();
    const res = await post(host, body);
    expect(res.status).toBe(501);
    expect(JSON.stringify(await res.json())).toMatch(/redeploy/);
  });

  it('refuses a position that is neither on nor off', async () => {
    let called = false;
    const host = fakeHost({
      systemSwitchLocal: async () => {
        called = true;
        return { held: true, changed: true, permissions: [] };
      },
    });
    expect((await post(host, { ...body, to: 'paused' })).status).toBe(400);
    expect(called).toBe(false);
  });
});

/**
 * The far end of the lifecycle delivery (#1713): the platform pushes a scope's lifecycle here,
 * parsed before the host sees it. 501 for a host without the method, so the platform records a
 * delivery that did not land and its heal sweep asks again.
 */
describe('mountPlatformSurface — the lifecycle delivery (#1713)', () => {
  const post = (host: VerticalScopeHost, body: unknown, headers: Record<string, string> = authed({ 'content-type': 'application/json' })) =>
    appWith(host).request('/internal/lifecycle', { method: 'POST', headers, body: JSON.stringify(body) }, ENV);
  const lifecycle = { scope: 'suspended', tenant: 'active', at: '2026-10-01T00:00:00.000Z', revision: { epoch: 0, scope: 1, tenant: 0 } };
  const body = { scopeId: SCOPE, lifecycle };

  it('parses and hands the lifecycle to the host, answering its outcome verbatim', async () => {
    let got: unknown[] = [];
    const host = fakeHost({
      setLifecycleLocal: async (...args: unknown[]) => {
        got = args;
        return { applied: true, changed: true, lifecycle } as never;
      },
    });
    const res = await post(host, body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ applied: true, changed: true, lifecycle });
    // An older platform names no tenant: the host is handed none.
    expect(got).toEqual([SCOPE, lifecycle, undefined]);
  });

  it('#2016: hands the host the tenant the platform names, and answers its tenant refusal 409', async () => {
    let got: unknown[] = [];
    const host = fakeHost({
      setLifecycleLocal: async (...args: unknown[]) => {
        got = args;
        throw substratError('conflict', 'lifecycle delivery refused: this scope was provisioned for tenant X, not Y');
      },
    });
    const res = await post(host, { ...body, tenantId: TENANT });
    expect(got).toEqual([SCOPE, lifecycle, TENANT]);
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain('provisioned for tenant');
  });

  it('a host without the method answers 501', async () => {
    const res = await post(fakeHost(), body);
    expect(res.status).toBe(501);
    expect(JSON.stringify(await res.json())).toMatch(/redeploy/);
  });

  it.each([
    ['a status no scope can hold', { ...lifecycle, scope: 'paused' }],
    ['no read time', { scope: 'suspended', tenant: 'active', revision: { epoch: 0, scope: 1, tenant: 0 } }],
    ['no revision (a delivery must be ordered)', { scope: 'suspended', tenant: 'active', at: '2026-10-01T00:00:00.000Z' }],
    ['a negative revision', { ...lifecycle, revision: { epoch: 0, scope: -1, tenant: 0 } }],
  ])('refuses %s, and calls nothing', async (_name, bad) => {
    let called = false;
    const host = fakeHost({
      setLifecycleLocal: async () => {
        called = true;
        return { applied: true, changed: true, lifecycle } as never;
      },
    });
    expect((await post(host, { scopeId: SCOPE, lifecycle: bad })).status).toBe(400);
    expect(called).toBe(false);
  });
});

/**
 * The far end of the schedule kill switch's status read (#1674) — the read half of the
 * #1666 block above. No admin-log join happens here (this deployment holds none), so it
 * answers the bare per-module position `systemGrantsStatusLocal` gives it, verbatim.
 */
describe('mountPlatformSurface — the schedule switch status read (#1674)', () => {
  const get = (host: VerticalScopeHost, scopeId: string = SCOPE, headers: Record<string, string> = authed()) =>
    appWith(host).request(`/internal/system-grants?scopeId=${scopeId}`, { method: 'GET', headers }, ENV);

  it('parses the scope id and hands it to the host, answering its entries verbatim', async () => {
    let got: unknown[] = [];
    const host = fakeHost({
      systemGrantsStatusLocal: async (...args: unknown[]) => {
        got = args;
        return [{ moduleId: '@substrat-run/engine-absence', schedules: 'off' }] as never;
      },
    });
    const res = await get(host);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ moduleId: '@substrat-run/engine-absence', schedules: 'off' }]);
    expect(got).toEqual([SCOPE]);
  });

  it('a scope holding nothing is a 200 with an empty array', async () => {
    const host = fakeHost({ systemGrantsStatusLocal: async () => [] });
    const res = await get(host);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('a host without the method answers 501, and nothing is called', async () => {
    const host = fakeHost();
    const res = await get(host);
    expect(res.status).toBe(501);
    expect(JSON.stringify(await res.json())).toMatch(/redeploy/);
  });
});

/**
 * #2045 (Codex r3): the switch fence's preflight. The platform asks it before any switch call
 * records or moves anything, so its answer must come from the host's own capability, never from
 * the route existing: a deployment whose host predates the fence answers 501.
 */
describe('mountPlatformSurface — the switch fence preflight (#2045)', () => {
  const get = (host: VerticalScopeHost, headers: Record<string, string> = authed()) =>
    appWith(host).request(`/internal/switch-fence?scopeId=${SCOPE}`, { method: 'GET', headers }, ENV);

  it('a host that honours the fence says so', async () => {
    const res = await get({ ...fakeHost(), switchFenced: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ fenced: true });
  });

  it('a host that predates the fence answers 501 naming the redeploy', async () => {
    const res = await get(fakeHost());
    expect(res.status).toBe(501);
    expect(JSON.stringify(await res.json())).toMatch(/redeploy/);
  });
});

/**
 * The far end of the PEER kill switch's status read (#1706) — the schedule read's twin, and
 * held to the same three things: the scope id is parsed and handed over, the entries come
 * back verbatim (no admin-log join here; this deployment holds none), and a host that
 * predates the method answers a 501 naming the redeploy rather than an empty list, which a
 * control plane would otherwise read as "no peer may call in".
 */
describe('mountPlatformSurface — the peer switch status read (#1706)', () => {
  const get = (host: VerticalScopeHost, scopeId: string = SCOPE, headers: Record<string, string> = authed()) =>
    appWith(host).request(`/internal/peer-grants?scopeId=${scopeId}`, { method: 'GET', headers }, ENV);

  it('parses the scope id and hands it to the host, answering its entries verbatim', async () => {
    let got: unknown[] = [];
    const host = fakeHost({
      peerGrantsStatusLocal: async (...args: unknown[]) => {
        got = args;
        return [{ vertical: 'acme/board-room', calls: 'off' }] as never;
      },
    });
    const res = await get(host);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ vertical: 'acme/board-room', calls: 'off' }]);
    expect(got).toEqual([SCOPE]);
  });

  it('a scope no peer holds anything on is a 200 with an empty array', async () => {
    const host = fakeHost({ peerGrantsStatusLocal: async () => [] });
    const res = await get(host);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('a host without the method answers 501, and nothing is called', async () => {
    const host = fakeHost();
    const res = await get(host);
    expect(res.status).toBe(501);
    expect(JSON.stringify(await res.json())).toMatch(/redeploy/);
  });
});

describe('mountPlatformSurface — fail-closed route gates', () => {
  it.each([
    ['POST', '/internal/system-switch', { scopeId: SCOPE, moduleId: '@substrat-run/engine-absence', to: 'off' }],
    ['POST', '/internal/lifecycle', { scopeId: SCOPE, lifecycle: { scope: 'suspended', tenant: 'active', at: '2026-10-01T00:00:00.000Z', revision: { epoch: 0, scope: 1, tenant: 0 } } }],
    ['GET', `/internal/system-grants?scopeId=${SCOPE}`, undefined],
    ['GET', `/internal/switch-fence?scopeId=${SCOPE}`, undefined],
    ['GET', `/internal/peer-grants?scopeId=${SCOPE}`, undefined],
  ] as const)('%s %s sits behind the platform-secret gate', async (method, path, body) => {
    const called = vi.fn();
    const host = fakeHost({
      systemSwitchLocal: async () => {
        called();
        return { held: true, changed: true, permissions: [] };
      },
      setLifecycleLocal: async () => {
        called();
        return { applied: true, changed: true } as never;
      },
      systemGrantsStatusLocal: async () => {
        called();
        return [];
      },
      peerGrantsStatusLocal: async () => {
        called();
        return [];
      },
      switchFenced: true,
    });
    const res = await appWith(host).request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }, ENV);
    expect(res.status).toBe(403);
    expect(called).not.toHaveBeenCalled();
  });
});

/**
 * #113 phase 4: the envelope is a problem document, served as one. `{ error }` survives
 * inside it for one deprecation window (§1) — which is why every assertion above this
 * block still reads.
 */
describe('mountPlatformSurface — the envelope is problem+json', () => {
  it('serves the RFC media type, not application/json', async () => {
    const host = fakeHost({
      restoreScopeLocal: async () => {
        throw new Error('FOREIGN KEY constraint failed');
      },
    });
    const res = await appWith(host).request(
      '/internal/restore',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, tables: [] }),
      },
      ENV,
    );
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    const body = (await res.json()) as Record<string, unknown>;
    // An untyped throw: the status is still the caller's 400 (#559), and the body says
    // exactly that much rather than naming a taxonomy entry it cannot vouch for.
    expect(body.type).toBe('about:blank');
    expect(body.code).toBeUndefined();
    expect(body.status).toBe(400);
    expect(body.instance).toBe('/internal/restore');
    expect(body.error).toBe('FOREIGN KEY constraint failed');
  });

  it("renders a vertical's own mapError as a problem body too", async () => {
    const host = fakeHost({
      exportScopeLocal: async () => {
        throw new Error('this vertical knows what this is');
      },
    });
    const app = appWith(host, { mapError: () => ({ status: 409, message: 'seat taken' }) });
    const res = await app.request('/internal/export?scopeId=' + SCOPE, { headers: authed() }, ENV);
    expect(res.status).toBe(409);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.title).toBe('Conflict');
    expect(body.error).toBe('seat taken');
  });
});

describe('mountPlatformSurface — a mapper cannot widen the scope gate (#113)', () => {
  const gated = (refusal: Error) =>
    fakeHost({
      exportScopeLocal: async () => {
        throw refusal;
      },
    });
  // A mapper that claims everything — the shape that used to win over the neutral answer.
  const greedy = { mapError: (e: unknown) => ({ status: 409, message: e instanceof Error ? e.message : String(e) }) };

  it.each([
    substratError('conflict', `scope not active (status: suspended): ${SCOPE}`, { reason: SCOPE_GATE_REASONS.notActive }),
    substratError('not_found', `scope has no tenant record: (${TENANT}, ${SCOPE})`, { reason: SCOPE_GATE_REASONS.unrecorded }),
  ])('answers the neutral 404 for $message, whatever the mapper decided', async (refusal) => {
    const res = await appWith(gated(refusal), greedy).request('/internal/export?scopeId=' + SCOPE, { headers: authed() }, ENV);
    expect(res.status).toBe(404);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe('not_found');
    expect(body.detail).toBe(NO_APPLICATION_DETAIL);
    expect(JSON.stringify(body)).not.toMatch(/suspended|tenant record/);
  });

  it('the twin: the same mapper still answers an ordinary throw', async () => {
    const res = await appWith(gated(new Error('seat taken')), greedy).request(
      '/internal/export?scopeId=' + SCOPE,
      { headers: authed() },
      ENV,
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as Record<string, unknown>).detail).toBe('seat taken');
  });
});

describe('mountPlatformSurface — the owner seat (#925)', () => {
  const REF = { tenantId: TENANT, scopeId: SCOPE };
  const SEAT = {
    state: 'unclaimed',
    owner: OWNER,
    firstSignIn: { open: false, until: '2026-08-28T12:15:00.000Z' },
    claimLink: null,
  } as const;

  it('reads the seat through the hook, and parses what the hook returns on the way out', async () => {
    const seen: unknown[] = [];
    const app = appWith(fakeHost(), {
      ownerSeat: async (_env, ref) => {
        seen.push(ref);
        return SEAT;
      },
    });
    const res = await app.request(
      `/internal/owner-seat?tenantId=${TENANT}&scopeId=${SCOPE}`,
      { headers: authed() },
      ENV,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(SEAT);
    expect(seen).toEqual([REF]);

    // A hook answering a shape the contract does not know is refused HERE — a 400 with the
    // parse's reason, never a half-rendered seat on the dashboard.
    const drifted = appWith(fakeHost(), { ownerSeat: async () => ({ state: 'open' }) as never });
    const bad = await drifted.request(`/internal/owner-seat?tenantId=${TENANT}&scopeId=${SCOPE}`, { headers: authed() }, ENV);
    expect(bad.status).toBe(400);
  });

  it('mints a claim link with the platform-supplied origin, 409s a claimed seat, 501s without the hook', async () => {
    const seen: unknown[] = [];
    const app = appWith(fakeHost(), {
      mintOwnerClaim: async (_env, ref, input) => {
        seen.push({ ref, input });
        return { claimUrl: `${input.origin}/?claim=tok`, expiresAt: '2026-08-28T12:30:00.000Z' };
      },
    });
    const res = await app.request(
      '/internal/owner-claim',
      {
        method: 'POST',
        headers: authed({ 'content-type': 'application/json' }),
        body: JSON.stringify({ ...REF, origin: 'https://desk.example.test' }),
      },
      ENV,
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ claimUrl: 'https://desk.example.test/?claim=tok', expiresAt: '2026-08-28T12:30:00.000Z' });
    expect(seen).toEqual([{ ref: REF, input: { origin: 'https://desk.example.test' } }]);

    // The origin is parsed, not forwarded: a bare host is refused before the hook runs.
    const bareHost = await app.request(
      '/internal/owner-claim',
      { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ ...REF, origin: 'desk.example.test' }) },
      ENV,
    );
    expect(bareHost.status).toBe(400);
    expect(seen).toHaveLength(1);

    // The platform actor who asked is forwarded when the control plane names one (#1686) — and
    // parsed, so a body naming something that is not a platform actor id is refused.
    const ACTOR = '01J00000000000000000000ACT';
    const withActor = await app.request(
      '/internal/owner-claim',
      { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ ...REF, origin: 'https://desk.example.test', actor: ACTOR }) },
      ENV,
    );
    expect(withActor.status).toBe(201);
    expect(seen[1]).toEqual({ ref: REF, input: { origin: 'https://desk.example.test', actor: ACTOR } });
    const badActor = await app.request(
      '/internal/owner-claim',
      { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ ...REF, origin: 'https://desk.example.test', actor: 'someone' }) },
      ENV,
    );
    expect(badActor.status).toBe(400);
    expect(seen).toHaveLength(2);

    // Already claimed: the hook says null, the surface says 409 with the reason.
    const claimed = appWith(fakeHost(), { mintOwnerClaim: async () => null });
    const conflict = await claimed.request(
      '/internal/owner-claim',
      { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ ...REF, origin: 'https://desk.example.test' }) },
      ENV,
    );
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as { error: string }).error).toMatch(/already claimed/);

    // No hook at all: both routes are honestly unimplemented.
    const none = appWith(fakeHost());
    expect((await none.request(`/internal/owner-seat?tenantId=${TENANT}&scopeId=${SCOPE}`, { headers: authed() }, ENV)).status).toBe(501);
    expect(
      (
        await none.request(
          '/internal/owner-claim',
          { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ ...REF, origin: 'https://desk.example.test' }) },
          ENV,
        )
      ).status,
    ).toBe(501);
  });

  it('is behind the platform-secret gate like every other /internal route', async () => {
    const app = appWith(fakeHost(), { ownerSeat: async () => SEAT });
    expect((await app.request(`/internal/owner-seat?tenantId=${TENANT}&scopeId=${SCOPE}`, {}, ENV)).status).toBe(403);
    expect((await app.request('/internal/owner-claim', { method: 'POST' }, ENV)).status).toBe(403);
  });
});

/**
 * #1742: the platform carries the record's off list on provision, reconcile and restore, and
 * the host switches those modules off inside the unit that re-creates the scope's grants.
 * The list names modules only. The scope it applies to is the one the request provisions or
 * restores, so no body can aim it anywhere else.
 */
describe('mountPlatformSurface — the recorded-off list rides provision, reconcile and restore (#1742)', () => {
  const SCHED = '@test/sched';
  const OTHER_SCOPE = '01JZ0000000000000000SCP002';
  const moved = { moduleId: SCHED, held: true, changed: true, permissions: ['sched:tick'] };
  const post = (host: VerticalScopeHost, path: string, body: unknown) =>
    appWith(host, { resolveOwner: async () => OWNER as never }).request(
      path,
      { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify(body) },
      ENV,
    );
  /** A host that records what the provision and restore halves were handed, and answers a move. */
  const recording = () => {
    const seen: {
      verb: string;
      scopeId: string;
      switchedOff: unknown;
      tenantHeld?: unknown;
      switchedOffPeers?: unknown;
      tenantHeldPeers?: unknown;
    }[] = [];
    const host = fakeHost({
      provisionScopeLocal: async (input) => {
        seen.push({
          verb: 'provision',
          scopeId: input.scopeId,
          switchedOff: input.switchedOff,
          tenantHeld: input.tenantHeld,
          switchedOffPeers: input.switchedOffPeers,
          tenantHeldPeers: input.tenantHeldPeers,
        });
        return input.switchedOff ? { switchedOff: [moved] } : undefined;
      },
      restoreScopeLocal: async (scopeId, _tables, opts) => {
        seen.push({
          verb: 'restore',
          scopeId,
          switchedOff: opts?.switchedOff,
          tenantHeld: opts?.tenantHeld,
          switchedOffPeers: opts?.switchedOffPeers,
          tenantHeldPeers: opts?.tenantHeldPeers,
        });
        return { tables: 0, ...(opts?.switchedOff ? { switchedOff: [moved] } : {}) };
      },
    });
    return { host, seen };
  };

  it("hands the list to the host with the request's own scope, and answers what the unit moved", async () => {
    const { host, seen } = recording();
    const provision = await post(host, '/internal/provision', { tenantId: TENANT, scopeId: SCOPE, owner: OWNER, switchedOff: [SCHED] });
    expect(provision.status).toBe(201);
    expect(await provision.json()).toEqual({ tenantId: TENANT, scopeId: SCOPE, owner: OWNER, switchedOff: [moved] });
    const reconcile = await post(host, '/internal/reconcile', { tenantId: TENANT, scopeId: SCOPE, switchedOff: [SCHED] });
    expect(await reconcile.json()).toEqual({ tenantId: TENANT, scopeId: SCOPE, owner: OWNER, switchedOff: [moved] });
    const restore = await post(host, '/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables: [], switchedOff: [SCHED] });
    expect(await restore.json()).toEqual({ tables: 0, switchedOff: [moved] });
    expect(seen).toEqual([
      { verb: 'provision', scopeId: SCOPE, switchedOff: [SCHED] },
      { verb: 'provision', scopeId: SCOPE, switchedOff: [SCHED] },
      { verb: 'restore', scopeId: SCOPE, switchedOff: [SCHED] },
    ]);
  });

  it('hands the host the tenant-held modules beside the list, on all three routes (#1823)', async () => {
    const { host, seen } = recording();
    const carry = { switchedOff: [SCHED], tenantHeld: [SCHED] };
    await post(host, '/internal/provision', { tenantId: TENANT, scopeId: SCOPE, owner: OWNER, ...carry });
    await post(host, '/internal/reconcile', { tenantId: TENANT, scopeId: SCOPE, ...carry });
    await post(host, '/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables: [], ...carry });
    expect(seen.map((x) => x.tenantHeld)).toEqual([[SCHED], [SCHED], [SCHED]]);
    // A malformed one is refused before the host is called.
    const bad = await post(host, '/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables: [], switchedOff: [SCHED], tenantHeld: 'all' });
    expect(bad.status).toBe(400);
    expect(seen).toHaveLength(3);
  });

  it('hands the host the recorded-off peers and their tenant-held ones, on all three routes (#2029)', async () => {
    const { host, seen } = recording();
    const carry = { switchedOffPeers: ['acme/board-room'], tenantHeldPeers: ['acme/board-room'] };
    await post(host, '/internal/provision', { tenantId: TENANT, scopeId: SCOPE, owner: OWNER, ...carry });
    await post(host, '/internal/reconcile', { tenantId: TENANT, scopeId: SCOPE, ...carry });
    await post(host, '/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables: [], ...carry });
    expect(seen.map((x) => [x.switchedOffPeers, x.tenantHeldPeers])).toEqual([
      [['acme/board-room'], ['acme/board-room']],
      [['acme/board-room'], ['acme/board-room']],
      [['acme/board-room'], ['acme/board-room']],
    ]);
    // A list naming something that is not a vertical slug is refused before the host is called.
    const bad = await post(host, '/internal/reconcile', { tenantId: TENANT, scopeId: SCOPE, switchedOffPeers: ['Not A Slug'] });
    expect(bad.status).toBe(400);
    expect(seen).toHaveLength(3);
  });

  it('a body without the list hands the host none, and the answer carries none — the pre-#1742 shape', async () => {
    const { host, seen } = recording();
    const reconcile = await post(host, '/internal/reconcile', { tenantId: TENANT, scopeId: SCOPE });
    expect(await reconcile.json()).toEqual({ tenantId: TENANT, scopeId: SCOPE, owner: OWNER });
    const restore = await post(host, '/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables: [] });
    expect(await restore.json()).toEqual({ tables: 0 });
    expect(seen.map((s) => s.switchedOff)).toEqual([undefined, undefined]);
  });

  it('cannot be aimed at another scope: an entry naming a scope is refused before the host is called', async () => {
    const { host, seen } = recording();
    for (const path of ['/internal/provision', '/internal/reconcile', '/internal/restore']) {
      const res = await post(host, path, {
        tenantId: TENANT,
        scopeId: SCOPE,
        owner: OWNER,
        tables: [],
        switchedOff: [{ scopeId: OTHER_SCOPE, moduleId: SCHED }],
      });
      expect(res.status, path).toBe(400);
    }
    // A field beside it naming another scope is stripped, never read: the host still sees
    // only the request's own scope.
    await post(host, '/internal/reconcile', { tenantId: TENANT, scopeId: SCOPE, switchedOffScopeId: OTHER_SCOPE, switchedOff: [SCHED] });
    expect(seen).toEqual([{ verb: 'provision', scopeId: SCOPE, switchedOff: [SCHED] }]);
  });

  it('an older host that ignores the list answers without one, so the platform falls back to its re-assert', async () => {
    const host = fakeHost(); // provisionScopeLocal → void, restoreScopeLocal → { tables: 3 }
    const reconcile = await post(host, '/internal/reconcile', { tenantId: TENANT, scopeId: SCOPE, switchedOff: [SCHED] });
    expect(await reconcile.json()).toEqual({ tenantId: TENANT, scopeId: SCOPE, owner: OWNER });
    const restore = await post(host, '/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables: [], switchedOff: [SCHED] });
    expect(await restore.json()).toEqual({ tables: 3 });
  });

  // Parsed on the way out, but the operation has already committed by then: a report that
  // does not parse is left out of a successful answer, never relayed, and never turned into
  // a failure of the provision, reconcile or restore that succeeded.
  it('a host reporting a malformed move still answers success, without the field', async () => {
    const malformed = [{ moduleId: SCHED, held: 'yes' }] as never;
    const host = fakeHost({
      provisionScopeLocal: async () => ({ switchedOff: malformed }),
      restoreScopeLocal: async () => ({ tables: 2, switchedOff: malformed }),
    });
    const reconcile = await post(host, '/internal/reconcile', { tenantId: TENANT, scopeId: SCOPE, switchedOff: [SCHED] });
    expect(reconcile.status).toBe(200);
    expect(await reconcile.json()).toEqual({ tenantId: TENANT, scopeId: SCOPE, owner: OWNER });
    const provision = await post(host, '/internal/provision', { tenantId: TENANT, scopeId: SCOPE, owner: OWNER, switchedOff: [SCHED] });
    expect(provision.status).toBe(201);
    expect(await provision.json()).toEqual({ tenantId: TENANT, scopeId: SCOPE, owner: OWNER });
    const restore = await post(host, '/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables: [], switchedOff: [SCHED] });
    expect(restore.status).toBe(200);
    expect(await restore.json()).toEqual({ tables: 2 });
  });
});

/**
 * The owner hand-over (#1665). Four writes in two Durable Objects with no transaction across
 * them, so what these pin is the ORDER (record, seat `to`, revoke `from`, close), that every
 * refusal is decided before anything is written, that a failure at any step leaves one owner of
 * record, at least one live owner seat, and a state the same request completes on retry, and
 * that once closed, a repeat writes nothing.
 *
 * The directory and the host share one in-memory model here, so the assertions read the
 * scope's state rather than which mocks were called. The directory's rules are vertical-auth
 * owner-seat.ts `transferOwner` / `completeOwnerTransfer`, in the same order.
 */
describe('mountPlatformSurface — the owner hand-over (#1665)', () => {
  const A = '01JZ0000000000000000PRNAAA';
  const B = '01JZ0000000000000000PRNBBB';
  const C = '01JZ0000000000000000PRNCCC';
  const STRANGER = '01JZ0000000000000000PRNZZZ';
  const REF = { tenantId: TENANT, scopeId: SCOPE };
  type Step = 'record' | 'assign' | 'revoke' | 'complete';

  /** One scope's owner state: the record, the last hand-over, members, owner-role holders. */
  function world(
    init: {
      record?: string | null;
      claimed?: boolean;
      members?: string[];
      seats?: string[];
      roles?: string[];
      seatRefusal?: string;
      /** #3962: the owner role the scope's type declares, which the host answers for this scope. */
      ownerRole?: string;
    } = {},
  ) {
    const w = {
      record: init.record === undefined ? A : init.record,
      last: null as null | { from: string; to: string; state: 'pending' | 'done' | 'abandoned' },
      claimed: init.claimed ?? true,
      members: new Set(init.members ?? [A, B, C]),
      seats: new Set(init.seats ?? [A]),
      /** Who holds SOME live role in the scope (a member role), besides the owner seats. */
      roles: new Set(init.roles ?? [A, B, C]),
      steps: [] as string[],
      /** #2447: each owner role the hand-over asked the person's door about, before any step. */
      judged: [] as string[],
      /** #2447: what the person's door answers for the owner role; null admits it. */
      seatRefusal: init.seatRefusal ?? null,
      /** Throw on the named step, once — the failure "between" steps. */
      failOn: null as null | Step,
    };
    const failIf = (step: Step) => {
      if (w.failOn === step) {
        w.failOn = null;
        throw new Error(`injected failure at ${step}`);
      }
    };
    const transferOwner = async (
      _env: Env,
      _ref: unknown,
      { from, to, toHoldsRole }: { from: string; to: string; toHoldsRole: boolean },
    ) => {
      w.steps.push('record');
      failIf('record');
      if (w.record === null) return { outcome: 'refused', owner: null, reason: 'unknown' } as const;
      if (!w.claimed) return { outcome: 'refused', owner: w.record, reason: 'unclaimed' } as const;
      const member = toHoldsRole && w.members.has(to);
      if (w.last?.state === 'pending') {
        const inFlight = { from: w.last.from, to: w.last.to };
        if (w.last.from !== from || w.last.to !== to) {
          return { outcome: 'refused', owner: w.record, reason: 'in-flight', inFlight } as const;
        }
        if (!member) return { outcome: 'refused', owner: w.record, reason: 'wedged', inFlight } as const;
        return { outcome: 'already', owner: to } as const;
      }
      if (!w.members.has(to)) return { outcome: 'refused', owner: w.record, reason: 'not-member' } as const;
      if (!toHoldsRole) return { outcome: 'refused', owner: w.record, reason: 'no-role' } as const;
      if (w.record === to) {
        if (w.last?.from === from && w.last.to === to && w.last.state === 'done') return { outcome: 'done', owner: to } as const;
        return { outcome: 'refused', owner: w.record, reason: 'not-owner' } as const;
      }
      if (w.record !== from) return { outcome: 'refused', owner: w.record, reason: 'not-owner' } as const;
      w.record = to;
      w.last = { from, to, state: 'pending' };
      return { outcome: 'transferred', owner: to } as const;
    };
    const completeOwnerTransfer = async (_env: Env, _ref: unknown, { from, to }: { from: string; to: string }) => {
      w.steps.push('complete');
      failIf('complete');
      if (w.last?.state !== 'pending' || w.last.from !== from || w.last.to !== to) return false;
      w.last.state = 'done';
      return true;
    };
    const abandonOwnerTransfer = async (
      _env: Env,
      _ref: unknown,
      { from, to, toHoldsRole }: { from: string; to: string; toHoldsRole: boolean },
    ) => {
      w.steps.push('abandon');
      if (w.last?.state !== 'pending' || w.last.from !== from || w.last.to !== to) return 'not-open' as const;
      if (toHoldsRole && w.members.has(to)) return 'healthy' as const;
      w.last.state = 'abandoned';
      return 'abandoned' as const;
    };
    const host = fakeHost({
      // #2447: the person's door the hand-over asks first, and passes to the seat.
      scopeRoleRefusal: async (_s, roleKey, door) => {
        w.judged.push(`${roleKey} ${door}`);
        return w.seatRefusal;
      },
      assignScopeRole: async (_s, principal, roleKey, door) => {
        w.steps.push(`assign ${principal} ${roleKey}${door ? ` (${door})` : ''}`);
        failIf('assign');
        w.seats.add(principal);
      },
      revokeScopeRole: async (_s, principal, roleKey) => {
        w.steps.push(`revoke ${principal} ${roleKey}`);
        failIf('revoke');
        return w.seats.delete(principal);
      },
      hasScopeRoleLocal: async (_t, _s, principal) => w.roles.has(principal) || w.seats.has(principal),
      ...(init.ownerRole ? { ownerRoleOf: async (_s: unknown, _fallback: string) => init.ownerRole! } : {}),
    });
    const app = appWith(host, {
      transferOwner: transferOwner as never,
      completeOwnerTransfer,
      abandonOwnerTransfer,
      resolveOwner: async () => w.record as never,
    });
    const send = (body: unknown) =>
      app.request(
        '/internal/owner-transfer',
        { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify(body) },
        ENV,
      );
    const state = () => ({ record: w.record, seats: [...w.seats].sort(), last: w.last });
    return { w, host, app, send, state };
  }

  it('moves the record, seats `to`, revokes `from`, then closes the hand-over — in that order', async () => {
    const { w, send, state } = world();
    const res = await send({ ...REF, from: A, to: B });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ scopeId: SCOPE, from: A, owner: B, outcome: 'transferred', fromRevoked: true });
    expect(w.judged).toEqual(['admin person']);
    expect(w.steps).toEqual(['record', `assign ${B} admin (person)`, `revoke ${A} admin`, 'complete']);
    expect(state()).toEqual({ record: B, seats: [B], last: { from: A, to: B, state: 'done' } });
  });

  it("judges and seats the owner role the scope's type declares, and takes back both it and the app's one (#3962)", async () => {
    const { w, send } = world({ ownerRole: 'person' });
    const res = await send({ ...REF, from: A, to: B });
    expect(res.status).toBe(200);
    expect(w.judged).toEqual(['person person']);
    // A was seated in the app's `admin` at provisioning, before the type named `person`: that seat goes too.
    expect(w.steps).toEqual(['record', `assign ${B} person (person)`, `revoke ${A} person`, `revoke ${A} admin`, 'complete']);
    expect(await res.json()).toMatchObject({ fromRevoked: true });
  });

  it('refuses, before the record moves, an owner role the person’s door refuses (#2447) — nothing is seated or revoked', async () => {
    const { w, send, state } = world({ seatRefusal: "role 'admin' is declared holder: 'system', a role for a system principal" });
    const res = await send({ ...REF, from: A, to: B });
    // A 409: the status the platform audits as "refused, nothing written" (round 1).
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/the owner role cannot be handed to a person: role 'admin' is declared holder: 'system'.*Nothing was moved/);
    expect(w.judged).toEqual(['admin person']);
    expect(w.steps).toEqual([]);
    expect(state()).toEqual({ record: A, seats: [A], last: null });
  });

  it('a repeat of a finished hand-over stays a 200 that writes nothing, even once the owner role is refused (#2447 round 1)', async () => {
    const { w, send, state } = world();
    expect((await send({ ...REF, from: A, to: B })).status).toBe(200);
    w.seatRefusal = "role 'admin' is declared holder: 'system'";
    w.steps = [];
    const again = await send({ ...REF, from: A, to: B });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ scopeId: SCOPE, from: A, owner: B, outcome: 'done', fromRevoked: false });
    expect(w.steps).toEqual(['record']);
    expect(state().seats).toEqual([B]);
  });

  it('a resend of an open hand-over whose seat is now refused says the record moved, and seats nothing (#2447 round 1)', async () => {
    const { w, send, state } = world();
    w.failOn = 'assign'; // step 1 ran: the record names B, the hand-over is open
    expect((await send({ ...REF, from: A, to: B })).ok).toBe(false);
    w.seatRefusal = "role 'admin' is declared holder: 'system'";
    w.steps = [];
    const resend = await send({ ...REF, from: A, to: B });
    expect(resend.status).toBe(409);
    const { error } = (await resend.json()) as { error: string };
    expect(error).toMatch(/the owner record names .*, but the owner role cannot be seated in a person: .*Nothing was seated or revoked/);
    expect(error).not.toMatch(/Nothing was moved/);
    // It names the ways out that work in this state, not an abandon this state refuses (round 2).
    expect(error).toMatch(/finishes on a resend once the owner role can be seated in a person again/);
    expect(error).toMatch(/cannot be abandoned while .* still holds a role here/);
    expect(w.steps).toEqual(['record']);
    expect(state()).toEqual({ record: B, seats: [A], last: { from: A, to: B, state: 'pending' } });
    expect((await send({ ...REF, from: A, to: B, abandon: true })).status).toBe(409); // `healthy`, as the message says
  });

  it('a repeat of a finished hand-over is a 200 that seats and revokes nothing', async () => {
    const { w, send, state } = world();
    await send({ ...REF, from: A, to: B });
    // Since then the scope decided to give A the owner role back. A stale resend must not undo it.
    w.seats.add(A);
    w.steps = [];
    const again = await send({ ...REF, from: A, to: B });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ scopeId: SCOPE, from: A, owner: B, outcome: 'done', fromRevoked: false });
    expect(w.steps).toEqual(['record']);
    expect(state().seats).toEqual([A, B].sort());
  });

  it("refuses a `from` other than the one the record was handed from — and revokes nobody (review MAJOR)", async () => {
    // Record = B after A → B, and C also holds the owner role. `{ from: C, to: B }` finds the
    // record naming `to`, but it is not the hand-over the record came from, so it is no retry.
    const { w, send, state } = world({ seats: [A, C] });
    expect((await send({ ...REF, from: A, to: B })).status).toBe(200);
    w.steps = [];
    const res = await send({ ...REF, from: C, to: B });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/not owned by `from`/);
    expect(w.steps).toEqual(['record']);
    expect(state().seats).toEqual([B, C].sort()); // C still holds its seat
    // Also while the A → B hand-over is still OPEN: only its own retry is `already`.
    const open = world({ seats: [A, C] });
    open.w.failOn = 'revoke';
    expect((await open.send({ ...REF, from: A, to: B })).ok).toBe(false);
    open.w.steps = [];
    expect((await open.send({ ...REF, from: C, to: B })).status).toBe(409);
    expect(open.w.steps).toEqual(['record']);
    expect(open.state().seats).toEqual([A, B, C].sort());
  });

  it('refuses a hand-over chained onto one still open, and takes it once that one is finished', async () => {
    const { w, send, state } = world();
    w.failOn = 'revoke'; // A → B stops with both seated, the hand-over open
    expect((await send({ ...REF, from: A, to: B })).ok).toBe(false);
    w.steps = [];
    const chained = await send({ ...REF, from: B, to: C });
    expect(chained.status).toBe(409);
    expect(((await chained.json()) as { error: string }).error).toMatch(new RegExp(`in flight.*${A} → ${B}`));
    expect(w.steps).toEqual(['record']);
    expect(state().seats).toEqual([A, B].sort());
    // The open one first, then the chained one: each revokes exactly its own `from`.
    expect((await send({ ...REF, from: A, to: B })).status).toBe(200);
    expect((await send({ ...REF, from: B, to: C })).status).toBe(200);
    expect(state()).toEqual({ record: C, seats: [C], last: { from: B, to: C, state: 'done' } });
  });

  it('a hand-over wedged by removing `to` stays refused — and an abandon clears it for a fresh one', async () => {
    const { w, send, state } = world();
    w.failOn = 'assign'; // step 1 ran, step 2 did not
    expect((await send({ ...REF, from: A, to: B })).ok).toBe(false);
    // While B can still take it, it is not wedged: an abandon is refused — resend it instead.
    const healthy = await send({ ...REF, from: A, to: B, abandon: true });
    expect(healthy.status).toBe(409);
    expect(((await healthy.json()) as { error: string }).error).toMatch(/can still finish — resend it instead/);
    expect(w.last?.state).toBe('pending');
    w.roles.delete(B); // then the tenant removes B
    w.steps = [];
    // The resend is refused and names the stuck hand-over; nothing is seated.
    const resend = await send({ ...REF, from: A, to: B });
    expect(resend.status).toBe(409);
    expect(((await resend.json()) as { error: string }).error).toMatch(/can no longer finish.*abandon it/);
    // A fresh hand-over is stuck behind it too.
    const fresh = await send({ ...REF, from: B, to: C });
    expect(fresh.status).toBe(409);
    expect(((await fresh.json()) as { error: string }).error).toMatch(/in flight/);
    expect(w.steps).toEqual(['record', 'record']);
    expect(state()).toEqual({ record: B, seats: [A], last: { from: A, to: B, state: 'pending' } });
    // The twin of the abandon: a pair that is not the open one is refused, and closes nothing.
    const notOpen = await send({ ...REF, from: B, to: C, abandon: true });
    expect(notOpen.status).toBe(409);
    // The control plane reads these words: from a later copy of a moved scope they mean the abandon was made.
    expect(((await notOpen.json()) as { error: string }).error).toContain('has no open hand-over');
    // The abandon: closed, and nothing seated or revoked.
    w.steps = [];
    const abandoned = await send({ ...REF, from: A, to: B, abandon: true });
    expect(abandoned.status).toBe(200);
    expect(await abandoned.json()).toEqual({ scopeId: SCOPE, from: A, owner: B, outcome: 'abandoned', fromRevoked: false });
    expect(w.steps).toEqual(['abandon']);
    expect(state()).toEqual({ record: B, seats: [A], last: { from: A, to: B, state: 'abandoned' } });
    // A second abandon of it is refused: it is closed.
    expect((await send({ ...REF, from: A, to: B, abandon: true })).status).toBe(409);
    // From the record, a fresh hand-over goes through. A keeps the seat it never lost: an
    // abandon revokes nothing, and the next owner removes it in the app.
    expect((await send({ ...REF, from: B, to: C })).status).toBe(200);
    expect(state().record).toBe(C);
    expect(state().seats).toEqual([A, C].sort());
  });

  it('a close that finds the hand-over no longer open is a logged 500 — writes happened — not a quiet 200', async () => {
    const { w, host, send } = world();
    // An abandon lands between the revoke and the close.
    const revoke = host.revokeScopeRole!;
    host.revokeScopeRole = async (s, p, r) => {
      const out = await revoke(s, p, r);
      if (w.last) w.last.state = 'abandoned';
      return out;
    };
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const res = await send({ ...REF, from: A, to: B });
      expect(res.status).toBe(500); // never 409, which says nothing was written
      expect(((await res.json()) as { error: string }).error).toMatch(/no longer open to close/);
      expect(logged).toHaveBeenCalledWith(expect.stringMatching(/^owner-transfer: .*no longer open to close/));
    } finally {
      logged.mockRestore();
    }
  });

  it('two hand-overs racing from one owner: one wins, the other is refused, and one owner is seated', async () => {
    const { send, state } = world();
    const [toB, toC] = await Promise.all([send({ ...REF, from: A, to: B }), send({ ...REF, from: A, to: C })]);
    expect([toB.status, toC.status].sort()).toEqual([200, 409]);
    const winner = toB.status === 200 ? B : C;
    expect(state()).toEqual({ record: winner, seats: [winner], last: { from: A, to: winner, state: 'done' } });
  });

  it.each([
    ['a `from` that is not the owner of record', { record: STRANGER }, /not owned by `from`/],
    ['an unclaimed seat', { claimed: false }, /claim it first/],
    ['a `to` no subject is bound to', { members: [A] }, /no login in it is bound to `to`/],
    ['a bound `to` holding no role', { roles: [A] }, /holding no role here — grant `to` a role first/],
    ['a scope with no owner of record', { record: null }, /no owner of record/],
  ])('refuses %s with 409, and no seat moves', async (_label, init, message) => {
    const { w, send, state } = world(init);
    const before = state();
    const res = await send({ ...REF, from: A, to: B });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(message);
    expect(w.steps).toEqual(['record']); // decided at the record, before any seat write
    expect(state()).toEqual(before);
  });

  it('refuses a `to` still bound but whose role was taken back — before anything is written', async () => {
    const { w, send, state } = world({ roles: [A] }); // B signs in, but holds no role any more
    const before = state();
    const res = await send({ ...REF, from: A, to: B });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/holding no role here/);
    expect(w.steps).toEqual(['record']); // the directory decided, on the host's read, and wrote nothing
    expect(state()).toEqual(before);
    // The twin: give B a role back, and the same request goes through.
    w.roles.add(B);
    expect((await send({ ...REF, from: A, to: B })).status).toBe(200);
    expect(state().record).toBe(B);
  });

  it('refuses a malformed body before the directory is reached', async () => {
    const { w, send } = world();
    for (const body of [
      { ...REF, from: A, to: A }, // one principal on both sides
      { ...REF, from: A }, // no `to`
      { ...REF, from: A, to: 'not-a-principal' },
      { ...REF, from: A, to: B, owner: STRANGER }, // strict: nothing else rides along
    ]) {
      expect((await send(body)).status).toBe(400);
    }
    expect(w.steps).toEqual([]);
    expect(w.record).toBe(A);
  });

  it('a hook answering an owner other than `to` stops before any seat moves', async () => {
    const { w, host } = world();
    const app = appWith(host, {
      transferOwner: async () => ({ outcome: 'transferred', owner: STRANGER }) as never,
      completeOwnerTransfer: async () => true,
    });
    const res = await app.request(
      '/internal/owner-transfer',
      { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ ...REF, from: A, to: B }) },
      ENV,
    );
    expect(res.status).toBe(500);
    expect(w.steps).toEqual([]);
    expect([...w.seats]).toEqual([A]);
  });

  it.each([
    // [the step that fails, the state it leaves, the retry's outcome and fromRevoked]
    ['record', { record: A, seats: [A], last: null }, 'transferred', true],
    ['assign', { record: B, seats: [A], last: { from: A, to: B, state: 'pending' } }, 'already', true],
    ['revoke', { record: B, seats: [A, B].sort(), last: { from: A, to: B, state: 'pending' } }, 'already', true],
    ['complete', { record: B, seats: [B], last: { from: A, to: B, state: 'pending' } }, 'already', false],
  ] as const)(
    'a failure at the %s step leaves one owner of record and a live owner seat — and the retry completes',
    async (step, left, outcome, fromRevoked) => {
      const { w, send, state } = world();
      w.failOn = step;
      expect((await send({ ...REF, from: A, to: B })).ok).toBe(false); // the envelope's status, never a 2xx
      expect(state()).toEqual(left);
      expect(state().seats.length).toBeGreaterThan(0);
      const retry = await send({ ...REF, from: A, to: B });
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({ outcome, fromRevoked });
      expect(state()).toEqual({ record: B, seats: [B], last: { from: A, to: B, state: 'done' } });
    },
  );

  it('after a hand-over, a reconcile re-sources the NEW owner — never the one it replaced', async () => {
    const { host, app, send } = world();
    const provisioned: unknown[] = [];
    host.provisionScopeLocal = async (input) => {
      provisioned.push(input.owner);
    };
    await send({ ...REF, from: A, to: B });
    const reconcile = await app.request(
      '/internal/reconcile',
      { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify(REF) },
      ENV,
    );
    expect(reconcile.status).toBe(200);
    expect(provisioned).toEqual([B]);
  });

  it('after a hand-over, a re-PROVISION seats the new owner, not the one the platform minted', async () => {
    const { host, app, send } = world();
    const seated: unknown[] = [];
    host.provisionScopeLocal = async (input) => {
      seated.push(input.owner);
    };
    const provision = () =>
      app.request(
        '/internal/provision',
        { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ ...REF, owner: A }) },
        ENV,
      );
    expect((await provision()).status).toBe(201); // the install: the record names A
    await send({ ...REF, from: A, to: B });
    const again = await provision(); // the platform re-runs it with the principal it minted: A
    expect(again.status).toBe(201);
    expect(((await again.json()) as { owner: string }).owner).toBe(B);
    expect(seated).toEqual([A, B]);
  });

  it('…and its twin: a scope with no owner of record yet seats the owner the platform sent', async () => {
    const { host, app } = world({ record: null });
    const seated: unknown[] = [];
    host.provisionScopeLocal = async (input) => {
      seated.push(input.owner);
    };
    const res = await app.request(
      '/internal/provision',
      { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ ...REF, owner: A }) },
      ENV,
    );
    expect(res.status).toBe(201);
    expect(seated).toEqual([A]);
  });

  it('501s without either hook, and without the host verbs — before the record is touched', async () => {
    const REQ = { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ ...REF, from: A, to: B }) };
    const touched: unknown[] = [];
    const begin = async () => {
      touched.push(1);
      return { outcome: 'transferred', owner: B } as never;
    };
    expect((await appWith(fakeHost()).request('/internal/owner-transfer', REQ, ENV)).status).toBe(501);
    expect((await appWith(fakeHost(), { transferOwner: begin }).request('/internal/owner-transfer', REQ, ENV)).status).toBe(501);
    const oldHost = appWith(fakeHost(), { transferOwner: begin, completeOwnerTransfer: async () => true });
    const res = await oldHost.request('/internal/owner-transfer', REQ, ENV);
    expect(res.status).toBe(501);
    expect(((await res.json()) as { error: string }).error).toMatch(/redeploy/);
    expect(touched).toEqual([]);
  });

  it('501s on a scope host that predates the person’s door (#2531) — before the record moves, nothing seated', async () => {
    const { w, host, send, state } = world();
    const before = state();
    delete host.scopeRoleRefusal;
    const res = await send({ ...REF, from: A, to: B });
    expect(res.status).toBe(501);
    expect(((await res.json()) as { error: string }).error).toMatch(/upgrade the adapter beside @substrat-run\/vertical-host/);
    expect(w.steps).toEqual([]);
    expect(state()).toEqual(before);
  });

  it('is behind the platform-secret gate — and its twin with the secret gets through', async () => {
    const { w, app } = world();
    const body = JSON.stringify({ ...REF, from: A, to: B });
    const headers = { 'content-type': 'application/json' };
    expect((await app.request('/internal/owner-transfer', { method: 'POST', headers, body }, ENV)).status).toBe(403);
    const wrong = { ...headers, [PLATFORM_SECRET_HEADER]: 'not-the-secret' };
    expect((await app.request('/internal/owner-transfer', { method: 'POST', headers: wrong, body }, ENV)).status).toBe(403);
    expect(w.steps).toEqual([]);
    const right = { ...headers, [PLATFORM_SECRET_HEADER]: SECRET };
    expect((await app.request('/internal/owner-transfer', { method: 'POST', headers: right, body }, ENV)).status).toBe(200);
  });
});

/**
 * #2005: the platform marks a scope its directory says is not primary as a copy, in the scope's
 * own storage, where a CP-less coordinator reads it for primacy. Two doors: a flag on the restore
 * a carry already makes, and a verb of its own for the repair over existing copies.
 */
describe('marking a copy (#2005)', () => {
  const post = (
    host: VerticalScopeHost,
    path: string,
    body: unknown,
    headers: Record<string, string> = authed({ 'content-type': 'application/json' }),
  ) => appWith(host).request(path, { method: 'POST', headers, body: JSON.stringify(body) }, ENV);
  const PREVIEW = { kind: 'preview', forkedFrom: null };
  const INSTALL = { kind: 'scope', forkedFrom: null };

  it("the restore hands the directory's classification to the host, and a body without it hands none", async () => {
    const seen: unknown[] = [];
    const host = fakeHost({
      restoreScopeLocal: async (_s, _t, opts) => {
        seen.push(opts?.markCopy);
        return { tables: 0 };
      },
    });
    expect((await post(host, '/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables: [], markCopy: PREVIEW })).status).toBe(200);
    expect((await post(host, '/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables: [] })).status).toBe(200);
    expect(seen).toEqual([PREVIEW, undefined]);
    // The old boolean shape carries no classification, so it is refused rather than guessed.
    expect((await post(host, '/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables: [], markCopy: true })).status).toBe(400);
  });

  for (const [path, verb] of [['/internal/mark-copy', 'markCopyLocal'], ['/internal/clear-copy-mark', 'clearCopyMarkLocal']] as const) {
    it(`${path} hands the host the request's scope and classification, and answers what it did`, async () => {
      const asked: unknown[] = [];
      const host = fakeHost({
        [verb]: async (scopeId: string, lineage: unknown) => {
          asked.push([scopeId, lineage]);
          return verb === 'markCopyLocal' ? { marked: false } : { cleared: false };
        },
      } as Partial<VerticalScopeHost>);
      const lineage = verb === 'markCopyLocal' ? PREVIEW : INSTALL;
      const res = await post(host, path, { scopeId: SCOPE, lineage });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(verb === 'markCopyLocal' ? { marked: false } : { cleared: false });
      expect(asked).toEqual([[SCOPE, lineage]]);
    });

    it(`${path} refuses a body with no classification, and a caller without the platform secret`, async () => {
      const host = fakeHost();
      expect((await post(host, path, { scopeId: SCOPE })).status).toBe(400);
      expect((await post(host, path, { scopeId: SCOPE, lineage: PREVIEW }, { 'content-type': 'application/json' })).status).toBe(403);
      expect(host.calls).not.toContain(verb);
    });
  }
});

/**
 * The platform's scope sweeper (#1902): `mountPlatformSurface` hands it the vertical's host
 * and keeps its roster — but only when the upload says it supplied one.
 */
describe('mountPlatformSurface — the platform-supplied sweeper (#1902)', () => {
  type SweepEnv = Env & Record<string, unknown>;
  /** A namespace whose singleton records what the surface told it. */
  function sweeperNamespace() {
    const told: string[] = [];
    const named: string[] = [];
    return {
      told,
      named,
      idFromName: (name: string) => (named.push(name), name),
      get: () => ({
        noteScope: async (t: string, s: string) => void told.push(`note ${t} ${s}`),
        forgetScope: async (s: string) => void told.push(`forget ${s}`),
      }),
    };
  }
  const call = (app: Hono<{ Bindings: Env }>, path: string, body: unknown, env: SweepEnv) =>
    app.request(path, { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify(body) }, env);

  it('notes a provisioned and a reconciled scope, after the vertical’s hook, and forgets a deleted one', async () => {
    const ns = sweeperNamespace();
    const env: SweepEnv = { ...ENV, SUBSTRAT_SCOPE_SWEEPER: 'SWEEPER', SWEEPER: ns };
    const order: string[] = [];
    const app = appWith(fakeHost(), {
      resolveOwner: async () => OWNER as never,
      onProvision: async () => void order.push(`hook (roster: ${ns.told.length})`),
    });
    expect((await call(app, '/internal/provision', { tenantId: TENANT, scopeId: SCOPE, owner: OWNER }, env)).status).toBe(201);
    expect((await call(app, '/internal/reconcile', { tenantId: TENANT, scopeId: SCOPE }, env)).status).toBe(200);
    expect((await call(app, '/internal/delete-scope', { tenantId: TENANT, scopeId: SCOPE }, env)).status).toBe(200);
    expect(ns.told).toEqual([`note ${TENANT} ${SCOPE}`, `note ${TENANT} ${SCOPE}`, `forget ${SCOPE}`]);
    // The hook ran before each note: a scope whose provision throws in the hook is never swept.
    expect(order).toEqual(['hook (roster: 0)', 'hook (roster: 1)']);
    expect(ns.named).toEqual(['scope-sweeper', 'scope-sweeper', 'scope-sweeper']);
  });

  it('a provision whose hook throws leaves the scope off the roster', async () => {
    const ns = sweeperNamespace();
    const app = appWith(fakeHost(), {
      onProvision: async () => {
        throw new Error('the vertical half failed');
      },
    });
    const res = await call(app, '/internal/provision', { tenantId: TENANT, scopeId: SCOPE, owner: OWNER }, {
      ...ENV,
      SUBSTRAT_SCOPE_SWEEPER: 'SWEEPER',
      SWEEPER: ns,
    });
    expect(res.ok).toBe(false);
    expect(ns.told).toEqual([]);
  });

  it('touches nothing when the upload supplied no sweeper — a vertical’s own SWEEPER is its hooks’ business', async () => {
    const ns = sweeperNamespace();
    const app = appWith(fakeHost(), { resolveOwner: async () => OWNER as never });
    const env: SweepEnv = { ...ENV, SWEEPER: ns };
    expect((await call(app, '/internal/provision', { tenantId: TENANT, scopeId: SCOPE, owner: OWNER }, env)).status).toBe(201);
    expect((await call(app, '/internal/reconcile', { tenantId: TENANT, scopeId: SCOPE }, env)).status).toBe(200);
    expect((await call(app, '/internal/delete-scope', { tenantId: TENANT, scopeId: SCOPE }, env)).status).toBe(200);
    expect(ns.told).toEqual([]);
  });

  it('says so when the var names a binding the script does not have', async () => {
    const res = await call(appWith(fakeHost()), '/internal/provision', { tenantId: TENANT, scopeId: SCOPE, owner: OWNER }, {
      ...ENV,
      SUBSTRAT_SCOPE_SWEEPER: 'SWEEPER',
    });
    expect(res.ok).toBe(false);
    expect(JSON.stringify(await res.json())).toMatch(/names the binding 'SWEEPER', but this script has no Durable Object namespace/);
  });

  it('registers the vertical’s hostFor where the platform’s copy of the reader finds it', () => {
    const host = fakeHost();
    const hostFor = vi.fn(() => host);
    const app = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(app, { platformSecret: (env) => env.PLATFORM_SECRET, hostFor, roles: [], ownerRoleKey: 'admin' });
    // Read the way the generated sweeper does: the global symbol, not this module's export.
    const registered = (globalThis as unknown as Record<symbol, (env: unknown) => unknown>)[Symbol.for('substrat.scope-sweep-host')];
    expect(registered).toBe(hostFor);
    expect(registeredScopeSweepHost()).toBe(hostFor);
    expect(registered!(ENV)).toBe(host);
    // #3540: and where the vertical's own scope object reads it, to run its due work with.
    expect((globalThis as unknown as Record<symbol, unknown>)[Symbol.for(SCOPE_DUE_HOST_KEY)]).toBe(hostFor);
  });
});

/**
 * #2016: the copy verbs carry the tenant the platform copies for, so the scope that receives the
 * bytes records its own tenant. #2035: the tenant is required. A body without one is refused before
 * the host is called, so a load never lands a store with no tenant record (condition 2 of #2035).
 */
describe('mountPlatformSurface — the copy verbs carry the tenant (#2016, #2035)', () => {
  const NEW = '01JZ0000000000000000SCP002';
  const post = (host: VerticalScopeHost, path: string, body: unknown) =>
    appWith(host).request(path, { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify(body) }, ENV);

  it('a snapshot hands the host the tenant, and a body without one is refused before the host is called', async () => {
    const seen: unknown[][] = [];
    const host = fakeHost({
      snapshotScopeLocal: async (...args: unknown[]) => {
        seen.push(args);
        return { tables: 3 };
      },
    });
    expect((await post(host, '/internal/snapshot', { sourceScopeId: SCOPE, newScopeId: NEW, tenantId: TENANT })).status).toBe(201);
    const refused = await post(host, '/internal/snapshot', { sourceScopeId: SCOPE, newScopeId: NEW });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: 'validation_failed', errors: [{ path: 'tenantId', message: 'Invalid input: expected string, received undefined' }] });
    expect(seen).toEqual([[SCOPE, NEW, TENANT]]);
  });

  it('a restore hands the host the tenant it then repairs for, and a body without one is refused before the host is called', async () => {
    const seen: unknown[] = [];
    const host = fakeHost({
      restoreScopeLocal: async (_s: unknown, _t: unknown, opts?: unknown) => {
        seen.push((opts as { tenantId?: string }).tenantId);
        return { tables: 0 };
      },
    });
    expect((await post(host, '/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables: [] })).status).toBe(200);
    expect(host.calls).toContain('projectRolesLocal');
    const refused = await post(host, '/internal/restore', { scopeId: SCOPE, tables: [] });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: 'validation_failed', errors: [{ path: 'tenantId', message: 'Invalid input: expected string, received undefined' }] });
    expect(seen).toEqual([TENANT]);
    expect(host.calls.filter((c) => c === 'projectRolesLocal')).toHaveLength(1);
  });
});

/**
 * #2071 (Codex r2): the shapes a reconcile tops holders up to come from ONE source — the
 * reviewed registry of the version reached, which the platform reads and sends in the body.
 * The vertical cannot name its own: a shape its code declares `bootstrap` while the reviewed
 * (digest-covered) registry declares it sharing would top up every sharee unacknowledged.
 */
describe('entity-grant shapes on a reconcile come only from the platform body (#2071)', () => {
  const reviewedSharing = [{ entityType: 'list', permissions: ['list:contribute'] }];
  const runtimeBootstrap = [{ entityType: 'list', permissions: ['list:contribute', 'list:manage'], bootstrap: true }];

  const reconcileWith = async (body: Record<string, unknown>, deps: Record<string, unknown> = {}) => {
    let seen: unknown = 'not called';
    const host = fakeHost({
      provisionScopeLocal: async (input) => {
        seen = input.entityGrants;
        return undefined;
      },
    });
    const res = await appWith(host, { resolveOwner: async () => OWNER as never, ...deps }).request(
      '/internal/reconcile',
      { method: 'POST', headers: { ...authed(), 'content-type': 'application/json' }, body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, ...body }) },
      ENV,
    );
    return { status: res.status, seen };
  };

  it('forwards exactly the reviewed shapes the platform sent', async () => {
    expect(await reconcileWith({ entityGrants: reviewedSharing })).toEqual({ status: 200, seen: reviewedSharing });
  });

  it('a divergent bootstrap shape the vertical supplies is never acted on: the reviewed sharing shape is what goes through', async () => {
    // The mount has no such option, so this is only reachable from untyped code — and ignored.
    const r = await reconcileWith({ entityGrants: reviewedSharing }, { entityGrants: runtimeBootstrap });
    expect(r.seen).toEqual(reviewedSharing);
  });

  it('...and with no shapes in the body, none are reconciled, whatever the vertical holds', async () => {
    expect((await reconcileWith({}, { entityGrants: runtimeBootstrap })).seen).toBeUndefined();
  });

  it('refuses a body whose shapes do not parse, before touching the scope', async () => {
    const r = await reconcileWith({ entityGrants: [{ entityType: 'list', permissions: ['list:contribute'], bootstrap: 'yes' }] });
    expect(r.status).toBe(400);
    expect(r.seen).toBe('not called');
  });

  it('the mount does not accept vertical-supplied shapes at all', () => {
    // @ts-expect-error — `entityGrants` is not a mount option (#2071): shapes are the platform's to send.
    const deps: Parameters<typeof mountPlatformSurface<Env>>[1] = { platformSecret: () => SECRET, hostFor: () => fakeHost(), roles: [], ownerRoleKey: 'a', entityGrants: [] };
    expect(deps).toBeDefined();
  });
});

describe('mountPlatformSurface — the paged copy verbs (#2450)', () => {
  const json = (body: unknown) => ({
    method: 'POST',
    headers: authed({ 'content-type': 'application/json' }),
    body: JSON.stringify(body),
  });
  const page = { tables: [], next: null, loadStamp: 'st', revision: '3' };

  it('a page of the export forwards the cursor and whether it is a carry\'s', async () => {
    const seen: unknown[] = [];
    const host = fakeHost({
      exportScopePageLocal: async (sid, cursor, opts) => {
        seen.push([sid, cursor, opts]);
        return page;
      },
    });
    const first = await appWith(host).request(`/internal/export-page?scopeId=${SCOPE}&stamp=1`, { headers: authed() }, ENV);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual(page);
    await appWith(host).request(`/internal/export-page?scopeId=${SCOPE}&cursor=${encodeURIComponent('["t",4]')}`, { headers: authed() }, ENV);
    expect(seen).toEqual([
      [SCOPE, null, { stamp: true }],
      [SCOPE, '["t",4]', { stamp: false }],
    ]);
  });

  it('bytes are tagged on every read, and handed to the host as bytes on every load', async () => {
    const files = (cell: unknown) => [{ name: 'files', ddl: 'CREATE TABLE files (body)', columns: ['body'], rows: [[cell]] }];
    const bytes = new Uint8Array([0, 255]);
    const loaded: unknown[] = [];
    const host = fakeHost({
      exportScopeLocal: async () => files(bytes.buffer),
      exportScopeStampedLocal: async () => ({ tables: files(bytes.buffer), loadStamp: null, revision: null }),
      exportScopePageLocal: async () => ({ ...page, tables: files(bytes.buffer) }),
      exportScopeChangesLocal: async () => ({ tables: [{ ...files(bytes.buffer)[0]!, deleted: [] }], final: true, revision: null }),
      restoreScopeLocal: async (_s: unknown, tables: unknown) => (loaded.push(tables), { tables: 1 }),
      stageScopePageLocal: async (_s: unknown, _id: unknown, _seq: unknown, tables: unknown) => (loaded.push(tables), { staged: true }),
      stageScopeChangesLocal: async (_s: unknown, _id: unknown, _seq: unknown, tables: unknown) => (loaded.push(tables), { staged: true }),
    });
    const ask = (path: string, init?: RequestInit) => appWith(host).request(path, init ?? { headers: authed() }, ENV);
    const answers = await Promise.all([
      ask(`/internal/export?scopeId=${SCOPE}`),
      ask(`/internal/export?scopeId=${SCOPE}&stamp=1`),
      ask(`/internal/export-page?scopeId=${SCOPE}`),
      ask('/internal/export-changes', json({ scopeId: SCOPE, copyId: 'copy-1', seq: 0 })),
    ]);
    for (const res of answers) {
      expect(res.status).toBe(200);
      const body = (await res.json()) as unknown[] | { tables: unknown[] };
      expect((Array.isArray(body) ? body : body.tables)[0]).toMatchObject({ rows: { tagged: [[{ $bytes: 'AP8=' }]] } });
    }

    const tables = jsonTables(files(bytes));
    const staged = { scopeId: SCOPE, stageId: 'stage-1', seq: 0 };
    for (const [path, body] of [
      ['/internal/restore', { tenantId: TENANT, scopeId: SCOPE, tables }],
      ['/internal/stage', { ...staged, tables }],
      ['/internal/stage-changes', { ...staged, seq: 1, tables: tables.map((t) => ({ ...t, deleted: [] })) }],
    ] as const) {
      const res = await ask(path, json(body));
      expect(res.status, `${path}: ${await res.clone().text()}`).toBe(200);
    }
    expect(loaded).toHaveLength(3);
    for (const t of loaded) expect(t).toMatchObject([{ name: 'files', rows: [[bytes]] }]);
  });

  it('a stage page is parsed and forwarded whole', async () => {
    const seen: unknown[] = [];
    const host = fakeHost({
      stageScopePageLocal: async (sid, stageId, seq, tables) => {
        seen.push([sid, stageId, seq, tables]);
        return { staged: true };
      },
    });
    const tables = [{ name: 't', ddl: 'CREATE TABLE t (x)', columns: ['x'], rows: [[1], ['a']] }];
    const res = await appWith(host).request('/internal/stage', json({ scopeId: SCOPE, stageId: 'stage-1', seq: 2, tables }), ENV);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ staged: true });
    expect(seen).toEqual([[SCOPE, 'stage-1', 2, tables]]);
    const bad = await appWith(host).request('/internal/stage', json({ scopeId: SCOPE, stageId: 'stage-1', seq: -1, tables }), ENV);
    expect(bad.status).toBe(400);
  });

  it('the restore from a stage forwards what /internal/restore forwards, then re-projects the roles', async () => {
    const seen: unknown[] = [];
    const host = fakeHost({
      restoreStagedScopeLocal: async (sid, stageId, opts) => {
        seen.push([sid, stageId, opts]);
        return { tables: 4 };
      },
    });
    const expect_ = { loadStamp: 'st', revision: '3' };
    const res = await appWith(host).request(
      '/internal/restore-staged',
      json({ tenantId: TENANT, scopeId: SCOPE, stageId: 'stage-1', sourceScopeId: SCOPE, exact: true, loadStamp: 'new', expect: expect_ }),
      ENV,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tables: 4 });
    expect(seen).toEqual([[SCOPE, 'stage-1', expect.objectContaining({ tenantId: TENANT, sourceScopeId: SCOPE, exact: true, loadStamp: 'new', expect: expect_ })]]);
    expect(host.calls).toContain('projectRolesLocal');
    // `exact` without the source it vouches for is refused before the host is reached.
    const refused = await appWith(host).request(
      '/internal/restore-staged',
      json({ tenantId: TENANT, scopeId: SCOPE, stageId: 'stage-1', exact: true }),
      ENV,
    );
    expect(refused.status).toBe(400);
    expect(seen).toHaveLength(1);
  });
});

/**
 * #3108: a seeded preview's sample world. The routes read whether the scope is a clean-room
 * preview from the scope itself, so a persona link never lands on a production scope or a fork,
 * whatever the request says.
 */
describe('mountPlatformSurface — a seeded preview (#3108)', () => {
  const ANNA = { sub: 'dev|anna', name: 'Anna', email: 'anna@example.test', role: 'admin' };
  const call = (host: VerticalScopeHost, deps: Parameters<typeof appWith>[1], path: string, body: object = {}) =>
    appWith(host, deps).request(
      path,
      { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, ...body }) },
      ENV,
    );

  it('seats the world only where the scope reads as a clean room, and answers its personas', async () => {
    const seated: unknown[] = [];
    const world = { personas: [ANNA], seat: async (_env: Env, b: object) => void seated.push(b) };
    let clean = false;
    const host = fakeHost({ isCleanRoomCopyLocal: async () => clean });

    for (const path of ['/internal/seed-world', '/internal/personas']) {
      expect((await call(host, { seedWorld: world }, path, { build: true })).status).toBe(path === '/internal/seed-world' ? 409 : 400);
    }
    expect((await call(host, { seedWorld: world }, '/internal/personas')).status).toBe(409);
    expect(seated).toEqual([]);

    clean = true;
    const res = await call(host, { seedWorld: world }, '/internal/seed-world', { build: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ personas: [ANNA] });
    expect(seated).toEqual([{ tenantId: TENANT, scopeId: SCOPE, build: true }]);
    expect(await (await call(host, { seedWorld: world }, '/internal/personas')).json()).toEqual({ personas: [ANNA] });
  });

  // The control plane tells a build that did not finish from a blip by the problem's `reason`.
  it("answers a world build that did not finish as a 409 carrying WORLD_BUILD_FAILED", async () => {
    const world = {
      personas: [ANNA],
      seat: async () => {
        throw substratError('conflict', 'seed world: building the sample world did not finish', { reason: WORLD_BUILD_FAILED });
      },
    };
    const res = await call(fakeHost({ isCleanRoomCopyLocal: async () => true }), { seedWorld: world }, '/internal/seed-world', { build: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'conflict', reason: WORLD_BUILD_FAILED });
  });

  it('answers 501 for a deployment with no world, or a host that cannot read the clean room', async () => {
    const world = { personas: [ANNA], seat: async () => undefined };
    expect((await call(fakeHost({ isCleanRoomCopyLocal: async () => true }), {}, '/internal/seed-world', { build: false })).status).toBe(501);
    expect((await call(fakeHost(), { seedWorld: world }, '/internal/seed-world', { build: false })).status).toBe(501);
  });
});

/** #4322: the two ends of a preview's service accounts. The copy check is the scope's own answer. */
describe('mountPlatformSurface — service accounts on a copy (#4322)', () => {
  const WIDGET = '01JZ0000000000000000WDGET1';
  const call = (host: VerticalScopeHost, deps: Parameters<typeof appWith>[1], path: string, body: object = {}) =>
    appWith(host, deps).request(
      path,
      { method: 'POST', headers: authed({ 'content-type': 'application/json' }), body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, ...body }) },
      ENV,
    );

  it("records a source's accounts only in a scope that reads as a copy", async () => {
    const carried: unknown[] = [];
    const serviceAccounts = {
      read: async () => ({ widget: WIDGET as never }),
      carry: async (_env: Env, b: object) => (carried.push(b), { missing: [] }),
    };
    let copy = false;
    const host = fakeHost({ isCopyLocal: async () => copy });
    expect(await (await call(host, { serviceAccounts }, '/internal/service-accounts')).json()).toEqual({ accounts: { widget: WIDGET } });
    expect((await call(host, { serviceAccounts }, '/internal/service-accounts/carry', { accounts: { widget: WIDGET } })).status).toBe(409);
    expect(carried).toEqual([]);
    copy = true;
    const res = await call(host, { serviceAccounts }, '/internal/service-accounts/carry', { accounts: { widget: WIDGET } });
    expect(await res.json()).toEqual({ missing: [] });
    expect(carried).toEqual([{ tenantId: TENANT, scopeId: SCOPE, accounts: { widget: WIDGET } }]);
    // Only principals cross: a value that is anything else, a secret say, is refused.
    expect((await call(host, { serviceAccounts }, '/internal/service-accounts/carry', { accounts: { widget: 'SECRET' } })).status).toBe(400);
  });

  it('answers that an app with no service accounts has none', async () => {
    expect(await (await call(fakeHost(), {}, '/internal/service-accounts')).json()).toEqual({ accounts: {} });
    expect(await (await call(fakeHost(), {}, '/internal/service-accounts/carry', { accounts: {} })).json()).toEqual({ missing: [] });
  });
});

describe('staff’s revoke of a per-entity grant (#4586)', () => {
  const body = { tenantId: TENANT, scopeId: SCOPE, principalId: '01JZ0000000000000000PRN001', permission: 'crate:read', entity: { entityType: 'crate', entityId: 'c1' }, actor: OPERATOR };
  const post = (host: VerticalScopeHost, headers: Record<string, string> = authed({ 'content-type': 'application/json' })) =>
    appWith(host).request('/internal/entity-grants/revoke', { method: 'POST', headers, body: JSON.stringify(body) }, ENV);

  it('tombstones in the host and answers whether a live grant was taken', async () => {
    const args: unknown[] = [];
    const host = fakeHost({ revokeEntityGrantLocal: async (r) => (args.push(r), { changed: true }) });
    const res = await post(host);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ changed: true });
    expect(args).toEqual([body]);
  });

  it('a host without the verb answers 404, which the control plane reads as an app that needs a new push', async () => {
    expect((await post(fakeHost())).status).toBe(404);
  });

  it('is behind the platform secret, and revokes nothing without it', async () => {
    const args: unknown[] = [];
    const host = fakeHost({ revokeEntityGrantLocal: async (r) => (args.push(r), { changed: true }) });
    expect((await post(host, { 'content-type': 'application/json' })).status).toBe(403);
    expect(args).toEqual([]);
  });
});
