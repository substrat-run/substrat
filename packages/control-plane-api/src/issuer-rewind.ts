import { AUDIT_ERROR_MAX, provesNothingChanged, type AdminAction, type AdminLogEntry, type IssuerPoint, type IssuerRewindAudit, type IssuerRewindEnded, type IssuerRewindEntry, type IssuerRewindKeep, type IssuerRewindOverview, type IssuerRewindSettled, type IssuerRewindTodo, type PlatformActorId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { directoryLakeWindowStart, ulid, type HostAdmin } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { boundAs, changeClients, type ScopeMark, type ScopeMarks } from './sign-in-record.js';
import type { VerticalClient } from './vertical-client.js';

/**
 * Staff take a hosted issuer back to an earlier point of its own data. What the issuer does, and
 * why it stays closed, is `demos/auth-server/src/rewind.ts`; the protocol is contracts'
 * `issuer-rewind.ts`. This is the order the control plane asks in, and its log rows:
 *
 *  1. "would it?" A refusal ends here, with no row.
 *  2. the point that undoes it, a call of its own, so that it is in the row before anything is lost;
 *  3. the `rewindIssuer` intent, then the rewind, then what became of it. An answer that is lost, or
 *     an issuer still restarting, leaves the intent open: {@link settleIssuerRewind} closes it;
 *  4. {@link endIssuerRewind}, which ends what came back and opens the issuer.
 *
 * Until 4, or a "not rewound", the scope is not unsuspended or unarchived, and it is moved to no other
 * version ({@link openIssuerRewind}, {@link openIssuerRewinds}). That is judged by these rows and not by
 * the issuer, since an older build of it knows of no rewind and would answer.
 *
 * What changes the issuer is asked while its scope is not being moved (`changeClients`). The intent is written under the
 * same mark as the rewind that follows it, and a move asks for open rewinds once it has its own, so neither misses the other.
 */
type RewindAdmin = Pick<HostAdmin, 'auditLog' | 'recordIssuerRewind' | 'listTenants' | ScopeMarks>;
interface Asked {
  admin: RewindAdmin;
  actor: PlatformActorId;
  tenantId: TenantId;
  scopeId: ScopeId;
}
export interface IssuerRewindDeps extends Asked {
  issuer: VerticalClient;
  /** The issuer's scope, as it was read to find `issuer`. */
  scope: Parameters<typeof boundAs>[1];
  /** The issuer where it runs once its scope is marked (`followBinding`). */
  issuerAt: (mark: ScopeMark | null) => Promise<VerticalClient>;
  /** `MOVE_WAIT_MS` unless given (`whileNotMoving`). */
  moveWaitMs?: number;
  /** Between two questions to an issuer that is restarting. */
  waitMs?: number;
  /** The days the directory keeps the admin log, where it prunes it to a window: the to-do list is whole from then on. */
  adminLogWindowDays?: number;
}

const DEFAULT_WAIT_MS = 1_000;
const SETTLE_TRIES = 5;
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, AUDIT_ERROR_MAX);
const at = ({ tenantId, scopeId }: Asked) => ({ tenantId, scopeId });

type RewindRow = Extract<IssuerRewindAudit, { change: 'rewind' }>;
type EndRow = Extract<IssuerRewindAudit, { change: 'end' }>;
type LogRow<T> = AdminLogEntry & { after: Omit<T, 'tenantId' | 'scopeId'> };

/** The scope's rewinds, newest first, and those the last end ended. */
async function rewindsOf({ admin, actor, tenantId, scopeId }: Asked): Promise<{ rewinds: IssuerRewindEntry[]; endedLast: string[] }> {
  return rewindsIn(await admin.auditLog(actor, { tenantId, scopeId, action: ['rewindIssuer', 'endIssuerRewind'], order: 'desc' }));
}

/** The same out of one scope's rows, newest first. */
function rewindsIn(rows: AdminLogEntry[]): { rewinds: IssuerRewindEntry[]; endedLast: string[] } {
  const ends = (rows.filter((r) => r.action === 'endIssuerRewind') as LogRow<EndRow>[]).filter((r) => r.after.phase === 'applied');
  const ended = new Set(ends.flatMap((r) => r.after.rewindIds ?? []));
  const moves = rows.filter((r) => r.action === 'rewindIssuer') as LogRow<RewindRow>[];
  const outcome = (id: string, phase: string) => moves.some((r) => r.after.operationId === id && r.after.phase === phase);
  const rewinds = moves.filter((r) => r.after.phase === 'intent').map(({ at: askedAt, after }): IssuerRewindEntry => ({
    rewindId: after.operationId,
    askedAt,
    point: after.point,
    undo: after.undo,
    note: after.note,
    status: ended.has(after.operationId) ? 'ended'
      : outcome(after.operationId, 'applied') ? 'rewound'
        : outcome(after.operationId, 'refused') ? 'not-rewound'
          : 'asked',
  }));
  return { rewinds, endedLast: ends[0]?.after.rewindIds ?? [] };
}

const isOpen = (r: IssuerRewindEntry): boolean => r.status === 'asked' || r.status === 'rewound';

/** Every scope's rewinds that are not ended or settled. Reads the log across every scope: for a promote of an auth server only. */
export async function openIssuerRewinds({ admin, actor }: Pick<Asked, 'admin' | 'actor'>): Promise<{ tenantId: TenantId; scopeId: ScopeId; rewindIds: string[] }[]> {
  const rows = await admin.auditLog(actor, { action: ['rewindIssuer', 'endIssuerRewind'], order: 'desc' });
  const scopes = new Map<string, { tenantId: TenantId; scopeId: ScopeId; rows: AdminLogEntry[] }>();
  for (const row of rows) {
    if (!row.tenantId || !row.scopeId) continue;
    const of = scopes.get(row.scopeId) ?? { tenantId: row.tenantId, scopeId: row.scopeId, rows: [] };
    of.rows.push(row);
    scopes.set(row.scopeId, of);
  }
  return [...scopes.values()]
    .map(({ tenantId, scopeId, rows: its }) => ({ tenantId, scopeId, rewindIds: rewindsIn(its).rewinds.filter(isOpen).map((r) => r.rewindId) }))
    .filter((s) => s.rewindIds.length > 0);
}

/** A promote's upload that did not start, since a rewind was asked for after the promote's own first look. */
export class IssuerRewindOpened extends Error {
  constructor(readonly rewindIds: string[]) {
    super(`an auth server of this app was taken back to an earlier point meanwhile (rewind ${rewindIds.join(', ')})`);
  }
}

/** Why the scope may not serve again yet, nor move to another version, or null. */
export async function openIssuerRewind(asked: Asked): Promise<string | null> {
  const open = (await rewindsOf(asked)).rewinds.find(isOpen);
  if (!open) return null;
  return open.status === 'asked'
    ? `this auth server was asked to go back to an earlier point, and what became of it is not known yet: staff settle rewind ${open.rewindId} first`
    : `this auth server was taken back to an earlier point: staff end everything that came back with it first (rewind ${open.rewindId})`;
}

export type RewindRun = { rewindId: string; undo: IssuerPoint; outcome: 'rewound' | 'not-rewound' | 'ended' | 'unknown' };

/**
 * Neither another rewind nor the end on an unknown state: an end clears passwords and accounts for good. It
 * locks nothing in, since an auth server that cannot settle could not end anything either.
 */
async function refuseUnsettled(deps: Asked): Promise<void> {
  const id = (await rewindsOf(deps)).rewinds.find((r) => r.status === 'asked')?.rewindId;
  if (id) {
    throw new ControlPlaneError(409, `what became of rewind ${id} is not known yet, so nothing was done: settle it first (POST issuer-rewind/${id}/settle), and ask again ` +
      'while it says "unknown". If the auth server never answers, promote a version that does, and name this rewind in the promote');
  }
}

export async function rewindIssuer(deps: IssuerRewindDeps, ask: { pointId: string; note: string }): Promise<RewindRun> {
  const { issuer, admin, actor } = deps;
  // One that went back may go back again before its end.
  await refuseUnsettled(deps);
  const point = await issuer.checkIssuerRewind({ ...at(deps), pointId: ask.pointId });
  const undo = await issuer.takeIssuerPoint({ ...at(deps), reason: 'undo' });
  const rewindId = ulid();
  const row = {
    change: 'rewind' as const, ...at(deps), operationId: rewindId, note: ask.note,
    point: { id: point.id, takenAt: point.takenAt }, undo: { id: undo.id, takenAt: undo.takenAt },
  };
  let intended = false;
  // Both points are those of the instance asked above, so one that moved since is not asked to go back to them.
  const sameInstance = async (mark: ScopeMark | null): Promise<VerticalClient> => {
    if (!boundAs(mark, deps.scope)) throw new ControlPlaneError(409, 'this auth server was moved meanwhile, and did not go back: ask again');
    return issuer;
  };
  try {
    await changeClients(deps, deps.tenantId, deps.scopeId, sameInstance, async (same) => {
      await admin.recordIssuerRewind(actor, { ...row, phase: 'intent' });
      intended = true;
      await same.startIssuerRewind({ ...at(deps), rewindId, pointId: point.id, undoId: undo.id });
    });
  } catch (error) {
    if (!intended) throw error;
    if (provesNothingChanged(error)) {
      await admin.recordIssuerRewind(actor, { ...row, phase: 'refused', error: messageOf(error) });
      throw error;
    }
    // It may be on its way back all the same: the issuer is asked, below.
  }
  const outcome = await settleIssuerRewind(deps, rewindId).catch((error: unknown) => {
    if (error instanceof ControlPlaneError) return 'unknown' as const;
    throw error;
  });
  return { rewindId, undo, outcome };
}

/**
 * Ask the issuer what became of a rewind, and close its row. `unknown` where it is still restarting:
 * nothing is written, and the same call repeated goes on. Throws the issuer's own refusal.
 */
export async function settleIssuerRewind(deps: IssuerRewindDeps, rewindId: string): Promise<RewindRun['outcome']> {
  const { admin, actor, waitMs = DEFAULT_WAIT_MS } = deps;
  const inLog = async () => (await rewindsOf(deps)).rewinds.find((r) => r.rewindId === rewindId);
  const entry = await inLog();
  if (!entry) throw new ControlPlaneError(404, `no rewind ${rewindId} was asked for here`);
  let answer: IssuerRewindSettled['outcome'] | undefined;
  for (let tries = 0; tries < SETTLE_TRIES && (answer === undefined || answer === 'restarting'); tries++) {
    if (tries > 0) await new Promise((r) => setTimeout(r, waitMs));
    try {
      answer = (await changeClients(deps, deps.tenantId, deps.scopeId, deps.issuerAt, (issuer) => issuer.settleIssuerRewind({ ...at(deps), rewindId }))).outcome;
    } catch (error) {
      // A restart may cut the question off. A refusal is an answer, and so is the last failure.
      if (provesNothingChanged(error) || tries === SETTLE_TRIES - 1) throw error;
    }
  }
  if (answer === undefined || answer === 'restarting') return 'unknown';
  // Read again: the issuer may take seconds to answer, and another settle may have closed the row meanwhile.
  if ((await inLog())?.status === 'asked') {
    const { point, undo, note } = entry;
    const row = { change: 'rewind' as const, ...at(deps), operationId: rewindId, point, undo, note };
    await admin.recordIssuerRewind(actor, answer === 'not-rewound'
      ? { ...row, phase: 'refused', error: 'the issuer did not go back, and nothing was changed' }
      : { ...row, phase: 'applied' });
  }
  return answer;
}

/** End everything the rewind brought back. Repeated after a lost answer, the issuer tells it again, and the row is written. */
export async function endIssuerRewind(deps: IssuerRewindDeps, keep?: IssuerRewindKeep): Promise<IssuerRewindEnded> {
  const { admin, actor } = deps;
  await refuseUnsettled(deps);
  const row = { change: 'end' as const, ...at(deps), operationId: ulid() };
  await admin.recordIssuerRewind(actor, { ...row, phase: 'intent' });
  let report: IssuerRewindEnded;
  try {
    report = await changeClients(deps, deps.tenantId, deps.scopeId, deps.issuerAt, (issuer) => issuer.endIssuerRewind({ ...at(deps), ...(keep ? { keep } : {}) }));
  } catch (error) {
    if (provesNothingChanged(error)) await admin.recordIssuerRewind(actor, { ...row, phase: 'refused', error: messageOf(error) });
    throw error;
  }
  // Counts, the rewinds' ids and the ids staff chose to keep: the log is kept for good.
  const { rewindIds, signInsEnded, mailCancelled, shutOutAgain, administratorsRemoved, clientsStopped, passwordsCleared, accountsRemoved, shutOutForAddress, kept } = report;
  await admin.recordIssuerRewind(actor, {
    ...row, phase: 'applied', rewindIds, signInsEnded, mailCancelled, shutOutAgain, kept,
    administratorsRemoved: administratorsRemoved.length, clientsStopped: clientsStopped.length,
    passwordsCleared: passwordsCleared.length, accountsRemoved, shutOutForAddress: shutOutForAddress.length,
  });
  return report;
}

/**
 * What the platform does that an issuer is told of, or that ends somebody's sign-in there: an app or a
 * team coming, stopping or going, a hostname, an erasure.
 */
const TOLD_TO_ISSUERS: AdminAction[] = [
  'provisionScope', 'suspendScope', 'unsuspendScope', 'archiveScope', 'unarchiveScope', 'reapScope', 'deleteSnapshot',
  'setTenantStatus', 'reapTenant', 'bindHostname', 'unbindHostname', 'shredSubject',
];
const CHECK = [
  'Rotate again every secret that was changed since. An app whose secret was rotated accepts the old one again, and the auth server uses the old secrets of its sign-in providers and its mail provider again.',
  'An undo after the end is a rewind like any other: whoever set a password or an address in between has it cleared, or is shut out, once more.',
  'Narrow again what was narrowed since: sign-up, the rules of each app, outside apps, delegations and members of places.',
  'Send the auth server its settings again. A client that was off or removed is turned off by the end; remove the ones that were removed.',
  'Look at the end’s answer. It names, by id, whose password was cleared (they set a new one by mail), who is shut out because their address is an older one (correct it, then let them in), and the administrators and clients that were there before and are not now.',
  'People who signed up since are gone from it, and so are new settings and withdrawn consents. A new sign-up is a new person in the apps.',
  'Apps installed since sign nobody in until they are registered again. Apps keep their own sessions until those end.',
];
const PAGE = 1_000;

async function todoOf({ admin, actor, tenantId, scopeId }: Asked, since: string): Promise<IssuerRewindTodo> {
  // The teams this one manages sign in at its issuers too.
  const teams = new Set<string>([tenantId, ...(await admin.listTenants(actor, { provisionedByTenant: tenantId })).map((t) => t.id)]);
  const done: IssuerRewindTodo['done'] = [];
  let cursor: string | undefined;
  do {
    const page = await admin.auditLog(actor, { action: TOLD_TO_ISSUERS, since, order: 'asc', limit: PAGE, ...(cursor ? { cursor } : {}) });
    for (const e of page) {
      if (e.tenantId && teams.has(e.tenantId) && e.scopeId !== scopeId) done.push({ at: e.at, action: e.action, tenantId: e.tenantId, scopeId: e.scopeId });
    }
    cursor = page.length === PAGE ? page.at(-1)!.id : undefined;
  } while (cursor);
  return { since, done, check: CHECK };
}

/** The issuer's points and state, the rewinds in the log, and what is still to do, worked out now. */
export async function issuerRewindOverview(deps: IssuerRewindDeps): Promise<IssuerRewindOverview> {
  const state = await deps.issuer.issuerRewindState(at(deps));
  const { rewinds, endedLast } = await rewindsOf(deps);
  const current = rewinds.filter((r) => r.status === 'asked' || r.status === 'rewound' || endedLast.includes(r.rewindId));
  const since = current.map((r) => r.point.takenAt).sort()[0];
  if (!since) return { ...state, rewinds, todo: null };
  const todo = await todoOf(deps, since);
  const wholeFrom = deps.adminLogWindowDays === undefined ? undefined : directoryLakeWindowStart('admin_log', Date.now(), deps.adminLogWindowDays);
  return { ...state, rewinds, todo: wholeFrom !== undefined && since < wholeFrom ? { ...todo, wholeFrom } : todo };
}
