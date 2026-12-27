import { describe, expect, it, vi } from 'vitest';
import { SourceUploadError, SourceUploadStepError, abortSourceUpload, sourceUploadFingerprint, uploadSourceFile, type UploadOptions } from '../src/source-upload.js';
import { bytesOf, fakeUpload, fileOf } from './fake-upload.js';

type Fake = ReturnType<typeof fakeUpload>;
const run = (fake: Fake, file: File, options: UploadOptions = {}) =>
  uploadSourceFile(file, fake.steps, { put: fake.put, sleep: fake.sleep, now: fake.now, random: () => 0.5, ...options });
const failure = async (p: Promise<unknown>): Promise<SourceUploadError> => {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(SourceUploadError);
    return err as SourceUploadError;
  }
  throw new Error('expected the upload to fail');
};

describe('a multipart upload', () => {
  it('lands the bytes in order though the parts arrive out of order, on exactly the links and headers answered', async () => {
    const fake = fakeUpload({ partSize: 4 });
    // The first part is slow: the later ones arrive before it.
    fake.hooks.put = async (sent) => {
      if (sent.part === 1) await new Promise((r) => setTimeout(r, 5));
      return undefined;
    };
    const progress: number[] = [];
    const result = await run(fake, fileOf(30), { onProgress: (p) => progress.push(p.loaded) });
    expect(fake.landed[0]?.bytes).toEqual(bytesOf(30));
    expect(result).toMatchObject({ itemId: 'item-s1', sentBytes: 30, resumed: false });
    // Every body went to its own link with exactly the headers it answered (content-length is the browser's).
    expect(fake.puts.map((p) => p.headers)).toEqual(fake.puts.map((p) => ({ 'content-length': String(p.size) })));
    expect(fake.puts.map((p) => p.size).sort()).toEqual([2, 4, 4, 4, 4, 4, 4, 4]);
    expect(progress.at(-1)).toBe(30);
    expect(Math.max(...progress)).toBe(30);
  });

  it('asks for links in small batches just before use, never over the platform ceilings', async () => {
    const fake = fakeUpload({ partSize: 1 });
    await run(fake, fileOf(250), { concurrency: 3, linkBatch: 3 });
    expect(Math.max(...fake.asked.map((a) => a.length))).toBeLessThanOrEqual(3);
    expect(fake.calls.parts).toBeLessThanOrEqual(2 * 250 + 2);
    expect(fake.calls.parts).toBeGreaterThanOrEqual(Math.ceil(250 / 3));
    // A batch the app may name is cut at the platform's 100.
    const wide = fakeUpload({ partSize: 1 });
    await run(wide, fileOf(250), { concurrency: 3, linkBatch: 500 });
    expect(Math.max(...wide.asked.map((a) => a.length))).toBe(100);
  });

  it('holds no more than parts-at-once times the part size, and never reads the file whole', async () => {
    const fake = fakeUpload({ partSize: 8 });
    const file = fileOf(8 * 40);
    const read: string[] = [];
    for (const m of ['arrayBuffer', 'text', 'stream'] as const) {
      const original = (file[m] as () => unknown).bind(file);
      Object.defineProperty(file, m, { value: () => (read.push(m), original()) });
    }
    await run(fake, file, { concurrency: 2 });
    expect(read).toEqual([]);
    expect(fake.held.slices).toBe(40);
    expect(fake.held.max).toBeLessThanOrEqual(2 * 8);
    expect(fake.held.max).toBeGreaterThan(8);
  });

  it('is one PUT when the plan says so, with the headers its link carries', async () => {
    const fake = fakeUpload({ singleUpTo: 100 });
    await run(fake, fileOf(10));
    expect(fake.puts).toHaveLength(1);
    expect(fake.puts[0]?.headers).toEqual({ 'content-length': '10', 'content-type': 'application/pdf', 'if-none-match': '*' });
    expect(fake.landed[0]?.bytes).toEqual(bytesOf(10));
  });

  it('completes with no ETag exposed, and reports ETags only when asked and only those it saw', async () => {
    const hidden = fakeUpload({ partSize: 4, exposeEtag: false });
    await run(hidden, fileOf(10), { reportEtags: true });
    expect(hidden.completedWith).toEqual([undefined]);
    const plain = fakeUpload({ partSize: 4 });
    await run(plain, fileOf(10));
    expect(plain.completedWith).toEqual([undefined]);
    const exposed = fakeUpload({ partSize: 4 });
    await run(exposed, fileOf(10), { reportEtags: true });
    expect(exposed.completedWith[0]?.map((e) => e.number).sort()).toEqual([1, 2, 3]);
  });
});

describe('a part that fails', () => {
  it('is sent again on a fresh link after back-off, up to the tries', async () => {
    const fake = fakeUpload({ partSize: 4 });
    // Part 2 fails twice: a dropped connection, then a busy storage.
    fake.hooks.put = (sent, attempt) => {
      if (sent.part !== 2 || attempt > 2) return undefined;
      if (attempt === 1) throw new TypeError('dropped');
      return { status: 503, etag: null };
    };
    await run(fake, fileOf(12), { concurrency: 1 });
    expect(fake.landed[0]?.bytes).toEqual(bytesOf(12));
    const two = fake.puts.filter((p) => p.part === 2);
    expect(two).toHaveLength(3);
    expect(new Set(two.map((p) => p.url)).size).toBe(3);
    // Back-off doubles from 500 ms, jittered to the middle by the injected random.
    expect(fake.sleeps).toEqual([375, 750]);
  });

  it('is sent on a fresh link when its link ran out, and a link about to run out is not sent on', async () => {
    const fake = fakeUpload({ partSize: 4, linkSeconds: 300 });
    // The link for part 2 is taken, then the clock passes its life before the PUT is made.
    fake.hooks.put = (sent, attempt) => {
      if (sent.part === 2 && attempt === 1) fake.clock.ms += 400_000;
      return undefined;
    };
    await run(fake, fileOf(12), { concurrency: 1, linkBatch: 1 });
    expect(fake.puts.filter((p) => p.part === 2)).toHaveLength(2);
    expect(fake.landed[0]?.bytes).toEqual(bytesOf(12));
    // Links that arrive with less than the margin left are never used: the helper stops at the ceiling.
    const short = fakeUpload({ partSize: 4, linkSeconds: 10 });
    const err = await failure(run(short, fileOf(8), { linkMarginMs: 20_000 }));
    expect(err).toMatchObject({ kind: 'failed', resumable: true });
    expect(short.puts).toEqual([]);
    expect(short.calls.parts).toBe(2 * 2 + 2 + 0);
  });

  it('ends the upload as failed and resumable when a part keeps failing, and sends nothing after', async () => {
    const fake = fakeUpload({ partSize: 4 });
    fake.hooks.put = (sent) => {
      if (sent.part === 3) throw new TypeError('dropped');
      return undefined;
    };
    const err = await failure(run(fake, fileOf(16), { concurrency: 1, maxTries: 3 }));
    expect(err).toMatchObject({ kind: 'failed', sessionId: 's1', resumable: true });
    expect(fake.puts.filter((p) => p.part === 3)).toHaveLength(3);
    expect(fake.calls.abort).toBe(0);
    expect(fake.calls.complete).toBe(0);
    expect(JSON.stringify(err)).not.toContain('store.example');
  });

  it('a completion refused because the folder changed is told to the person once: one completion, no retry, the session left open', async () => {
    const fake = fakeUpload({ singleUpTo: 100 });
    fake.hooks.complete = () => {
      throw new SourceUploadStepError('folder', { reason: 'source_upload_folder_changed', code: 'conflict', status: 409 });
    };
    const err = await failure(run(fake, fileOf(10)));
    expect(err).toMatchObject({ kind: 'refused', reason: 'source_upload_folder_changed', sessionId: 's1', resumable: true });
    expect(fake.calls.complete).toBe(1);
    expect(fake.calls.abort).toBe(0);
  });

  it('turns a 412 on a single PUT into the name being taken, without a retry', async () => {
    const fake = fakeUpload({ singleUpTo: 100 });
    fake.hooks.put = () => ({ status: 412, etag: null });
    const err = await failure(run(fake, fileOf(10)));
    expect(err).toMatchObject({ kind: 'refused', reason: 'source_item_exists' });
    expect(fake.puts).toHaveLength(1);
  });
});

describe('a reload', () => {
  it('resumes from the session with only the missing parts, once it is the same file', async () => {
    const fake = fakeUpload({ partSize: 4 });
    const file = fileOf(24);
    let kept: Parameters<NonNullable<UploadOptions['onSession']>>[0] | undefined;
    // The connection dies after three parts have gone.
    fake.hooks.put = (sent, attempt) => {
      if (fake.store.get('s1')?.size === 3 && !(sent.part <= 3 && attempt > 0 && fake.store.get('s1')?.has(sent.part))) throw new TypeError('dropped');
      return undefined;
    };
    const first = await failure(run(fake, file, { concurrency: 1, maxTries: 1, onSession: (s) => (kept = s) }));
    expect(first.resumable).toBe(true);
    expect(kept).toMatchObject({ sessionId: 's1', file: sourceUploadFingerprint(file) });
    const stored = [...(fake.store.get('s1')?.keys() ?? [])].sort();
    expect(stored).toEqual([1, 2, 3]);

    // Another page load: the app hands back what it kept.
    delete fake.hooks.put;
    const before = fake.puts.length;
    const progress: number[] = [];
    const result = await run(fake, fileOf(24), { resume: kept as NonNullable<typeof kept>, onProgress: (p) => progress.push(p.loaded) });
    expect(result).toMatchObject({ resumed: true, sentBytes: 12 });
    expect(fake.puts.slice(before).map((p) => p.part).sort()).toEqual([4, 5, 6]);
    expect(fake.calls.start).toBe(1);
    expect(fake.calls.status).toBe(1);
    expect(progress[0]).toBe(12);
    expect(fake.landed[0]?.bytes).toEqual(bytesOf(24));
  });

  it('refuses another file by name, size or last-modified time before any step is called', async () => {
    const fake = fakeUpload({ partSize: 4 });
    const session = { sessionId: 's1', plan: { kind: 'multipart', partSize: 4, partCount: 6 } as const, file: sourceUploadFingerprint(fileOf(24)) };
    for (const other of [fileOf(24, 'other.pdf'), fileOf(25), fileOf(24, 'report.pdf', 1)]) {
      expect(await failure(run(fake, other, { resume: session }))).toMatchObject({ kind: 'different-file' });
    }
    expect(fake.calls).toEqual({ start: 0, parts: 0, status: 0, complete: 0, abort: 0 });
  });

  it('only completes a single PUT that already landed, and sends it again when it did not', async () => {
    const fake = fakeUpload({ singleUpTo: 100 });
    const file = fileOf(10);
    let session: Parameters<NonNullable<UploadOptions['onSession']>>[0] | undefined;
    fake.hooks.put = () => {
      throw new TypeError('dropped');
    };
    await failure(run(fake, file, { maxTries: 1, onSession: (s) => (session = s) }));
    delete fake.hooks.put;
    await run(fake, file, { resume: session as NonNullable<typeof session> });
    expect(fake.puts).toHaveLength(2);
  });
});

describe('cancelling', () => {
  it('stops what is in flight and aborts the session', async () => {
    const fake = fakeUpload({ partSize: 4 });
    const cancel = new AbortController();
    fake.hooks.stored = (part) => {
      if (part === 2) cancel.abort();
    };
    const err = await failure(run(fake, fileOf(40), { concurrency: 1, signal: cancel.signal }));
    expect(err).toMatchObject({ kind: 'cancelled', resumable: false });
    expect(fake.calls.abort).toBe(1);
    expect(fake.sessions.get('s1')?.ended).toBe('aborted');
    expect(fake.puts.length).toBeLessThan(10);
    expect(fake.calls.complete).toBe(0);
  });

  it('sends nothing, and calls nothing, when it was cancelled already', async () => {
    const fake = fakeUpload();
    const cancel = new AbortController();
    cancel.abort();
    expect(await failure(run(fake, fileOf(10), { signal: cancel.signal }))).toMatchObject({ kind: 'cancelled' });
    expect(fake.calls).toEqual({ start: 0, parts: 0, status: 0, complete: 0, abort: 0 });
  });

  it('aborts a session whose start answered after the cancel', async () => {
    const fake = fakeUpload({ partSize: 4 });
    const cancel = new AbortController();
    fake.hooks.start = () => cancel.abort();
    expect(await failure(run(fake, fileOf(10), { signal: cancel.signal }))).toMatchObject({ kind: 'cancelled' });
    expect(fake.calls.abort).toBe(1);
    expect(fake.puts).toEqual([]);
  });
});

describe('what is refused before anything is sent', () => {
  it('a file over the ceiling', async () => {
    const fake = fakeUpload();
    const huge = { size: 51 * 1024 ** 3, name: 'huge.bin', type: '', lastModified: 1, slice: () => new Blob([]) } as unknown as File;
    expect(await failure(run(fake, huge))).toMatchObject({ kind: 'too-large', reason: 'source_upload_too_large' });
    expect(await failure(run(fake, fileOf(11), { maxBytes: 10 }))).toMatchObject({ kind: 'too-large' });
    expect(fake.calls.start).toBe(0);
  });

  it('a plan that cannot carry the file, which is then aborted', async () => {
    const fake = fakeUpload({ partSize: 4 });
    const answer = fake.steps.start.bind(fake.steps);
    fake.steps.start = async (file, o) => ({ ...(await answer(file, o)), plan: { kind: 'multipart', partSize: 4, partCount: 2 } });
    expect(await failure(run(fake, fileOf(40)))).toMatchObject({ kind: 'plan' });
    expect(fake.calls.abort).toBe(1);
    expect(fake.puts).toEqual([]);
  });

  it('a link that names another length than the part', async () => {
    const fake = fakeUpload({ partSize: 4 });
    const answer = fake.steps.parts.bind(fake.steps);
    fake.steps.parts = async (id, parts, o) => ({ links: (await answer(id, parts, o)).links.map((l) => ({ ...l, headers: { 'content-length': '99' } })) });
    expect(await failure(run(fake, fileOf(8)))).toMatchObject({ kind: 'plan' });
    expect(fake.puts).toEqual([]);
  });
});

describe('the platform\u2019s refusals', () => {
  const refuse = (reason: string | undefined, extra: { code?: string; status?: number; retryAfterSeconds?: number } = {}) => () => {
    throw new SourceUploadStepError('refused', { ...(reason ? { reason } : {}), ...extra });
  };

  it.each([
    'source_write_refused',
    'source_name_refused',
    'source_upload_too_large',
    'source_type_refused',
    'source_item_exists',
    'source_disconnected',
    'source_presign_unsupported',
    'source_credential_refused',
  ])('at the start, %s is given to the person and asked once', async (reason) => {
    const fake = fakeUpload();
    fake.hooks.start = refuse(reason, { status: 403 });
    expect(await failure(run(fake, fileOf(10)))).toMatchObject({ kind: 'refused', reason, resumable: false });
    expect(fake.calls.start).toBe(1);
    expect(fake.sleeps).toEqual([]);
  });

  it('a start over the caps carries Retry-After to the person and is not asked again', async () => {
    const fake = fakeUpload();
    fake.hooks.start = refuse(undefined, { code: 'rate_limited', status: 429, retryAfterSeconds: 120 });
    expect(await failure(run(fake, fileOf(10)))).toMatchObject({ kind: 'refused', code: 'rate_limited', retryAfterSeconds: 120 });
    expect(fake.calls.start).toBe(1);
  });

  it('a start that could not be read is not asked again, since it may have counted', async () => {
    const fake = fakeUpload();
    fake.hooks.start = () => {
      throw new TypeError('dropped');
    };
    expect(await failure(run(fake, fileOf(10)))).toMatchObject({ kind: 'failed', resumable: false });
    expect(fake.calls.start).toBe(1);
  });

  it('an unreachable storage at parts, status and abort is asked again with back-off', async () => {
    const fake = fakeUpload({ partSize: 4 });
    fake.hooks.parts = (n) => {
      if (n <= 2) throw new SourceUploadStepError('down', { reason: 'source_unreachable', status: 503 });
    };
    await run(fake, fileOf(8));
    expect(fake.calls.parts).toBeGreaterThanOrEqual(3);
    expect(fake.sleeps).toEqual([375, 750]);
  });

  it('a server error with no word from the platform is also asked again, a 4xx is not', async () => {
    const fake = fakeUpload({ partSize: 4 });
    fake.hooks.parts = (n) => {
      if (n === 1) throw new SourceUploadStepError('bad gateway', { status: 502 });
    };
    await run(fake, fileOf(4));
    const stuck = fakeUpload({ partSize: 4 });
    stuck.hooks.parts = refuse(undefined, { status: 400 });
    expect(await failure(run(stuck, fileOf(4)))).toMatchObject({ kind: 'refused' });
    expect(stuck.calls.parts).toBe(1);
  });

  it('a session that is gone is for the person to start again', async () => {
    const fake = fakeUpload({ partSize: 4 });
    fake.hooks.parts = refuse('source_upload_expired', { status: 404 });
    expect(await failure(run(fake, fileOf(8)))).toMatchObject({ kind: 'refused', reason: 'source_upload_expired', resumable: false });
    expect(fake.calls.parts).toBe(1);
  });

  it('a session over its ceilings is resumable once the person has waited', async () => {
    const fake = fakeUpload({ partSize: 4 });
    fake.hooks.parts = refuse(undefined, { code: 'rate_limited', status: 429, retryAfterSeconds: 30 });
    expect(await failure(run(fake, fileOf(8)))).toMatchObject({ kind: 'refused', code: 'rate_limited', retryAfterSeconds: 30, resumable: true });
  });

  it('a completion that finds a part short is followed by the missing part, then asked again', async () => {
    const fake = fakeUpload({ partSize: 4 });
    // The storage loses part 2 after it was acknowledged, the way a failed write the browser never saw would.
    fake.hooks.stored = (part) => {
      if (part === 2 && fake.calls.complete === 0) fake.store.get('s1')?.delete(2);
    };
    const result = await run(fake, fileOf(12), { concurrency: 1 });
    expect(result.itemId).toBe('item-s1');
    expect(fake.calls.complete).toBe(2);
    expect(fake.calls.status).toBe(1);
    expect(fake.puts.filter((p) => p.part === 2)).toHaveLength(2);
    expect(fake.landed[0]?.bytes).toEqual(bytesOf(12));
  });

  it('reads a conflict that names no reason as a short completion, unless nothing is missing', async () => {
    // The route forwarded only the problem's code.
    const fake = fakeUpload({ partSize: 4 });
    const complete = fake.steps.complete.bind(fake.steps);
    fake.steps.complete = (id, etags, o) =>
      complete(id, etags, o).catch(() => {
        throw new SourceUploadStepError('conflict', { code: 'conflict', status: 409 });
      });
    fake.hooks.stored = (part) => {
      if (part === 2 && fake.calls.complete === 0) fake.store.get('s1')?.delete(2);
    };
    await run(fake, fileOf(12), { concurrency: 1 });
    expect(fake.puts.filter((p) => p.part === 2)).toHaveLength(2);
    // Every part is there and the platform still says conflict: the name is taken.
    const taken = fakeUpload({ partSize: 4 });
    taken.steps.complete = async () => {
      throw new SourceUploadStepError('conflict', { code: 'conflict', status: 409 });
    };
    expect(await failure(run(taken, fileOf(12)))).toMatchObject({ kind: 'refused', code: 'conflict', sessionId: 's1', resumable: true });
  });

  it('keeps every part and the session when the last completion of a many-part file is refused with a bare conflict, and when its reason is not one it knows', async () => {
    for (const refusal of [{ code: 'conflict', status: 409 }, { code: 'conflict', status: 409, reason: 'source_something_new' }]) {
      const fake = fakeUpload({ partSize: 4 });
      fake.steps.complete = async () => {
        throw new SourceUploadStepError('conflict', refusal);
      };
      const err = await failure(run(fake, fileOf(40), { concurrency: 1 }));
      expect(err).toMatchObject({ kind: 'refused', sessionId: 's1', resumable: true });
      // Nothing was aborted and no part was lost: all ten are at the storage, each sent once.
      expect(fake.calls.abort).toBe(0);
      expect(fake.store.get('s1')?.size).toBe(10);
      expect(fake.puts).toHaveLength(10);
    }
  });

  it.each([
    ['source_upload_too_large', false],
    ['source_upload_expired', false],
    ['source_upload_refused', false],
    ['source_write_refused', false],
    ['source_disconnected', false],
    ['source_credential_refused', false],
    ['source_item_exists', true],
    ['source_name_refused', true],
    ['source_something_new', true],
  ])('a refusal %s after the session began ends resumable: %s', async (reason, resumable) => {
    const fake = fakeUpload({ partSize: 4 });
    fake.hooks.parts = refuse(reason, { status: 403 });
    expect(await failure(run(fake, fileOf(8)))).toMatchObject({ kind: 'refused', reason, sessionId: 's1', resumable });
  });

  it('never reports more than the file, and falls only by a part the storage really lost, after a short completion', async () => {
    const fake = fakeUpload({ partSize: 4 });
    fake.hooks.stored = (part) => {
      if (part === 2 && fake.calls.complete === 0) fake.store.get('s1')?.delete(2);
    };
    const seen: number[] = [];
    const result = await run(fake, fileOf(12), { concurrency: 1, onProgress: (p) => seen.push(p.loaded) });
    expect(Math.max(...seen)).toBeLessThanOrEqual(12);
    expect(seen.at(-1)).toBe(12);
    // The one fall is part 2, which the storage did not keep: 12 down to 8, then up again.
    const falls = seen.flatMap((v, i) => (i > 0 && v < (seen[i - 1] as number) ? [(seen[i - 1] as number) - v] : []));
    expect(falls).toEqual([4]);
    // Bytes this call sent: every part once, though part 2 went twice.
    expect(result.sentBytes).toBe(12);
  });

  it('is not stopped by a NaN option, and counts each request against the ceilings, not each step', async () => {
    const fake = fakeUpload({ partSize: 4 });
    await run(fake, fileOf(8), { maxTries: Number.NaN, concurrency: Number.NaN, linkBatch: Number.NaN, completeTries: Number.NaN });
    expect(fake.landed).toHaveLength(1);
    // Every request is a call the platform counts: a step asked four times uses four of the parts calls.
    const busy = fakeUpload({ partSize: 4 });
    busy.hooks.parts = () => {
      throw new SourceUploadStepError('down', { reason: 'source_unreachable', status: 503 });
    };
    expect(await failure(run(busy, fileOf(4), { maxTries: 4 }))).toMatchObject({ kind: 'failed' });
    expect(busy.calls.parts).toBe(4);
    const ceiling = fakeUpload({ partSize: 4 });
    ceiling.hooks.parts = () => {
      throw new SourceUploadStepError('down', { reason: 'source_unreachable', status: 503 });
    };
    // One part: the session has 2 x 1 + 2 = 4 parts calls, and the helper stops itself at them, over steps and retries.
    await failure(run(ceiling, fileOf(4), { maxTries: 10 }));
    expect(ceiling.calls.parts).toBe(4);
  });

  it('reads a storage Retry-After on a part', async () => {
    const fake = fakeUpload({ partSize: 4 });
    fake.hooks.put = (sent, attempt) => (sent.part === 1 && attempt === 1 ? { status: 503, etag: null, retryAfterSeconds: 30 } : undefined);
    await run(fake, fileOf(4));
    expect(fake.sleeps).toEqual([30_000]);
  });

  it('a completion that stays short is given up on with the session open, within the completion ceiling', async () => {
    const fake = fakeUpload({ partSize: 4 });
    fake.hooks.stored = (part) => {
      if (part === 2) fake.store.get('s1')?.delete(2);
    };
    const err = await failure(run(fake, fileOf(12), { concurrency: 1, completeTries: 99 }));
    expect(err).toMatchObject({ reason: 'source_upload_incomplete', resumable: true });
    expect(fake.calls.complete).toBeLessThanOrEqual(5);
  });

  it('a completion lost in transit is not asked again blindly', async () => {
    const fake = fakeUpload({ partSize: 4 });
    fake.hooks.complete = () => {
      throw new TypeError('dropped');
    };
    const err = await failure(run(fake, fileOf(8)));
    expect(err).toMatchObject({ kind: 'failed', resumable: true });
    expect(fake.calls.complete).toBe(1);
    // The platform saying the storage was out of reach is asked again.
    const down = fakeUpload({ partSize: 4 });
    down.hooks.complete = (n) => {
      if (n === 1) throw new SourceUploadStepError('down', { reason: 'source_unreachable', status: 503 });
    };
    await run(down, fileOf(8));
    expect(down.calls.complete).toBe(2);
  });
});

describe('a clean-up that never settles', () => {
  it('does not hold a cancelled upload open past its bound', async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeUpload({ partSize: 4 });
      fake.steps.abort = () => new Promise<void>(() => undefined);
      const cancel = new AbortController();
      fake.hooks.stored = (part) => {
        if (part === 1) cancel.abort();
      };
      const settled = failure(run(fake, fileOf(12), { concurrency: 1, signal: cancel.signal, abortTimeoutMs: 2000 }));
      await vi.advanceTimersByTimeAsync(1999);
      let done = false;
      void settled.then(() => (done = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(await settled).toMatchObject({ kind: 'cancelled' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('abortSourceUpload', () => {
  it('ends a stored session, and counts a session that is already gone as ended', async () => {
    const fake = fakeUpload({ partSize: 4 });
    await abortSourceUpload(fake.steps, 's9');
    expect(fake.calls.abort).toBe(1);
    await abortSourceUpload({ abort: refuseExpired }, 's1');
    // It asks again while only the connection fails, and gives up with the error on the third.
    vi.useFakeTimers();
    try {
      let calls = 0;
      const flaky = abortSourceUpload({ abort: async () => { if (++calls < 3) throw new TypeError('dropped'); } }, 's1');
      await vi.advanceTimersByTimeAsync(20_000);
      await flaky;
      expect(calls).toBe(3);
      let down = 0;
      const dead = expect(abortSourceUpload({ abort: async () => { down++; throw new TypeError('dropped'); } }, 's1')).rejects.toBeInstanceOf(TypeError);
      await vi.advanceTimersByTimeAsync(20_000);
      await dead;
      expect(down).toBe(3);
    } finally {
      vi.useRealTimers();
    }
    // With a bound, it returns normally when the bound passes, whether or not the abort was heeded.
    vi.useFakeTimers();
    try {
      let signalled = false;
      const hung = abortSourceUpload({ abort: (_id, { signal }) => new Promise<void>(() => signal.addEventListener('abort', () => (signalled = true))) }, 's1', { timeoutMs: 1000 });
      await vi.advanceTimersByTimeAsync(1001);
      await expect(hung).resolves.toBeUndefined();
      expect(signalled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    await expect(abortSourceUpload({ abort: refuseOther }, 's1')).rejects.toBeInstanceOf(SourceUploadStepError);
  });
});
const refuseExpired = async () => {
  throw new SourceUploadStepError('gone', { reason: 'source_upload_expired' });
};
const refuseOther = async () => {
  throw new SourceUploadStepError('no', { reason: 'source_credential_refused' });
};
