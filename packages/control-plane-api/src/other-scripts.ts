import type { PlatformActorId, Vertical } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

/**
 * How many scripts of earlier versions one run of an erasure asks. Each is up to three calls, and four where the person
 * is in it, and a Worker invocation may make 10,000 for everything it does. An app with more is asked over several tries.
 */
export const OTHER_SCRIPTS_PER_RUN = 500;

/** What a try may ask whatever others of its run asked: nearly every app has fewer, so no other app holds its erasures up. */
const OTHER_SCRIPTS_AT_LEAST = 10;

/** How many a try may ask in a run of `perRun` that has asked `asked`. */
export const scriptsForTry = (perRun: number, asked: number): number => Math.max(perRun - asked, Math.min(perRun, OTHER_SCRIPTS_AT_LEAST));

/**
 * How many other scripts one reap asks, of all it takes away together. Each is up to four calls, and a reap keeps no
 * place for a next one to go on from: one with more is refused before it takes anything away.
 */
export const OTHER_SCRIPTS_PER_REAP = 2_000;

/** How long another script has to answer one call. One that does not is silent, and is asked nothing more in that run. */
export const OTHER_SCRIPT_DEADLINE_MS = 30_000;

/** How long one try of an erasure asks the scripts of earlier versions, of which it always asks one. */
export const OTHER_SCRIPTS_TRY_MS = 120_000;

/** How long all the tries of one request or scheduled pass do. A scheduled run has 15 minutes for everything it does. */
export const OTHER_SCRIPTS_RUN_MS = 360_000;

/** Admin log rows read at a time. */
const LOG_PAGE = 200;

/**
 * When `app` was first served in place, or null where the admin log does not show it. The row is written with the serving
 * record, over no state before, and is the first the log has of the app. One that is there over an earlier state is not
 * the first, so a log that no longer reaches back that far answers null, and the caller then asks more, never less.
 */
export async function firstServedAt(admin: Pick<HostAdmin, 'auditLog'>, actor: PlatformActorId, app: Pick<Vertical, 'slug' | 'servingRef' | 'createdAt'>): Promise<string | null> {
  if (!app.servingRef) return null;
  for (let cursor: string | undefined; ;) {
    const rows = await admin.auditLog(actor, { action: 'setVerticalServing', since: app.createdAt, limit: LOG_PAGE, ...(cursor ? { cursor } : {}) });
    const first = rows.find((row) => (row.after as { vertical?: string } | null)?.vertical === app.slug);
    if (first) return first.before === null && (first.after as { earlierMajor?: number }).earlierMajor === undefined ? first.at : null;
    if (rows.length < LOG_PAGE) return null;
    cursor = rows.at(-1)!.id;
  }
}

/** A version's own script, and the last move of prod to that version. */
export interface OwnScript { ref: string; move: string }

/** Where a next try goes on, as an owed erasure's reason keeps it. */
export interface AskedSoFar {
  /** The move of the last script passed: every one up to it has answered, but for `again`. Null before the first. */
  to: string | null;
  /** The move of the first script that did not answer. Once the last is passed, it and all after it are asked again. */
  again: string | null;
}

const ASKED = /^(\d{3}: )asked to ([0-9A-Z]+|none)(?:, again from ([0-9A-Z]+))?; /;

/** How far an owed erasure's reason says the scripts of earlier versions were asked. */
export function askedSoFar(reason: string): AskedSoFar {
  const [, , to, again] = ASKED.exec(reason) ?? [];
  return { to: to && to !== 'none' ? to : null, again: again ?? null };
}

/** How many more were silent than the one a reason names. All are asked again, from the first of them. */
export const andMore = (silent: number): string => ` (and ${silent} more)`;

/** An owed erasure's reason without how far the scripts were asked, and how many more were silent. */
export const unplaced = (reason: string): string => reason.replace(ASKED, '$1').replace(/ \(and \d+ more\)$/, '');

/** Whether an owed erasure waits for scripts that one try, or more, had no room to ask. */
export const inParts = (reason: string): boolean => ASKED.test(reason) || / more scripts of the app are still to be asked$/.test(reason);

/**
 * One try's part of the scripts of earlier versions, the longest unused first. A version prod moves to again comes after
 * all the others, so a try that goes on where the last one stopped asks it again. A script that does not answer holds
 * none after it up: each try gets further, and the last one starts over from the first that did not.
 */
export class ScriptsInParts {
  /** Those this try leaves for the next. */
  left = 0;
  private to: string | null;
  private again: string | null;
  private parted: boolean;
  private all: string[] = [];
  private last: string | null;
  private now: string[] = [];
  private readonly moves = new Map<string, string>();

  constructor(private readonly before: AskedSoFar, private readonly most: number) {
    this.to = this.last = before.to;
    this.again = before.again;
    this.parted = before.to !== null || before.again !== null;
  }

  take(own: readonly OwnScript[]): string[] {
    const sorted = [...own].sort((a, b) => (a.move < b.move ? -1 : 1));
    this.all = sorted.map((o) => o.move);
    const { to, again } = this.before;
    const due = sorted.filter((o) => to === null || o.move > to);
    const now = due.slice(0, Math.max(0, this.most));
    this.left = due.length - now.length;
    this.parted ||= this.left > 0;
    this.last = now.at(-1)?.move ?? to;
    this.now = now.map((o) => o.move);
    // Asked again from there on: one that is still silent says so below.
    if (again !== null && (to === null || to < again) && now.length > 0) this.again = null;
    for (const { ref, move } of now) this.moves.set(ref, move);
    return now.map((o) => o.ref);
  }

  /** Whether `ref` is the script of an earlier version, which this try may leave for the next. */
  isOwn(ref: string): boolean {
    return this.moves.has(ref);
  }

  /** The time is up before `ref`: it and all after it are the next try's. Each before it was asked. */
  later(ref: string): void {
    const from = this.moves.get(ref);
    if (from === undefined) return;
    this.left += this.now.filter((move) => move >= from).length;
    this.now = this.now.filter((move) => move < from);
    this.last = this.now.at(-1) ?? this.before.to;
    this.parted = true;
  }

  /** Whether `ref` is one of a list too long for one try. */
  isPart(ref: string): boolean {
    return this.parted && this.moves.has(ref);
  }

  silent(ref: string): void {
    const move = this.moves.get(ref);
    if (move !== undefined && (this.again === null || move < this.again)) this.again = move;
  }

  /** Whether staff were told of `ref`, or are to be once it is the first that is silent: of each once, in turn. */
  told(ref: string): boolean {
    const move = this.moves.get(ref);
    return this.parted && move !== undefined && (move === this.before.again || move !== this.again);
  }

  /** The try has passed every script of its part. Where none is left and one was silent, the next starts over from it. */
  passed(): void {
    this.to = this.last;
    if (this.left > 0 || this.again === null) return;
    const from = this.again;
    this.to = this.all.filter((move) => move < from).at(-1) ?? null;
    this.left = this.all.filter((move) => move >= from).length;
    if (this.left === 0) this.again = null;
  }

  /** `reason`, saying where the next try goes on. In front, since a long reason is cut at its end. */
  says(reason: string): string {
    if (!this.parted || (this.to === null && this.again === null)) return reason;
    return reason.replace(/^(\d{3}: )/, `$1asked to ${this.to ?? 'none'}${this.again === null ? '' : `, again from ${this.again}`}; `);
  }
}

/** `admin`, asked each question once: for reads that are the same for every script of one reap, never for a write. */
export function askedOnce(admin: HostAdmin): HostAdmin {
  const answers = new Map<string, unknown>();
  return new Proxy(admin, {
    get(target, name) {
      const ask: unknown = Reflect.get(target, name);
      if (typeof ask !== 'function') return ask;
      return (...args: unknown[]) => {
        const key = JSON.stringify([String(name), ...args]);
        if (!answers.has(key)) answers.set(key, ask.apply(target, args));
        return answers.get(key);
      };
    },
  });
}

/** `each` over `items`, six at once, as many calls as a Worker has open. The first failure is thrown once its six are done. */
export async function sixAtOnce<T>(items: Iterable<T>, each: (item: T) => Promise<void>): Promise<void> {
  const all = [...items];
  for (let i = 0; i < all.length; i += 6) {
    const failed = (await Promise.allSettled(all.slice(i, i + 6).map(each))).find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  }
}
