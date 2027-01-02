/**
 * Track B, the end form (scope-facets.md §7): once every scope on a script is in a facet, the platform binds
 * `SCOPE` to the supervisor class there, by uploading the version the script already runs again. No team
 * pushes for it, the object form's class stays in the script, and nothing is deleted.
 *
 * What this module exists to exclude: binding it while ONE scope is still in the object form. That scope would
 * be looked for in the other class, found nowhere and provisioned afresh at its next reconcile, empty and with
 * no error. So every scope the directory places on the script, and every copy it still keeps there, has to
 * answer `supervised` with nothing under way, right before the upload; one that cannot be read refuses it too. So
 * does a scope no record places there whose rows are there all the same ({@link unlistedOn}).
 * There is no override.
 *
 * The state is per script (`HostAdmin.scriptScopeForm`): `turning` and `returning` are written before their
 * upload, so a run cut short is on record as unfinished, refuses every other upload to the script, and is
 * continued by asking again.
 */
import { SCOPE_END_FORM_MARK, SCOPE_SUPERVISED_BINDING, SUPERVISED_SCOPE_CLASS, type PlatformActorId, type ScopeId, type ScriptScopeForm, type ScriptScopeFormStep, type SwitchHolds, type TenantId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { SIGN_IN_RECORDS_MOVE_ID, ulid, ulidTime, type HostAdmin, type ScriptHoldScope } from '@substrat-run/kernel';
import { appsNamed, type AppSelection } from './app-selection.js';
import { endFormBindings, type VerticalBundle } from './deploy.js';
import { ownScripts } from './platform-entry.js';
import { MOVES_RECORDED_SINCE } from './moved-from-scripts.js';
import { askedOnce } from './other-scripts.js';
import type { ClientScope } from './platform-wire.js';
import { SCOPE_STORAGE_BINDING, listAllScopeScriptCopies, routeOfScope } from './scope-copy-cleanup.js';
import { SPINE_PAYLOAD_TABLES, storeHoldsData } from './scope-held.js';
import { otherScriptNamesOf, ROUTE_ACTIONS } from './scope-scripts.js';
import { SCRIPT_FORM_HOLD_MS, scopeFormRefusal as refusal, scriptFormHoldKey } from './script-form-hold.js';
import type { ReadScriptBindingsFn } from './uncarried-state.js';
import { isRouteMiss, type VerticalClient } from './vertical-client.js';

export const SCOPE_END_FORM_SETTING = 'SCOPE_END_FORM_APPS';
/** The apps whose scripts staff may turn: `all`, or exact registry app IDs, comma-separated. Unset selects none. */
export function scopeEndFormApps(setting: unknown): AppSelection {
  return appsNamed(setting);
}

/** The most rows one read of a script's scopes and copies takes; more is refused, never judged in part. */
export const END_FORM_ROWS_MAX = 1000;
const ASKED_AT_ONCE = 10;
const NAMED_MAX = 5;
/**
 * After an upload an isolate of the one before may answer for a while, so the script is asked until it has said
 * the new class this many times on end, and no more than {@link SETTLE_ASKS_MAX} times.
 */
const SETTLE_ASKS = 3;
const SETTLE_ASKS_MAX = 20;
export const SCOPE_FORM_SETTLE_MS = 1_000;

/** `work` over `items`, `atOnce` at a time, answers in order. */
async function mapConcurrent<T, R>(items: readonly T[], atOnce: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]!);
    }
  }));
  return out;
}

export type FormNow = 'object' | 'supervised';

export interface EndFormDeps {
  readonly admin: HostAdmin;
  readonly actor: PlatformActorId;
  /** The client of one script, its calls made for `on`. */
  readonly clientFor: (ref: string, on: ClientScope | null) => Promise<VerticalClient | undefined>;
  /** What the script binds now, as the runtime says it. Without it the script itself is asked. */
  readonly readBindings?: ReadScriptBindingsFn;
}

/** The form the script runs now, from the runtime where it can be read: an app that does not answer still has bindings. Throws when unread. */
export async function formNowOf({ readBindings, clientFor }: EndFormDeps, ref: string): Promise<FormNow> {
  if (!readBindings) {
    const client = await clientFor(ref, null);
    if (!client) throw new ControlPlaneError(501, `nothing reaches the script '${ref}'`);
    return (await client.switchHolds()).class;
  }
  const scope = (await readBindings(ref)).find((b) => (b as { name?: unknown }).name === SCOPE_STORAGE_BINDING) as { class_name?: unknown } | undefined;
  if (typeof scope?.class_name !== 'string') throw new Error(`what '${ref}' binds as SCOPE could not be read`);
  return scope.class_name === SUPERVISED_SCOPE_CLASS ? 'supervised' : 'object';
}

interface At { tenantId: TenantId; scopeId: ScopeId }

interface Standing extends At {
  copy: boolean;
  /** When each move that names this scope and this script began, off the copy ledger. */
  moves: readonly number[];
}

/** When a move began, by its id; one whose id does not say counts as after everything. */
const movedAt = (moveId: string): number => {
  try {
    return ulidTime(moveId);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
};

/**
 * The scopes that name the app `<team>/<name>` as `<name>` alone (`registeredSlugOf`): that team's own, where no app is
 * registered under the bare name. A read of a team that fails is thrown, since its scopes may be among them.
 */
async function namedBare(admin: HostAdmin, actor: PlatformActorId, slug: string, ref: string): Promise<ScriptHoldScope[]> {
  const cut = slug.indexOf('/');
  const name = slug.slice(cut + 1);
  if (cut < 0 || (await admin.listVerticals(actor)).some((v) => v.slug === name)) return [];
  const named = (await admin.scriptHolds(actor, { refs: [ref], vertical: name, limit: END_FORM_ROWS_MAX })).scopes.filter((s) => s.vertical === name);
  const teams = [...new Set(named.map((s) => s.tenantId))];
  const own = new Set((await mapConcurrent(teams, ASKED_AT_ONCE, async (id) => ((await admin.getTenant(actor, id))?.slug === slug.slice(0, cut) ? [id] : []))).flat());
  return named.filter((s) => own.has(s.tenantId));
}

/**
 * Every scope this script may hold, asked of the directory by the script's name and never by the app's own
 * list alone: scopes served from it in any status but reaped (archived ones, previews and children included),
 * and each scope whose copy is still kept there, wherever that scope is served now. A scope on no script runs
 * on its version's own, as its requests find it (`scopeDeployment`). One of the team's may name the app without the
 * team's prefix (#417), and is one of the app's all the same ({@link namedBare}). `unplaced` are the app's scopes that
 * neither says, which may be anywhere, and `elsewhere` those it places on another script.
 */
interface Found { asked: Standing[]; unplaced: ScopeId[]; elsewhere: (At & { on: string })[] }
async function standingsOn({ admin, actor }: EndFormDeps, slug: string, ref: string): Promise<Found> {
  const held = await admin.scriptHolds(actor, { refs: [ref], vertical: slug, limit: END_FORM_ROWS_MAX });
  const asked = new Map<ScopeId, Standing>();
  // A kept sign-in record is no scope's store.
  const entries = held.copies.filter((c) => c.scriptRef === ref && c.moveId !== SIGN_IN_RECORDS_MOVE_ID);
  const movesOf = (id: ScopeId) => entries.filter((c) => c.scopeId === id).map((c) => movedAt(c.moveId));
  const add = (at: { tenantId: TenantId; scopeId: ScopeId }, copy: boolean) => asked.set(at.scopeId, { tenantId: at.tenantId, scopeId: at.scopeId, copy, moves: movesOf(at.scopeId) });
  // `done` was wiped. Every other copy is counted, a stranded one too: its rows are still there.
  for (const c of entries) if (c.state !== 'done') add(c, true);
  const bare = await namedBare(admin, actor, slug, ref);
  const alive = [...new Map([...held.scopes, ...bare].map((s) => [s.id, s])).values()].filter((s) => s.status !== 'reaped');
  const ofApp = new Set(bare.map((s) => s.id));
  const versions = new Map<string, ReturnType<HostAdmin['getVersion']>>();
  const versionOf = (id: string, vertical: string) => versions.get(id) ?? versions.set(id, admin.getVersion(actor, id, vertical)).get(id)!;
  const unplaced: ScopeId[] = [];
  const elsewhere: Found['elsewhere'] = [];
  await mapConcurrent(alive.filter((s) => s.vertical === slug || s.servingRef === ref || ofApp.has(s.id)), ASKED_AT_ONCE, async (s: ScriptHoldScope) => {
    const on = s.servingRef ?? (await routeOfScope({ admin, actor }, (await admin.getScopeRecord(actor, s.tenantId, s.id)) ?? {}, versionOf));
    if (on === ref) add({ tenantId: s.tenantId, scopeId: s.id }, false);
    else if (on === null) unplaced.push(s.id);
    else elsewhere.push({ tenantId: s.tenantId, scopeId: s.id, on });
  });
  return { asked: [...asked.values()], unplaced, elsewhere: elsewhere.filter((s) => !asked.has(s.scopeId)) };
}

type Answer = 'supervised' | 'object' | 'moving' | 'kept' | Unknown;
/** Unknown, which refuses as a real copy does: the script failed to answer, or runs a release from before the question. */
type Unknown = 'unread' | 'predates';
const unknownBy = (e: unknown): Unknown => (e instanceof ControlPlaneError && (e.status === 501 || isRouteMiss(e)) ? 'predates' : 'unread');

/** Admin log rows read at a time. */
const LOG_PAGE = 1000;

/**
 * The living scopes that may have rows on the script with nothing on record to say so: a move from before moves were
 * recorded left none. Of the app's own, those an erasure would ask it for (`otherScriptNamesOf`). Of the ones another app
 * has by now, those the admin log of that time shows on the script, or under the app. Throws where either is not read
 * whole.
 */
async function unlistedOn({ admin, actor }: EndFormDeps, slug: string, ref: string, { asked, unplaced, elsewhere }: Found): Promise<At[]> {
  const once = askedOnce(admin);
  const may = new Map<ScopeId, At>();
  await mapConcurrent(elsewhere, ASKED_AT_ONCE, async ({ tenantId, scopeId, on }) => {
    const scope = await admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return;
    const { refs } = await otherScriptNamesOf({ admin: once, actor }, scope, { route: on, copies: await listAllScopeScriptCopies(admin, actor, tenantId, scopeId) });
    if (refs.has(ref)) may.set(scopeId, { tenantId, scopeId });
  });
  const counted = new Set<ScopeId>([...asked.map((s) => s.scopeId), ...unplaced]);
  const own = new Set(elsewhere.map((s) => s.scopeId));
  const logged = new Map<ScopeId, At>();
  for (let cursor: string | undefined, more = true; more;) {
    const rows = await admin.auditLog(actor, { action: ROUTE_ACTIONS, until: MOVES_RECORDED_SINCE, limit: LOG_PAGE, ...(cursor ? { cursor } : {}) });
    for (const { tenantId, scopeId, vertical, before, after } of rows) {
      if (!tenantId || !scopeId || counted.has(scopeId) || may.has(scopeId)) continue;
      const [was, is] = [before, after] as ({ servingRef?: string; vertical?: string } | null)[];
      if (was?.servingRef === ref || is?.servingRef === ref || (!own.has(scopeId) && (vertical === slug || is?.vertical === slug))) logged.set(scopeId, { tenantId, scopeId });
    }
    cursor = rows.at(-1)?.id;
    more = rows.length === LOG_PAGE;
  }
  await mapConcurrent([...logged.values()], ASKED_AT_ONCE, async (at) => {
    const scope = await admin.getScopeRecord(actor, at.tenantId, at.scopeId);
    if (scope && scope.status !== 'reaped') may.set(at.scopeId, at);
  });
  return [...may.values()];
}

/** What keeps a scope of {@link unlistedOn} from being passed over, or null: in the object form, not one row of it may be there. */
async function unlistedStanding(deps: EndFormDeps, ref: string, at: At): Promise<'rows' | Unknown | null> {
  const standing = await standingOf(deps, ref, { ...at, copy: false, moves: [] }, true);
  if (standing === 'supervised') return null;
  if (standing !== 'object') return standing === 'unread' || standing === 'predates' ? standing : 'rows';
  try {
    const client = await deps.clientFor(ref, { tenantId: at.tenantId, id: at.scopeId });
    return client ? ((await storeHoldsData(client, at.scopeId, (ask) => ask(), SPINE_PAYLOAD_TABLES)) ? 'rows' : null) : 'unread';
  } catch (e) {
    return unknownBy(e);
  }
}

/** Where one scope stands on the script. Anything that is not a finished move with nothing under way is not `supervised`. */
export async function standingOf(deps: EndFormDeps, ref: string, at: Standing, marks: boolean): Promise<Answer> {
  try {
    const client = await deps.clientFor(ref, { tenantId: at.tenantId, id: at.scopeId });
    if (!client) return 'unread';
    const state = await client.facetMoveState(at.scopeId);
    if (state.registration || state.progress || state.routeBack || state.rollback?.registration) return 'moving';
    if (state.class === 'supervised' && marks && state.keptCopy !== null) return state.keptCopy === undefined ? 'predates' : 'kept';
    if (state.class === 'supervised') return state.rollback === undefined ? 'predates' : 'supervised';
    return 'object';
  } catch (e) {
    return unknownBy(e);
  }
}

const named = (ids: readonly string[]) => `${ids.slice(0, NAMED_MAX).join(', ')}${ids.length > NAMED_MAX ? ` and ${ids.length - NAMED_MAX} more` : ''}`;

export interface EndFormJudgement {
  /** In words, each naming what a person has to settle. None: the binding may change. */
  readonly refusals: readonly string[];
  readonly scopes: readonly (Readonly<Standing> & { readonly standing: Answer })[];
}

/**
 * Judge whether what the script binds as `SCOPE` may change now, from the form `now`. The same question both
 * ways: a scope the supervisor does not serve is lost to the end form, and one it does not answer for cannot
 * be proven to come back.
 */
export async function judgeEndForm(
  deps: EndFormDeps, slug: string, ref: string, now: FormNow,
  /** Whether an unserved copy in a scope's old object refuses too: nothing reaches one once the class is unbound. Judged
   *  before a turn alone, since the supervisor class knows of no such mark. */
  marks = now === 'object',
  /** Scopes that may answer from the object form ({@link emptyOnes}). */
  empty: ReadonlySet<ScopeId> = new Set(),
): Promise<EndFormJudgement> {
  const refusals: string[] = [];
  let found: Awaited<ReturnType<typeof standingsOn>>;
  try {
    found = await standingsOn(deps, slug, ref);
  } catch (e) {
    return { refusals: [`the scopes on it could not all be listed (${e instanceof Error ? e.message : String(e)})`], scopes: [] };
  }
  const scopes = await mapConcurrent(found.asked, ASKED_AT_ONCE, async (at) => ({ ...at, standing: await standingOf(deps, ref, at, marks) }));
  const these = (standing: Answer) => scopes.filter((s) => s.standing === standing && !(standing === 'object' && empty.has(s.scopeId))).map((s) => (s.copy ? `${s.scopeId} (a copy kept there)` : s.scopeId));
  for (const [standing, words] of [
    ['object', 'not in a facet, or not held there at all'],
    ['moving', 'on their way into a facet or out of one'],
    ['kept', 'in a facet with a copy a rollback left in the object form, which an erasure could not reach once it is unbound'],
    ['unread', 'not read: the script did not say where they stand'],
    ['predates', 'not read: the release the script runs predates the question, so a newer one has to be served there first'],
  ] as const) {
    const ids = these(standing);
    if (ids.length > 0) refusals.push(`${ids.length} of ${scopes.length} scopes are ${words}: ${named(ids)}`);
  }
  if (found.unplaced.length > 0) refusals.push(`${found.unplaced.length} scopes of the app are on no script, and no version names one, so nobody can say where their data is: ${named(found.unplaced)}`);
  if (marks) {
    try {
      const unlisted = await mapConcurrent(await unlistedOn(deps, slug, ref, found), ASKED_AT_ONCE, async (at) => ({ id: at.scopeId, is: await unlistedStanding(deps, ref, at) }));
      for (const [is, words] of [
        ['rows', 'have rows on it that no record names, which an erasure could not reach once the object form is unbound'],
        ['unread', 'may have rows on it that no record names, and it did not say'],
        ['predates', 'may have rows on it that no record names, and the release it runs predates the question, so a newer one has to be served there first'],
      ] as const) {
        const ids = unlisted.filter((s) => s.is === is).map((s) => s.id);
        if (ids.length > 0) refusals.push(`${ids.length} scopes served elsewhere ${words}: ${named(ids)}`);
      }
    } catch (e) {
      refusals.push(`which scopes served elsewhere may have rows on it could not be told (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  // The holds live in an object of the class `SCOPE` names, and would not follow the change.
  let holds: SwitchHolds | null = null;
  try {
    holds = (await (await deps.clientFor(ref, null))?.switchHolds()) ?? null;
  } catch {
    // Unread: refused below. A release from before the read answers 501, and could not start in the end form either.
  }
  if (!holds) refusals.push('whether a rewind hold stands on it could not be read: its release predates the read, or did not answer');
  else if (holds.class !== now) refusals.push(`its rewind holds were answered by the ${holds.class} class, where the ${now} class was expected`);
  else if (holds.holds.length > 0) {
    refusals.push(`${holds.holds.length} rewind holds stand, each ended only by switching what it holds on again: ${named(holds.holds.map((h) => `${h.moduleId} on ${h.scopeId}`))}`);
  }
  return { refusals, scopes };
}

/** {@link judgeEndForm}'s refusal as a throw. */
export async function requireEndForm(deps: EndFormDeps, slug: string, ref: string, now: FormNow, empty?: ReadonlySet<ScopeId>): Promise<EndFormJudgement> {
  const judged = await judgeEndForm(deps, slug, ref, now, undefined, empty);
  if (judged.refusals.length > 0) throw refusal(`what '${ref}' binds as SCOPE was not changed: ${judged.refusals.join('; ')}. Nothing was uploaded`);
  return judged;
}

/** The bundle as a turned script takes it, or a refusal in words. The one place bindings become the end form's. */
export function endFormBundle(bundle: VerticalBundle, ref: string): VerticalBundle {
  const bindings = endFormBindings(bundle.bindings);
  const why = !bindings
    ? `it does not run both scope classes (SCOPE and ${SCOPE_SUPERVISED_BINDING})`
    : bundle.supplyScopeFacet !== true
      ? 'it ships no facet for its scopes'
      : // What the way back needs is in the mark too: asked while nothing is lost by a refusal.
        ![...ownScripts(bundle)].some((t) => t.includes(SCOPE_END_FORM_MARK))
        ? 'its host does not take its scope classes from `supervisedScopesFrom(env)`, or its @substrat-run/adapter-cloudflare ' +
          'predates the end form. Update it, run `substrat entry` if the entry is generated, and push again'
        : null;
  if (why !== null) throw refusal(`every scope on '${ref}' is in a facet and SCOPE binds ${SUPERVISED_SCOPE_CLASS} there, and this version cannot run so: ${why}. Nothing was uploaded`);
  return { ...bundle, bindings: bindings!, supervisorAsScope: true };
}

/** What a caller of the upload function that changes the form hands it. */
export interface ScopeFormChange {
  readonly to: FormNow;
  /** Runs after everything else, right before the upload: the judgement again, and the hold renewed. */
  readonly rightBefore: () => Promise<void>;
}

/**
 * For the one upload function: the bundle as this script takes it, and what to run right before the upload.
 * Every upload path goes through it, so none can undo a turn or leave it half done.
 */
export async function bundleForScript(
  deps: EndFormDeps, slug: string, ref: string, bundle: VerticalBundle, change?: ScopeFormChange,
): Promise<{ bundle: VerticalBundle; rightBefore: () => Promise<void> }> {
  const read = async () => (await deps.admin.scriptScopeForm?.(deps.actor, ref)) ?? null;
  const form = await read();
  const expected: ScriptScopeForm['state'] | null = change ? (change.to === 'supervised' ? 'turning' : 'returning') : form?.state === 'supervised' ? 'supervised' : null;
  const same = (f: ScriptScopeForm | null) => {
    if ((f?.state ?? null) !== expected) {
      throw refusal(f && f.state !== 'supervised'
        ? `what '${ref}' binds as SCOPE is being changed (${f.state}), and that has not finished: staff ask for it again, or take it back. Nothing was uploaded`
        : `what '${ref}' binds as SCOPE changed meanwhile; try again. Nothing was uploaded`);
    }
  };
  same(form);
  const asSupervisor = change ? change.to === 'supervised' : form !== null;
  return {
    bundle: asSupervisor ? endFormBundle(bundle, ref) : bundle,
    rightBefore: async () => {
      same(await read());
      if (change) return change.rightBefore();
      // A script that runs the end form already loses nothing to an upload of it. One that does not, whatever
      // the record says (a control plane from before the record uploaded to it), is judged as a first turn is.
      if (asSupervisor && (await formNowOf(deps, ref)) !== 'supervised') await requireEndForm(deps, slug, ref, 'object');
    },
  };
}

export interface ChangeFormDeps extends EndFormDeps {
  /** Upload the version the script runs to it again, through the one upload function, with this change. */
  readonly upload: (change: ScopeFormChange) => Promise<void>;
  /** Throws where that version could not run turned. Asked before anything is on record: the upload judges it too, but after. */
  readonly requireRuns: () => Promise<void>;
  /**
   * Reconcile one scope on the deployment that serves it, and say how: `provisioned` by its owner's call,
   * `seated` without one (an app that keeps no owner of record, a named environment's scope), or `none`, for a
   * plain preview or fork, which nothing reconciles. With `existing` it is sent the word that the scope exists,
   * which a provision refuses where nothing is held, and never begins one.
   */
  readonly reconcile: (at: { tenantId: TenantId; scopeId: ScopeId }, existing: boolean) => Promise<'provisioned' | 'seated' | 'none'>;
  /** How many scopes the asker was told of: on the way back, those down between the upload and their reconcile; on a turn that gives one up, {@link emptyOnes}. */
  readonly born?: number;
  /** Told of the scopes whose objects a second turn left behind, once it is done (`ScriptScopeForm.left`). */
  readonly leftBehind?: (scopes: readonly ScopeId[]) => void;
  /** {@link SCOPE_FORM_SETTLE_MS}, unless a test says less. */
  readonly settleMs?: number;
  readonly now?: () => Date;
}

export interface ChangeFormAnswer {
  /** The form in force once it is done; `unfinished` where the record stays, and asking again continues it. */
  readonly outcome: 'supervised' | 'object' | 'unfinished';
  readonly scopes: number;
  readonly left: readonly string[];
}

/** One run of a change, as the script's only holder. */
export async function asHolder<T>({ admin, actor }: EndFormDeps, ref: string, work: (renew: () => Promise<void>) => Promise<T>): Promise<T> {
  const hold = { driver: scriptFormHoldKey(ref), holder: ulid(), mode: 'exclusive' as const, ttlMs: SCRIPT_FORM_HOLD_MS };
  if (!(await admin.holdStoreDriver(actor, hold))) {
    throw refusal(`'${ref}' is held: a move, a rollback, a restore, a rewind or an upload on it is under way. Ask again once it ends; a hold left by one that stopped lapses within 15 minutes. Nothing was changed`);
  }
  try {
    return await work(async () => {
      if (!(await admin.holdStoreDriver(actor, { ...hold, renew: true }))) throw refusal(`the hold on '${ref}' lapsed before the next step, which was not done; ask again`);
    });
  } finally {
    await admin.releaseStoreDriverHold(actor, hold).catch(() => undefined);
  }
}

/**
 * The writes of one holder, each resting on the record as it was read or last written here. A hold can lapse under a
 * call that stalls, and another holder may have brought `state` back to what this one read, over other scopes in
 * `left`: so each write is named, and any write since refuses the next one.
 */
export function formWriter({ admin, actor }: EndFormDeps, slug: string, ref: string, read: ScriptScopeForm | null) {
  let expected = read?.state ?? null;
  let expectedWritten = read?.written ?? null;
  return async (next: ScriptScopeForm | null, cleared?: ScriptScopeFormStep['cleared']): Promise<void> => {
    const written = ulid();
    await admin.setScriptScopeForm!(actor, { deploymentRef: ref, verticalSlug: slug, expected, expectedWritten, next: next && { ...next, written }, ...(cleared ? { cleared } : {}) });
    expected = next?.state ?? null;
    expectedWritten = next && written;
  };
}

/** Whether the script has come to answer as `form`, asked again until it says so {@link SETTLE_ASKS} times on end. */
async function settlesAs({ clientFor, settleMs = SCOPE_FORM_SETTLE_MS }: ChangeFormDeps, ref: string, form: FormNow): Promise<boolean> {
  for (let asked = 0, onEnd = 0; asked < SETTLE_ASKS_MAX; asked++) {
    if (asked > 0) await new Promise((resolve) => setTimeout(resolve, settleMs));
    const said = await clientFor(ref, null).then((c) => c?.switchHolds()).then((h) => h?.class, () => undefined);
    onEnd = said === form ? onEnd + 1 : 0;
    if (onEnd === SETTLE_ASKS) return true;
  }
  return false;
}
const notSettled = (form: FormNow) => `the script does not answer as the ${form} form yet; ask again`;

/** The scopes a judgement found that do not answer from a facet, each with where it stands. */
const leftOf = (judged: EndFormJudgement) => judged.scopes.filter((s) => s.standing !== 'supervised').map((s) => `${s.scopeId} (${s.standing})`);

/**
 * The scopes a way back cannot go on with, after its upload: begun or arrived since the turn, and answering from the
 * object form, where the release began them again or has not been told of them. Their rows stand in the facets: each
 * scope answered from its facet right before that upload, and none begins while the state stands. So the script may
 * be turned again over them, by name: what one took in the object form meanwhile stays behind there.
 */
async function emptyOnes(deps: ChangeFormDeps, slug: string, ref: string, form: ScriptScopeForm): Promise<ReadonlySet<ScopeId>> {
  const { scopes } = await judgeEndForm(deps, slug, ref, 'object');
  const empty = (await bornSince(deps, scopes.filter((s) => s.standing === 'object' && !s.copy), form)).map((s) => s.scopeId);
  if (empty.length === 0) throw refusal(`'${ref}' is on its way back to both forms, and that has not finished: ask for that again first. Nothing was changed`);
  if (deps.born !== empty.length) {
    throw refusal(`'${ref}' is on its way back to both forms, and ${empty.length} scopes that began or arrived after it was turned do not answer from their facets there: ${named(empty)}. To turn it again, which serves them from their facets, ask with \`born: ${empty.length}\`; what they took since the upload back is left behind. Nothing was changed`);
  }
  return new Set(empty);
}

/**
 * Turn a script: `SCOPE` names the supervisor class from here on. Asked while a way back has uploaded nothing yet, it
 * stays there; after that upload, it is turned again only over what that way back cannot go on with ({@link emptyOnes}).
 *
 * Not before every control plane that reaches the directory runs this code, and not after one was rolled back below it: a
 * write of an older one has no name, so a later write cannot tell it from the one it read ({@link formWriter}).
 */
export async function turnScript(deps: ChangeFormDeps, slug: string, ref: string): Promise<ChangeFormAnswer> {
  const { admin, actor } = deps;
  return asHolder(deps, ref, async (renew) => {
    const form = await admin.scriptScopeForm!(actor, ref);
    // Kept through every later state: what began after it has no record in the object form (`bornHere`).
    const at = form?.at ?? ((deps.now?.() ?? new Date()).toISOString() as ScriptScopeForm['at']);
    let state = form?.state ?? null;
    let left = form?.left ?? [];
    const writeForm = formWriter(deps, slug, ref, form);
    const write = async (next: ScriptScopeForm['state']) => {
      await writeForm({ state: next, at, ...(left.length > 0 ? { left: [...left] } : {}) });
      state = next;
    };
    const now = await formNowOf(deps, ref);
    const empty = form && now === 'object' && (form.state === 'returning' || left.length > 0) ? await emptyOnes(deps, slug, ref, form) : undefined;
    // A retry from `turning` writes no state before it is `supervised`, so one more found there would stand in memory
    // alone until then. None can be: nothing begins on a script while it has that state.
    if (empty) left = [...new Set([...left, ...empty])];
    // Read off the script and never off the record: an upload whose answer was lost may have landed.
    if (now === 'object') {
      await requireEndForm(deps, slug, ref, 'object', empty);
      await deps.requireRuns();
      if (state !== 'turning') await write('turning');
      await deps.upload({
        to: 'supervised',
        rightBefore: async () => {
          await requireEndForm(deps, slug, ref, 'object', empty);
          await renew();
        },
      });
    } else if (!form) {
      throw refusal(`'${ref}' binds ${SUPERVISED_SCOPE_CLASS} as SCOPE and no record says the platform did it. Nothing was changed`);
    }
    if (state !== 'supervised' && !(await settlesAs(deps, ref, 'supervised'))) return { outcome: 'unfinished', scopes: 0, left: [notSettled('supervised')] };
    const after = await judgeEndForm(deps, slug, ref, 'supervised');
    if (after.refusals.length > 0) return { outcome: 'unfinished', scopes: after.scopes.length, left: after.refusals };
    if (state !== 'supervised') {
      await write('supervised');
      if (left.length > 0) deps.leftBehind?.(left);
    }
    return { outcome: 'supervised', scopes: after.scopes.length, left: [] };
  });
}

/**
 * The way back, open whatever the setting says. In this order, since each step is what makes the next one safe:
 *
 * 1. Every scope answers `supervised`, judged again right before the upload.
 * 2. The upload, and the script answering as the object form.
 * 3. A reconcile of every scope without the word that it exists. A scope born in the end form has no record in
 *    the object form, which refuses that word; the plain call writes the record, and finds the facet by step 1.
 * 4. Every scope answers `supervised` again, now through the object form's record.
 * 5. A reconcile with the word, which is refused where the facet does not hold the scope.
 * 6. The script settled as the object form, and every scope answering, once more.
 *
 * Only then is the record cleared. A run cut short is taken up at the step what the script binds says.
 */
export async function returnScript(deps: ChangeFormDeps, slug: string, ref: string): Promise<ChangeFormAnswer> {
  const { admin, actor } = deps;
  return asHolder(deps, ref, async (renew) => {
    const form = await admin.scriptScopeForm!(actor, ref);
    if (!form) throw refusal(`'${ref}' binds what its version says already. Nothing was changed`);
    const write = formWriter(deps, slug, ref, form);
    const now = await formNowOf(deps, ref);
    const returning = { ...form, state: 'returning' as const };
    if (now === 'object' && form.state === 'turning' && !form.left?.length) {
      // Its upload never landed: nothing to take back. Not so where it was a second turn: the way back is still unfinished.
      await write(null);
      return { outcome: 'object', scopes: 0, left: [] };
    }
    if (now === 'supervised') {
      // From a turn that never ended, nobody is asked: each scope answered from its facet through the object
      // form's own record right before that upload, and one that does not answer now is why it is taken back.
      const judge = form.state === 'turning' ? async () => undefined : () => requireEndForm(deps, slug, ref, 'supervised');
      const judged = await judge();
      if (judged) await bornHere(deps, ref, judged, form);
      if (form.state !== 'returning') await write(returning);
      await deps.upload({
        to: 'object',
        rightBefore: async () => {
          await judge();
          await renew();
        },
      });
    } else if (form.state !== 'returning') {
      await write(returning);
    }
    const { asked } = await standingsOn(deps, slug, ref);
    const unfinished = (left: readonly string[]): ChangeFormAnswer => ({ outcome: 'unfinished', scopes: asked.length, left });
    if (!(await settlesAs(deps, ref, 'object'))) return unfinished([notSettled('object')]);
    // One that fails never stops the others.
    const reconcileOne = ({ tenantId, scopeId }: Standing, existing: boolean): Promise<boolean> =>
      deps.reconcile({ tenantId, scopeId }, existing).then(() => true, (e: unknown) => {
        console.error(JSON.stringify({ message: 'end form: a scope was not reconciled on the way back', script: ref, scopeId, existing, error: e instanceof Error ? e.message : String(e) }));
        return false;
      });
    const reconcileAll = async (existing: boolean, except: ScopeId | null = null): Promise<string[]> => {
      const failed: string[] = [];
      await mapConcurrent(asked.filter((s) => !s.copy && s.scopeId !== except), ASKED_AT_ONCE, async (s) => {
        if (!(await reconcileOne(s, existing))) failed.push(`${s.scopeId} (its reconcile failed)`);
      });
      return failed;
    };
    // One scope the object form has no record of goes first: a release that began it again, empty, is found out on
    // that one, and the rest stay as they are. One that does not say is passed over for the next.
    const first: string[] = [];
    let shown: ScopeId | null = null;
    for (const s of (await bornSince(deps, asked, form)).filter((b) => !b.copy)) {
      const standing = (await reconcileOne(s, false)) ? await standingOf(deps, ref, s, false) : 'its reconcile failed';
      if (standing === 'supervised') {
        first.length = 0;
        shown = s.scopeId;
        break;
      }
      first.push(standing === 'object' ? `${s.scopeId} (object: this release begins it again, empty, and its rows stand in its facet; ask for 'supervised' to serve it from there again)` : `${s.scopeId} (${standing})`);
      if (standing === 'object') break;
    }
    if (first.length > 0) return unfinished(first);
    await reconcileAll(false, shown);
    const notBack = async (): Promise<readonly string[] | null> => {
      const after = await judgeEndForm(deps, slug, ref, 'object', false);
      const left = leftOf(after);
      return left.length > 0 ? left : after.scopes.length < asked.length ? after.refusals : null;
    };
    const left = await notBack();
    if (left) return unfinished(left);
    const unproven = await reconcileAll(true);
    if (unproven.length > 0) return unfinished(unproven);
    // A late isolate of the one before may have answered any of that, and written no record: asked once more.
    if (!(await settlesAs(deps, ref, 'object'))) return unfinished([notSettled('object')]);
    const late = await notBack();
    if (late) return unfinished(late);
    await write(null);
    return { outcome: 'object', scopes: asked.length, left: [] };
  });
}

/**
 * The scopes of `scopes` the object form may have no record of: begun after the turn began, or moved onto the
 * script since. The one move that left a copy behind is not an arrival. Counted too widely rather than too narrowly.
 */
export async function bornSince<S extends Standing>({ admin, actor }: Pick<EndFormDeps, 'admin' | 'actor'>, scopes: readonly S[], form: ScriptScopeForm): Promise<S[]> {
  const at = Date.parse(form.at);
  const born = await mapConcurrent(scopes, ASKED_AT_ONCE, async (s) => {
    if (s.moves.filter((m) => m >= at).length > (s.copy ? 1 : 0)) return true;
    const scope = await admin.getScopeRecord(actor, s.tenantId, s.scopeId);
    return !scope || Date.parse(scope.createdAt) >= at;
  });
  return scopes.filter((_, i) => born[i]);
}

/**
 * {@link bornSince}, made sure of before the upload. Refused: what no reconcile would put on record in the object
 * form, which would be out of reach of its requests, a move back, an erasure and its own wipe: a kept copy, which
 * the script serves no scope for, a plain preview or fork, and one whose reconcile fails now. The rest are down
 * from the upload until their reconcile, so the asker says how many that is. They are reconciled here once, which
 * changes nothing for them.
 */
async function bornHere(deps: ChangeFormDeps, ref: string, judged: EndFormJudgement, form: ScriptScopeForm): Promise<void> {
  const born = await bornSince(deps, judged.scopes, form);
  const lost = born.filter((s) => s.copy).map((s) => `${s.scopeId} (a copy kept there)`);
  for (const s of born.filter((b) => !b.copy)) {
    const how = await deps.reconcile(s, true).catch(() => 'failed' as const);
    if (how === 'none' || how === 'failed') lost.push(how === 'failed' ? `${s.scopeId} (its reconcile failed)` : s.scopeId);
  }
  if (lost.length > 0) throw refusal(`'${ref}' holds ${lost.length} scopes or copies that began or arrived after it was turned, and no reconcile would hand them back to the object form: ${named(lost)}. Delete such previews and forks, and release the copies, first. Nothing was uploaded`);
  if (born.length > 0 && deps.born !== born.length) {
    throw refusal(`${born.length} scopes on '${ref}' began or arrived after it was turned, and each answers nothing from the upload until it is reconciled right after: ${named(born.map((s) => s.scopeId))}. Ask again with \`born: ${born.length}\` to go on. Nothing was uploaded`);
  }
}

/**
 * Why an erasure or a deletion of a scope cannot be done on `refs`, the scripts that may hold its rows, or null. It
 * would be reported as complete and miss some: while a script goes back, a scope begun since the turn is in a facet
 * the object form has not been told of, and one in {@link ScriptScopeForm.left} has an object nothing reaches.
 */
export async function unreachedRefusal({ admin, actor }: Pick<EndFormDeps, 'admin' | 'actor'>, scopeId: ScopeId, refs: readonly string[], what: string) {
  for (const ref of refs) {
    const form = (await admin.scriptScopeForm?.(actor, ref)) ?? null;
    if (form?.state === 'returning') return refusal(`${what} was refused: '${ref}' is on its way back to both forms, and may not reach every row of this scope until that has finished. Nothing was changed; try again then`);
    if (form?.left?.includes(scopeId)) return refusal(`${what} was refused: an unfinished way back left a second copy of this scope in its old object on '${ref}', which holds its owner's record and is out of reach there. Nothing was changed; staff have to clear that copy first (\`POST /verticals/{app}/scope-form/clear\`)`);
  }
  return null;
}
