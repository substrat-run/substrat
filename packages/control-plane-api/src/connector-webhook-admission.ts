/**
 * #4806: what a webhook call must get past before the platform spends anything on it. A call is admitted
 * only while its source and the connection id it names are each under a per-minute limit, and an id the
 * directory recently did not know is answered from memory, without asking the directory again.
 *
 * Held in memory, per isolate: a first bound on what one source or one id costs, not a global quota. The
 * counters and the remembered ids are bounded in number, the oldest dropped first.
 */
export interface WebhookAdmissionOptions {
  /** Calls one source may make in a minute. */
  perSourcePerMinute?: number;
  /** Calls naming one connection id in a minute, from any source. */
  perConnectionPerMinute?: number;
  /** How long an id the directory did not know is answered from memory. */
  unknownForMs?: number;
  /** Counters and remembered ids held, each. */
  maxKeys?: number;
}

export const WEBHOOK_ADMISSION_DEFAULTS: Required<WebhookAdmissionOptions> = {
  perSourcePerMinute: 120,
  perConnectionPerMinute: 600,
  unknownForMs: 10 * 60_000,
  maxKeys: 10_000,
};

const WINDOW_MS = 60_000;

/** A bounded map, the oldest entry dropped first. */
function put<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value as string);
}

export class WebhookAdmission {
  readonly #options: Required<WebhookAdmissionOptions>;
  readonly #counts = new Map<string, { start: number; count: number }>();
  readonly #unknown = new Map<string, number>();

  constructor(options: WebhookAdmissionOptions = {}) {
    this.#options = { ...WEBHOOK_ADMISSION_DEFAULTS, ...options };
  }

  #admit(key: string, limit: number, now: number): boolean {
    const held = this.#counts.get(key);
    const window = held && now - held.start < WINDOW_MS ? held : { start: now, count: 0 };
    if (window.count >= limit) return false;
    put(this.#counts, key, { start: window.start, count: window.count + 1 }, this.#options.maxKeys);
    return true;
  }

  /** One call from `source`, counted; false once the source is over its limit. */
  admitSource(source: string, now: number): boolean {
    return this.#admit(`s:${source}`, this.#options.perSourcePerMinute, now);
  }

  /** One call naming `id`, counted; false once the id is over its limit. */
  admitConnection(id: string, now: number): boolean {
    return this.#admit(`c:${id}`, this.#options.perConnectionPerMinute, now);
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
}
