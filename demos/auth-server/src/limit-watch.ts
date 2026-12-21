import type { SqlExec } from './introspect.js';

/**
 * The watch on an issuer's two limits (K-71): its object's storage and the requests it takes. At
 * half of either it logs a warning and keeps a flag in its `config`, and does nothing else. It never
 * turns the partition switch on (`src/partition-switch.ts`): an issuer that holds people cannot be
 * switched until moving them is built, which is a person's step (K-71). The flag is for that person.
 *
 * Both limits are a Durable Object's: 10 GB of SQLite, and about 1,000 requests a second through one
 * object. K-71 names both, and estimates, without measuring, that one issuer is far from either.
 */

export interface Limits {
  /** A Durable Object's SQLite, in bytes. */
  storageBytes: number;
  /** What one object answers, in requests a second. */
  requestsPerSecond: number;
}

export const LIMITS: Limits = { storageBytes: 10 * 1024 ** 3, requestsPerSecond: 1000 };

/** The share of a limit that raises the flag. */
export const WATCH_AT = 0.5;

export type LimitKind = 'storage' | 'traffic';

/** What the watch saw: which limit, the value, and the limit it is a share of. */
export interface Reading {
  kind: LimitKind;
  value: number;
  limit: number;
}

export interface WatchOptions {
  limits?: Limits;
  /** The window requests are counted over: a rate over ten seconds, so one burst raises nothing. */
  windowMs?: number;
  /** How often the storage size is read, at most. */
  storageEveryMs?: number;
}

/**
 * The watch's memory, one per issuer object: requests counted in fixed windows, and when storage
 * was last read. Lost with the object's isolate, which costs one window of counting.
 */
export class LimitWatch {
  readonly #limits: Limits;
  readonly #windowMs: number;
  readonly #storageEveryMs: number;
  #windowStart: number | undefined;
  #count = 0;
  #storageReadAt: number | undefined;

  constructor(options: WatchOptions = {}) {
    this.#limits = options.limits ?? LIMITS;
    this.#windowMs = options.windowMs ?? 10_000;
    this.#storageEveryMs = options.storageEveryMs ?? 60_000;
  }

  /**
   * Count one request at `now`. When it opens a new window, the window before it is judged: its
   * rate, if it reached half of the limit. Judged on the next request, so a window nobody followed
   * is judged late or not at all, which is right for traffic that stopped.
   */
  request(now: number): Reading | undefined {
    if (this.#windowStart === undefined) this.#windowStart = now;
    let reading: Reading | undefined;
    if (now - this.#windowStart >= this.#windowMs) {
      const rate = (this.#count * 1000) / (now - this.#windowStart);
      if (rate >= this.#limits.requestsPerSecond * WATCH_AT) {
        reading = { kind: 'traffic', value: Math.round(rate), limit: this.#limits.requestsPerSecond };
      }
      this.#windowStart = now;
      this.#count = 0;
    }
    this.#count++;
    return reading;
  }

  /** Whether storage is due to be read at `now`: at most once every `storageEveryMs`. */
  storageDue(now: number): boolean {
    if (this.#storageReadAt !== undefined && now - this.#storageReadAt < this.#storageEveryMs) return false;
    this.#storageReadAt = now;
    return true;
  }

  /** `bytes` judged against the storage limit. */
  storage(bytes: number): Reading | undefined {
    return bytes >= this.#limits.storageBytes * WATCH_AT ? { kind: 'storage', value: bytes, limit: this.#limits.storageBytes } : undefined;
  }
}

/** The flag kept for each limit: when it was first and last seen at half or more, when it was last logged, and the last value. */
export interface LimitFlag {
  first: number;
  last: number;
  logged: number;
  value: number;
  limit: number;
}

const flagKey = (kind: LimitKind) => `limit_watch:${kind}`;

/** How often a flag already raised is logged again while the issuer stays over half. */
export const RELOG_MS = 60 * 60 * 1000;

/**
 * Keep `reading` as its limit's flag at `now`. Whether to log it: the first time, and again once an
 * hour while it holds, so a person reading the logs sees it without the log being flooded.
 */
export function raiseFlag(sql: SqlExec, reading: Reading, now: number): boolean {
  const [row] = sql.exec('SELECT value FROM config WHERE key = ?', flagKey(reading.kind)).toArray();
  const prior = row ? (JSON.parse(String(row.value)) as LimitFlag) : undefined;
  const log = prior === undefined || now - prior.logged >= RELOG_MS;
  const flag: LimitFlag = { first: prior?.first ?? now, last: now, logged: log ? now : prior.logged, value: reading.value, limit: reading.limit };
  sql.exec('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)', flagKey(reading.kind), JSON.stringify(flag));
  return log;
}

/** This issuer's raised flags, by limit. */
export function limitFlags(sql: SqlExec): Partial<Record<LimitKind, LimitFlag>> {
  const out: Partial<Record<LimitKind, LimitFlag>> = {};
  for (const kind of ['storage', 'traffic'] as const) {
    const [row] = sql.exec('SELECT value FROM config WHERE key = ?', flagKey(kind)).toArray();
    if (row) out[kind] = JSON.parse(String(row.value)) as LimitFlag;
  }
  return out;
}
