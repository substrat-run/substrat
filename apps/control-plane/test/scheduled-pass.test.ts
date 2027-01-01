import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import worker from '../src/worker.js';
import {
  PASS_SUMMARY_DEAD_MS,
  PASS_UNCLOSED_OPERATION,
  SCHEDULED_PASS_CLAIM_MS,
  decideScheduledPass,
  releaseScheduledPassState,
  reportUnclosedPass,
  answerOf,
  type ScheduledPassState,
} from '../src/scheduled-pass.js';
import { warmControlPlane } from './do-warmup.js';

const MINUTE = 60_000;
const SLOT_EVERY_MS = 15 * MINUTE;

/** One pass at a time, each slot once (#4189): a slot delivered again beside a later one does nothing. */
describe('a claim on the scheduled pass', () => {
  const at = Date.parse('2026-12-10T20:00:28.000Z');
  const running = (from: number): ScheduledPassState => ({ slot: from, running: { holder: 'other', until: from + SCHEDULED_PASS_CLAIM_MS } });
  const ask = (state: ScheduledPassState | undefined, slot: number | null, now: number) => decideScheduledPass(state, { holder: 'me', slot, now }).claim;

  it.each([
    ['the first ever', undefined, at, at, 'claimed'],
    ['the next slot, after a pass that ended', { slot: at, running: null }, at + SLOT_EVERY_MS, at + SLOT_EVERY_MS, 'claimed'],
    ['the same slot again, after its pass ended', { slot: at, running: null }, at, at + 5 * MINUTE, 'slot-already-ran'],
    ['an older slot, after a newer one started', running(at), at - 5 * SLOT_EVERY_MS, at, 'slot-already-ran'],
    ['a newer slot, beside an older one that started first', running(at - SLOT_EVERY_MS), at, at - SLOT_EVERY_MS + 1, 'pass-running'],
    ['a delivery that names no slot, while one runs', running(at), null, at + MINUTE, 'pass-running'],
    // A pass that exhausted its isolate released nothing. It may have started half a minute late.
    ['the next slot, after a killed pass that started late', running(at + MINUTE / 2), at + SLOT_EVERY_MS, at + SLOT_EVERY_MS, 'claimed'],
  ] as const)('%s', (_, state, slot, now, claim) => {
    expect(ask(state as ScheduledPassState | undefined, slot, now)).toBe(claim);
  });
});

/** A pass that never released is told once by a later claim, and a pass that is only slow never is. */
describe('a claim over a pass that did not finish', () => {
  const t0 = Date.parse('2026-12-10T20:00:28.000Z');
  const claim = (state: ScheduledPassState | undefined, now: number) => decideScheduledPass(state, { holder: 'next', slot: now, now });
  const started = (at: number): ScheduledPassState => ({ slot: at, running: { holder: 'first', until: at + SCHEDULED_PASS_CLAIM_MS, startedAt: at } });

  it('a pass that ended normally says nothing, on this claim or any after', () => {
    const released = { ...started(t0), running: null };
    expect(claim(released, t0 + SLOT_EVERY_MS).unclosedSince).toBeNull();
    expect(claim(undefined, t0).unclosedSince).toBeNull();
  });

  it('a pass still inside its claim is running, not cut', () => {
    const answer = claim(started(t0), t0 + 11 * MINUTE);
    expect(answer.claim).toBe('pass-running');
    expect(answer.unclosedSince).toBeNull();
  });

  it('a pass past its claim but not yet dead is carried, then told once by the claim after, then cleared', () => {
    // The next slot arrives 15 minutes on: Cloudflare may still be running a pass that started late.
    const next = claim(started(t0), t0 + SLOT_EVERY_MS);
    expect(next.claim).toBe('claimed');
    expect(next.unclosedSince).toBeNull();
    expect(next.state.unclosed).toEqual([{ holder: 'first', startedAt: t0 }]);

    const released = { ...next.state, running: null };
    const told = claim(released, t0 + 2 * SLOT_EVERY_MS);
    expect(told.unclosedSince).toBe(t0);
    expect(told.state.unclosed).toBeUndefined();
    expect(claim({ ...told.state, running: null }, t0 + 3 * SLOT_EVERY_MS).unclosedSince).toBeNull();
  });

  it('a pass that outlived its claim and then ended, releasing, is never told', () => {
    const next = claim(started(t0), t0 + SLOT_EVERY_MS);
    const afterFirstEnded = releaseScheduledPassState(next.state, 'first')!;
    expect(afterFirstEnded.running?.holder).toBe('next');
    expect(afterFirstEnded.unclosed).toBeUndefined();
    expect(claim({ ...afterFirstEnded, running: null }, t0 + 2 * SLOT_EVERY_MS).unclosedSince).toBeNull();
    // The next pass's own release leaves another's mark alone.
    expect(releaseScheduledPassState(next.state, 'next')!.unclosed).toEqual([{ holder: 'first', startedAt: t0 }]);
  });

  it('answers the string without being asked for the object, and the caller takes either', () => {
    expect(answerOf('claimed')).toEqual({ claim: 'claimed', unclosedSince: null });
    expect(answerOf({ claim: 'pass-running', unclosedSince: null })).toEqual({ claim: 'pass-running', unclosedSince: null });
  });

  it('a pass whose start is long past is told by the first claim after it', () => {
    const answer = claim(started(t0), t0 + PASS_SUMMARY_DEAD_MS);
    expect(answer.unclosedSince).toBe(t0);
  });

  it('a value stored before startedAt was kept is read from its claim', () => {
    const old: ScheduledPassState = { slot: t0, running: { holder: 'first', until: t0 + SCHEDULED_PASS_CLAIM_MS } };
    expect(claim(old, t0 + PASS_SUMMARY_DEAD_MS).unclosedSince).toBe(t0);
  });
});

describe('telling of a pass that did not finish', () => {
  const actor = platformActorId.parse(ulid());
  const fakeAdmin = (rows: { at: string }[] = [], opts: { failRead?: boolean; failWrite?: boolean } = {}) => ({
    rows,
    listOpsFailures: async (_: unknown, f?: { since?: string }) => {
      if (opts.failRead) throw new Error('read down');
      return rows.filter((r) => !f?.since || r.at >= f.since) as never;
    },
    recordOpsFailure: async (e: { message: string }) => {
      if (opts.failWrite) throw new Error('write down');
      rows.push({ at: '2026-12-10T21:00:00.000Z', ...e } as never);
    },
  });
  const now = () => new Date('2026-12-10T21:00:00.000Z');

  it('writes one row and sends one mail, which names a deploy as a possible cause', async () => {
    const admin = fakeAdmin();
    const mail = vi.fn(async () => ({ status: 'sent' }));
    expect(await reportUnclosedPass({ unclosedSince: '2026-12-10T20:00:28.000Z', admin: admin as never, actor, mail, now })).toEqual({ result: 'reported', mailed: true });
    expect(admin.rows).toHaveLength(1);
    expect(admin.rows[0]).toMatchObject({ operation: PASS_UNCLOSED_OPERATION, message: expect.stringMatching(/did not report finishing.*or a deploy ended it/) });
    expect(mail).toHaveBeenCalledOnce();
  });

  it('says nothing more that UTC day, and again the next', async () => {
    const admin = fakeAdmin([{ at: '2026-12-10T00:30:00.000Z' }]);
    const mail = vi.fn(async () => ({ status: 'sent' }));
    expect(await reportUnclosedPass({ unclosedSince: 'x', admin: admin as never, actor, mail, now })).toMatchObject({ result: 'already-today' });
    expect(mail).not.toHaveBeenCalled();
    const tomorrow = () => new Date('2026-12-11T00:10:00.000Z');
    expect(await reportUnclosedPass({ unclosedSince: 'x', admin: admin as never, actor, mail, now: tomorrow })).toMatchObject({ result: 'reported' });
  });

  it('a mail that fails, a read that fails and a write that fails each leave the pass going', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const down = async () => { throw new Error('mail down'); };
    const failed = async () => ({ status: 'failed' });
    expect(await reportUnclosedPass({ unclosedSince: 'x', admin: fakeAdmin() as never, actor, mail: down, now })).toEqual({ result: 'reported', mailed: false });
    // The digest never throws: a failed send is an answer, and the last digest is then the retry.
    expect(await reportUnclosedPass({ unclosedSince: 'x', admin: fakeAdmin() as never, actor, mail: failed, now })).toEqual({ result: 'reported', mailed: false });
    expect(await reportUnclosedPass({ unclosedSince: 'x', admin: fakeAdmin([], { failRead: true }) as never, actor, mail: down, now })).toEqual({ result: 'not-recorded', mailed: false });
    expect(await reportUnclosedPass({ unclosedSince: 'x', admin: fakeAdmin([], { failWrite: true }) as never, actor, mail: down, now })).toEqual({ result: 'not-recorded', mailed: false });
  });
});

describe('the scheduled handler', () => {
  const staff = platformActorId.parse(ulid());
  const passes = async (since: string) =>
    (await new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE }).admin
      .listSweepRuns(staff, { kind: 'platform-request', unit: 'fleet', limit: 10 })).filter((r) => r.at >= since).length;
  const deliver = (scheduledTime: number, bindings: object = {}) =>
    worker.scheduled({ scheduledTime } as ScheduledController, { ...env, ...bindings } as never);
  const skips = (log: { mock: { calls: unknown[][] } }) =>
    log.mock.calls.map(([line]) => line).filter((line) => typeof line === 'string' && line.includes('"scheduledPass"'));

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
  });
  afterEach(() => void vi.restoreAllMocks());

  it('runs one pass for two slots delivered together, says so in one line, and runs the next slot', async () => {
    const log = vi.spyOn(console, 'log');
    const since = new Date().toISOString();
    const slot = Date.now();
    await Promise.all([deliver(slot), deliver(slot - 5 * SLOT_EVERY_MS)]);
    expect(await passes(since)).toBe(1);
    expect(skips(log)).toHaveLength(1);

    // Released when it ended, not when its claim would have.
    await deliver(slot + SLOT_EVERY_MS);
    expect(await passes(since)).toBe(2);
    expect(skips(log)).toHaveLength(1);
  });

  describe('an unclosed pass', () => {
    const admin = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE }).admin;
    const told = async (since: string) => (await admin().listOpsFailures(staff, { operation: PASS_UNCLOSED_OPERATION })).filter((r) => r.at >= since).length;
    const claimsOf = (unclosedSince: string | null) => ({
      PLATFORM_DRAIN_KICK: { idFromName: () => ({}), get: () => ({ claimScheduledPass: async () => ({ claim: 'claimed', unclosedSince }), releaseScheduledPass: async () => {} }) },
    });
    const cut = () => new Date(Date.now() - 20 * MINUTE).toISOString();
    /** What the staff address is sent, counting each message the transport takes; `failFirst` refuses the first. */
    const mailbox = (failFirst = false) => {
      const sent: { text?: string }[] = [];
      let calls = 0;
      const EMAIL = { send: async (m: { text?: string }) => { if (failFirst && calls++ === 0) throw new Error('mail down'); sent.push(m); return { delivered: [], messageId: `m${sent.length}` }; } };
      return { sent, EMAIL, STAFF_ALERT_EMAIL: 'ops@example.test' };
    };

    it('is told first, by one row and one mail over the whole pass, once a day; a clean claim tells nothing', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const since = new Date().toISOString();
      const clean = mailbox();
      await deliver(Date.now(), { ...claimsOf(null), ...clean });
      expect(await told(since)).toBe(0);
      expect(clean.sent).toHaveLength(0);

      const box = mailbox();
      const before = await passes(since);
      await deliver(Date.now(), { ...claimsOf(cut()), ...box });
      expect(await told(since)).toBe(1);
      expect(await passes(since)).toBe(before + 1);
      // The pass's own digest, at its end, does not name the row again.
      expect(box.sent).toHaveLength(1);

      await deliver(Date.now(), { ...claimsOf(cut()), ...box });
      expect(await told(since)).toBe(1);
    });
  });

  it('closes a change whose outcome was never written on the first pass of an hour, not on the others', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { admin } = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const operationId = ulid();
    const [tenant, scope] = [tenantId.parse(ulid()), scopeId.parse(ulid())];
    const point = { id: ulid(), takenAt: '2026-12-29T10:00:00.000Z' };
    await admin.recordIssuerRewind(staff, { change: 'rewind', tenantId: tenant, scopeId: scope, operationId, phase: 'intent', point, undo: point, note: 'n' });
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * MINUTE).toISOString();
    await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_, state) => {
      state.storage.sql.exec('UPDATE _substrat_admin_log SET at = ? WHERE scope_id = ?', twoHoursAgo, scope);
    });
    const phases = async () => (await admin.auditLog(staff, { tenantId: tenant, scopeId: scope, action: ['rewindIssuer'] })).map((r) => (r.after as { phase: string }).phase);
    // Slots ahead of every other test's: a slot older than the last one run does nothing.
    const hour = (Math.ceil(Date.now() / (60 * MINUTE)) + 2) * 60 * MINUTE;
    for (const quarter of [1, 2, 3]) await deliver(hour + quarter * SLOT_EVERY_MS);
    expect(await phases()).toEqual(['intent']);
    await deliver(hour + 4 * SLOT_EVERY_MS);
    expect(await phases()).toEqual(['intent', 'unknown']);
  });

  it('runs the pass when the claim cannot be asked for', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const since = new Date().toISOString();
    const down = async () => { throw new Error('unreachable'); };
    const PLATFORM_DRAIN_KICK = { idFromName: () => ({}), get: () => ({ claimScheduledPass: down, releaseScheduledPass: down }) };
    await deliver(Date.now(), { PLATFORM_DRAIN_KICK });
    expect(await passes(since)).toBe(1);
  });
});
