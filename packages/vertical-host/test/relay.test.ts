import { describe, it, expect } from 'vitest';
import { PROBLEM_CONTENT_TYPE, connectionId, errorCodeOf, problemTypeFor, scopeId, tenantId } from '@substrat-run/contracts';
import {
  ConnectLinkRequestError,
  ConnectionRequestError,
  MailInAddressError,
  bindConnectionOnEntity,
  listBindings,
  listConnectLinks,
  listOwnConnections,
  mailInAddress,
  requestCheckout,
  syncConnections,
} from '../src/index.js';

/**
 * What a vertical's worker still asks the platform for directly (connections.md §3.5.2, §3.5.4; #2611).
 * These decide nothing — the operation checked the permission, the control plane re-derives the
 * vertical — so what is pinned is the wire: the route, a body that is the request minus its
 * transport, no credential at all (#3374 (d)(2)), an answer parsed, and a refusal kept whole.
 */
const ids = {
  tenantId: tenantId.parse('01J0000000000000000000TENA'),
  scopeId: scopeId.parse('01J0000000000000000000SCPA'),
};
// An access object from before the calls stopped taking a credential: spread, it still compiles, and it must go nowhere.
const access = { controlPlaneUrl: 'https://cp.example/', platformSecret: 'from-an-older-release', ...ids };
const conn = connectionId.parse('01J0000000000000000000CNNA');
const linkId = '01J0000000000000000000LNKA';
const order = {
  provider: 'stripe',
  reference: 'order-17',
  currency: 'SEK',
  lines: [{ name: 'Mug', quantity: 1, unitAmount: '99.50' }],
  successUrl: 'https://shop.example/paid',
  cancelUrl: 'https://shop.example/cart',
};
const address = {
  address: 'mail+docs-abcdefghijklmnop@in.example',
  connectionId: '01J0000000000000000000C0NN',
  ...ids,
  vertical: 'docs',
  operation: 'docs/receive-mail',
  permission: 'docs:receive-mail',
  allowlist: ['me@example.com'],
  createdAt: '2026-10-26T09:00:00.000Z',
  createdBy: '01J000000000000000ADMIN',
  stats: { received: 0, delivered: 0, rejected: 0, deadLettered: 0, pending: 0, lastReceivedAt: null, lastRejectedAt: null, lastRejectReason: null },
};

interface Call {
  name: string;
  path: string;
  body: Record<string, unknown>;
  answer: unknown;
  result?: unknown;
  error: new (message: string, status: number) => Error;
  run: (fetchImpl: typeof fetch) => Promise<unknown>;
}
const calls: Call[] = [
  {
    name: 'listBindings',
    path: '/internal/connections/bindings',
    body: { ...ids, health: true },
    answer: {
      bindings: [{
        connectionId: conn, provider: 'acme-files', status: 'active', options: { folder: 'f-1' }, boundAt: '2026-10-30T09:00:00.000Z',
        lastSyncedAt: '2026-10-30T10:00:00.000Z', lastError: null,
      }],
    },
    error: ConnectionRequestError,
    run: (fetchImpl) => listBindings({ ...access, health: true, fetchImpl }),
  },
  {
    name: 'listOwnConnections',
    path: '/internal/connections/bindings',
    body: { ...ids, connections: true },
    answer: {
      bindings: [],
      connections: [{ connectionId: conn, provider: 'acme-files', label: 'Shared drive', createdAt: '2026-10-30T09:00:00.000Z', bound: false }],
    },
    result: { connections: [{ connectionId: conn, provider: 'acme-files', label: 'Shared drive', createdAt: '2026-10-30T09:00:00.000Z', bound: false }] },
    error: ConnectionRequestError,
    run: (fetchImpl) => listOwnConnections({ ...access, fetchImpl }),
  },
  {
    name: 'syncConnections',
    path: '/internal/connections/sync',
    body: { ...ids, provider: 'acme-files' },
    answer: { bindings: [] },
    error: ConnectionRequestError,
    run: (fetchImpl) => syncConnections({ ...access, provider: 'acme-files', fetchImpl }),
  },
  {
    name: 'requestCheckout',
    path: '/internal/connections/checkout',
    body: { ...ids, ...order },
    answer: { connectionId: conn, checkoutId: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1', expiresAt: '2026-11-15T11:00:00.000Z', live: false },
    error: ConnectionRequestError,
    run: (fetchImpl) => requestCheckout({ ...access, ...order, fetchImpl }),
  },
  {
    name: 'listConnectLinks',
    path: '/internal/connections/connect-links/list',
    body: { ...ids, linkIds: [linkId], outstanding: true },
    answer: { links: [] },
    error: ConnectLinkRequestError,
    run: (fetchImpl) => listConnectLinks({ ...access, linkIds: [linkId], outstanding: true, fetchImpl }),
  },
  {
    name: 'mailInAddress',
    path: '/internal/mail-in/address',
    body: { ...ids, action: 'get' },
    answer: { address },
    result: address,
    error: MailInAddressError,
    run: (fetchImpl) => mailInAddress({ ...access, fetchImpl }),
  },
];

const answering = (status: number, body: unknown, contentType = 'application/json') => {
  const sent: { url: string; headers: string[]; body: unknown }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), headers: [...new Headers(init?.headers).keys()], body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': contentType } });
  }) as typeof fetch;
  return { fetchImpl, sent };
};
const refusal = (run: Promise<unknown>) =>
  run.then(
    () => expect.fail('expected a refusal'),
    (e: unknown) => e as Error & { status: number; problemCode?: string },
  );

describe("a worker's calls to the platform", () => {
  it.each(calls)('$name posts its request and sends no credential', async ({ run, path, body, answer, result }) => {
    const s = answering(200, answer);
    expect(await run(s.fetchImpl)).toEqual(result ?? answer);
    expect(s.sent).toEqual([{ url: `https://cp.example${path}`, headers: ['content-type'], body }]);
  });

  it('answers null for a scope with no mail-in address', async () => {
    expect(await mailInAddress({ ...access, fetchImpl: answering(200, { address: null }).fetchImpl })).toBeNull();
  });

  /**
   * #113: the platform's refusals carry a taxonomy `code`, exposed as `problemCode` beside the status
   * and sentence. A code outside the closed taxonomy is never exposed, and the error never reads as one
   * that declared itself here (`errorCodeOf` is `undefined`), so a vertical's own `onError` answers it
   * as it did before.
   */
  it.each(calls)('$name keeps a refusal whole: its status, words and code', async ({ run, error }) => {
    const sentence = 'scope has no vertical bound';
    const coded = await refusal(
      run(answering(404, { type: problemTypeFor('not_found'), title: 'Not found', status: 404, detail: sentence, code: 'not_found' }, PROBLEM_CONTENT_TYPE).fetchImpl),
    );
    expect(coded).toBeInstanceOf(error);
    expect(coded).toMatchObject({ status: 404, problemCode: 'not_found', message: expect.stringContaining(sentence) });
    expect(errorCodeOf(coded)).toBeUndefined();

    const unknown = await refusal(run(answering(404, { error: sentence, code: 'not_a_code' }).fetchImpl));
    expect(unknown.message).toContain(sentence);
    expect(unknown.problemCode).toBeUndefined();

    // A 2xx without the answer it promised is no success.
    await expect(run(answering(200, {}).fetchImpl)).rejects.toThrow();
  });

  // #4857: a bind on one entity has a route of its own, so a control plane from before it answers 404
  // (Hono's plain-text page, no problem code) and has granted nothing; the platform's own 404 refusals
  // carry a code. Only the first is read as "this platform cannot yet", and never as a bind.
  describe('bindConnectionOnEntity', () => {
    const bind = { ...ids, connectionId: conn, entity: { entityType: 'folder', entityId: 'inbox' }, boundBy: 'person-1' };
    const notFound = (fetchImpl = (async () => new Response('404 Not Found', { status: 404, headers: { 'content-type': 'text/plain' } })) as typeof fetch) =>
      refusal(bindConnectionOnEntity({ ...access, ...bind, fetchImpl }));

    it('posts the bind to its own route', async () => {
      const answer = { connectionId: conn, scopeId: ids.scopeId, options: {}, boundAt: '2026-11-15T11:00:00.000Z' };
      const s = answering(200, answer);
      expect(await bindConnectionOnEntity({ ...access, ...bind, fetchImpl: s.fetchImpl })).toEqual(answer);
      expect(s.sent).toEqual([{ url: 'https://cp.example/internal/connections/bind-entity', headers: ['content-type'], body: bind }]);
    });

    it('reads a control plane that predates the route as nothing granted, and passes its own refusals through', async () => {
      const old = await notFound();
      expect(old).toBeInstanceOf(ConnectionRequestError);
      expect(old).toMatchObject({ status: 404, message: expect.stringContaining('nothing was granted, and no scope-wide bind was made') });
      const coded = await refusal(bindConnectionOnEntity({
        ...access, ...bind,
        fetchImpl: answering(404, { type: problemTypeFor('not_found'), title: 'Not found', status: 404, detail: 'unknown connection', code: 'not_found' }, PROBLEM_CONTENT_TYPE).fetchImpl,
      }));
      expect(coded).toMatchObject({ status: 404, problemCode: 'not_found', message: expect.stringContaining('unknown connection') });
    });
  });

  describe('with no platform address', () => {
    // What a routes facet hands the helpers: its env has no CONTROL_PLANE_URL, so the app's value is undefined.
    const none = { ...ids, controlPlaneUrl: undefined as unknown as string };
    const said = (call: () => Promise<unknown>) => call().then(() => null, (e: unknown) => e);

    it.each([
      ['listBindings', () => listBindings(none)],
      ['mailInAddress', () => mailInAddress(none)],
      ['listConnectLinks', () => listConnectLinks({ ...none, linkIds: [linkId] })],
    ])('%s says what is missing, as an unavailable refusal, and sends nothing', async (_name, call) => {
      const err = await said(call);
      expect(err).toMatchObject({ code: 'unavailable', message: expect.stringContaining('CONTROL_PLANE_URL') });
      expect(err).not.toBeInstanceOf(TypeError);
    });

    it('an app on its own worker answers as it always did: any string is used, an empty one included', async () => {
      const seen: string[] = [];
      const fetchImpl = (async (url: string) => (seen.push(url), new Response(JSON.stringify({ bindings: [] }), { status: 200 }))) as unknown as typeof fetch;
      await listBindings({ ...ids, controlPlaneUrl: '', fetchImpl });
      await listBindings({ ...ids, controlPlaneUrl: 'https://cp.example//', fetchImpl });
      expect(seen).toEqual(['/internal/connections/bindings', 'https://cp.example/internal/connections/bindings']);
    });
  });
});
