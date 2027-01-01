import type { PlatformActorId, Vertical } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

/**
 * How many scripts of earlier versions one run of an erasure asks. Each is up to three calls, and four where the person
 * is in it, and a Worker invocation may make 10,000 for everything it does. An app with more is asked over several tries.
 */
export const OTHER_SCRIPTS_PER_RUN = 500;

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

const ASKED_TO = /^(\d{3}: )asked to ([0-9A-Z]+); /;

/** How far an owed erasure's reason says the scripts of earlier versions were asked. Null where it says nothing of it. */
export const askedTo = (reason: string): string | null => ASKED_TO.exec(reason)?.[2] ?? null;

/**
 * One try's part of the scripts of earlier versions, the longest unused first. A version prod moves to again comes after
 * all the others, so a try that goes on where the last one stopped asks it again.
 */
export class ScriptsInParts {
  /** The move of the last script that has answered, this try or an earlier one. */
  reached: string | null;
  /** Those this try leaves for the next. */
  left = 0;
  private parted: boolean;
  private last: string | null = null;
  private readonly moves = new Map<string, string>();

  constructor(private readonly after: string | null, private readonly most: number) {
    this.reached = after;
    this.parted = after !== null;
  }

  take(own: readonly OwnScript[]): string[] {
    const due = own.filter((o) => this.after === null || o.move > this.after).sort((a, b) => (a.move < b.move ? -1 : 1));
    const now = due.slice(0, Math.max(0, this.most));
    this.left = due.length - now.length;
    this.parted ||= this.left > 0;
    this.last = now.at(-1)?.move ?? null;
    for (const { ref, move } of now) this.moves.set(ref, move);
    return now.map((o) => o.ref);
  }

  /** Whether `ref` is one of a list too long for one try: what it does not answer is asked again before any after it. */
  holdsUp(ref: string): boolean {
    return this.parted && this.moves.has(ref);
  }

  answered(ref: string): void {
    this.reached = this.moves.get(ref) ?? this.reached;
  }

  /** Every script of the part has answered, those passed over among them. */
  done(): void {
    this.reached = this.last ?? this.reached;
  }

  /** `reason`, saying where the next try goes on. In front, since a long reason is cut at its end. */
  says(reason: string): string {
    return this.parted && this.reached !== null ? reason.replace(/^(\d{3}: )/, `$1asked to ${this.reached}; `) : reason;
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
