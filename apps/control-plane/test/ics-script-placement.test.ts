import { env } from 'cloudflare:test';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { connectionId, platformActorId, tenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { warmControlPlane } from './do-warmup.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { ConnectorCallTransportResult } from '@substrat-run/contracts';
import { ICS_SCRIPT_ROLES } from '@substrat-run/connector-ics';
import { connectionInspectorsFor, icsScriptSpec, type ConnectorEnv } from '../src/connectors.js';
import { hasScriptFor, runsAsScript, type ConnectorScriptRole } from '../src/connector-scripts.js';

/**
 * The iCal connector's script placement (D-73): the registration declares the roles its own script
 * serves, from the connector's export, and `REMOTE_CONNECTORS` only selects them. With nothing named, which
 * is every environment, every probe is served in this process as before. A synthetic address.
 */
const TOKEN = 'private-0f1e2d3c4b5a69788796a5b4c3d2e1f0';
const ADDRESS = `https://calendar.google.com/calendar/ical/team%40example.com/${TOKEN}/basic.ics`;
const FEED = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Team calendar', 'BEGIN:VEVENT', 'UID:a@example.com', 'DTSTART:20261201T090000Z', 'SUMMARY:x', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
const PROBE = { ok: true, refused: false, accountRef: 'team@example.com', accountLabel: 'Team calendar', facts: [], error: null };
const DECLARED = async (): Promise<ConnectorCallTransportResult> => ({ status: 200, body: { provider: 'ics', credentialBinding: true } });

let egress: MockInstance<typeof fetch>;
beforeAll(() => {
  egress = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(FEED, { status: 200 }));
});
beforeEach(() => egress.mockClear());
afterAll(() => egress.mockRestore());

function inspector(over: Partial<ConnectorEnv>, describe?: () => Promise<ConnectorCallTransportResult>, answer?: (target: { hosts: string[] }, request: Record<string, unknown>) => unknown) {
  const scripted: { target: { script: string; hosts: string[] }; request: Record<string, unknown> }[] = [];
  const calls = {
    callScript: async (target: unknown, request: unknown) => {
      scripted.push({ target: target as never, request: request as never });
      return { status: 200, body: answer?.(target as never, request as never) ?? { ok: true, result: PROBE, state: [], uses: [] } } satisfies ConnectorCallTransportResult;
    },
    ...(describe ? { describeScript: async () => describe() } : {}),
  };
  const inspectors = connectionInspectorsFor({ ...(env as unknown as ConnectorEnv), CONNECTOR_CALLS: calls, ...over });
  return { probes: inspectors['ics']!, scripted };
}

describe("the iCal connector's placement (D-73)", () => {
  it("declares the roles its own script serves, read from the connector's export, and places no other", () => {
    const spec = icsScriptSpec({ ...(env as unknown as ConnectorEnv), REMOTE_CONNECTORS: 'ics' });
    expect(spec.script?.roles).toEqual([...ICS_SCRIPT_ROLES]);
    const placed = (['probe', 'probe-candidate', 'sweep-connection', 'send', 'reconcile', 'dispatch'] as ConnectorScriptRole[]).filter((r) => runsAsScript({ REMOTE_CONNECTORS: 'ics' }, spec, r));
    expect(placed).toEqual(['probe', 'probe-candidate']);
    expect(hasScriptFor(spec, 'sweep-connection')).toBe(false);
    expect(runsAsScript({}, spec, 'probe')).toBe(false);
  });

  it('serves a probe here, calling no script, with nothing named, and with the script asked but not declaring the binding', async () => {
    for (const w of [inspector({}), inspector({ REMOTE_CONNECTORS: 'ics' }), inspector({ REMOTE_CONNECTORS: 'ics' }, async () => ({ status: 404, body: null }))]) {
      expect(await w.probes.probeCandidate!({ url: ADDRESS })).toMatchObject({ ok: true, accountRef: 'team@example.com' });
      expect(w.scripted).toEqual([]);
    }
    expect(egress).toHaveBeenCalledTimes(3);
  });

  it("places a candidate's probe on the script when named and declared, carrying the address's host and its binding, never its path", async () => {
    const w = inspector({ REMOTE_CONNECTORS: 'ics' }, DECLARED);
    expect(await w.probes.probeCandidate!({ url: ADDRESS })).toEqual(PROBE);
    expect(egress).not.toHaveBeenCalled();
    expect(w.scripted).toHaveLength(1);
    const [call] = w.scripted;
    expect(call!.target).toMatchObject({ script: 'substrat-connector-ics', hosts: ['calendar.google.com'] });
    expect(call!.request).toMatchObject({ role: 'probe-candidate', provider: 'ics', credentialBinding: { url: { hosts: ['calendar.google.com'], methods: ['GET'] } } });
    // The binding is shown and logged, so it names no path; the address rides only in the secret.
    expect(JSON.stringify(call!.request.credentialBinding)).not.toContain(TOKEN);
  });

  it("places a stored connection's probe on the script for that connection's tenant, and records the script's use on that connection", async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      secretBox: webCryptoSecretBox('sb1', Uint8Array.from(atob(env.SECRET_BOX_KEY!), (ch) => ch.charCodeAt(0))),
    });
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const id = connectionId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    await host.admin.createConnection(staff, { id, tenantId: t, vertical: 'acme-crm', provider: 'ics', label: 'Calendar', secret: { url: ADDRESS }, externalAccountRef: 'team@example.com' });
    const recorded = vi.spyOn(host.admin, 'recordConnectionUse');
    const calls: { target: { tenantId: string | null; script: string }; request: { role: string; connection?: { id: string } } }[] = [];
    const use = { ok: true, durationMs: 5, status: 200 };
    const inspectors = connectionInspectorsFor({
      ...(env as unknown as ConnectorEnv),
      REMOTE_CONNECTORS: 'ics',
      CONNECTOR_CALLS: {
        callScript: async (target: unknown, request: unknown) => (calls.push({ target, request } as never), { status: 200, body: { ok: true, result: PROBE, state: [], uses: [use] } }),
        describeScript: DECLARED,
      },
    });
    const probe = await inspectors['ics']!.probe!(host, { id, tenantId: t, vertical: 'acme-crm', externalAccountRef: 'team@example.com', ownerScopeId: null } as never);
    expect(probe).toEqual(PROBE);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.target).toMatchObject({ tenantId: t, script: 'substrat-connector-ics' });
    expect(calls[0]!.request).toMatchObject({ role: 'probe', connection: { id } });
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(recorded.mock.calls[0]![0]).toBe(id);
    expect(recorded.mock.calls[0]![1]).toMatchObject(use);
    expect(egress).not.toHaveBeenCalled();
  });

  describe('a calendar that moved to another host', () => {
    const MOVED = 'cal.moved.example';
    it("records ONE failed use, with no host in it, for a stored connection's probe that is stopped; a followed hop records none", async () => {
      await warmControlPlane(env.CONTROL_PLANE);
      const host = new CloudflareScopeHost({
        scope: env.SCOPE,
        controlPlane: env.CONTROL_PLANE,
        secretBox: webCryptoSecretBox('sb1', Uint8Array.from(atob(env.SECRET_BOX_KEY!), (ch) => ch.charCodeAt(0))),
      });
      const staff = platformActorId.parse(ulid());
      const t = tenantId.parse(ulid());
      const id = connectionId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
      await host.admin.createConnection(staff, { id, tenantId: t, vertical: 'acme-crm', provider: 'ics', label: 'Calendar', secret: { url: ADDRESS }, externalAccountRef: 'team@example.com' });
      const recorded = vi.spyOn(host.admin, 'recordConnectionUse');
      const probeWith = async (answer: (target: { hosts: string[] }) => unknown) => {
        const inspectors = connectionInspectorsFor({
          ...(env as unknown as ConnectorEnv),
          REMOTE_CONNECTORS: 'ics',
          CONNECTOR_CALLS: { callScript: async (target: unknown) => ({ status: 200, body: answer(target as never) ?? { ok: true, result: PROBE, state: [], uses: [] } }), describeScript: DECLARED },
        });
        await inspectors['ics']!.probe!(host, { id, tenantId: t, vertical: 'acme-crm', externalAccountRef: 'team@example.com', ownerScopeId: null } as never);
      };
      const hop = (h: string) => ({ ok: false, refused: false, error: 'moved', status: 403, hop: { host: h }, uses: [] });
      await probeWith(() => hop('intranet.local'));
      expect(recorded).toHaveBeenCalledTimes(1);
      expect(recorded.mock.calls[0]![1]).toMatchObject({ ok: false, status: 403 });
      expect(JSON.stringify(recorded.mock.calls[0]![1])).not.toContain('intranet');
      recorded.mockClear();
      await probeWith((target) => (target.hosts.includes(MOVED) ? undefined : hop(MOVED)));
      expect(recorded).not.toHaveBeenCalled();
    });

    const hop = (host: string) => ({ ok: false, refused: false, error: 'the calendar sent the request on to another host, which is not reached from here; the address itself is not refused', status: 403, hop: { host }, uses: [] });
    /** The script answers a hop for every host its egress does not admit, and the probe once it does. */
    const movedTo = (...hosts: string[]) => (target: { hosts: string[] }) => {
      const next = hosts.find((h) => !target.hosts.includes(h));
      return next === undefined ? undefined : hop(next);
    };

    it("calls again from the pasted address with the host admitted in the egress and in the binding together", async () => {
      const w = inspector({ REMOTE_CONNECTORS: 'ics' }, DECLARED, movedTo(MOVED));
      expect(await w.probes.probeCandidate!({ url: ADDRESS })).toEqual(PROBE);
      expect(w.scripted.map((c) => c.target.hosts)).toEqual([['calendar.google.com'], ['calendar.google.com', MOVED]]);
      const [first, second] = w.scripted.map((c) => c.request as { secret: { url: string }; credentialBinding: { url: { hosts: string[] } } });
      expect(first!.credentialBinding.url.hosts).toEqual(['calendar.google.com']);
      expect(second!.credentialBinding.url.hosts).toEqual(['calendar.google.com', MOVED]);
      expect(second!.secret.url).toBe(ADDRESS);
    });

    it('admits a host once, at most three of them, and then answers the ordinary failure with no host list in it', async () => {
      const w = inspector({ REMOTE_CONNECTORS: 'ics' }, DECLARED, movedTo('a.moved.example', 'b.moved.example', 'c.moved.example', 'd.moved.example'));
      const probe = await w.probes.probeCandidate!({ url: ADDRESS });
      expect(w.scripted).toHaveLength(4);
      expect(probe).toMatchObject({ ok: false, refused: false });
      expect(JSON.stringify(probe)).not.toContain('moved.example');
      // A script that names a host again after it was admitted does not loop.
      const again = inspector({ REMOTE_CONNECTORS: 'ics' }, DECLARED, () => hop(MOVED));
      await again.probes.probeCandidate!({ url: ADDRESS });
      expect(again.scripted).toHaveLength(2);
    });

    it("never admits an address the pasted one would not be, or the platform's own domain", async () => {
      // A trailing dot and capitals are other spellings than the one the egress compares, so they are refused as written.
      for (const host of ['192.168.0.1', 'intranet.local', 'localhost', 'x', 'calendar.google.com', 'app.substrat.run', 'app.substrat.run.', 'Cal.Moved.Example', 'cal.moved.example.']) {
        const w = inspector({ REMOTE_CONNECTORS: 'ics', PLATFORM_BASE_DOMAINS: 'substrat.run' } as never, DECLARED, () => hop(host));
        expect(await w.probes.probeCandidate!({ url: ADDRESS })).toMatchObject({ ok: false });
        expect(w.scripted, host).toHaveLength(1);
      }
    });
  });
});
