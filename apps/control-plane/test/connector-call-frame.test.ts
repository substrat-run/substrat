import { env } from 'cloudflare:test';
import type { ConnectorCallByteStream, ConnectorCallTransportResult } from '@substrat-run/contracts';
import { describe, expect, it } from 'vitest';

/**
 * A dispatch's attachments across the hop (#3377, D-73), over the runtime that carries them: an RPC
 * into the router's `ConnectorCalls.callScript` (the production function, `fixtures/connector-script-router.ts`),
 * which frames the call and the bytes into one request, into a script that reads them
 * (`fixtures/connector-frame-script.ts`). Nothing in the control plane makes such a call yet.
 */
const calls = (env as unknown as { CONNECTOR_CALLS: { callScript(target: unknown, request: unknown, context: unknown, attachments: readonly ConnectorCallByteStream[]): Promise<ConnectorCallTransportResult> } })
  .CONNECTOR_CALLS;

const TENANT = '01JZ0000000000000000TENANT';
const SCOPE = '01JZ0000000000000000SC0PE0';
const TARGET = { script: 'substrat-connector-scrive', tenantId: TENANT, hosts: ['api.scrive.example'] };
const dispatch = (...lengths: number[]) => ({
  role: 'dispatch',
  provider: 'scrive',
  connection: { id: '01JZ00000000000000C0NNECT0', tenantId: TENANT, vertical: 'meridian', provider: 'scrive', externalAccountRef: null, expiresAt: null, secret: { token: 't' } },
  scopeId: SCOPE,
  binding: null,
  event: {
    id: '01JZ000000000000000000EVT0',
    type: 'protocol.signatures-requested',
    schemaVersion: 1,
    tenantId: TENANT,
    scopeId: SCOPE,
    actor: '01JZ0000000000000000ACT0RR',
    entity: { entityType: 'protocol', entityId: 'inst-1' },
    occurredAt: '2026-12-01T09:00:00.000Z',
    piiClass: 'none',
    payload: {},
  },
  state: [],
  opened: { cells: [], attachments: lengths.map((length, i) => ({ id: `a${i}`, filename: `${i}.pdf`, contentType: 'application/pdf', length })) },
});

const CHUNK = 64 * 1024;
/** `chunks` chunks whose bytes differ from chunk to chunk, and what the script should say they came to. */
function file(chunks: number) {
  let at = 0;
  // RPC carries byte streams alone.
  const stream = new ReadableStream({
    type: 'bytes',
    pull(controller) {
      if (at === chunks) return controller.close();
      controller.enqueue(new Uint8Array(CHUNK).fill(++at % 251));
    },
  }) as unknown as ConnectorCallByteStream;
  let sum = 0;
  for (let chunk = 1; chunk <= chunks; chunk += 1) for (let i = 0; i < CHUNK; i += 1) sum = (sum * 31 + (chunk % 251)) % 1_000_003;
  return { stream, length: chunks * CHUNK, sum };
}

describe('a dispatch and its attachments over the connector hop', () => {
  it('arrive whole, in the order declared, beside the call they were sent with', async () => {
    const [document, annex] = [file(40), file(3)];
    const request = dispatch(document.length, annex.length);
    const answer = await calls.callScript(TARGET, request, undefined, [document.stream, annex.stream]);
    expect(answer).toEqual({
      status: 200,
      body: {
        ok: true,
        result: { call: request, files: [{ size: document.length, sum: document.sum }, { size: annex.length, sum: annex.sum }] },
        state: [],
        uses: [],
      },
    });
  });

  // The runtime ends the script's body where the router's errored, as if it were whole: the end mark is
  // what says it is not. The second source has handed over every byte declared before it runs on.
  it.each([
    ['ends short of', 2 * CHUNK + 1],
    ['runs on past', CHUNK],
  ])('never read as whole when the document %s what the call declares', async (_, length) => {
    const document = file(2);
    // The router errors the body and the script is mid-read: which of the two is heard first is the runtime's.
    const heard = await calls.callScript(TARGET, dispatch(length), undefined, [document.stream]).then(
      (answer) => JSON.stringify(answer),
      (e: unknown) => String(e),
    );
    expect(heard).toMatch(/ended after|body ended|disconnected/);
    expect(heard).not.toContain('"files":[{');
  });
});
