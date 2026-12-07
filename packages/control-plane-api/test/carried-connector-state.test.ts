import { describe, expect, it } from 'vitest';
import type { ConnectorCallResponse } from '@substrat-run/contracts';
import { CARRIED_STATE_LEASE_PREFIX, CarriedStateBusy, withCarriedState, type FirstPartyConnectionState } from '../src/index.js';

/**
 * A first-party connector's state carried in the call (#3377, D-73's state half): what the platform
 * reads into the call, when it refuses to make one, and which of the answered writes it applies.
 */

/** A connection's state as the host keeps it: compare-and-set and the fenced batch compare stored JSON. */
function connectionState(rows: Record<string, unknown> = {}) {
  const stored = new Map<string, unknown>(Object.entries(rows));
  const same = (key: string, expected: unknown) => (stored.has(key) ? JSON.stringify(stored.get(key)) === JSON.stringify(expected) : expected === undefined);
  const state: FirstPartyConnectionState = {
    get: async (key) => stored.get(key),
    put: async (key, value) => void stored.set(key, value),
    list: async (prefix = '') => [...stored].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => ({ key, value })),
    swap: async (key, expected, value) => (same(key, expected) ? (stored.set(key, value), true) : false),
    putFenced: async (fence, writes) => {
      if (!same(fence.key, fence.expected)) return false;
      for (const w of writes) stored.set(w.key, w.value);
      return true;
    },
  };
  return { state, stored };
}

const answer = (state: { key: string; value: unknown }[] = [], result: unknown = null): ConnectorCallResponse => ({ ok: true, result, state, uses: [] });
const LEASE = `${CARRIED_STATE_LEASE_PREFIX}scrive:dispatch:inst-1`;
const writing = { keys: ['scrive:dispatch:inst-1', 'scrive:withdrawn:inst-1'], lease: 'scrive:dispatch:inst-1' };

describe('connector state carried in the call (#3377)', () => {
  it('carries the rows a writing call names, applies the writes it may make, and gives its lease back', async () => {
    const { state, stored } = connectionState({
      'scrive:dispatch:inst-1': { documentId: 'doc-1' },
      'scrive:withdrawn:inst-1': null, // a tombstone is no row
      'scrive:dispatch:inst-2': { documentId: 'doc-2' }, // another instance's row is not carried
    });
    let carried: unknown;
    const response = await withCarriedState(state, writing, async (rows) => {
      carried = rows;
      // The lease is held while the call runs.
      expect(stored.get(LEASE)).toMatchObject({ holder: expect.any(String), until: expect.any(String) });
      return answer(
        [
          { key: 'scrive:dispatch:inst-1', value: { documentId: 'doc-3' } },
          { key: 'scrive:dispatch:inst-1:doc-1', value: { documentId: 'doc-1' } }, // under a carried key
          { key: 'scrive:withdrawn:inst-1', value: null }, // a delete
        ],
        'done',
      );
    });
    expect(carried).toEqual([{ key: 'scrive:dispatch:inst-1', value: { documentId: 'doc-1' } }]);
    // Applied, and taken off the answer: the caller is handed none to apply again.
    expect(response).toEqual(answer([], 'done'));
    expect(Object.fromEntries(stored)).toEqual({
      'scrive:dispatch:inst-1': { documentId: 'doc-3' },
      'scrive:dispatch:inst-1:doc-1': { documentId: 'doc-1' },
      'scrive:withdrawn:inst-1': null,
      'scrive:dispatch:inst-2': { documentId: 'doc-2' },
      [LEASE]: null,
    });
  });

  it('refuses a call whose rows another call holds, before reading or calling, and takes a lease that ran out', async () => {
    const live = { holder: 'other', until: new Date(Date.now() + 60_000).toISOString() };
    const { state, stored } = connectionState({ [LEASE]: live });
    let called = 0;
    const call = async () => {
      called += 1;
      return answer();
    };
    await expect(withCarriedState(state, writing, call)).rejects.toBeInstanceOf(CarriedStateBusy);
    expect(called).toBe(0);
    expect(stored.get(LEASE)).toEqual(live);

    stored.set(LEASE, { holder: 'other', until: new Date(Date.now() - 1).toISOString() });
    await withCarriedState(state, writing, call);
    expect(called).toBe(1);
  });

  it.each([
    ['a write to a row the call did not carry', writing, [{ key: 'scrive:dispatch:inst-2', value: {} }], /did not carry/],
    ['a write under a key that only shares its spelling', writing, [{ key: 'scrive:dispatch:inst-10', value: {} }], /did not carry/],
    ['a write answered to a read', { prefix: 'scrive:dispatch:' }, [{ key: 'scrive:dispatch:inst-1', value: {} }], /a read, which writes nothing/],
  ])('refuses %s, writing none of the answer', async (_, selection, writes, error) => {
    const { state, stored } = connectionState({ 'scrive:dispatch:inst-1': { documentId: 'doc-1' } });
    const before = JSON.stringify([...stored].filter(([key]) => !key.startsWith(CARRIED_STATE_LEASE_PREFIX)));
    await expect(withCarriedState(state, selection, async () => answer([{ key: 'scrive:dispatch:inst-1', value: { documentId: 'doc-9' } }, ...writes]))).rejects.toThrow(error);
    expect(JSON.stringify([...stored].filter(([key]) => !key.startsWith(CARRIED_STATE_LEASE_PREFIX)))).toBe(before);
    expect(stored.get(LEASE) ?? null).toBeNull();
  });

  it('writes nothing for a failed answer, a throw, or an answer that outlived its lease', async () => {
    const { state, stored } = connectionState({ 'scrive:dispatch:inst-1': { documentId: 'doc-1' } });
    const write = [{ key: 'scrive:dispatch:inst-1', value: { documentId: 'doc-9' } }];
    const failed: ConnectorCallResponse = { ok: false, refused: false, error: 'scrive answered 503', uses: [] };
    expect(await withCarriedState(state, writing, async () => failed)).toBe(failed);
    await expect(withCarriedState(state, writing, async () => Promise.reject(new Error('thrown')))).rejects.toThrow('thrown');
    // Another call took the lease over mid-call: the answer is not written over its work.
    await expect(
      withCarriedState(state, writing, async () => {
        stored.set(LEASE, { holder: 'taker', until: new Date(Date.now() + 60_000).toISOString() });
        return answer(write);
      }),
    ).rejects.toThrow(/passed to another call/);
    expect(stored.get('scrive:dispatch:inst-1')).toEqual({ documentId: 'doc-1' });
    // The taker's lease is left as it is.
    expect(stored.get(LEASE)).toMatchObject({ holder: 'taker' });
  });

  it('carries a read projected, and fails one that does not fit a call before calling', async () => {
    const { state } = connectionState({ 'scrive:dispatch:inst-1': { documentId: 'doc-1', webhookToken: 'secret-token' } });
    let carried: unknown;
    await withCarriedState(
      state,
      { prefix: 'scrive:dispatch:', project: (_key, value) => ({ ...(value as object), webhookToken: undefined }) },
      async (rows) => {
        carried = rows;
        return answer();
      },
    );
    expect(JSON.stringify(carried)).not.toContain('secret-token');

    const big = connectionState({ 'scrive:dispatch:inst-1': { blob: 'x'.repeat(600 * 1024) } });
    let called = false;
    await expect(
      withCarriedState(big.state, { prefix: 'scrive:dispatch:' }, async () => {
        called = true;
        return answer();
      }),
    ).rejects.toThrow(/does not fit one call/);
    expect(called).toBe(false);
    // A writing call carries its rows whole, by key.
    await expect(withCarriedState(state, { ...writing, prefix: 'scrive:' }, async () => answer())).rejects.toThrow(/names its rows by key/);
  });
});
