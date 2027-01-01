import { z } from 'zod';
import { CONNECTOR_CALL_STATE_MAX_BYTES, CONNECTOR_CALL_STATE_MAX_KEYS, CONNECTOR_STATE_KEY_MAX } from './vertical-connector.js';

/**
 * Which of an app connector's state limits a state breaks, in the tenant's own words (§6.2): the
 * line a failed use records, which the Integrations page shows as the connection's last error.
 *
 * A key is never repeated: a file connector keeps a key per file, and a key can be a file's path. What
 * is named is the key's class, the name a connector puts in front of its keys (`seen:` in `seen:<id>`),
 * and only where that name reads as one, so a key with no such name is told as "its keys".
 */
export type ConnectorStateLimit = 'key-length' | 'keys' | 'bytes';

/** Whose state it is: the connection's own, or the state it keeps for one app it is bound to. */
export type ConnectorStateOwner = 'connection' | 'app';

const CLASS = /^([A-Za-z0-9_.-]{1,32}):/;

/** The name in front of a key, up to its first `:`, when that is 1 to 32 letters, digits, `_`, `.` or `-`; else null. */
export function connectorStateKeyClass(key: string): string | null {
  return CLASS.exec(key)?.[1] ?? null;
}

const bytesOf = (entries: readonly { key: string; value: unknown }[]) => new TextEncoder().encode(JSON.stringify(entries)).byteLength;

/**
 * The limit `entries` breaks, and the class most of it is under, or null when it keeps to all three. The
 * key length is judged first (one key is enough), then the count, then the size. The class is the
 * over-long key's, or the one holding the most keys, or the most bytes.
 */
export function connectorStateOverOf(entries: readonly { key: string; value: unknown }[]): { limit: ConnectorStateLimit; keyClass: string | null } | null {
  const long = entries.find((e) => e.key.length > CONNECTOR_STATE_KEY_MAX);
  if (long) return { limit: 'key-length', keyClass: connectorStateKeyClass(long.key) };
  const over: ConnectorStateLimit | null = entries.length > CONNECTOR_CALL_STATE_MAX_KEYS ? 'keys' : bytesOf(entries) > CONNECTOR_CALL_STATE_MAX_BYTES ? 'bytes' : null;
  if (over === null) return null;
  const weight = new Map<string | null, number>();
  for (const e of entries) {
    const cls = connectorStateKeyClass(e.key);
    weight.set(cls, (weight.get(cls) ?? 0) + (over === 'keys' ? 1 : bytesOf([e])));
  }
  let keyClass: string | null = null;
  let most = -1;
  for (const [cls, n] of weight) if (n > most) [keyClass, most] = [cls, n];
  return { limit: over, keyClass };
}

const LIMIT: Record<ConnectorStateLimit, string> = {
  'key-length': `a state name longer than ${CONNECTOR_STATE_KEY_MAX} characters`,
  keys: `more than ${CONNECTOR_CALL_STATE_MAX_KEYS.toLocaleString('en-US')} state entries`,
  bytes: `more than ${CONNECTOR_CALL_STATE_MAX_BYTES / 1024} KiB of state`,
};
const OWNER: Record<ConnectorStateOwner, string> = { connection: 'for this connection', app: 'for one app it is bound to' };

/** The line a failed use records. */
export function connectorStateFullLine(over: { limit: ConnectorStateLimit; keyClass: string | null }, owner: ConnectorStateOwner): string {
  const under = over.keyClass === null ? 'its keys' : `its "${over.keyClass}" keys`;
  return (
    `the app's connector stopped: it would keep ${LIMIT[over.limit]} ${OWNER[owner]}, most of it under ${under}. ` +
    `What it keeps was not changed; the app's maker has to make the connector keep less.`
  );
}

/**
 * The notice a connection shows before a limit stops it: from this share of the keys or the bytes a
 * state may hold, the platform keeps a row saying so.
 */
export const CONNECTOR_STATE_NOTICE_PERCENT = 80;

/**
 * The platform's row of state close to a limit, one per connection, outside the `vc:state:` keys no
 * connector is sent. It holds an entry only for a state at or over {@link CONNECTOR_STATE_NOTICE_PERCENT}:
 * `-` for the connection's own, a scope's id for the state kept for that app. A healthy connection has
 * no row, so it costs no write.
 */
export const CONNECTOR_STATE_USAGE_KEY = 'vc:usage';

const usageLimit = z.enum(['keys', 'bytes']);
const usageEntry = z.object({ limit: usageLimit, percent: z.number().int().min(0) }).strict();
export const connectorStateUsageRow = z.record(z.string().min(1), usageEntry);
export type ConnectorStateUsageRow = z.infer<typeof connectorStateUsageRow>;

/** What a connection's list answer and the Integrations page carry: the state nearest a limit. */
export const connectorStateNotice = z.object({ limit: usageLimit, percent: z.number().int().min(0), owner: z.enum(['connection', 'app']) }).strict();
export type ConnectorStateNotice = z.infer<typeof connectorStateNotice>;

/** How full `entries` is, by whichever of the key count and the size is fuller, in whole percent rounded down. */
export function connectorStateUsageOf(entries: readonly { key: string; value: unknown }[]): { limit: 'keys' | 'bytes'; percent: number } {
  const keys = Math.floor((entries.length * 100) / CONNECTOR_CALL_STATE_MAX_KEYS);
  const bytes = Math.floor((bytesOf(entries) * 100) / CONNECTOR_CALL_STATE_MAX_BYTES);
  return bytes > keys ? { limit: 'bytes', percent: bytes } : { limit: 'keys', percent: keys };
}

/** The fullest entry of a stored usage row, as the notice a connection shows; null for none, or a row that does not read as one. */
export function connectorStateNoticeOf(row: unknown): ConnectorStateNotice | null {
  const parsed = connectorStateUsageRow.safeParse(row);
  if (!parsed.success) return null;
  let notice: ConnectorStateNotice | null = null;
  for (const [owner, e] of Object.entries(parsed.data)) {
    if (notice === null || e.percent > notice.percent) notice = { limit: e.limit, percent: e.percent, owner: owner === '-' ? 'connection' : 'app' };
  }
  return notice;
}
