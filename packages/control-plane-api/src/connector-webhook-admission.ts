import type { Connection, ConnectorWebhookDeclaration } from '@substrat-run/contracts';

/** The live connection a webhook call names, and the webhook its serving version declares. */
export interface WebhookTarget {
  connection: Connection;
  webhook: ConnectorWebhookDeclaration;
}

/**
 * #4806: what a webhook call must get past before the platform spends anything on it. A call is admitted
 * only while its source and the connection it names are each under a per-minute limit. The connection's counts
 * the calls that verified. A source has two:
 * a place among `perSourcePerMinute` is taken when a call arrives and given back once its signature
 * verifies, so what is refused and what is being checked use them up; and what verified is held to
 * `perSourceVerifiedPerMinute`. A provider may send for many customers from one address, so with the first
 * used up a call is still judged where its connection recently verified one, held to a limit of its own
 * for that source and connection. And an id the
 * directory recently did not know is answered from memory, without asking the directory again. A
 * connection it does take webhooks for is held for a minute too, so a call that does not verify costs
 * the read of the connection's credential and no recorded read. A refusal that a promote can turn into a
 * yes is never held.
 *
 * Held in memory, per isolate: a first bound on what one source or one id costs, not a global quota. The
 * counters and the remembered ids are bounded in number, the oldest dropped first; a count that would let
 * a call through is never dropped to make room (`OpenWindows`).
 */
export interface WebhookAdmissionOptions {
  /** Verified calls from one source. Chosen, not measured. */
  perSourceVerifiedPerMinute?: number;
  /** Calls that did not verify, from one source to one connection, let through while the source's own places are used up. */
  perSourceAndConnectionPerMinute?: number;
  /** How long a verified call lets its connection's next ones be judged so. */
  verifiedForMs?: number;
  /** Calls one source may make in a minute. */
  perSourcePerMinute?: number;
  /** Verified calls to one connection in a minute, from any source; and as many questions to the directory about its id. */
  perConnectionPerMinute?: number;
  /** How long an id the directory did not know is answered from memory. */
  unknownForMs?: number;
  /** How long a connection that takes webhooks is used again unread. Its credential is never held: it is read for every call. */
  targetForMs?: number;
  /** Counters and remembered ids held, each. */
  maxKeys?: number;
}

export const WEBHOOK_ADMISSION_DEFAULTS: Required<WebhookAdmissionOptions> = {
  perSourcePerMinute: 120,
  perSourceVerifiedPerMinute: 1_200,
  perSourceAndConnectionPerMinute: 120,
  verifiedForMs: 10 * 60_000,
  perConnectionPerMinute: 600,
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

type Counted = 'counted' | 'over' | 'full';

/**
 * Per-minute counts in a bounded map that drops no window still open. Full of them, it counts no new key and
 * says so, and the caller falls back to the limit it had without this map.
 */
class OpenWindows {
  // A window keeps its place in the map from when it opened, so the first is the first to close.
  readonly #windows = new Map<string, { start: number; count: number }>();
  constructor(readonly max: number) {}

  count(key: string, limit: number, now: number): Counted {
    const held = this.#open(key, now);
    if (held) return held.count >= limit ? 'over' : (held.count++, 'counted');
    this.#windows.delete(key);
    for (const [other, { start }] of this.#windows) {
      if (now - start < WINDOW_MS) break;
      this.#windows.delete(other);
    }
    if (this.#windows.size >= this.max) return 'full';
    this.#windows.set(key, { start: now, count: 1 });
    return 'counted';
  }

  over(key: string, limit: number, now: number): boolean {
    return (this.#open(key, now)?.count ?? 0) >= limit;
  }

  /** Take back a count made at `countedAt`: nothing, once that window has made way for a newer one. */
  giveBack(key: string, countedAt: number): void {
    const held = this.#windows.get(key);
    if (held && held.start <= countedAt && held.count > 0) held.count--;
  }

  #open(key: string, now: number) {
    const held = this.#windows.get(key);
    return held && now - held.start < WINDOW_MS ? held : undefined;
  }
}

/** One call's place under its source's limits, from its arrival. It stays used until its minute is over unless the call verifies. */
export interface WebhookPlace {
  /** The signature verified: the place is given back. False when the source's verified calls are over their limit. */
  verified(now: number): boolean;
}

export class WebhookAdmission {
  readonly #options: Required<WebhookAdmissionOptions>;
  readonly #counts = new Map<string, { start: number; count: number }>();
  readonly #unknown = new Map<string, number>();
  readonly #targets = new Map<string, { until: number; target: WebhookTarget }>();
  readonly #recentlyVerified = new Map<string, number>();
  readonly #verifiedCalls: OpenWindows;
  readonly #letPast: OpenWindows;

  constructor(options: WebhookAdmissionOptions = {}) {
    this.#options = { ...WEBHOOK_ADMISSION_DEFAULTS, ...options };
    this.#verifiedCalls = new OpenWindows(this.#options.maxKeys);
    this.#letPast = new OpenWindows(this.#options.maxKeys);
  }

  #admit(key: string, limit: number, now: number): boolean {
    const held = this.#counts.get(key);
    const window = held && now - held.start < WINDOW_MS ? held : { start: now, count: 0 };
    if (window.count >= limit) return false;
    put(this.#counts, key, { start: window.start, count: window.count + 1 }, this.#options.maxKeys);
    return true;
  }

  /** A place for one call from `source` naming connection `id`, or undefined once the source is over a limit. */
  enterSource(source: string, id: string | undefined, now: number): WebhookPlace | undefined {
    const { perSourcePerMinute, perSourceVerifiedPerMinute, perSourceAndConnectionPerMinute, verifiedForMs, maxKeys } = this.#options;
    if (this.#verifiedCalls.over(source, perSourceVerifiedPerMinute, now)) return undefined;
    const key = `s:${source}`;
    const pair = `${source} ${id}`;
    const past = !this.#admit(key, perSourcePerMinute, now);
    if (past) {
      if (id === undefined || !((this.#recentlyVerified.get(id) ?? 0) > now)) return undefined;
      if (this.#letPast.count(pair, perSourceAndConnectionPerMinute, now) !== 'counted') return undefined;
    }
    const giveBack = () => {
      if (past) return this.#letPast.giveBack(pair, now);
      const held = this.#counts.get(key);
      if (held && held.start <= now && held.count > 0) held.count--;
    };
    return {
      verified: (at) => {
        if (id !== undefined) put(this.#recentlyVerified, id, at + verifiedForMs, maxKeys);
        const counted = this.#verifiedCalls.count(source, perSourceVerifiedPerMinute, at);
        // Not countable: admitted as before there were two limits, its place staying used.
        if (counted === 'counted') giveBack();
        return counted !== 'over';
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
    return this.#admit(`c:${id}`, this.#options.perConnectionPerMinute, now);
  }

  /**
   * One question to the directory about `id`, counted; false once there were as many as calls the id may have.
   * A connection that takes webhooks is held for a minute, so its calls hardly ask; one that takes none asks each time.
   */
  admitLookup(id: string, now: number): boolean {
    return this.#admit(`l:${id}`, this.#options.perConnectionPerMinute, now);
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
    this.#recentlyVerified.delete(id);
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
