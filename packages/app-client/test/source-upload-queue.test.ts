import { describe, expect, it, vi } from 'vitest';
import { SourceUploadError, createSourceUploadQueue, type UploadOptions, type UploadResult } from '../src/source-upload.js';
import { fakeUpload, fileOf } from './fake-upload.js';

const GiB = 1024 ** 3;
/** A file that is only a size: the queue reads nothing of it. */
const sized = (size: number, name: string) => ({ size, name, type: '', lastModified: 1 }) as unknown as File;
const noSteps = {} as never;

/** An upload the test settles by hand. */
function manual() {
  const running = new Map<string, { resolve: () => void; reject: (e: unknown) => void; options: UploadOptions }>();
  const started: string[] = [];
  const upload = (file: Blob & { name?: string }, _steps: unknown, options: UploadOptions = {}) =>
    new Promise<UploadResult>((resolve, reject) => {
      const name = file.name ?? '?';
      started.push(name);
      running.set(name, { resolve: () => (running.delete(name), resolve({ sessionId: name, itemId: `i-${name}`, sentBytes: file.size, resumed: false })), reject: (e) => (running.delete(name), reject(e)), options });
      options.signal?.addEventListener('abort', () => reject(new SourceUploadError('cancelled', 'cancelled')), { once: true });
    });
  return { upload: upload as never, running, started };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('the queue', () => {
  it('keeps five uploads open, and starts the next when one ends, however it ends', async () => {
    const m = manual();
    const queue = createSourceUploadQueue({ upload: m.upload });
    const added = Array.from({ length: 9 }, (_, i) => queue.add(sized(10, `f${i}`), noSteps));
    expect(m.started).toEqual(['f0', 'f1', 'f2', 'f3', 'f4']);
    expect(added.map((a) => a.state).slice(4, 7)).toEqual(['uploading', 'queued', 'queued']);

    m.running.get('f1')?.resolve();
    await tick();
    expect(m.started).toEqual(['f0', 'f1', 'f2', 'f3', 'f4', 'f5']);
    m.running.get('f2')?.reject(new SourceUploadError('failed', 'dropped', { sessionId: 's', resumable: true }));
    await tick();
    expect(m.started.at(-1)).toBe('f6');
    added[3]?.cancel();
    await tick();
    expect(m.started.at(-1)).toBe('f7');
    expect(queue.open).toBe(5);
    expect(added.map((a) => a.state).slice(0, 4)).toEqual(['uploading', 'done', 'failed', 'cancelled']);
    expect(added[2]?.error).toMatchObject({ kind: 'failed', resumable: true });
    await expect(added[2]?.done).rejects.toBeInstanceOf(SourceUploadError);
    await expect(added[1]?.done).resolves.toMatchObject({ itemId: 'i-f1' });
  });

  it('holds back a file that would take the declared bytes over 100 GiB, first in first out', async () => {
    const m = manual();
    const queue = createSourceUploadQueue({ upload: m.upload });
    queue.add(sized(40 * GiB, 'a'), noSteps);
    queue.add(sized(40 * GiB, 'b'), noSteps);
    queue.add(sized(40 * GiB, 'c'), noSteps);
    queue.add(sized(30 * GiB, 'd'), noSteps);
    expect(m.started).toEqual(['a', 'b']);
    expect(queue.openBytes).toBe(80 * GiB);
    m.running.get('a')?.resolve();
    await tick();
    // c fits now; d (30 GiB) would make 110, and waits for the next to end.
    expect(m.started).toEqual(['a', 'b', 'c']);
    m.running.get('b')?.resolve();
    await tick();
    expect(m.started).toEqual(['a', 'b', 'c', 'd']);
  });

  it('never passes a lower cap than the platform\u2019s, and refuses to be given a higher one', () => {
    const m = manual();
    const low = createSourceUploadQueue({ upload: m.upload, maxOpen: 2 });
    for (let i = 0; i < 4; i++) low.add(sized(1, `l${i}`), noSteps);
    expect(m.started).toHaveLength(2);
    const m2 = manual();
    const high = createSourceUploadQueue({ upload: m2.upload, maxOpen: 50 });
    for (let i = 0; i < 8; i++) high.add(sized(1, `h${i}`), noSteps);
    expect(m2.started).toHaveLength(5);
  });

  it('takes a queued file out without calling anything, and aborts one in flight through its signal', async () => {
    const m = manual();
    const queue = createSourceUploadQueue({ upload: m.upload, maxOpen: 1 });
    const first = queue.add(sized(1, 'x'), noSteps);
    const second = queue.add(sized(1, 'y'), noSteps);
    second.cancel();
    expect(second).toMatchObject({ state: 'cancelled', error: { kind: 'cancelled' } });
    first.cancel();
    await tick();
    expect(first.state).toBe('cancelled');
    expect(m.started).toEqual(['x']);
  });

  it('waits out a start refused for the caps and mints exactly one start per wait, whatever else finishes', async () => {
    vi.useFakeTimers();
    try {
      const m = manual();
      const queue = createSourceUploadQueue({ upload: m.upload, maxOpen: 3 });
      const a = queue.add(sized(1, 'a'), noSteps);
      const b = queue.add(sized(1, 'b'), noSteps);
      const c = queue.add(sized(1, 'c'), noSteps);
      const refuse = () => m.running.get('c')?.reject(new SourceUploadError('refused', 'rate_limited', { code: 'rate_limited', retryAfterSeconds: 60 }));
      refuse();
      await vi.advanceTimersByTimeAsync(0);
      expect(c.state).toBe('queued');
      // Others finishing does not start it again.
      m.running.get('a')?.resolve();
      m.running.get('b')?.resolve();
      await vi.advanceTimersByTimeAsync(59_000);
      expect(m.started).toEqual(['a', 'b', 'c']);
      // At the time the answer gave, one start, and only one while it is open.
      await vi.advanceTimersByTimeAsync(1_001);
      expect(m.started).toEqual(['a', 'b', 'c', 'c']);
      expect(queue.open).toBe(1);
      // Refused again: it waits again, with the new answer's time.
      m.running.get('c')?.reject(new SourceUploadError('refused', 'rate_limited', { code: 'rate_limited', retryAfterSeconds: 10 }));
      await vi.advanceTimersByTimeAsync(9_000);
      expect(m.started).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(1_001);
      expect(m.started).toHaveLength(5);
      m.running.get('c')?.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect([a.state, b.state, c.state]).toEqual(['done', 'done', 'done']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('backs off with no named time, holds the file behind it, is cancelled while it waits, and gives up after a bound', async () => {
    vi.useFakeTimers();
    try {
      const m = manual();
      const queue = createSourceUploadQueue({ upload: m.upload });
      const c = queue.add(sized(1, 'c'), noSteps);
      const d = queue.add(sized(1, 'd'), noSteps);
      const limited = () => new SourceUploadError('refused', 'rate_limited', { code: 'rate_limited' });
      m.running.get('c')?.reject(limited());
      await vi.advanceTimersByTimeAsync(4_999);
      expect(m.started).toEqual(['c', 'd']);
      await vi.advanceTimersByTimeAsync(2);
      expect(m.started).toEqual(['c', 'd', 'c']);
      // Waits double, to a bound of 60 s.
      const waits = [10_000, 20_000, 40_000, 60_000];
      for (const w of waits) {
        m.running.get('c')?.reject(limited());
        await vi.advanceTimersByTimeAsync(w - 1);
        const before = m.started.length;
        await vi.advanceTimersByTimeAsync(2);
        expect(m.started.length).toBe(before + 1);
      }
      // Five waits in all: the refusal after the fifth is given to the person.
      m.running.get('c')?.reject(limited());
      await vi.advanceTimersByTimeAsync(0);
      expect(c).toMatchObject({ state: 'failed', error: { code: 'rate_limited' } });
      void d;
      // A file cancelled while it waits starts nothing.
      const e = queue.add(sized(1, 'e'), noSteps);
      m.running.get('e')?.reject(limited());
      await vi.advanceTimersByTimeAsync(0);
      const count = m.started.length;
      e.cancel();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(e.state).toBe('cancelled');
      expect(m.started).toHaveLength(count);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['source_upload_too_large', 'source_upload_expired', 'source_upload_refused', 'source_write_refused', 'source_disconnected', 'source_credential_refused'])(
    'aborts the session of an upload refused with %s, which says it can never continue',
    async (reason) => {
      const m = manual();
      const aborted: string[] = [];
      const steps = { abort: async (id: string) => void aborted.push(id) } as never;
      const queue = createSourceUploadQueue({ upload: m.upload });
      const ended = queue.add(sized(1, 'k'), steps);
      m.running.get('k')?.reject(new SourceUploadError('refused', 'no', { reason, sessionId: 's-k', resumable: false }));
      await tick();
      expect(ended.state).toBe('failed');
      expect(aborted).toEqual(['s-k']);
    },
  );

  it('keeps the session of every refusal it does not recognise, and of a failure, for the app to resume', async () => {
    const m = manual();
    const aborted: string[] = [];
    const steps = { abort: async (id: string) => void aborted.push(id) } as never;
    const queue = createSourceUploadQueue({ upload: m.upload });
    const unknown = queue.add(sized(1, 'u'), steps);
    const taken = queue.add(sized(1, 't'), steps);
    const code = queue.add(sized(1, 'c'), steps);
    const dropped = queue.add(sized(1, 'd'), steps);
    m.running.get('u')?.reject(new SourceUploadError('refused', 'new', { reason: 'source_something_new', sessionId: 's-u', resumable: false }));
    m.running.get('t')?.reject(new SourceUploadError('refused', 'taken', { reason: 'source_item_exists', sessionId: 's-t', resumable: false }));
    m.running.get('c')?.reject(new SourceUploadError('refused', 'conflict', { code: 'conflict', sessionId: 's-c', resumable: false }));
    m.running.get('d')?.reject(new SourceUploadError('failed', 'dropped', { sessionId: 's-d', resumable: true }));
    await tick();
    expect([unknown, taken, code, dropped].map((i) => i.state)).toEqual(['failed', 'failed', 'failed', 'failed']);
    expect(aborted).toEqual([]);
  });

  it('cancels a file whose own signal fires while it waits, and one whose signal has fired already', async () => {
    const m = manual();
    const queue = createSourceUploadQueue({ upload: m.upload, maxOpen: 1 });
    queue.add(sized(1, 'x'), noSteps);
    const stop = new AbortController();
    const waiting = queue.add(sized(1, 'w'), noSteps, { signal: stop.signal });
    stop.abort();
    expect(waiting.state).toBe('cancelled');
    const fired = new AbortController();
    fired.abort();
    expect(queue.add(sized(1, 'v'), noSteps, { signal: fired.signal }).state).toBe('cancelled');
    expect(m.started).toEqual(['x']);
  });

  it('starts what now fits when a queued file is cancelled, by hand or by its signal', async () => {
    const m = manual();
    const queue = createSourceUploadQueue({ upload: m.upload });
    queue.add(sized(40 * GiB, 'a'), noSteps);
    queue.add(sized(40 * GiB, 'b'), noSteps);
    const third = queue.add(sized(40 * GiB, 'c'), noSteps);
    queue.add(sized(10 * GiB, 'd'), noSteps);
    expect(m.started).toEqual(['a', 'b']);
    third.cancel();
    expect(m.started).toEqual(['a', 'b', 'd']);

    const stop = new AbortController();
    const m2 = manual();
    const q2 = createSourceUploadQueue({ upload: m2.upload });
    q2.add(sized(40 * GiB, 'a'), noSteps);
    q2.add(sized(40 * GiB, 'b'), noSteps);
    q2.add(sized(40 * GiB, 'c'), noSteps, { signal: stop.signal });
    q2.add(sized(10 * GiB, 'd'), noSteps);
    stop.abort();
    expect(m2.started).toEqual(['a', 'b', 'd']);
  });

  it('cancels a waiting file by the signal it inherits from the queue\u2019s defaults, though another file overrides it', async () => {
    const m = manual();
    const shared = new AbortController();
    const queue = createSourceUploadQueue({ upload: m.upload, maxOpen: 1, defaults: { signal: shared.signal } });
    queue.add(sized(1, 'first'), noSteps, { signal: new AbortController().signal });
    const waiting = queue.add(sized(1, 'second'), noSteps);
    shared.abort();
    expect(waiting.state).toBe('cancelled');
    expect(m.started).toEqual(['first']);
  });

  it('is not stopped by a subscriber that throws', async () => {
    const m = manual();
    const queue = createSourceUploadQueue({ upload: m.upload });
    const heard: number[] = [];
    queue.subscribe(() => {
      throw new Error('a bad subscriber');
    });
    queue.subscribe(() => heard.push(1));
    const item = queue.add(sized(1, 'x'), noSteps);
    expect(m.started).toEqual(['x']);
    m.running.get('x')?.resolve();
    await item.done;
    expect(item.state).toBe('done');
    expect(heard.length).toBeGreaterThan(0);
  });

  it('refuses a file larger than its own byte cap, with the queue idle, and goes on to the next', async () => {
    const m = manual();
    const queue = createSourceUploadQueue({ upload: m.upload, maxOpenBytes: 10 * GiB });
    const big = queue.add(sized(20 * GiB, 'big'), noSteps);
    const small = queue.add(sized(1 * GiB, 'small'), noSteps);
    expect(big).toMatchObject({ state: 'failed', error: { kind: 'too-large', reason: 'source_upload_too_large' } });
    expect(m.started).toEqual(['small']);
    expect(small.state).toBe('uploading');
  });

  it('keeps a refused upload\u2019s place until its session is aborted, and gives it up at the bound', async () => {
    vi.useFakeTimers();
    try {
      const m = manual();
      let finishAbort: () => void = () => undefined;
      const slow = { abort: () => new Promise<void>((r) => (finishAbort = r)) } as never;
      const queue = createSourceUploadQueue({ upload: m.upload, maxOpen: 1, abortTimeoutMs: 5000 });
      queue.add(sized(1, 'k'), slow);
      const next = queue.add(sized(1, 'n'), noSteps);
      m.running.get('k')?.reject(new SourceUploadError('refused', 'taken', { reason: 'source_upload_too_large', sessionId: 's-k', resumable: false }));
      await vi.advanceTimersByTimeAsync(0);
      // The platform still counts the session: the next file waits for it.
      expect(m.started).toEqual(['k']);
      expect(next.state).toBe('queued');
      finishAbort();
      await vi.advanceTimersByTimeAsync(0);
      expect(m.started).toEqual(['k', 'n']);

      // An abort that never settles holds the place only to the bound.
      const m2 = manual();
      const hung = { abort: () => new Promise<void>(() => undefined) } as never;
      const q2 = createSourceUploadQueue({ upload: m2.upload, maxOpen: 1, abortTimeoutMs: 5000 });
      q2.add(sized(1, 'k'), hung);
      q2.add(sized(1, 'n'), noSteps);
      m2.running.get('k')?.reject(new SourceUploadError('refused', 'taken', { reason: 'source_upload_too_large', sessionId: 's-k', resumable: false }));
      await vi.advanceTimersByTimeAsync(4999);
      expect(m2.started).toEqual(['k']);
      await vi.advanceTimersByTimeAsync(2);
      expect(m2.started).toEqual(['k', 'n']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks again for the abort of a refused upload when only the connection fails, as for a cancelled one', async () => {
    vi.useFakeTimers();
    try {
      const m = manual();
      let calls = 0;
      const flaky = {
        abort: async () => {
          if (++calls < 3) throw new TypeError('dropped');
        },
      } as never;
      const queue = createSourceUploadQueue({ upload: m.upload, maxOpen: 1 });
      queue.add(sized(1, 'k'), flaky);
      const next = queue.add(sized(1, 'n'), noSteps);
      m.running.get('k')?.reject(new SourceUploadError('refused', 'taken', { reason: 'source_upload_too_large', sessionId: 's-k', resumable: false }));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(calls).toBe(3);
      expect(next.state).toBe('uploading');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps an item that is still releasing its place when the ended ones are cleared', async () => {
    vi.useFakeTimers();
    try {
      const m = manual();
      const slow = { abort: () => new Promise<void>(() => undefined) } as never;
      const queue = createSourceUploadQueue({ upload: m.upload, abortTimeoutMs: 5000 });
      const done = queue.add(sized(1, 'd'), noSteps);
      const refused = queue.add(sized(1, 'k'), slow);
      m.running.get('d')?.resolve();
      m.running.get('k')?.reject(new SourceUploadError('refused', 'taken', { reason: 'source_upload_too_large', sessionId: 's-k', resumable: false }));
      await vi.advanceTimersByTimeAsync(0);
      queue.clearEnded();
      expect(queue.uploads).toEqual([refused]);
      expect(queue.open).toBe(1);
      expect(done.state).toBe('done');
      await vi.advanceTimersByTimeAsync(5001);
      queue.clearEnded();
      expect(queue.uploads).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes a bound that is not a finite number as the default', async () => {
    vi.useFakeTimers();
    try {
      const m = manual();
      const hung = { abort: () => new Promise<void>(() => undefined) } as never;
      const queue = createSourceUploadQueue({ upload: m.upload, maxOpen: 1, abortTimeoutMs: Number.NaN });
      queue.add(sized(1, 'k'), hung);
      queue.add(sized(1, 'n'), noSteps);
      m.running.get('k')?.reject(new SourceUploadError('refused', 'taken', { reason: 'source_upload_too_large', sessionId: 's-k', resumable: false }));
      await vi.advanceTimersByTimeAsync(9999);
      expect(m.started).toEqual(['k']);
      await vi.advanceTimersByTimeAsync(2);
      expect(m.started).toEqual(['k', 'n']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells a subscriber about progress, and forgets ended files on request', async () => {
    const m = manual();
    const queue = createSourceUploadQueue({ upload: m.upload });
    let calls = 0;
    const off = queue.subscribe(() => calls++);
    const item = queue.add(sized(10, 'p'), noSteps);
    m.running.get('p')?.options.onProgress?.({ loaded: 4, total: 10 });
    expect(item.loaded).toBe(4);
    m.running.get('p')?.resolve();
    await tick();
    expect(item).toMatchObject({ state: 'done', loaded: 10 });
    queue.clearEnded();
    expect(queue.uploads).toEqual([]);
    off();
    const before = calls;
    queue.add(sized(1, 'q'), noSteps);
    expect(calls).toBe(before);
  });
});

describe('the queue over real uploads', () => {
  it('never has more than five sessions open against the fake platform, and lands every file', async () => {
    const fake = fakeUpload({ partSize: 4 });
    let open = 0;
    let most = 0;
    const baseStart = fake.steps.start.bind(fake.steps);
    const baseComplete = fake.steps.complete.bind(fake.steps);
    fake.steps.start = async (f, o) => (most = Math.max(most, ++open), baseStart(f, o));
    fake.steps.complete = async (id, e, o) => (await baseComplete(id, e, o), open--, { itemId: `item-${id}` });
    const queue = createSourceUploadQueue({ defaults: { put: fake.put, sleep: fake.sleep, now: fake.now, random: () => 0.5 } });
    const items = Array.from({ length: 12 }, (_, i) => queue.add(fileOf(10 + i, `f${i}.pdf`), fake.steps));
    const results = await Promise.all(items.map((i) => i.done));
    expect(results).toHaveLength(12);
    expect(most).toBeLessThanOrEqual(5);
    expect(fake.landed).toHaveLength(12);
    expect(queue.open).toBe(0);
  });
});
