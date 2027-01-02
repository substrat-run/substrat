/**
 * Each route the supervisor holds to the control plane's signed call (`PLATFORM_SIGNED_SCOPE_CALLS`) reaches
 * its scope through the host made for that call (`withPlatformProof`), never through the plain host. The route
 * table is read from the source by `platform-routes-gate.test.ts`; this one runs each held route, with the
 * relay on, against a host that records which of the two answered, so a route that asks the plain host fails
 * here whatever its source looks like. Every held route needs a request below: a held route with none fails.
 */
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
import { PLATFORM_SECRET_HEADER, SUPERVISOR_SIGNED_PLATFORM_VAR } from '@substrat-run/contracts';
import { WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER, recordWireVerifiedCaller } from '@substrat-run/contracts/wire-signing';
import { ulid } from '@substrat-run/kernel';
import { PLATFORM_SIGNED_SCOPE_CALLS } from '../src/supervisor-identity.js';

const SECRET = 'secret';
const scopeId = ulid();
const tenantId = ulid();
const page = { name: 'notes', ddl: 'CREATE TABLE notes (id TEXT)', columns: ['id'], rows: [] };
const load = { tenantId, scopeId, sourceScopeId: scopeId, exact: true, loadStamp: 'l1' };

/** One request per held route and method: the smallest one the route accepts. */
const REQUESTS: Readonly<Record<string, { query?: Record<string, string>; body?: unknown; /** The route answers by more than the host (the directory, the app's roles): only which host it made is asked. */ onlyHost?: true; /** The request path where the route's own is a pattern. */ path?: string }>> = {
  'GET /internal/export': { query: { scopeId } },
  'POST /internal/restore': { body: { ...load, tables: [] } },
  'POST /internal/rewind': { body: { scopeId, bookmark: 'b1' } },
  'POST /internal/redact-subject': { body: { scopeId, subjectId: 'person-1' } },
  'POST /internal/owe-erasures': { body: { scopeId, tenantId, stageId: '01JG0000000000000000000000', subjects: ['person-1'] } },
  'POST /internal/delete-scope': { body: { scopeId } },
  'GET /internal/attachment-text': { query: { scopeId } },
  'POST /internal/attachment-text': { body: { scopeId, rows: [], first: true, last: true } },
  'GET /internal/export-page': { query: { scopeId } },
  'POST /internal/export-changes': { body: { scopeId, copyId: 'cp1', seq: 1 } },
  'POST /internal/stage': { body: { scopeId, stageId: 'st1', seq: 0, tables: [page] } },
  'POST /internal/stage-changes': { body: { scopeId, stageId: 'st1', seq: 1, tables: [{ ...page, deleted: [] }] } },
  'POST /internal/restore-staged': { body: { ...load, stageId: 'st1' } },
  'GET /internal/load-marker': { query: { scopeId } },
  'POST /internal/move-seal': { body: { scopeId, act: 'release', moveId: 'm1' } },
  'POST /internal/wipe-carried': { body: { scopeId, expectLoadStamp: null, carriedTo: 'script-b', at: '2026-01-01T00:00:00.000Z' } },
  'GET /internal/kept-copy': { query: { scopeId } },
  'POST /internal/kept-copy/release': { body: { scopeId, revision: null } },
  'POST /internal/kept-copy/discard': { body: { scopeId, revision: null, carriedTo: 'script-b', at: '2026-01-01T00:00:00.000Z' } },
  'POST /internal/stage/discard': { body: { scopeId, stageId: 'st1' } },
  'POST /internal/capture/end': { body: { scopeId, copyId: 'cp1' } },
  'POST /internal/lifecycle': { body: { scopeId, tenantId, lifecycle: { scope: 'active', tenant: 'active', at: '2026-01-01T00:00:00.000Z', revision: { epoch: 1, scope: 1, tenant: 1 } } } },
  'POST /internal/entity-grants/revoke': { body: { tenantId, scopeId, principalId: ulid(), permission: 'facets:read', entity: { entityType: 'note', entityId: ulid() }, actor: ulid() }, onlyHost: true },
  'POST /internal/capabilities/revoke': { body: { scopeId, capabilityId: ulid(), actor: ulid() }, onlyHost: true },
  'POST /internal/members/role': { body: { tenantId, scopeId, caller: ulid(), principal: ulid(), from: 'admin', to: 'admin' } , onlyHost: true },
  'POST /internal/members/remove': { body: { tenantId, scopeId, caller: ulid(), principal: ulid() } , onlyHost: true },
  'POST /internal/role-seats/take-back': { body: { tenantId, scopeId, principal: ulid(), roleKey: 'admin' } , onlyHost: true },
  'POST /internal/system-switch': { body: { scopeId, tenantId, moduleId: 'm1', to: 'off', tenantHeld: true, fence: 'f1' } },
  'GET /internal/system-grants': { query: { scopeId } },
  'GET /internal/peer-grants': { query: { scopeId } },
  'POST /internal/mark-copy': { body: { scopeId, lineage: { kind: 'preview', forkedFrom: null } }, onlyHost: true },
  'POST /internal/clear-copy-mark': { body: { scopeId, lineage: { kind: 'primary', forkedFrom: null } }, onlyHost: true },
  'POST /internal/prune-report-ack': { body: { scopeId, upTo: 7 }, onlyHost: true },
  'POST /internal/mark-drained': { body: { scopeId, eventIds: [ulid()], drainedAt: '2026-01-01T00:00:00.000Z' }, onlyHost: true },
  'POST /internal/redrain-events': { body: { scopeId, drainedBefore: '2026-01-01T00:00:00.000Z' }, onlyHost: true },
  'POST /internal/platform-requests/retry': { body: { tenantId, scopeId, id: ulid() }, onlyHost: true },
  'POST /internal/executor-deliveries/retry': { body: { tenantId, scopeId, eventId: ulid(), executorId: 'x1' }, onlyHost: true },
  'POST /internal/platform-requests/settle': { body: { tenantId, scopeId, id: ulid(), status: 'failed', lastError: 'x' }, onlyHost: true },
  'POST /internal/connector-grant': { body: { connectionId: ulid(), scopeId, permission: 'facets:read', tenantId }, onlyHost: true },
  'POST /internal/connector-entity-grant': { body: { connectionId: ulid(), scopeId, permission: 'facets:read', tenantId, entity: { entityType: 'note', entityId: ulid() } }, onlyHost: true },
  'POST /internal/connector-revoke': { body: { connectionId: ulid(), scopeId, permission: 'facets:read', tenantId }, onlyHost: true },
  'POST /internal/import-cursor': { body: { tenantId, scopeId, at: { move: { mode: 'skip', from: 'todo', through: 'now', acknowledge: 'skip-events', reason: 'test' }, source: { vertical: 'todo', scopeId }, replayId: ulid() } }, onlyHost: true },
  'GET /internal/effects': { query: { scopeId, eventId: ulid() }, onlyHost: true },
  'GET /internal/invocation': { query: { scopeId, invocationId: 'call-1' }, onlyHost: true },
  'GET /internal/dead-letters': { query: { scopeId }, onlyHost: true },
  'GET /internal/cause': { query: { scopeId, eventId: ulid() }, onlyHost: true },
  'GET /internal/facets': { query: { scopeId, groupBy: 'type' }, onlyHost: true },
  'GET /internal/history': { query: { scopeId, entityType: 'note', entityId: 'n1' }, onlyHost: true },
  'GET /internal/undrained-events': { query: { scopeId }, onlyHost: true },
  'GET /internal/migrations': { query: { scopeId }, onlyHost: true },
  'GET /internal/database-size': { query: { scopeId }, onlyHost: true },
  'GET /internal/bookmarks': { query: { scopeId }, onlyHost: true },
  'GET /internal/tables': { query: { scopeId }, onlyHost: true },
  'GET /internal/tables/:table': { query: { scopeId, held: '1' }, onlyHost: true },
  'POST /internal/lifecycle-flow': { body: { scopeId, entityType: 'note', lifecycle: { field: 'status', initial: 'open', states: { open: {} } }, since: '2026-01-01T00:00:00.000Z', until: '2026-01-02T00:00:00.000Z', stuckLimit: 5 }, onlyHost: true },
  'POST /internal/operation-series': { body: { scopeId, moves: [{ entityType: 'note', operation: 'notes/touch' }], since: '2026-01-01T00:00:00.000Z', until: '2026-01-02T00:00:00.000Z', bucketMinutes: 60 }, onlyHost: true },
  'POST /internal/read-subject': { body: { scopeId, subjectId: 'sub-1' }, onlyHost: true },
  'POST /internal/query': { body: { scopeId, sql: 'SELECT 1' }, onlyHost: true },
  // D-84: a plugin's own scope. Which plugin and whose it is, its object says, which this host has no answer for.
  'POST /internal/plugins/export': { body: { tenantId, scopeId, home: ulid(), plugin: 'notes@0' }, onlyHost: true },
  'POST /internal/plugins/restore': { body: { tenantId, scopeId, home: ulid(), plugin: 'notes@0', tables: [] }, onlyHost: true },
  'POST /internal/plugins/delete-scope': { body: { tenantId, scopeId, home: ulid(), plugin: 'notes@0' }, onlyHost: true },
  'POST /internal/plugins/redact-subject': { body: { tenantId, scopeId, home: ulid(), plugin: 'notes@0', subjectId: 'person-1' }, onlyHost: true },
  'POST /internal/plugins/read-subject': { body: { tenantId, scopeId, home: ulid(), plugin: 'notes@0', subjectId: 'person-1' }, onlyHost: true },
  // The app's own declared read, run by name; its statements go to the scope through the host made for the call.
  'GET /internal/staff-read/:name': { query: { tenantId, scopeId }, path: '/internal/staff-read/probe' },
};

/** The route table with every optional dependency supplied as a stub, so a route registered only behind one is reached. */
function mountEverything(app: Hono<{ Bindings: any }>, hostFor: () => VerticalScopeHost): void {
  const required = { platformSecret: (env: Record<string, string>) => env.PLATFORM_SECRET ?? SECRET, hostFor, roles: [], ownerRoleKey: 'admin' };
  const everything = new Proxy(required, {
    get: (target, key) => (key in target ? target[key as keyof typeof target] : key === 'connectors' ? undefined : key === 'staffReads' ? { probe: (read: { sql: (s: string) => Promise<unknown> }) => read.sql('SELECT 1') } : () => undefined),
    has: () => true,
  });
  mountPlatformSurface(app, everything as never);
}

/** What a host was asked, by which of the two hosts answered. */
function recordingHost(): { host: VerticalScopeHost; plain: string[]; signed: string[]; proofs: unknown[] } {
  const plain: string[] = [];
  const signed: string[] = [];
  const proofs: unknown[] = [];
  const answering = (into: string[]) =>
    new Proxy({} as Record<string, unknown>, {
      get: (_t, name) => (name === 'then' || typeof name === 'symbol' ? undefined : (..._a: unknown[]) => (into.push(String(name)), Promise.resolve(name === 'roleSetRefusalLocal' ? null : Object.assign([], { tables: [] })))),
    });
  const signedHost = answering(signed);
  const host = new Proxy({} as Record<string, unknown>, {
    get: (_t, name) => {
      if (name === 'then' || typeof name === 'symbol') return undefined;
      if (name === 'withPlatformProof') return (proof: unknown) => (proofs.push(proof), signedHost);
      return (..._a: unknown[]) => (plain.push(String(name)), Promise.resolve({}));
    },
  });
  return { host: host as unknown as VerticalScopeHost, plain, signed, proofs };
}

describe('every held route reaches its scope through the host made for the control plane\'s call', () => {
  const methodsOf = (route: string): string[] => {
    const app = new Hono<{ Bindings: object }>();
    mountEverything(app, () => ({}) as unknown as VerticalScopeHost);
    return [...new Set(app.routes.filter((r) => r.path === route && r.method !== 'ALL').map((r) => r.method))];
  };

  it('has a request for every method of every held route, and for no other', () => {
    const wanted = Object.keys(PLATFORM_SIGNED_SCOPE_CALLS).flatMap((route) => methodsOf(route).map((m) => `${m} ${route}`)).sort();
    expect(wanted).toEqual(Object.keys(REQUESTS).sort());
  });

  for (const [key, request] of Object.entries(REQUESTS)) {
    it(`${key}: the proof of the call is handed to the host, and the plain host is not asked`, async () => {
      const [method, route] = key.split(' ') as [string, string];
      const recorded = recordingHost();
      const app = new Hono<{ Bindings: Record<string, string> }>();
      mountEverything(app, () => recorded.host);
      const url = `https://vertical.test${request.path ?? route}${request.query ? `?${new URLSearchParams(request.query)}` : ''}`;
      // The entry records the caller of an envelope it verified to the end; a call-only route asks for it.
      const wire = new Request(url, {
        method,
        headers: { [PLATFORM_SECRET_HEADER]: SECRET, [WIRE_ENVELOPE_HEADER]: 'envelope', [WIRE_SIGNATURE_HEADER]: 'signature', 'content-type': 'application/json' },
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      });
      recordWireVerifiedCaller(wire, { iss: 'platform', actor: 'platform' } as never);
      const response = await app.fetch(wire, { PLATFORM_SECRET: SECRET, [SUPERVISOR_SIGNED_PLATFORM_VAR]: 'on' });
      if (request.onlyHost === undefined) expect([response.status, await response.clone().text()], 'the route answered').toEqual([200, expect.any(String)]);
      expect(recorded.proofs, 'the route made its host for the call').toHaveLength(1);
      expect(recorded.proofs[0], 'with the call\'s proof').toMatchObject({ envelope: 'envelope', signature: 'signature' });
      expect(recorded.plain, 'asked the plain host').toEqual([]);
      if (request.onlyHost === undefined) expect(recorded.signed.length, 'asked the host made for the call').toBeGreaterThan(0);
    });
  }
});
