import { SOURCE_BYTES_MAX, SOURCE_FILES_MAX, sourceBuildRequest, z, type SourceBuildRequest } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';

/**
 * A source deploy's body, passed to the builder as it arrives (`SOURCE_BUILD_STREAM`).
 *
 * The buffered route held a source deploy's snapshot about four times over: the body's text, the
 * parsed object, its re-serialisation for the builder, and that string's bytes on the way out. A
 * 36 MB snapshot put the control plane's isolate over its 128 MB, and the deploy answered 1102.
 * Here one pass over the body's bytes reads what the control plane judges: every member but
 * `snapshot`, each parsed and validated as the buffered route validates it, whether a snapshot was
 * sent, and the length of its files' base64, which `ACCEPTED_SOURCE_BYTES_MAX` is judged against.
 * The snapshot itself is never a value here. The builder is handed the bytes as they were sent and
 * validates the snapshot, as it always has (`sourceBuildRequest` in the builder's agent). That move
 * of the snapshot's validation to the builder is the behaviour that changes, and why this is
 * behind a switch.
 *
 * `readSourceBody` reads ahead until the body ends, or until the snapshot has begun and more than
 * the read-ahead is held. A body read whole has its `head`; one that is not is passed on through
 * `forward` a chunk at a time, as the builder reads it, and its members after the snapshot are
 * judged when it ends. The closing byte goes out only once they are, so a refused body reaches the
 * builder cut short, as JSON it cannot parse, and is never built.
 */
export interface SourceBody {
  /** The members read so far, each validated alone: before the snapshot, or all of them once the body is read. */
  readonly seen: Partial<SourceBodyHead>;
  /** Every member but `snapshot`, validated as the buffered route validates the request; once the whole body is read. */
  readonly head: SourceBodyHead | undefined;
  /** As `submittedSourceBytes` counts it, once `head` is: the snapshot's files' base64, decoded, 0 for a pinned revision. */
  readonly submittedBytes: number;
  /** The body's bytes read so far, as sent: all of them once `head` is. */
  readonly wireBytes: number;
  /** Reads the rest of the body, for a caller that must judge all of it before any of it is passed on. */
  finish(): Promise<SourceBodyHead>;
  /**
   * The builder's body, `{"slug":…,"request":<the bytes as sent>}`, once. `judged` settles when
   * the body has ended and `admit` has judged its head, before the closing byte is sent; what
   * either refuses errors the stream instead.
   */
  forward(slug: string, admit?: (head: SourceBodyHead) => void): { body: ReadableStream<Uint8Array>; judged: Promise<SourceBodyHead> };
}

export type SourceBodyHead = Omit<SourceBuildRequest, 'snapshot'>;

/** The builder stopped reading a forwarded body before its end: its own answer says why. */
export class SourceBodyAbandoned extends Error {
  constructor() { super('the build service stopped reading the source'); }
}

const { snapshot: _snapshot, ...headShape } = sourceBuildRequest.shape;
/** One member at a time, as it is read: an undeclared one is refused at once. */
const sourceBodyMember = z.object(headShape).partial().strict();
// `snapshot: true` stands for the member the scan read past, so the request's own refinement is judged, in its words.
const sourceBodyHead = z.object({ ...headShape, snapshot: z.literal(true).optional() }).strict()
  .refine((v) => Boolean(v.snapshot) !== Boolean(v.revision), 'supply exactly one of snapshot or revision');

/** The largest body read, past which it is refused: the snapshot's cap plus a full tree's paths. */
export const SOURCE_BODY_BYTES_MAX = SOURCE_BYTES_MAX + SOURCE_FILES_MAX * 1_200 + 1024 * 1024;
/**
 * Everything in a body but the snapshot's value (the other members, keys, whitespace); each member is
 * small, and this much is not a request. It is held before the snapshot starts, so it is bounded.
 */
const HEAD_BYTES_MAX = 1024 * 1024;
/**
 * The deepest a source request nests: `snapshot.files[].{…}` and `origin.checks.ran[]` are both
 * four containers down, and every level of the schema is strict, so a deeper one is no request.
 * Refused before its container is allocated: the scan keeps one entry per open container.
 */
export const SOURCE_BODY_DEPTH_MAX = 4;
/** A key longer than this is no key the route reads, so it is not kept. */
const KEY_BYTES_MAX = 64;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

type Role = 'top' | 'snapshot' | 'files' | 'file' | 'other';
interface Level { array: boolean; role: Role; key: string | null }
type Expect = 'value' | 'key-or-end' | 'key' | 'colon' | 'comma-or-end' | 'value-or-end' | 'done';

const malformed = (why: string) => new ControlPlaneError(400, `the source request is not valid JSON (${why})`);

/**
 * Reads a source deploy's body up to `readAhead` bytes past the start of its snapshot (all of it,
 * if it ends first). Malformed JSON, a top level that is not an object, a member sent twice at the
 * top level, or a body over `SOURCE_BODY_BYTES_MAX` is refused with a `ControlPlaneError`; a member
 * that fails the schema throws its `ZodError`, as the buffered route's parse does. Past the
 * read-ahead, the same refusals error the stream `forward` returns.
 */
export async function readSourceBody(body: ReadableStream<Uint8Array> | null, readAhead: number): Promise<SourceBody> {
  if (!body) throw malformed('the body is empty');
  const reader = body.getReader();
  /** Read and not yet passed on. */
  const held: Uint8Array[] = [];
  let heldBytes = 0;
  const raw: Record<string, unknown> = {};
  const seen: Partial<SourceBodyHead> = {};
  let head: SourceBodyHead | undefined;
  let ended = false;

  // The scan's state, carried from one chunk to the next.
  const stack: Level[] = [];
  let expect: Expect = 'value';
  let offset = 0;
  let headBytes = 0;
  let submittedBytes = 0;
  let snapshotted = false;
  // A string in progress: whether it is a key (kept, if short), base64 (counted), and an escape's remaining bytes (-1: its second byte is next).
  let inString = false;
  let stringIsKey = false;
  let stringCounts = false;
  let escapeLeft = 0;
  let key: number[] | null = null;
  let inScalar = false;
  // The top-level member whose value is being read, and the bytes of it read so far.
  let memberKey: string | null = null;
  let member: Uint8Array[] | null = null;
  let memberFrom = 0;
  let chunk: Uint8Array = new Uint8Array(0);
  let chunkFrom = 0;
  // Where the snapshot's value began while it is open, and its length once closed.
  let snapshotFrom = -1;
  let snapshotBytes = 0;

  const level = () => stack[stack.length - 1];
  const roleOfValue = (array: boolean): Role => {
    const parent = level();
    if (!parent) return 'top';
    if (parent.role === 'top' && parent.key === 'snapshot' && !array) return 'snapshot';
    if (parent.role === 'snapshot' && parent.key === 'files' && array) return 'files';
    if (parent.role === 'files' && !array) return 'file';
    return 'other';
  };
  const keep = (part: Uint8Array) => {
    headBytes += part.length;
    if (headBytes > HEAD_BYTES_MAX) throw new ControlPlaneError(413, 'the source request\'s members other than snapshot are too large');
    member!.push(part.slice());
  };
  const valueStarts = (at: number) => {
    if (stack.length !== 1 || memberKey === null) return;
    if (memberKey === 'snapshot') { snapshotted = true; snapshotFrom = chunkFrom + at; }
    else { member = []; memberFrom = at; }
  };
  const valueEnds = (at: number) => {
    if (stack.length === 1 && memberKey !== null) {
      if (member) {
        keep(chunk.subarray(memberFrom, at));
        const bytes = new Uint8Array(member.reduce((n, part) => n + part.length, 0));
        member.reduce((n, part) => { bytes.set(part, n); return n + part.length; }, 0);
        let value: unknown;
        try { value = JSON.parse(decoder.decode(bytes)); } catch { throw malformed(`member '${memberKey}' is not a JSON value`); }
        raw[memberKey] = value;
        Object.assign(seen, { [memberKey]: (sourceBodyMember.parse({ [memberKey]: value }) as Record<string, unknown>)[memberKey] });
        member = null;
      } else if (memberKey === 'snapshot') {
        snapshotBytes = chunkFrom + at - snapshotFrom;
        snapshotFrom = -1;
      }
      memberKey = null;
    }
    expect = stack.length === 0 ? 'done' : 'comma-or-end';
  };
  const keyRead = () => {
    const parent = level()!;
    let name: string | null = null;
    if (key) {
      try { name = JSON.parse(`"${decoder.decode(new Uint8Array(key))}"`) as string; } catch { throw malformed('a key is not a JSON string'); }
    }
    if (parent.role === 'top') {
      if (name === null) throw new ControlPlaneError(400, 'the source request has a member this route does not know');
      if (name === 'snapshot' ? snapshotted : name in raw) throw malformed(`member '${name}' is sent twice`);
      memberKey = name;
    }
    parent.key = name;
    key = null;
    expect = 'colon';
  };

  const scan = (bytes: Uint8Array) => {
    chunk = bytes;
    chunkFrom = offset - bytes.length;
    const n = bytes.length;
    let i = 0;
    // The next quote and backslash at or after `i`, kept until the scan passes them, so a string of
    // many escapes is searched once per chunk rather than to its end at every escape. -1: none left.
    let quoteAt = -2;
    let slashAt = -2;
    const nextQuote = () => (quoteAt !== -1 && quoteAt < i ? (quoteAt = bytes.indexOf(QUOTE, i)) : quoteAt);
    const nextSlash = () => (slashAt !== -1 && slashAt < i ? (slashAt = bytes.indexOf(BACKSLASH, i)) : slashAt);
    while (i < n) {
      if (inString) {
        if (escapeLeft !== 0) {
          // An escape's bytes: its second, then `\uXXXX`'s four hex digits.
          if (escapeLeft === -1) {
            if (key) key.push(bytes[i]!);
            escapeLeft = bytes[i] === 0x75 ? 4 : 0;
            i += 1;
            continue;
          }
          const take = Math.min(escapeLeft, n - i);
          if (key) for (let k = 0; k < take; k++) key.push(bytes[i + k]!);
          escapeLeft -= take;
          i += take;
          continue;
        }
        const quote = nextQuote();
        const end = quote < 0 ? n : quote;
        const slashFound = nextSlash();
        const slash = slashFound >= 0 && slashFound < end ? slashFound : -1;
        const run = slash < 0 ? end : slash;
        if (stringCounts) submittedBytes += run - i;
        if (key) {
          if (key.length + (run - i) > KEY_BYTES_MAX) key = null;
          else for (let k = i; k < run; k++) key.push(bytes[k]!);
        }
        if (slash >= 0) {
          // An escape stands for one character, as a decoded string counts it.
          if (stringCounts) submittedBytes += 1;
          if (key) key.push(BACKSLASH);
          escapeLeft = -1;
          i = run + 1;
          continue;
        }
        if (stringCounts && submittedBytes > SOURCE_BYTES_MAX) throw new ControlPlaneError(413, 'source snapshot exceeds upload limit');
        i = end;
        if (quote < 0) continue;
        i += 1;
        inString = false;
        if (stringIsKey) keyRead();
        else valueEnds(i);
        continue;
      }
      const byte = bytes[i]!;
      if (inScalar) {
        if ((byte >= 0x30 && byte <= 0x39) || (byte >= 0x61 && byte <= 0x7a) || byte === 0x2b || byte === 0x2d || byte === 0x2e || byte === 0x45) { i++; continue; }
        inScalar = false;
        valueEnds(i);
        continue;
      }
      if (byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09) { i++; continue; }
      switch (expect) {
        case 'done':
          throw malformed('content after the request');
        case 'colon':
          if (byte !== 0x3a) throw malformed('expected a colon');
          expect = 'value';
          i++;
          continue;
        case 'comma-or-end': {
          const parent = level()!;
          if (byte === 0x2c) { expect = parent.array ? 'value' : 'key'; i++; continue; }
          if (byte === (parent.array ? 0x5d : 0x7d)) { stack.pop(); i++; valueEnds(i); continue; }
          throw malformed('expected a comma or the end of a container');
        }
        case 'key-or-end':
        case 'key':
          if (byte === 0x7d && expect === 'key-or-end') { stack.pop(); i++; valueEnds(i); continue; }
          if (byte !== QUOTE) throw malformed('expected a key');
          inString = true; stringIsKey = true; stringCounts = false; key = [];
          i++;
          continue;
        case 'value-or-end':
          if (byte === 0x5d) { stack.pop(); i++; valueEnds(i); continue; }
          // An array's first value: read this byte again as one.
          expect = 'value';
          continue;
        case 'value': {
          if (stack.length === 0 && byte !== 0x7b) throw malformed('the request is not an object');
          valueStarts(i);
          if (byte === 0x7b || byte === 0x5b) {
            if (stack.length >= SOURCE_BODY_DEPTH_MAX) throw new ControlPlaneError(400, 'the source request nests deeper than a source request does');
            const array = byte === 0x5b;
            stack.push({ array, role: roleOfValue(array), key: null });
            expect = array ? 'value-or-end' : 'key-or-end';
            i++;
            continue;
          }
          if (byte === QUOTE) {
            const parent = level()!;
            inString = true; stringIsKey = false; key = null;
            stringCounts = parent.role === 'file' && parent.key === 'base64';
            i++;
            continue;
          }
          if ((byte >= 0x30 && byte <= 0x39) || byte === 0x2d || byte === 0x74 || byte === 0x66 || byte === 0x6e) {
            inScalar = true;
            i++;
            continue;
          }
          throw malformed('expected a value');
        }
      }
    }
    // A member's value that runs on into the next chunk keeps what this one held of it.
    if (member) { keep(bytes.subarray(memberFrom)); memberFrom = 0; }
    const outside = offset - snapshotBytes - (snapshotFrom >= 0 ? offset - snapshotFrom : 0);
    if (outside > HEAD_BYTES_MAX) throw new ControlPlaneError(413, 'the source request\'s members other than snapshot are too large');
  };

  /** The next chunk, scanned; undefined once the body has ended and its head is judged. */
  const next = async (): Promise<Uint8Array | undefined> => {
    const { done, value } = await reader.read();
    if (done) {
      ended = true;
      // Both change inside `scan`, which the compiler does not follow.
      if ((expect as Expect) !== 'done' || (inString as boolean)) throw malformed('the request ends early');
      const { snapshot: _read, ...parsed } = sourceBodyHead.parse(snapshotted ? { ...raw, snapshot: true } : raw);
      head = parsed;
      Object.assign(seen, parsed);
      return undefined;
    }
    if (offset + value.length > SOURCE_BODY_BYTES_MAX) throw new ControlPlaneError(413, 'the source request is larger than a build accepts');
    offset += value.length;
    scan(value);
    return value;
  };
  const hold = async (until: () => boolean) => {
    try {
      while (!ended && !until()) {
        const value = await next();
        if (value) { held.push(value); heldBytes += value.length; }
      }
    } catch (e) {
      await reader.cancel().catch(() => {});
      throw e;
    }
  };

  await hold(() => snapshotted && heldBytes > readAhead);
  let forwarded = false;
  return {
    seen,
    get head() { return head; },
    get submittedBytes() { return submittedBytes; },
    get wireBytes() { return offset; },
    async finish() {
      await hold(() => false);
      return head!;
    },
    forward(slug, admit) {
      if (forwarded) throw new Error('a source body is forwarded once');
      forwarded = true;
      let judge!: { resolve(head: SourceBodyHead): void; reject(e: unknown): void };
      const judged = new Promise<SourceBodyHead>((resolve, reject) => { judge = { resolve, reject }; });
      // A builder that answers without reading the body leaves it unjudged, and nobody waits on it.
      judged.catch(() => {});
      let started = false;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            if (!started) {
              started = true;
              controller.enqueue(encoder.encode(`{"slug":${JSON.stringify(slug)},"request":`));
              return;
            }
            const value = held.shift() ?? (ended ? undefined : await next());
            if (value) { controller.enqueue(value); return; }
            admit?.(head!);
            judge.resolve(head!);
            controller.enqueue(encoder.encode('}'));
            controller.close();
          } catch (e) {
            judge.reject(e);
            controller.error(e);
            await reader.cancel().catch(() => {});
          }
        },
        async cancel(reason) {
          held.length = 0;
          judge.reject(new SourceBodyAbandoned());
          await reader.cancel(reason).catch(() => {});
        },
      });
      return { body: stream, judged };
    },
  };
}
