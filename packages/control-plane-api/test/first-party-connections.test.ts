import { describe, expect, it } from 'vitest';
import { credentialBoundFetch, ulid, type ScopeHost } from '@substrat-run/kernel';
import { firstPartyConnectionDoor, landConnectionSweep } from '../src/first-party-connections.js';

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
        getConnectorState: async (id: string, key: string) => void calls.push(`get ${id} ${key}`),
        putConnectorState: async (id: string, key: string) => void calls.push(`put ${id} ${key}`),
        listConnectorState: async (id: string) => (calls.push(`list ${id}`), []),
        recordConnectionUse: async (id: string, use: { ok: boolean }) => void calls.push(`use ${id} ${use.ok}`),
      },
      getConnectorScope: async (id: string, scope: string) => (calls.push(`scope ${id} ${scope}`), { invoke: async () => undefined }),
      getConnectorAttachments: async (id: string, scope: string) => (calls.push(`attachments ${id} ${scope}`), {}),
    } as unknown as ScopeHost;
    return { h, calls };
  }

  it('binds the state, the uses and both scope doors to its connection id', async () => {
    const id = ulid();
    const scope = ulid();
    const { h, calls } = host(id);
    const door = firstPartyConnectionDoor(h, id, 'scrive', { fetch: async () => ({ ok: true, status: 200, text: async () => '', json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) }) });
    await door.state.get('k');
    const conn = await door.open(at);
    await conn.fetch('https://provider.test/');
    await conn.scope(scope);
    await conn.attachments(scope);
    expect(calls).toEqual([`get ${id} k`, `use ${id} true`, `scope ${id} ${scope}`, `attachments ${id} ${scope}`]);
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
    expect(calls).toEqual([`use ${id} true`, `use ${id} false`]);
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
