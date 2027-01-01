import { z } from 'zod';
import { CONNECTOR_CALL_STATE_MAX_BYTES, CONNECTOR_CALL_STATE_MAX_KEYS, CONNECTOR_STATE_KEY_MAX_BYTES, connectorStateKeyBytes } from './vertical-connector.js';

/**
 * Which of an app connector's state limits a state breaks, in the tenant's own words (§6.2): the
 * line a failed use records, which the Integrations page shows as the connection's last error.
 *
 * Nothing in it is taken from a key: a key can be a file's path, a person's name or an account. It
 * says which limit, whose state, and the numbers; the app's maker knows their own connector's keys.
 */
export type ConnectorStateLimit = 'key-length' | 'keys' | 'bytes';

/** Whose state it is: the connection's own, or the state it keeps for one app it is bound to. */
export type ConnectorStateOwner = 'connection' | 'app';

/** A limit broken, with the number that breaks it: the longest name's UTF-8 length, the count, or the serialised size in bytes. */
export type ConnectorStateOver =
  | { limit: 'key-length'; longest: number }
  | { limit: 'keys'; keys: number }
  | { limit: 'bytes'; bytes: number };

const bytesOf = (entries: readonly { key: string; value: unknown }[]) => new TextEncoder().encode(JSON.stringify(entries)).byteLength;

/** The limit `entries` breaks, or null when it keeps to all three: a name's length first (one is enough), then the count, then the size. */
export function connectorStateOverOf(entries: readonly { key: string; value: unknown }[]): ConnectorStateOver | null {
  const longest = entries.reduce((n, e) => Math.max(n, connectorStateKeyBytes(e.key)), 0);
  if (longest > CONNECTOR_STATE_KEY_MAX_BYTES) return { limit: 'key-length', longest };
  if (entries.length > CONNECTOR_CALL_STATE_MAX_KEYS) return { limit: 'keys', keys: entries.length };
  const bytes = bytesOf(entries);
  return bytes > CONNECTOR_CALL_STATE_MAX_BYTES ? { limit: 'bytes', bytes } : null;
}

const count = (n: number) => n.toLocaleString('en-US');
const kib = (n: number) => `${count(Math.ceil(n / 1024))} KiB`;
const OWNER: Record<ConnectorStateOwner, string> = { connection: 'for this connection', app: 'for one app it is bound to' };

/**
 * The line a failed use records. `kept`: what the state would hold once the answer's writes are applied
 * (or holds already). `sent`: one answer's own writes, whose cap is on how many changes one answer
 * carries, deletes included, so an answer that only deletes is not told it would keep too much.
 */
export function connectorStateFullLine(over: ConnectorStateOver, owner: ConnectorStateOwner, what: 'kept' | 'sent' = 'kept'): string {
  const whose = OWNER[owner];
  if (over.limit === 'key-length') {
    const verb = what === 'kept' ? 'would keep' : 'sent';
    return (
      `the app's connector stopped: it ${verb} a state name of ${count(over.longest)} bytes ${whose}, over the ${count(CONNECTOR_STATE_KEY_MAX_BYTES)} a name may have. ` +
      `Nothing it sent was kept; the app's maker has to make the connector use shorter names.`
    );
  }
  if (what === 'sent') {
    const sent = over.limit === 'keys' ? `${count(over.keys)} state changes` : `${kib(over.bytes)} of state changes`;
    const cap = over.limit === 'keys' ? count(CONNECTOR_CALL_STATE_MAX_KEYS) : kib(CONNECTOR_CALL_STATE_MAX_BYTES);
    return (
      `the app's connector stopped: it sent ${sent} ${whose} in one answer, over the ${cap} one answer may carry. ` +
      `Nothing it sent was kept; the app's maker has to make the connector send fewer at once.`
    );
  }
  const kept = over.limit === 'keys' ? `${count(over.keys)} state entries` : `${kib(over.bytes)} of state`;
  const cap = over.limit === 'keys' ? count(CONNECTOR_CALL_STATE_MAX_KEYS) : kib(CONNECTOR_CALL_STATE_MAX_BYTES);
  return (
    `the app's connector stopped: it would keep ${kept} ${whose}, over the ${cap} it may keep. ` +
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
