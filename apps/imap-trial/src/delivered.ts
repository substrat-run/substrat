/**
 * The five settings as the platform delivers them (`/internal/configure`, the Env tab), kept per scope as plain key-value
 * entries (`cfg:<scope>:<KEY>`) in the trial's one object: no table, so nothing here is a schema. One script serves every
 * install, so a setting belongs to the install it was given to and never to the script's environment.
 *
 * What the platform really sends: the Env tab delivers every entry of a save, and its own store reads an empty value as
 * "leave unchanged" (a secret field is blank in the form), so an empty value changes nothing here either. Nothing the
 * platform does takes a delivered key away: `delete-app-env` only removes the dashboard's copy. The way to end the trial
 * is a value that makes the settings not hold (`IMAP_TRIAL` other than `on`, or another hash), and uninstalling the app
 * reaches `/internal/delete-scope`, which removes every key of that scope. Keys other than the five (the platform sends
 * `substrat:…` entries of its own) are ignored.
 */
import { SETTING } from './settings.js';

const DECLARED: ReadonlySet<string> = new Set(Object.values(SETTING));

/** The part of a Durable Object's storage this uses. */
export interface Kv {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(keys: string | string[]): Promise<unknown>;
  list<T = unknown>(options: { prefix: string }): Promise<Map<string, T>>;
}

const prefixOf = (scope: string): string => `cfg:${scope}:`;

export class Delivered {
  constructor(private readonly kv: Kv) {}

  /** Applies the entries for `scope`; answers how many it kept. Empty values and undeclared keys change nothing. */
  async apply(scope: string, entries: readonly { key: string; value: string }[]): Promise<number> {
    let n = 0;
    for (const { key, value } of entries) {
      if (!DECLARED.has(key) || value.trim() === '') continue;
      await this.kv.put(prefixOf(scope) + key, value);
      n++;
    }
    return n;
  }

  async of(scope: string): Promise<Record<string, string>> {
    const rows = await this.kv.list<string>({ prefix: prefixOf(scope) });
    return Object.fromEntries([...rows].map(([k, v]) => [k.slice(prefixOf(scope).length), v]));
  }

  /** The install is gone: every key of its scope. */
  async forget(scope: string): Promise<void> {
    const keys = [...(await this.kv.list({ prefix: prefixOf(scope) })).keys()];
    for (let i = 0; i < keys.length; i += 128) await this.kv.delete(keys.slice(i, i + 128));
  }
}
