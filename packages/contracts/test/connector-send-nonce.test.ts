import { describe, expect, it } from 'vitest';
import {
  CONNECTOR_SEND_NONCE_CONSUME_URL,
  ConnectorSendNonceGate,
  connectorCallNonce,
  connectorScriptCallRequest,
  connectorSendNonceDigest,
  mintConnectorCallNonce,
} from '../src/index.js';

describe('a send nonce (connector-scripts.md §5.2)', () => {
  it('is minted in the spelling the call admits, and a send carries it only on a first-party call', () => {
    const nonce = mintConnectorCallNonce();
    expect(connectorCallNonce.safeParse(nonce).success).toBe(true);
    const send = {
      role: 'send',
      provider: 'microsoft365',
      connection: { id: '01J00000000000000000000000', tenantId: '01J00000000000000000000001', vertical: 'todo', provider: 'microsoft365', externalAccountRef: null, expiresAt: null, secret: {} },
      message: { from: { email: 'a@b.c' }, to: [{ email: 'd@e.f' }], subject: 's', html: 'h', text: 't', attachments: [] },
      state: [],
    };
    expect(connectorScriptCallRequest.safeParse({ ...send, nonce }).success).toBe(true);
    expect(connectorScriptCallRequest.safeParse({ ...send, nonce: 'not-a-nonce' }).success).toBe(false);
  });

  it('the gate asks the platform once and refuses a replay into the same isolate without asking', async () => {
    const asked: unknown[] = [];
    const gate = new ConnectorSendNonceGate({
      fetch: async (url, init) => {
        expect(url).toBe(CONNECTOR_SEND_NONCE_CONSUME_URL);
        asked.push(JSON.parse(init.body as string));
        return Response.json({ ok: true });
      },
    });
    const nonce = mintConnectorCallNonce();
    expect(await gate.consume(nonce, '{"a":1}')).toEqual({ ok: true });
    expect(await gate.consume(nonce, '{"a":1}')).toEqual({ ok: false, reason: 'spent' });
    expect(asked).toEqual([{ nonce, digest: await connectorSendNonceDigest('{"a":1}'), role: 'send' }]);
  });

  it('reads anything but the platform yes as a refusal', async () => {
    const nonce = mintConnectorCallNonce();
    const refusing = new ConnectorSendNonceGate({ fetch: async () => Response.json({ ok: false, reason: 'expired' }) });
    expect(await refusing.consume(nonce, 'x')).toEqual({ ok: false, reason: 'expired' });
    const broken = new ConnectorSendNonceGate({ fetch: async () => new Response('nope', { status: 503 }) });
    expect(await broken.consume(nonce, 'x')).toEqual({ ok: false, reason: 'unavailable' });
    const down = new ConnectorSendNonceGate({
      fetch: async () => {
        throw new Error('down');
      },
    });
    expect(await down.consume(nonce, 'x')).toEqual({ ok: false, reason: 'unavailable' });
  });
});
