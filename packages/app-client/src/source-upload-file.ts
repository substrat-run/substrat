/**
 * Upload one file from the browser straight to the customer's own storage, in parts (#4315,
 * `docs/rfc/source-item-presign.md` §5). Framework-free and dependency-free: it slices with
 * `Blob.slice`, never reads the file whole, and holds no credential. The app supplies its own five
 * steps (`start`, `parts`, `status`, `complete`, `abort`), which are the app's own operations and routes;
 * each mints its own proof for the person who is signed in, so nothing here can be used to upload
 * without one.
 *
 * The numbers below are the platform's (`@substrat-run/contracts`, `source-upload.ts`), written here
 * because this entry carries no dependency; a test pins each to its source.
 */

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

/** The limits the platform holds a person and a session to. Pinned to `@substrat-run/contracts` by a test. */
export const SOURCE_UPLOAD_CLIENT_LIMITS = {
  /** One file, at most (`SOURCE_UPLOAD_MAX_BYTES`). */
  maxBytes: 50 * GiB,
  /** One `PUT` up to this, and every part but the last this size (`SOURCE_UPLOAD_PART_BYTES`). */
  partBytes: 16 * MiB,
  /** Links one `parts` call may ask for (`SOURCE_UPLOAD_PARTS_PER_CALL`). */
  partsPerCall: 100,
  /** `status` calls one session is given (`SOURCE_UPLOAD_STATUS_CALLS_PER_SESSION`). */
  statusCalls: 20,
  /** `complete` calls one session is given (`SOURCE_UPLOAD_COMPLETE_ATTEMPTS_PER_SESSION`). */
  completeCalls: 5,
  /** Uploads one person holds open in a scope (`SOURCE_UPLOADS_OPEN_PER_PERSON`). */
  openPerPerson: 5,
  /** Declared bytes of those open uploads (`SOURCE_UPLOAD_OPEN_BYTES_PER_PERSON`). */
  openBytesPerPerson: 100 * GiB,
} as const;

/** `parts` calls one session is given for a plan of `planParts` parts (`sourceUploadPartsCallCeiling`). */
export const sourceUploadPartsCallCeiling = (planParts: number): number => 2 * planParts + 2;

// ─── What the app supplies ───────────────────────────────────────────────────────────────────────

/** What the app is told about the file: the three facts a resume checks, and its type. */
export interface SourceUploadFile {
  name: string;
  size: number;
  /** `application/octet-stream` when the browser knows none. */
  type: string;
  lastModified: number;
}

export type SourceUploadPlan = { kind: 'single' } | { kind: 'multipart'; partSize: number; partCount: number };

/** One link the bytes go to, and every header to send with it, as the platform answered. */
export interface SourceUploadLink {
  number: number;
  url: string;
  expiresAt: string;
  headers: Record<string, string>;
}

export type SourceUploadStatus =
  | { kind: 'multipart'; received: { number: number; size: number }[]; missing: number[] }
  | { kind: 'single'; present: boolean };

/** What every step is handed besides its own input: abort the request when this fires. */
export interface StepOptions {
  signal: AbortSignal;
}

/**
 * The five steps, each an operation of the app's own, called for the person who is signed in. A step
 * that is refused throws; to let the helper tell a refusal from a dropped connection, throw
 * {@link SourceUploadStepError} (or build it from a response with {@link readStepAnswer}).
 */
export interface SourceUploadSteps {
  /** Start a session for this file. Answers the session, the plan, and when it expires. */
  start(file: SourceUploadFile, options: StepOptions): Promise<{ sessionId: string; plan: SourceUploadPlan; expiresAt?: string }>;
  /** One link per part asked for (at most 100). */
  parts(sessionId: string, parts: { number: number }[], options: StepOptions): Promise<{ links: SourceUploadLink[] }>;
  /** What the storage has received. */
  status(sessionId: string, options: StepOptions): Promise<SourceUploadStatus>;
  /** Finish the session. `etags` only when the app asked for them (`reportEtags`). */
  complete(sessionId: string, etags: { number: number; etag: string }[] | undefined, options: StepOptions): Promise<{ itemId: string }>;
  /** End the session and the storage's upload with it. */
  abort(sessionId: string, options: StepOptions): Promise<void>;
}

/** What an app keeps to resume after a reload: given by {@link UploadOptions.onSession}. Holds no secret. */
export interface SourceUploadSession {
  sessionId: string;
  plan: SourceUploadPlan;
  file: Pick<SourceUploadFile, 'name' | 'size' | 'lastModified'>;
  expiresAt?: string;
}

export interface PutRequest {
  url: string;
  headers: Record<string, string>;
  body: Blob;
  signal: AbortSignal;
  /** Bytes of the body sent so far. */
  onProgress(sent: number): void;
  /** Drop the request when no byte has gone for this long (0: never). */
  stallMs?: number;
}
/** `etag` is `null` when the storage does not expose it to the page. */
export interface PutResponse {
  status: number;
  etag: string | null;
  /** The storage's `Retry-After`, in seconds, when it sent one the page may read. */
  retryAfterSeconds?: number;
}
/** Send one body to one link. Rejects on a dropped connection; never on a status. */
export type SourcePut = (request: PutRequest) => Promise<PutResponse>;

// ─── Refusals ────────────────────────────────────────────────────────────────────────────────────

/**
 * A refused step, as the helper reads it. `reason` is the platform's (`source_upload_expired`,
 * `source_item_exists`, …), `code` its problem code (`rate_limited`, …).
 */
export class SourceUploadStepError extends Error {
  readonly reason: string | undefined;
  readonly code: string | undefined;
  readonly status: number | undefined;
  readonly retryAfterSeconds: number | undefined;
  constructor(message: string, detail: { reason?: string; code?: string; status?: number; retryAfterSeconds?: number } = {}) {
    super(message);
    this.name = 'SourceUploadStepError';
    this.reason = detail.reason;
    this.code = detail.code;
    this.status = detail.status;
    this.retryAfterSeconds = detail.retryAfterSeconds;
  }
}

/**
 * The answer of one of the app's routes: its JSON, or a {@link SourceUploadStepError} carrying the
 * problem document's `reason`, `code` and `Retry-After`. A body that is not a problem document is a
 * refusal with only its status, and a dropped connection (a rejected `fetch`) is left as it is.
 */
export async function readStepAnswer(response: Response): Promise<unknown> {
  if (response.ok) return response.status === 204 ? {} : await response.json();
  let problem: { reason?: unknown; code?: unknown } = {};
  try {
    problem = (await response.json()) as typeof problem;
  } catch {
    // Not a problem document: the status is all there is.
  }
  const retry = Number(response.headers.get('retry-after'));
  throw new SourceUploadStepError(`the upload step answered ${response.status}`, {
    ...(typeof problem.reason === 'string' ? { reason: problem.reason } : {}),
    ...(typeof problem.code === 'string' ? { code: problem.code } : {}),
    status: response.status,
    ...(Number.isFinite(retry) && retry > 0 ? { retryAfterSeconds: retry } : {}),
  });
}

/** Why an upload ended without a file. */
export type SourceUploadFailure =
  /** The platform said no, and saying it again changes nothing: show `reason` to the person. */
  | 'refused'
  /** The connection, the storage or the platform kept failing past the tries; the session is still open and resumes. */
  | 'failed'
  /** The app cancelled it, and the session was aborted. */
  | 'cancelled'
  /** Over the platform's ceiling: refused before anything was sent. */
  | 'too-large'
  /** A resume was handed another file than the one that started. */
  | 'different-file'
  /** The plan the platform answered cannot carry this file, or a link asked for something a browser cannot send. */
  | 'plan';

export class SourceUploadError extends Error {
  readonly kind: SourceUploadFailure;
  readonly reason: string | undefined;
  readonly code: string | undefined;
  readonly retryAfterSeconds: number | undefined;
  /** The session, once there is one: with `resumable`, what to hand back as `resume`. */
  readonly sessionId: string | undefined;
  /** Whether {@link UploadOptions.resume} can carry on from `sessionId`. */
  readonly resumable: boolean;
  constructor(
    kind: SourceUploadFailure,
    message: string,
    detail: { reason?: string | undefined; code?: string | undefined; retryAfterSeconds?: number | undefined; sessionId?: string | undefined; resumable?: boolean; cause?: unknown } = {},
  ) {
    super(message, detail.cause === undefined ? undefined : { cause: detail.cause });
    this.name = 'SourceUploadError';
    this.kind = kind;
    this.reason = detail.reason;
    this.code = detail.code;
    this.retryAfterSeconds = detail.retryAfterSeconds;
    this.sessionId = detail.sessionId;
    this.resumable = detail.resumable ?? false;
  }
}

/**
 * How each platform refusal is treated (§5.11). `retry`: the platform could not reach the storage, so
 * the step is asked again with back-off. `person`: tell the person; nothing here helps.
 * `reconcile`: a completion that found the parts short, so the missing parts are sent and it is asked
 * again. `restart`: the session is gone; the person starts the upload again.
 */
export const SOURCE_UPLOAD_REFUSAL_HANDLING: Readonly<Record<string, 'retry' | 'person' | 'reconcile' | 'restart'>> = {
  source_unreachable: 'retry',
  source_upload_incomplete: 'reconcile',
  source_upload_expired: 'restart',
  source_upload_refused: 'restart',
  source_upload_folder_changed: 'person',
  source_write_refused: 'person',
  source_name_refused: 'person',
  source_upload_too_large: 'person',
  source_type_refused: 'person',
  source_item_exists: 'person',
  source_item_gone: 'person',
  source_disconnected: 'person',
  source_presign_unsupported: 'person',
  source_credential_refused: 'person',
};

/**
 * The refusals that say a session can never continue: too large for what was declared, a session that is
 * gone or already ended, or access that was withdrawn (the binding, the connection or its credential).
 * Only on one of these does anything abort a session on its own; losing the parts already sent is worse
 * than a session that stays open until it expires, so every other refusal leaves it resumable.
 */
export const SOURCE_UPLOAD_SESSION_ENDING_REASONS: ReadonlySet<string> = new Set([
  'source_upload_too_large',
  'source_upload_expired',
  'source_upload_refused',
  'source_write_refused',
  'source_disconnected',
  'source_credential_refused',
]);

interface Refusal {
  reason: string | undefined;
  code: string | undefined;
  status: number | undefined;
  retryAfterSeconds: number | undefined;
}
const refusalOf = (err: unknown): Refusal => {
  const e = (err ?? {}) as Record<string, unknown>;
  const p = (typeof e.problem === 'object' && e.problem !== null ? e.problem : {}) as Record<string, unknown>;
  const str = (...v: unknown[]) => v.find((x): x is string => typeof x === 'string');
  const num = (...v: unknown[]) => v.find((x): x is number => typeof x === 'number');
  return {
    reason: str(e.reason, p.reason),
    code: str(e.code, e.problemCode, p.code),
    status: num(e.status, p.status),
    retryAfterSeconds: num(e.retryAfterSeconds),
  };
};
/** A step that failed with no word from the platform: a dropped connection, or a server that was down. */
const isTransient = (r: Refusal): boolean =>
  r.reason === 'source_unreachable' ||
  (r.reason === undefined && r.code !== 'rate_limited' && (r.status === undefined || r.status >= 500 || r.status === 408));

// ─── Options ─────────────────────────────────────────────────────────────────────────────────────

export interface UploadProgress {
  /** Bytes the storage has taken, counting what arrived before a resume. */
  loaded: number;
  total: number;
}

export interface UploadOptions {
  /** The file's name, for a `Blob`, which has none. A `File` carries its own. */
  name?: string;
  /** Cancels the upload: in-flight requests stop and the session is aborted. */
  signal?: AbortSignal;
  /** Bytes sent, as they go. A retried part takes its own bytes back, so `loaded` can step down. */
  onProgress?: (progress: UploadProgress) => void;
  /** Called once the session exists (and when a resume takes one up): keep it to resume after a reload. */
  onSession?: (session: SourceUploadSession) => void;
  /** Carry on a session a reload interrupted. Checked against the file by name, size and last-modified time. */
  resume?: SourceUploadSession;
  /**
   * Parts sent at once, 3 by default. A browser keeps six connections to one host over HTTP/1.1, three
   * leave room for the app's own requests, and three 16 MiB parts are 48 MiB in flight at most. A slow
   * line also gives each part a larger share of it, and a link lives five minutes.
   */
  concurrency?: number;
  /** Links asked for in one call, the concurrency by default, never over 100. Asked just before use. */
  linkBatch?: number;
  /** Tries for one part and for one step: the first, and up to this many less one more. 4 by default. */
  maxTries?: number;
  /** Completions to try, 2 by default (a refused one is followed by the missing parts). At most 5. */
  completeTries?: number;
  /** First back-off, 500 ms, doubled each try up to `maxBackoffMs`, 8 s, and jittered. */
  backoffMs?: number;
  maxBackoffMs?: number;
  /** Largest file, the platform's 50 GiB by default; a lower number refuses before anything is sent. */
  maxBytes?: number;
  /** Send each part's `ETag` (when the storage exposes it) with the completion, for the platform to compare. Off by default. */
  reportEtags?: boolean;
  /** A link with less life than this is not used, and a fresh one is asked for. 20 s by default. */
  linkMarginMs?: number;
  /** A part that sends no byte for this long is dropped and tried again, 60 s by default; 0 turns it off. Only the default `XMLHttpRequest` transport can tell. */
  stallMs?: number;
  /** The most the clean-up after a cancel or a plan error may take, 10 s by default: the abort is asked again within it, and given up at it. */
  abortTimeoutMs?: number;
  /** Send one body. The default is `XMLHttpRequest` (it reports progress), or `fetch` where there is none. */
  put?: SourcePut;
  /** Wait. Cut short, with the signal's reason, when the signal fires. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

export interface UploadResult {
  sessionId: string;
  /** The item the platform landed. */
  itemId: string;
  /** Bytes of the parts this call sent, each counted once. Less than the file's size on a resume. */
  sentBytes: number;
  resumed: boolean;
}

/** The three facts a resume compares. */
export const sourceUploadFingerprint = (file: Blob & { name?: string; lastModified?: number }, name?: string): Pick<SourceUploadFile, 'name' | 'size' | 'lastModified'> => ({
  name: file.name ?? name ?? '',
  size: file.size,
  lastModified: file.lastModified ?? 0,
});

// ─── The default transport ───────────────────────────────────────────────────────────────────────

const retryAfter = (header: string | null): { retryAfterSeconds?: number } => {
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0 ? { retryAfterSeconds: Math.min(seconds, 3600) } : {};
};

const FORBIDDEN_TO_SET = new Set(['content-length', 'host', 'connection']);

/** XHR reports upload progress, which `fetch` does not; it is what a browser has, and `fetch` is the fallback. */
export const defaultSourcePut: SourcePut = (request) => {
  const abortError = () => new DOMException('aborted', 'AbortError');
  if (typeof XMLHttpRequest === 'undefined') {
    return fetch(request.url, {
      method: 'PUT',
      headers: Object.fromEntries(Object.entries(request.headers).filter(([k]) => !FORBIDDEN_TO_SET.has(k.toLowerCase()))),
      body: request.body,
      signal: request.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    }).then((r) => ({ status: r.status, etag: r.headers.get('etag'), ...retryAfter(r.headers.get('retry-after')) }));
  }
  return new Promise<PutResponse>((resolve, reject) => {
    if (request.signal.aborted) return reject(abortError());
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', request.url);
    for (const [name, value] of Object.entries(request.headers)) if (!FORBIDDEN_TO_SET.has(name.toLowerCase())) xhr.setRequestHeader(name, value);
    // A connection that stops without an error never reaches the retry logic: no byte for `stallMs` drops it.
    let stalled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watch = () => {
      if (timer !== undefined) clearTimeout(timer);
      if (request.stallMs) {
        timer = setTimeout(() => {
          stalled = true;
          xhr.abort();
        }, request.stallMs);
      }
    };
    xhr.upload.onprogress = (e) => {
      watch();
      request.onProgress(e.loaded);
    };
    const stop = () => xhr.abort();
    request.signal.addEventListener('abort', stop, { once: true });
    const finish = () => {
      if (timer !== undefined) clearTimeout(timer);
      request.signal.removeEventListener('abort', stop);
    };
    xhr.onload = () => {
      finish();
      resolve({ status: xhr.status, etag: xhr.getResponseHeader('ETag'), ...retryAfter(xhr.getResponseHeader('Retry-After')) });
    };
    xhr.onerror = () => {
      finish();
      reject(new TypeError('the connection to the storage dropped'));
    };
    xhr.onabort = () => {
      finish();
      reject(stalled ? new TypeError('the connection to the storage stalled') : abortError());
    };
    watch();
    xhr.send(request.body);
  });
};

const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

// ─── The upload ──────────────────────────────────────────────────────────────────────────────────

/** Ends the whole upload with this error, whichever part it came from. */
class Stop extends Error {
  constructor(readonly error: SourceUploadError) {
    super(error.message);
  }
}

/**
 * Upload `file` through the app's `steps`: start (or resume), send the parts a few at a time, complete.
 * Resolves with the landed item, or rejects with a {@link SourceUploadError}.
 *
 * - **Nothing leaves before the plan fits.** A file over `maxBytes` is refused before any step is called.
 * - **Memory:** each part is a `Blob.slice`, a reference the browser reads as it sends; at most
 *   `concurrency` of them are open, so no more than `concurrency` times the part size is in flight.
 * - **Links** are asked for in batches shortly before use, never before the part's turn, and a part
 *   that fails or whose link has run out is sent on a fresh one. Exactly the headers a link answers are
 *   sent (the browser sets `Content-Length`; a link naming another length than the slice fails the
 *   upload as `plan`, since the storage would refuse it).
 * - **Resume** is checked by name, size and last-modified time. A `Blob` has no last-modified time, so for
 *   one only the name (`options.name`) and the size are checked. Two tabs on one file are not coordinated:
 *   both could resume the session and spend its ceilings, and the second completion is refused. Take a lock
 *   (`navigator.locks.request(sessionId, …)`) around a resume where that can happen.
 * - **Cancelling** during `complete` ends as `cancelled`, but the file may already have landed: the platform
 *   finishes a completion it has begun.
 * - **Ceilings:** every request counts, a retried step included: `parts` calls stay within the session's `2 × parts + 2`, `status` reads within 20,
 *   completions within 5; the helper stops itself before the platform has to.
 */
export async function uploadSourceFile(file: Blob & { name?: string; lastModified?: number }, steps: SourceUploadSteps, options: UploadOptions = {}): Promise<UploadResult> {
  const limits = SOURCE_UPLOAD_CLIENT_LIMITS;
  const put = options.put ?? defaultSourcePut;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  // A number that is not a finite one (NaN, Infinity) is the default: a NaN try count would never be reached.
  const num = (v: number | undefined, fallback: number, min: number): number => Math.max(min, Math.floor(typeof v === 'number' && Number.isFinite(v) ? v : fallback));
  const concurrency = num(options.concurrency, 3, 1);
  const linkBatch = Math.min(limits.partsPerCall, num(options.linkBatch, concurrency, 1));
  const maxTries = num(options.maxTries, 4, 1);
  const completeTries = Math.min(limits.completeCalls, num(options.completeTries, 2, 1));
  const backoffMs = num(options.backoffMs, 500, 0);
  const maxBackoffMs = num(options.maxBackoffMs, 8000, 0);
  const linkMarginMs = num(options.linkMarginMs, 20_000, 0);
  const stallMs = num(options.stallMs, 60_000, 0);
  const abortTimeoutMs = num(options.abortTimeoutMs, 10_000, 1);
  const outside = options.signal;

  const info: SourceUploadFile = { ...sourceUploadFingerprint(file, options.name), type: file.type || 'application/octet-stream' };
  const total = info.size;
  if (!Number.isSafeInteger(total) || total < 0) throw new SourceUploadError('plan', 'the file has no usable size');
  if (total > Math.min(options.maxBytes ?? limits.maxBytes, limits.maxBytes)) {
    throw new SourceUploadError('too-large', `the file is larger than ${Math.min(options.maxBytes ?? limits.maxBytes, limits.maxBytes)} bytes`, { reason: 'source_upload_too_large' });
  }
  if (options.resume) {
    const was = options.resume.file;
    if (was.name !== info.name || was.size !== info.size || was.lastModified !== info.lastModified) {
      throw new SourceUploadError('different-file', 'this is not the file that was being uploaded (name, size or last-modified time differ)');
    }
  }
  if (outside?.aborted) throw new SourceUploadError('cancelled', 'cancelled before it began');

  // One signal for everything this call has in flight: the app's, or the first failure's.
  const inner = new AbortController();
  const onOutside = () => inner.abort(outside?.reason);
  outside?.addEventListener('abort', onOutside, { once: true });
  const { signal } = inner;
  let sessionId: string | undefined = options.resume?.sessionId;
  const step: StepOptions = { signal };

  const wait = (ms: number) => sleep(ms, signal);
  const delayFor = (tries: number, retryAfterSeconds?: number): number => {
    const cap = Math.min(maxBackoffMs, backoffMs * 2 ** (tries - 1));
    return Math.max(cap * (0.5 + random() / 2), (retryAfterSeconds ?? 0) * 1000);
  };
  const failed = (message: string, cause: unknown, refusal?: Refusal): SourceUploadError =>
    new SourceUploadError('failed', message, { reason: refusal?.reason, code: refusal?.code, sessionId, resumable: sessionId !== undefined, cause });
  /** A platform refusal, as the person is told it. */
  const refused = (r: Refusal, cause: unknown): SourceUploadError =>
    new SourceUploadError('refused', r.reason ?? r.code ?? 'the platform refused the upload', {
      reason: r.reason,
      code: r.code,
      retryAfterSeconds: r.retryAfterSeconds,
      sessionId,
      // Only a reason that says the session can never continue ends it; any other refusal keeps what was sent.
      resumable: sessionId !== undefined && !(r.reason !== undefined && SOURCE_UPLOAD_SESSION_ENDING_REASONS.has(r.reason)),
      cause,
    });

  /** One step, asked again with back-off while only the connection or the storage failed. */
  async function call<T>(name: string, run: () => Promise<T>, { tries = maxTries, onlyUnreachable = false } = {}): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await run();
      } catch (err) {
        if (signal.aborted || err instanceof Stop) throw err;
        const r = refusalOf(err);
        if (!isTransient(r)) {
          // An open session stays open (`rate_limited` is waited out and resumed) unless the reason ends it.
          throw refused(r, err);
        }
        // A step whose answer may have been lost after it took effect is asked again only on the platform's word that it did not.
        if (attempt >= tries || (onlyUnreachable && r.reason !== 'source_unreachable')) throw failed(`the ${name} step kept failing`, err, r);
        await wait(delayFor(attempt, r.retryAfterSeconds));
      }
    }
  }

  let statusReads = 0;
  let partsCalls = 0;
  let completeCalls = 0;
  let plan: SourceUploadPlan;
  let partCount: number;
  let sizeOf: (n: number) => number;
  /** Parts known to be at the storage (this call's, or its own list's), each counted once, with the bytes it holds. */
  const arrived = new Map<number, number>();
  const sent = new Map<number, number>();
  /** Parts this call has sent, once each, for `sentBytes`. */
  const sentParts = new Set<number>();
  const etags = new Map<number, string>();
  let lastLoaded = -1;
  const report = () => {
    let loaded = 0;
    for (const size of arrived.values()) loaded += size;
    for (const [n, s] of sent) if (!arrived.has(n)) loaded += Math.min(s, sizeOf(n));
    loaded = Math.min(loaded, total);
    if (loaded !== lastLoaded) {
      lastLoaded = loaded;
      options.onProgress?.({ loaded, total });
    }
  };

  const abortQuietly = async () => {
    if (sessionId === undefined) return;
    const id = sessionId;
    // The upload's own signal is spent; the abort has a signal of its own, asked again a few times, and the
    // whole of it is bounded: a callback that never settles must not hold the upload (or a queue's slot) open.
    await withDeadline(abortTimeoutMs, (own) => abortWithRetries(steps, id, own, delayFor)).catch(() => undefined);
  };

  try {
    // ── Start, or take up the session a reload left.
    if (options.resume) {
      plan = options.resume.plan;
      sessionId = options.resume.sessionId;
    } else {
      let started: Awaited<ReturnType<SourceUploadSteps['start']>>;
      try {
        // Not asked again on a failure it cannot read: a start that did reach the platform has counted.
        started = await steps.start(info, step);
      } catch (err) {
        if (signal.aborted) throw err;
        const r = refusalOf(err);
        throw isTransient(r) ? failed('the start step failed', err, r) : refused(r, err);
      }
      sessionId = started.sessionId;
      plan = started.plan;
      if (signal.aborted) throw signal.reason;
    }
    // A plan the file cannot go through is the platform's to answer for, and ours not to guess at.
    if (plan.kind === 'single') {
      partCount = 1;
      if (total > limits.partBytes) throw new Stop(new SourceUploadError('plan', 'the plan is one PUT, for a file larger than 16 MiB', { sessionId }));
      sizeOf = () => total;
    } else {
      const { partSize, partCount: count } = plan;
      if (!(partSize > 0) || count !== Math.max(1, Math.ceil(total / partSize)) || count > 10_000) {
        throw new Stop(new SourceUploadError('plan', 'the plan does not fit the size of the file', { sessionId }));
      }
      partCount = count;
      sizeOf = (n) => (n < count ? partSize : total - partSize * (count - 1));
    }
    options.onSession?.({ sessionId, plan, file: sourceUploadFingerprint(file, options.name), ...(options.resume?.expiresAt !== undefined ? { expiresAt: options.resume.expiresAt } : {}) });
    const resumed = options.resume !== undefined;

    // ── What is missing: everything on a fresh start, the storage's word on a resume.
    const readStatus = async (): Promise<number[]> => {
      const answer = await call('status', () => {
        // Every request is one the platform counts, however many the helper made of one step.
        if (++statusReads > limits.statusCalls) throw new Stop(failed('the session has no more status reads', undefined));
        return steps.status(sessionId as string, step);
      });
      // The storage's list is the truth: a part this call sent that it does not list is lost, and is counted so no more.
      arrived.clear();
      if (answer.kind === 'single') {
        if (plan.kind !== 'single') throw new Stop(new SourceUploadError('plan', 'the status answered for a single PUT in a multipart plan', { sessionId }));
        if (answer.present) arrived.set(1, total);
        return answer.present ? [] : [1];
      }
      if (plan.kind !== 'multipart') throw new Stop(new SourceUploadError('plan', 'the status answered for parts in a single-PUT plan', { sessionId }));
      const have = new Set<number>();
      for (const p of answer.received) {
        if (p.number >= 1 && p.number <= partCount && p.size === sizeOf(p.number)) {
          have.add(p.number);
          arrived.set(p.number, p.size);
        }
      }
      // A part the storage lists at another size is sent again, whatever `missing` says.
      return Array.from({ length: partCount }, (_, i) => i + 1).filter((n) => !have.has(n));
    };

    const links = new Map<number, SourceUploadLink>();
    let asking: Promise<void> | undefined;
    const usable = (l: SourceUploadLink | undefined): l is SourceUploadLink => l !== undefined && Date.parse(l.expiresAt) - now() > linkMarginMs;

    /** A link for part `n`, asked for together with the next parts still waiting for one. */
    const linkFor = async (n: number, pending: () => number[], fresh: boolean): Promise<SourceUploadLink> => {
      if (fresh) links.delete(n);
      for (;;) {
        const have = links.get(n);
        if (usable(have)) return have;
        if (asking) {
          await asking;
          continue;
        }
        const wanted = [n];
        if (!fresh) for (const m of pending()) if (wanted.length < linkBatch && m !== n && !usable(links.get(m))) wanted.push(m);
        const asked = (async () => {
          const answer = await call('parts', () => {
            if (++partsCalls > sourceUploadPartsCallCeiling(partCount)) throw new Stop(failed("the session's parts calls are used up", undefined));
            return steps.parts(sessionId as string, wanted.map((number) => ({ number })), step);
          });
          for (const l of answer.links) if (wanted.includes(l.number)) links.set(l.number, l);
        })();
        asking = asked.finally(() => {
          asking = undefined;
        });
        await asking;
        if (!links.has(n)) throw new Stop(new SourceUploadError('plan', `the platform gave no link for part ${n}`, { sessionId }));
      }
    };

    const sendPart = async (n: number, pending: () => number[]): Promise<void> => {
      const size = sizeOf(n);
      for (let tries = 1; ; tries++) {
        const link = await linkFor(n, pending, tries > 1);
        const declared = Object.entries(link.headers).find(([k]) => k.toLowerCase() === 'content-length');
        if (declared && declared[1] !== String(size)) {
          throw new Stop(new SourceUploadError('plan', `the link for part ${n} names another length than the part`, { sessionId }));
        }
        const start = plan.kind === 'single' ? 0 : (n - 1) * plan.partSize;
        const body = file.slice(start, start + size);
        sent.set(n, 0);
        let response: PutResponse | undefined;
        let dropped: unknown;
        try {
          response = await put({
            url: link.url,
            headers: link.headers,
            body,
            signal,
            stallMs,
            onProgress: (s) => {
              sent.set(n, s);
              report();
            },
          });
        } catch (err) {
          dropped = err;
        }
        if (signal.aborted) throw signal.reason;
        if (response && response.status >= 200 && response.status < 300) {
          arrived.set(n, size);
          sent.delete(n);
          sentParts.add(n);
          if (response.etag) etags.set(n, response.etag);
          report();
          return;
        }
        sent.delete(n);
        report();
        // 412: the single PUT's `If-None-Match: *` met a file. The person decides what happens to the name.
        if (response?.status === 412) throw new Stop(refused({ reason: 'source_item_exists', code: undefined, status: 412, retryAfterSeconds: undefined }, undefined));
        const status = response?.status;
        // A dropped connection, a busy storage, and a link that ran out (403) are tried again, on a fresh link.
        const again = dropped !== undefined || status === 403 || status === 408 || status === 429 || (status !== undefined && status >= 500);
        if (!again) throw new Stop(failed(`the storage refused part ${n} (${status})`, undefined));
        if (tries >= maxTries) throw new Stop(failed(`part ${n} kept failing`, dropped));
        await wait(delayFor(tries, response?.retryAfterSeconds));
      }
    };

    const sendMissing = async (missing: number[]): Promise<void> => {
      const pending = [...missing];
      report();
      let failure: unknown;
      const worker = async () => {
        for (;;) {
          const n = pending.shift();
          if (n === undefined || failure !== undefined) return;
          try {
            await sendPart(n, () => pending);
          } catch (err) {
            failure ??= err;
            inner.abort(err);
            return;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, missing.length) }, worker));
      if (failure !== undefined) throw failure;
    };

    let missing = resumed ? await readStatus() : Array.from({ length: partCount }, (_, i) => i + 1);
    if (resumed) report();
    await sendMissing(missing);

    // ── Complete. A completion that finds the parts short is followed by the missing ones.
    let itemId: string | undefined;
    for (let attempt = 1; itemId === undefined; attempt++) {
      const reported = options.reportEtags && etags.size > 0 ? [...etags].map(([number, etag]) => ({ number, etag })) : undefined;
      try {
        // Asked again only when the platform says the storage was out of reach: a lost answer may be a landed file.
        itemId = (await call('complete', () => {
            if (++completeCalls > limits.completeCalls) throw new Stop(failed('the session has no more completions', undefined));
            return steps.complete(sessionId as string, reported, step);
          }, { tries: 2, onlyUnreachable: true })).itemId;
      } catch (err) {
        // An app's route may forward only the problem's code: `conflict` is both a short completion and a name taken.
        const short = err instanceof SourceUploadError && (err.reason === 'source_upload_incomplete' || (err.reason === undefined && err.code === 'conflict'));
        if (!(err instanceof SourceUploadError) || !short || attempt >= completeTries) throw err;
        missing = await readStatus();
        // Nothing is missing and the platform still refused with no reason: probably the name is taken, which is the person's.
        // The parts stay at the storage and the session open, so the item ends resumable.
        if (missing.length === 0 && err.reason === undefined) throw new SourceUploadError('refused', err.message, { code: err.code, sessionId, resumable: sessionId !== undefined, cause: err });
        report();
        await sendMissing(missing);
      }
    }
    let sentBytes = 0;
    for (const n of sentParts) sentBytes += sizeOf(n);
    return { sessionId, itemId, sentBytes, resumed };
  } catch (raw) {
    const err = raw instanceof Stop ? raw.error : raw;
    if (signal.aborted && (outside?.aborted ?? false)) {
      await abortQuietly();
      throw new SourceUploadError('cancelled', 'cancelled', { sessionId, resumable: false });
    }
    if (err instanceof SourceUploadError) {
      // A plan or a link the helper cannot send: the session is of no use to anyone.
      if (err.kind === 'plan') await abortQuietly();
      throw err;
    }
    // The helper's own signal fired for a failure that was already thrown, or something unforeseen.
    throw failed('the upload failed', raw);
  } finally {
    outside?.removeEventListener('abort', onOutside);
  }
}

/**
 * Ask for the abort up to three times while only the connection or the storage fails: the one retry rule a
 * cancelled upload and a refused one share. A session already gone is what an abort wants. A refusal
 * that is not transient, or the third failure, is thrown.
 */
async function abortWithRetries(
  steps: Pick<SourceUploadSteps, 'abort'>,
  sessionId: string,
  signal: AbortSignal,
  delayOf: (attempt: number) => number,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await steps.abort(sessionId, { signal });
      return;
    } catch (err) {
      const r = refusalOf(err);
      if (r.reason === 'source_upload_expired' || r.reason === 'source_upload_refused') return;
      if (!isTransient(r) || attempt === 3 || signal.aborted) throw err;
      await defaultSleep(delayOf(attempt), signal);
    }
  }
}

/**
 * Run `run` with a signal that fires at `ms`, and stop waiting for it then, whether or not it heeds the
 * signal. The timer is cleared when `run` settles first.
 */
async function withDeadline<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
  const own = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      own.abort();
      resolve(undefined);
    }, ms);
  });
  try {
    return await Promise.race([run(own.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * End a session the app holds a record of and will not resume (a stored one the person dismissed, say).
 * The abort is asked up to three times while only the connection or the storage fails, as the clean-up of
 * a cancelled upload is; a session that is already gone counts as ended.
 *
 * With `timeoutMs` the wait is bounded: when the bound passes, the request's signal fires and this
 * **returns normally**, not with an error, whether or not the abort was heeded. The session is then left
 * to expire (24 hours idle) or to the customer's lifecycle rule, and a caller that needs to know has to
 * ask the platform. Without `timeoutMs` it waits for the abort, and throws what it could not do.
 */
export async function abortSourceUpload(
  steps: Pick<SourceUploadSteps, 'abort'>,
  sessionId: string,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<void> {
  const delayOf = (attempt: number) => Math.min(8000, 500 * 2 ** (attempt - 1)) * (0.5 + Math.random() / 2);
  if (options.timeoutMs === undefined) return abortWithRetries(steps, sessionId, options.signal ?? new AbortController().signal, delayOf);
  const ms = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) ? Math.max(1, Math.floor(options.timeoutMs)) : 10_000;
  await withDeadline(ms, (signal) => abortWithRetries(steps, sessionId, signal, delayOf));
}
