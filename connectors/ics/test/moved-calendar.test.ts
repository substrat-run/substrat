import { CONNECTOR_CALL_PATH, CONNECTOR_PROBE_PATH, connectorCallResponse } from '@substrat-run/contracts';
import type { FetchLike } from '@substrat-run/kernel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serveIcsCall } from '../src/index.js';
import { ADDRESS, fixture } from './world.js';

/**
 * A calendar that moved to another host (D-81 follow-on): the script is never handed a URL and decides nothing. When its
 * egress (or the credential's binding) stops a hop, it answers that hop's HOST, no use of the connection, and the
 * platform calls again with the host admitted. Synthetic addresses.
 */
const TOKEN = 'private-0f1e2d3c4b5a69788796a5b4c3d2e1f0';
const FEED_HOST = 'calendar.google.com';
const MOVED_HOST = 'cal.moved.example';
const CANDIDATE = { role: 'probe-candidate', provider: 'ics', secret: { url: ADDRESS } };
const CONNECTION = { id: '01JDV6QZ1H9F8X3K2M4N5P6R7S', tenantId: '01JDV6QZ1H9F8X3K2M4N5P6R70', vertical: 'todo', provider: 'ics', externalAccountRef: null, expiresAt: null, secret: { url: ADDRESS } };
const SWEEP = {
  role: 'sweep',
  provider: 'ics',
  connection: CONNECTION,
  binding: { scopeId: '01JDV6QZ1H9F8X3K2M4N5P6R71', operation: 'calendar/land', permission: 'calendar:land', options: {}, declared: {}, boundAt: '2026-12-01T00:00:00.000Z' },
  state: [],
  door: { id: 'AAAAAAAAAAAAAAAAAAAAAA', envelope: 'envelope', signature: 'signature' },
};
const binding = (...hosts: string[]) => ({ url: { hosts: [FEED_HOST, ...hosts], methods: ['GET'] } });

/**
 * The calendar's own host answers a redirect to `location`; the egress admits `admitted` hosts and answers every other
 * with its refusal; an admitted host serves the feed. `seen` is what was asked of the network, in order.
 */
function world(location: string, admitted: string[] = []) {
  const seen: string[] = [];
  const fetch = (async (url: string) => {
    seen.push(new URL(url).hostname);
    const host = new URL(url).hostname;
    if (host === FEED_HOST) return new Response(null, { status: 302, headers: { location } });
    if (!admitted.includes(host)) return new Response('', { status: 403, headers: { 'x-substrat-egress': 'refused' } });
    return new Response(fixture('google.ics'), { status: 200 });
  }) as unknown as FetchLike;
  return { seen, probe: (body: unknown) => serveIcsCall(CONNECTOR_PROBE_PATH, 'POST', body, fetch), sweep: (body: unknown) => serveIcsCall(CONNECTOR_CALL_PATH, 'POST', body, fetch) };
}

const warned = () => vi.spyOn(console, 'warn').mockImplementation(() => {});
const out = (answer: unknown, spy: { mock: { calls: unknown[][] } }): string => [JSON.stringify(answer), ...spy.mock.calls.map((c) => String(c[0]))].join('\n');
afterEach(() => vi.restoreAllMocks());

describe('a calendar that moved to another host', () => {
  it("answers the host its egress stopped, and no use of the connection, so the platform can judge it and call again", async () => {
    const spy = warned();
    const w = world(`https://${MOVED_HOST}/export/feed.ics`);
    const answer = await w.probe({ ...CANDIDATE, credentialBinding: binding() });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ ok: false, refused: false, status: 403, hop: { host: MOVED_HOST }, uses: [] });
    expect(connectorCallResponse.safeParse(answer.body).success).toBe(true);
    expect(out(answer, spy)).not.toContain(TOKEN);
    expect(w.seen).toEqual([FEED_HOST, MOVED_HOST]);
  });

  it('answers only the host of a Location that carries a token, never what follows the host', async () => {
    const spy = warned();
    const w = world(`https://${MOVED_HOST}/ical/${TOKEN}/basic.ics?key=${TOKEN}`);
    const answer = await w.probe({ ...CANDIDATE, credentialBinding: binding() });
    expect(answer.body).toMatchObject({ ok: false, hop: { host: MOVED_HOST }, uses: [] });
    expect(w.seen).toEqual([FEED_HOST, MOVED_HOST]);
    expect(out(answer, spy)).not.toContain(TOKEN);
    expect(out(answer, spy)).not.toContain('/ical/');
  });

  it('follows no hop that carries the whole address to another host, as in process: the binding refuses it and no host is asked for', async () => {
    const spy = warned();
    const w = world(`https://${MOVED_HOST}/go?u=${encodeURIComponent(ADDRESS)}`);
    const answer = await w.probe({ ...CANDIDATE, credentialBinding: binding() });
    expect(answer.body).not.toHaveProperty('hop');
    expect(w.seen).toEqual([FEED_HOST]);
    expect(out(answer, spy)).not.toContain(TOKEN);
  });

  it('never sends a request on in plain text, whatever host is admitted and whatever the Location carries', async () => {
    for (const location of [`http://${MOVED_HOST}/go?u=${encodeURIComponent(ADDRESS)}`, `http://${MOVED_HOST}/ical/${TOKEN}/basic.ics`]) {
      const w = world(location, [MOVED_HOST]);
      const answer = await w.probe({ ...CANDIDATE, credentialBinding: binding(MOVED_HOST) });
      expect(answer.body).not.toHaveProperty('hop');
      expect(w.seen).toEqual([FEED_HOST]);
    }
  });

  it('reads the calendar once the platform has admitted the host in the egress and in the binding together', async () => {
    const w = world(`https://${MOVED_HOST}/export/feed.ics`, [MOVED_HOST]);
    const answer = await w.probe({ ...CANDIDATE, credentialBinding: binding(MOVED_HOST) });
    expect(answer.body).toMatchObject({ ok: true, result: { ok: true } });
    expect(answer.body).not.toHaveProperty('hop');
  });

  it('asks for nothing when the address answers itself, and says nothing of hosts for a hop to a plain-text address', async () => {
    const plain = world(`http://${MOVED_HOST}/x.ics`);
    const answer = await plain.probe({ ...CANDIDATE, credentialBinding: binding() });
    expect(answer.body).not.toHaveProperty('hop');
    const same = world(`https://${FEED_HOST}/other.ics`);
    expect((await same.probe({ ...CANDIDATE, credentialBinding: binding() })).body).not.toHaveProperty('hop');
  });

  it('serves a sweep the same way: the host, no use, no landing and no state written', async () => {
    const spy = warned();
    const w = world(`https://${MOVED_HOST}/export/feed.ics`);
    const answer = await w.sweep({ ...SWEEP, credentialBinding: binding() });
    expect(answer.body).toMatchObject({ ok: false, refused: false, hop: { host: MOVED_HOST }, uses: [] });
    expect(answer.body).not.toHaveProperty('state');
    expect(out(answer, spy)).not.toContain(TOKEN);
  });
});
