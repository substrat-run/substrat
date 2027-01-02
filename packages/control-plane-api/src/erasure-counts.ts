import type { AdminLogEntry, PlatformActorId, Scope, Vertical } from '@substrat-run/contracts';
import type { DueOwedErasure, HostAdmin } from '@substrat-run/kernel';
import { sixAtOnce } from './other-scripts.js';
import { declaredStorageOf } from './uncarried-state.js';

/** One team's app: how many people's erasures landed in its scopes, and how many are still owed there. */
export interface ErasureCount {
  readonly tenantId: string;
  /** The app the scope is bound to now, or null for a scope the directory no longer lists. */
  readonly vertical: string | null;
  /** Erasures with a receipt and nothing owed at that scope now. Not the status' `done`, which asks more. */
  readonly landed: number;
  readonly owed: number;
}

/**
 * From when the counts hold: the later of the admin log's oldest row and the start of the window its prune keeps, since
 * a row older than the window may be gone while another beside it stays. A read that stopped at its cap reaches only to
 * the oldest receipt it read. Null for an empty log.
 */
export function erasuresCountedSince(read: { rows: readonly Pick<AdminLogEntry, 'at'>[]; complete: boolean }, oldest: string | undefined, windowStart: string | undefined): string | null {
  const reached = read.complete ? oldest : read.rows.at(-1)?.at;
  return [reached, windowStart].filter((at): at is string => at !== undefined).sort().at(-1) ?? null;
}

const keyOf = (...parts: readonly string[]) => JSON.stringify(parts);

/**
 * The erasures of people per team and app, counted from the receipts and the owed ledger and answered without
 * naming anybody: no subject id and no scope id leaves this function. A person is counted once per scope, however
 * often the erasure was asked, and as owed while the ledger holds them there. Where the ledger was not read in full
 * (`owedComplete`), nobody is counted as landed: each may be owed past what was read.
 */
export function erasureCountsOf(
  receipts: readonly AdminLogEntry[],
  owed: readonly Pick<DueOwedErasure, 'tenantId' | 'scopeId' | 'subjectId'>[],
  scopes: readonly Pick<Scope, 'tenantId' | 'id' | 'vertical'>[],
  owedComplete: boolean,
): ErasureCount[] {
  const appOf = new Map(scopes.map((s) => [keyOf(s.tenantId, s.id), s.vertical ?? null]));
  const people = new Map<string, { tenantId: string; scopeId: string; owed: boolean }>();
  for (const row of owedComplete ? receipts : []) {
    const subjectId = (row.after as { subjectId?: unknown } | null)?.subjectId;
    if (typeof subjectId !== 'string' || !row.tenantId || !row.scopeId) continue;
    people.set(keyOf(row.tenantId, row.scopeId, subjectId), { tenantId: row.tenantId, scopeId: row.scopeId, owed: false });
  }
  for (const o of owed) people.set(keyOf(o.tenantId, o.scopeId, o.subjectId), { tenantId: o.tenantId, scopeId: o.scopeId, owed: true });
  const counts = new Map<string, { tenantId: string; vertical: string | null; landed: number; owed: number }>();
  for (const p of people.values()) {
    const vertical = appOf.get(keyOf(p.tenantId, p.scopeId)) ?? null;
    const key = JSON.stringify([p.tenantId, vertical]);
    const count = counts.get(key) ?? { tenantId: p.tenantId, vertical, landed: 0, owed: 0 };
    count[p.owed ? 'owed' : 'landed'] += 1;
    counts.set(key, count);
  }
  return [...counts.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, count]) => count);
}

/** How many of an app's versions in use, now or before, have no record of the storage they declared. */
export interface StorageOnRecord {
  readonly versions: number;
  readonly notOnRecord: number;
  /** False when a read stopped at its cap, an install's version is not known, or an install may be of this app: there may be more of both. */
  readonly complete: boolean;
}

/**
 * {@link StorageOnRecord} of one app, over every version a channel has named, an install is bound to or a release into an
 * earlier major served. Each version's manifest is read, newest first, at most `most` of them.
 * An install of a team's app may be recorded under the app's name without the team, where it may be of another app. It is not
 * counted, and the answer is then not complete.
 */
export async function storageOnRecordOf(
  admin: HostAdmin,
  actor: PlatformActorId,
  app: Pick<Vertical, 'slug' | 'servingVersionId' | 'earlierMajors' | 'ownerTenant'>,
  promotes: { readonly rows: readonly AdminLogEntry[]; readonly complete: boolean },
  most: number,
): Promise<StorageOnRecord> {
  const used = new Set<string>();
  const add = (...ids: unknown[]) => { for (const id of ids) if (typeof id === 'string') used.add(id); };
  add(app.servingVersionId, ...(app.earlierMajors ?? []).map((major) => major.versionId));
  const installs = await admin.listScopes(actor, { vertical: app.slug });
  for (const scope of installs) add(scope.verticalVersionId);
  // An install that names no version runs the one the app serves, and with none served its version is not known.
  const unknown = !app.servingVersionId && installs.some((scope) => !scope.verticalVersionId);
  for (const move of await admin.listStoredChannelHistory(actor, app.slug)) add(move.versionId, move.fromVersionId);
  for (const row of promotes.rows) add((row.after as { versionId?: unknown } | null)?.versionId);
  const short = app.slug.split('/')[1];
  const unsure = short !== undefined
    && (await admin.listScopes(actor, { vertical: short, limit: 1, ...(app.ownerTenant ? { tenantId: app.ownerTenant } : {}) })).length > 0;
  const ids = [...used].sort().reverse().slice(0, most);
  let notOnRecord = 0;
  await sixAtOnce(ids, async (id) => {
    if (declaredStorageOf(await admin.versionManifest(actor, app.slug, id)).kind !== 'storage') notOnRecord += 1;
  });
  return { versions: ids.length, notOnRecord, complete: promotes.complete && !unknown && !unsure && ids.length === used.size };
}
