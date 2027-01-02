/**
 * Every argument the supervisor holds to a control plane's signed call, changed once.
 *
 * `signed-platform.test.ts` follows one door at a time; this file is the table behind it. For every
 * method `PLATFORM_SIGNED_SCOPE_CALLS` holds, a row names the signed call, the arguments that call asks
 * for, and one change per compared field. The suite then holds four things:
 *   - the arguments as signed are admitted (so a refusal below is the changed field's, not another's);
 *   - each changed field, an extra argument and an option key nobody listed are refused, finally;
 *   - the same proof is refused on a route that does not reach the method;
 *   - every held method has a row, and every field of a row's signed call (its body and its query,
 *     but for the tenant and scope the envelope itself holds) has a change, so a new method or a new
 *     field without one fails here instead of passing every other test.
 * A refusal spends no nonce, so one proof carries all of a row's changes and the admission last.
 * And each held route's host method, given no proof, is refused for now: a door that falls back to
 * the plain name would pass every other test.
 */
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { type ClockSkew, HOST_STAMP_MARGIN_MS, PLATFORM_HELD_SCOPE_METHODS, PLATFORM_ONLY_NAMES, PLATFORM_READ_TWINS, PLATFORM_SIGNED_SCOPE_CALLS, signedArguments } from '../src/supervisor-identity.js';
import { e, FINALLY, FOR_NOW, freshScope, host, post, signed, type Call } from './signed-support.js';
import hostSource from '../src/host.ts?raw';
import { at, DERIVED_ARGUMENTS, ROWS, within, type Args, type Row } from './signed-rows.js';

/** The paths (`2.expect.revision`) of every leaf in the arguments: values that are neither objects nor arrays, bytes, and empty ones. */
function leafPaths(value: unknown, prefix: string[] = []): string[] {
  if (value instanceof Uint8Array) return [prefix.join('.')];
  const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : value !== null && typeof value === 'object' ? Object.entries(value) : undefined;
  if (entries === undefined || entries.length === 0) return prefix.length === 0 ? [] : [prefix.join('.')];
  return entries.flatMap(([key, v]) => leafPaths(v, [...prefix, key]));
}

/** The arguments with the leaf at `path` changed to another value of its kind. */
function changeLeaf(args: Args, path: string[]): Args {
  const change = (value: unknown, rest: string[]): unknown => {
    if (rest.length === 0) {
      if (typeof value === 'string') return `${value}~`;
      if (typeof value === 'number') return Number.isFinite(value) ? value + 1 : -value;
      if (typeof value === 'bigint') return value + 1n;
      if (value instanceof Uint8Array) return value.map((b) => b ^ 1);
      if (typeof value === 'boolean') return !value;
      if (Array.isArray(value)) return [...value, 'changed'];
      if (value !== null && typeof value === 'object') return { ...value, changed: 1 };
      return 'changed';
    }
    const [head, ...tail] = rest;
    if (Array.isArray(value)) return value.map((v, i) => (String(i) === head ? change(v, tail) : v));
    return { ...(value as object), [head!]: change((value as Record<string, unknown>)[head!], tail) };
  };
  return change(args, path) as Args;
}

/** The value at `path` (`2.switchOff.at`) of the arguments. */
const valueAt = (args: Args, path: string): unknown => path.split('.').reduce<unknown>((v, key) => (v as Record<string, unknown> | undefined)?.[key], args);

/** Everything a call signs, as text: its target decoded (the query's encoded strings too), and its body. */
const signedText = (call: Call): string => `${decodeURIComponent(call.target)}\n${call.body ?? ''}`;

/** Where a call that does not reach a row's method is signed instead: any route but the ones that do. */
const elsewhere = (row: Row): string => {
  const reaching = Object.entries(PLATFORM_SIGNED_SCOPE_CALLS).filter(([, methods]) => methods.includes(row.method)).map(([route]) => route);
  return ['/internal/rewind', '/internal/redact-subject'].find((r) => !reaching.includes(r))!;
};

/** The facts a signed call binds beyond the envelope's own tenant and scope: its body's keys and its query's. */
const fieldsOf = (call: Call): string[] => {
  const url = new URL(call.target, 'https://door.invalid');
  const keys = [...(call.body ? Object.keys(JSON.parse(call.body) as object) : []), ...url.searchParams.keys()];
  return keys.filter((k) => k !== 'scopeId');
};

const supervisorOf = (s: string) =>
  e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(s)) as unknown as {
    serveSigned(method: string, args: unknown[], routedUnder: number | null, proof: unknown): Promise<unknown>;
  };

describe("every argument of the control plane's signed calls, changed once", () => {
  it('has a row for every held method, and a change for every field of every row', () => {
    expect([...PLATFORM_HELD_SCOPE_METHODS].filter((m) => !ROWS.some((r) => r.method === m)).sort()).toEqual([]);
    const probe = { t: 'tenant', s: 'scope' };
    for (const row of ROWS) {
      const unchanged = fieldsOf(row.call(probe.t, probe.s)).filter((f) => f !== 'tenantId').filter((f) => !(f in row.vary));
      expect(unchanged, `${row.method} has no change for`).toEqual([]);
    }
  });

  for (const row of ROWS) {
    it(`${row.method}: each changed field is refused, and the arguments as signed are admitted`, async () => {
      const { t, s } = await freshScope();
      const supervisor = supervisorOf(s);
      const proof = await signed(t, s, row.call(t, s));
      const asked = row.args(t, s);
      const refused = async (label: string, args: Args) => {
        const outcome = await supervisor.serveSigned(row.method, args, null, proof).then(() => 'was admitted', (error: unknown) => String((error as Error).message));
        expect(outcome, `${row.method}: ${label}`).toMatch(FINALLY);
      };
      for (const [field, change] of Object.entries(row.vary)) {
        const changed = change(asked, t, s);
        if (Array.isArray(changed)) {
          await refused(field, changed);
        } else {
          // A fact of the call the arguments do not carry: the same arguments under a call that differs in it.
          const other = await signed(t, s, changed.call);
          const outcome = await supervisor.serveSigned(row.method, changed.args ?? asked, null, other).then(() => 'was admitted', (error: unknown) => String((error as Error).message));
          expect(outcome, `${row.method}: ${field}`).toMatch(FINALLY);
        }
      }
      await refused('an extra argument', [...asked, 'extra']);
      for (const [i, a] of asked.entries()) {
        if (row.free?.[`${i}+`] === undefined && a !== null && typeof a === 'object' && !Array.isArray(a)) await refused(`an unlisted key in argument ${i}`, at(asked, i, { ...(a as object), unlisted: 1 }));
      }
      // A leaf left free is a leaf nothing signed holds (each admitted change spends its own proof): it names a leaf of the arguments (a), the supervisor admits it
      // changed (b), and its value occurs nowhere in what the control plane signed (c). So a free entry cannot hide a field
      // that is compared, or one the call signs.
      for (const path of Object.keys(row.free ?? {}).filter((p) => !p.endsWith('+'))) {
        expect(leafPaths(asked), `${row.method}: free '${path}' names no leaf of the arguments`).toContain(path);
        const changed = await supervisor.serveSigned(row.method, changeLeaf(asked, path.split('.')), null, await signed(t, s, row.call(t, s))).then(
          () => '',
          (error: unknown) => String((error as Error).message),
        );
        expect(changed, `${row.method}: free '${path}' is refused when changed`).not.toMatch(FINALLY);
        // A free leaf is a non-empty scalar whose value occurs nowhere in what the call signs, encoded or not. That
        // finds a copied value and not a derived one: the derived arguments are named, and none may be free.
        expect(DERIVED_ARGUMENTS.some((d) => d.test(path)), `${row.method}: free '${path}' is an argument the door derives from a signed fact`).toBe(false);
        const value = valueAt(asked, path);
        expect(['string', 'number', 'boolean'], `${row.method}: free '${path}' is not a scalar`).toContain(typeof value);
        expect(String(value).length, `${row.method}: free '${path}' is empty`).toBeGreaterThan(0);
        expect(signedText(row.call(t, s)), `${row.method}: free '${path}' occurs in what the call signs`).not.toContain(String(value));
      }
      // A path ending in `+` leaves the unlisted keys of an argument free: that argument is an object, a key added
      // to it is admitted, and nothing the call signs carries the key's name or value.
      for (const path of Object.keys(row.free ?? {}).filter((p) => p.endsWith('+'))) {
        const index = Number(path.slice(0, -1));
        const target = asked[index];
        expect(target !== null && typeof target === 'object' && !Array.isArray(target), `${row.method}: free '${path}' is not an object argument`).toBe(true);
        const extra = await supervisor.serveSigned(row.method, at(asked, index, { ...(target as object), unlistedKey: 'unlisted-4f9c' }), null, await signed(t, s, row.call(t, s))).then(
          () => '',
          (error: unknown) => String((error as Error).message),
        );
        expect(extra, `${row.method}: free '${path}' is refused with a key added`).not.toMatch(FINALLY);
        expect(signedText(row.call(t, s)), `${row.method}: free '${path}' occurs in what the call signs`).not.toMatch(/unlistedKey|unlisted-4f9c/);
      }
      // Every leaf of every argument, nested ones too, changed once: the comparator holds it, or the row names why not.
      for (const path of leafPaths(asked)) {
        if (Object.keys(row.free ?? {}).some((free) => path === free || path.startsWith(`${free}.`))) continue;
        await refused(`${path} changed`, changeLeaf(asked, path.split('.')));
      }
      // The call's own scope and tenant are judged against the envelope's: wherever the signed call names one (the
      // query, the body), a call naming another is refused, with every argument as asked.
      const stranger = ulid();
      const call = row.call(t, s);
      const url = new URL(call.target, 'https://door.invalid');
      const bodyJson = call.body ? (JSON.parse(call.body) as Record<string, unknown>) : {};
      const named: [string, Call][] = [];
      if (url.searchParams.get('scopeId') === s) {
        url.searchParams.set('scopeId', stranger);
        named.push(['the query\'s scope', { ...call, target: `${url.pathname}${url.search}` }]);
      }
      for (const key of ['scopeId', 'tenantId'] as const) {
        if (key in bodyJson) named.push([`the body's ${key}`, { ...call, body: JSON.stringify({ ...bodyJson, [key]: stranger }) }]);
      }
      for (const [label, variant] of named) {
        const proofOf = await signed(t, s, variant);
        await expect(() => supervisor.serveSigned(row.method, asked, null, proofOf), `${row.method}: ${label}`).rejects.toThrow(FINALLY);
      }
      // The same proof, on a route that does not reach the method, is refused.
      const other = await signed(t, s, post(elsewhere(row), {}));
      await expect(() => supervisor.serveSigned(row.method, asked, null, other), `${row.method}: another route`).rejects.toThrow(FINALLY);
      // As signed, the arguments are admitted: whatever the method then does, it is not this refusal.
      const admitted = await supervisor.serveSigned(row.method, asked, null, proof).then(
        () => null,
        (error: unknown) => String((error as Error).message),
      );
      expect(admitted ?? '', `${row.method} as signed`).not.toMatch(FINALLY);
      expect(admitted ?? '', `${row.method} as signed`).not.toMatch(FOR_NOW);
    });
  }

  it('refuses each held route\'s host method with no proof, so no door falls back to a plain name', async () => {
    const { t, s } = await freshScope();
    const none = host.withPlatformProof(null);
    const doors: Record<string, () => Promise<unknown>> = {
      '/internal/export-page': () => none.exportScopePageLocal(s, null),
      '/internal/export-changes': () => none.exportScopeChangesLocal(s, 'c1', 1),
      '/internal/stage': () => none.stageScopePageLocal(s, 'stage-1', 0, []),
      '/internal/owe-erasures': () => none.stageOwedErasuresLocal(s, '01JG0000000000000000000000', ['person-a']),
      '/internal/stage-changes': () => none.stageScopeChangesLocal(s, 'stage-1', 1, []),
      '/internal/restore-staged': () => none.restoreStagedScopeLocal(s, 'stage-1', { tenantId: t }),
      '/internal/load-marker': () => none.loadMarkerLocal(s),
      '/internal/move-seal': () => none.moveSealLocal(s, { act: 'release', moveId: 'm1' }),
      '/internal/wipe-carried': () => none.wipeCarriedLocal(s, null, { to: 'script-b', at: '2026-01-01T00:00:00.000Z' }, {}),
      '/internal/kept-copy': () => none.keptCopyLocal(s),
      '/internal/kept-copy/release': () => none.releaseKeptCopyLocal(s, null),
      '/internal/kept-copy/discard': () => none.discardKeptCopyLocal(s, null, { to: 'script-b', at: '2026-01-01T00:00:00.000Z' }),
      '/internal/stage/discard': () => none.discardStagedScopeLocal(s, 'stage-1'),
      '/internal/capture/end': () => none.endScopeCaptureLocal(s, 'copy-1'),
      '/internal/lifecycle': () => none.setLifecycleLocal(s, { scope: 'active', tenant: 'active', at: '2026-01-01T00:00:00.000Z', revision: { epoch: 1, scope: 1, tenant: 1 } } as never, t),
      '/internal/entity-grants/revoke': () => none.revokeEntityGrantLocal({ tenantId: t, scopeId: s, principalId: ulid(), permission: 'facets:read', entity: { entityType: 'note', entityId: ulid() }, actor: ulid() } as never),
      '/internal/capabilities/revoke': () => none.revokeCapabilityLocal(s, ulid() as never, ulid() as never, t),
      '/internal/members/role': () => none.changeScopeRoleBoundedPlatform(t as never, s as never, ulid() as never, ulid() as never, 'admin', 'member'),
      '/internal/members/remove': () => none.revokeScopeRolesBoundedPlatform(t as never, s as never, ulid() as never, ulid() as never),
      '/internal/role-seats/take-back': () => none.revokeScopeRolePlatform(s as never, ulid() as never, 'admin'),
      '/internal/system-switch': () => none.systemSwitchLocal(s, 'm1' as never, 'off', { tenantHeld: true, fence: 'f1', tenantId: t }),
      '/internal/system-grants': () => none.systemGrantsStatusLocal(s),
      '/internal/peer-grants': () => none.peerGrantsStatusLocal(s),
      '/internal/mark-copy': () => none.markCopyLocal(s, { kind: 'preview', forkedFrom: null } as never),
      '/internal/clear-copy-mark': () => none.clearCopyMarkLocal(s, { kind: 'primary', forkedFrom: null } as never),
      '/internal/mark-drained': () => none.markEventsDrainedLocal(s, [ulid()], '2026-01-01T00:00:00.000Z'),
      '/internal/prune-report-ack': () => none.acknowledgeOutboxPruneReportLocal(s, 7),
      '/internal/redrain-events': () => none.redrainEventsLocal(s, '2026-01-01T00:00:00.000Z'),
      '/internal/platform-requests/retry': () => none.retryPlatformRequestLocal!(t as never, s, ulid() as never),
      '/internal/executor-deliveries/retry': () => none.retryExecutorDeliveryLocal!(t as never, s, ulid() as never, 'executor:x1' as never),
      '/internal/platform-requests/settle': () => none.settlePlatformRequest(t as never, s, ulid() as never, { status: 'failed', result: null, lastError: 'x', failure: null } as never),
      '/internal/connector-grant': () => none.connectorGrantLocal('conn-1' as never, s, 'facets:read' as never, null as never, t as never),
      '/internal/connector-entity-grant': () => none.connectorGrantLocal('conn-1' as never, s, 'facets:read' as never, null as never, t as never, { entityType: 'note', entityId: ulid() } as never),
      '/internal/connector-revoke': () => none.connectorRevokeLocal!('conn-1' as never, s, 'facets:read' as never, t as never),
      '/internal/import-cursor': () => none.importCursorLocal!(t as never, s, { move: { mode: 'skip', from: 'todo', through: 'now', acknowledge: 'skip-events', reason: 'test' }, source: { vertical: 'todo', scopeId: s }, replayId: ulid() } as never),
      '/internal/effects': () => none.eventEffectsLocal(s, { eventId: ulid() } as never),
      '/internal/invocation': () => none.invocationEventsLocal(s, { invocationId: 'call-1' } as never),
      '/internal/dead-letters': () => none.deadLettersLocal(s, {} as never),
      '/internal/cause': () => none.eventCauseLocal(s, { eventId: ulid() } as never),
      '/internal/facets': () => none.facetEventsLocal(s, { groupBy: { kind: 'type' } } as never),
      '/internal/history': () => none.entityHistoryLocal(s, { entityType: 'note', entityId: 'n1' } as never),
      '/internal/undrained-events': () => none.undrainedEventsLocal(s, 10, 0),
      '/internal/migrations': () => none.appliedMigrationsLocal(s),
      '/internal/database-size': () => none.databaseSizeLocal!(s),
      '/internal/bookmarks': () => none.migrationBookmarksLocal(s),
      '/internal/tables': () => none.introspectScopeTables(s),
      '/internal/tables/:table': () => none.introspectScopeTable(s, { table: 'notes', limit: 10, offset: 0 } as never),
      '/internal/lifecycle-flow': () => none.lifecycleFlowLocal(s, {} as never),
      '/internal/operation-series': () => none.operationSeriesLocal(s, {} as never),
      '/internal/query': () => none.introspectScopeQuery(s, { sql: 'SELECT 1' } as never),
      '/internal/staff-read/:name': () => none.introspectScopeQuery(s, { sql: 'SELECT 1' } as never),
      '/internal/read-subject': () => none.readSubjectLocal(s, 'sub-1'),
    };
    for (const [route, call] of Object.entries(doors)) await expect(call(), route).rejects.toThrow(FOR_NOW);
    // A door added to the table without a line here is not tested as held. A plugin's scope is another object, held in `plugin-scope.test.ts`.
    const older = new Set(['/internal/export', '/internal/restore', '/internal/rewind', '/internal/redact-subject', '/internal/delete-scope', '/internal/attachment-text']);
    expect(Object.keys(PLATFORM_SIGNED_SCOPE_CALLS).filter((r) => !(r in doors) && !older.has(r) && !r.startsWith('/internal/plugins/')).sort()).toEqual([]);
  });

  it('refuses the plain name of a method held under a name of its own, from every caller', async () => {
    const { s } = await freshScope();
    const supervisor = e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(s)) as unknown as {
      serveCall(method: string, args: unknown[], routedUnder: number): Promise<unknown>;
    };
    for (const plain of Object.keys(PLATFORM_ONLY_NAMES)) {
      await expect(() => supervisor.serveCall(plain, [], 0), plain).rejects.toThrow(/answered only through the control plane's signed call/);
    }
  });

  it('sends every held method that has a name of its own from the host, and never the plain judged restore', () => {
    // A door that fell back to the plain name would pass every other test: the plain name is refused only at run
    // time, or not held at all. A held method named `…Platform` is the host's own call for its route.
    // A read goes under its platform name through the twin table, which its own test holds to one caller.
    const twins = new Set(Object.values(PLATFORM_READ_TWINS));
    const held = [...PLATFORM_HELD_SCOPE_METHODS].filter((m) => m.endsWith('Platform') && !twins.has(m));
    expect(held.length).toBeGreaterThan(0);
    for (const method of held) {
      expect([...(hostSource as string).matchAll(new RegExp(`\\.${method}\\(`, 'g'))].length, `${method} is sent by the host`).toBeGreaterThanOrEqual(1);
    }
    for (const plain of Object.keys(PLATFORM_ONLY_NAMES)) {
      expect([...(hostSource as string).matchAll(new RegExp(`\\.${plain}\\(`, 'g'))].length, `${plain} is never sent by the host`).toBe(0);
    }
  });
  it('holds the host-stamped switch-off time to the margin of the supervisor clock, and says clock when that alone is refused', () => {
    const row = ROWS.find((r) => r.method === 'importDumpChecked')!;
    const [t, s] = ['tenant-a', 'scope-a'];
    const call = row.call(t, s);
    const body = JSON.parse(call.body!) as Record<string, unknown>;
    const asked = row.args(t, s);
    const stamp = Date.parse((asked[2] as { switchOff: { at: string } }).switchOff.at);
    const judge = (offsetMs: number, args: Args = asked) => {
      const skew: ClockSkew = { refused: false };
      const out = signedArguments(row.method, args, body, s, new URLSearchParams(), new URL(call.target, 'https://door.invalid').pathname, stamp + offsetMs, skew);
      return { admitted: out !== null, skew: skew.refused };
    };
    const min = 60 * 1000;
    expect(HOST_STAMP_MARGIN_MS).toBe(5 * min);
    for (const offset of [0, 4 * min, -4 * min]) expect(judge(offset), `${offset} ms`).toEqual({ admitted: true, skew: false });
    // Without a skew to fill in, a time out of the margin is refused as an argument always was.
    for (const offset of [6 * min, -6 * min]) {
      expect(judge(offset), `${offset} ms`).toEqual({ admitted: true, skew: true });
      expect(signedArguments(row.method, asked, body, s, new URLSearchParams(), new URL(call.target, 'https://door.invalid').pathname, stamp + offset)).toBeNull();
    }
    // Out of the margin and wrong in another way: the argument's refusal, not the clock's.
    expect(judge(6 * min, within(asked, 2, 'exact', false))).toEqual({ admitted: false, skew: true });
  });
});
