import { CONNECT_CREDENTIAL_KIND, CONNECT_LINK_SEND_KIND, CONNECT_PROVIDER_KIND } from './connect-intent.js';
import { SWEEP_RUNS_KIND } from './control-plane.js';
import { SEND_EMAIL_KIND } from './email-intent.js';
import type { ScopeDumpTable, ScopeTablePage } from './introspection.js';
import { DELIVER_LOGOUT_KIND } from './logout-intent.js';
import { MODEL_USAGE_KIND } from './model-usage.js';
import {
  ARCHIVE_SCOPE_KIND,
  PEER_INVOKE_KIND,
  PROVISION_CHILD_KIND,
  PROVISION_SIBLING_KIND,
  PROVISION_TENANT_KIND,
  SET_ENTITLEMENTS_KIND,
  SET_PAYMENT_STANDING_KIND,
  isPlatformRequest,
  type PlatformRequestEntry,
} from './platform-request.js';
import { PROVISION_RECONCILE_KIND } from './provision-reconcile.js';
import { CONNECTION_BIND_KIND, CONNECTION_REVOKE_KIND, CONNECTION_UNBIND_KIND, CONNECT_LINK_REVOKE_KIND, MAIL_IN_ADDRESS_KIND } from './relay-intents.js';
import { tokenizeSql } from './sql-tokens.js';

/**
 * What of a platform intent a person may see. Every door that shows a scope's intent journal to
 * somebody goes through this file: the intents route, the table browser, the SQL console, an export
 * and the delivery broker's views.
 *
 * **An allowlist, by kind.** A payload is whatever the app wrote, and some hold a capability (a
 * reset link, a sign-in code, a signed token). So a kind names the fields that show, and a kind not
 * named here shows none. The row's own columns always show: kind, state, times, attempts, who asked
 * and the error. The drain and the app's own code read the journal itself, not this.
 *
 * Only a string, number or boolean shows, never an object, so nothing rides under a listed name.
 */
interface Shown {
  payload: readonly string[];
  result: readonly string[];
}

/** Set beside what shows when something was left out, so an emptied payload is not read as an empty one. */
export const HIDDEN_MARKER = '_substratHidden';

const NOTHING: Shown = { payload: [], result: [] };
/** What a retry and a settle leave, whatever the kind. */
const COMMON_RESULT = ['retryAt', 'deliveryPath'];
const shows = (payload: readonly string[], result: readonly string[] = []): Shown => ({ payload, result: [...COMMON_RESULT, ...result] });

/** A switch, not a table built at load: these modules import each other. */
function shownOf(kind: unknown): Shown {
  if (typeof kind !== 'string') return NOTHING;
  // A delivery to a provider: which event, never what it said. The event's own history has that.
  if (kind.startsWith('connector:')) {
    const event = ['id', 'type', 'schemaVersion', 'occurredAt', 'subjectId', 'piiClass', 'entity.entityType', 'entity.entityId'];
    return shows(['executorId', ...event.map((f) => `event.${f}`)], ['eventId']);
  }
  switch (kind) {
    // `subjectId` with `piiClass` is how an erasure finds the row, in a restored export too.
    case SEND_EMAIL_KIND:
      return shows(['to', 'from', 'subjectId', 'piiClass', 'clearOnSettle', 'expiresAt'], ['sent', 'sender', 'own', 'messageId', 'waitsFor']);
    case CONNECT_LINK_SEND_KIND:
      return shows(['provider', 'to', 'subjectId', 'piiClass', 'ttlSeconds'], ['linkId', 'expiresAt', 'messageId']);
    case DELIVER_LOGOUT_KIND:
      return shows(['scopeId']);
    case CONNECT_PROVIDER_KIND:
      return shows(['provider', 'owner', 'ttlSeconds'], ['redeemedAt', 'expiresAt']);
    case CONNECT_CREDENTIAL_KIND:
      return shows(['provider', 'owner', 'ttlSeconds'], ['connectionId', 'created', 'storedAt']);
    case CONNECTION_BIND_KIND:
    case CONNECTION_UNBIND_KIND:
      return shows(['connectionId']);
    case CONNECTION_REVOKE_KIND:
      return shows(['connectionId'], ['connectionId', 'revoked']);
    case CONNECT_LINK_REVOKE_KIND:
      return shows(['linkId'], ['linkId', 'status']);
    case MAIL_IN_ADDRESS_KIND:
      return shows(['action'], ['action', 'active']);
    case PROVISION_SIBLING_KIND:
    case PROVISION_CHILD_KIND:
      return shows(['scopeType', 'slug', 'name', 'parent'], ['scopeId']);
    case ARCHIVE_SCOPE_KIND:
      return shows(['scopeId'], ['archived']);
    case PEER_INVOKE_KIND:
      return shows(['vertical', 'operation'], ['invoked', 'process.runId', 'process.scopeId']);
    case PROVISION_TENANT_KIND:
      return shows(['tenant.id', 'tenant.slug', 'instance.vertical', 'instance.scopeId', 'instance.slug'], ['tenantId', 'scopeId', 'hostname']);
    case SET_ENTITLEMENTS_KIND:
      return shows(['tenantId', 'authScopeId', 'plan'], ['tenantId', 'plan']);
    case SET_PAYMENT_STANDING_KIND:
      return shows(['tenantId', 'hasCard'], ['tenantId', 'hasCard']);
    case SWEEP_RUNS_KIND:
      return shows([], ['recorded']);
    case MODEL_USAGE_KIND:
    case PROVISION_RECONCILE_KIND:
      return shows([]);
    default:
      return NOTHING;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `value` built up from the listed fields (`a` or `a.b`), never cut down from what was written. */
function onlyShown(value: unknown, fields: readonly string[]): unknown {
  if (value === null || value === undefined) return value ?? null;
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const path = field.split('.');
    let at: unknown = value;
    for (const key of path) at = isRecord(at) && Object.hasOwn(at, key) ? at[key] : undefined;
    if (typeof at !== 'string' && typeof at !== 'number' && typeof at !== 'boolean') continue;
    let into = out;
    for (const key of path.slice(0, -1)) into = (into[key] ??= {}) as Record<string, unknown>;
    into[path.at(-1)!] = at;
  }
  return leaves(out) === leaves(value) ? out : { ...out, [HIDDEN_MARKER]: true };
}

/** How many values something holds. What shows is a part of the whole, so equal counts mean nothing was left out. */
const leaves = (v: unknown): number =>
  typeof v !== 'object' || v === null ? 1 : Object.values(v).reduce<number>((n, child) => n + leaves(child), Array.isArray(v) ? 1 : 0);

/** An intent as a person may see it. A row whose identity did not decode carries no payload to hide. */
export function viewedPlatformRequest(entry: PlatformRequestEntry): PlatformRequestEntry {
  if (!isPlatformRequest(entry)) return entry;
  const shown = shownOf(entry.kind);
  return { ...entry, payload: onlyShown(entry.payload, shown.payload), result: onlyShown(entry.result, shown.result) };
}

/** The same rule over a stored cell, which is JSON text. */
function viewedCell(cell: unknown, fields: readonly string[]): unknown {
  if (cell === null || cell === undefined) return cell;
  let value: unknown;
  try {
    value = JSON.parse(String(cell));
  } catch {
    return JSON.stringify({ [HIDDEN_MARKER]: true });
  }
  return JSON.stringify(onlyShown(value, fields));
}

const JOURNAL_TABLE = '_substrat_platform_requests';
/** An issuer keeps the same journal under its own name (`demos/auth-server`), told by its columns. */
export const isJournal = (table: string, columns: readonly string[]): boolean =>
  table.toLowerCase() === JOURNAL_TABLE ||
  (table.toLowerCase() === 'platform_request' && ['kind', 'payload', 'status', 'requested_at'].every((c) => columns.includes(c)));
/** A load's or a copy's working tables: they hold other tables' rows under names that do not say which. */
const isWorkingTable = (name: string): boolean => /^_substrat_(stage|capture)/i.test(name);

/** Kinds whose payload is a message or a token addressed to somebody outside the app's team. */
const MESSAGE_KINDS: readonly unknown[] = [SEND_EMAIL_KIND, CONNECT_LINK_SEND_KIND, DELIVER_LOGOUT_KIND];

function viewedRows(columns: readonly string[], rows: unknown[][], keepWhole: (kind: unknown) => boolean): unknown[][] {
  const at = { kind: columns.indexOf('kind'), payload: columns.indexOf('payload'), result: columns.indexOf('result') };
  return rows.map((row) => {
    const kind = at.kind < 0 ? undefined : row[at.kind];
    if (keepWhole(kind)) return row;
    const shown = shownOf(kind);
    return row.map((cell, i) => (i === at.payload ? viewedCell(cell, shown.payload) : i === at.result ? viewedCell(cell, shown.result) : cell));
  });
}

/** A page of the table browser: the journal's rows as a person may see them, any other table as it is. */
export function viewedTablePage(page: ScopeTablePage): ScopeTablePage {
  return isJournal(page.table, page.columns) ? { ...page, rows: viewedRows(page.columns, page.rows, () => false) } : page;
}

/**
 * An export's tables. A `full` one is what a restore loads back, so only the kinds that carry a
 * message or a token are reduced in it. A reduced row fails its kind's parse, so no drain acts on it.
 */
export function viewedDumpTables(tables: ScopeDumpTable[], full: boolean): ScopeDumpTable[] {
  return tables.map((t) =>
    isJournal(t.name, t.columns) ? { ...t, rows: viewedRows(t.columns, t.rows, (kind) => full && !MESSAGE_KINDS.includes(kind)) } : t,
  );
}

/** A broker message's stored row, as JSON text. An event's is the app's own data; an intent's is a journal row. */
export function viewedMessageBody(kind: 'event' | 'intent', body: string): string | undefined {
  if (kind === 'event') return body;
  let row: unknown;
  try {
    row = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!isRecord(row)) return undefined;
  const { payload, result, ...rest } = row;
  const shown = shownOf(row.kind);
  return JSON.stringify({
    ...rest,
    ...(payload === undefined ? {} : { payload: viewedCell(payload, shown.payload) }),
    ...(result === undefined ? {} : { result: viewedCell(result, shown.result) }),
  });
}

/** Why the table browser does not show this table, or null when it may. */
export function hiddenTableRefusal(table: string): string | null {
  return isWorkingTable(table) ? `'${table}' holds rows of a copy in progress and is not shown` : null;
}

/**
 * Why the SQL console does not run this statement, or null when it may. A result's columns do not say
 * where they came from, so a statement over the journal may name neither `payload` nor `result`, nor
 * select `*`. Counting and filtering on every other column stays. Over-strict on purpose: a `*` or
 * one of those names anywhere in the statement counts.
 */
export function hiddenQueryRefusal(sql: string): string | null {
  const tokens = tokenizeSql(sql, { punctuation: true, star: true });
  const names = tokens.flatMap((t) => (t.punct ? [] : (t.parts ?? [t.text]))).map((n) => n.toLowerCase());
  const working = names.find(isWorkingTable);
  if (working) return hiddenTableRefusal(working);
  if (!names.includes(JOURNAL_TABLE)) return null;
  const counted = (i: number): boolean =>
    tokens[i - 1]?.text === '(' && tokens[i - 2]?.text.toLowerCase() === 'count' && tokens[i + 1]?.text === ')';
  const star = tokens.some((t, i) => t.punct === true && t.text === '*' && !counted(i));
  if (!star && !names.includes('payload') && !names.includes('result')) return null;
  return (
    `a query over ${JOURNAL_TABLE} names the columns it reads, and not payload or result: they can hold a message or a token. ` +
    'Open the table in the table browser for the parts that show'
  );
}
