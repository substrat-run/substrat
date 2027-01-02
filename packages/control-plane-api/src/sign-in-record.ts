import { errorCodeOf, substratError, type PlatformActorId, type Scope, type ScopeId, type ScopeSignIn, type TenantId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { moveMarkOf, type HostAdmin } from '@substrat-run/kernel';
import { withScriptForm, type ScriptFormAdmin } from './script-form-hold.js';
import { AUDITED_CALL_DEADLINE_MS } from './vertical-client.js';

/**
 * K-67: the directory records, per scope, the sign-in an instance was delivered, and the router
 * verifies a person's token on a store call against it (`HostAdmin.recordScopeSignIn`).
 *
 * The record follows the delivery. Every path that delivers `substrat:auth` to an instance (the
 * configure route, a managed tenant's provision, a preview's login) records what it delivered,
 * after the delivery succeeded: the issuer and the app's own client, never the client's secret.
 * A delivery that names no sign-in the router could verify against (another mode, an issuer that
 * is not https, a value that does not parse) clears the record, so the router never verifies a
 * person against an issuer the instance no longer signs in at. A delivery without the key leaves
 * the record as it is.
 *
 * One delivery at a time per scope (`deliverSignIn`): a delivery of `substrat:auth` holds the scope
 * from before it is sent until its record, so the directory never records an older sign-in over a
 * newer one the instance applied after it. Another delivery is refused with a 409 meanwhile. A delivery that fails, or outlives its hold, leaves what the instance
 * holds unknown, and the next delivery records null: a person's store call is then refused until a
 * delivery records again, which is what the router does with no record at all.
 *
 * Nothing is backfilled by itself: an instance last delivered before recording existed is recorded at
 * its next delivery, or by a person's adopt pass (`sign-in-readiness.ts`), and until then a store call
 * naming a person is refused. A reap clears the record with the scope.
 */

/** The delivered-config key a vertical reads its sign-in from (`@substrat-run/vertical-auth`'s `AUTH_CONFIG_KEY`). */
const AUTH_CONFIG_KEY = 'substrat:auth';

/**
 * The sign-in `entries` deliver: the record, `null` to clear it, or `undefined` when they do not
 * deliver `substrat:auth` at all. The last entry for the key wins, as the instance applies them.
 */
export function deliveredSignIn(entries: readonly { key: string; value: string }[]): ScopeSignIn | null | undefined {
  const entry = [...entries].reverse().find((e) => e.key === AUTH_CONFIG_KEY);
  if (!entry) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(entry.value);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const { mode, issuer, clientId } = parsed as { mode?: unknown; issuer?: unknown; clientId?: unknown };
  if (mode !== 'oidc' || typeof issuer !== 'string' || typeof clientId !== 'string') return null;
  if (clientId.length === 0 || clientId.length > 512 || issuer.length > 2048 || !verifiableIssuer(issuer)) return null;
  return { issuer, clientId };
}

/** An issuer the router would ask: https, or http on loopback, with no credentials, query or fragment. */
function verifiableIssuer(issuer: string): boolean {
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    return false;
  }
  if (url.search || url.hash || url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export interface SignInRecordDeps {
  readonly admin: Pick<HostAdmin, 'recordScopeSignIn' | 'beginScopeSignIn' | 'abandonScopeSignIn'>;
  readonly actor: PlatformActorId;
}

/** The 409's detail while another delivery holds the scope. */
export const SIGN_IN_BUSY = 'a sign-in change for this scope is in progress, try again';

/** The 409's detail while the scope is being moved to another script. */
export const SCOPE_MOVING = 'this app is being moved, try again in a moment';

/** The same while an auth-server is being moved, for a change to a client registered there (`changeClients`). */
export const ISSUER_MOVING = 'the auth server this app signs in at is being moved, try again in a moment';

/** How long a delivery waits for a move of its scope to end before it is refused (`moveWaitMs` in `DeliveryDeps`). */
export const MOVE_WAIT_MS = 5_000;
const MOVE_WAIT_FIRST_STEP_MS = 100;
const MOVE_WAIT_LAST_STEP_MS = 1_000;

/** The two calls a mark takes, for a caller that names the parts of `HostAdmin` it uses. */
export type ScopeMarks = 'markScopeSettings' | 'releaseScopeSettings';

export interface MarkDeps {
  readonly admin: Pick<HostAdmin, ScopeMarks>;
  readonly actor: PlatformActorId;
  /** `MOVE_WAIT_MS` unless given. */
  readonly moveWaitMs?: number;
  /** The mark the caller already holds on this scope (null: its host gives none). No second one is taken. */
  readonly under?: ScopeMark | null;
}

export type DeliveryDeps = SignInRecordDeps & MarkDeps;

/** What the scope was bound to as its mark was given: where a delivery under it goes. */
export interface ScopeMark {
  readonly versionId: string | null;
  readonly servingRef: string | null;
  /** This process's clock: when every call under the mark must have been given up, well before the mark ends. */
  readonly until: number;
}

/**
 * How long calls may go on under one mark, counted from before it was asked for. A mark ends 90 s after the
 * directory gave it, by the directory's own clock; what is left over is for a call given up here that the instance
 * still carries out. No call under a mark starts that could go on past this: a settings delivery gets only the time
 * left (`deliverSettings`), and a change to an app's people is not started with less than its own deadline left
 * (`changePeople`). A removal that is sent again (`removeAtScope`) is the exception: it reads the open moves and the
 * route around each send itself.
 */
export const UNDER_MARK_MS = 70_000;

/** Ask for a mark until it is given (null: not now), waiting `waitMs` in all. `asked`: when the last one was asked for. */
async function askUntilGiven<T>(ask: () => Promise<T | null>, waitMs: number): Promise<{ given: T | null; asked: number; waited: number }> {
  let waited = 0;
  let step = MOVE_WAIT_FIRST_STEP_MS;
  for (;;) {
    const asked = Date.now();
    const given = await ask();
    if (given !== null || waited >= waitMs) return { given, asked, waited };
    const pause = Math.min(step, waitMs - waited);
    await new Promise((resolve) => setTimeout(resolve, pause));
    waited += pause;
    step = Math.min(step * 2, MOVE_WAIT_LAST_STEP_MS);
  }
}

/** The mark of a move (`markMove`). */
export interface MoveMark {
  /** Past this a bind the directory refused may have been refused for the mark alone, which had ended. */
  readonly until: number;
  /** Best effort, and safe whatever became of the bind: one still under way then finds no mark, and changes nothing. */
  readonly release: () => Promise<void>;
}

/**
 * Mark the scope as being moved (`HostAdmin.markScopeMove`), for a move's last look at what it copied and the bind
 * right after it, which says it is marked. The mark is named after the move, `moveId`. Deliveries under way are
 * waited for, `waitMs` in all; null when the scope could not be had in that time, and undefined from a host that
 * marks no moves. An ask that failed may have been given one, so that is ended before the failure is passed on.
 */
export async function markMove(
  deps: { readonly admin: Pick<HostAdmin, 'markScopeMove' | 'releaseScopeSettings'>; readonly actor: PlatformActorId },
  tenantId: TenantId,
  scopeId: ScopeId,
  moveId: string,
  waitMs: number,
): Promise<{ readonly mark: MoveMark | null | undefined; readonly waited: number }> {
  const { admin, actor } = deps;
  if (!admin.markScopeMove) return { mark: undefined, waited: 0 };
  const release = async (): Promise<void> => {
    await admin.releaseScopeSettings?.(actor, tenantId, scopeId, moveMarkOf(moveId)).catch(() => undefined);
  };
  const { given, asked, waited } = await askUntilGiven(async () => {
    const marked = await admin.markScopeMove!(actor, tenantId, scopeId, moveId);
    return 'mark' in marked ? marked.mark : null;
  }, waitMs).catch(async (e: unknown) => {
    await release();
    throw e;
  });
  return { mark: given === null ? null : { until: asked + UNDER_MARK_MS, release }, waited };
}

/**
 * Run `run` with the scope marked as being delivered to (`HostAdmin.markScopeSettings`): every delivery
 * the control plane makes to an instance, and every change to its people, so none is written into a script
 * the scope is leaving. Deliveries share the mark and never wait for each other. While the scope is being
 * moved this waits, `moveWaitMs` in all, and then refuses with a 409 (`SCOPE_MOVING`), having done nothing.
 *
 * `run` finds the instance (`followBinding`), and reads what the platform itself delivers, only now: both may
 * have changed while this waited. It is handed what the scope was bound to as the mark was given (null from a
 * host that moves no scope). A caller that is already under a mark passes that on (`under`) and takes no second
 * one, which could wait for a move that waits for the first.
 *
 * The mark is released once `run` is over, unless it failed without the instance's own answer: a call that timed
 * out may still be carried out there, so its mark is left to end by itself. `repeated` releases it then too: what the
 * call carries, a move sends again to the copy the scope then runs in. `moving` is the refusal's text.
 */
export async function whileNotMoving<T>(
  deps: MarkDeps,
  tenantId: TenantId,
  scopeId: ScopeId,
  run: (mark: ScopeMark | null) => Promise<T>,
  opts: { repeated?: boolean; moving?: string } = {},
): Promise<T> {
  const { admin, actor } = deps;
  if (deps.under !== undefined) return run(deps.under);
  if (!admin.markScopeSettings) return run(null);
  const { given: marked, asked } = await askUntilGiven(() => admin.markScopeSettings!(actor, tenantId, scopeId), deps.moveWaitMs ?? MOVE_WAIT_MS);
  // The class every caller already reads a refusal of the instance as: a 4xx, so nothing was written there.
  if (marked === null) throw new ControlPlaneError(409, opts.moving ?? SCOPE_MOVING);
  const { mark } = marked;
  // Best effort: a mark not released ends on its own.
  const release = () => admin.releaseScopeSettings?.(actor, tenantId, scopeId, mark).catch(() => undefined);
  let result: T;
  try {
    result = await run({ versionId: marked.versionId, servingRef: marked.servingRef, until: asked + UNDER_MARK_MS });
  } catch (e) {
    if (opts.repeated || answered(e)) await release();
    throw e;
  }
  await release();
  return result;
}

/** Whether a failure is somebody's answer, so nothing of the call is still under way. */
export function answered(e: unknown): boolean {
  if (e instanceof ControlPlaneError) return (e.status >= 400 && e.status < 500) || e.status === 501;
  return errorCodeOf(e) !== undefined;
}

/**
 * One change to the people of an app (`change`), at the instance `at` finds once the scope is marked: the one function
 * in front of a member's invite, role change and removal, a seat taken back, the owner's claim link and hand-over,
 * and a person's erasure. Each has a deadline of `AUDITED_CALL_DEADLINE_MS`, so when finding the instance took
 * so long that the call could go on past the mark, it is refused with a 409 and nothing is sent.
 */
export async function changePeople<C, T>(
  deps: MarkDeps,
  tenantId: TenantId,
  scopeId: ScopeId,
  at: (mark: ScopeMark | null) => Promise<C>,
  change: (instance: C) => Promise<T>,
  opts: { moving?: string } = {},
): Promise<T> {
  return whileNotMoving(deps, tenantId, scopeId, async (mark) => {
    const instance = await at(mark);
    if (mark && mark.until - Date.now() < AUDITED_CALL_DEADLINE_MS) {
      throw new ControlPlaneError(409, 'finding where this app runs took too long, and nothing was changed; try again');
    }
    return change(instance);
  }, opts);
}

/**
 * One change to the clients an auth-server holds, or to how far back its data is taken (`change`), at the instance
 * `at` finds once the AUTH-SERVER's scope is marked: the one function in front of every ensure, mint, pause and removal
 * of a client there. An app whose own secret the change replaces is marked first, and then its auth-server, so either
 * one being moved refuses the change before the old secret stops working. A removal refused here is still owed: its
 * callers repeat it.
 */
export function changeClients<C, T>(
  { admin, actor, moveWaitMs }: MarkDeps,
  tenantId: TenantId,
  issuerScopeId: ScopeId,
  at: (mark: ScopeMark | null) => Promise<C>,
  change: (issuer: C) => Promise<T>,
): Promise<T> {
  // Never under the app's own mark (`under`), which is another scope's.
  return changePeople({ admin, actor, ...(moveWaitMs === undefined ? {} : { moveWaitMs }) }, tenantId, issuerScopeId, at, change, { moving: ISSUER_MOVING });
}

/** Whether the scope, as a caller read it, was still bound to the same version and script when the mark was given. */
export function boundAs(mark: ScopeMark | null, scope: { verticalVersionId?: string | null; servingRef?: string | null }): boolean {
  return mark === null || (mark.versionId === scope.verticalVersionId && mark.servingRef === (scope.servingRef ?? null));
}

/**
 * The deployment a call under a mark goes to: `client`, found for `scope` as the caller read it, unless the scope
 * was bound to something else when the mark was given. Then the scope is read and its deployment found again.
 */
export function followBinding<C>(
  deps: { readonly admin: Pick<HostAdmin, 'getScopeRecord'>; readonly actor: PlatformActorId },
  scope: Pick<Scope, 'id' | 'tenantId' | 'verticalVersionId' | 'servingRef'>,
  client: C,
  resolve: (scope: Scope) => Promise<C | undefined>,
): (mark: ScopeMark | null) => Promise<C> {
  return async (mark) => {
    if (boundAs(mark, scope)) return client;
    const now = await deps.admin.getScopeRecord(deps.actor, scope.tenantId, scope.id);
    const moved = now && (await resolve(now));
    if (!moved) throw new ControlPlaneError(409, 'this app was moved meanwhile, and where it runs now could not be found; try again');
    return moved;
  };
}

/**
 * One provision or reconcile of an app (`seat`): the one function in front of `provisionInstance`, `reconcileInstance`
 * and `seatEnvironment`. `found` is the scope as the caller read it to find the instance and gather what it is sent. When
 * it was bound to something else as the mark was given, this is refused with a 409 and nothing is sent.
 *
 * A provision carries what the directory does not hold (its owner), so on an app in use it gets only the time left
 * under its mark, as a settings delivery does. A first one has as long as it needs, also past its mark: a move is held
 * back by it until the mark ends, and no longer. A reconcile is not cut short either, and frees the scope however it
 * ends: all it carries is the directory's, and a move reconciles the scope once more in the copy it then runs in
 * (`reconcileMovedScope`).
 */
export async function seatInstance<T>(
  deps: Omit<MarkDeps, 'admin'> & { readonly admin: MarkDeps['admin'] & ScriptFormAdmin },
  found: Pick<Scope, 'id' | 'tenantId' | 'status' | 'verticalVersionId' | 'servingRef'>,
  kind: 'provision' | 'reconcile',
  seat: (opts: { deadlineMs?: number }, mark: ScopeMark | null) => Promise<T>,
  /** The script the call goes to, for a scope whose row names none: a first provision of it goes to the app's. */
  calls?: string,
): Promise<T> {
  const seated = () => whileNotMoving(deps, found.tenantId, found.id, async (mark) => {
    if (!boundAs(mark, found)) throw new ControlPlaneError(409, 'this app was moved meanwhile, and nothing was sent to it; try again');
    const deadlineMs = mark && kind === 'provision' && found.status !== 'provisioning' ? mark.until - Date.now() : undefined;
    return seat(deadlineMs === undefined ? {} : { deadlineMs }, mark);
  }, { repeated: kind === 'reconcile' });
  // Track B, the end form: a scope begun while its script is being turned could begin in the class about to go.
  return kind === 'provision' ? withScriptForm(deps, found.servingRef ?? calls, 'a provision', false, seated) : seated();
}

/** How long one delivery may take before it is aborted: inside the directory's 60 s sign-in hold, and inside its mark. */
export const SIGN_IN_DELIVERY_DEADLINE_MS = 45_000;

/**
 * Deliver `entries` to the scope's instance: the one function in front of every `configureInstance` of the control
 * plane (`test/settings-delivery.test.ts` refuses one that goes past it). The delivery runs while the scope is not
 * being moved (`whileNotMoving`) and records the sign-in it carries (`deliverSignIn`).
 *
 * `deliver` is one attempt, given its deadline and the mark (`followBinding`). `deadlineMs` is asked as the call
 * starts, once its instance is found: what is left of the mark then, and a 503 with nothing sent when that is
 * nothing. A retry calls this again, so each attempt has a mark of its own. A delivery that changes nothing, which asks the instance what it enforces, takes
 * no mark: `removes` says that one without entries removes something.
 */
export async function deliverSettings(
  deps: DeliveryDeps,
  tenantId: TenantId,
  scopeId: ScopeId,
  entries: readonly { key: string; value: string }[],
  deliver: (deadlineMs: () => number, mark: ScopeMark | null) => Promise<unknown>,
  opts: { readonly versionId?: string | undefined; readonly removes?: boolean } = {},
): Promise<void> {
  if (entries.length === 0 && !opts.removes) {
    await deliver(() => SIGN_IN_DELIVERY_DEADLINE_MS, null);
    return;
  }
  await whileNotMoving(deps, tenantId, scopeId, (mark) =>
    deliverSignIn(deps, tenantId, scopeId, entries, () => deliver(() => {
      const left = mark ? mark.until - Date.now() : SIGN_IN_DELIVERY_DEADLINE_MS;
      if (left <= 0) throw new ControlPlaneError(503, 'preparing the delivery took too long, and nothing was delivered; try again');
      return Math.min(SIGN_IN_DELIVERY_DEADLINE_MS, left);
    }, mark), opts.versionId));
}

/**
 * Deliver `entries` to the scope's instance (`deliver`), then record the sign-in they delivered,
 * if they deliver `substrat:auth`, so a record is never kept past a delivery that replaced it. A host
 * that does not record sign-ins records nothing, and one with no hold records in the order deliveries
 * arrive. A failure to record is thrown: the delivery stands, and repeating it records again.
 *
 * The delivery and its record run under the scope's hold
 * (`HostAdmin.beginScopeSignIn`), so two deliveries cannot record out of the order the instance
 * applied them: while one holds the scope, another is refused with a 409 (`SIGN_IN_BUSY`) before it
 * delivers anything. A delivery that changes the record clears it as the hold is taken, and is
 * aborted after `SIGN_IN_DELIVERY_DEADLINE_MS` (`deliverSettings` hands it on). A delivery that fails abandons
 * its hold, and one whose hold lapsed or was taken over records null, since what the instance holds
 * is then not known; so does every delivery for ten minutes after a hold left unreleased.
 *
 * #4134: `versionId` names the version whose own deployment `deliver` reaches, for a delivery that goes
 * there rather than to whatever the scope serves (a preview's push). The directory judges it against
 * the version the scope is bound to as the hold is taken and again in the call that writes the record,
 * so a delivery into a version the scope no longer serves records nothing: two racing pushes cannot
 * leave the older one's client recorded while the newer one serves.
 */
export async function deliverSignIn(
  deps: SignInRecordDeps,
  tenantId: TenantId,
  scopeId: ScopeId,
  entries: readonly { key: string; value: string }[],
  deliver: () => Promise<unknown>,
  versionId?: string,
): Promise<void> {
  const { admin, actor } = deps;
  const signIn = deliveredSignIn(entries);
  if (signIn === undefined || !admin.recordScopeSignIn) {
    await deliver();
    return;
  }
  if (!admin.beginScopeSignIn) {
    await deliver();
    await admin.recordScopeSignIn(actor, tenantId, scopeId, signIn, undefined, versionId);
    return;
  }
  const hold = await admin.beginScopeSignIn(actor, tenantId, scopeId, signIn, versionId);
  if (hold === null) throw substratError('conflict', SIGN_IN_BUSY);
  try {
    await deliver();
  } catch (e) {
    // Best effort: a hold not abandoned lapses on its own, and the next delivery records null.
    await admin.abandonScopeSignIn?.(actor, tenantId, scopeId, hold).catch(() => undefined);
    throw e;
  }
  await admin.recordScopeSignIn(actor, tenantId, scopeId, signIn, hold, versionId);
}
