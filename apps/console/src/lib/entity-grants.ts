import { ControlPlaneError } from '@substrat-run/control-plane-api/browser';
import { entityObjectRef, permissionKey, principalId as principalIdSchema } from '@substrat-run/contracts';
import type { AdminLogEntry, EntityRef, PermissionKey, PrincipalId, Scope, ScopeQueryResult } from '@substrat-run/contracts';
import type { Api } from './api';

/**
 * #4586: the console's door on one entity's per-entity grants (the revoke, `HostAdmin.revokeEntityGrant`,
 * #5052). Staff name a scope and an entity, see who holds which permission on it, and take one back.
 *
 * The list is the tuples of that one entity, read through the scope's read-only SQL route (#219, the
 * route the SQL console uses, audited as a delegated read with the statement). No route of its own:
 * the control plane has no other way into a scope's tuples (control-plane.md §7).
 */

/** The most holders one read shows; a result past it says it was cut. */
export const HOLDERS_LIMIT = 200;

const quoted = (text: string): string => `'${text.replace(/'/g, "''")}'`;

/** The entity staff named, as the permission graph spells it, or why it cannot be one. */
export function entityOfInput(entityType: string, entityId: string): { entity: EntityRef } | { reason: string } {
  const entity = { entityType: entityType.trim(), entityId: entityId.trim() };
  if (entity.entityType === '' || entity.entityId === '') return { reason: 'Name the entity by its type and its id.' };
  try {
    entityObjectRef(entity, 'entity grants');
  } catch (error) {
    return { reason: error instanceof Error ? error.message : 'That is not an entity.' };
  }
  return { entity };
}

/**
 * The one statement that lists an entity's live grants: its object, `granted:` relations, and no
 * tombstone (K-21 keeps a revoked row, which holds nothing). The object is built by the permission
 * graph's own spelling and quoted, never concatenated raw.
 */
export function holdersSql(entity: EntityRef): string {
  const object = entityObjectRef(entity, 'entity grants');
  return (
    'SELECT subject, relation, expires_at FROM _substrat_tuples ' +
    `WHERE object = ${quoted(String(object))} AND relation LIKE 'granted:%' AND revoked_at IS NULL ` +
    `ORDER BY subject, relation LIMIT ${HOLDERS_LIMIT}`
  );
}

export interface Holder {
  /** The tuple's subject as stored: `principal:<id>`, or another kind of holder (an organisation, a connection). */
  subject: string;
  permission: string;
  expiresAt: string | null;
  /** The person, when the subject is one: the only holder this door takes a grant back from. */
  principal: PrincipalId | null;
}

/** The holders a result lists, in the order it came. A row of an unexpected shape is dropped, never guessed at. */
export function holdersOf(result: ScopeQueryResult): Holder[] {
  const at = (name: string) => result.columns.indexOf(name);
  const [subject, relation, expires] = [at('subject'), at('relation'), at('expires_at')];
  if (subject < 0 || relation < 0 || expires < 0) return [];
  const holders: Holder[] = [];
  for (const row of result.rows) {
    const s = row[subject];
    const r = row[relation];
    if (typeof s !== 'string' || typeof r !== 'string' || !r.startsWith('granted:')) continue;
    const e = row[expires];
    const person = s.startsWith('principal:') ? principalIdSchema.safeParse(s.slice('principal:'.length)) : null;
    holders.push({
      subject: s,
      permission: r.slice('granted:'.length),
      expiresAt: typeof e === 'string' ? e : null,
      principal: person?.success ? person.data : null,
    });
  }
  return holders;
}

/** Whether a grant has run out by `now`: it holds nothing, and is still a row until it is taken back. */
export const lapsed = (holder: Holder, now: string): boolean => holder.expiresAt !== null && holder.expiresAt <= now;

/** The request that takes this grant back, or null for a holder the door cannot take it from (not a person). */
export function revokeRequestOf(
  holder: Holder,
  entity: EntityRef,
): { principalId: PrincipalId; permission: PermissionKey; entity: EntityRef } | null {
  if (holder.principal === null) return null;
  const permission = permissionKey.safeParse(holder.permission);
  return permission.success ? { principalId: holder.principal, permission: permission.data, entity } : null;
}

/** What the confirmation says, in the operator's terms. */
export function confirmLines(holder: Holder, entity: EntityRef, scopeSlug: string, now: string = new Date().toISOString()): { title: string; description: string } {
  const what = `${entity.entityType}:${entity.entityId}`;
  return {
    title: `Take ${holder.permission} on ${what} back?`,
    description:
      `${holder.principal ?? holder.subject} loses ${holder.permission} on ${what} in ${scopeSlug} at once. ` +
      (holder.expiresAt !== null && holder.expiresAt <= now
        ? `This grant has lapsed (${holder.expiresAt}) and holds nothing now; taking it back removes the row, which a later grant would revive. `
        : '') +
      'Only this one grant goes: a role they hold, or the same key on another record, stays. ' +
      'It is written to the admin log, and the app can give it again. If the app was deployed before this door ' +
      'existed, nothing is revoked and you are told so.',
  };
}

/** What the admin log recorded of one revoke: its outcome row, matched to the request by person, key and entity. */
export interface RecordedRevoke {
  phase: 'applied' | 'refused';
  changed: boolean;
  at: string;
  id: string;
  /** The error a refusal recorded, when it recorded one. */
  error?: string;
}

/**
 * The outcome row of this revoke in a page of the admin log (newest first), or null while there is none.
 * The log carries an intent row and then an outcome row for each revoke, both with the request in `after`.
 */
export function recordedRevoke(
  rows: readonly AdminLogEntry[],
  request: { principalId: string; permission: string; entity: EntityRef },
  since: string,
): RecordedRevoke | null {
  for (const row of rows) {
    if (row.action !== 'revokeEntityGrant' || row.at < since) continue;
    const after = row.after as { phase?: string; principalId?: string; permission?: string; entity?: Partial<EntityRef>; changed?: boolean; error?: string } | null;
    if (!after || (after.phase !== 'applied' && after.phase !== 'refused')) continue;
    if (after.principalId !== request.principalId || after.permission !== request.permission) continue;
    if (after.entity?.entityType !== request.entity.entityType || after.entity?.entityId !== request.entity.entityId) continue;
    return { phase: after.phase, changed: after.changed === true, at: row.at, id: row.id, ...(after.error ? { error: after.error } : {}) };
  }
  return null;
}

/**
 * The line a recorded revoke reads as. The row is the newest admin-log row for this same grant since the attempt: it
 * is matched by person, key and entity, so it may be another staff member's, and the line says so.
 */
export function recordedLine(r: RecordedRevoke): string {
  const when = `${r.at.replace('T', ' ').replace(/\.\d+Z$/, 'Z')} (admin log ${r.id})`;
  const head = 'The newest admin-log row for this grant since the attempt (it may be another person\'s)';
  if (r.phase === 'applied') return `${head} records it as applied: the grant was taken back, ${when}.`;
  if (r.error) return `${head} records it as refused: ${r.error}. Nothing was revoked, ${when}.`;
  return `${head} records it as refused: no live grant of it was held, so nothing changed, ${when}.`;
}

/** Whether that row says the grant was taken back. */
const rowTookItBack = (r: RecordedRevoke): boolean => r.phase === 'applied';

/**
 * The control plane's own refusals, which are raised before anything is written (or, `unavailable`, for an app
 * that predates the route, where the host revokes nothing). They carry a problem code. A status the control
 * plane relayed from the app (a 409, a 429, a 503 after the app acted) is typed `about:blank` and has none: the
 * host leaves that intent open because the revoke may have landed, so it is never proof.
 */
const REFUSED_BEFORE_THE_WRITE: readonly string[] = ['unavailable', 'forbidden', 'unauthorized', 'not_found', 'validation_failed'];

/** A failure that proves nothing was changed: the control plane's own refusal, not a status relayed from the app. */
export const provesNothingChanged = (e: unknown): boolean =>
  e instanceof ControlPlaneError && e.problemCode !== undefined && REFUSED_BEFORE_THE_WRITE.includes(e.problemCode);

/** What reading one entity's holders came to: the list, or the refusal, never a refusal drawn as an empty list. */
export type HoldersRead =
  | { kind: 'ready'; entity: EntityRef; holders: Holder[]; truncated: boolean; cutByPlane: boolean; readAt: string }
  | { kind: 'error'; message: string };

export async function readHolders(
  api: { queryScope: Api['queryScope'] },
  scope: { tenantId: Scope['tenantId']; id: Scope['id'] },
  entity: EntityRef,
  clock: () => number = Date.now,
): Promise<HoldersRead> {
  try {
    const read = await api.queryScope(scope.tenantId, scope.id, { sql: holdersSql(entity) });
    return { kind: 'ready', entity, holders: holdersOf(read), truncated: read.truncated || read.rows.length >= HOLDERS_LIMIT, cutByPlane: read.truncated, readAt: new Date(clock()).toISOString() };
  } catch (e) {
    return { kind: 'error', message: e instanceof Error ? e.message : 'The grants could not be read.' };
  }
}

/** What the foot of the list says of its size: a cut the plane reported is definite, a page that merely reached the limit may be incomplete. */
export const holdersCutNotice = (read: { truncated: boolean; cutByPlane: boolean }): string =>
  !read.truncated ? '' : read.cutByPlane ? ` Cut at ${HOLDERS_LIMIT} rows.` : ` Shows ${HOLDERS_LIMIT} rows, the most one read takes: the list may be incomplete.`;

/** Runs one job at a time: a call made while one is running is dropped (a double click), not queued. */
export function singleFlight(): <T>(job: () => Promise<T>) => Promise<T | undefined> {
  let running = false;
  return async (job) => {
    if (running) return undefined;
    running = true;
    try {
      return await job();
    } finally {
      running = false;
    }
  };
}

/** What one revoke came to: the route's answer or failure, and the admin log's own row of it. */
export interface TakeBack {
  answer: { changed: boolean } | null;
  failure: unknown;
  recorded: RecordedRevoke | null;
}

/**
 * Take one grant back through the audited route, then read the admin log for the outcome row it wrote.
 * The log is read whatever the call answered: a call whose answer was lost may still have landed, and the
 * row is where that is seen. A log that cannot be read is `recorded: null`, never a guess.
 */
export async function takeBack(
  api: { revokeEntityGrant: Api['revokeEntityGrant']; adminLog: Api['adminLog'] },
  scope: { tenantId: Scope['tenantId']; id: Scope['id'] },
  request: { principalId: PrincipalId; permission: PermissionKey; entity: EntityRef },
  clock: () => number = Date.now,
): Promise<TakeBack> {
  // A second of slack: this clock and the log's are two machines'.
  const since = new Date(clock() - 1000).toISOString();
  let answer: { changed: boolean } | null = null;
  let failure: unknown = null;
  try {
    answer = await api.revokeEntityGrant(scope.tenantId, scope.id, request);
  } catch (e) {
    failure = e;
  }
  let recorded: RecordedRevoke | null = null;
  try {
    const log = await api.adminLog({ tenantId: scope.tenantId, scopeId: scope.id, action: ['revokeEntityGrant'], order: 'desc', limit: 10 });
    recorded = recordedRevoke(log.entries, request, since);
  } catch {
    recorded = null;
  }
  return { answer, failure, recorded };
}

/**
 * What a screen says of a revoke: whether it went through, and the sentence, with the log's row beside it. The
 * route's own answer is what this attempt came to; a row that says otherwise is another entry for the same grant,
 * and is said to be, never set beside the answer as if it were this attempt's. `listRead` is whether the list was
 * read again after the call.
 */
export function takeBackSays(t: TakeBack, listRead = true): { ok: boolean; unknown: boolean; line: string } {
  const disagrees = t.answer !== null && t.recorded !== null && t.answer.changed !== rowTookItBack(t.recorded);
  const row = t.recorded === null
    ? ' The admin log has no outcome row for it; read it before trying again.'
    : disagrees
      ? ' The newest admin-log row for this grant is a different entry (it may be another person\'s); the answer above is this attempt\'s own.'
      : ` ${recordedLine(t.recorded)}`;
  if (t.failure !== null) {
    const message = t.failure instanceof Error ? t.failure.message : String(t.failure);
    if (provesNothingChanged(t.failure)) return { ok: false, unknown: false, line: `Refused: ${message}${row}` };
    const evidence = listRead ? 'The list above was read just now and shows what is held.' : 'The current grants could not be checked: read the list again before trying again.';
    return { ok: false, unknown: true, line: `Not confirmed: ${message}. ${evidence}${row}` };
  }
  return t.answer?.changed
    ? { ok: true, unknown: false, line: `Taken back.${row}` }
    : { ok: false, unknown: false, line: `Nothing changed: no live grant of it was held.${row}` };
}

/** What the card shows of a take-back: the sentence, naming the grant it was about, and the record it was on. */
export interface TakeBackResult { ok: boolean; line: string; entity: EntityRef }

/** The sentence, with the grant named, so it never stands under a list without saying what it was about. */
export function namedResult(request: { principalId: string; permission: string; entity: EntityRef }, says: { ok: boolean; line: string }): TakeBackResult {
  return { ok: says.ok, entity: request.entity, line: `${request.permission} for ${request.principalId} on ${request.entity.entityType}:${request.entity.entityId}: ${says.line}` };
}

/**
 * The result is shown unless a list is loading or the list shown is another record's. A list that failed to read stays
 * a place for it: that is the case "the current grants could not be checked" is said for. A new look-up clears the
 * result when it starts, so it never lingers in the error state of a later one.
 */
export const visibleResult = (result: TakeBackResult | null, shown: { kind: string; entity?: EntityRef }): TakeBackResult | null => {
  if (!result || shown.kind === 'loading') return null;
  if (shown.kind === 'ready') return shown.entity?.entityType === result.entity.entityType && shown.entity.entityId === result.entity.entityId ? result : null;
  return result;
};
