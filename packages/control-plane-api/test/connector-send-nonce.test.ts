import { describe, expect, it } from 'vitest';
import { CONNECTOR_SEND_NONCE_PREFIX, mintConnectorCallNonce } from '@substrat-run/contracts';
import { claimConnectorNonce, closeConnectorNonce, consumeConnectorNonce, type FirstPartyConnectionState } from '../src/index.js';

/**
 * A send's nonce over a hop (connector-scripts.md §5.2): what the platform claims before the call, what
 * the script's door may consume, and every way a consume is refused.
 */

/** One connection's state as the host keeps it: compare-and-set compares stored JSON. */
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
  return { state, stored };
}

const DIGEST = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const T0 = Date.parse('2026-12-24T10:00:00Z');

async function claimed(windowMs = 150_000) {
  const conn = connectionState();
  const nonce = mintConnectorCallNonce();
  await claimConnectorNonce(conn.state, { nonce, digest: DIGEST, role: 'send' }, { now: () => T0, windowMs });
  return { ...conn, nonce };
}

describe('a send nonce over a hop (§5.2)', () => {
  it('is consumed once, and a replay of the same call is refused as spent', async () => {
    const { state, nonce } = await claimed();
    const ask = { nonce, digest: DIGEST, role: 'send' };
    expect(await consumeConnectorNonce(state, ask, { now: () => T0 + 1000 })).toEqual({ ok: true });
    expect(await consumeConnectorNonce(state, ask, { now: () => T0 + 2000 })).toEqual({ ok: false, reason: 'spent' });
  });

  it('is refused once its window has passed', async () => {
    const { state, nonce } = await claimed(10_000);
    expect(await consumeConnectorNonce(state, { nonce, digest: DIGEST, role: 'send' }, { now: () => T0 + 10_000 })).toEqual({ ok: false, reason: 'expired' });
  });

  it('is refused on another connection, whose state never held it', async () => {
    const { nonce } = await claimed();
    const other = connectionState();
    expect(await consumeConnectorNonce(other.state, { nonce, digest: DIGEST, role: 'send' }, { now: () => T0 })).toEqual({ ok: false, reason: 'unknown' });
  });

  it('is refused for another body or another role than it was claimed for, and stays claimed for its own', async () => {
    const { state, nonce } = await claimed();
    expect(await consumeConnectorNonce(state, { nonce, digest: OTHER, role: 'send' }, { now: () => T0 })).toEqual({ ok: false, reason: 'mismatch' });
    // The ask's role is a closed set: an operation no nonce is spent for does not parse.
    expect(await consumeConnectorNonce(state, { nonce, digest: DIGEST, role: 'probe' }, { now: () => T0 })).toEqual({ ok: false, reason: 'unknown' });
    expect(await consumeConnectorNonce(state, { nonce, digest: DIGEST, role: 'send' }, { now: () => T0 })).toEqual({ ok: true });
  });

  it('is refused once the call has answered, though the script never consumed it', async () => {
    const { state, nonce } = await claimed();
    await closeConnectorNonce(state, nonce);
    expect(await consumeConnectorNonce(state, { nonce, digest: DIGEST, role: 'send' }, { now: () => T0 })).toEqual({ ok: false, reason: 'spent' });
  });

  it('is never claimed twice, and the next claim removes records whose window passed', async () => {
    const { state, stored, nonce } = await claimed(10_000);
    await expect(claimConnectorNonce(state, { nonce, digest: DIGEST, role: 'send' }, { now: () => T0 })).rejects.toThrow(/on record already/);
    const next = mintConnectorCallNonce();
    await claimConnectorNonce(state, { nonce: next, digest: DIGEST, role: 'send' }, { now: () => T0 + 10_000 });
    const live = [...stored].filter(([, v]) => v !== null).map(([k]) => k);
    expect(live).toEqual([`${CONNECTOR_SEND_NONCE_PREFIX}${next}`]);
  });
});

describe('the reserved prefix and carried state', () => {
  it('a carried call that names the platform\u2019s rows is refused before anything is read or sent', async () => {
    const { withCarriedState } = await import('../src/index.js');
    const { state, nonce } = await claimed();
    let sent = false;
    const call = async () => {
      sent = true;
      return { ok: true as const, result: null, state: [], uses: [] };
    };
    await expect(withCarriedState(state, { keys: [`${CONNECTOR_SEND_NONCE_PREFIX}${nonce}`], lease: 'x' }, call)).rejects.toThrow(/platform's own rows/);
    await expect(withCarriedState(state, { prefix: '' }, call)).rejects.toThrow(/platform's own rows/);
    expect(sent).toBe(false);
  });
});
