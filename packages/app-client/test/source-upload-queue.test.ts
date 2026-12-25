import { describe, expect, it } from 'vitest';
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

  it('waits for one of its own to end when the platform refuses a start for the caps, and gives it up when none is open', async () => {
    const m = manual();
    const queue = createSourceUploadQueue({ upload: m.upload, maxOpen: 3 });
    const a = queue.add(sized(1, 'a'), noSteps);
    const b = queue.add(sized(1, 'b'), noSteps);
    const c = queue.add(sized(1, 'c'), noSteps);
    // Another tab holds the person's other sessions: the platform says no to c.
    m.running.get('c')?.reject(new SourceUploadError('refused', 'rate_limited', { code: 'rate_limited', retryAfterSeconds: 60 }));
    await tick();
    expect(c.state).toBe('queued');
    expect(m.started).toEqual(['a', 'b', 'c']);
    m.running.get('a')?.resolve();
    await tick();
    expect(m.started).toEqual(['a', 'b', 'c', 'c']);
    // With nothing of its own open, the refusal is the person's.
    m.running.get('b')?.resolve();
    await tick();
    m.running.get('c')?.reject(new SourceUploadError('refused', 'rate_limited', { code: 'rate_limited', retryAfterSeconds: 60 }));
    await tick();
    expect(c).toMatchObject({ state: 'failed', error: { code: 'rate_limited', retryAfterSeconds: 60 } });
    expect(a.state).toBe('done');
    expect(b.state).toBe('done');
  });

  it('aborts the session of an upload that ended refused and cannot resume, so it stops counting toward the five', async () => {
    const m = manual();
    const aborted: string[] = [];
    const steps = { abort: async (id: string) => void aborted.push(id) } as never;
    const queue = createSourceUploadQueue({ upload: m.upload });
    const taken = queue.add(sized(1, 'k'), steps);
    const dropped = queue.add(sized(1, 'd'), steps);
    m.running.get('k')?.reject(new SourceUploadError('refused', 'taken', { reason: 'source_item_exists', sessionId: 's-k', resumable: false }));
    m.running.get('d')?.reject(new SourceUploadError('failed', 'dropped', { sessionId: 's-d', resumable: true }));
    await tick();
    expect([taken.state, dropped.state]).toEqual(['failed', 'failed']);
    expect(aborted).toEqual(['s-k']);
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
