import { CONNECTOR_DESCRIBE_PATH, CONNECTOR_PROBE_PATH, connectionProbe, connectorCallResponse, connectorScriptDescription } from '@substrat-run/contracts';
import type { FetchLike } from '@substrat-run/kernel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ICS_SCRIPT_ROLES, serveIcsCall } from '../src/index.js';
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

afterEach(() => vi.restoreAllMocks());

/** Everything the door put out for a call: its answer and every console line. */
const leaks = (answer: unknown, warned: { mock: { calls: unknown[][] } }): string[] =>
  [JSON.stringify(answer), ...warned.mock.calls.map((c) => String(c[0]))].filter((out) => out.includes(TOKEN) || out.includes('/calendar/ical/'));

describe("the iCal connector's script door", () => {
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
    expect([...ICS_SCRIPT_ROLES]).toEqual(['probe', 'probe-candidate']);
    expect(CONNECTOR_DESCRIBE_PATH).toBe('/internal/connector-describe');
    const server = feedServer(fixture('google.ics'));
    const described = await serveIcsCall(CONNECTOR_DESCRIBE_PATH, 'GET', null, server.raw);
    expect(connectorScriptDescription.parse(described.body)).toEqual({ provider: 'ics', credentialBinding: true });
    // The sweep needs a scope door and the connection's state, which no call carries: it is refused by name.
    const sweep = await call({ role: 'sweep', provider: 'ics', connection: CONNECTION, binding: { scopeId: CONNECTION.id, operation: 'calendar/land', options: {} }, state: [] }, server.raw);
    expect(sweep).toMatchObject({ status: 400, body: { error: expect.stringContaining('sweep is not served by this connector script; it serves probe, probe-candidate') } });
    expect((await serveIcsCall('/internal/connector-call', 'POST', CANDIDATE, server.raw)).status).toBe(404);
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
    // Where the address is the role, a config key or a secret key: the 400 texts leave it out too.
    seen.push(await call({ ...CANDIDATE, role: ADDRESS }, server.raw));
    seen.push(await call({ ...CANDIDATE, config: { [ADDRESS]: 'x' } }, server.raw));
    seen.push(await call({ ...CANDIDATE, secret: { url: ADDRESS, [ADDRESS]: 'x' } }, server.raw));
    seen.push(await call({ ...CANDIDATE, provider: ADDRESS }, server.raw));
    // A reset address, and a server that fails with the address in its words.
    seen.push(await call({ ...CANDIDATE, secret: { url: ADDRESS.replace(TOKEN, 'private-ffffffffffffffffffffffffffffffff') } }, server.raw));
    server.fail(new Error(`getaddrinfo ENOTFOUND ${ADDRESS}`));
    seen.push(await call(CANDIDATE, server.raw), await call(PROBE, server.raw));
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
