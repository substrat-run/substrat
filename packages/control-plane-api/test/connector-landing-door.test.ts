import { describe, expect, it } from 'vitest';
import { mintConnectorCallNonce } from '@substrat-run/contracts';
import { closeLandingDoor, landThroughDoor, openLandingDoor, type FirstPartyConnectionState, type LandingDoorTargets } from '../src/index.js';

/**
 * A reconcile's signed callback door (connector-scripts.md §5.1): what a landing through it reaches, and
 * every way one is refused before the scope. The router verified the token before any of this runs.
 */

function connectionState() {
  const stored = new Map<string, unknown>();
  const same = (key: string, expected: unknown) => (stored.has(key) ? JSON.stringify(stored.get(key)) === JSON.stringify(expected) : expected === undefined);
  const state: FirstPartyConnectionState = {
    get: async (key) => stored.get(key),
    put: async (key, value) => void stored.set(key, value),
    list: async (prefix = '') => [...stored].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    swap: async (key, expected, value) => (same(key, expected) ? (stored.set(key, value), true) : false),
    putFenced: async () => false,
  };
  return state;
}

const SCOPE = '01JZ0000000000000000SC0PE0';
const OTHER_SCOPE = '01JZ0000000000000000SC0PE1';
const T0 = Date.parse('2026-12-24T10:00:00Z');
const OP = 'protocol/record-signature';

/** A door opened for one call, the call's verified claims, and targets that record what reached the scope. */
async function world() {
  const state = connectionState();
  const id = mintConnectorCallNonce();
  await openLandingDoor(state, { id, scopeId: SCOPE, record: 'inst-1', operations: [OP], uploads: 1, until: T0 + 60_000 }, T0);
  const reached: unknown[] = [];
  const targets: LandingDoorTargets = {
    invoke: async (scope, operation, input) => {
      reached.push({ scope, operation, input });
      if ((input as { refuse?: boolean } | undefined)?.refuse) throw Object.assign(new Error('signature request is already cancelled: r1'), { status: 409, code: 'substrat.conflict' });
      return { recorded: true };
    },
    upload: async (scope, file) => (reached.push({ scope, file: file.filename, bytes: file.body.byteLength }), { id: 'att-1' }),
  };
  const verified = { script: 'substrat-connector-scrive', tenantId: '01JZ0000000000000000TENANT', scopeId: SCOPE, connectionId: '01JZ00000000000000C0NNECT0', record: 'inst-1', door: id };
  const invoke = (over: Record<string, unknown> = {}) => ({ door: id, record: 'inst-1', nonce: mintConnectorCallNonce(), kind: 'invoke', operation: OP, input: { requestId: 'r1' }, ...over });
  const upload = (over: Record<string, unknown> = {}) => ({
    door: id, record: 'inst-1', nonce: mintConnectorCallNonce(), kind: 'upload',
    entity: { entityType: 'protocol', entityId: 'inst-1' }, filename: 'signed.pdf', contentType: 'application/pdf', visibility: 'customer', length: 4, ...over,
  });
  const land = (landing: unknown, at = T0, bytes?: Uint8Array) => landThroughDoor(state, verified, landing, targets, { now: () => at, ...(bytes ? { bytes } : {}) });
  return { state, id, reached, verified, invoke, upload, land };
}

const PDF = new TextEncoder().encode('%PDF');

describe('a landing through the door (§5.1)', () => {
  it('invokes the operation as the door says, and a retry of the same landing lands once and is answered the same', async () => {
    const { land, invoke, reached } = await world();
    const once = invoke();
    expect(await land(once)).toEqual({ outcome: 'landed', result: { recorded: true } });
    expect(await land(once)).toEqual({ outcome: 'landed', result: { recorded: true } });
    expect(reached).toEqual([{ scope: SCOPE, operation: OP, input: { requestId: 'r1' } }]);
  });

  it("answers the scope's refusal in its own words, so the connector branches as in process", async () => {
    const { land, invoke } = await world();
    expect(await land(invoke({ input: { refuse: true } }))).toEqual({ outcome: 'failed', status: 409, message: 'signature request is already cancelled: r1', code: 'substrat.conflict' });
  });

  it('uploads one attachment to the door\u2019s scope, and refuses a second', async () => {
    const { land, upload, reached } = await world();
    expect(await land(upload(), T0, PDF)).toEqual({ outcome: 'landed', result: { id: 'att-1' } });
    expect(await land(upload(), T0, PDF)).toEqual({ outcome: 'refused', reason: 'uploads' });
    expect(reached).toEqual([{ scope: SCOPE, file: 'signed.pdf', bytes: 4 }]);
  });

  it.each([
    ['an attachment to another scope', (w: Awaited<ReturnType<typeof world>>) => w.land(w.upload({ scopeId: OTHER_SCOPE }), T0, PDF), 'scope'],
    ['an invoke naming another scope', (w: Awaited<ReturnType<typeof world>>) => w.land(w.invoke({ scopeId: OTHER_SCOPE })), 'scope'],
    ['an operation the door was not opened for', (w: Awaited<ReturnType<typeof world>>) => w.land(w.invoke({ operation: 'protocol/void' })), 'operation'],
    ['another record than the token names', (w: Awaited<ReturnType<typeof world>>) => w.land(w.invoke({ record: 'inst-2' })), 'door'],
    ['another door than the token names', (w: Awaited<ReturnType<typeof world>>) => w.land(w.invoke({ door: mintConnectorCallNonce() })), 'door'],
    ['a landing past the door\u2019s expiry', (w: Awaited<ReturnType<typeof world>>) => w.land(w.invoke(), T0 + 60_000), 'expired'],
    ['an upload whose bytes are not the length it declares', (w: Awaited<ReturnType<typeof world>>) => w.land(w.upload({ length: 9 }), T0, PDF), 'door'],
  ])('refuses %s, and reaches nothing', async (_, act, reason) => {
    const w = await world();
    expect(await act(w)).toEqual({ outcome: 'refused', reason });
    expect(w.reached).toEqual([]);
  });

  it('refuses every use once the call has answered, a retry of an answered landing included', async () => {
    const { state, id, land, invoke, reached } = await world();
    const once = invoke();
    await land(once);
    await closeLandingDoor(state, id);
    expect(await land(once)).toEqual({ outcome: 'refused', reason: 'closed' });
    expect(await land(invoke())).toEqual({ outcome: 'refused', reason: 'closed' });
    expect(reached).toHaveLength(1);
  });

  it('refuses a token verified for another scope than the door was opened in', async () => {
    const { state, verified, invoke } = await world();
    const targets = { invoke: async () => 'x', upload: async () => ({ id: 'x' }) };
    expect(await landThroughDoor(state, { ...verified, scopeId: OTHER_SCOPE }, invoke(), targets, { now: () => T0 })).toEqual({ outcome: 'refused', reason: 'scope' });
  });

  it('closes the door even when a burst of landings moves its row inside every read of the close', async () => {
    const { state, id, reached, land, invoke } = await world();
    // Each time the close reads the door, three landings fence on it before the close writes: a close that
    // swapped over what it read would lose every time and leave the door open after the call answered.
    let bursting = false;
    const busy: FirstPartyConnectionState = {
      ...state,
      get: async (key) => {
        const read = await state.get(key);
        if (key === `substrat:landing-door:${id}` && !bursting) {
          bursting = true;
          for (let i = 0; i < 3; i++) expect(await land(invoke())).toMatchObject({ outcome: 'landed' });
          bursting = false;
        }
        return read;
      },
    };
    await closeLandingDoor(busy, id);
    expect(reached.length).toBeGreaterThan(0);
    expect(await land(invoke())).toEqual({ outcome: 'refused', reason: 'closed' });
  });

  it.each([
    ['an invoke', 'invoke'],
    ['an upload', 'upload'],
  ] as const)('lands nothing for %s already past its read when the call answers', async (_, kind) => {
    const { state, id, reached, verified, invoke, upload } = await world();
    // The call answers (its door is closed) after the landing read the door open and claimed its nonce,
    // before it reaches the scope: the fence on the door row sees it.
    const racing: FirstPartyConnectionState = {
      ...state,
      swap: async (key, expected, value) => {
        const swapped = await state.swap(key, expected, value);
        if (swapped && expected === undefined && key.startsWith('substrat:landing-door:') && key.split(':').length === 4) await closeLandingDoor(state, id);
        return swapped;
      },
    };
    const targets: LandingDoorTargets = {
      invoke: async (...args) => (reached.push(args), null),
      upload: async (...args) => (reached.push(args), { id: 'att-1' }),
    };
    const landing = kind === 'invoke' ? invoke() : upload();
    const answer = await landThroughDoor(racing, verified, landing, targets, { now: () => T0, ...(kind === 'upload' ? { bytes: PDF } : {}) });
    expect(answer).toEqual({ outcome: 'refused', reason: 'closed' });
    expect(reached).toEqual([]);
  });
});
