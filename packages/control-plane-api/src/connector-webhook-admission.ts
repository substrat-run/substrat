import type { Connection, ConnectorWebhookDeclaration } from '@substrat-run/contracts';

/** The live connection a webhook call names, and the webhook its serving version declares. */
export interface WebhookTarget {
  connection: Connection;
  webhook: ConnectorWebhookDeclaration;
}

/**
 * #4806: what a webhook call must get past before the platform spends anything on it.
 *
 * A call whose address carries the platform's mark takes a place among those of its source AND the
 * connection it names, given back once its signature verifies: what is refused and what is being checked
 * use them up. Never the source alone: a provider sends for many customers from one address, and each of
 * them has a rightly marked address of their own, so one with a wrong secret would stop the others. What
 * verified is held to the connection's own limit. A call without a right mark is counted by its source, on
 * a count apart, so invented addresses use up nobody's places.
 *
 * And an id the directory recently did not know is answered from memory, without asking the directory
 * again. A connection it does take webhooks for is held for a minute too, so a call that does not verify
 * costs the read of the connection's credential and no recorded read. A refusal that a promote can turn
 * into a yes is never held.
 *
 * Held in memory, per isolate. One count is shared: the calls refused for the caller's own fault
 * (`countWebhookFault`). Past it a copy stops that source at that connection for a while, unread, except
 * where it verified a call of theirs lately: a provider with two webhooks at one connection, one of them
 * with a wrong secret, keeps the other. The verified calls of a connection are counted per isolate alone. Each
 * map is bounded in number, the oldest dropped first: full, it judges a call rather than refuse it.
 */
export interface WebhookAdmissionOptions {
  /** Calls one source may make in a minute to addresses without a right mark. */
  perUnmarkedSourcePerMinute?: number;
  /** Calls that did not verify, from one source to one connection, in a minute. */
  perSourceAndConnectionPerMinute?: number;
  /** Verified calls to one connection in a minute, from any source; and as many questions to the directory about its id. */
  perConnectionPerMinute?: number;
  /** How long a source is stopped at a connection once their shared count is over its limit. */
  stopForMs?: number;
  /** How long after a verified call that stop does not hold for its source at its connection. */
  verifiedForMs?: number;
  /** How long an id the directory did not know is answered from memory. */
  unknownForMs?: number;
  /** How long a connection that takes webhooks is used again unread. Its credential is never held: it is read for every call. */
  targetForMs?: number;
  /** Counters and remembered ids held, each. */
  maxKeys?: number;
}

export const WEBHOOK_ADMISSION_DEFAULTS: Required<WebhookAdmissionOptions> = {
  perUnmarkedSourcePerMinute: 120,
  perSourceAndConnectionPerMinute: 120,
  perConnectionPerMinute: 600,
  stopForMs: 30_000,
  verifiedForMs: 10 * 60_000,
  unknownForMs: 10 * 60_000,
  targetForMs: 60_000,
  maxKeys: 10_000,
};

const WINDOW_MS = 60_000;

/** A bounded map, the oldest entry dropped first. */
function put<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value as string);
}

type Counts = Map<string, { start: number; count: number }>;

/** One call's place among those of its source and connection, from its arrival. It stays used until its minute is over unless the call verifies. */
export interface WebhookPlace {
  /** The signature verified: the place is given back. */
  verified(): void;
}

export class WebhookAdmission {
  readonly #options: Required<WebhookAdmissionOptions>;
  /** By source alone, the calls without a right mark: in a map of its own, so no flood of them drops another count. */
  readonly #unmarked: Counts = new Map();
  /** By source and connection. */
  readonly #places: Counts = new Map();
  /** By connection. */
  readonly #counts: Counts = new Map();
  /** By source and connection: until when they are stopped, and until when a call of theirs that verified counts. */
  readonly #stopped = new Map<string, number>();
  readonly #verified = new Map<string, number>();
  readonly #unknown = new Map<string, number>();
  readonly #targets = new Map<string, { until: number; target: WebhookTarget }>();

  constructor(options: WebhookAdmissionOptions = {}) {
    this.#options = { ...WEBHOOK_ADMISSION_DEFAULTS, ...options };
  }

  /** One call counted under `key`: its window, or undefined once that is full. */
  #admit(counts: Counts, key: string, limit: number, now: number): { start: number; count: number } | undefined {
    const held = counts.get(key);
    const window = held && now - held.start < WINDOW_MS ? held : { start: now, count: 0 };
    if (window.count >= limit) return undefined;
    window.count++;
    put(counts, key, window, this.#options.maxKeys);
    return window;
  }

  /** One call from `source` to an address without a right mark, counted; false once the source is over its limit of them. */
  admitUnmarked(source: string, now: number): boolean {
    return this.#admit(this.#unmarked, source, this.#options.perUnmarkedSourcePerMinute, now) !== undefined;
  }

  /** Whether `source` is stopped at connection `id` by their shared count. */
  isStopped(source: string, id: string, now: number): boolean {
    return (this.#stopped.get(`${source} ${id}`) ?? 0) > now;
  }

  stop(source: string, id: string, now: number): void {
    put(this.#stopped, `${source} ${id}`, now + this.#options.stopForMs, this.#options.maxKeys);
  }

  /** A place for one call from `source` to connection `id`, or undefined while their places are used up or they are stopped. */
  enter(source: string, id: string, now: number): WebhookPlace | undefined {
    const pair = `${source} ${id}`;
    if (this.isStopped(source, id, now) && (this.#verified.get(pair) ?? 0) <= now) return undefined;
    const window = this.#admit(this.#places, pair, this.#options.perSourceAndConnectionPerMinute, now);
    // Given back in the window it was taken in, so one given back late adds none to the next minute's.
    return window && {
      verified: () => {
        window.count--;
        // Only forward: an older call may finish last.
        const until = Math.max(this.#verified.get(pair) ?? 0, now + this.#options.verifiedForMs);
        put(this.#verified, pair, until, this.#options.maxKeys);
      },
    };
  }

  /** Whether `id`'s verified calls have reached their limit: asked on arrival, and counts nothing. */
  isConnectionOver(id: string, now: number): boolean {
    const held = this.#counts.get(`c:${id}`);
    return held !== undefined && now - held.start < WINDOW_MS && held.count >= this.#options.perConnectionPerMinute;
  }

  /** One verified call to `id`, counted; false once the id is over its limit. */
  admitConnection(id: string, now: number): boolean {
    return this.#admit(this.#counts, `c:${id}`, this.#options.perConnectionPerMinute, now) !== undefined;
  }

  /**
   * One question to the directory about `id`, counted; false once there were as many as calls the id may have.
   * A connection that takes webhooks is held for a minute, so its calls hardly ask; one that takes none asks each time.
   */
  admitLookup(id: string, now: number): boolean {
    return this.#admit(this.#counts, `l:${id}`, this.#options.perConnectionPerMinute, now) !== undefined;
  }

  /** Whether the directory said, recently, that it does not know `id`. */
  isUnknown(id: string, now: number): boolean {
    const until = this.#unknown.get(id);
    if (until === undefined) return false;
    if (until > now) return true;
    this.#unknown.delete(id);
    return false;
  }

  rememberUnknown(id: string, now: number): void {
    put(this.#unknown, id, now + this.#options.unknownForMs, this.#options.maxKeys);
  }

  /** The target remembered for `id` within {@link WebhookAdmissionOptions.targetForMs}, or undefined. */
  targetOf(id: string, now: number): WebhookTarget | undefined {
    const held = this.#targets.get(id);
    return held && held.until > now ? held.target : undefined;
  }

  rememberTarget(id: string, target: WebhookTarget, now: number): void {
    put(this.#targets, id, { until: now + this.#options.targetForMs, target }, this.#options.maxKeys);
  }
}
