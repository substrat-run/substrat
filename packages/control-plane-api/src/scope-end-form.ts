/**
 * Track B, the end form (scope-facets.md §7): once every scope on a script is in a facet, the platform binds
 * `SCOPE` to the supervisor class there, by uploading the version the script already runs again. No team
 * pushes for it, the object form's class stays in the script, and nothing is deleted.
 *
 * What this module exists to exclude: binding it while ONE scope is still in the object form. That scope would
 * be looked for in the other class, found nowhere and provisioned afresh at its next reconcile, empty and with
 * no error. So every scope the directory places on the script, and every copy it still keeps there, has to
 * answer `supervised` with nothing under way, right before the upload; one that cannot be read refuses it too.
 * There is no override.
 *
 * The state is per script (`HostAdmin.scriptScopeForm`): `turning` and `returning` are written before their
 * upload, so a run cut short is on record as unfinished, refuses every other upload to the script, and is
 * continued by asking again.
 */
import { SCOPE_SUPERVISED_BINDING, SUPERVISED_SCOPE_CLASS, substratError, type PlatformActorId, type ScopeId, type ScriptScopeForm, type SwitchHolds, type TenantId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { SIGN_IN_RECORDS_MOVE_ID, ulid, type HostAdmin, type ScriptHoldScope } from '@substrat-run/kernel';
import { appsNamed, type AppSelection } from './app-selection.js';
import { endFormBindings, type VerticalBundle } from './deploy.js';
import { ownScripts } from './platform-entry.js';
import type { ClientScope } from './platform-wire.js';
import { SCOPE_STORAGE_BINDING } from './scope-copy-cleanup.js';
import type { ReadScriptBindingsFn } from './uncarried-state.js';
import type { VerticalClient } from './vertical-client.js';

export const SCOPE_END_FORM_SETTING = 'SCOPE_END_FORM_APPS';
/** The apps whose scripts staff may turn: `all`, or exact registry app IDs, comma-separated. Unset selects none. */
export function scopeEndFormApps(setting: unknown): AppSelection {
  return appsNamed(setting);
}

/** Why an upload or a door was refused for what the script binds as `SCOPE`. */
export const SCOPE_END_FORM_REASON = 'scope_end_form';
/** The most rows one read of a script's scopes and copies takes; more is refused, never judged in part. */
export const END_FORM_ROWS_MAX = 1000;
const ASKED_AT_ONCE = 10;
const NAMED_MAX = 5;
/** A hold of a script outlives one request; one left by a run that stopped lapses. */
export const SCRIPT_FORM_HOLD_MS = 15 * 60_000;
export const scriptFormHoldKey = (ref: string): string => `scope-form:${ref}`;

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
const refusal = (text: string) => substratError('conflict', text, { reason: SCOPE_END_FORM_REASON });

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

interface Standing { tenantId: TenantId; scopeId: ScopeId; copy: boolean }

/**
 * Every scope this script may hold, asked of the directory by the script's name and never by the app's own
 * list alone: scopes served from it in any status but reaped (archived ones, previews and children included),
 * and each scope whose copy is still kept there, wherever that scope is served now. `unplaced` are the app's
 * scopes on no script and no version, which may be anywhere.
 */
async function standingsOn({ admin, actor }: EndFormDeps, slug: string, ref: string): Promise<{ asked: Standing[]; unplaced: ScopeId[] }> {
  const held = await admin.scriptHolds(actor, { refs: [ref], vertical: slug, limit: END_FORM_ROWS_MAX });
  const asked = new Map<ScopeId, Standing>();
  for (const c of held.copies) {
    // A stranded copy is counted: its rows are still there. A kept sign-in record is no scope's store.
    if (c.scriptRef !== ref || c.state === 'done' || c.moveId === SIGN_IN_RECORDS_MOVE_ID) continue;
    asked.set(c.scopeId, { tenantId: c.tenantId, scopeId: c.scopeId, copy: true });
  }
  const alive = held.scopes.filter((s) => s.status !== 'reaped');
  for (const s of alive) if (s.servingRef === ref) asked.set(s.id, { tenantId: s.tenantId, scopeId: s.id, copy: false });
  const loose = await mapConcurrent(alive.filter((s) => s.vertical === slug && s.servingRef === null), ASKED_AT_ONCE, async (s: ScriptHoldScope) =>
    (await admin.getScopeRecord(actor, s.tenantId, s.id))?.verticalVersionId ? null : s.id);
  return { asked: [...asked.values()], unplaced: loose.filter((id): id is ScopeId => id !== null) };
}

type Answer = 'supervised' | 'object' | 'moving' | 'unread';

/** Where one scope stands on the script. Anything that is not a finished move with nothing under way is not `supervised`. */
async function standingOf(deps: EndFormDeps, ref: string, at: Standing): Promise<Answer> {
  try {
    const client = await deps.clientFor(ref, { tenantId: at.tenantId, id: at.scopeId });
    if (!client) return 'unread';
    const state = await client.facetMoveState(at.scopeId);
    if (state.registration || state.progress || state.routeBack || state.rollback?.registration) return 'moving';
    if (state.class === 'supervised') return state.rollback === undefined ? 'unread' : 'supervised';
    return 'object';
  } catch {
    return 'unread';
  }
}

const named = (ids: readonly string[]) => `${ids.slice(0, NAMED_MAX).join(', ')}${ids.length > NAMED_MAX ? ` and ${ids.length - NAMED_MAX} more` : ''}`;

export interface EndFormJudgement {
  /** In words, each naming what a person has to settle. None: the binding may change. */
  readonly refusals: readonly string[];
  readonly scopes: readonly { readonly tenantId: TenantId; readonly scopeId: ScopeId; readonly copy: boolean; readonly standing: Answer }[];
}

/**
 * Judge whether what the script binds as `SCOPE` may change now, from the form `now`. The same question both
 * ways: a scope the supervisor does not serve is lost to the end form, and one it does not answer for cannot
 * be proven to come back.
 */
export async function judgeEndForm(deps: EndFormDeps, slug: string, ref: string, now: FormNow): Promise<EndFormJudgement> {
  const refusals: string[] = [];
  let found: Awaited<ReturnType<typeof standingsOn>>;
  try {
    found = await standingsOn(deps, slug, ref);
  } catch (e) {
    return { refusals: [`the scopes on it could not all be listed (${e instanceof Error ? e.message : String(e)})`], scopes: [] };
  }
  const scopes = await mapConcurrent(found.asked, ASKED_AT_ONCE, async (at) => ({ ...at, standing: await standingOf(deps, ref, at) }));
  const these = (standing: Answer) => scopes.filter((s) => s.standing === standing).map((s) => (s.copy ? `${s.scopeId} (a copy kept there)` : s.scopeId));
  for (const [standing, words] of [
    ['object', 'not in a facet, or not held there at all'],
    ['moving', 'on their way into a facet or out of one'],
    ['unread', 'not read: the script did not say where they stand'],
  ] as const) {
    const ids = these(standing);
    if (ids.length > 0) refusals.push(`${ids.length} of ${scopes.length} scopes are ${words}: ${named(ids)}`);
  }
  if (found.unplaced.length > 0) refusals.push(`${found.unplaced.length} scopes of the app are on no script and no version, so nobody can say where their data is: ${named(found.unplaced)}`);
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
export async function requireEndForm(deps: EndFormDeps, slug: string, ref: string, now: FormNow): Promise<EndFormJudgement> {
  const judged = await judgeEndForm(deps, slug, ref, now);
  if (judged.refusals.length > 0) throw refusal(`what '${ref}' binds as SCOPE was not changed: ${judged.refusals.join('; ')}. Nothing was uploaded`);
  return judged;
}

/** How a generated entry from before `supervisedScopesFrom` hands the class over: its host does not start without the binding. */
const WRITTEN_OUT = /supervisedScope\s*:\s*[\w$]+\.SCOPE_SUPERVISED\b/;
/** A method of the adapter's from the first release whose host starts with `SCOPE` alone. */
const READY_KEY = 'switchHoldsRead';

/** A method of the adapter's from the first release whose seat puts a scope the facet holds on record in the object form. */
const SEAT_PLACES_KEY = 'placeHeldByFacet';

/** The bundle as a turned script takes it, or a refusal in words. The one place bindings become the end form's. */
export function endFormBundle(bundle: VerticalBundle, ref: string): VerticalBundle {
  const bindings = endFormBindings(bundle.bindings);
  const texts = [...ownScripts(bundle)];
  const why = !bindings
    ? `it does not run both scope classes (SCOPE and ${SCOPE_SUPERVISED_BINDING})`
    : bundle.supplyScopeFacet !== true
      ? 'it ships no facet for its scopes'
      : !texts.some((t) => t.includes(READY_KEY))
        ? 'its @substrat-run/adapter-cloudflare predates the end form: update it and push again'
        : texts.some((t) => WRITTEN_OUT.test(t))
          ? 'its entry was generated before the end form and would not start without that binding: run `substrat entry` and push again'
          : null;
  if (why !== null) throw refusal(`every scope on '${ref}' is in a facet and SCOPE binds ${SUPERVISED_SCOPE_CLASS} there, and this version cannot run so: ${why}. Nothing was uploaded`);
  return { ...bundle, bindings: bindings!, supervisorAsScope: true };
}

/** What a caller of the upload function that changes the form hands it. */
export interface ScopeFormChange {
  readonly to: FormNow;
  /** On the way back: scopes that began after the turn and are seated, not provisioned. The release has to put them on record. */
  readonly seated?: readonly ScopeId[];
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
  if (change?.seated?.length && ![...ownScripts(bundle)].some((t) => t.includes(SEAT_PLACES_KEY))) {
    throw refusal(`${change.seated.length} scopes on '${ref}' began after it was turned and are seated without an owner of record, and the @substrat-run/adapter-cloudflare this version runs cannot hand them back: ${named(change.seated)}. Nothing was uploaded. Ask for 'supervised' again to stay there, then update the adapter, push and promote, and go back after that`);
  }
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

/**
 * Run `work` with the script held against a change of its form: a facet move or rollback, a restore, a rewind,
 * an upload. Refused while one is under way. `settled` refuses a turned script too: no scope moves between
 * forms where only one is bound.
 */
export async function withScriptForm<T>({ admin, actor }: Pick<EndFormDeps, 'admin' | 'actor'>, ref: string | null | undefined, what: string, settled: boolean, work: () => Promise<T>): Promise<T> {
  if (!ref || !admin.scriptScopeForm) return work();
  const hold = { driver: scriptFormHoldKey(ref), holder: ulid() };
  const changing = () => refusal(`${what} was refused: what the script '${ref}' binds as SCOPE is being changed. Nothing was asked; try again once that has finished`);
  if (!(await admin.holdStoreDriver(actor, { ...hold, mode: 'shared', ttlMs: SCRIPT_FORM_HOLD_MS }))) throw changing();
  try {
    const form = await admin.scriptScopeForm(actor, ref);
    if (form && form.state !== 'supervised') throw changing();
    if (form && settled) throw refusal(`${what} was refused: every scope on '${ref}' is in a facet and the script binds no other form. Staff take the script back first. Nothing was asked`);
    return await work();
  } finally {
    await admin.releaseStoreDriverHold(actor, hold).catch(() => undefined);
  }
}

export interface ChangeFormDeps extends EndFormDeps {
  /** Upload the version the script runs to it again, through the one upload function, with this change. */
  readonly upload: (change: ScopeFormChange) => Promise<void>;
  /**
   * Reconcile one scope on the deployment that serves it, and say how: `provisioned` by its owner's call,
   * `seated` without one (an app that keeps no owner of record, a named environment's scope), or `none`, for a
   * plain preview or fork, which nothing reconciles.
   */
  readonly reconcile: (at: { tenantId: TenantId; scopeId: ScopeId }) => Promise<'provisioned' | 'seated' | 'none'>;
  readonly now?: () => Date;
}

export interface ChangeFormAnswer {
  /** The form in force once it is done; `unfinished` where the record stays, and asking again continues it. */
  readonly outcome: 'supervised' | 'object' | 'unfinished';
  readonly scopes: number;
  readonly left: readonly string[];
}

/** One run of a change, as the script's only holder. */
async function asHolder<T>({ admin, actor }: EndFormDeps, ref: string, work: (renew: () => Promise<void>) => Promise<T>): Promise<T> {
  const hold = { driver: scriptFormHoldKey(ref), holder: ulid(), mode: 'exclusive' as const, ttlMs: SCRIPT_FORM_HOLD_MS };
  if (!(await admin.holdStoreDriver(actor, hold))) {
    throw refusal(`'${ref}' is held: a move, a rollback, a restore, a rewind or an upload on it is under way. Ask again once it ends; a hold left by one that stopped lapses within 15 minutes. Nothing was changed`);
  }
  try {
    return await work(async () => {
      if (!(await admin.holdStoreDriver(actor, { ...hold, renew: true }))) throw refusal(`the hold on '${ref}' lapsed before the upload. Nothing was uploaded; ask again`);
    });
  } finally {
    await admin.releaseStoreDriverHold(actor, hold).catch(() => undefined);
  }
}

/** The scopes a judgement found that do not answer from a facet, each with where it stands. */
const leftOf = (judged: EndFormJudgement) => judged.scopes.filter((s) => s.standing !== 'supervised').map((s) => `${s.scopeId} (${s.standing})`);

/** Turn a script: `SCOPE` names the supervisor class from here on. Asked while a way back has uploaded nothing yet, it stays there. */
export async function turnScript(deps: ChangeFormDeps, slug: string, ref: string): Promise<ChangeFormAnswer> {
  const { admin, actor } = deps;
  return asHolder(deps, ref, async (renew) => {
    const form = await admin.scriptScopeForm!(actor, ref);
    // Kept through every later state: what began after it has no record in the object form (`bornHere`).
    const at = form?.at ?? ((deps.now?.() ?? new Date()).toISOString() as ScriptScopeForm['at']);
    const now = await formNowOf(deps, ref);
    if (form?.state === 'returning' && now === 'object') throw refusal(`'${ref}' is on its way back to both forms, and that has not finished: ask for that again first. Nothing was changed`);
    // Read off the script and never off the record: an upload whose answer was lost may have landed.
    if (now === 'object') {
      await requireEndForm(deps, slug, ref, 'object');
      if (form?.state !== 'turning') await admin.setScriptScopeForm!(actor, { deploymentRef: ref, verticalSlug: slug, expected: form?.state ?? null, next: { state: 'turning', at } });
      await deps.upload({
        to: 'supervised',
        rightBefore: async () => {
          await requireEndForm(deps, slug, ref, 'object');
          await renew();
        },
      });
    } else if (!form) {
      throw refusal(`'${ref}' binds ${SUPERVISED_SCOPE_CLASS} as SCOPE and no record says the platform did it. Nothing was changed`);
    }
    const after = await judgeEndForm(deps, slug, ref, 'supervised');
    if (after.refusals.length > 0) return { outcome: 'unfinished', scopes: after.scopes.length, left: after.refusals };
    if (form?.state !== 'supervised') await admin.setScriptScopeForm!(actor, { deploymentRef: ref, verticalSlug: slug, expected: form?.state ?? 'turning', next: { state: 'supervised', at } });
    return { outcome: 'supervised', scopes: after.scopes.length, left: [] };
  });
}

/**
 * The way back, open whatever the setting says. Every scope has to answer from its facet before the binding
 * changes, since that answer is what a later step trusts: a scope born in the end form has no record in the
 * object form, which takes it for one never provisioned. Its reconcile writes that record, and is sent without
 * the word that the scope exists, which the object form would refuse. The script counts as back only when every
 * scope answers from its facet again, now through the object form's record.
 */
export async function returnScript(deps: ChangeFormDeps, slug: string, ref: string): Promise<ChangeFormAnswer> {
  const { admin, actor } = deps;
  const write = (expected: ScriptScopeForm['state'], next: ScriptScopeForm | null) => admin.setScriptScopeForm!(actor, { deploymentRef: ref, verticalSlug: slug, expected, next });
  return asHolder(deps, ref, async (renew) => {
    const form = await admin.scriptScopeForm!(actor, ref);
    if (!form) throw refusal(`'${ref}' binds what its version says already. Nothing was changed`);
    const now = await formNowOf(deps, ref);
    if (now === 'object' && form.state === 'turning') {
      // Its upload never landed: nothing to take back.
      await write('turning', null);
      return { outcome: 'object', scopes: 0, left: [] };
    }
    if (now === 'supervised') {
      // From a turn that never ended, nobody is asked: each scope answered from its facet through the object
      // form's own record right before that upload, and one that does not answer now is why it is taken back.
      const judge = form.state === 'turning' ? async () => undefined : () => requireEndForm(deps, slug, ref, 'supervised');
      const judged = await judge();
      const seated = judged ? await bornHere(deps, ref, judged, form) : [];
      if (form.state !== 'returning') await write(form.state, { state: 'returning', at: form.at });
      await deps.upload({
        to: 'object',
        ...(seated.length > 0 ? { seated } : {}),
        rightBefore: async () => {
          await judge();
          await renew();
        },
      });
    } else if (form.state !== 'returning') {
      await write(form.state, { state: 'returning', at: form.at });
    }
    const { asked } = await standingsOn(deps, slug, ref);
    await mapConcurrent(asked.filter((s) => !s.copy), ASKED_AT_ONCE, async ({ tenantId, scopeId }) => {
      // One that fails is found below, by what it answers: it never stops the others.
      await deps.reconcile({ tenantId, scopeId }).catch((e: unknown) => console.error(JSON.stringify({ message: 'end form: a scope was not reconciled on the way back', script: ref, scopeId, error: e instanceof Error ? e.message : String(e) })));
    });
    const after = await judgeEndForm(deps, slug, ref, 'object');
    const left = leftOf(after);
    if (left.length > 0 || after.scopes.length < asked.length) return { outcome: 'unfinished', scopes: asked.length, left: left.length > 0 ? left : after.refusals };
    await write('returning', null);
    return { outcome: 'object', scopes: asked.length, left: [] };
  });
}

/**
 * What began after the turn, so that the object form has no record of it. Refused: what no reconcile would put on
 * record there, which would be out of reach of its requests, a move back, an erasure and its own wipe: a kept
 * copy, which the script serves no scope for, a plain preview or fork, and one whose reconcile fails now. The
 * rest are reconciled here once, which changes nothing for them, and those only seated are answered.
 */
async function bornHere({ admin, actor, reconcile }: ChangeFormDeps, ref: string, judged: EndFormJudgement, form: ScriptScopeForm): Promise<ScopeId[]> {
  const lost: string[] = [];
  const seated: ScopeId[] = [];
  for (const s of judged.scopes) {
    const scope = await admin.getScopeRecord(actor, s.tenantId, s.scopeId);
    if (scope && Date.parse(scope.createdAt) < Date.parse(form.at)) continue;
    if (s.copy) lost.push(`${s.scopeId} (a copy kept there)`);
    else {
      const how = await reconcile(s).catch(() => 'failed' as const);
      if (how === 'seated') seated.push(s.scopeId);
      else if (how !== 'provisioned') lost.push(how === 'failed' ? `${s.scopeId} (its reconcile failed)` : s.scopeId);
    }
  }
  if (lost.length > 0) throw refusal(`'${ref}' holds ${lost.length} scopes or copies that began after it was turned, and no reconcile would hand them back to the object form: ${named(lost)}. Delete such previews and forks, and release the copies, first. Nothing was uploaded`);
  return seated;
}
