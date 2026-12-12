/**
 * Many declared reads in one request, over one moment of the scope (#4361, RFC live-client §3).
 *
 * The rules are all here and a scope host supplies four small things (`ReadTogetherDoor`), so the
 * two hosts cannot drift on what a batch means:
 *
 * - The reads run in order inside one transaction the host always rolls back, so they agree with
 *   each other and leave nothing behind. Each also runs in a sub-transaction of its own.
 * - One read's refusal is that read's answer. The others are unaffected.
 * - A paged read is walked from the start, as far as the caller asked, and hands out no cursor: it
 *   answers the rows and whether there are more. A list that hides rows stops after a random
 *   number of them (#2074), so one run is not repeatable. The walk goes on until the pages are
 *   full or the data ends, so the same data gives the same answer.
 * - What does not fit answers `later`, and the caller asks again. What cannot be answered here at
 *   all answers `alone`, and the caller uses the read's own route.
 * - Where the row allowance ends is drawn anew for each batch. Were it fixed, a caller could pad a
 *   batch with reads of known size and count the rows of a list that hides them from it.
 *
 * **A read that writes is `alone`.** Its write would be rolled back in silence: a page that records
 * who looked at a record would stop recording. The host counts changed rows, so this is found out by
 * running it and not by trusting a declaration.
 */
import { LIST_PAGE_DEFAULT, PAGE_CURSOR_RESTART, serializeWithoutRowCursors, substratError } from '@substrat-run/contracts';
import type { OperationContext } from './scope-host.js';

declare const crypto: {
  subtle: { digest(name: 'SHA-256', bytes: Uint8Array): Promise<ArrayBuffer> };
  getRandomValues<T extends Uint32Array>(array: T): T;
};
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

/** One read of a batch, as the mount hands it over: named, and its input not yet parsed. */
export interface TogetherRead {
  /** The caller's own name for it, unique in the batch. */
  readonly id: string;
  readonly operation: string;
  readonly input?: unknown;
  /** Set for a declared paged read, and only there: how many pages to walk, from the first. */
  readonly pages?: number;
  /** The `token` of the answer the caller already holds. */
  readonly have?: string;
}

export type TogetherAnswer =
  | {
      readonly id: string;
      /** The operation's result, or a paged read's rows. */
      readonly result: unknown;
      /** Paged reads only: false when the data ended. A full answer may have more, as a full page may. */
      readonly more?: boolean;
      /** Paged reads that count: the walk's total. */
      readonly total?: number;
      /** Names this answer. The same answer has the same token; nothing else about it is a promise. */
      readonly token: string;
    }
  /** The answer is the one `have` names. */
  | { readonly id: string; readonly same: true; readonly token: string }
  /**
   * The read failed or was refused: the error an `invoke` of it would have thrown. A refusal carries
   * the token the scope made from its code and text (#4361 row 6), so a page that shows it can name it in `have`.
   */
  | { readonly id: string; readonly error: unknown; readonly token?: string }
  /** Not run, or not finished, for want of room. Ask again. */
  | { readonly id: string; readonly later: true }
  /** Never answered in a batch. Call the read's own route. */
  | { readonly id: string; readonly alone: true };

export interface ReadTogetherLimits {
  /** Reads in one batch. More is the caller's error. */
  readonly reads: number;
  /** Pages one read may ask for. More is the caller's error. */
  readonly pages: number;
  /**
   * Rows looked at before the rest answers `later`: at most this many, and at least half, drawn for
   * each batch. Judged between runs, so one run may pass it.
   */
  readonly rows: number;
  /** Size of the answers, as JSON text, before the rest answers `later`. The first always fits. */
  readonly bytes: number;
}

export const READ_TOGETHER_LIMITS: ReadTogetherLimits = { reads: 32, pages: 50, rows: 50_000, bytes: 1_000_000 };

export interface ReadTogetherOptions {
  /** #1237: the request's id, stamped on what the reads log and on a refusal they cause. */
  readonly invocationId?: string;
  readonly traceId?: string;
  /** Tightened by a test, or by a host that wants less per turn. */
  readonly limits?: Partial<ReadTogetherLimits>;
}

/** What a paged walk hands a list in place of `pageContinuation` inside a batch. */
export type HeldCursors = ReturnType<OperationContext['pageContinuation']>;

/** What a scope host supplies. All of it runs inside the host's one transaction. */
export interface ReadTogetherDoor {
  /**
   * Run `fn` in a nested transaction and throw away what it wrote, on success too. The error it
   * throws is rethrown as it is.
   */
  discard<T>(fn: () => Promise<T>): Promise<T>;
  /**
   * One ordinary run of the operation: entitlement, parse, guards, its checks and its handler, as
   * `invoke` runs them, with `cursors` standing in for the context's `pageContinuation`.
   */
  run(operation: string, input: unknown, cursors: HeldCursors): Promise<unknown>;
  /** Rows looked at since the batch began. */
  rowsRead(): number;
  /** Rows changed on this connection since it opened. Rolled-back ones still count. */
  rowsChanged(): number;
  /**
   * Optional (#4361 row 6): wrap the whole of one read's run, its pages included, so the host can
   * record what it used (`read-filter.ts`). It must return or rethrow what `fn` does.
   */
  observe?<T>(read: TogetherRead, fn: () => Promise<T>): Promise<T>;
}

/** What went wrong in a batch, for the host to record once its transaction is rolled back. */
export interface TogetherFailure {
  readonly operation: string;
  readonly error: unknown;
}

/** Refuses a batch no host should start. The mount says the same with a `400`. */
export function assertReadsTogether(reads: readonly TogetherRead[], limits: ReadTogetherLimits): void {
  if (reads.length > limits.reads) {
    throw substratError('validation_failed', `at most ${limits.reads} reads may be asked for together, not ${reads.length}`);
  }
  const seen = new Set<string>();
  for (const read of reads) {
    if (seen.has(read.id)) throw substratError('validation_failed', `two reads are both named '${read.id}'`);
    seen.add(read.id);
    if (read.pages !== undefined && !(Number.isInteger(read.pages) && read.pages >= 1 && read.pages <= limits.pages)) {
      throw substratError('validation_failed', `a read may ask for 1 to ${limits.pages} pages`);
    }
  }
}

/**
 * Positions for the length of one read. Nothing is sealed or stored, because none of them leaves the
 * host: the walk below is their only reader. They are names and not the positions themselves, so a
 * handler that puts one in its answer gives nothing away, and `handed` says that one was minted.
 */
function heldCursors(): HeldCursors & { handed(): number } {
  const positions: string[] = [];
  return {
    writable: true,
    seal: async (position) => `held.${positions.push(position) - 1}`,
    open: async (cursor) => {
      const position = cursor.startsWith('held.') ? positions[Number(cursor.slice('held.'.length))] : undefined;
      if (position !== undefined) return position;
      // A plain list's cursor is the list's own to judge (`isPlainPageCursor`), as it is on a route.
      if (/^(held|sc1)\./.test(cursor)) {
        throw substratError('validation_failed', 'list: this cursor cannot continue this walk — restart paging from the first page, without a cursor', {
          reason: PAGE_CURSOR_RESTART,
        });
      }
      return cursor;
    },
    handed: () => positions.length,
  };
}

const isPage = (value: unknown): value is { entries: unknown[]; nextCursor: string | null; total?: unknown } =>
  typeof value === 'object' && value !== null && Array.isArray((value as { entries?: unknown }).entries) && 'nextCursor' in value;

/** The token of an answer's text: what `have` names. A refusal's text is `refusalText` (`read-filter.ts`). */
export async function answerToken(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return hex;
}

const OUT_OF_ROOM = Symbol('out of room');

/** Between half of `rows` and all of it, both included. */
const drawnAllowance = (rows: number): number => rows - (crypto.getRandomValues(new Uint32Array(1))[0]! % (Math.floor(rows / 2) + 1));

export async function runReadsTogether(
  door: ReadTogetherDoor,
  reads: readonly TogetherRead[],
  limits: ReadTogetherLimits = READ_TOGETHER_LIMITS,
): Promise<{ answers: TogetherAnswer[]; failures: TogetherFailure[] }> {
  assertReadsTogether(reads, limits);
  const answers: TogetherAnswer[] = [];
  const failures: TogetherFailure[] = [];
  let bytes = 0;
  /** Whether a read has had its turn. Until one has, "later" would be said for ever. */
  let started = false;
  const allowance = drawnAllowance(limits.rows);
  const full = () => door.rowsRead() >= allowance;

  const walk = async (read: TogetherRead, cursors: HeldCursors) => {
    const first = await door.run(read.operation, read.input, cursors);
    if (read.pages === undefined || !isPage(first)) return { result: first };
    const asked = (read.input as { limit?: unknown } | undefined)?.limit;
    const want = read.pages * (typeof asked === 'number' && asked > 0 ? asked : LIST_PAGE_DEFAULT);
    const rows = [...first.entries];
    let next = first.nextCursor;
    while (next !== null && rows.length < want) {
      if (full()) return OUT_OF_ROOM;
      const page = await door.run(read.operation, { ...(read.input as object), cursor: next }, cursors);
      if (!isPage(page)) throw new Error(`${read.operation}: answered a page first and something else after it`);
      rows.push(...page.entries);
      next = page.nextCursor;
    }
    return {
      result: rows.slice(0, want),
      // A full answer may have more, as a full page may (`pageOf`). Whether the last run happened to come to the
      // end of the data depends on where a hiding list stopped, and the same data must give the same answer.
      more: rows.length >= want,
      ...(typeof first.total === 'number' ? { total: first.total } : {}),
    };
  };

  for (const read of reads) {
    if (started && (full() || bytes >= limits.bytes)) {
      answers.push({ id: read.id, later: true });
      continue;
    }
    const first = !started;
    started = true;
    const cursors = heldCursors();
    const changed = door.rowsChanged();
    try {
      const run = () => door.discard(() => walk(read, cursors));
      const found = door.observe ? await door.observe(read, run) : await run();
      if (found === OUT_OF_ROOM) {
        // It had the whole allowance and did not finish, so asking again would end here again.
        answers.push(first ? { id: read.id, alone: true } : { id: read.id, later: true });
        continue;
      }
      // A write would be lost, and a cursor the handler put in an answer of its own would be dead.
      if (door.rowsChanged() !== changed || (read.pages === undefined && cursors.handed() > 0)) {
        answers.push({ id: read.id, alone: true });
        continue;
      }
      // The text a transport sends, `rowCursors` left out (`wire.ts`), so the token names what is sent.
      const text = serializeWithoutRowCursors(found) ?? '';
      const token = await answerToken(text);
      if (token === read.have) {
        answers.push({ id: read.id, same: true, token });
        continue;
      }
      if (!first && bytes + text.length > limits.bytes) {
        answers.push({ id: read.id, later: true });
        continue;
      }
      bytes += text.length;
      answers.push({ id: read.id, ...found, token });
    } catch (error) {
      failures.push({ operation: read.operation, error });
      answers.push({ id: read.id, error });
    }
  }
  return { answers, failures };
}
