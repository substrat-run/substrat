import { describe, expect, it } from 'vitest';
import { platformRequestId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import { decodeWireEnvelope, WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER } from '@substrat-run/contracts/wire-signing';
import { drainScopePlatformRequests, VerticalClient } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';
import { drainContextOf, drainTarget, resolveVerticalForScopeFor } from '../src/worker.js';

/**
 * RFC wire-signing step 2, the control plane's half: every call it makes to a deployment is made
 * by a client from one factory (`verticalClientAt`), which signs for the very script name it makes
 * the dispatch stub from. The drain is driven here through that factory as the drain-scope route
 * and the scheduled pass reach it (`resolveVerticalForScopeFor`, then `drainTarget`), with a
 * dispatch namespace that records each call.
 */

const T = tenantId.parse(ulid());
const S = scopeId.parse(ulid());
const INTENT = platformRequestId.parse(ulid());
const SERVING = 'acme-stable';
const SECRET = 'platform-legacy-value';

/** A dispatch namespace whose scripts answer the drain: one intent nobody handles, then its settle. */
function namespace() {
  const calls: { name: string; args: [RequestInfo | URL, RequestInit | undefined]; body: string }[] = [];
  const get = (name: string) => ({
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input instanceof Request ? input.clone() : input, init);
      calls.push({ name, args: [input, init], body: await request.clone().text() });
      if (request.method === 'GET') {
        return Response.json([
          {
            id: INTENT,
            kind: 'nobody-handles-this',
            payload: {},
            requestedBy: principalId.parse('01JZ0000000000000000000PR1'),
            status: 'pending',
            attempts: 0,
            lastError: null,
            result: null,
            requestedAt: '2026-10-23T00:00:00.000Z',
            settledAt: null,
          },
        ]);
      }
      return Response.json({ ok: true });
    },
  });
  return { get, calls };
}

const ctx = drainContextOf({ tenantId: T, id: S, verticalVersionId: null, kind: 'scope', forkedFrom: null, status: 'active' }, 'acme', { status: 'active' } as never);

/** The drain of one scope served by `SERVING`, through the control plane's own client factory. */
async function drainedThroughFactory(wire: Record<string, string | undefined>) {
  const d = namespace();
  const resolve = resolveVerticalForScopeFor({ PLATFORM_SECRET: SECRET, DISPATCH: d, ...wire } as never);
  const target = await drainTarget({ tenantId: T, id: S, vertical: 'acme', verticalVersionId: null, servingRef: SERVING }, resolve);
  if (!('client' in target)) throw new Error('the factory gave no client');
  await drainScopePlatformRequests(target.client, ctx, {}).catch(() => {});
  return d.calls;
}

describe('the control plane’s calls to a deployment, signed through one factory (RFC wire-signing step 2)', () => {
  it.each([
    ['no key', {}],
    ['an empty key', { WIRE_PLATFORM_KEY: '' }],
    ['a key that will not import', { WIRE_PLATFORM_KEY: 'AAAA' }],
    // A stale switch value is read by nothing: it neither signs nor opens an unsigned way out.
    ['a stale switch value and no key', { WIRE_SIGN: 'off' }],
  ])('%s: the drain sends nothing, since a call it cannot sign is refused (K-66)', async (_, wire) => {
    expect(await drainedThroughFactory(wire)).toEqual([]);
  });

  it('each call of the drain carries a call envelope for the script it reaches, naming the scope it names', async () => {
    const pair = await generateScopeStoreKeyPair();
    const calls = await drainedThroughFactory({ WIRE_PLATFORM_KEY: pair.privateKey });
    expect(calls).toHaveLength(2);
    for (const { name, args } of calls) {
      const request = args[0] as Request;
      expect(request).toBeInstanceOf(Request);
      expect(name).toBe(SERVING);
      const claims = decodeWireEnvelope(request.headers.get(WIRE_ENVELOPE_HEADER)!)!.claims;
      expect(claims).toMatchObject({ iss: 'platform', kind: 'call', aud: SERVING, tenantId: T, scopeId: S, vertical: null });
      expect(request.headers.get(WIRE_SIGNATURE_HEADER)).toBeTruthy();
      // The legacy credential stays beside it.
      expect(request.headers.get('x-substrat-platform')).toBe(SECRET);
    }
    expect(JSON.parse(calls[1]!.body)).toMatchObject({ tenantId: T, scopeId: S, id: INTENT, status: 'failed' });
  });

  it('a call that names only its scope is signed for the tenant of the scope the client was resolved for, its body unchanged', async () => {
    const pair = await generateScopeStoreKeyPair();
    const d = namespace();
    const resolve = resolveVerticalForScopeFor({ PLATFORM_SECRET: SECRET, DISPATCH: d, WIRE_PLATFORM_KEY: pair.privateKey } as never);
    const client = await resolve({ tenantId: T, id: S, vertical: 'acme', verticalVersionId: null, servingRef: SERVING });
    await client!.connectorGrant({ connectionId: ulid() as never, scopeId: S, permission: 'a:b' as never });
    const request = d.calls[0]!.args[0] as Request;
    expect(decodeWireEnvelope(request.headers.get(WIRE_ENVELOPE_HEADER)!)!.claims).toMatchObject({ aud: SERVING, tenantId: T, scopeId: S });
    expect(Object.keys(JSON.parse(d.calls[0]!.body))).toEqual(['connectionId', 'scopeId', 'permission']);
  });
});
