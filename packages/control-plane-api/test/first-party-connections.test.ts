import { describe, expect, it } from 'vitest';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import { firstPartyConnectionDoor } from '../src/first-party-connections.js';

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

  it('refuses to open any connection but its own, and an id that is none', async () => {
    const { h } = host(ulid());
    await expect(firstPartyConnectionDoor(h, ulid(), 'scrive', { fetch: async () => { throw new Error('unused'); } }).open(at)).rejects.toThrow(
      /binding names connection .*, but the live 'scrive' connection/,
    );
    expect(() => firstPartyConnectionDoor(h, 'not-an-id', 'scrive', { fetch: async () => { throw new Error('unused'); } })).toThrow();
  });
});
