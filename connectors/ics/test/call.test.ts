import { connectionProbe } from '@substrat-run/contracts';
import { describe, expect, it } from 'vitest';
import { icsCallOptionsOf, probeIcsSecret, runIcsCall } from '../src/index.js';
import { ADDRESS, boundFetch, feedServer, fixture, scopeWorld } from './world.js';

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
const BINDING = { scopeId: '01JDV6QZ1H9F8X3K2M4N5P6R71', operation: 'calendar/land', permission: 'calendar:land', options: {}, declared: {}, boundAt: '2026-12-01T08:00:00Z' };

describe('probeIcsSecret', () => {
  it('names the calendar and counts its events, never the address', async () => {
    const server = feedServer(fixture('google.ics'));
    const probe = connectionProbe.parse(await probeIcsSecret({ url: ADDRESS }, { fetch: boundFetch(server.raw, { url: ADDRESS }) }));
    expect(probe).toMatchObject({ ok: true, accountRef: 'team@example.com', accountLabel: 'Team calendar', error: null });
    expect(probe.facts).toEqual(
      expect.arrayContaining([
        { label: 'Calendar', value: 'Team calendar' },
        { label: 'Service', value: 'Google Calendar' },
        { label: 'Events', value: '6, 1 repeating, 2 changed occurrences' },
        { label: 'Not read', value: '1 event(s) with no UID or no readable start' },
      ]),
    );
    expect(JSON.stringify(probe)).not.toContain(TOKEN);
  });

  it('refuses a reset address and an answer that is no calendar, and is inconclusive on a failing server', async () => {
    const server = feedServer(fixture('google.ics'));
    const probe = (url = ADDRESS) => probeIcsSecret({ url }, { fetch: boundFetch(server.raw, { url }) });
    expect(await probe(ADDRESS.replace(TOKEN, 'private-ffffffffffffffffffffffffffffffff'))).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/answered 404/) });
    server.set('<html>Sign in</html>');
    expect(await probe()).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/not with a whole calendar/) });
    server.answer(503);
    expect(await probe()).toMatchObject({ ok: false, refused: false, error: "the calendar's server answered 503" });
    expect(await probe('ftp://calendar.google.com/x')).toMatchObject({ ok: false, refused: true });
    // The egress of the script stopped a hop to another host: the calendar reads in process, so it is not a refusal.
    const egressRefused = (async () => ({ ok: false, status: 403, text: async () => '', json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0), body: null, headers: { get: (n: string) => (n.toLowerCase() === 'x-substrat-egress' ? 'refused' : null) } })) as never;
    expect(await probeIcsSecret({ url: ADDRESS }, { fetch: boundFetch(egressRefused, { url: ADDRESS }) })).toMatchObject({ ok: false, refused: false, error: expect.stringContaining('another host') });
  });
});

describe('runIcsCall', () => {
  it('serves a probe-candidate and a sweep over the call contract, landing through the binding', async () => {
    const server = feedServer(fixture('outlook.ics'));
    const fetch = boundFetch(server.raw, { url: ADDRESS });
    const candidate = await runIcsCall({ role: 'probe-candidate', provider: 'ics', secret: { url: ADDRESS } }, { fetch });
    expect(candidate).toMatchObject({ ok: true, result: { ok: true, accountRef: 'AAMkADg4YjQ1', accountLabel: 'Calendar' } });

    const w = scopeWorld(server.raw);
    const invoked: Array<[string, unknown]> = [];
    const swept = await runIcsCall(
      { role: 'sweep', provider: 'ics', connection: CONNECTION, binding: BINDING, state: [] },
      { fetch, state: w.ctx.state, scope: async () => ({ invoke: async (op, input) => void invoked.push([op, input]) }) },
    );
    expect(swept).toMatchObject({ ok: true, result: { landed: 2, more: false, outcome: { ok: true, upserts: 2 } } });
    expect(invoked.map(([op]) => op)).toEqual(['calendar/land', 'calendar/land']);
  });

  it('refuses a sweep with no scope door, another provider, or configuration it does not take', async () => {
    const fetch = feedServer('').raw;
    const sweep = { role: 'sweep', provider: 'ics', connection: CONNECTION, binding: BINDING, state: [] };
    await expect(runIcsCall(sweep, { fetch })).rejects.toThrow(/sweep is not served/);
    await expect(runIcsCall({ role: 'probe-candidate', provider: 'shopify', secret: { url: ADDRESS } }, { fetch })).rejects.toThrow(/serves ics/);
    await expect(runIcsCall({ role: 'probe-candidate', provider: 'ics', secret: { url: ADDRESS }, config: { host: 'x' } }, { fetch })).rejects.toThrow(/unknown iCal configuration/);
    // The one option a call configures is how many changes a pass lands, which a platform repeating a pass in chunks sets.
    expect(icsCallOptionsOf({ landingsPerPass: '50' })).toEqual({ landingsPerPass: 50 });
    expect(icsCallOptionsOf({ landingBytesPerPass: '262144' })).toEqual({ landingBytesPerPass: 262144 });
    expect(() => icsCallOptionsOf({ landingBytesPerPass: '0' })).toThrow(/landingBytesPerPass/);
    for (const bad of ['0', '501', '1.5', 'many']) expect(() => icsCallOptionsOf({ landingsPerPass: bad })).toThrow(/landingsPerPass/);
  });
});
