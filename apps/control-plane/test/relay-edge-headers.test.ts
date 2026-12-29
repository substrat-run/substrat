import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { CONNECTOR_WEBHOOK_ROUTE, withoutEdgeHeaders } from '@substrat-run/contracts';
import worker, { RelayGateway } from '../src/worker.js';
import { relayGatewayRequest, webhookSourceKey } from '../src/relay-caller.js';

/**
 * A relayed webhook call is counted by its tenant, and a public one by the address the edge gave it. These go through
 * `RelayGateway`, the entrypoint a pushed app's call reaches, with an address header on the request.
 */
const TENANT_A = '01JZ0000000000000000000A01';
const TENANT_B = '01JZ0000000000000000000B01';
const SCOPE = '01JZ0000000000000000000C01';
const route = CONNECTOR_WEBHOOK_ROUTE.replace(':connectionId', '01JZ00000000000000000000FF');
const caller = (tenantId: string) => JSON.stringify({ vertical: 'todo', tenantId, scopeId: SCOPE });
const webhookEnv = () => ({ ...env, CONNECTOR_WEBHOOKS: 'on' }) as never;
const post = (headers: Record<string, string>) => new Request(`https://cp.test${route}`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json', ...headers } });

const viaGateway = async (tenant: string, headers: Record<string, string> = {}) => {
  const ctx = createExecutionContext();
  const res = await new RelayGateway(ctx, webhookEnv()).fetch(post({ 'x-substrat-relay-caller': caller(tenant), ...headers }));
  await waitOnExecutionContext(ctx);
  return res.status;
};
const publicCall = async (headers: Record<string, string>) => {
  const ctx = createExecutionContext();
  const res = await worker.fetch(post(headers), webhookEnv(), ctx);
  await waitOnExecutionContext(ctx);
  return res.status;
};

describe('the key a webhook call is counted under', () => {
  it("serves a relayed request with the edge's headers off and the caller's own kept", () => {
    const served = relayGatewayRequest(post({
      'x-substrat-relay-caller': caller(TENANT_A), 'cf-connecting-ip': '203.0.113.9', 'CF-Ray': 'abc', 'cf-ipcountry': 'SE', 'cf-visitor': '{}', 'cf-connecting-ipv6': '::1',
      'x-forwarded-for': '1.2.3.4', 'x-forwarded-proto': 'https', 'x-real-ip': '1.2.3.4', 'true-client-ip': '1.2.3.4', forwarded: 'for=1.2.3.4', 'cf-aig-metadata': '{"vertical":"v"}', authorization: 'Bearer x',
    })) as Request;
    for (const name of ['cf-connecting-ip', 'cf-ray', 'cf-ipcountry', 'cf-visitor', 'cf-connecting-ipv6', 'x-forwarded-for', 'x-forwarded-proto', 'x-real-ip', 'true-client-ip', 'forwarded', 'x-substrat-relay-caller']) {
      expect(served.headers.has(name), name).toBe(false);
    }
    expect(served.headers.get('cf-aig-metadata')).toBe('{"vertical":"v"}'); // a label, read as one
    expect(served.headers.get('authorization')).toBe('Bearer x');
    const h = new Headers({ 'cf-whatever': '1', 'x-other': '2' });
    withoutEdgeHeaders(h);
    expect([...h.keys()]).toEqual(['x-other']);
  });

  it('counts a proven call under its tenant and a public one under the edge\'s address', () => {
    const served = relayGatewayRequest(post({ 'x-substrat-relay-caller': caller(TENANT_A), 'cf-connecting-ip': 'chosen' })) as Request;
    expect(webhookSourceKey(served)).toBe(`tenant:${TENANT_A}`);
    expect(webhookSourceKey(post({ 'cf-connecting-ip': '203.0.113.9' }))).toBe('ip:203.0.113.9');
    const of = (ip: string) => webhookSourceKey(post({ 'cf-connecting-ip': ip }));
    expect(of('2001:db8:1:2:aaaa::1')).toBe(of('2001:DB8:1:2:0:0:0:2')); // one /64, however it is written
    expect(of('2001:db8:1:2::1')).not.toBe(of('2001:db8:1:3::1'));
    expect(of('::ffff:203.0.113.9')).toBe(of('203.0.113.9'));
    expect(webhookSourceKey(post({}))).toBe('ip:unknown');
    expect(webhookSourceKey(post({ 'cf-connecting-ip': 'tenant:' + TENANT_A }))).not.toBe(`tenant:${TENANT_A}`); // the two kinds of key never meet
  });

  it('through the gateway: a relayed webhook is counted by its tenant, apart from every other tenant', async () => {
    // Tenant A names a different "address" on every call: it is still one source, and it runs out of its own minute.
    let refusedAt = -1;
    for (let i = 0; i < 125; i++) {
      if ((await viaGateway(TENANT_A, { 'cf-connecting-ip': `198.51.100.${i % 250}` })) === 429) { refusedAt = i; break; }
    }
    expect(refusedAt).toBe(120);
    // Naming tenant B's own proven key or an address another call used changes nothing for A; B is untouched by A's calls.
    expect(await viaGateway(TENANT_A, { 'cf-connecting-ip': 'unknown' })).toBe(429);
    expect(await viaGateway(TENANT_B, { 'cf-connecting-ip': '198.51.100.1' })).not.toBe(429);
    // And a call that names an address as A's tenant cannot be spent against that address's public count.
    expect(await publicCall({ 'cf-connecting-ip': '198.51.100.1' })).not.toBe(429);
  }, 60_000);

  it('off the gateway, the edge\'s address is the key', async () => {
    let refusedAt = -1;
    for (let i = 0; i < 125; i++) {
      if ((await publicCall({ 'cf-connecting-ip': '203.0.113.77' })) === 429) { refusedAt = i; break; }
    }
    expect(refusedAt).toBe(120);
    expect(await publicCall({ 'cf-connecting-ip': '203.0.113.78' })).not.toBe(429);
  }, 60_000);
});
