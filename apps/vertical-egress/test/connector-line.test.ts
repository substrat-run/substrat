import { describe, expect, it } from 'vitest';
import {
  CONNECTOR_LANDING_HEADER,
  CONNECTOR_LANDING_INVOKE_MAX_BYTES,
  CONNECTOR_LANDING_INVOKE_URL,
  CONNECTOR_LANDING_UPLOAD_URL,
  CONNECTOR_SEND_NONCE_CONSUME_URL,
  mintConnectorCallNonce,
} from '@substrat-run/contracts';
import { WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER } from '@substrat-run/contracts/wire-signing';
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

describe("a reconcile's landings on the line (§5.1)", () => {
  const SCRIVE = { slug: 'substrat-connector-scrive', tenant: TENANT, hosts: ['api.scrive.example'], scope: '', connection: CONNECTION };
  const token = { [WIRE_ENVELOPE_HEADER]: 'env', [WIRE_SIGNATURE_HEADER]: 'sig' };
  const landing = { door: mintConnectorCallNonce(), record: 'inst-1', nonce: mintConnectorCallNonce(), kind: 'invoke', operation: 'protocol/record-signature' };

  function landingLine(policy: Partial<NonNullable<Env['OUTBOUND_POLICY']>>, request: Request, land?: NonNullable<Env['CONNECTOR_LANDINGS']>['land']) {
    const env: Env = {
      ROUTER: { fetch: async () => new Response('routed') } as unknown as Fetcher,
      PLATFORM_BASE_DOMAINS: 'substrat.run',
      OUTBOUND_POLICY: { ...SCRIVE, ...policy },
      ...(land ? { CONNECTOR_LANDINGS: { land } } : {}),
    };
    return worker.fetch(request, env);
  }

  it('hands the router the dispatch policy as the caller, the token from its headers, and an upload its bytes', async () => {
    const seen: unknown[][] = [];
    const land = async (...args: unknown[]) => (seen.push(args), { outcome: 'landed', result: { id: 'att-1' } });
    const invoked = await landingLine({}, new Request(CONNECTOR_LANDING_INVOKE_URL, { method: 'POST', headers: token, body: JSON.stringify(landing) }), land);
    expect(await invoked.json()).toEqual({ outcome: 'landed', result: { id: 'att-1' } });
    const upload = { ...landing, kind: 'upload', length: 3 };
    await landingLine({}, new Request(CONNECTOR_LANDING_UPLOAD_URL, { method: 'POST', headers: { ...token, [CONNECTOR_LANDING_HEADER]: JSON.stringify(upload), 'content-length': '3' }, body: 'pdf' }), land);
    const caller = { script: 'substrat-connector-scrive', tenantId: TENANT, connectionId: CONNECTION };
    expect(seen[0]).toEqual([caller, { envelope: 'env', signature: 'sig' }, landing, undefined]);
    expect(seen[1]!.slice(0, 3)).toEqual([caller, { envelope: 'env', signature: 'sig' }, upload]);
    expect(new TextDecoder().decode(seen[1]![3] as Uint8Array)).toBe('pdf');
  });

  it('refuses a dispatch for no connection, and an upload over the buffered limit, without asking the router', async () => {
    let asked = false;
    const land = async () => ((asked = true), { outcome: 'landed', result: null });
    const noConnection = await landingLine({ connection: undefined }, new Request(CONNECTOR_LANDING_INVOKE_URL, { method: 'POST', headers: token, body: JSON.stringify(landing) }), land);
    expect(noConnection.status).toBe(403);
    const tooLarge = await landingLine({}, new Request(CONNECTOR_LANDING_UPLOAD_URL, { method: 'POST', headers: { ...token, [CONNECTOR_LANDING_HEADER]: '{}', 'content-length': String(64 * 1024 * 1024) }, body: 'x' }), land);
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.json()).toEqual({ outcome: 'refused', reason: 'door' });
    expect(asked).toBe(false);
  });

  it('stops reading an upload with no declared length as soon as it passes the buffered limit, without asking the router', async () => {
    let asked = false;
    let pulled = 0;
    const MiB = new Uint8Array(1024 * 1024);
    // A body that never ends and declares no length: only counting while reading bounds it.
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(MiB);
      },
    });
    const request = new Request(CONNECTOR_LANDING_UPLOAD_URL, {
      method: 'POST',
      headers: { ...token, [CONNECTOR_LANDING_HEADER]: JSON.stringify({ ...landing, kind: 'upload', length: 1 }) },
      body: endless,
      duplex: 'half',
    } as RequestInit);
    expect(request.headers.get('content-length')).toBeNull();
    const res = await landingLine({}, request, async () => ((asked = true), { outcome: 'landed', result: null }));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ outcome: 'refused', reason: 'door' });
    expect(asked).toBe(false);
    // 16 MiB is the limit: one chunk past it is read, and no more beyond what the stream had queued.
    expect(pulled).toBeLessThanOrEqual(19);
  });

  it('bounds an invoke body as an upload is: a declared length past the limit, or a read past it, without asking the router', async () => {
    let asked = false;
    const land = async () => ((asked = true), { outcome: 'landed', result: null });
    const declared = await landingLine({}, new Request(CONNECTOR_LANDING_INVOKE_URL, { method: 'POST', headers: { ...token, 'content-length': String(CONNECTOR_LANDING_INVOKE_MAX_BYTES + 1) }, body: '{}' }), land);
    expect(declared.status).toBe(413);
    let pulled = 0;
    const KiB64 = new Uint8Array(64 * 1024).fill(0x20);
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(KiB64);
      },
    });
    const undeclared = await landingLine({}, new Request(CONNECTOR_LANDING_INVOKE_URL, { method: 'POST', headers: token, body: endless, duplex: 'half' } as RequestInit), land);
    expect(undeclared.status).toBe(413);
    expect(await undeclared.json()).toEqual({ outcome: 'refused', reason: 'door' });
    expect(asked).toBe(false);
    // 256 KiB is the limit: the read stops one chunk past it.
    expect(pulled).toBeLessThanOrEqual(8);
  });
});
