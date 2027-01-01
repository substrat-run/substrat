import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { ICS_SCRIPT_ROLES, ICS_SCRIPT_SWEEP, serveIcsCall } from '@substrat-run/connector-ics';
import {
  CONNECTOR_CALL_PATH,
  CONNECTOR_LANDING_INVOKE_URL,
  connectionId,
  connectorLandingDoorAsk,
  connectorScriptCallRequest,
  mintConnectorCallNonce,
  platformActorId,
  scopeId,
  tenantId,
  verticalConnectorBinding,
  type ConnectorCallResponse,
  type ConnectorCallTransportResult,
  type ConnectorLandingAnswer,
  type ConnectorScriptCallRequest,
} from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { connectionStateOf } from '@substrat-run/control-plane-api';
import { icsScriptSpec, type ConnectorEnv } from '../src/connectors.js';
import { landConnectorScriptLanding, placedSweepServe, type ConnectorScriptEnv } from '../src/connector-scripts.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * The iCal sweep, placed on the connector's script and landing through the door the router signs for the
 * call (connector-scripts §5.1, D-73), driven from the control plane's own placement with a real scope host
 * for the door's state. The router is stood in by what it hands the platform once it has verified the token;
 * the script is the connector's own `serveIcsCall`, whose `fetch` reads a synthetic feed and lands through
 * the platform's door. The scope the landings reach is stood in: it records, or refuses, what it is handed.
 * A synthetic address and calendar.
 */
const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const other = tenantId.parse(ulid());
const conn = connectionId.parse(ulid());
const otherConn = connectionId.parse(ulid());
const scope = scopeId.parse(ulid());
const otherScope = scopeId.parse(ulid());
const ADDRESS = 'https://calendar.google.com/calendar/ical/team%40example.com/private-0f1e2d3c4b5a69788796a5b4c3d2e1f0/basic.ics';
const OPERATION = 'calendar/land';

const host = () =>
  new CloudflareScopeHost({
    scope: env.SCOPE,
    controlPlane: env.CONTROL_PLANE,
    secretBox: webCryptoSecretBox('sb1', Uint8Array.from(atob(env.SECRET_BOX_KEY!), (ch) => ch.charCodeAt(0))),
  });

const feedOf = (...uids: string[]): string =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Team calendar', ...uids.flatMap((uid) => ['BEGIN:VEVENT', `UID:${uid}@example.com`, 'DTSTART:20261201T090000Z', `SUMMARY:${uid}`, 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n');

/** The scope's own state for the sweep, as the keyed connector hands it: `sync` and the rows beside it. */
function scopeState() {
  const rows = new Map<string, unknown>();
  return {
    rows,
    state: {
      get: async (key: string) => rows.get(key),
      put: async (key: string, value: unknown) => void (value === null ? rows.delete(key) : rows.set(key, value)),
      list: async (prefix = '') => [...rows].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    },
  };
}

const sweepRequest = (): ConnectorScriptCallRequest =>
  connectorScriptCallRequest.parse({
    role: 'sweep',
    provider: 'ics',
    connection: { id: conn, tenantId: t, vertical: 'acme-crm', provider: 'ics', externalAccountRef: null, expiresAt: null, secret: { url: ADDRESS } },
    binding: verticalConnectorBinding.parse({ scopeId: scope, operation: OPERATION, permission: 'calendar:land', options: {}, declared: {}, boundAt: '2026-12-01T00:00:00.000Z' }),
    state: [],
  });

/** What the router hands the platform once it has verified the door's token. */
const verifiedFor = (door: string, over: Record<string, unknown> = {}) => ({ script: 'substrat-connector-ics', tenantId: t, scopeId: scope, connectionId: conn, record: scope, door, ...over });

/**
 * The world one pass runs in. `refuse` decides per landed event whether the app refuses it, `dieAt` kills the
 * script's call after that many landings (the call never answers), and `feed` is what the calendar serves.
 */
function world(chunk = 2) {
  const w = {
    feed: feedOf('a', 'b', 'c'),
    refuse: (_uid: string): string | null => null,
    dieAt: Infinity,
    downAt: Infinity,
    tried: {} as Record<string, number>,
    feedHeaders: [] as Record<string, string>[],
    dropSync: false,
    noEtag: false,
    /** A host the calendar has moved to: the address answers a redirect there, and the egress admits it only when the call names it. */
    movedTo: null as string | null,
    targets: [] as string[][],
    uses: [] as unknown[],
    landed: [] as { uid: string; change: string }[],
    callsMade: 0,
    local: 0,
    doors: [] as string[],
    scopeState: scopeState(),
  };
  const scriptFetch = (verified: (door: string) => unknown, hosts: string[] = []) => async (url: string, init?: { body?: string; headers?: Record<string, string> }) => {
    if (url === CONNECTOR_LANDING_INVOKE_URL) {
      const landing = JSON.parse(init!.body!);
      if (w.landed.length >= w.dieAt) throw new Error('the script died');
      const answer = await landThrough(w, verified(landing.door), landing);
      return Response.json(answer);
    }
    if (w.movedTo !== null) {
      const host = new URL(url).hostname;
      if (host === new URL(ADDRESS).hostname) return new Response(null, { status: 302, headers: { location: `https://${w.movedTo}/export/feed.ics` } });
      if (!hosts.includes(host)) return new Response('', { status: 403, headers: { 'x-substrat-egress': 'refused' } });
    }
    const sent = init?.headers ?? {};
    w.feedHeaders.push(sent);
    if (sent['if-none-match'] === `"v${w.feed.length}"`) return new Response(null, { status: 304 });
    return new Response(w.feed, { status: 200, headers: w.noEtag ? {} : { etag: `"v${w.feed.length}"` } });
  };
  const callScript = async (target: unknown, raw: unknown): Promise<ConnectorCallTransportResult> => {
    w.callsMade += 1;
    const door = (target as { door: { id: string } }).door.id;
    w.doors.push(door);
    w.targets.push((target as { hosts: string[] }).hosts);
    const answer = await serveIcsCall(CONNECTOR_CALL_PATH, 'POST', { ...(raw as object), door: { id: door, envelope: 'envelope', signature: 'signature' } }, scriptFetch(() => verifiedFor(door), (target as { hosts: string[] }).hosts) as never);
    // A script that died never answers: what it landed before is landed, and nothing it would have written is.
    if (w.landed.length >= w.dieAt) throw new Error('the script died');
    return { status: answer.status, body: answer.body };
  };
  const scriptEnv: ConnectorScriptEnv = {
    REMOTE_CONNECTORS: 'ics',
    CONNECTOR_CALLS: { callScript, describeScript: async () => ({ status: 200, body: { provider: 'ics', credentialBinding: true, sweepDoor: true } }) },
  };
  const spec = { ...icsScriptSpec({ ...(env as unknown as ConnectorEnv) }), script: { roles: ICS_SCRIPT_ROLES, sweep: { ...ICS_SCRIPT_SWEEP, chunk } } };
  const local = async (): Promise<ConnectorCallResponse> => {
    w.local += 1;
    return { ok: true, result: { served: 'here' }, state: [], uses: [] };
  };
  const serve = placedSweepServe(scriptEnv, spec, local);
  const io = () => ({ state: { ...w.scopeState.state, put: async (k: string, v: unknown) => (w.dropSync && k === 'sync' ? undefined : w.scopeState.state.put(k, v)) }, connectionState: connectionStateOf(host().admin, conn, { tenantId: t }), recordUse: async (use: unknown) => void w.uses.push(use) });
  return { w, serve: () => serve(sweepRequest(), io()), serveAs: (request: ConnectorScriptCallRequest) => serve(request, io()), scriptEnv, spec, io };
}

/** The platform's door, as the control plane's `ConnectorLandingCalls` builds it, with the scope stood in. */
function landThrough(w: { refuse(uid: string): string | null; landed: { uid: string; change: string }[]; downAt: number; tried: Record<string, number> }, verified: unknown, landing: unknown): Promise<ConnectorLandingAnswer> {
  const h = host();
  return landConnectorScriptLanding(
    {
      connection: async (tenant, provider, id) => (await h.admin.listConnections(staff, { tenantId: tenantId.parse(tenant), provider })).find((c) => c.id === id),
      state: (id, tenant) => connectionStateOf(h.admin, connectionId.parse(id), { tenantId: tenantId.parse(tenant) }),
      invoke: async (_connection, _tenant, _scope, _operation, input) => {
        const change = input as { change: string; eventId: string };
        const uid = change.eventId.split('/').pop()!.split('@')[0]!;
        w.tried[uid] = (w.tried[uid] ?? 0) + 1;
        if (w.landed.length >= w.downAt) throw Object.assign(new Error('the app is down'), { status: 503 });
        const refusal = change.change === 'removed' ? null : w.refuse(uid);
        if (refusal !== null) throw Object.assign(new Error(refusal), { status: 400, code: 'validation_failed' });
        w.landed.push({ uid, change: change.change });
        return { recorded: true };
      },
      upload: async () => ({ id: 'att-1' }),
    },
    verified,
    landing,
  );
}

const outcomeOf = (response: ConnectorCallResponse) => (response as { result: { landed: number; more: boolean; outcome: Record<string, unknown> } }).result;
const seenIds = (rows: Map<string, unknown>): string[] =>
  [...rows].filter(([k]) => k.startsWith('seen:')).flatMap(([, v]) => Object.keys((v as { ids: Record<string, string> }).ids)).sort();

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const h = host();
  await h.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
  await h.admin.createTenant(staff, { id: other, slug: `t-${other.toLowerCase()}`, name: 'O' });
  await h.admin.createConnection(staff, { id: conn, tenantId: t, vertical: 'acme-crm', provider: 'ics', label: 'Calendar', secret: { url: ADDRESS } });
  await h.admin.createConnection(staff, { id: otherConn, tenantId: other, vertical: 'acme-crm', provider: 'ics', label: 'Calendar', secret: { url: ADDRESS } });
});

describe("the iCal sweep on the connector's script, landing through a door (§5.1)", () => {
  it('lands a long calendar in chunks the connector declares, one call and one door each, and keeps where it stands', async () => {
    const { w, serve } = world(2);
    const answer = outcomeOf(await serve());
    expect(w.local).toBe(0);
    expect(w.callsMade).toBe(2);
    expect(new Set(w.doors).size).toBe(2);
    expect(w.landed.map((l) => l.uid)).toEqual(['a', 'b', 'c']);
    expect(answer).toMatchObject({ landed: 3, more: false, outcome: { ok: true, scopeId: scope, upserts: 3, removed: 0, caughtUp: true } });
    expect(answer.outcome).not.toHaveProperty('version');
    expect(seenIds(w.scopeState.rows)).toHaveLength(3);
    expect(w.scopeState.rows.get('sync')).toMatchObject({ caughtUp: true, landed: { upserts: 1, removed: 0 } });
    // The next pass finds nothing changed, with no landing.
    const again = outcomeOf(await serve());
    expect(again).toMatchObject({ landed: 0, more: false });
    expect(w.landed).toHaveLength(3);
  });

  it('stops after the chunks a pass may make, and leaves the rest to the next pass', async () => {
    const { w, serve, spec, scriptEnv } = world(1);
    const bounded = placedSweepServe(scriptEnv, { ...spec, script: { ...spec.script, sweep: { ...spec.script.sweep, chunk: 1, maxChunks: 2 } } }, async () => ({ ok: true, result: null, state: [], uses: [] }));
    const io = { state: w.scopeState.state, connectionState: connectionStateOf(host().admin, conn, { tenantId: t }) };
    expect(outcomeOf(await bounded(sweepRequest(), io))).toMatchObject({ landed: 2, more: true, outcome: { ok: true, caughtUp: false } });
    expect(outcomeOf(await serve())).toMatchObject({ landed: 1, more: false });
    expect(w.landed.map((l) => l.uid)).toEqual(['a', 'b', 'c']);
  });

  it('stops when the calendar changed between two chunks, so nothing loops on a feed that moves', async () => {
    const { w, serve } = world(1);
    const original = w.feed;
    Object.defineProperty(w, 'feed', { get: () => (w.callsMade <= 1 ? original : feedOf('a', 'b', 'c', 'd')) });
    const answer = outcomeOf(await serve());
    expect(w.callsMade).toBe(2);
    expect(answer.more).toBe(true);
  });

  it("holds an event the app refused as that event's failure, lands the rest, and tries it again only until it has been tried enough", async () => {
    const { w, serve } = world(5);
    w.refuse = (uid) => (uid === 'b' ? 'no room' : null);
    const answer = outcomeOf(await serve());
    expect(answer).toMatchObject({ landed: 2, more: false, outcome: { ok: true, upserts: 2 } });
    expect(w.landed.map((l) => l.uid)).toEqual(['a', 'c']);
    expect(w.scopeState.rows.get('sync')).toMatchObject({ failing: [{ attempts: 1, error: expect.stringContaining("the app's 'calendar/land' refused it (validation_failed)") }] });
    expect(seenIds(w.scopeState.rows)).toHaveLength(2);
  });

  it('keeps no fingerprint ahead of its landing when the script dies half way: the next pass lands them again', async () => {
    const { w, serve } = world(5);
    w.dieAt = 2;
    await expect(serve()).rejects.toThrow('the script died');
    // Two landed before it died. Nothing was written ahead of them: no fingerprint, no `sync`.
    expect(w.landed.map((l) => l.uid)).toEqual(['a', 'b']);
    expect(w.scopeState.rows.size).toBe(0);
    w.dieAt = Infinity;
    const next = outcomeOf(await serve());
    expect(next).toMatchObject({ more: false, outcome: { ok: true, caughtUp: true } });
    // What did land before the death lands again; at-least-once, keyed by the provider's id.
    expect(w.landed.map((l) => l.uid).sort()).toEqual(['a', 'a', 'b', 'b', 'c']);
    expect(seenIds(w.scopeState.rows)).toHaveLength(3);
  });

  it('serves the call here, calling no script, with nothing named or with a script that does not declare a sweep door', async () => {
    const { w, spec, scriptEnv, io } = world(2);
    const request = sweepRequest();
    const named = (over: Partial<ConnectorScriptEnv>) => placedSweepServe({ ...scriptEnv, ...over }, spec, async () => (w.local++, { ok: true, result: { served: 'here' }, state: [], uses: [] }));
    for (const serve of [
      named({ REMOTE_CONNECTORS: undefined }),
      named({ CONNECTOR_CALLS: { ...scriptEnv.CONNECTOR_CALLS!, describeScript: async () => ({ status: 200, body: { provider: 'ics', credentialBinding: true } }) } }),
      named({ CONNECTOR_CALLS: { ...scriptEnv.CONNECTOR_CALLS!, describeScript: async () => ({ status: 404, body: null }) } }),
    ]) {
      expect(await serve(request, io())).toEqual({ ok: true, result: { served: 'here' }, state: [], uses: [] });
    }
    expect(w.local).toBe(3);
    expect(w.callsMade).toBe(0);
    expect(w.landed).toEqual([]);
  });

  it("stops the pass, counts no attempt and keeps the calendar's version out of use while anything waits, when the app is down after some of its landings", async () => {
    const { w, serve } = world(5);
    w.downAt = 1;
    const down = outcomeOf(await serve());
    // As in process, a pass that stopped answers its own failure, not a count; what landed is kept.
    expect(down).toMatchObject({ landed: 0, outcome: { ok: false } });
    expect(w.landed.map((l) => l.uid)).toEqual(['a']);
    // One landed and kept; none refused, so no attempt is held against any event; the pass is not caught up.
    expect(seenIds(w.scopeState.rows)).toHaveLength(1);
    expect(w.scopeState.rows.get('sync')).toMatchObject({ caughtUp: false, failing: [] });
    w.downAt = Infinity;
    const next = outcomeOf(await serve());
    // It asked for the whole feed again, with no validators: a 304 would have hidden what never landed.
    expect(w.feedHeaders.at(-1)).not.toHaveProperty('if-none-match');
    expect(next).toMatchObject({ landed: 2, more: false, outcome: { ok: true, caughtUp: true } });
    expect(w.landed.map((l) => l.uid)).toEqual(['a', 'b', 'c']);
    // Only now that everything landed is the version asked about, and nothing is landed.
    expect(outcomeOf(await serve())).toMatchObject({ landed: 0 });
    expect(w.feedHeaders.at(-1)).toHaveProperty('if-none-match');
  });

  it('holds an event the app keeps refusing after its attempts, and tries it no more until it changes', async () => {
    const { w, serve } = world(5);
    w.refuse = (uid) => (uid === 'b' ? 'no room' : null);
    for (let pass = 0; pass < 3; pass++) await serve();
    expect(w.tried['b']).toBe(3);
    expect(w.scopeState.rows.get('sync')).toMatchObject({ failing: [{ attempts: 3 }] });
    expect(outcomeOf(await serve())).toMatchObject({ landed: 0, outcome: { ok: true, skipped: 1 } });
    expect(w.tried['b']).toBe(3);
  });

  it('cuts a call by the bytes it lands as well as by its count, and goes on in the next call', async () => {
    const { w, spec, scriptEnv } = world(50);
    const small = placedSweepServe(scriptEnv, { ...spec, script: { ...spec.script, sweep: { ...spec.script.sweep, chunkBytes: 1 } } }, async () => ({ ok: true, result: null, state: [], uses: [] }));
    const answer = outcomeOf(await small(sweepRequest(), { state: w.scopeState.state, connectionState: connectionStateOf(host().admin, conn, { tenantId: t }) }));
    expect(answer).toMatchObject({ landed: 3, more: false });
    expect(w.callsMade).toBe(3);
  });

  it('answers a pass whose sync row another writer moved as it was, and lands the changes again rather than lose them', async () => {
    const { w, serve } = world(5);
    // The swap of the `sync` row lost (the binding moved while the pass ran): the fingerprints stand, the cursor does not.
    w.dropSync = true;
    expect(outcomeOf(await serve())).toMatchObject({ landed: 3, outcome: { ok: true } });
    expect(w.scopeState.rows.has('sync')).toBe(false);
    w.dropSync = false;
    // The next pass reads no cursor but the fingerprints it holds, so nothing lands twice here.
    expect(outcomeOf(await serve())).toMatchObject({ landed: 0 });
    expect(w.landed).toHaveLength(3);
  });

  it('spends an event\'s attempts one a pass, as in process, however many calls the pass makes', async () => {
    const { w, serve } = world(2);
    w.feed = feedOf('a', 'b', 'c', 'd', 'e', 'f', 'g');
    w.refuse = (uid) => (uid === 'a' ? 'no room' : null);
    await serve();
    expect(w.tried['a']).toBe(1);
    expect(w.landed.map((l) => l.uid)).toEqual(['b', 'c', 'd', 'e', 'f', 'g']);
    await serve();
    expect(w.tried['a']).toBe(2);
    await serve();
    expect(w.tried['a']).toBe(3);
    expect(w.scopeState.rows.get('sync')).toMatchObject({ failing: [{ attempts: 3 }] });
    await serve();
    expect(w.tried['a']).toBe(3);
  });

  it('counts what a call tries, not only what lands, so an app refusing everything is not asked for the whole calendar in one call', async () => {
    const { w, serve } = world(5);
    const uids = Array.from({ length: 60 }, (_, i) => `e${String(i).padStart(2, '0')}`);
    w.feed = feedOf(...uids);
    w.refuse = () => 'no room';
    await serve();
    // At most the chunks a pass may make, each of the declared size.
    expect(w.callsMade).toBeLessThanOrEqual(10);
    expect(Object.keys(w.tried).length).toBeLessThanOrEqual(50);
    for (let pass = 0; pass < 3; pass++) await serve();
    // Later passes get to the events the first never reached, and none is tried past its attempts.
    expect(Object.keys(w.tried)).toHaveLength(60);
    expect(Math.max(...Object.values(w.tried))).toBe(3);
  });

  it('holds an event the landing door cannot carry as that event\'s own refusal, and lands the one after it', async () => {
    const { w, serve } = world(5);
    const event = (uid: string, extra: string[] = []) => ['BEGIN:VEVENT', `UID:${uid}@example.com`, 'DTSTART:20261201T090000Z', `SUMMARY:${uid}`, ...extra, 'END:VEVENT'];
    w.feed = ['BEGIN:VCALENDAR', 'VERSION:2.0', ...event('a'), ...event('b', [`DESCRIPTION:${'x'.repeat(300 * 1024)}`]), ...event('c'), 'END:VCALENDAR', ''].join('\r\n');
    const answer = outcomeOf(await serve());
    expect(answer).toMatchObject({ outcome: { ok: true } });
    expect(w.landed.map((l) => l.uid)).toEqual(['a', 'c']);
    expect(w.tried['b']).toBeUndefined();
    expect(w.scopeState.rows.get('sync')).toMatchObject({ failing: [{ attempts: 1, error: expect.stringContaining('larger than the landing door admits') }] });
  });

  it('does not read a feed that stamps each download as a feed that moved, so a pass goes on through its chunks', async () => {
    const { w, serve } = world(1);
    w.noEtag = true;
    const base = feedOf('a', 'b', 'c', 'd', 'e');
    // Every read of the calendar carries a new stamp, as an export generated on request does.
    Object.defineProperty(w, 'feed', { get: () => base.replace('X-WR-CALNAME', `DTSTAMP:2026120${(w.callsMade % 9) + 1}T000000Z\r\nX-WR-CALNAME`) });
    const answer = outcomeOf(await serve());
    expect(answer).toMatchObject({ landed: 5, more: false });
    expect(w.callsMade).toBe(5);
  });

  it('goes on past refused events, chunk after chunk, to the good ones behind them, and tries none past its attempts', async () => {
    const { w, serve } = world(2);
    const refused = ['r0', 'r1', 'r2', 'r3', 'r4'];
    w.feed = feedOf(...refused, 'g0', 'g1');
    w.refuse = (uid) => (uid.startsWith('r') ? 'no room' : null);
    await serve();
    expect(w.landed.map((l) => l.uid)).toEqual(['g0', 'g1']);
    for (let pass = 0; pass < 3; pass++) await serve();
    expect(Math.max(...Object.values(w.tried))).toBe(3);
  });

  it('follows a calendar that moved: the chunk again with the host admitted, no chunk spent, and the next chunks do not ask again', async () => {
    const { w, serve } = world(2);
    w.movedTo = 'cal.moved.example';
    const answer = outcomeOf(await serve());
    expect(answer).toMatchObject({ landed: 3, more: false, outcome: { ok: true, caughtUp: true } });
    // One call stopped at the move, then the two chunks of the calendar; only the first of them had to be told.
    expect(w.targets.map((hosts) => hosts.includes('cal.moved.example'))).toEqual([false, true, true]);
    expect(new Set(w.doors).size).toBe(3);
    expect(w.landed.map((l) => l.uid)).toEqual(['a', 'b', 'c']);
  });

  it('stops a moved calendar at a host the platform will not admit, with the ordinary failure and nothing landed', async () => {
    const { w, serve } = world(2);
    w.movedTo = 'intranet.local';
    const answer = await serve();
    expect(answer).toMatchObject({ ok: false, refused: false });
    expect(w.callsMade).toBe(1);
    expect(w.landed).toEqual([]);
    // A calendar that cannot be read from here leaves ONE failed use, with no host in it; a hop that is followed leaves none.
    expect(w.uses).toEqual([expect.objectContaining({ ok: false, status: 403, error: expect.not.stringContaining('local') })]);
    const followed = world(2);
    followed.w.movedTo = 'cal.moved.example';
    await followed.serve();
    expect((followed.w.uses as { ok: boolean }[]).filter((use) => !use.ok)).toEqual([]);
  });

  it('judges the carried state by its bytes: a state the contract would refuse stays in process, though it is fewer characters', async () => {
    const { w, serve } = world(5);
    // 150 000 characters, 300 000 bytes in UTF-8.
    w.scopeState.rows.set('seen:0', { ids: { x: 'é'.repeat(150_000) } });
    expect(await serve()).toMatchObject({ result: { served: 'here' } });
    expect(w.local).toBe(1);
    expect(w.callsMade).toBe(0);
  });

  it('writes one line when a later call of the pass fails, naming no text the provider sent', async () => {
    const { w, serve, scriptEnv } = world(1);
    const real = scriptEnv.CONNECTOR_CALLS!.callScript;
    scriptEnv.CONNECTOR_CALLS!.callScript = async (target, raw) => {
      if (w.callsMade >= 1) throw new Error('script answered HTTP 502: secret-looking provider text');
      return real!(target, raw);
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(outcomeOf(await serve())).toMatchObject({ landed: 1, more: true });
      const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('sweep-chunk'));
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]!)).toEqual({ connector: 'sweep-chunk', provider: 'ics', connectionId: conn, chunk: 1, outcome: 'failed', status: '502' });
    } finally {
      warn.mockRestore();
    }
  });

  it("never lands a sweep's door in another scope or for another connection", async () => {
    const { w, serve, scriptEnv } = world(5);
    let probed = false;
    const answers: ConnectorLandingAnswer[] = [];
    const callScript = scriptEnv.CONNECTOR_CALLS!.callScript!;
    scriptEnv.CONNECTOR_CALLS!.callScript = async (target, raw) => {
      const ask = connectorLandingDoorAsk.parse((target as { door: unknown }).door).id;
      const landing = { door: ask, record: scope, nonce: mintConnectorCallNonce(), kind: 'invoke', operation: OPERATION, input: { change: 'upsert' } };
      answers.push(
        await landThrough(w, verifiedFor(ask, { scopeId: otherScope }), landing),
        await landThrough(w, verifiedFor(ask, { connectionId: otherConn, tenantId: other }), landing),
        await landThrough(w, verifiedFor(ask), { ...landing, operation: 'calendar/other' }),
        await landThrough(w, verifiedFor(ask), { ...landing, scopeId: otherScope }),
      );
      probed = true;
      return callScript(target, raw);
    };
    await serve();
    expect(probed).toBe(true);
    expect(answers).toEqual([{ outcome: 'refused', reason: 'scope' }, { outcome: 'refused', reason: 'door' }, { outcome: 'refused', reason: 'operation' }, { outcome: 'refused', reason: 'scope' }]);
    // None of them reached the scope: only what the connector itself landed through its own door did.
    expect(w.landed.map((l) => l.uid)).toEqual(['a', 'b', 'c']);
    const closed = await landThrough(w, verifiedFor(w.doors[0]!), { door: w.doors[0], record: scope, nonce: mintConnectorCallNonce(), kind: 'invoke', operation: OPERATION, input: {} });
    expect(closed).toEqual({ outcome: 'refused', reason: 'closed' });
  });
});
