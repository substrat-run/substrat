import { SourceUploadStepError, type PutRequest, type PutResponse, type SourceUploadLink, type SourceUploadPlan, type SourceUploadSteps } from '../src/source-upload.js';

/**
 * A fake of the platform's five steps and of an S3-compatible store behind its links, as far as the
 * browser can see either: links that expire against an injected clock, a store that takes parts in any
 * order, and the platform's refusals by reason. No timers, no network.
 */
export interface FakeOptions {
  /** Part size the fake plans with; the real one is 16 MiB, a test uses a few bytes. */
  partSize?: number;
  /** Seconds a link lives, against the fake clock. */
  linkSeconds?: number;
  /** Whether a browser may read the ETag header, as with CORS `ExposeHeaders`. */
  exposeEtag?: boolean;
  /** Files up to this many bytes are planned as one PUT. */
  singleUpTo?: number;
}

export interface Sent {
  part: number;
  url: string;
  headers: Record<string, string>;
  size: number;
}

export function fakeUpload(options: FakeOptions = {}) {
  const partSize = options.partSize ?? 4;
  const linkSeconds = options.linkSeconds ?? 300;
  const clock = { ms: Date.parse('2026-12-25T10:00:00.537Z') };
  const now = () => clock.ms;

  let nextSession = 1;
  const sessions = new Map<string, { plan: SourceUploadPlan; size: number; ended?: 'completed' | 'aborted'; completes: number }>();
  /** What the store holds: session → part → bytes. */
  const store = new Map<string, Map<number, Uint8Array>>();
  const linkOwner = new Map<string, { sessionId: string; part: number; expires: number; size: number }>();
  let nextLink = 1;

  const calls = { start: 0, parts: 0, status: 0, complete: 0, abort: 0 };
  const asked: number[][] = [];
  const puts: Sent[] = [];
  const completedWith: ({ number: number; etag: string }[] | undefined)[] = [];
  const landed: { sessionId: string; bytes: Uint8Array }[] = [];

  /** Hooks a test sets to make something go wrong. */
  const hooks: {
    start?: (n: number) => void;
    parts?: (n: number, numbers: number[]) => void;
    status?: (n: number) => void;
    complete?: (n: number) => void;
    /** Return a status to answer instead of storing the part (or throw to drop the connection). */
    put?: (request: Sent, attempt: number) => PutResponse | undefined | Promise<PutResponse | undefined>;
    /** Called when a part has been stored. */
    stored?: (part: number) => void;
  } = {};
  const attempts = new Map<number, number>();

  const sessionOf = (id: string) => {
    const s = sessions.get(id);
    if (!s || s.ended) throw new SourceUploadStepError('gone', { reason: 'source_upload_expired', status: 404 });
    return s;
  };

  const steps: SourceUploadSteps = {
    async start(file) {
      calls.start++;
      hooks.start?.(calls.start);
      const plan: SourceUploadPlan = file.size <= (options.singleUpTo ?? 0) ? { kind: 'single' } : { kind: 'multipart', partSize, partCount: Math.max(1, Math.ceil(file.size / partSize)) };
      const sessionId = `s${nextSession++}`;
      sessions.set(sessionId, { plan, size: file.size, completes: 0 });
      store.set(sessionId, new Map());
      return { sessionId, plan, expiresAt: new Date(now() + 86_400_000).toISOString() };
    },
    async parts(sessionId, parts) {
      calls.parts++;
      asked.push(parts.map((p) => p.number));
      hooks.parts?.(calls.parts, parts.map((p) => p.number));
      const s = sessionOf(sessionId);
      if (parts.length > 100) throw new SourceUploadStepError('too many', { code: 'validation_failed', status: 400 });
      const links: SourceUploadLink[] = parts.map(({ number }) => {
        const size = s.plan.kind === 'single' ? s.size : number < s.plan.partCount ? s.plan.partSize : s.size - s.plan.partSize * (s.plan.partCount - 1);
        const url = `https://store.example/${sessionId}/${number}?sig=${nextLink++}`;
        const expires = now() + linkSeconds * 1000;
        linkOwner.set(url, { sessionId, part: number, expires, size });
        return { number, url, expiresAt: new Date(expires).toISOString(), headers: { 'content-length': String(size), ...(s.plan.kind === 'single' ? { 'content-type': 'application/pdf', 'if-none-match': '*' } : {}) } };
      });
      return { links };
    },
    async status(sessionId) {
      calls.status++;
      hooks.status?.(calls.status);
      const s = sessionOf(sessionId);
      const held = store.get(sessionId) as Map<number, Uint8Array>;
      if (s.plan.kind === 'single') return { kind: 'single', present: held.has(1) };
      const received = [...held].map(([number, bytes]) => ({ number, size: bytes.length })).sort((a, b) => a.number - b.number);
      const missing = Array.from({ length: s.plan.partCount }, (_, i) => i + 1).filter((n) => !held.has(n));
      return { kind: 'multipart', received, missing };
    },
    async complete(sessionId, etags) {
      calls.complete++;
      completedWith.push(etags);
      hooks.complete?.(calls.complete);
      const s = sessionOf(sessionId);
      const held = store.get(sessionId) as Map<number, Uint8Array>;
      const count = s.plan.kind === 'single' ? 1 : s.plan.partCount;
      if (held.size !== count) throw new SourceUploadStepError('short', { reason: 'source_upload_incomplete', status: 409 });
      const bytes = new Uint8Array(s.size);
      let at = 0;
      for (let n = 1; n <= count; n++) {
        const part = held.get(n) as Uint8Array;
        bytes.set(part, at);
        at += part.length;
      }
      s.ended = 'completed';
      landed.push({ sessionId, bytes });
      return { itemId: `item-${sessionId}` };
    },
    async abort(sessionId) {
      calls.abort++;
      const s = sessions.get(sessionId);
      if (!s) return;
      s.ended = 'aborted';
      store.delete(sessionId);
    },
  };

  let heldNow = 0;
  /** The most bytes any moment had in flight at the store: what the browser holds in memory at once. */
  const held = { max: 0, slices: 0 };
  /** The browser, sending to the store. `onTick` lets a test hold a part to reorder arrivals. */
  const put = async (request: PutRequest): Promise<PutResponse> => {
    const owner = linkOwner.get(request.url);
    if (!owner) throw new Error('a link the platform never issued');
    heldNow += request.body.size;
    held.slices++;
    held.max = Math.max(held.max, heldNow);
    try {
      const sent: Sent = { part: owner.part, url: request.url, headers: request.headers, size: request.body.size };
      puts.push(sent);
      const attempt = (attempts.get(owner.part) ?? 0) + 1;
      attempts.set(owner.part, attempt);
      const forced = await hooks.put?.(sent, attempt);
      if (forced) return forced;
      if (now() > owner.expires) return { status: 403, etag: null };
      if (request.body.size !== owner.size) return { status: 400, etag: null };
      const bytes = new Uint8Array(await request.body.arrayBuffer());
      if (request.signal.aborted) throw new DOMException('aborted', 'AbortError');
      request.onProgress(bytes.length);
      (store.get(owner.sessionId) as Map<number, Uint8Array>).set(owner.part, bytes);
      hooks.stored?.(owner.part);
      return { status: 200, etag: options.exposeEtag === false ? null : `"etag-${owner.part}"` };
    } finally {
      heldNow -= request.body.size;
    }
  };

  /** No real waiting: the sleeps are recorded and the clock moves by them. */
  const sleeps: number[] = [];
  const sleep = async (ms: number) => {
    sleeps.push(ms);
    clock.ms += ms;
  };

  return { steps, put, sleep, now, clock, calls, asked, puts, completedWith, landed, store, sessions, hooks, held, sleeps, partSize };
}

/** Bytes that tell their own position, so a part in the wrong place is seen. */
export const bytesOf = (n: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) % 251);
export const fileOf = (n: number, name = 'report.pdf', lastModified = 1_700_000_000_000): File => new File([bytesOf(n) as BlobPart], name, { type: 'application/pdf', lastModified });
