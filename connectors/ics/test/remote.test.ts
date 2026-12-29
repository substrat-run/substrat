import { CONNECTOR_CALL_PATH, CONNECTOR_DESCRIBE_PATH, CONNECTOR_LANDING_INVOKE_URL, CONNECTOR_PROBE_PATH, connectionProbe, connectorCallResponse, connectorScriptDescription } from '@substrat-run/contracts';
import type { FetchLike } from '@substrat-run/kernel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ICS_SCRIPT_ROLES, ICS_SCRIPT_SWEEP, ICS_SYNC_STATE, serveIcsCall } from '../src/index.js';
import { ADDRESS, feedServer, fixture } from './world.js';

/**
 * The script's door over the one call contract (D-73): the two probes, nothing else, and the address
 * nowhere in what it answers or logs.
 */

const TOKEN = 'private-0f1e2d3c4b5a69788796a5b4c3d2e1f0';
const CONNECTION = {
  id: '01JDV6QZ1H9F8X3K2M4N5P6R7S',
  tenantId: '01JDV6QZ1H9F8X3K2M4N5P6R70',
  vertical: 'todo',
  provider: 'ics',
  externalAccountRef: null,
  expiresAt: null,
  secret: { url: ADDRESS },
};
const CANDIDATE = { role: 'probe-candidate', provider: 'ics', secret: { url: ADDRESS } };
const PROBE = { role: 'probe', provider: 'ics', connection: CONNECTION, state: [] };
const call = (body: unknown, fetch: FetchLike) => serveIcsCall(CONNECTOR_PROBE_PATH, 'POST', body, fetch);
const SWEEP = {
  role: 'sweep',
  provider: 'ics',
  connection: CONNECTION,
  binding: { scopeId: '01JDV6QZ1H9F8X3K2M4N5P6R71', operation: 'calendar/land', permission: 'calendar:land', options: {}, declared: {}, boundAt: '2026-12-01T00:00:00.000Z' },
  state: [],
};
const DOOR = { id: 'AAAAAAAAAAAAAAAAAAAAAA', envelope: 'envelope', signature: 'signature' };
/** The feed from `feed`, and the platform's landing door answering each landing as `landing` says. */
const sweepWorld = (feed: FetchLike, landing: (body: Record<string, unknown>) => Record<string, unknown> = () => ({ outcome: 'landed', result: null })) => {
  const landed: Record<string, unknown>[] = [];
  const fetch = (async (url: string, init?: { body?: string }) => {
    if (url !== CONNECTOR_LANDING_INVOKE_URL) return feed(url, init as never);
    const body = JSON.parse(init!.body!) as Record<string, unknown>;
    landed.push(body);
    return new Response(JSON.stringify(landing(body)), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as FetchLike;
  return { landed, sweep: (body: unknown = { ...SWEEP, door: DOOR }) => serveIcsCall(CONNECTOR_CALL_PATH, 'POST', body, fetch) };
};

afterEach(() => vi.restoreAllMocks());

/** Everything the door put out for a call: its answer and every console line. */
const leaks = (answer: unknown, warned: { mock: { calls: unknown[][] } }): string[] =>
  [JSON.stringify(answer), ...warned.mock.calls.map((c) => String(c[0]))].filter((out) => out.includes(TOKEN) || out.includes('/calendar/ical/'));

describe("the iCal connector's script door", () => {
  it("sweeps a scope through the door it is handed, answering what it landed as state writes and the feed's version, and landing nothing twice in a call", async () => {
    const server = feedServer(fixture('google.ics'));
    const w = sweepWorld(server.raw);
    const answer = await w.sweep();
    expect(answer.status).toBe(200);
    const response = connectorCallResponse.parse(answer.body);
    if (!response.ok) throw new Error('the sweep did not answer');
    const result = response.result as { landed: number; more: boolean; outcome: { ok: boolean; version?: string } };
    expect(result.landed).toBeGreaterThan(0);
    expect(w.landed).toHaveLength(result.landed);
    expect(w.landed.every((l) => l.door === DOOR.id && l.record === SWEEP.binding.scopeId && l.operation === 'calendar/land')).toBe(true);
    expect(result.outcome).toMatchObject({ ok: true, version: expect.stringMatching(/^etag:/) });
    // One set of writes: the sync row and the fingerprints of what landed, and the state a call carried is left alone.
    expect(response.state.map((r) => r.key)).toEqual(expect.arrayContaining(['sync', expect.stringMatching(/^seen:/)]));
    expect(response.uses).toEqual([expect.objectContaining({ ok: true, status: 200 })]);
  });

  it("holds the app's refusal of one event as that event's, and fails a pass only for what is not", async () => {
    const server = feedServer(fixture('google.ics'));
    const refusing = sweepWorld(server.raw, () => ({ outcome: 'failed', status: 400, message: 'no room', code: 'validation_failed' }));
    const refused = connectorCallResponse.parse((await refusing.sweep()).body);
    expect(refused).toMatchObject({ ok: true, result: { landed: 0, outcome: { ok: true } } });
    expect(JSON.stringify((refused as { state: unknown }).state)).toContain("the app's 'calendar/land' refused it (validation_failed)");
    const failing = sweepWorld(server.raw, () => ({ outcome: 'failed', status: 500, message: 'boom' }));
    const failed = connectorCallResponse.parse((await failing.sweep()).body);
    expect(failed).toMatchObject({ ok: true, result: { outcome: { ok: false } } });
    // A door that refuses is no scope's answer: the pass fails rather than counting the event as the app's.
    const closed = sweepWorld(server.raw, () => ({ outcome: 'refused', reason: 'closed' }));
    expect(connectorCallResponse.parse((await closed.sweep()).body)).toMatchObject({ ok: true, result: { outcome: { ok: false, error: expect.stringContaining('closed') } } });
  });

  it('serves both probes over the contract and records the feed read as a use', async () => {
    const server = feedServer(fixture('google.ics'));
    const candidate = await call(CANDIDATE, server.raw);
    const probe = await call(PROBE, server.raw);
    for (const answer of [candidate, probe]) {
      expect(answer.status).toBe(200);
      const response = connectorCallResponse.parse(answer.body);
      expect(response).toMatchObject({ ok: true, state: [], uses: [expect.objectContaining({ ok: true, status: 200 })] });
      expect(connectionProbe.parse((response as { result: unknown }).result)).toMatchObject({ ok: true, accountRef: 'team@example.com' });
    }
  });

  it('declares that it enforces the binding a probe carries, and serves no other role or path', async () => {
    expect([...ICS_SCRIPT_ROLES]).toEqual(['probe', 'probe-candidate', 'sweep']);
    expect([...ICS_SCRIPT_SWEEP.state.keys]).toEqual([ICS_SYNC_STATE]);
    expect(CONNECTOR_DESCRIBE_PATH).toBe('/internal/connector-describe');
    const server = feedServer(fixture('google.ics'));
    const described = await serveIcsCall(CONNECTOR_DESCRIBE_PATH, 'GET', null, server.raw);
    expect(connectorScriptDescription.parse(described.body)).toEqual({ provider: 'ics', credentialBinding: true, sweepDoor: true });
    // A sweep lands through the door the platform opened for it: without one, which is how a plane that
    // predates the door would send it, it is refused and nothing is fetched. Each role has its own path.
    expect(await serveIcsCall(CONNECTOR_CALL_PATH, 'POST', SWEEP, server.raw)).toMatchObject({ status: 400, body: { error: expect.stringContaining('carries the door the platform opened for it') } });
    expect((await serveIcsCall(CONNECTOR_PROBE_PATH, 'POST', { ...SWEEP, door: DOOR }, server.raw)).status).toBe(404);
    expect((await serveIcsCall(CONNECTOR_CALL_PATH, 'POST', CANDIDATE, server.raw)).status).toBe(404);
    expect((await serveIcsCall('/internal/elsewhere', 'POST', CANDIDATE, server.raw)).status).toBe(404);
    expect((await serveIcsCall(CONNECTOR_PROBE_PATH, 'GET', null, server.raw)).status).toBe(405);
    expect(server.calls).toEqual([]);
  });

  it('carries the address nowhere on a failure path: not in an answer, a use or a log line', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = feedServer(fixture('google.ics'));
    const seen: unknown[] = [];

    // A call the contract does not admit: named by where it failed, never by its values.
    seen.push(await call({ ...PROBE, connection: { ...CONNECTION, id: 7 } }, server.raw));
    seen.push(await call({ ...CANDIDATE, provider: 'shopify' }, server.raw));
    seen.push(await call({ role: 'sweep', provider: 'ics', connection: CONNECTION }, server.raw));
    seen.push(await serveIcsCall(CONNECTOR_CALL_PATH, 'POST', { ...SWEEP, connection: { ...CONNECTION, id: 7 }, door: DOOR }, server.raw));
    // Where the address is the role, a config key or a secret key: the 400 texts leave it out too.
    seen.push(await call({ ...CANDIDATE, role: ADDRESS }, server.raw));
    seen.push(await call({ ...CANDIDATE, config: { [ADDRESS]: 'x' } }, server.raw));
    seen.push(await call({ ...CANDIDATE, secret: { url: ADDRESS, [ADDRESS]: 'x' } }, server.raw));
    seen.push(await call({ ...CANDIDATE, provider: ADDRESS }, server.raw));
    // A reset address, and a server that fails with the address in its words.
    seen.push(await call({ ...CANDIDATE, secret: { url: ADDRESS.replace(TOKEN, 'private-ffffffffffffffffffffffffffffffff') } }, server.raw));
    server.fail(new Error(`getaddrinfo ENOTFOUND ${ADDRESS}`));
    seen.push(await call(CANDIDATE, server.raw), await call(PROBE, server.raw), await sweepWorld(server.raw).sweep());
    // A binding the call carries that does not admit the address's host: refused before anything is sent.
    server.fail(null);
    const before = server.calls.length;
    seen.push(await call({ ...PROBE, credentialBinding: { url: { hosts: ['elsewhere.example'], methods: ['GET'] } } }, server.raw));
    expect(server.calls.length).toBe(before);
    // A redirect to another host. The guard looks for the whole address, so the hop is not its to refuse.
    const redirecting: FetchLike = async (url) => ({
      ok: false,
      status: 302,
      text: async () => '',
      json: async () => ({}),
      arrayBuffer: async () => new ArrayBuffer(0),
      body: null,
      headers: { get: (name: string) => (name.toLowerCase() === 'location' ? `https://elsewhere.example${new URL(url).pathname}` : null) },
    });
    seen.push(await call(CANDIDATE, redirecting));

    expect(leaks(seen, warned)).toEqual([]);
    // The refusals did happen, and said which host, never which path.
    expect(warned.mock.calls.map((c) => JSON.parse(String(c[0])))).toEqual(
      expect.arrayContaining([expect.objectContaining({ connector: 'credential-binding', provider: 'ics', field: 'url', host: 'calendar.google.com', outcome: 'refused' })]),
    );
    expect(JSON.stringify(seen)).toContain('[the calendar address]');
  });
});
