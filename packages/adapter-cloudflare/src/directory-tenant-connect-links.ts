/**
 * A tenant's connect links (`_substrat_connect_links`, connections.md §3.5.4: the platform-held,
 * single-use link a vertical mails to whoever will connect a provider), as the units both stores run:
 * the one directory (`ControlPlaneDO`) and, for a tenant whose directory reads are cut over (K-68 step
 * 3e, `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. The statements are the kernel's
 * (`connect-links.ts`, shared with the pure adapter); this file only runs them over a DO's storage,
 * completes each move's admin row from what it changed, and names the key it wrote, so a mint, a
 * revocation, a consume and a restore are judged the same wherever they land.
 *
 * Every read and write is keyed by the tenant, so none of them needs another tenant's rows. A
 * connection's record, sealed credential, sealing keys and connector state are the seventh family
 * (`directory-tenant-connections.ts`); its grants are still read and decided in the directory.
 */
import type { ConnectLink, ConnectLinkConsume } from '@substrat-run/contracts';
import {
  consumeConnectLinkRow,
  insertConnectLink as insertConnectLinkRow,
  listConnectLinks as listConnectLinkRows,
  readConnectLink as readConnectLinkRow,
  restoreConnectLinkRow,
  revokeConnectLinkRow,
  type ConnectLinkAudit,
  type ConnectLinkKeyRow,
} from '@substrat-run/kernel';
import { doRedactionSql } from './sql.js';

export const CONNECT_LINKS = '_substrat_connect_links';

/** An admin row as the host minted it (actor, attribution): the unit completes it from the move. */
export interface ConnectLinkAdminEntry {
  id: string;
  [field: string]: unknown;
}

/** A store the unit writes: its SQL, its admin log, and the keys it wrote (the object records them owed). */
export interface ConnectLinkStore {
  sql: SqlStorage;
  admin(entry: ConnectLinkAdminEntry): void;
  touched?(table: string, key: readonly string[]): void;
}

export type ConnectLinkMint = Parameters<typeof insertConnectLinkRow>[1];
export type ConnectLinkFilter = Parameters<typeof listConnectLinkRows>[1];
export type ConnectLinkConsumeInput = Parameters<typeof consumeConnectLinkRow>[1];

/** The host's row, completed from the move: the same fields `ControlPlaneDO.auditedConnectLink` writes. */
const completed = (audit: ConnectLinkAdminEntry, a: ConnectLinkAudit): ConnectLinkAdminEntry => ({
  ...audit,
  action: a.action,
  tenantId: a.target.tenantId,
  scopeId: a.target.scopeId,
  vertical: a.target.vertical,
  before: a.before,
  after: a.after,
});

/** Each unit runs in the caller's transaction; a move that changed nothing writes no admin row and names no key. */
function audited<R>(store: ConnectLinkStore, audit: ConnectLinkAdminEntry, run: (write: (a: ConnectLinkAudit) => void) => R): R {
  return run((a) => store.admin(completed(audit, a)));
}

const touchedLink = (store: ConnectLinkStore, link: ConnectLink): void => store.touched?.(CONNECT_LINKS, [link.id]);

export function mintConnectLinkIn(store: ConnectLinkStore, row: ConnectLinkMint, audit: ConnectLinkAdminEntry): ConnectLink {
  const link = audited(store, audit, (write) => insertConnectLinkRow(doRedactionSql(store.sql), row, write));
  touchedLink(store, link);
  return link;
}

export function revokeConnectLinkIn(
  store: ConnectLinkStore,
  key: ConnectLinkKeyRow,
  audit: ConnectLinkAdminEntry,
): { link: ConnectLink; changed: boolean } | undefined {
  const moved = audited(store, audit, (write) => revokeConnectLinkRow(doRedactionSql(store.sql), key, write));
  if (moved?.changed) touchedLink(store, moved.link);
  return moved;
}

export function consumeConnectLinkIn(
  store: ConnectLinkStore,
  input: ConnectLinkConsumeInput,
  now: string,
  audit: ConnectLinkAdminEntry,
): ConnectLinkConsume {
  const spent = audited(store, audit, (write) => consumeConnectLinkRow(doRedactionSql(store.sql), input, now, write));
  if (spent.ok) touchedLink(store, spent.link);
  return spent;
}

export function restoreConnectLinkIn(
  store: ConnectLinkStore,
  key: ConnectLinkKeyRow,
  now: string,
  audit: ConnectLinkAdminEntry,
): ConnectLink | undefined {
  const restored = audited(store, audit, (write) => restoreConnectLinkRow(doRedactionSql(store.sql), key, now, write));
  if (restored) touchedLink(store, restored);
  return restored;
}

export function readConnectLinkIn(sql: SqlStorage, key: ConnectLinkKeyRow): ConnectLink | undefined {
  return readConnectLinkRow(doRedactionSql(sql), key);
}

export function listConnectLinksIn(sql: SqlStorage, filter: ConnectLinkFilter, now: string): ConnectLink[] {
  return listConnectLinkRows(doRedactionSql(sql), filter, now);
}
