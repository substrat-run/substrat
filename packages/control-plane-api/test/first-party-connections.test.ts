import { describe, expect, it } from 'vitest';
import { credentialBoundFetch, ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ConnectorCallResponse, ConnectorScriptCallRequest } from '@substrat-run/contracts';
import { firstPartyConnectionDoor, firstPartyPassReturnDoor, landConnectionSweep, sweepFirstPartyConnection, type FirstPartyConnectionBinding } from '../src/first-party-connections.js';

/**
 * One connection's worth of a host (#3377). What a first-party connector is handed must be bound to
 * the one connection its call is for: its state, its uses, and its doors into scopes.
 */
describe('a first-party connection door', () => {
  const tenantId = ulid();
  const at = { tenantId, vertical: 'meridian' };

  function host(liveId: string) {
    const calls: string[] = [];
    const h = {
      admin: {
        openConnection: async () => ({ id: liveId, tenantId, vertical: 'meridian', provider: 'scrive', secret: { token: 't' }, expiresAt: null }),
        getConnectorState: async (id: string, key: string, of?: { tenantId: string }) => void calls.push(`get ${id} ${key} ${of?.tenantId ?? 'unnamed'}`),
        putConnectorState: async (id: string, key: string) => void calls.push(`put ${id} ${key}`),
        listConnectorState: async (id: string) => (calls.push(`list ${id}`), []),
        recordConnectionUse: async (id: string, use: { ok: boolean }, of?: { tenantId: string }) => void calls.push(`use ${id} ${use.ok} ${of?.tenantId ?? 'unnamed'}`),
      },
      getConnectorScope: async (id: string, scope: string) => (calls.push(`scope ${id} ${scope}`), { invoke: async () => undefined }),
      getConnectorAttachments: async (id: string, scope: string) => (calls.push(`attachments ${id} ${scope}`), {}),
    } as unknown as ScopeHost;
    return { h, calls };
  }

  it('binds the state, the uses and both scope doors to its connection id; the opened state and uses name its tenant (K-68)', async () => {
    const id = ulid();
    const scope = ulid();
    const { h, calls } = host(id);
    const door = firstPartyConnectionDoor(h, id, 'scrive', { fetch: async () => ({ ok: true, status: 200, text: async () => '', json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) }) });
    await door.state.get('k');
    const conn = await door.open(at);
    await conn.state.get('k');
    await conn.fetch('https://provider.test/');
    await conn.scope(scope);
    await conn.attachments(scope);
    expect(calls).toEqual([`get ${id} k unnamed`, `get ${id} k ${tenantId}`, `use ${id} true ${tenantId}`, `scope ${id} ${scope}`, `attachments ${id} ${scope}`]);
    expect(conn.connection).toMatchObject({ id, tenantId, vertical: 'meridian', provider: 'scrive' });
  });

  it("holds the opened egress to the credential's binding beneath the use recorder, so a refusal is a failed use (D-81, #3640)", async () => {
    const id = ulid();
    const { h, calls } = host(id);
    const sent: string[] = [];
    const egress = async (url: string) => (sent.push(url), { ok: true, status: 200, text: async () => '', json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) });
    const guarded: { connectionId: string | null; secret: unknown }[] = [];
    const conn = await firstPartyConnectionDoor(h, id, 'scrive', {
      fetch: egress,
      guard: (fetch, at) => {
        guarded.push({ connectionId: at.connectionId, secret: at.secret });
        return credentialBoundFetch(fetch, { provider: at.provider, secret: { token: 'tok_0123456789' }, bindings: { token: { hosts: ['provider.test'] } } });
      },
    }).open(at);
    await conn.fetch('https://provider.test/', { headers: { authorization: 'tok_0123456789' } });
    await expect(conn.fetch('https://elsewhere.test/', { headers: { authorization: 'tok_0123456789' } })).rejects.toMatchObject({ name: 'CredentialBindingRefusal' });
    await expect(conn.unrecordedFetch('https://elsewhere.test/', { headers: { authorization: 'tok_0123456789' } })).rejects.toMatchObject({ name: 'CredentialBindingRefusal' });
    expect(sent).toEqual(['https://provider.test/']);
    expect(calls).toEqual([`use ${id} true ${tenantId}`, `use ${id} false ${tenantId}`]);
    expect(guarded).toEqual([{ connectionId: id, secret: { token: 't' } }]);
  });

  it('refuses to open any connection but its own, and an id that is none', async () => {
    const { h } = host(ulid());
    await expect(firstPartyConnectionDoor(h, ulid(), 'scrive', { fetch: async () => { throw new Error('unused'); } }).open(at)).rejects.toThrow(
      /binding names connection .*, but the live 'scrive' connection/,
    );
    expect(() => firstPartyConnectionDoor(h, 'not-an-id', 'scrive', { fetch: async () => { throw new Error('unused'); } })).toThrow();
  });
});

describe('landing a connection-level sweep', () => {
  it('lands each scope in order and writes its cursor only once all of it landed; a scope not carried lands nothing', async () => {
    const invoked: string[] = [];
    const written: string[] = [];
    const conn = {
      scope: async (scopeId: string) => ({
        invoke: async (operation: string, input: unknown) => {
          if (input === 'refused') throw new Error('the operation refused it');
          invoked.push(`${scopeId} ${operation} ${String(input)}`);
        },
      }),
      state: { get: async () => undefined, put: async (key: string) => void written.push(key), list: async () => [] },
    } as never;
    const result = await landConnectionSweep(conn, [{ scopeId: 'a', operation: 'm/land' }, { scopeId: 'b', operation: 'm/land' }], [
      { scopeId: 'a', land: [1, 2], state: { 'cursor:a': 'x' } },
      { scopeId: 'b', land: [1, 'refused'], state: { 'cursor:b': 'y' } },
      { scopeId: 'c', land: [1], state: { 'cursor:c': 'z' } },
    ]);
    expect(invoked).toEqual(['a m/land 1', 'a m/land 2', 'b m/land 1']);
    expect(written).toEqual(['cursor:a']);
    expect(result).toEqual({
      landed: ['a'],
      failed: [
        { scopeId: 'b', error: 'the operation refused it' },
        { scopeId: 'c', error: expect.stringMatching(/did not carry/) },
      ],
    });
  });
});

/**
 * A first-party connection swept as calls of the contract's `sweep-connection` role (#3377, Planima
 * first): the platform reads the bindings through the connector, opens the connection once, and makes
 * one parsed call carrying everything the connector reads, with nothing beside it but the egress.
 */
describe('a first-party connection sweep over the call contract', () => {
  const tenantId = ulid();
  const id = ulid();
  const okFetch = async () => ({ ok: true, status: 200, text: async () => '', json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) });

  function world(liveId = id) {
    const calls: string[] = [];
    const h = {
      admin: {
        openConnection: async () => ({ id: liveId, tenantId, vertical: 'meridian', provider: 'planima', secret: { token: 't' }, expiresAt: null }),
        getConnectorState: async () => undefined,
        putConnectorState: async (_: string, key: string) => void calls.push(`put ${key}`),
        listConnectorState: async () => [],
        recordConnectionUse: async () => undefined,
      },
      getConnectorScope: async (_: string, scope: string) => ({ invoke: async (operation: string, input: unknown) => void calls.push(`invoke ${scope} ${operation} ${String(input)}`) }),
    } as unknown as ScopeHost;
    return { h, calls };
  }
  const binding = (scopeId = ulid()): FirstPartyConnectionBinding => {
    const options = { currency: 'SEK' };
    return {
      binding: { scopeId, operation: 'maintenance/record-plan', permission: 'plan:record', options, declared: options, boundAt: '2026-06-01T00:00:00.000Z' },
      at: { tenantId, vertical: 'meridian' },
      state: [{ key: `binding:${scopeId}`, value: { scopeId } }],
    };
  };

  it('makes one parsed call carrying the bindings, their state and the config, hands it only the egress, and lands the answer', async () => {
    const { h, calls } = world();
    const a = binding();
    const b = binding();
    const seen: { request: ConnectorScriptCallRequest; io: string[] }[] = [];
    const swept = await sweepFirstPartyConnection(h, id, 'planima', { fetch: okFetch }, {
      bindings: async () => [a, b],
      config: { apiBase: 'https://planima.example' },
      serve: async (request, io) => {
        seen.push({ request, io: Object.keys(io) });
        const scopeId = a.binding.scopeId;
        return { ok: true, result: { scopes: [{ scopeId, land: [1, 2], state: [{ key: `binding:${scopeId}`, value: 'cursor' }] }], more: false, report: 'its own' }, state: [], uses: [] };
      },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.io).toEqual(['fetch']);
    expect(seen[0]!.request).toMatchObject({
      role: 'sweep-connection',
      provider: 'planima',
      connection: { id, tenantId, vertical: 'meridian', secret: { token: 't' } },
      bindings: [a.binding, b.binding],
      state: [...a.state, ...b.state],
      config: { apiBase: 'https://planima.example' },
    });
    expect(calls).toEqual([
      `invoke ${a.binding.scopeId} maintenance/record-plan 1`,
      `invoke ${a.binding.scopeId} maintenance/record-plan 2`,
      `put binding:${a.binding.scopeId}`,
    ]);
    expect(swept).toEqual({ found: 2, results: [expect.objectContaining({ report: 'its own' })], landed: [a.binding.scopeId], failed: [] });
  });

  it.each<[string, () => Promise<ConnectorCallResponse>, RegExp]>([
    ['answers ok: false', async () => ({ ok: false, refused: false, error: 'provider down', uses: [] }), /provider down/],
    ['answers a result that is not the role\'s', async () => ({ ok: true, result: { landed: 3 }, state: [], uses: [] }), /does not read as one/],
    ['throws', async () => { throw new Error('connector broke'); }, /connector broke/],
  ])('fails every binding it carried, landing none, when the connector %s', async (_, serve, error) => {
    const { h, calls } = world();
    const carried = [binding(), binding()];
    const swept = await sweepFirstPartyConnection(h, id, 'planima', { fetch: okFetch }, { bindings: async () => carried, config: {}, serve });
    expect(calls).toEqual([]);
    expect(swept.failed).toEqual(carried.map((c) => ({ scopeId: c.binding.scopeId, error: expect.stringMatching(error), whole: true })));
  });

  it('makes no call when the connection cannot be opened where the bindings say, and splits more than 100 bindings over calls', async () => {
    const elsewhere = world(ulid());
    let served = 0;
    const count = async (): Promise<ConnectorCallResponse> => (served++, { ok: true, result: { scopes: [], more: false }, state: [], uses: [] });
    const unopened = await sweepFirstPartyConnection(elsewhere.h, id, 'planima', { fetch: okFetch }, { bindings: async () => [binding()], config: {}, serve: count });
    expect(served).toBe(0);
    expect(unopened.failed).toEqual([{ scopeId: expect.any(String), error: expect.stringMatching(/live 'planima' connection/), whole: true }]);

    const sizes: number[] = [];
    const many = Array.from({ length: 101 }, () => binding());
    const swept = await sweepFirstPartyConnection(world().h, id, 'planima', { fetch: okFetch }, {
      bindings: async () => many,
      config: {},
      serve: async (request) => (sizes.push(request.role === 'sweep-connection' ? request.bindings.length : -1), count()),
    });
    expect(sizes).toEqual([100, 1]);
    expect(swept).toMatchObject({ found: 101, failed: [] });
  });

  it("carries bindingsPerCall to a call, and each answer's own writes into the next call over a carried row of the same key", async () => {
    const { h, calls } = world();
    const [a, b, c] = [binding(), binding(), binding()];
    // The second binding carries a stale copy of the row the first call's answer writes.
    b.state = [...b.state, { key: 'window', value: 'stale' }];
    const seen: ConnectorScriptCallRequest[] = [];
    const swept = await sweepFirstPartyConnection(h, id, 'planima', { fetch: okFetch }, {
      bindings: async () => [a, b, c],
      config: {},
      bindingsPerCall: 1,
      serve: async (request) => {
        seen.push(request);
        return { ok: true, result: { scopes: [], more: false }, state: [{ key: 'window', value: `after ${seen.length}` }], uses: [] };
      },
    });
    expect(seen.map((r) => (r.role === 'sweep-connection' ? r.bindings.map((x) => x.scopeId) : []))).toEqual([[a.binding.scopeId], [b.binding.scopeId], [c.binding.scopeId]]);
    expect(seen.map((r) => ('state' in r ? r.state : []))).toEqual([a.state, [b.state[0], { key: 'window', value: 'after 1' }], [...c.state, { key: 'window', value: 'after 2' }]]);
    expect(calls).toEqual(['put window', 'put window', 'put window']);
    expect(swept).toMatchObject({ found: 3, failed: [] });
  });
});

/**
 * A pass that reads the provider beside its records (Stripe's sweep registers its webhook) opens its
 * connection once, on the account its records name, and each record is then one `reconcile` call over
 * that same connection (#3377): one credential, one account and one egress for the whole pass.
 */
describe('a pass reconciling its records over the connection it opened', () => {
  it('opens once, makes one parsed reconcile call per record, reaches each call’s scope alone, and refuses a second place', async () => {
    const tenantId = ulid();
    const id = ulid();
    const [a, b] = [ulid(), ulid()];
    const opened: (string | undefined)[] = [];
    const reached: string[] = [];
    const h = {
      admin: {
        openConnection: async (_t: string, _v: string, _p: string, account?: string) => (
          opened.push(account),
          { id, tenantId, vertical: 'shop', provider: 'stripe', secret: { secretKey: 'rk_test_1' }, expiresAt: null }
        ),
      },
      getConnectorScope: async (_id: string, scope: string) => (reached.push(scope), { invoke: async () => undefined }),
    } as unknown as ScopeHost;
    const calls: ConnectorScriptCallRequest[] = [];
    const door = firstPartyPassReturnDoor(firstPartyConnectionDoor(h, id, 'stripe', { fetch: async () => new Response('{}') }), 'stripe', {
      config: () => ({ apiBase: 'https://stub.test' }),
      serve: async (request, io): Promise<ConnectorCallResponse> => {
        calls.push(request);
        await io.scope();
        return { ok: true, result: (request as { record: string }).record, state: [], uses: [] };
      },
    });
    await expect(door.reconcile({ record: 'cs_1', scopeId: a })).rejects.toThrow(/none is open/);

    const at = { tenantId, vertical: 'shop', externalAccountRef: 'acct_1:test' };
    await door.open(at);
    expect([await door.reconcile({ record: 'cs_1', scopeId: a }), await door.reconcile({ record: 'cs_2', scopeId: b })]).toEqual(['cs_1', 'cs_2']);
    expect(await door.open(at)).toBe(await door.open(at));
    expect(opened).toEqual(['acct_1:test']);
    expect(calls).toEqual([
      expect.objectContaining({ role: 'reconcile', provider: 'stripe', scopeId: a, record: 'cs_1', state: [], config: { apiBase: 'https://stub.test' } }),
      expect.objectContaining({ role: 'reconcile', scopeId: b, record: 'cs_2' }),
    ]);
    expect(calls[0]).toMatchObject({ connection: { id, externalAccountRef: 'acct_1:test', secret: { secretKey: 'rk_test_1' } } });
    expect(reached).toEqual([a, b]);
    await expect(door.open({ ...at, externalAccountRef: 'acct_2:test' })).rejects.toThrow(/in one place/);
    expect(opened).toHaveLength(1);
  });
});
