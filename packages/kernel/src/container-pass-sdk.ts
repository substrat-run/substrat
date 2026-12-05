/**
 * The code a container pass is written with (D-85, #3752): `@substrat-run/kernel/container-pass`.
 *
 * A job its package places in a container (`substrat.jobs.<name>.placement: 'container'`) has an entry
 * module whose default export is `containerPass(handler)`. The platform runs it in the job's runtime
 * (`node24`, `node24-ffmpeg`), and the handler gets the same pass an in-process job handler gets, over
 * the door the platform serves beside the container:
 *
 * ```ts
 * import { containerPass } from '@substrat-run/kernel/container-pass';
 *
 * export default containerPass(async (pass) => {
 *   const source = await pass.files.open(pass.payload.fileId);
 *   const out = await pass.step('encode', () => encode(source));        // memoised: a retry skips it
 *   const record = await pass.files.put({ entity: pass.payload.episode, filename: 'episode.mp3', contentType: 'audio/mpeg', body: out });
 *   return { done: true, result: { attachmentId: record.id } };
 * });
 * ```
 *
 * What a pass returns is committed as an in-process pass's result is: `{ cursor }` keeps the run going
 * from there with another pass, `{ done: true }` ends it (its `result` is what `job.run-ended`
 * carries). A throw fails the pass, and the run retries it by the job's policy. The lease is renewed
 * while the handler runs; a pass that loses its run (`LeaseLostError`) stops at its next door call,
 * and whatever it did since its last step is done again by the pass that took over. So a step's
 * effect is either memoised by `pass.step` or safe to repeat.
 *
 * Imports nothing but the kernel's byte and fetch shapes, so a pass bundle stays small: a pass that
 * does nothing is held to a budget by `test/container-pass-bundle.test.ts` (#3824).
 */
import { bytesStream, isSizedByteStream, type ByteStream, type SizedByteStream } from './byte-stream.js';
import { fetchLikeOf, globalFetch, type ConnectorResponse, type FetchLike } from './connector-transport.js';
import type { AttachmentRecord, EntityRef, Visibility } from '@substrat-run/contracts';
import type { ContainerPassEntry, ContainerPassStart } from './container-pass.js';

declare const setInterval: (fn: () => void, ms: number) => unknown;
declare const clearInterval: (handle: unknown) => void;

/** The pass lost its run: another drive took it over. Stop; do not write anything else. */
export class LeaseLostError extends Error {
  constructor() {
    super('this pass no longer holds its run');
    this.name = 'LeaseLostError';
  }
}

/** A step whose recorded attempts reached its policy: the pass fails without running it again. */
export class StepExhaustedError extends Error {
  constructor(
    readonly step: string,
    readonly attempts: number,
    cause: string,
  ) {
    super(`step '${step}' exhausted after ${attempts} attempt(s): ${cause}`);
    this.name = 'StepExhaustedError';
  }
}

/** A file the pass opened: its record and its bytes, read once. */
export interface PassFile {
  readonly record: AttachmentRecord;
  readonly contentType: string;
  readonly length: number;
  readonly body: ByteStream;
  /** The whole file, read into memory. For a small file; a large one is read from `body`. */
  bytes(): Promise<Uint8Array>;
}

export interface PassFileInput {
  readonly entity: EntityRef;
  readonly filename: string;
  readonly contentType: string;
  /** Default `internal`. */
  readonly visibility?: Visibility;
  /** The bytes, whole or as a stream with the length it declares. */
  readonly body: Uint8Array | SizedByteStream;
}

export interface ContainerPassContext<Payload = unknown, Cursor = unknown> {
  readonly run: ContainerPassStart['run'];
  readonly payload: Payload;
  /** Where the last committed pass left the walk; null on a run's first pass. */
  readonly cursor: Cursor | null;
  /** The counters the run holds so far. `count` adds to them; the commit writes them. */
  readonly counters: Readonly<Record<string, number>>;
  /** Run `fn` once per run: a later pass that reaches the same step gets its stored result. */
  step<T>(name: string, fn: () => Promise<T>, options?: { maxAttempts?: number }): Promise<T>;
  count(name: string, by?: number): void;
  readonly files: {
    open(attachmentId: string): Promise<PassFile>;
    put(input: PassFileInput): Promise<AttachmentRecord>;
  };
  /** Renew the lease now. The SDK renews on its own; call it inside a long synchronous stretch's gaps. */
  heartbeat(): Promise<void>;
  /** The pass's `fetch`: the hosts its job declares (D-86), judged by the platform. */
  readonly fetch: FetchLike;
}

export interface ContainerPassResult<Cursor = unknown> {
  /** Where the next pass starts. Omitted with `done`. */
  readonly cursor?: Cursor;
  readonly done?: boolean;
  /** A finished run's result, on `job.run-ended`. JSON, at most 1 MB. */
  readonly result?: unknown;
}

export type ContainerPassHandler<Payload = unknown, Cursor = unknown> = (
  pass: ContainerPassContext<Payload, Cursor>,
) => Promise<ContainerPassResult<Cursor> | void>;

/** The entry a container pass's bundle exports by default. */
export function containerPass<Payload = unknown, Cursor = unknown>(handler: ContainerPassHandler<Payload, Cursor>): ContainerPassEntry {
  return async (env) => {
    // The runtime's own `fetch`, as the boot hands it (`globalThis.fetch.bind(globalThis)`), takes no
    // `SizedByteStream`: given one it sends `"[object Object]"` under the file's `content-length`, and
    // Node fails every `files.put` with `TypeError: fetch failed`. `fetchLikeOf` makes it a request.
    const envFetch = env.fetch ? fetchLikeOf(env.fetch) : globalFetch;
    const doorFetch = envFetch;
    const door = async (path: string, init?: Parameters<FetchLike>[1]): Promise<ConnectorResponse> => {
      const res = await doorFetch(`${env.door}${path}`, init);
      if (res.status === 409) throw new LeaseLostError();
      if (!res.ok) throw new Error(`door ${path} answered ${res.status}: ${await res.text()}`);
      return res;
    };
    const post = (path: string, body: unknown) =>
      door(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

    const start = (await (await door('/pass')).json()) as ContainerPassStart;
    const counters: Record<string, number> = { ...start.counters };
    let lost = false;
    let failedStep: { attempts: number; maxAttempts?: number } | undefined;
    const renew = async () => {
      if (lost) throw new LeaseLostError();
      try {
        await post('/renew', {});
      } catch (err) {
        if (err instanceof LeaseLostError) lost = true;
        throw err;
      }
    };
    const timer = setInterval(() => void renew().catch(() => undefined), Math.max(1_000, start.renewEveryMs));

    const pass: ContainerPassContext<Payload, Cursor> = {
      run: start.run,
      payload: start.payload as Payload,
      cursor: (start.cursor ?? null) as Cursor | null,
      counters,
      async step<T>(name: string, fn: () => Promise<T>, options?: { maxAttempts?: number }): Promise<T> {
        if (lost) throw new LeaseLostError();
        const begun = (await (await post('/step/begin', { name, ...(options?.maxAttempts ? { maxAttempts: options.maxAttempts } : {}) })).json()) as
          | { memo: string }
          | { attempt: number }
          | { exhausted: string; attempts: number };
        if ('memo' in begun) return JSON.parse(begun.memo) as T;
        if ('exhausted' in begun) {
          failedStep = { attempts: begun.attempts, ...(options?.maxAttempts ? { maxAttempts: options.maxAttempts } : {}) };
          throw new StepExhaustedError(name, begun.attempts, begun.exhausted);
        }
        let value: T;
        try {
          value = await fn();
        } catch (err) {
          if (!(err instanceof LeaseLostError)) {
            await post('/step/record', { name, attempt: begun.attempt, error: errorText(err) });
            failedStep = { attempts: begun.attempt, ...(options?.maxAttempts ? { maxAttempts: options.maxAttempts } : {}) };
          }
          throw err;
        }
        await post('/step/record', { name, attempt: begun.attempt, result: value === undefined ? null : value });
        return value;
      },
      count(name, by = 1) {
        if (!Number.isFinite(by)) throw new Error('a count is a finite number');
        counters[name] = (counters[name] ?? 0) + by;
      },
      files: {
        async open(attachmentId) {
          const res = await door(`/files/${encodeURIComponent(attachmentId)}`);
          const record = JSON.parse(res.headers?.get('x-substrat-attachment') ?? 'null') as AttachmentRecord;
          const length = Number(res.headers?.get('content-length') ?? record.size);
          const body = res.body ?? bytesStream(new Uint8Array(await res.arrayBuffer())).stream;
          let read = false;
          return {
            record,
            contentType: res.headers?.get('content-type') ?? record.contentType,
            length,
            body,
            async bytes() {
              if (read) throw new Error('a file is read once');
              read = true;
              return readAll(body, length);
            },
          };
        },
        async put(input) {
          const sized = isSizedByteStream(input.body) ? input.body : bytesStream(input.body);
          const res = await door('/files', {
            method: 'POST',
            headers: {
              'content-type': input.contentType,
              'content-length': String(sized.length),
              'x-substrat-attachment': JSON.stringify({
                entity: input.entity,
                filename: input.filename,
                contentType: input.contentType,
                visibility: input.visibility ?? 'internal',
              }),
            },
            body: sized,
          });
          return (await res.json()) as AttachmentRecord;
        },
      },
      heartbeat: renew,
      fetch: envFetch,
    };

    try {
      const result = (await handler(pass)) ?? {};
      if (lost) return;
      await post('/commit', {
        done: result.done === true,
        ...('cursor' in result ? { cursor: result.cursor } : {}),
        ...('result' in result ? { result: result.result } : {}),
        counters,
      });
    } catch (err) {
      if (err instanceof LeaseLostError || lost) return;
      await post('/fail', { error: errorText(err), ...(failedStep ? { step: failedStep } : {}) }).catch((e: unknown) => {
        if (!(e instanceof LeaseLostError)) throw e;
      });
    } finally {
      clearInterval(timer);
    }
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

async function readAll(body: ByteStream, length: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (Number.isFinite(length) && total !== length) throw new Error(`a file carried ${total} of its declared ${length} bytes`);
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}
