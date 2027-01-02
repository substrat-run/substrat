/**
 * RFC wire-signing follow-on 7, the flip: the pure halves of its gate. What a walk's ask reads (K-58
 * (c): there is no setting), how the cutover counts are tallied and judged (RFC §8), what admits the flip, and what
 * a script's own bundle must carry. The walk and the upload over a real fleet are in
 * `wire-readiness.test.ts`, beside the report that shows the same gate.
 */
import { describe, expect, it } from 'vitest';
import {
  readWireCounts,
  wireCountsCache,
  WIRE_COUNTS_TTL_MS,
  wireCutoverHolds,
  wireScriptCutoverHolds,
  wireCutoverTally,
  wireDownChannelAdmitted,
  wireCutoverWindowOf,
  wireDownChannelFor,
  WIRE_CUTOVER_WINDOW_DAYS,
  WIRE_DOWN_CHANNEL_HOLDS as H,
  type WireCountRow,
  type WireCounts,
} from '../src/wire-down-channel.js';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { PlatformActorId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { PLATFORM_ENTRY_MODULE } from '../src/platform-entry.js';
import { wireNonceStoreOf, wireSignedOnlyHolds, WIRE_SIGNED_ONLY_SCRIPT_HOLDS as S } from '../src/wire-upload.js';

/** The script most rows here are of, at the version it runs. */
const SCRIPT = { deploymentRef: 'acme', versionId: 'v2' };
const row = (outcome: string | null, legacy: string | null, count: number, extra: Partial<WireCountRow> = {}): WireCountRow => ({
  ...SCRIPT,
  outcome,
  reason: null,
  fault: null,
  legacy,
  count,
  ...extra,
});
const counts = (rows: WireCountRow[], over: Partial<WireCounts> = {}): WireCounts => ({ since: 'a', until: 'b', rows, sampled: false, complete: true, ...over });
const days = `in the last ${WIRE_CUTOVER_WINDOW_DAYS} days`;
const quiet = `no signed call accepted ${days}, so its counts say nothing about it`;

describe('what a walk asks of the down channel', () => {
  const actor = 'staff' as PlatformActorId;
  const admitted = (downChannel: 'dual' | 'signed-only' | null) =>
    ({ wireDownChannel: async () => ({ downChannel, adminId: '01JA01', at: '2026-12-01T00:00:00.000Z' }) }) as unknown as HostAdmin;
  // Every hold the forward move knows at once: lists that do not load, a refused window, unreadable counts.
  const worst = { routerKeys: 'not a key', platformKeys: '', cutoverWindowHours: 'a week' };

  it('the way back reads nothing and nothing holds it; asking nothing follows the record, and only an ask moves forward', async () => {
    const back = await wireDownChannelFor({ admin: admitted('signed-only'), actor, settings: worst, ask: 'dual', counts: { unread: H.unread } });
    expect(back).toMatchObject({ asked: 'dual', revert: true, verdict: { give: 'dual', held: [] } });
    // Nothing asked and nothing admitted: dual, with no read of the gate and nothing to say why.
    expect(await wireDownChannelFor({ admin: admitted('dual'), actor, settings: worst })).toEqual({ asked: 'dual', admitted: false, verdict: { give: 'dual', held: [] } });
    // Asking for the flip is judged: here by everything that holds it.
    const forward = await wireDownChannelFor({ admin: admitted('dual'), actor, settings: worst, ask: 'signed-only', counts: { unread: H.unread } });
    expect(forward.verdict.give).toBe('dual');
    expect(forward.verdict.give === 'dual' && forward.verdict.held.length).toBeGreaterThanOrEqual(3);
    // The environment's gate holds the forward move, and nothing else: not the way back, not a walk asking nothing.
    const gated = await wireDownChannelFor({ admin: admitted('dual'), actor, settings: {}, ask: 'signed-only' });
    expect(gated.verdict.give === 'dual' && gated.verdict.held[0]).toBe(H.forwardGate);
    const open = await wireDownChannelFor({ admin: admitted('dual'), actor, settings: { downChannel: 'signed-only' }, ask: 'signed-only' });
    expect(open.verdict.give === 'dual' && open.verdict.held).not.toContain(H.forwardGate);
    expect(back.verdict).toEqual({ give: 'dual', held: [] });
    // Admitted, a walk asking nothing keeps signed-only as far as the lists allow, and only the lists judge it.
    const kept = await wireDownChannelFor({ admin: admitted('signed-only'), actor, settings: worst });
    expect(kept).toMatchObject({ asked: 'signed-only', admitted: true });
    expect(kept.verdict.give === 'dual' && kept.verdict.held.some((h) => h.includes('refused'))).toBe(true);
    expect(kept.verdict.give === 'dual' && kept.verdict.held).not.toContain(H.forwardGate);
  });
});

describe('the cutover window setting', () => {
  it('is the week unset or empty, a whole number of hours up to the week, and refused as the week otherwise', () => {
    expect(WIRE_CUTOVER_WINDOW_DAYS * 24).toBe(168);
    for (const unset of [undefined, null, '', '  ']) expect(wireCutoverWindowOf(unset)).toEqual({ hours: 168 });
    expect(wireCutoverWindowOf(' 1 ')).toEqual({ hours: 1 });
    expect(wireCutoverWindowOf('168')).toEqual({ hours: 168 });
    for (const bad of ['0', '169', '1.5', '1h', '-1', 1]) expect(wireCutoverWindowOf(bad), String(bad)).toMatchObject({ hours: 168, refused: expect.stringContaining('WIRE_CUTOVER_WINDOW_HOURS') });
  });
});

describe('the cutover counts (RFC §8)', () => {
  it('hold nothing over signed traffic, and leave out the noise of clients that sent nothing', () => {
    const clean = counts([row('signed-accepted', 'valid', 12), row('refused', 'absent', 4, { reason: 'missing' })]);
    expect(wireCutoverTally(clean.rows)).toEqual({ signedAccepted: 12, legacyAccepted: 0, dualMismatch: 0, fault: 0, refused: 0, noise: 4, unknown: 0, legacyAcceptedByKind: { route: 0, call: 0, unknown: 0 } });
    expect([wireCutoverHolds(clean), wireScriptCutoverHolds(clean, SCRIPT)]).toEqual([[], []]);
  });

  it('name each kind of line that holds its own script and no other, a refusal read on its reason whatever its outcome', () => {
    const dirty = counts([
      row('signed-accepted', 'valid', 9),
      // An envelope missing beside a valid legacy credential: the router sent no signature. Not noise.
      row('legacy-accepted', 'valid', 2, { reason: 'missing' }),
      row('dual-mismatch', 'valid', 1),
      row('fault', 'valid', 3, { fault: 'no-nonce-store' }),
      row('refused', 'absent', 5, { reason: 'expired' }),
      row('throttled', 'valid', 1),
    ]);
    expect(wireScriptCutoverHolds(dirty, SCRIPT)).toEqual([
      `2 legacy acceptances ${days}`,
      `1 dual-mismatches ${days}`,
      `3 faults ${days}`,
      `7 refused envelopes outside client noise ${days}`,
      `1 lines of an outcome this control plane does not know ${days}`,
    ]);
    // The fleet is not held by one script's lines, nor is another script, or the same name at another
    // version (a push since, or the other environment's): their own lines are none, which holds each of
    // them only for saying nothing (K-58 (c), Q2).
    expect(wireCutoverHolds(dirty)).toEqual([]);
    for (const other of [{ ...SCRIPT, deploymentRef: 'tenant-a' }, { ...SCRIPT, versionId: 'v3' }]) expect(wireScriptCutoverHolds(dirty, other)).toEqual([quiet]);
    // With no version to match, every line under its name is its own.
    expect(wireScriptCutoverHolds(dirty, { ...SCRIPT, versionId: null })).toHaveLength(5);
  });

  it('hold the flip with no signed traffic, counts that are estimated or cut short, and counts it could not read', async () => {
    expect(wireCutoverHolds(counts([row('refused', 'absent', 4, { reason: 'missing' })]))).toEqual([H.noSigned]);
    const partial = counts([row('signed-accepted', 'valid', 1)], { sampled: true, complete: false });
    expect([wireCutoverHolds(partial), wireScriptCutoverHolds(partial, SCRIPT)]).toEqual([[H.sampled, H.incomplete], [H.sampled, H.incomplete]]);
    expect(await readWireCounts(undefined, new Date())).toEqual({ unread: H.noReader });
    const failing = await readWireCounts(async () => {
      throw new Error('upstream said something');
    }, new Date());
    expect(failing).toEqual({ unread: H.unread });
    expect([wireCutoverHolds(failing), wireScriptCutoverHolds(failing, SCRIPT)]).toEqual([[H.unread], [H.unread]]);
    // The log store client's failures say their kind, and never the store's own text.
    const kinds: [ControlPlaneError, string][] = [
      [new ControlPlaneError(504, 'the log store timed out answering this query — try a shorter window'), `${H.unread}: the log store timed out`],
      [new ControlPlaneError(503, 'the log store is busy — try again shortly'), `${H.unread}: the log store was busy`],
      [new ControlPlaneError(502, 'the log store refused the query (HTTP 400): filter key deploymentRef echoed'), `${H.unread}: the log store refused the query (HTTP 400)`],
    ];
    for (const [error, reason] of kinds) {
      const read = await readWireCounts(async () => {
        throw error;
      }, new Date());
      expect(read).toEqual({ unread: reason });
    }
  });

  it('are read over the window ending now, hour by hour and added up; an hour still estimated is read in halves, down to a floor', async () => {
    const now = new Date('2026-12-07T00:00:00.000Z');
    const minutes: number[] = [];
    const read = await readWireCounts(async (w) => (minutes.push((Date.parse(w.until) - Date.parse(w.since)) / 60_000), counts([row('signed-accepted', 'valid', 1)], w)), now);
    expect(minutes).toEqual(Array(WIRE_CUTOVER_WINDOW_DAYS * 24).fill(60));
    expect(wireCutoverTally((read as WireCounts).rows).signedAccepted).toBe(WIRE_CUTOVER_WINDOW_DAYS * 24);
    const split = (over: number) => async (w: { since: string; until: string }) => counts([row('signed-accepted', 'valid', 1)], { ...w, sampled: Date.parse(w.until) - Date.parse(w.since) > over * 60_000 });
    const halves = await readWireCounts(split(30), now, 1);
    expect(halves).toMatchObject({ sampled: false, rows: [{ count: 1 }, { count: 1 }] });
    expect(await readWireCounts(split(5), now, 1)).toMatchObject({ sampled: true });
    expect(read).toMatchObject({ until: now.toISOString(), since: new Date(now.getTime() - WIRE_CUTOVER_WINDOW_DAYS * 86_400_000).toISOString() });
    // A shorter window is read, and named, in hours.
    const hour = await readWireCounts(async (w) => counts([], w), now, 1);
    expect(hour).toMatchObject({ since: new Date(now.getTime() - 3_600_000).toISOString() });
    expect(wireScriptCutoverHolds(counts([row('signed-accepted', 'valid', 1), row('legacy-accepted', 'valid', 2)]), SCRIPT, 1)).toEqual(['2 legacy acceptances in the last 1 hour']);
  });
});

describe('the counts an isolate keeps', () => {
  it('are read once a window within five minutes, again after, a failed read every time, and each window apart', async () => {
    let at = 0;
    let reads = 0;
    const cache = wireCountsCache({ now: () => at });
    const load = <T extends object>(value: T) => async () => (reads++, value);
    const first = counts([row('signed-accepted', 'valid', 1)]);
    expect(await cache.read(['fleet', 24], load(first))).toBe(first);
    at = WIRE_COUNTS_TTL_MS - 1;
    expect(await cache.read(['fleet', 24], load(counts([])))).toBe(first);
    expect(reads).toBe(1);
    // Another window is its own read.
    expect(await cache.read(['fleet', 1], load(counts([])))).not.toBe(first);
    at = WIRE_COUNTS_TTL_MS;
    const fresh = counts([]);
    expect(await cache.read(['fleet', 24], load(fresh))).toBe(fresh);
    expect(reads).toBe(3);
    // The log store busy is not kept: the next pass reads again.
    const unread = { unread: `${H.unread}: the log store was busy` };
    expect(await cache.read(['traffic', 24, ['acme']], load(unread))).toBe(unread);
    expect(await cache.read(['traffic', 24, ['acme']], load(first))).toBe(first);
    expect(reads).toBe(5);
    // Two requests missed the same window: the one that fails last leaves the counts the other kept.
    let fail!: (value: typeof unread) => void;
    const failing = cache.read(['traffic', 24, ['beta']], () => new Promise<typeof unread>((resolve) => (fail = resolve)));
    expect(await cache.read(['traffic', 24, ['beta']], load(first))).toBe(first);
    fail(unread);
    expect(await failing).toBe(unread);
    expect(await cache.read(['traffic', 24, ['beta']], load(fresh))).toBe(first);
    expect(WIRE_COUNTS_TTL_MS).toBe(300_000);
    // Past its size, the oldest window goes first.
    const one = wireCountsCache({ max: 1, now: () => 0 });
    await one.read(['fleet', 1], load(first));
    await one.read(['fleet', 2], load(first));
    expect(await one.read(['fleet', 1], load(fresh))).toBe(fresh);
  });
});

describe('the flip admitted by a walk', () => {
  const record = (downChannel: 'dual' | 'signed-only' | null) => ({ wireDownChannel: async () => ({ downChannel, adminId: '01JA01', at: '2026-12-01T00:00:00.000Z' }) });
  it('is the down channel’s own record, never the admin log; it fails closed', async () => {
    const actor = 'staff' as PlatformActorId;
    expect(await wireDownChannelAdmitted(record('signed-only'), actor)).toBe(true);
    expect(await wireDownChannelAdmitted(record('dual'), actor)).toBe(false);
    // A refused pass, or one written before the flip existed, names no state.
    expect(await wireDownChannelAdmitted(record(null), actor)).toBe(false);
    expect(await wireDownChannelAdmitted({ wireDownChannel: async () => null }, actor)).toBe(false);
    expect(await wireDownChannelAdmitted({}, actor)).toBe(false);
  });
});

describe('what a script’s own bundle must carry for signed-only', () => {
  const kind = 'application/javascript+module';
  const mod = (name: string, text: string) => ({ name, content: new TextEncoder().encode(text), contentType: kind });
  const claim = 'class Host { async claimWireNonceLocal(_tenant, scopeId, nonce, until) { return true; } }';
  const ddl = "const ddl = 'CREATE TABLE IF NOT EXISTS _substrat_wire_nonces (nonce TEXT)';";
  const registers = "globalThis[Symbol.for('substrat.scope-sweep-host')] = () => new Host();";
  const host = [claim, ddl, registers].join('\n');

  it('the nonce store is read from the vertical’s own modules, all three marks, never from the platform’s entry', () => {
    expect(wireNonceStoreOf([mod('worker.js', host)])).toBe(true);
    // Wrangler may split a bundle: the marks need not share a module.
    expect(wireNonceStoreOf([mod('worker.js', registers), mod('chunk.js', `${claim}\n${ddl}`)])).toBe(true);
    for (const missing of [claim, ddl, registers]) expect(wireNonceStoreOf([mod('worker.js', host.replace(missing, ''))]), missing).toBe(false);
    // What every bundle that imports contracts and kernel carries: the method’s name in a comment, the table’s in a list.
    const named = "/** Kept by `claimWireNonceLocal` on the scope host. */ const NAMES = ['_substrat_wire_nonces'];";
    expect(wireNonceStoreOf([mod('worker.js', `${named}\n${registers}`)])).toBe(false);
    expect(wireNonceStoreOf([mod('worker.js', `${named}\n${registers}\n${claim}`)])).toBe(false);
    expect(wireNonceStoreOf([mod('worker.js', `${registers}\nhost.claimWireNonceLocal(tenant, scope, nonce, until);\n${ddl}`)])).toBe(false);
    expect(wireNonceStoreOf([mod(PLATFORM_ENTRY_MODULE, host), mod('worker.js', 'export default {}')])).toBe(false);
    expect(wireNonceStoreOf([{ name: 'data.txt', content: new TextEncoder().encode(host), contentType: 'text/plain' }])).toBe(false);
  });

  it('an entry that verifies version 2, one that verifies the stream marker, and the nonce store; a version 1 entry is held', () => {
    expect(wireSignedOnlyHolds({ envelope: 2, streamMarker: 1, nonceStore: 1 })).toEqual([]);
    // It refuses the signers' version 2 as malformed: the shared credential is all that serves it.
    expect(wireSignedOnlyHolds({ envelope: 1, streamMarker: 1, nonceStore: 1 })).toEqual([S.versionOne]);
    expect(wireSignedOnlyHolds({ envelope: null })).toEqual([S.envelope, S.streamMarker, S.nonceStore]);
    expect(wireSignedOnlyHolds({ envelope: 2, streamMarker: 1 })).toEqual([S.nonceStore]);
  });
});
