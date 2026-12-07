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
    ['a write answered to a read', { prefix: 'scrive:dispatch:' }, [], /a read, which writes nothing/],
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

  // A call that holds no lease writes by compare and swap over what it was carried (Stripe's reconcile).
  it('applies the swaps a call answers over the rows it carried, holding no lease, and drops one that lost', async () => {
    const { state, stored } = connectionState({
      'stripe:checkout:c1': { landed: null },
      'stripe:checkout:c2': { landed: null },
      'stripe:checkout:c4': null, // a tombstone, carried as no row
    });
    const keys = ['stripe:checkout:c1', 'stripe:checkout:c2', 'stripe:checkout:c3', 'stripe:checkout:c4'];
    const response = await withCarriedState(state, { keys }, async (rows) => {
      expect(rows).toEqual([
        { key: 'stripe:checkout:c1', value: { landed: null } },
        { key: 'stripe:checkout:c2', value: { landed: null } },
      ]);
      // Moved by another writer while the call ran: its swap loses, and the mover's row stands.
      stored.set('stripe:checkout:c2', { landed: 'paid' });
      return {
        ...answer([], 'done'),
        swaps: [
          { key: 'stripe:checkout:c1', expected: { landed: null }, value: { landed: 'open' } },
          { key: 'stripe:checkout:c2', expected: { landed: null }, value: { landed: 'open' } },
          { key: 'stripe:checkout:c3', expected: null, value: { landed: 'open' } },
          { key: 'stripe:checkout:c4', expected: null, value: { landed: 'open' } },
        ],
      };
    });
    expect(response).toEqual(answer([], 'done'));
    expect(Object.fromEntries(stored)).toEqual({
      'stripe:checkout:c1': { landed: 'open' },
      'stripe:checkout:c2': { landed: 'paid' },
      'stripe:checkout:c3': { landed: 'open' },
      'stripe:checkout:c4': { landed: 'open' },
    });
  });

  it.each([
    ['a swap answered under a lease', writing, [], /writes by put, fenced on it/],
    ['a swap beside a plain write', { keys: ['scrive:dispatch:inst-1'] }, [{ key: 'scrive:dispatch:inst-1', value: {} }], /compare and swap alone/],
    ['a swap of a row the call did not carry', { keys: ['scrive:dispatch:inst-2'] }, [], /did not carry/],
    ['a swap answered to a projected read', { prefix: 'scrive:dispatch:', project: (_key: string, value: unknown) => value }, [], /projected read writes nothing/],
  ])('refuses %s, applying none of the answer', async (_, selection, writes, error) => {
    const { state, stored } = connectionState({ 'scrive:dispatch:inst-1': { documentId: 'doc-1' } });
    const swaps = [{ key: 'scrive:dispatch:inst-1', expected: { documentId: 'doc-1' }, value: { documentId: 'doc-9' } }];
    await expect(withCarriedState(state, selection, async () => ({ ...answer(writes), swaps }))).rejects.toThrow(error);
    expect(stored.get('scrive:dispatch:inst-1')).toEqual({ documentId: 'doc-1' });
    expect(stored.get(LEASE) ?? null).toBeNull();
  });

  // Stripe's reconcile handed no door into its scope (#3377): the call answers what it lands, and the rows it decided it against.
  const ROW = 'stripe:checkout:c1';
  const BINDING = 'stripe:binding:s1';
  const landedRows = () => ({ [ROW]: { landed: null }, [BINDING]: { operation: 'shop/record-payment' } });
  const landingAnswer = (over: Record<string, unknown> = {}): ConnectorCallResponse =>
    ({
      ...answer([], 'done'),
      swaps: [{ key: ROW, expected: { landed: null }, value: { landed: 'paid' } }],
      land: [
        { operation: 'shop/record-payment', input: { status: 'paid' } },
        { operation: 'shop/notify', input: { n: 1 } },
      ],
      holds: [
        { key: ROW, expected: { landed: null } },
        { key: BINDING, expected: { operation: 'shop/record-payment' } },
      ],
      ...over,
    }) as ConnectorCallResponse;
  const landingDoor = (log: string[], fail?: string) => ({
    scope: async () => ({
      invoke: async (operation: string) => {
        log.push(operation);
        if (operation === fail) throw new Error(`${operation} refused`);
        return { ok: true };
      },
    }),
  });

  it('checks the rows an answer holds, lands what it answers in order as the connection, then applies its swaps', async () => {
    const { state, stored } = connectionState(landedRows());
    const log: string[] = [];
    const logged: FirstPartyConnectionState = {
      ...state,
      swap: async (key, expected, value) => {
        log.push(`swap ${key}`);
        return state.swap(key, expected, value);
      },
    };
    const response = await withCarriedState(logged, { keys: [ROW, BINDING] }, async () => landingAnswer(), { landing: landingDoor(log) });
    // Landed and taken off the answer: the caller is handed nothing to land again.
    expect(response).toEqual(answer([], 'done'));
    expect(log).toEqual(['shop/record-payment', 'shop/notify', `swap ${ROW}`]);
    expect(stored.get(ROW)).toEqual({ landed: 'paid' });
  });

  it.each([
    ['a held row that moved while the call ran', {}, (stored: Map<string, unknown>) => void stored.set(BINDING, null), true, /stripe:binding:s1' moved while the call ran/, []],
    ['a landing answered to a call handed no door to land it', {}, () => {}, false, /lands nothing; nothing was landed or written/, []],
    ['a hold on a row the call did not carry', { holds: [{ key: 'stripe:binding:s2', expected: null }] }, () => {}, true, /did not carry/, []],
    ['a landing that fails, stopping the rest', {}, () => {}, 'shop/record-payment', /record-payment refused/, ['shop/record-payment']],
  ] as const)('refuses %s, writing nothing', async (_, over, during, door, error, invoked) => {
    const { state, stored } = connectionState(landedRows());
    const log: string[] = [];
    const io = door === false ? {} : { landing: landingDoor(log, door === true ? undefined : door) };
    const call = async () => {
      during(stored);
      return landingAnswer(over);
    };
    await expect(withCarriedState(state, { keys: [ROW, BINDING] }, call, io)).rejects.toThrow(error);
    expect(log).toEqual(invoked);
    expect(stored.get(ROW)).toEqual({ landed: null });
  });

  it('lands through a bound operation named past 200 characters, as the binding admitted it', async () => {
    const long = `shop/${'record_payment_'.repeat(16)}`;
    expect(long.length).toBeGreaterThan(200);
    const { state, stored } = connectionState({ [ROW]: { landed: null }, [BINDING]: { operation: long } });
    const log: string[] = [];
    const answered = landingAnswer({
      land: [{ operation: long, input: { status: 'paid' } }],
      holds: [
        { key: ROW, expected: { landed: null } },
        { key: BINDING, expected: { operation: long } },
      ],
    });
    await withCarriedState(state, { keys: [ROW, BINDING] }, async () => answered, { landing: landingDoor(log) });
    expect(log).toEqual([long]);
    expect(stored.get(ROW)).toEqual({ landed: 'paid' });
  });

  it('checks the rows held again once the scope is open, just before each landing', async () => {
    const { state, stored } = connectionState(landedRows());
    const log: string[] = [];
    const door = landingDoor(log);
    // Unbound while the scope was being opened, after the first check passed.
    const opening = {
      scope: async () => {
        stored.set(BINDING, null);
        return door.scope();
      },
    };
    await expect(withCarriedState(state, { keys: [ROW, BINDING] }, async () => landingAnswer(), { landing: opening })).rejects.toThrow(/moved while the call ran/);
    expect(log).toEqual([]);
    expect(stored.get(ROW)).toEqual({ landed: null });
  });

  it('refuses a landing answered to a projected read', async () => {
    const { state } = connectionState(landedRows());
    const projected = { prefix: 'stripe:', project: (_key: string, value: unknown) => value };
    await expect(withCarriedState(state, projected, async () => landingAnswer({ swaps: [] }), { landing: landingDoor([]) })).rejects.toThrow(/projected read lands nothing/);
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
