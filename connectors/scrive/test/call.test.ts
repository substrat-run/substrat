import { describe, expect, it } from 'vitest';
import { bytesStream, ulid } from '@substrat-run/kernel';
import { ScriveMock, runScriveCall, scriveCallState, scriveDeliveryOpens } from '../src/index.js';

/**
 * Scrive over the one call contract (#3377): what `runScriveCall` admits, and what it answers. The
 * dispatch it runs is the connector's own, driven in `dispatch.test.ts` and, through the control
 * plane's registration, in `apps/control-plane/test/connectors.test.ts`.
 */
describe('scrive over the call contract', () => {
  const BASE = 'https://api-testbed.scrive.test';
  const SECRET = { clientId: 'ci', clientSecret: 'cs', tokenId: 'ti', tokenSecret: 'ts' };
  const tenant = ulid();
  const dispatch = {
    role: 'dispatch',
    provider: 'scrive',
    connection: { id: ulid(), tenantId: tenant, vertical: 'meridian', provider: 'scrive', externalAccountRef: null, expiresAt: null, secret: SECRET },
    scopeId: ulid(),
    binding: null,
    event: {
      id: ulid(),
      type: 'protocol.voided',
      schemaVersion: 1,
      occurredAt: '2026-11-18T09:00:00.000Z',
      tenantId: tenant,
      scopeId: ulid(),
      actor: ulid(),
      entity: { entityType: 'protocol', entityId: 'inst-1' },
      piiClass: 'none',
      payload: { instanceId: 'inst-1' },
    },
    state: [],
  };

  const activity = {
    role: 'activity',
    provider: 'scrive',
    connection: dispatch.connection,
    state: [],
    source: 'ledger',
    live: false,
    config: { baseUrl: BASE },
  };

  it.each([
    ['a body that is no call', { role: 'probe-candidate' }, /not a connector call/],
    ['another provider', { role: 'probe-candidate', provider: 'fortnox', secret: SECRET, config: { baseUrl: BASE } }, /serves scrive, not fortnox/],
    ['a dispatch handed no live ledger or delivery doors', dispatch, /dispatch is not served by the scrive connector here/],
    ['a reconcile handed no live ledger or scope doors', { role: 'reconcile', provider: 'scrive', connection: dispatch.connection, scopeId: dispatch.scopeId, record: 'inst-1', state: [], config: { baseUrl: BASE } }, /reconcile is not served by the scrive connector here/],
    ['a probe that names no provider base', { role: 'probe-candidate', provider: 'scrive', secret: SECRET }, /names its provider base/],
  ])('refuses %s as the platform\'s failure, calling nothing', async (_, body, error) => {
    const answer = await runScriveCall(body, {
      fetch: async () => {
        throw new Error('no provider call is expected');
      },
    });
    expect(answer).toEqual({ status: 400, body: { error: expect.stringMatching(error) } });
  });

  it('answers a candidate probe with its verdict, and each provider call as a use', async () => {
    const mock = new ScriveMock();
    const answer = await runScriveCall({ role: 'probe-candidate', provider: 'scrive', secret: SECRET, config: { baseUrl: BASE } }, { fetch: mock.fetch });
    expect(answer).toMatchObject({ status: 200, body: { ok: true, result: { ok: true, refused: false }, state: [], uses: [{ ok: true, status: 200 }] } });
  });

  it('answers an activity read with the provider’s archive, read through the call’s connection, its ledger handed beside it', async () => {
    const mock = new ScriveMock();
    await mock.fetch(`${BASE}/api/v2/documents/new`, { method: 'POST', headers: { authorization: 'oauth_signature_method="PLAINTEXT"' } });
    const ledger = { get: async () => undefined, put: async () => {}, list: async () => [] };
    const answer = await runScriveCall({ ...activity, source: 'provider' }, { fetch: mock.fetch, state: ledger });
    expect(answer).toMatchObject({
      status: 200,
      body: { ok: true, result: { source: 'provider', live: true, entries: [{ facts: expect.arrayContaining([{ label: 'Sent from', value: 'elsewhere in this Scrive account' }]) }] }, state: [], uses: [{ ok: true, status: 200 }] },
    });
  });

  it('refuses a reconcile of a row the ledger lacks, or of one sent from another scope than the call’s, before Scrive is asked', async () => {
    const sentFrom = ulid();
    const row = { instanceId: 'inst-1', scopeId: sentFrom, documentId: 'doc-1', parties: [] };
    const ledger = { get: async (key: string) => (key === 'scrive:dispatch:inst-1' ? row : undefined), put: async () => {}, list: async () => [] };
    const landing = {
      scope: async () => {
        throw new Error('no landing is expected');
      },
      attachments: async () => {
        throw new Error('no landing is expected');
      },
    };
    const call = (record: string, scopeId: string) =>
      runScriveCall(
        { role: 'reconcile', provider: 'scrive', connection: dispatch.connection, scopeId, record, state: [], config: { baseUrl: BASE } },
        {
          fetch: async () => {
            throw new Error('no provider call is expected');
          },
          state: ledger,
          landing,
        },
      );
    expect(await call('inst-1', ulid())).toEqual({ status: 200, body: { ok: false, refused: true, error: expect.stringMatching(`was sent from scope ${sentFrom}`), uses: [], origin: 'unknown' } });
    expect(await call('inst-2', sentFrom)).toEqual({ status: 200, body: { ok: false, refused: true, error: expect.stringMatching(/no scrive dispatch recorded for instance inst-2/), uses: [], origin: 'unknown' } });
  });

  it('carries the withdrawn instance\'s rows for a delivery that arrives without its payload', () => {
    const entity = { entityType: 'protocol', entityId: 'inst-9' };
    const state = { keys: ['scrive:dispatch:inst-9', 'scrive:withdrawn:inst-9'], lease: 'scrive:dispatch:inst-9' };
    expect(scriveCallState({ role: 'dispatch', event: { entity, payload: null } })).toEqual(state);
    expect(scriveCallState({ role: 'dispatch', event: { entity, payload: { instanceId: 'inst-9' } } })).toEqual(state);
    expect(scriveCallState({ role: 'dispatch', event: { entity: { entityType: 'employee', entityId: 'e' }, payload: null } })).toEqual({});
  });

  // #3377, D-73's state half: handed no live ledger, a call's ledger is its own `state`, and every write is
  // answered for the platform to apply. The rows each call carries are the ones `scriveCallState` names.
  it('serves a dispatch, an activity read and a withdrawal from the ledger each call carries, answering every write', async () => {
    const mock = new ScriveMock();
    const stored = new Map<string, unknown>();
    const carry = (call: Parameters<typeof scriveCallState>[0]) => {
      const { keys = [], prefix, project } = scriveCallState(call);
      return [...stored]
        .filter(([key]) => keys.includes(key) || (prefix !== undefined && key.startsWith(prefix)))
        .map(([key, value]) => ({ key, value: project ? project(key, value) : value }));
    };
    const apply = (writes: { key: string; value?: unknown }[]) => writes.forEach((w) => stored.set(w.key, w.value));
    const delivery = { unseal: async () => JSON.stringify({ email: 'anstalld@example.se' }), openAttachmentStream: async () => null };
    const options = { baseUrl: BASE, callbackUrl: () => 'https://cp.test/scrive/callback' };
    const event = {
      ...dispatch.event,
      type: 'protocol.signatures-requested',
      payload: {
        instanceId: 'inst-1',
        templateKey: 'anstallningsavtal',
        templateVersion: 1,
        contentHash: 'ab'.repeat(32),
        method: 'scrive',
        parties: [{ requestId: 'req-1', label: 'Anställd', kind: 'external', ref: null, signatureKind: 'primary', contact: { keyId: 'k1', ciphertext: 'sealed' } }],
      },
    };

    const sent = await runScriveCall({ ...dispatch, event, state: carry({ role: 'dispatch', event }) }, { fetch: mock.fetch, delivery, options });
    expect(sent).toMatchObject({ status: 200, body: { ok: true, state: [{ key: 'scrive:dispatch:inst-1', value: { instanceId: 'inst-1', webhookToken: expect.any(String) } }] } });
    if (sent.status !== 200 || !sent.body.ok) throw new Error('unreachable');
    apply(sent.body.state);
    const [doc] = [...mock.documents.values()];

    // A read carries the row without its callback token, and writes nothing.
    const read = carry({ role: 'activity' });
    expect(JSON.stringify(read)).not.toContain('webhookToken');
    const view = await runScriveCall({ ...activity, state: read }, { fetch: mock.fetch });
    expect(view).toMatchObject({ status: 200, body: { ok: true, result: { source: 'ledger', entries: [{ reference: doc!.id, status: 'sent for signature' }] }, state: [] } });

    // The withdrawal reads the row the dispatch's answer wrote, and cancels the document it names.
    const voided = { ...dispatch.event, payload: { instanceId: 'inst-1' } };
    const withdrawn = await runScriveCall({ ...dispatch, event: voided, state: carry({ role: 'dispatch', event: voided }), config: { baseUrl: BASE } }, { fetch: mock.fetch, delivery, options });
    expect(withdrawn).toMatchObject({ status: 200, body: { ok: true, state: [{ key: 'scrive:dispatch:inst-1', value: { withdrawn: { by: 'protocol.voided', providerStatus: 'canceled' } } }] } });
    expect(mock.documents.get(doc!.id)!.status).toBe('canceled');
  });

  // #3377, D-73's delivery half: the platform opens what `scriveDeliveryOpens` names, and the call carries it, the
  // bound document's bytes beside it; the dispatch is handed no door. A redelivery names nothing to open.
  it('serves a dispatch from what the call carries opened, the bound bytes beside it, and names nothing for its redelivery', async () => {
    const mock = new ScriveMock();
    const pdf = new TextEncoder().encode('%PDF-1.7 the vertical’s own contract');
    const event = {
      ...dispatch.event,
      type: 'protocol.signatures-requested',
      payload: {
        instanceId: 'inst-1',
        templateKey: 'anstallningsavtal',
        templateVersion: 1,
        contentHash: 'ab'.repeat(32),
        method: 'scrive',
        documentAttachmentId: 'att-1',
        parties: [{ requestId: 'req-1', label: 'Anställd', kind: 'external', ref: null, signatureKind: 'primary', contact: { keyId: 'k1', ciphertext: 'sealed' } }],
      },
    };
    const stored = new Map<string, unknown>();
    const ledger = { get: async (key: string) => stored.get(key) };
    expect(await scriveDeliveryOpens(event, ledger)).toEqual({ cells: [{ keyId: 'k1', ciphertext: 'sealed' }], attachments: ['att-1'] });

    const opened = {
      cells: [{ keyId: 'k1', ciphertext: 'sealed', value: JSON.stringify({ email: 'anstalld@example.se' }) }],
      attachments: [{ id: 'att-1', filename: 'avtal.pdf', contentType: 'application/pdf', length: pdf.byteLength }],
    };
    // Everything the dispatch reads rides in the call: the provider base and its callbacks' origin too.
    const call = { ...dispatch, event, opened, config: { baseUrl: BASE, callbackBase: 'https://cp.test/' } };
    const sent = await runScriveCall(call, { fetch: mock.fetch, attachments: [bytesStream(pdf).stream] });
    expect(sent).toMatchObject({ status: 200, body: { ok: true, state: [{ key: 'scrive:dispatch:inst-1', value: { documentAttachmentId: 'att-1' } }] } });
    if (sent.status !== 200 || !sent.body.ok) throw new Error('unreachable');
    expect([...mock.documents.values()].map((d) => d.file)).toEqual([{ name: 'avtal.pdf', bytes: pdf.byteLength }]);
    expect([...mock.documents.values()].map((d) => d.callbackUrl)).toEqual([expect.stringMatching(new RegExp(`^https://cp\\.test/hooks/scrive/${dispatch.connection.id}/inst-1/[^/]+$`))]);

    for (const w of sent.body.state) stored.set(w.key, w.value);
    expect(await scriveDeliveryOpens(event, ledger)).toEqual({ cells: [], attachments: [] });
    // Handed the doors as well, the call is refused before anything is sent.
    const delivery = { unseal: async () => '', openAttachmentStream: async () => null };
    expect(await runScriveCall(call, { fetch: mock.fetch, delivery })).toEqual({ status: 400, body: { error: expect.stringMatching(/never both/) } });
  });

  // #3377: the drain decides a dispatch's terminality from the status and who refused (#841) from the
  // origin and code, so a failed dispatch answers them, and is never thrown.
  describe('a failed dispatch, answered with its status and who refused', () => {
    const ledger = () => {
      const rows = new Map<string, unknown>();
      return {
        get: async (key: string) => rows.get(key),
        put: async (key: string, value: unknown) => void rows.set(key, value),
        list: async (prefix = '') => [...rows].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
      };
    };
    const requested = {
      ...dispatch,
      event: {
        ...dispatch.event,
        type: 'protocol.signatures-requested',
        payload: {
          instanceId: 'inst-1',
          templateKey: 'anstallningsavtal',
          templateVersion: 1,
          contentHash: 'ab'.repeat(32),
          method: 'scrive',
          parties: [{ requestId: 'req-1', label: 'Anställd', kind: 'external', ref: null, signatureKind: 'primary', contact: { keyId: 'k1', ciphertext: 'sealed' } }],
        },
      },
      config: { baseUrl: BASE },
    };
    const run = (fetch: ScriveMock['fetch'], unseal: () => Promise<string>) =>
      runScriveCall(requested, { fetch, state: ledger(), delivery: { unseal, openAttachmentStream: async () => null } });
    const address = async () => JSON.stringify({ email: 'anstalld@example.se' });

    it.each([
      ['a request Scrive refuses (409) as the provider\'s, final', 409, false],
      ['a credential Scrive refuses (401) as the provider\'s, final and a refusal', 401, true],
      ['an outage (503) as the provider\'s, retried', 503, false],
    ])('answers %s', async (_, failWith, refused) => {
      const answer = await run(new ScriveMock({ failWith }).fetch, address);
      expect(answer).toMatchObject({ status: 200, body: { ok: false, refused, status: failWith, origin: 'provider' } });
      expect(answer.body).not.toHaveProperty('code');
    });

    it("answers a delivery door the vertical refused (#841) as the platform's, its permission key in the message, before Scrive is asked", async () => {
      const mock = new ScriveMock();
      const refusal = Object.assign(new Error('permission denied: protocol:read'), { name: 'ControlPlaneError', status: 403 });
      const answer = await run(mock.fetch, async () => {
        throw refusal;
      });
      expect(answer).toMatchObject({ status: 200, body: { ok: false, refused: false, status: 403, origin: 'platform', error: 'permission denied: protocol:read' } });
      expect(answer.body).not.toHaveProperty('code');
      expect(mock.documents.size).toBe(0);
    });
  });
});
