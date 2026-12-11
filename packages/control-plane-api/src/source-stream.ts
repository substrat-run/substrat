import { SOURCE_REQUEST_BYTES_MAX, sourceBuildScalars, type SourceBuildScalars } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';

/**
 * A build request sent with its snapshot last (`SOURCE_SNAPSHOT_HEADER`), read without holding the
 * snapshot. The control plane parses the snapshot nowhere: the bytes before it are its scalars,
 * parsed and judged here, and everything from it on streams through to the builder, which parses
 * the whole request with the contract as before. Holding the snapshot parsed beside its text took
 * a push of about 35 MB past this worker's 128 MB isolate (`exceededMemory`).
 *
 * Because the control plane decides a push by scalars the builder parses again from the same bytes,
 * the two parses must not be able to differ. So the body is held to one shape, and refused while it
 * streams, before the builder has the whole of it, if it leaves that shape: one JSON object, no
 * top-level key twice (however its key is escaped), `snapshot` its last key and an object, nothing
 * after its closing brace but whitespace, and no more than `SOURCE_REQUEST_BYTES_MAX` bytes. A
 * refused body errors the stream, so the builder's read of it rejects before it acts, and the
 * builder compares its own parse of the scalars with this one besides (`sameSourceBuildScalars`).
 */

/** The most bytes read before the snapshot's key: the scalars are a few hundred bytes. */
export const SOURCE_SCALARS_BYTES_MAX = 64 * 1024;
const KEY_BYTES_MAX = 1024;
/**
 * The deepest a value may nest. A snapshot nests three levels (`{ files: [{ … }] }`) and the scalars
 * two; without a bound, a body of opening brackets under the size cap grows the scanner's stack by
 * one entry a byte, as large as the snapshot it exists not to hold.
 */
export const SOURCE_NESTING_MAX = 32;

/** A body refused for its shape or size, as the caller is answered. */
export class SourceBodyRefused extends ControlPlaneError {
  constructor(message: string, status: 400 | 413 = 400) {
    super(status, message);
  }
}

const SPACE = 0x20, TAB = 0x09, LF = 0x0a, CR = 0x0d;
const QUOTE = 0x22, BACKSLASH = 0x5c, COMMA = 0x2c, COLON = 0x3a;
const OPEN_OBJECT = 0x7b, CLOSE_OBJECT = 0x7d, OPEN_ARRAY = 0x5b, CLOSE_ARRAY = 0x5d;
const white = (b: number) => b === SPACE || b === LF || b === CR || b === TAB;

type Phase =
  | 'start' // before the root's `{`
  | 'first-key' // after the root's `{`
  | 'key' // after a `,` at the root
  | 'in-key'
  | 'colon'
  | 'value' // a scalar's value, before the snapshot
  | 'comma' // after a scalar's value
  | 'snapshot' // after the snapshot key's `:`
  | 'in-snapshot'
  | 'after-snapshot'
  | 'closed';

/**
 * The shape check, fed the body chunk by chunk. `push` throws a `SourceBodyRefused` at the first
 * byte out of shape, having consumed nothing past it, and `end` throws unless the root was closed.
 */
export class SourceBodyScanner {
  /** Bytes consumed. */
  #offset = 0;
  #phase: Phase = 'start';
  /** The closers a value nested at the root expects, innermost last. */
  #stack: number[] = [];
  #inString = false;
  #escaped = false;
  /** A bare value (number, `true`, …) at the root has started. */
  #bare = false;
  #key: number[] = [];
  #keys = new Set<string>();
  #snapshotKey = false;
  /** Where the scalars end: after the root's `{`, or at the `,` before the current key. */
  #scalarsCut = 0;
  /** Where the bytes before the snapshot end, the scalars and its key, `-1` until it is read. */
  scalarsEnd = -1;
  /** Just past the snapshot key's `:`, `-1` until it is read. */
  snapshotAt = -1;
  /** Just past the snapshot's closing brace, `-1` until it is read. */
  snapshotEnd = -1;

  constructor(readonly limit: number = SOURCE_REQUEST_BYTES_MAX) {}

  push(chunk: Uint8Array): void {
    if (this.#offset + chunk.length > this.limit) {
      throw new SourceBodyRefused(`the source request is over ${this.limit} bytes`, 413);
    }
    let i = 0;
    const n = chunk.length;
    while (i < n) {
      if (this.#phase === 'in-snapshot') {
        i = this.#nested(chunk, i, n);
        continue;
      }
      if (this.snapshotAt < 0 && this.#offset + i >= SOURCE_SCALARS_BYTES_MAX) {
        throw new SourceBodyRefused(`the source request has no snapshot key in its first ${SOURCE_SCALARS_BYTES_MAX} bytes; send the snapshot last`);
      }
      this.#step(chunk[i]!, this.#offset + i);
      i++;
    }
    this.#offset += n;
  }

  end(): void {
    if (this.#phase === 'closed') return;
    if (this.snapshotAt < 0) throw new SourceBodyRefused('the source request carries no snapshot, though it said it sends one last');
    throw new SourceBodyRefused('the source request ended before its closing brace');
  }

  /** The snapshot's value, every nested level at once. Returns the index after what it consumed. */
  #nested(chunk: Uint8Array, i: number, n: number): number {
    const stack = this.#stack;
    while (i < n) {
      const b = chunk[i++]!;
      if (this.#inString) {
        if (this.#escaped) this.#escaped = false;
        else if (b === BACKSLASH) this.#escaped = true;
        else if (b === QUOTE) this.#inString = false;
        continue;
      }
      if (b === QUOTE) this.#inString = true;
      else if (b === OPEN_OBJECT || b === OPEN_ARRAY) this.#open(b);
      else if (b === CLOSE_OBJECT || b === CLOSE_ARRAY) {
        if (stack.pop() !== b) throw new SourceBodyRefused('the source request is not well-formed JSON');
        if (stack.length === 0) {
          this.#phase = 'after-snapshot';
          this.snapshotEnd = this.#offset + i;
          return i;
        }
      }
    }
    return i;
  }

  #step(b: number, at: number): void {
    switch (this.#phase) {
      case 'start':
        if (white(b)) return;
        if (b !== OPEN_OBJECT) throw new SourceBodyRefused('the source request is not a JSON object');
        this.#phase = 'first-key';
        this.#scalarsCut = at + 1;
        return;
      case 'first-key':
      case 'key':
        if (white(b)) return;
        if (b === QUOTE) {
          this.#phase = 'in-key';
          this.#key = [];
          return;
        }
        if (b === CLOSE_OBJECT && this.#phase === 'first-key') throw new SourceBodyRefused('the source request carries no snapshot, though it said it sends one last');
        throw new SourceBodyRefused('the source request is not well-formed JSON');
      case 'in-key': {
        if (this.#escaped) this.#escaped = false;
        else if (b === BACKSLASH) this.#escaped = true;
        else if (b === QUOTE) {
          this.#keyRead();
          return;
        }
        if (this.#key.length >= KEY_BYTES_MAX) throw new SourceBodyRefused('the source request has a key too long to be one of its fields');
        this.#key.push(b);
        return;
      }
      case 'colon':
        if (white(b)) return;
        if (b !== COLON) throw new SourceBodyRefused('the source request is not well-formed JSON');
        if (this.#snapshotKey) {
          this.snapshotAt = at + 1;
          this.#phase = 'snapshot';
        } else {
          this.#phase = 'value';
          this.#bare = false;
        }
        return;
      case 'value':
        this.#scalar(b, at);
        return;
      case 'comma':
        if (white(b)) return;
        if (b === COMMA) {
          this.#scalarsCut = at;
          this.#phase = 'key';
          return;
        }
        if (b === CLOSE_OBJECT) throw new SourceBodyRefused('the source request carries no snapshot, though it said it sends one last');
        throw new SourceBodyRefused('the source request is not well-formed JSON');
      case 'snapshot':
        if (white(b)) return;
        if (b !== OPEN_OBJECT) throw new SourceBodyRefused('the source request\'s snapshot is not an object');
        this.#stack = [CLOSE_OBJECT];
        this.#phase = 'in-snapshot';
        return;
      case 'after-snapshot':
        if (white(b)) return;
        if (b === CLOSE_OBJECT) {
          this.#phase = 'closed';
          return;
        }
        if (b === COMMA) throw new SourceBodyRefused('the source request has a key after its snapshot; the snapshot must be its last key');
        throw new SourceBodyRefused('the source request has something other than its closing brace after its snapshot');
      case 'closed':
        if (white(b)) return;
        throw new SourceBodyRefused('the source request has something after its closing brace');
      case 'in-snapshot':
        throw new Error('unreachable: the snapshot is read by #nested');
    }
  }

  /** One level deeper, refused past `SOURCE_NESTING_MAX` before the stack grows. */
  #open(b: number): void {
    if (this.#stack.length >= SOURCE_NESTING_MAX) throw new SourceBodyRefused(`the source request nests deeper than ${SOURCE_NESTING_MAX} levels`);
    this.#stack.push(b === OPEN_OBJECT ? CLOSE_OBJECT : CLOSE_ARRAY);
  }

  #keyRead(): void {
    let key: unknown;
    try {
      key = JSON.parse(`"${new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(this.#key))}"`);
    } catch {
      throw new SourceBodyRefused('the source request is not well-formed JSON');
    }
    if (typeof key !== 'string') throw new SourceBodyRefused('the source request is not well-formed JSON');
    if (this.#keys.has(key)) throw new SourceBodyRefused(`the source request names '${key.slice(0, 64)}' twice`);
    this.#keys.add(key);
    this.#snapshotKey = key === 'snapshot';
    if (this.#snapshotKey) this.scalarsEnd = this.#scalarsCut;
    this.#phase = 'colon';
  }

  /** A scalar's value at the root: a string, a nested value, or a bare one ended by what follows it. */
  #scalar(b: number, at: number): void {
    const stack = this.#stack;
    if (this.#inString) {
      if (this.#escaped) this.#escaped = false;
      else if (b === BACKSLASH) this.#escaped = true;
      else if (b === QUOTE) {
        this.#inString = false;
        if (stack.length === 0) this.#phase = 'comma';
      }
      return;
    }
    if (stack.length === 0 && this.#bare && (white(b) || b === COMMA || b === CLOSE_OBJECT)) {
      this.#phase = 'comma';
      this.#step(b, at);
      return;
    }
    if (stack.length === 0 && !this.#bare && white(b)) return;
    if (b === QUOTE) this.#inString = true;
    else if (b === OPEN_OBJECT || b === OPEN_ARRAY) this.#open(b);
    else if (b === CLOSE_OBJECT || b === CLOSE_ARRAY) {
      if (stack.pop() !== b) throw new SourceBodyRefused('the source request is not well-formed JSON');
      if (stack.length === 0) this.#phase = 'comma';
    } else if (stack.length === 0) this.#bare = true;
  }
}

/** A request body read up to its snapshot: its scalars, and the whole body to stream on. */
export interface StreamedSourceBody {
  readonly scalars: SourceBuildScalars;
  /**
   * Hands the body to `send` (a `SourceBuildService.buildStream`) and settles as it does, except that
   * a body refused while it streamed is answered with that refusal, whatever the builder said.
   */
  build<T>(send: (body: ReadableStream<Uint8Array>) => Promise<T>): Promise<T>;
  /**
   * `build`, handing over the snapshot's own bytes alone (a `SourceBuildService.acceptStream`): the
   * scalars before it are in `scalars`, and what follows it is still read and judged.
   */
  accept<T>(send: (snapshot: ReadableStream<Uint8Array>) => Promise<T>): Promise<T>;
  /** Reads what is left and drops it, for a request answered without a build. A no-op once handed over. */
  discard(): Promise<void>;
}

/**
 * Reads `body` up to its snapshot's key and parses the scalars before it. Nothing past the chunk
 * the key ends in is read until the stream it returns is pulled, so the snapshot is never held here.
 */
export async function streamedSourceBody(body: ReadableStream<Uint8Array> | null, limit: number = SOURCE_REQUEST_BYTES_MAX): Promise<StreamedSourceBody> {
  if (!body) throw new SourceBodyRefused('the source request has no body');
  const reader = body.getReader();
  const scanner = new SourceBodyScanner(limit);
  let read: Uint8Array[] = [];
  try {
    while (scanner.snapshotAt < 0) {
      const { done, value } = await reader.read();
      if (done) {
        scanner.end();
        break;
      }
      scanner.push(value);
      read.push(value);
    }
  } catch (e) {
    await reader.cancel(e).catch(() => {});
    throw e;
  }
  let scalars: SourceBuildScalars;
  try {
    scalars = scalarsFrom(read, scanner.scalarsEnd);
    if (scalars.revision !== undefined) throw new SourceBodyRefused('supply exactly one of snapshot or revision');
  } catch (e) {
    await reader.cancel(e).catch(() => {});
    throw e;
  }
  let refused: SourceBodyRefused | undefined;
  let handedOver = false;
  /** The body's chunks as `cut` leaves them, each judged before it is passed on. */
  const streamOf = (cut: (chunk: Uint8Array, at: number) => Uint8Array) => {
    let at = 0;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        // A chunk cut to nothing is not enqueued, and a pull that enqueues nothing is not repeated.
        for (;;) {
          let chunk = read.shift();
          if (!chunk) {
            const { done, value } = await reader.read();
            try {
              if (done) {
                scanner.end();
                controller.close();
                return;
              }
              // Judged before it is passed on: no byte past one out of shape reaches the builder.
              scanner.push(value);
            } catch (e) {
              refused = e instanceof SourceBodyRefused ? e : new SourceBodyRefused('the source request could not be read');
              controller.error(refused);
              await reader.cancel(refused).catch(() => {});
              return;
            }
            chunk = value;
          }
          const part = cut(chunk, at);
          at += chunk.length;
          if (part.length > 0) {
            controller.enqueue(part);
            return;
          }
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });
  };
  const snapshotOnly = (chunk: Uint8Array, at: number) => chunk.subarray(
    Math.min(chunk.length, Math.max(0, scanner.snapshotAt - at)),
    scanner.snapshotEnd < 0 ? chunk.length : Math.max(0, Math.min(chunk.length, scanner.snapshotEnd - at)),
  );
  /** Reads what is left and drops it, so a client still uploading reads the answer it is given. */
  const drain = async () => {
    read = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        scanner.push(value);
      }
    } catch {
      await reader.cancel().catch(() => {});
    }
  };
  const handOver = <T>(stream: ReadableStream<Uint8Array>, send: (body: ReadableStream<Uint8Array>) => Promise<T>): Promise<T> => {
    handedOver = true;
    return send(stream).then(
      (answer) => {
        if (refused) throw refused;
        return answer;
      },
      async (e: unknown) => {
        // A service that failed before it took the body (one not configured) left it unread.
        if (!stream.locked) await drain();
        throw refused ?? e;
      },
    );
  };
  return {
    scalars,
    build: (send) => handOver(streamOf((chunk) => chunk), send),
    accept: (send) => handOver(streamOf(snapshotOnly), send),
    async discard() {
      if (handedOver) return;
      handedOver = true;
      await drain();
    },
  };
}

/** The scalars, parsed from the bytes before the snapshot's key with the root closed after them. */
function scalarsFrom(chunks: Uint8Array[], end: number): SourceBuildScalars {
  const bytes = new Uint8Array(end);
  let at = 0;
  for (const chunk of chunks) {
    if (at >= end) break;
    const part = chunk.subarray(0, end - at);
    bytes.set(part, at);
    at += part.length;
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new SourceBodyRefused('the source request is not UTF-8');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(`${text}}`);
  } catch {
    throw new SourceBodyRefused('the source request is not well-formed JSON');
  }
  return sourceBuildScalars.parse(parsed);
}
