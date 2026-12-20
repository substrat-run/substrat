import {
  PLACES_CONFIG_PREFIX,
  place,
  placeRegistrations,
  tenantId as tenantIdSchema,
  type Place,
  type PlaceRegistration,
  type PlaceReport,
} from '@substrat-run/contracts';
import type { SqlExec } from './introspect.js';
import type { People } from './people.js';

/**
 * A login's PLACES, kept by the identity pool that mints its `sub` (#1670).
 *
 * This issuer is the pool. Its users live in this DO's SQLite, and every app that signs in
 * here does so as one of its OIDC clients. So "where does this login hold a principal" is
 * answered here, keyed on the `sub` this issuer minted (K-23, K-25), and shown only on
 * this issuer's origin, to the session it belongs to. Verticals never read it, which is what
 * keeps D-40 intact: no vertical gains a channel to anything but the issuer it already posts
 * to at `/oauth2/token`.
 *
 * ## Two tables, two writers
 *
 *   - `place_app` — which apps are places at all, with their tenant, hostname and name. ONLY
 *     the platform writes it, through the platform-gated `/internal/configure`
 *     (`substrat:places:<tenant id>` = that team's whole set, see `@substrat-run/contracts`).
 *   - `place_member` — which `sub` is bound in which app. The app's vertical writes it,
 *     authenticated as the OIDC client the platform registered for it.
 *
 * An entry is the join, projected to exactly `place` from contracts. Neither writer can supply
 * the other's half.
 *
 * ## Why a vertical cannot poison someone else's list
 *
 * Open dynamic registration means anybody can hold credentials for SOME client of this
 * issuer, so client credentials alone prove nothing. A report is kept only past three checks,
 * each against this issuer's own records rather than the reporter's word:
 *
 *   1. **The client is a registered place.** No `place_app` row names it ⇒ 403. An open-DCR or
 *      MCP client never has one, because only the platform writes that table.
 *   2. **The client authenticates**, through this issuer's own RFC 7662 endpoint, which runs
 *      the plugin's client authentication exactly as `/oauth2/token` does. A rotated or
 *      disabled client is refused the same way. It then writes only under its own app, so it
 *      cannot touch another app's entries.
 *   3. **An addition needs issuance.** A `sub` is added only if this issuer has itself issued
 *      to that client for that `sub` (a consent, access-token or refresh-token row). So a
 *      client can put its app into the list of a login that signed in to it, and nobody
 *      else's. A removal needs no such evidence: it can only remove the caller's own rows.
 *
 * Every per-subject outcome answers the same `204`, so the report channel is an oracle for
 * nothing. The refusals that differ (malformed, bad credentials, unregistered, wrong scope)
 * depend only on the caller's own request and credentials.
 */

/** A delivered entry that registers a team's apps. */
export function isPlacesEntry(key: string): boolean {
  return key.startsWith(PLACES_CONFIG_PREFIX);
}

/** One team's desired set, parsed and validated. */
export interface PlacesDelivery {
  tenantId: string;
  registrations: PlaceRegistration[];
}

/**
 * A delivered entry, validated. Throws on anything malformed, and the caller parses every
 * entry of a delivery before writing any, so a bad one refuses the whole call (400).
 * Duplicate app scopes or client ids inside one delivery are refused too: which of the two
 * would win is not a question this should answer by accident.
 */
export function parsePlacesEntry(key: string, value: string): PlacesDelivery {
  const tenantId = tenantIdSchema.parse(key.slice(PLACES_CONFIG_PREFIX.length));
  if (value.trim() === '') return { tenantId, registrations: [] };
  const registrations = placeRegistrations.parse(JSON.parse(value));
  const scopes = new Set(registrations.map((r) => r.appScopeId));
  const clients = new Set(registrations.map((r) => r.clientId));
  if (scopes.size !== registrations.length) throw new Error(`${key} names an app scope twice`);
  if (clients.size !== registrations.length) throw new Error(`${key} names a client id twice`);
  return { tenantId, registrations };
}

/** What one sync did, for a caller that logs it and a test that pins it. */
export interface PlacesSync {
  registered: string[];
  updated: string[];
  cleared: string[];
}

interface AppRow {
  app_scope_id: string;
  tenant_id: string;
  client_id: string;
  hostname: string;
  name: string;
}

/**
 * What drops an app's entries. They are its people's rows (K-71): on an issuer that is one object
 * they go here, in the caller's transaction; a partitioned issuer queues the app in that
 * transaction (`queueDrop`) and drops them in every partition after it (`drainDrops`).
 */
export type DropMembers = (appScopeId: string) => void;

/** Drop an app's entries in this store. */
export function dropMembers(sql: SqlExec, appScopeId: string): void {
  sql.exec('DELETE FROM place_member WHERE app_scope_id = ?', appScopeId);
}

const dropHere = (sql: SqlExec): DropMembers => (appScopeId) => dropMembers(sql, appScopeId);

/**
 * Queue an app's entries to be dropped in every partition (`place_member_drop`), in the caller's
 * transaction, so the drop is not lost with the process if it fails after the commit. Queuing an
 * app again gives it a new token: a drain under way for the earlier one leaves it queued.
 */
export function queueDrop(sql: SqlExec, now: number): DropMembers {
  return (appScopeId) =>
    sql.exec(
      `INSERT INTO place_member_drop (app_scope_id, queued_at, token) VALUES (?, ?, ?)
       ON CONFLICT (app_scope_id) DO UPDATE SET queued_at = excluded.queued_at, token = excluded.token`,
      appScopeId,
      now,
      crypto.randomUUID(),
    );
}

/** How long a queued drop that failed waits for its retry from the alarm. */
export const PLACE_DROP_RETRY_MS = 60_000;

/** How many apps' drops are still waiting for every partition to answer. */
export function pendingDrops(sql: SqlExec): number {
  return Number(sql.exec('SELECT count(*) AS n FROM place_member_drop').toArray()[0]?.n ?? 0);
}

/**
 * Drop every queued app's entries in every partition, deleting its row only once each partition
 * has dropped them, and only if it was not queued again meanwhile. An app a partition fails for
 * stays queued for the next drain, which repeats the drop everywhere (it is idempotent); the
 * others are still drained, and the first failure is thrown after them.
 */
export async function drainDrops(sql: SqlExec, people: People): Promise<void> {
  const queued = sql.exec('SELECT app_scope_id FROM place_member_drop ORDER BY queued_at').toArray() as { app_scope_id: string }[];
  let failure: { error: unknown } | undefined;
  for (const { app_scope_id: appScopeId } of queued) {
    try {
      await settleDrop(sql, people, appScopeId);
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
}

/**
 * Finish `appScopeId`'s queued drop, if it has one, and throw if it is still queued after. A report
 * runs this before it writes under the app: the drop deletes every entry of the app, with no
 * cutoff, so an entry written while it waited (the new client's, after a hand-over) would go with
 * it. Nothing lands under an app until its earlier entries are gone.
 */
export async function settleDrop(sql: SqlExec, people: People, appScopeId: string): Promise<void> {
  const queued = sql.exec('SELECT token FROM place_member_drop WHERE app_scope_id = ?', appScopeId).toArray()[0] as
    | { token: string }
    | undefined;
  if (!queued) return;
  await people.everywhere('dropMembers', appScopeId);
  sql.exec('DELETE FROM place_member_drop WHERE app_scope_id = ? AND token = ?', appScopeId, queued.token);
}

/** Drop one app: its registration and every entry under it. */
function dropApp(sql: SqlExec, appScopeId: string, drop: DropMembers): void {
  drop(appScopeId);
  sql.exec('DELETE FROM place_app WHERE app_scope_id = ?', appScopeId);
}

/**
 * Make one team's registrations exactly `registrations`.
 *
 *   - An app the team no longer names (deleted, or signing in elsewhere now) is dropped, with
 *     every entry under it. That is how a removed app leaves every list at once.
 *     One exception: an app whose client the platform registered here itself (`managed_client`)
 *     may have been listed by that registration rather than by the team (D-94), and the team's set
 *     does not know it. It stays, and leaves with its client (`removeManagedClient`). An EMPTY set
 *     clears it too: that is what a managed tenant's end delivers, and nothing is to stay listed.
 *   - A hostname or name change updates in place; the entries follow, since they are joins.
 *   - A CLIENT change drops the app's entries. They were admitted on evidence of issuance to
 *     the old client, and the new one re-earns them as its users sign in.
 *   - A registration held by ANOTHER team for the same app scope or client id is taken over.
 *     A scope has one tenant and a client one app, so the older claim is stale.
 *
 * Synchronous from first read to last write; the caller owns the transaction (the DO runs
 * this inside `storage.transactionSync` with the rest of the delivery).
 */
export function syncPlaceRegistrations(
  sql: SqlExec,
  delivery: PlacesDelivery,
  nowMs: number,
  drop: DropMembers = dropHere(sql),
): PlacesSync {
  const { tenantId, registrations } = delivery;
  const result: PlacesSync = { registered: [], updated: [], cleared: [] };
  const wanted = new Map<string, PlaceRegistration>(registrations.map((r) => [r.appScopeId, r]));

  const mine = sql
    .exec('SELECT app_scope_id, tenant_id, client_id, hostname, name FROM place_app WHERE tenant_id = ?', tenantId)
    .toArray() as unknown as AppRow[];
  const registeredHere = new Set(
    registrations.length === 0
      ? []
      : sql.exec('SELECT app_scope_id FROM managed_client WHERE app_tenant_id = ?', tenantId).toArray().map((r) => String(r['app_scope_id'])),
  );
  for (const row of mine) {
    if (wanted.has(row.app_scope_id) || registeredHere.has(row.app_scope_id)) continue;
    dropApp(sql, row.app_scope_id, drop);
    result.cleared.push(row.app_scope_id);
  }

  for (const reg of registrations) {
    const did = registerPlace(sql, tenantId, reg, nowMs, drop);
    if (did !== 'unchanged') result[did].push(reg.appScopeId);
  }
  return result;
}

/**
 * List one app under one team, or bring its row up to date. The one writer of `place_app`, for a
 * team's whole set above and for an app listed with its client (`ensureManagedClient`). The caller
 * owns the transaction.
 */
export function registerPlace(
  sql: SqlExec,
  tenantId: string,
  reg: PlaceRegistration,
  nowMs: number,
  drop: DropMembers = dropHere(sql),
): 'registered' | 'updated' | 'unchanged' {
  // Another team's stale claim on this scope or this client — never this team's own row
  // for the same app, which is updated below.
  const stale = sql
    .exec(
      'SELECT app_scope_id FROM place_app WHERE (app_scope_id = ? AND tenant_id <> ?) OR (client_id = ? AND app_scope_id <> ?)',
      reg.appScopeId,
      tenantId,
      reg.clientId,
      reg.appScopeId,
    )
    .toArray() as unknown as Pick<AppRow, 'app_scope_id'>[];
  for (const s of stale) dropApp(sql, s.app_scope_id, drop);

  const current = (
    sql
      .exec('SELECT app_scope_id, tenant_id, client_id, hostname, name FROM place_app WHERE app_scope_id = ?', reg.appScopeId)
      .toArray() as unknown as AppRow[]
  )[0];
  if (!current) {
    // Nothing is under an app this issuer does not list. On one object that already holds; on a
    // partitioned issuer the partitions drop an app's entries after the transaction that removed
    // it, so this is what clears any that a failed drop left behind before they could reappear.
    drop(reg.appScopeId);
    sql.exec(
      'INSERT INTO place_app (app_scope_id, tenant_id, client_id, hostname, name, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      reg.appScopeId,
      tenantId,
      reg.clientId,
      reg.hostname,
      reg.name,
      nowMs,
    );
    return 'registered';
  }
  if (current.client_id === reg.clientId && current.hostname === reg.hostname && current.name === reg.name) return 'unchanged';
  if (current.client_id !== reg.clientId) drop(reg.appScopeId);
  sql.exec(
    'UPDATE place_app SET client_id = ?, hostname = ?, name = ?, updated_at = ? WHERE app_scope_id = ?',
    reg.clientId,
    reg.hostname,
    reg.name,
    nowMs,
    reg.appScopeId,
  );
  return 'updated';
}

/**
 * THE read: the places of one `sub`, and nothing else. Its only parameter is the subject,
 * and its only caller takes that from the signed-in session, so there is no request shape in
 * which it answers for someone else. Each row is parsed through `place` on the way out, which
 * is what holds the entry to exactly its four keys. An app whose client the platform paused is
 * archived (`pauseManagedClient`), so it is no place to go until it is restored.
 */
export function placesOf(sql: SqlExec, sub: string): Place[] {
  return placesNamed(sql, membershipsOf(sql, sub));
}

/** A login's places: its entries where the person is (`people`), the apps from this issuer's registry (`config`). */
export async function placesWhere(people: People, config: SqlExec, sub: string): Promise<Place[]> {
  return placesNamed(config, (await people.ofUser(sub, 'membershipsOf', sub)) ?? []);
}

/** The apps one `sub` is an entry under, as their own store holds them (K-71: with the person). */
export function membershipsOf(sql: SqlExec, sub: string): string[] {
  return (sql.exec('SELECT app_scope_id FROM place_member WHERE sub = ?', sub).toArray() as { app_scope_id: string }[]).map(
    (r) => r.app_scope_id,
  );
}

/**
 * Those apps as places, from this issuer's registrations (`config`): an app no longer registered,
 * or archived, is left out, as the join this replaces left it out.
 */
export function placesNamed(config: SqlExec, appScopeIds: readonly string[]): Place[] {
  if (appScopeIds.length === 0) return [];
  const rows = config
    .exec(
      `SELECT a.tenant_id AS tenantId, a.app_scope_id AS scopeId, a.hostname AS hostname, a.name AS name
         FROM place_app a
        WHERE a.app_scope_id IN (SELECT value FROM json_each(?))
          AND NOT EXISTS (SELECT 1 FROM managed_client p WHERE p.client_id = a.client_id AND p.paused_disabled_before IS NOT NULL)
        ORDER BY a.name, a.app_scope_id`,
      JSON.stringify(appScopeIds),
    )
    .toArray();
  return rows.map((r) => place.parse(r));
}

/** The app a client is registered for, or undefined when it is not a place. */
export function registrationOfClient(
  sql: SqlExec,
  clientId: string,
): { appScopeId: string; tenantId: string } | undefined {
  const row = (
    sql.exec('SELECT app_scope_id, tenant_id FROM place_app WHERE client_id = ?', clientId).toArray() as unknown as Pick<
      AppRow,
      'app_scope_id' | 'tenant_id'
    >[]
  )[0];
  return row ? { appScopeId: row.app_scope_id, tenantId: row.tenant_id } : undefined;
}

/**
 * The subjects this issuer has itself issued to `clientId` for: a consent the user gave it, or
 * an access or refresh token minted to it. The issuer's own record of who signed in to that
 * client, which is what an addition is held to. One query, so a whole-set repair costs the
 * same three index reads however many subjects it names.
 */
export function subjectsIssuedTo(sql: SqlExec, clientId: string): Set<string> {
  const rows = sql
    .exec(
      `SELECT user_id FROM oauth_consent WHERE client_id = ? AND user_id IS NOT NULL
       UNION SELECT user_id FROM oauth_access_token WHERE client_id = ? AND user_id IS NOT NULL
       UNION SELECT user_id FROM oauth_refresh_token WHERE client_id = ? AND user_id IS NOT NULL`,
      clientId,
      clientId,
      clientId,
    )
    .toArray() as { user_id: string }[];
  return new Set(rows.map((r) => r.user_id));
}

/** Has this issuer issued to `clientId` for `sub`? The single-subject form of the above. */
export function hasIssuedTo(sql: SqlExec, clientId: string, sub: string): boolean {
  return (
    sql
      .exec(
        `SELECT 1 FROM oauth_consent WHERE client_id = ? AND user_id = ?
         UNION ALL SELECT 1 FROM oauth_access_token WHERE client_id = ? AND user_id = ?
         UNION ALL SELECT 1 FROM oauth_refresh_token WHERE client_id = ? AND user_id = ?
         LIMIT 1`,
        clientId,
        sub,
        clientId,
        sub,
        clientId,
        sub,
      )
      .toArray().length > 0
  );
}

/** What a report did, for the log line. Never part of the response. */
/** What a report changed, across every store it was applied in. */
export interface PlaceReportOutcome {
  added: number;
  removed: number;
  /** Subjects named for addition that this issuer never issued to the client for. */
  dropped: number;
}

/**
 * Apply an authenticated report where its people are: one subject in the store holding that
 * person, a whole set in every store, each keeping its own (`applyPlaceReportHere`).
 */
export async function applyReport(people: People, appScopeId: string, report: PlaceReport): Promise<PlaceReportOutcome> {
  const applied =
    report.op === 'replace'
      ? await people.everywhere('applyPlaceReportHere', appScopeId, report.client_id, report)
      : [await people.ofUser(report.sub, 'applyPlaceReportHere', appScopeId, report.client_id, report)];
  const sum = (key: 'added' | 'removed' | 'kept') => applied.reduce((n, a) => n + (a?.[key] ?? 0), 0);
  return { added: sum('added'), removed: sum('removed'), dropped: droppedOf(report, sum('kept')) };
}

/**
 * `applyReport`, once the app's queued drop is finished (`settle`, a partitioned issuer's
 * `settleDrop`): the drop deletes every entry of the app, so an entry written while it waits would
 * go with it. `'busy'` when the drop is still queued, with nothing written; the caller asks for a retry.
 */
export async function applyReportSettled(
  people: People,
  appScopeId: string,
  report: PlaceReport,
  settle?: (appScopeId: string) => Promise<void>,
): Promise<PlaceReportOutcome | 'busy'> {
  if (settle) {
    try {
      await settle(appScopeId);
    } catch {
      return 'busy';
    }
  }
  return applyReport(people, appScopeId, report);
}

/** The subjects a report named for addition that no store admitted, from what the stores kept. */
export function droppedOf(report: PlaceReport, kept: number): number {
  if (report.op === 'absent') return 0;
  if (report.op === 'present') return kept ? 0 : 1;
  return new Set(report.subs).size - kept;
}

/**
 * Apply an AUTHENTICATED report from the client registered for `appScopeId` to the entries ONE
 * store holds (K-71: each person's are in their partition). Every write is scoped to that app, so
 * nothing here can reach another app's rows.
 *
 * `replace` is the repair: afterwards the store's entries for the app are exactly the named
 * subjects it has issued to the client for. Synchronous; the caller owns the transaction.
 * `kept` counts the named subjects this store admitted; a partitioned issuer runs a whole-set
 * repair in every partition and adds them up, since a subject this store never issued for is not
 * one of its people.
 */
export function applyPlaceReportHere(
  sql: SqlExec,
  appScopeId: string,
  clientId: string,
  report: PlaceReport,
): { added: number; removed: number; kept: number } {
  if (report.op === 'absent') {
    const had = sql.exec('SELECT 1 FROM place_member WHERE sub = ? AND app_scope_id = ?', report.sub, appScopeId).toArray().length;
    sql.exec('DELETE FROM place_member WHERE sub = ? AND app_scope_id = ?', report.sub, appScopeId);
    return { added: 0, removed: had, kept: 0 };
  }
  if (report.op === 'present') {
    if (!hasIssuedTo(sql, clientId, report.sub)) return { added: 0, removed: 0, kept: 0 };
    const had = sql.exec('SELECT 1 FROM place_member WHERE sub = ? AND app_scope_id = ?', report.sub, appScopeId).toArray().length;
    sql.exec('INSERT OR IGNORE INTO place_member (sub, app_scope_id) VALUES (?, ?)', report.sub, appScopeId);
    return { added: had ? 0 : 1, removed: 0, kept: 1 };
  }
  const issued = subjectsIssuedTo(sql, clientId);
  const named = new Set(report.subs);
  const keep = new Set([...named].filter((s) => issued.has(s)));
  const existing = (
    sql.exec('SELECT sub FROM place_member WHERE app_scope_id = ?', appScopeId).toArray() as { sub: string }[]
  ).map((r) => r.sub);
  let removed = 0;
  for (const sub of existing) {
    if (keep.has(sub)) continue;
    sql.exec('DELETE FROM place_member WHERE sub = ? AND app_scope_id = ?', sub, appScopeId);
    removed += 1;
  }
  const had = new Set(existing);
  let added = 0;
  for (const sub of keep) {
    if (had.has(sub)) continue;
    sql.exec('INSERT INTO place_member (sub, app_scope_id) VALUES (?, ?)', sub, appScopeId);
    added += 1;
  }
  return { added, removed, kept: keep.size };
}

/** How a client authenticates at the token endpoint, read off its own registry row. */
export function authMethodOf(sql: SqlExec, clientId: string): string | undefined {
  const row = (
    sql.exec('SELECT token_endpoint_auth_method FROM oauth_client WHERE client_id = ?', clientId).toArray() as {
      token_endpoint_auth_method: string | null;
    }[]
  )[0];
  return row ? (row.token_endpoint_auth_method ?? 'client_secret_basic') : undefined;
}
