import { describe, expect, it } from 'vitest';
import { CONNECTOR_SEND_NONCE_CONSUME_URL, mintConnectorCallNonce } from '@substrat-run/contracts';
import worker, { type Env } from '../src/worker.js';

/**
 * A connector script's line to the platform (connector-scripts.md §5.2): what it hands the control plane
 * as the caller, and which dispatches it answers at all.
 */

const TENANT = '01JTESTATTACHTENANT000000A';
const CONNECTION = '01JTESTC0NNECTI0N00000000A';
const ask = { nonce: mintConnectorCallNonce(), digest: 'a'.repeat(64), role: 'send' };

function line(
  policy: Partial<NonNullable<Env['OUTBOUND_POLICY']>> | null,
  consume: NonNullable<Env['CONNECTOR_NONCES']>['consume'] | null = async () => ({ ok: true }),
  url = CONNECTOR_SEND_NONCE_CONSUME_URL,
): Promise<Response> {
  const env: Env = {
    ROUTER: { fetch: async () => new Response('routed') } as unknown as Fetcher,
    PLATFORM_BASE_DOMAINS: 'substrat.run',
    ...(policy ? { OUTBOUND_POLICY: { slug: 'substrat-connector-microsoft365', tenant: TENANT, hosts: ['graph.microsoft.com'], scope: '', connection: CONNECTION, ...policy } } : {}),
    ...(consume ? { CONNECTOR_NONCES: { consume } } : {}),
  };
  return worker.fetch(new Request(url, { method: 'POST', body: JSON.stringify(ask) }), env);
}

describe("a connector script's line to the platform (§5.2)", () => {
  it('hands the control plane the dispatch policy as the caller, and the script only its ask', async () => {
    const seen: unknown[] = [];
    const res = await line({}, async (caller, body) => {
      seen.push(caller, body);
      return { ok: true };
    });
    expect(await res.json()).toEqual({ ok: true });
    expect(seen).toEqual([{ script: 'substrat-connector-microsoft365', tenantId: TENANT, connectionId: CONNECTION }, ask]);
  });

  it.each([
    ["a vertical's dispatch", { slug: 'docs' }],
    ['a dispatch for no connection (a probe-candidate)', { connection: undefined }],
    ['a dispatch for no tenant', { tenant: '' }],
  ])('refuses %s as no caller, without asking the platform', async (_, policy) => {
    let asked = false;
    const res = await line(policy, async () => {
      asked = true;
      return { ok: true };
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, reason: 'caller' });
    expect(asked).toBe(false);
  });

  it('refuses another path, and answers unavailable while the platform door is not bound or fails', async () => {
    expect(await (await line({}, async () => ({ ok: true }), 'https://connector.substrat.internal/other')).json()).toEqual({ ok: false, reason: 'unknown' });
    expect(await (await line({}, null)).json()).toEqual({ ok: false, reason: 'unavailable' });
    const failing = await line({}, async () => {
      throw new Error('down');
    });
    expect(failing.status).toBe(503);
    expect(await failing.json()).toEqual({ ok: false, reason: 'unavailable' });
  });
});
