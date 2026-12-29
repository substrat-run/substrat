import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { CopyJobDo } from '../src/copy-job-do.js';
import type { TestCopyJob } from './worker.js';

/**
 * #2450 step 2 on workerd: the object a background copy runs in. It stores the job, runs one step
 * per alarm until the job is no longer copying, and keeps a finished job for the route to read. A
 * cancel or forget that lands during a step stops that step and waits for it before it acts. The
 * alarms fire by themselves, as in production, so each case waits for what it asserts.
 */
type Stub = DurableObjectStub & CopyJobDo<TestCopyJob>;
const stubOf = (ns: DurableObjectNamespace, name: string) => ns.get(ns.idFromName(name)) as unknown as Stub;
const job = (over: Partial<TestCopyJob> = {}): TestCopyJob =>
  ({ status: 'copying', nextDelayMs: 0, updatedAt: Date.now(), steps: 0, target: 3, ...over });
const poll = async <T>(read: () => Promise<T>, ok: (v: T) => boolean, withinMs = 4_000): Promise<T> => {
  const deadline = Date.now() + withinMs;
  while (Date.now() < deadline) {
    const v = await read();
    if (ok(v)) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  const v = await read();
  if (ok(v)) return v;
  throw new Error(`never came to pass; last read ${JSON.stringify(v)}`);
};
const until = (stub: Stub, ok: (j: TestCopyJob | null) => boolean, withinMs?: number) => poll(() => stub.get(), ok, withinMs);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * How long until the alarm, once one is set in the future: the retry a step that threw scheduled. A
 * start's alarm is set to now, so it is never in the future, and a job that throws never gets to done.
 */
const retryIn = (stub: Stub) => poll(
  () => runInDurableObject(stub, async (_o, state) => ((await state.storage.getAlarm()) ?? 0) - Date.now()),
  (ms) => ms > 0,
);
/**
 * Change a stored record's fields: where a case needs a step to stop throwing or a hold to have run out,
 * it says so here, rather than racing a few milliseconds of wall clock that a loaded runner overshoots.
 */
const patch = (stub: Stub, key: 'job' | 'mark', fields: object) => runInDurableObject(stub, async (_o, state) => {
  await state.storage.put(key, { ...(await state.storage.get<object>(key)), ...fields });
});

describe('defineCopyJobDO (#2450 step 2)', () => {
  it('starts once, steps by alarm until done, and keeps the finished job', async () => {
    const stub = stubOf(env.COPY_JOB_TEST, `run-${crypto.randomUUID()}`);
    const started = await stub.start(job());
    expect(await stub.start(job({ target: 99 }))).toMatchObject({ target: 3 });
    expect(started.status).toBe('copying');
    // Three alarms in a row, each a turn of a loaded runner: up to 10 s for them, and the wait ends
    // the moment the job stops copying, so a job that failed is red at once rather than at the bound.
    expect(await until(stub, (j) => j?.status !== 'copying', 10_000)).toMatchObject({ status: 'done', steps: 3 });
    await sleep(30);
    // Kept for its 60 s retention: still there to read.
    expect(await stub.get()).toMatchObject({ status: 'done', steps: 3 });
  }, 20_000); // twice the wait above, so the wait's own message is what a slow run reports

  it('a job of many steps with no wait between them runs every one: a next alarm is always set later than the one running', async () => {
    // Each step asks for the next at once, and each next alarm is set later than the one running.
    const stub = stubOf(env.COPY_JOB_TEST, `steps-${crypto.randomUUID()}`);
    await stub.start(job({ target: 40 }));
    expect(await until(stub, (j) => j?.status !== 'copying', 8_000)).toMatchObject({ status: 'done', steps: 40 });
  }, 16_000); // twice the wait above, so the wait's own message is what a slow run reports

  it('a step that throws is retried later, and the job is not lost', async () => {
    const stub = stubOf(env.COPY_JOB_TEST, `throw-${crypto.randomUUID()}`);
    await stub.start(job({ target: 1, throwUntil: Date.now() + 60_000 }));
    // The first step threw: its retry is the default 30 s out, and the job is still there.
    expect(await retryIn(stub)).toBeGreaterThan(20_000);
    expect(await stub.get()).toMatchObject({ status: 'copying', steps: 0 });
    await patch(stub, 'job', { throwUntil: undefined });
    // Run the retry now rather than wait for it.
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await until(stub, (j) => j?.status === 'done')).toMatchObject({ status: 'done', steps: 1 });
  });

  it('the wait after a step that threw is the config\'s when it gives one', async () => {
    // 40 ms here, where the default (above) waits 30 s for an alarm the test has to run itself.
    // Kept 60 s once done, so the retried job is still there to read however late the test looks.
    const stub = stubOf(env.COPY_JOB_RETRY, `threw-short-${crypto.randomUUID()}`);
    await stub.start(job({ target: 1, throwUntil: Date.now() + 60_000 }));
    expect(await retryIn(stub)).toBeLessThanOrEqual(40);
    await patch(stub, 'job', { throwUntil: undefined });
    // The retry fires by itself.
    expect(await until(stub, (j) => j?.status !== 'copying')).toMatchObject({ status: 'done', steps: 1 });
  });

  it('a cancel stops the step in flight and waits for it: its answer lands first, then the job is cancelled, and no later step runs', async () => {
    const stub = stubOf(env.COPY_JOB_TEST, `cancel-${crypto.randomUUID()}`);
    // A step held for a minute, which only a stop ends early.
    await stub.start(job({ holdMs: 60_000 }));
    await sleep(20);
    const asked = Date.now();
    const cancelled = await stub.cancel();
    // Answered once the step had stopped and written where it got to, long before its hold ran out:
    // nothing the step does follows the cancel's answer, and the caller's own fields stay.
    expect(Date.now() - asked).toBeLessThan(5_000);
    expect(cancelled).toMatchObject({ status: 'cancelled', steps: 1, stoppedEarly: true, target: 3 });
    await sleep(100);
    expect(await stub.get()).toMatchObject({ status: 'cancelled', steps: 1 });
    // A cancel of a job no longer copying changes nothing.
    expect(await stub.cancel()).toMatchObject({ status: 'cancelled', steps: 1 });
  });

  it('forget stops the step in flight and waits for it, then drops the job and its alarm', async () => {
    const stub = stubOf(env.COPY_JOB_TEST, `forget-${crypto.randomUUID()}`);
    await stub.start(job({ holdMs: 60_000 }));
    await sleep(20);
    const asked = Date.now();
    await stub.forget();
    expect(Date.now() - asked).toBeLessThan(5_000);
    expect(await stub.get()).toBeNull();
    await sleep(100);
    expect(await stub.get()).toBeNull();
    expect(await runDurableObjectAlarm(stub)).toBe(false);
    // The step has really ended: a job started now runs at once, where a step still holding its
    // alarm would keep the new one waiting for the rest of the minute.
    await stub.start(job({ target: 1, name: 'after' }));
    expect(await until(stub, (j) => j?.status === 'done')).toMatchObject({ name: 'after', steps: 1 });
  });

  it('a step of a job forgotten and started again under the same id writes nothing over the new job', async () => {
    // What a newer push does to a preview's job: settle it (cancel, forget), then start its own.
    const stub = stubOf(env.COPY_JOB_TEST, `restart-${crypto.randomUUID()}`);
    await stub.start(job({ holdMs: 80, name: 'old' }));
    await sleep(20);
    await stub.forget();
    await stub.start(job({ target: 2, name: 'new' }));
    // The old step's answer (`old`, one step of three) is dropped: the new job runs its own steps.
    expect(await until(stub, (j) => j?.status === 'done')).toMatchObject({ name: 'new', steps: 2 });
  });

  it('a step that throws while its job is replaced does not move the new job\'s alarm', async () => {
    const stub = stubOf(env.COPY_JOB_TEST, `restart-throw-${crypto.randomUUID()}`);
    await stub.start(job({ holdMs: 80, throwUntil: Date.now() + 60_000, name: 'old' }));
    await sleep(20);
    await stub.forget();
    await stub.start(job({ target: 1, name: 'new' }));
    // Its retry would land 30 s out, over the alarm the new start set to now.
    expect(await until(stub, (j) => j?.status === 'done')).toMatchObject({ name: 'new', steps: 1 });
  });

  it('a step that throws after a cancel leaves the cancel its retention alarm', async () => {
    const stub = stubOf(env.COPY_JOB_SHORT, `cancel-throw-${crypto.randomUUID()}`);
    await stub.start(job({ holdMs: 80, throwUntil: Date.now() + 60_000 }));
    await sleep(20);
    expect((await stub.cancel())?.status).toBe('cancelled');
    // Kept for its 30 ms retention, then deleted: the step's 30 s retry does not replace that alarm.
    expect(await until(stub, (j) => j === null)).toBeNull();
  });

  it('the token a step compares lives beside the record, and goes with it', async () => {
    const stub = stubOf(env.COPY_JOB_TEST, `token-${crypto.randomUUID()}`);
    const keys = () => runInDurableObject(stub, async (_o, state) => [...(await state.storage.list()).keys()].sort());
    await stub.start(job({ holdMs: 80 }));
    expect(await keys()).toEqual(['job', 'run']);
    await stub.forget();
    // Nothing is kept in an object whose job is gone, not even after the step in flight ends.
    expect(await keys()).toEqual([]);
    await sleep(150);
    expect(await keys()).toEqual([]);
  });

  it('a done job goes to one claim at a time, even when the claims arrive together', async () => {
    const stub = stubOf(env.COPY_JOB_TEST, `claim-${crypto.randomUUID()}`);
    await stub.start(job({ target: 1, holdMs: 40 }));
    // Still copying: nothing to finish.
    expect(await stub.claim(60_000)).toBeNull();
    await until(stub, (j) => j?.status === 'done');
    const claims = await Promise.all(Array.from({ length: 5 }, () => stub.claim(60_000)));
    expect(claims.filter((c) => c !== null)).toEqual([expect.objectContaining({ status: 'done', steps: 1 })]);
    expect((await stub.get())?.claimedUntil).toBeGreaterThan(Date.now());
    // A cancel leaves a held job to its holder.
    expect(await stub.cancel()).toMatchObject({ status: 'done' });
  });

  it('a claim whose hold ran out can be taken again; a cancelled done job cannot be claimed', async () => {
    const stub = stubOf(env.COPY_JOB_TEST, `claim-again-${crypto.randomUUID()}`);
    await stub.start(job({ target: 1 }));
    await until(stub, (j) => j?.status === 'done');
    expect(await stub.claim(60_000)).not.toBeNull();
    expect(await stub.claim(60_000)).toBeNull();
    // The holder died and its hold has run out: the next call claims the job.
    await patch(stub, 'job', { claimedUntil: Date.now() - 1 });
    expect(await stub.claim(60_000)).not.toBeNull();

    const other = stubOf(env.COPY_JOB_TEST, `claim-cancel-${crypto.randomUUID()}`);
    await other.start(job({ target: 1 }));
    await until(other, (j) => j?.status === 'done');
    expect(await other.cancel()).toMatchObject({ status: 'cancelled', steps: 1 });
    expect(await other.claim(60_000)).toBeNull();
  });

  it('keeps the newest mark while it is held, takes an older one once it is not, and drops it by alarm', async () => {
    const stub = stubOf(env.COPY_JOB_TEST, `mark-${crypto.randomUUID()}`);
    const keys = () => runInDurableObject(stub, async (_o, state) => [...(await state.storage.list()).keys()].sort());
    expect(await stub.markNewest('b', 60_000)).toBe('b');
    // An older order is answered the newer one, which stays; the same one is held again; a newer one wins.
    expect(await stub.markNewest('a', 60_000)).toBe('b');
    expect(await stub.markNewest('b', 60_000)).toBe('b');
    expect(await stub.markNewest('c', 60_000)).toBe('c');
    expect(await stub.markNewest('b', 60_000)).toBe('c');
    // Once its hold has run out, an older order is taken.
    await patch(stub, 'mark', { until: Date.now() - 1 });
    expect(await stub.markNewest('a', 60_000)).toBe('a');
    expect(await keys()).toEqual(['mark']);
    // Its alarm drops it once its hold has run out; no job runs here.
    await patch(stub, 'mark', { until: Date.now() - 1 });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await keys()).toEqual([]);
    expect(await stub.get()).toBeNull();
  });

  it('a finished job is deleted once its retention has passed', async () => {
    const stub = stubOf(env.COPY_JOB_SHORT, `retain-${crypto.randomUUID()}`);
    await stub.start(job({ target: 1 }));
    // Only a finished job is ever deleted, so its going is the proof: its 30 ms of being done is too
    // short a window to read on a loaded runner.
    expect(await until(stub, (j) => j === null)).toBeNull();
  });
});
