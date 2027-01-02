/**
 * The fleet walk (RFC wire-signing follow-on 4): bring every deployed script's key lists, audience
 * and state to what the control plane gives now, so that a key listed, rotated, dropped or withdrawn
 * reaches every script, not only the ones an upload happens to reach. A vertical's serving script is
 * uploaded again at each promote, but a version's own script (its archive script, which a preview is
 * routed to) is uploaded once, at its push, and nothing else ever rewrites it.
 *
 * **Live scripts only** (RFC §7): the ones something runs on (`wireInventory`). A version's script that
 * no scope is bound to is left as its upload left it, and is walked once one is.
 *
 * A person runs it, a pass at a time, and it reports before it changes anything:
 *
 * - **Dry run by default.** Without `apply` a pass only reads: the settings write is unreachable, no
 *   operational failure is filed and no hold is released.
 * - **Bounded and resumable.** A pass walks at most `limit` scripts in a fixed order (verticals by
 *   slug; each one's serving script, then its other live scripts by name) and answers the cursor the next
 *   pass starts from, `null` when the fleet is done. A vertical deleted since it was listed, or named by
 *   a saved cursor, is passed over.
 * - **Only scripts it can attribute.** The inventory is the directory's: a vertical's serving script,
 *   its earlier majors', and the one each scope of it runs on. A script the directory does not name is
 *   never touched, nor is one whose name is the platform's own.
 * - **No call it does not need.** A script whose record already says it was given what the settings give
 *   now is not read. A script with no record, which the settings give nothing, is not read either: in an
 *   environment where the rollout was never set, a pass makes no call to the runtime at all. A
 *   **confirming** pass (`confirm`) reads every recorded script instead, trusting no record; a held
 *   script, and one with no record that nothing is given or that is skipped, it leaves unread as well.
 * - **Only a script that verifies is given lists by it.** A script with no record is read back first, on
 *   every pass that reaches it (no verdict is kept between passes: pushing it again gives it a record);
 *   one that runs without the platform's entry is skipped (`no-entry`), never recorded as verifying.
 *   So is one whose version holds no stored manifest to read it by (`no-manifest`): it was uploaded
 *   before manifests were kept, and only pushing it again can change that.
 * - **A script whose doors' props cannot be read is not written, and says what differs.** Its key lists,
 *   state or audience are not what an upload is given now, and only an upload brings them (`props-unread`).
 *   An applied pass records what it carries, so its record is confirmed, and out of date.
 * - **One script's failure is that script's.** It is reported, recorded as an operational failure by
 *   reason, and the pass goes on.
 * - **Never written from a read it cannot recognise.** A settings read that is empty, or carries neither
 *   identity setting its upload gives it, or another script's, fails as `unidentified` and writes
 *   nothing, on a release too, so a script whose bindings are gone is never recorded current.
 * - **A script it cannot vouch for is held.** When the read after an update differs, or the serve moved
 *   under it, the script's record is marked held, with the binding names that differed, and later passes
 *   leave it alone until a person names it in `release`, or an upload of it writes a fresh record.
 *
 * Each script it changes writes its capability record and that record's admin row in one directory
 * transaction (`recordWireAuth`), and each pass writes one `walkWireAuth` row. The settings write is
 * `wire-settings.ts`. Do not run the walk while a push or promote of the same vertical is in flight,
 * and end with a confirming pass.
 */
import { WireFleetTooLarge } from './wire-faults.js';
import {
  errorCodeOf,
  instant,
  LIST_PAGE_MAX,
  PLATFORM_SCRIPT_NAMES,
  scopeStatus,
  storedDeployManifest,
  verticalSlug as verticalSlugSchema,
  WALK_HOLD_BINDINGS_MAX,
  type DeploymentWireAuth,
  type PlatformActorId,
  type Scope,
  type ScopeId,
  type ScopeStatus,
  type TenantId,
  type VerticalServingState,
  type WireAuthRecord,
} from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import type { FetchVerticalModulesFn } from './deploy.js';
import { wholeInstallsOf } from './installs-mark.js';
import { PLATFORM_ENTRY_MODULE } from './platform-entry.js';
import { applyWireSettings, CONCURRENT_RETRIES, type WireBindingTypes, type WireSettingsApi, type WireSettingsCarried, type WireSettingsOutcome } from './wire-settings.js';
import { wireEntryEnvelopeOf, wireEntryMcpLineCallerOf, wireEntryOf, wireEntryStreamMarkerOf, wirePlatformHostOf, wireUpCallsOf, wireUploadGiven, type WireDownChannelVerdict, type WireEntry, type WireUploadSettings } from './wire-upload.js';

/** A pass walks this many scripts when it names no limit. */
export const WIRE_WALK_LIMIT_DEFAULT = 25;
/** A pass walks at most this many scripts. */
export const WIRE_WALK_LIMIT_MAX = 50;
/** A pass releases at most this many held scripts. */
export const WIRE_WALK_RELEASE_MAX = 50;

const PAGE = 50;
/** How many differing names a verify failure's message gives the types of. */
const TYPES_NOTED = 8;
/** The cursor's position inside a vertical just after its serving script: nothing after the `|`. */
const AFTER_SERVING = '';

/**
 * Where a pass starts: inside a vertical, after its serving script (`after` empty) or after another of
 * its live scripts (`after` that script's name).
 */
export interface WireWalkCursor {
  readonly vertical: string;
  readonly after: string;
}

/**
 * A cursor as a pass answers it, or `null` for one that is not one. Opaque to a caller. A slug never
 * holds a `|`, so the first one ends it, and everything after it is the position.
 */
export function parseWireWalkCursor(text: string): WireWalkCursor | null {
  const at = text.indexOf('|');
  if (at <= 0) return null;
  const vertical = text.slice(0, at);
  if (!verticalSlugSchema.safeParse(vertical).success) return null;
  return { vertical, after: text.slice(at + 1) };
}
const cursorText = (vertical: string, after: string) => `${vertical}|${after}`;

/** What a pass did, or in a dry run would do, with one script. */
export type WireWalkAction =
  /** Its record says it was given what the settings give now: not read. */
  | 'current'
  /** No record, and the settings give it nothing: not read. */
  | 'unrecorded'
  /** Held by an earlier pass and not released: not read. */
  | 'held'
  /** Not given lists, for `reason`: `no-entry` or `no-manifest`, a script with no record that runs without the platform's entry, or whose version has no stored manifest to tell. */
  | 'skipped'
  /** Read: it already carries what the settings give now. Applied, its record is refreshed. */
  | 'unchanged'
  /** A dry run: these settings would change. */
  | 'would-change'
  /** Updated, verified and recorded. */
  | 'updated'
  /** Not done, for `reason`; held as well when the reason says the script could not be vouched for. */
  | 'failed';

export interface WireWalkScript {
  readonly deploymentRef: string;
  readonly vertical: string;
  readonly versionId: string | null;
  readonly kind: 'serving' | 'version';
  readonly action: WireWalkAction;
  /** The settings that differ (`would-change`, `updated`, `props-unread`), by name. */
  readonly changes?: readonly string[];
  /**
   * For `props-unread`: what the script carries and what it would be given, key ids and never a key, and
   * whether the pass recorded what it carries. `carries` is null where the settings could not be read as such.
   */
  readonly differs?: { readonly carries: WireSettingsCarried | null; readonly gives: WireSettingsCarried; readonly recorded: boolean };
  /**
   * Why it failed (`concurrent-change`, `serve-in-flight`, `verify`, `props-unread`, `entry-unknown`, `settings`,
   * `settings-refused`, `per-deployment` or `record`), or was skipped (`no-entry`, `no-manifest`).
   */
  readonly reason?: string;
  /** For `verify`: the binding names that differed. Never a value. */
  readonly bindings?: readonly string[];
  /** For `verify`: how many more bindings differed than `bindings` names (it keeps the first `WALK_HOLD_BINDINGS_MAX`). */
  readonly more?: number;
  /** Whether the pass left the script held. */
  readonly held?: true;
  /** Why it was given `dual` though the pass gave `signed-only` (follow-on 7): what its bundle cannot serve, then what its own counts hold. */
  readonly signedOnlyHeld?: readonly string[];
  /** Whether it was held and a person released it for this pass. */
  readonly released?: true;
}

export interface WireWalkPass {
  readonly apply: boolean;
  /** The cursor the pass started from, `null` for the start of the fleet. */
  readonly from: string | null;
  /** Where the next pass starts, or `null` when this one reached the end of the fleet. */
  readonly next: string | null;
  readonly scripts: readonly WireWalkScript[];
  /**
   * The flip (follow-on 7), as the pass judged it once as it began: what the pass's body asked for (or,
   * asking nothing, what the newest applied pass gave), whether an earlier applied pass admitted it,
   * what this pass gave, and why not `signed-only` when that was asked. `revert` is set on the way back,
   * a pass asking for `dual`. Set by the route, which records `give` in the pass's row.
   */
  readonly downChannel?: {
    readonly asked: 'dual' | 'signed-only';
    readonly admitted: boolean;
    readonly give: 'dual' | 'signed-only';
    readonly held: readonly string[];
    readonly revert?: true;
  };
}

export interface WireWalkDeps {
  readonly admin: HostAdmin;
  readonly actor: PlatformActorId;
  readonly settings: WireUploadSettings | undefined;
  /**
   * The flip's verdict for this pass (`wireDownChannelFor`, judged once as the pass begins): absent or
   * `dual`, every script is given `dual`; `signed-only`, each script whose bundle can serve it, and
   * whose own counts hold nothing against it, is.
   */
  readonly downChannel?: WireDownChannelVerdict;
  /**
   * What a script's own cutover counts and their window hold against `signed-only` (`wireScriptCutoverHolds`, `wireScriptWindow`), asked of
   * each script not `signed-only` yet, and only while the pass gives it. One already `signed-only` is
   * not judged on its counts again: taking it back is a walk asking for `dual`, a person's act.
   */
  readonly scriptHolds?: (script: InventoryScript) => Promise<readonly string[]>;
  readonly api: WireSettingsApi;
  /** Reads a script's modules back, to learn whether a script with no record carries the platform's entry. */
  readonly fetchModules?: FetchVerticalModulesFn;
  /** Records a script's failure as an operational failure: names, reasons and binding names only. */
  readonly fail: (entry: { readonly vertical: string; readonly version: string | null; readonly stage: string; readonly message: string }) => void;
  readonly now?: () => Date;
}

/** One live script, as the walk and the readiness report reach it. */
export interface InventoryScript {
  readonly vertical: string;
  readonly deploymentRef: string;
  /** The version it runs, as the directory says. */
  readonly versionId: string | null;
  /** `version`: a version's own script, which never runs another. `serving`: any script a serve uploads onto. */
  readonly kind: 'serving' | 'version';
  /** Set on a named environment's script: the tenant whose environment serves it. */
  readonly tenantId?: TenantId;
  /** Where a pass that ends on this script answers the next one starts. */
  readonly cursor: string;
}

/** Every capability record of one vertical's scripts, by script name, read a page at a time. */
export async function wireAuthRecordsOf(admin: HostAdmin, actor: PlatformActorId, vertical: string): Promise<Map<string, DeploymentWireAuth>> {
  const held = new Map<string, DeploymentWireAuth>();
  let cursor: string | undefined;
  for (;;) {
    const page = await admin.listWireAuth!(actor, { reach: { fleet: true }, verticalSlug: vertical, limit: LIST_PAGE_MAX, ...(cursor ? { cursor } : {}) });
    for (const r of page) held.set(r.deploymentRef, r);
    if (page.length < LIST_PAGE_MAX) return held;
    cursor = page.at(-1)!.deploymentRef;
  }
}

/**
 * Hand each script from `fleet` to `each` in order, at most `limit` of them, answering where the next pass starts:
 * `null` when the last one handled was the fleet's last. Looks one ahead, so the pass that ends on the
 * fleet's last script already answers `null`; a look that fails does not undo a pass that is done.
 * `enough` ends the pass before `limit`, asked after each script with how many are handled.
 */
export async function wireInventoryPass<T>(
  fleet: AsyncGenerator<InventoryScript>,
  limit: number,
  each: (script: InventoryScript) => Promise<T>,
  out: T[],
  enough?: (handled: number) => boolean,
): Promise<string | null> {
  try {
    let step = await fleet.next();
    while (!step.done) {
      const script = step.value;
      out.push(await each(script));
      if (out.length >= limit || enough?.(out.length)) {
        try {
          step = await fleet.next();
          return step.done ? null : script.cursor;
        } catch {
          return script.cursor;
        }
      }
      step = await fleet.next();
    }
    return null;
  } finally {
    await fleet.return(undefined).catch(() => undefined);
  }
}

/** Every scope status but the two whose scope nothing is routed to. */
const LIVE_SCOPES: ScopeStatus[] = scopeStatus.options.filter((s) => s !== 'archived' && s !== 'reaped');

/**
 * The version a serving script runs, as the directory says now: the vertical's own serving script, an
 * earlier major's (K-65), or, for a script of `tenantId`'s, one of its named environments' (#3530).
 * `null` when none of them names it.
 */
async function servedVersionOf(admin: HostAdmin, actor: PlatformActorId, script: { readonly vertical: string; readonly deploymentRef: string; readonly tenantId?: TenantId }): Promise<string | null> {
  const ofRef = (m: { readonly ref: string } | null | undefined) => m?.ref === script.deploymentRef;
  const serving = await admin.verticalServing(actor, script.vertical);
  if (ofRef(serving)) return serving!.versionId;
  const earlier = serving?.earlier?.find(ofRef);
  if (earlier || script.tenantId === undefined) return earlier?.versionId ?? null;
  for (const env of await admin.listEnvironments(actor, script.tenantId, script.vertical)) {
    const found = ofRef(env.serving) ? env.serving : env.earlierMajors?.find(ofRef);
    if (found) return found.versionId;
  }
  return null;
}

/**
 * One vertical's live scripts but its serving script, by name (RFC §7): its earlier majors', and the one
 * each scope runs on: a version's own script (a preview, or an install never moved onto the serving
 * script), or a named environment's. Read whole, so a pass resumes by name wherever the last one ended.
 */
async function otherLiveScripts(admin: HostAdmin, actor: PlatformActorId, vertical: string, serving: VerticalServingState | null): Promise<InventoryScript[]> {
  const found = new Map<string, InventoryScript>();
  const add = (script: Omit<InventoryScript, 'cursor' | 'vertical'>) => {
    if (script.deploymentRef === serving?.ref || PLATFORM_SCRIPT_NAMES.has(script.deploymentRef) || found.has(script.deploymentRef)) return;
    found.set(script.deploymentRef, { vertical, cursor: cursorText(vertical, script.deploymentRef), ...script });
  };
  for (const m of serving?.earlier ?? []) add({ deploymentRef: m.ref, versionId: m.versionId, kind: 'serving' });
  const refs = new Map<string, string | null>();
  const refOf = async (versionId: string): Promise<string | null> => {
    if (!refs.has(versionId)) refs.set(versionId, (await admin.getVersion(actor, versionId, vertical))?.deploymentRef ?? null);
    return refs.get(versionId)!;
  };
  // #417: a scope may name a prefixed vertical by its bare name. Its version says which it is bound to.
  const bare = vertical.includes('/') ? vertical.slice(vertical.indexOf('/') + 1) : null;
  for (const name of bare === null ? [vertical] : [vertical, bare]) {
    // Settled and whole (`wholeInstallsOf`): the readiness report counts a script this misses as not
    // blocking a key drop or the credential's withdrawal, so an install being added is never left out.
    const scopes = await wholeInstallsOf(admin, actor, name, async () => {
      const all: Scope[] = [];
      let cursor: ScopeId | undefined;
      for (;;) {
        const page = await admin.listScopes(actor, { vertical: name, status: LIVE_SCOPES, limit: LIST_PAGE_MAX, ...(cursor ? { cursor } : {}) });
        all.push(...page);
        if (page.length < LIST_PAGE_MAX) return all;
        cursor = page.at(-1)!.id;
      }
    });
    for (const scope of scopes) {
      const ref = scope.verticalVersionId ? await refOf(scope.verticalVersionId) : null;
      if (name !== vertical && ref === null) continue;
      if (!scope.servingRef) {
        if (ref !== null) add({ deploymentRef: ref, versionId: scope.verticalVersionId, kind: 'version' });
      } else if (scope.servingRef !== serving?.ref && !found.has(scope.servingRef)) {
        const at = { deploymentRef: scope.servingRef, tenantId: scope.tenantId };
        add({ ...at, versionId: await servedVersionOf(admin, actor, { vertical, ...at }), kind: 'serving' });
      }
    }
  }
  return [...found.values()].sort((a, b) => (a.deploymentRef < b.deploymentRef ? -1 : 1));
}

/**
 * Row 11 step 1b: one vertical's live version scripts, as the walk finds them: each a scope runs on that
 * no serving script holds (a preview, or an install never moved onto the serving script). The re-wrap's
 * targets beside the serving scripts, so it reaches what the walk reaches.
 */
export async function liveVersionScripts(
  admin: HostAdmin,
  actor: PlatformActorId,
  vertical: string,
  serving: VerticalServingState | null,
): Promise<(InventoryScript & { readonly versionId: string })[]> {
  return (await otherLiveScripts(admin, actor, vertical, serving)).filter(
    (s): s is InventoryScript & { readonly versionId: string } => s.kind === 'version' && s.versionId !== null,
  );
}

/** The live scripts in walk order, from `from` on: each vertical's serving script, then its others by name. */
export async function* wireInventory(admin: HostAdmin, actor: PlatformActorId, from: WireWalkCursor | null): AsyncGenerator<InventoryScript> {
  async function* scriptsOf(vertical: string, after: string | null): AsyncGenerator<InventoryScript> {
    let serving: VerticalServingState | null;
    let others: InventoryScript[];
    try {
      serving = (await admin.verticalServing(actor, vertical)) ?? null;
      others = await otherLiveScripts(admin, actor, vertical, serving);
    } catch (error) {
      // Deleted since it was listed, or named by a saved cursor.
      if (errorCodeOf(error) === 'not_found') return;
      throw error;
    }
    if (after === null && serving && !PLATFORM_SCRIPT_NAMES.has(serving.ref)) {
      yield { vertical, deploymentRef: serving.ref, versionId: serving.versionId, kind: 'serving', cursor: cursorText(vertical, AFTER_SERVING) };
    }
    for (const script of others) if (after === null || script.deploymentRef > after) yield script;
  }
  let slugCursor: string | undefined;
  if (from) {
    yield* scriptsOf(from.vertical, from.after);
    slugCursor = from.vertical;
  }
  for (;;) {
    const verticals = await admin.listVerticals(actor, { limit: PAGE, ...(slugCursor ? { cursor: slugCursor } : {}) });
    for (const v of verticals) yield* scriptsOf(v.slug, null);
    if (verticals.length < PAGE) return;
    slugCursor = verticals.at(-1)!.slug;
  }
}

/** Whether a record already holds what a given record says, in what a script carries: the state, the audience and the key ids. */
export function carriesAlready(stored: WireAuthRecord, given: WireAuthRecord): boolean {
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  return (
    stored.state === given.state &&
    stored.audience === given.audience &&
    same(stored.routerKids, given.routerKids) &&
    same(stored.platformKids, given.platformKids)
  );
}

/** Run one pass. Never throws for one script's failure; throws only for a directory read that fails. */
export async function runWireWalk(
  deps: WireWalkDeps,
  input: {
    readonly apply: boolean;
    readonly cursor: WireWalkCursor | null;
    readonly limit: number;
    readonly release: readonly string[];
    /** A confirming pass: read every recorded script, never trusting its record (no `current`). */
    readonly confirm?: boolean;
    /**
     * Where each script's result is put as soon as it is known: the caller's, so a pass that ends in a
     * throw still says what it did. Defaults to a fresh list.
     */
    readonly sink?: WireWalkScript[];
  },
): Promise<WireWalkPass> {
  const { admin, actor, settings, api } = deps;
  const now = deps.now ?? (() => new Date());
  const release = new Set(input.apply ? input.release : []);
  const recordsBy = (vertical: string) => wireAuthRecordsOf(admin, actor, vertical);
  const records = new Map<string, Map<string, DeploymentWireAuth>>();
  const recordsOf = async (vertical: string) => {
    let held = records.get(vertical);
    if (held) return held;
    held = await recordsBy(vertical);
    records.clear(); // one vertical at a time: the walk moves through them in order
    records.set(vertical, held);
    return held;
  };
  const record = (script: InventoryScript, rec: WireAuthRecord, versionId: string | null = script.versionId) =>
    admin.recordWireAuth!(actor, { deploymentRef: script.deploymentRef, verticalSlug: script.vertical, versionId, record: rec, recordedAt: now().toISOString() });

  /**
   * Whether the script carries the platform's entry, which holds the verifier, read back from the
   * script itself: its modules must hold the entry module, and its own bundle must be one the entry
   * wraps. `no-entry` when the script runs without one; `no-manifest` when its version holds no stored
   * manifest to tell by; `unreadable` when this control plane has nothing to read it with.
   */
  const entryOf = async (script: InventoryScript): Promise<WireEntry | 'no-manifest' | 'no-entry' | 'unreadable'> => {
    if (!deps.fetchModules || script.versionId === null) return 'unreadable';
    const manifestJson = await admin.versionManifest(actor, script.vertical, script.versionId);
    if (!manifestJson) return 'no-manifest';
    const manifest = storedDeployManifest.parse(JSON.parse(manifestJson));
    const modules = await deps.fetchModules(script.deploymentRef);
    const module = modules.find((m) => m.name === PLATFORM_ENTRY_MODULE);
    if (!module) return 'no-entry';
    const { streamMarker: _assumed, mcpLineCaller: _assumedToo, ...entry } = wireEntryOf({ entry: manifest.entry, modules });
    if (entry.envelope === null) return 'no-entry';
    // The entry this script carries, which may predate the one an upload gives now: its version, and
    // whether it verifies the stream marker, are read from its own text, never assumed (K-66, RFC §3.6).
    // Its up-calls are read from the modules it runs.
    const streamMarker = wireEntryStreamMarkerOf(module.content);
    const envelope = wireEntryEnvelopeOf(module.content);
    // The MCP line's caller row (#4159), likewise: only an entry that verifies version 2 can admit it.
    const mcpLineCaller = envelope === 2 ? wireEntryMcpLineCallerOf(module.content) : undefined;
    return {
      ...entry,
      envelope,
      ...(streamMarker ? { streamMarker } : {}),
      ...(mcpLineCaller ? { mcpLineCaller } : {}),
      upCalls: wireUpCallsOf(modules),
      ...(await wirePlatformHostOf({ entry: manifest.entry, modules })),
    };
  };

  const walkOne = async (script: InventoryScript): Promise<WireWalkScript> => {
    const stored = (await recordsOf(script.vertical)).get(script.deploymentRef);
    const wasHeld = stored?.record.walkHold !== undefined;
    const base = { deploymentRef: script.deploymentRef, vertical: script.vertical, versionId: script.versionId, kind: script.kind };
    if (wasHeld && !release.has(script.deploymentRef)) return { ...base, action: 'held' };
    /** A failure: reported, and recorded as an operational failure when the pass applies (a dry run attempts nothing). */
    const failed = (reason: string, message: string, extra: Partial<WireWalkScript> = {}): WireWalkScript => {
      if (input.apply) {
        deps.fail({ vertical: script.vertical, version: script.versionId, stage: reason, message: `the wire walk did not bring '${script.deploymentRef}' current: ${message}` });
      }
      return { ...base, action: 'failed', reason, ...extra };
    };
    /**
     * Mark the script held: a script the walk wrote and could not confirm is never left without one.
     * It holds the record as it stands now, read again (an upload's record written during the pass
     * included, which the hold keeps and marks), or, with none, a record that claims no lists
     * (`unverified`). It keeps the first `WALK_HOLD_BINDINGS_MAX` binding names and counts the rest.
     * A write that fails is tried once more; answers whether the hold was written, and the failure the
     * walk reports says so when it was not.
     */
    const hold = async (entry: WireEntry, reason: 'verify' | 'serve-in-flight', bindings: readonly string[]): Promise<boolean> => {
      const once = async () => {
        const latest = (await recordsBy(script.vertical)).get(script.deploymentRef);
        const known: WireAuthRecord = latest
          ? (({ walkHold: _previous, ...rest }) => rest)(latest.record)
          : { ...entry, state: 'legacy-only', audience: null, routerKids: [], platformKids: [], withheld: 'unverified' };
        const kept = bindings.slice(0, WALK_HOLD_BINDINGS_MAX);
        const more = bindings.length - kept.length;
        const walkHold = { reason, bindings: [...kept], ...(more > 0 ? { more } : {}), at: instant.parse(now().toISOString()) };
        // Under the version the record it marks names: an upload's record keeps its upload's version.
        await record(script, { ...known, walkHold }, latest ? latest.versionId : script.versionId);
      };
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await once();
          return true;
        } catch {
          // Tried once more, then reported.
        }
      }
      return false;
    };
    /** Binding names for a person to read: the first `WALK_HOLD_BINDINGS_MAX`, and how many more. */
    const named = (bindings: readonly string[]) =>
      bindings.length > WALK_HOLD_BINDINGS_MAX
        ? `${bindings.slice(0, WALK_HOLD_BINDINGS_MAX).join(', ')} and ${bindings.length - WALK_HOLD_BINDINGS_MAX} more`
        : bindings.join(', ');
    /**
     * The first `TYPES_NOTED` differing names' binding types, expected against read, so a person can tell
     * a binding whose type changed (a secret, say) from one with another value. Never a value.
     */
    const typesNote = (types: readonly WireBindingTypes[]) => {
      const list = (x: readonly string[]) => (x.length > 0 ? x.join('+') : 'none');
      const noted = types
        .slice(0, TYPES_NOTED)
        .map((t) => (list(t.expected) === list(t.read) ? `${t.name} ${list(t.read)}, another value` : `${t.name} expected ${list(t.expected)}, read ${list(t.read)}`))
        .join('; ');
      return types.length > TYPES_NOTED ? `${noted}; and ${types.length - TYPES_NOTED} more` : noted;
    };
    /** What a script's settings say against what it would be given, where they differ: states, a script name and key ids. */
    const differsNote = (carries: WireSettingsCarried | null, gives: WireSettingsCarried) => {
      if (!carries) return 'its wire settings are missing or cannot be read as an upload gives them';
      const said = (x: string | null | readonly string[]) => (x === null || x.length === 0 ? 'none' : typeof x === 'string' ? x : x.join(' '));
      const parts = ([['state', 'state'], ['audience', 'audience'], ['router keys', 'routerKids'], ['platform keys', 'platformKids']] as const)
        .filter(([, k]) => said(carries[k]) !== said(gives[k]))
        .map(([label, k]) => `${label} ${said(carries[k])}, would be given ${said(gives[k])}`);
      return parts.length > 0 ? `it carries ${parts.join('; ')}` : 'it carries the same state, audience and keys, written differently';
    };
    const holdNote = (held: boolean) => (held ? 'held until a person looks' : 'and the hold itself could not be written: look at it now');

    try {
      // A walk changes no code and no secret, so what the record says about the bundle, its up-calls
      // included, is carried, and so are Q10's per-deployment values the script holds.
      let entry: WireEntry | null = stored
        ? {
            envelope: stored.record.envelope,
            entrySkipped: stored.record.entrySkipped,
            ...(stored.record.streamMarker ? { streamMarker: stored.record.streamMarker } : {}),
            ...(stored.record.nonceStore ? { nonceStore: stored.record.nonceStore } : {}),
            ...(stored.record.mcpLineCaller ? { mcpLineCaller: stored.record.mcpLineCaller } : {}),
            ...(stored.record.upCalls ? { upCalls: stored.record.upCalls } : {}),
            ...(stored.record.perDeployment ? { perDeployment: stored.record.perDeployment } : {}),
            ...(stored.record.platformHost ? { platformHost: stored.record.platformHost } : {}),
          }
        : null;
      if (!entry) {
        // No record: an upload from before records existed, or one whose record was not written. The
        // settings decide whether it needs reading at all; whether it carries the entry needs its bundle.
        const probe = await wireUploadGiven(settings, { vertical: script.vertical, deploymentRef: script.deploymentRef, entry: { envelope: 1, entrySkipped: null } });
        if (probe.bindings.length === 0) return { ...base, action: 'unrecorded' };
        const read = await entryOf(script);
        if (read === 'unreadable') return failed('entry-unknown', 'no record, and nothing to read its entry with');
        // It runs without the platform's entry, so nothing in it verifies: it is not given lists, nor
        // recorded as verifying. Pushing it again wraps it. One with no stored manifest is left alone the
        // same way: every pass would answer the same for it, so it is named and not filed as a failure.
        if (read === 'no-entry' || read === 'no-manifest') return { ...base, action: 'skipped', reason: read };
        entry = read;
      }
      const countHolds = deps.downChannel?.give === 'signed-only' && stored?.record.state !== 'signed-only' ? ((await deps.scriptHolds?.(script)) ?? []) : [];
      const given = await wireUploadGiven(settings, { vertical: script.vertical, deploymentRef: script.deploymentRef, entry }, deps.downChannel, countHolds);
      const heldNote = given.signedOnlyHeld ? { signedOnlyHeld: given.signedOnlyHeld } : {};
      // Refused settings give nothing, and nothing is not a withdrawal to write: the route refuses such a
      // pass before it starts, and a script never acts on one here either.
      // The route refuses a pass under refused settings before it starts, so what is refused here is
      // this script alone (its name is not one the lists can be given as an audience).
      if (given.refusal !== null) return failed('settings-refused', `the lists are refused for this script (${given.refusal}): nothing was written`);
      // Q10: a script holding per-deployment values refuses every request no envelope proves, so its
      // lists are never withdrawn by a walk. An upload with the shared credentials comes first.
      if (entry.perDeployment && given.record.withheld !== null) {
        return failed('per-deployment', 'it holds per-deployment values, and withdrawing its lists would refuse every request it serves: upload it again with the shared credentials first');
      }
      if (!input.confirm && stored && !stored.record.walkHold && carriesAlready(stored.record, given.record)) return { ...base, action: 'current', ...heldNote };

      let outcome: WireSettingsOutcome;
      try {
        outcome = await applyWireSettings(
          api,
          script.deploymentRef,
          given.bindings.map((b) => ({ name: b.name, text: b.text })),
          {
            apply: input.apply,
            identity: { vertical: script.vertical, ...(script.kind === 'version' && script.versionId !== null ? { versionId: script.versionId } : {}) },
            ...(script.kind === 'serving' && script.versionId !== null
              ? {
                  servedVersion: script.versionId,
                  servedVersionAfter: () => servedVersionOf(admin, actor, script),
                }
              : {}),
          },
        );
      } catch (error) {
        // The settings API's own messages name the script and a status, never a value.
        return failed('settings', error instanceof Error ? error.message : 'the settings call failed');
      }
      switch (outcome.outcome) {
        case 'would-change':
          return { ...base, action: 'would-change', changes: outcome.changes, ...heldNote };
        case 'unchanged':
        case 'updated': {
          if (input.apply) {
            try {
              await record(script, given.record);
            } catch {
              return failed('record', 'its settings are current, but its record was not written');
            }
          }
          return outcome.outcome === 'updated' ? { ...base, action: 'updated', changes: outcome.changes, ...heldNote } : { ...base, action: 'unchanged', ...heldNote };
        }
        case 'unidentified':
          // Nothing was written, and a held script stays held: what was read is not vouched for as
          // this script's own, and a write sends back what was read.
          return failed(
            'unidentified',
            "its settings read as no script's or as another's (an empty list, no SUBSTRAT_VERTICAL or SUBSTRAT_VERSION_ID, or one naming another script): nothing was written; a person reads its bindings, then pushes it again or releases it",
          );
        case 'secret-held':
          // Nothing was written: writing the setting as plain text would replace the secret.
          return failed(
            'secret-held',
            `it holds ${named(outcome.bindings)} as a secret binding, which the walk never writes over: nothing was written; a person removes the secret, then walks again`,
          );
        case 'props-unread': {
          // Nothing was written: the write sends back what was read, and these would lose their props. What the
          // script carries is known all the same, so an applied pass records that, and the readiness report reads
          // a confirmed record that is out of date rather than one nobody can vouch for. A held script stays held.
          const { carried, changes } = outcome;
          const { state, audience, routerKids, platformKids } = given.record;
          let recorded = false;
          if (input.apply && carried && !wasHeld) {
            try {
              await record(script, { ...entry, ...carried, withheld: null });
              recorded = true;
            } catch {
              // Said in the answer: the record stays as it was, and unconfirmed.
            }
          }
          const gives = { state, audience, routerKids, platformKids };
          return failed(
            'props-unread',
            `${differsNote(carried, gives)}${stored && carriesAlready(stored.record, given.record) ? ', though its record said it was current' : ''}; its settings read ${named(outcome.bindings)} without the props its upload gave them, so a write would send them back without them and every call over them would be refused: nothing was written; push it again to change its settings`,
            { changes, differs: { carries: carried, gives, recorded } },
          );
        }
        case 'concurrent-change':
          return failed('concurrent-change', `its bindings changed between reads ${CONCURRENT_RETRIES} times; nothing was written`);
        case 'serve-in-flight': {
          if (!outcome.written) return failed('serve-in-flight', 'it does not run the version the directory says it serves; nothing was written: promote again, then walk');
          const held = await hold(entry, 'serve-in-flight', []);
          return failed(
            'serve-in-flight',
            `the served version moved while it was updated, ${holdNote(held)}; ${held ? 'promote again, then release it' : 'promote again'}`,
            held ? { held: true } : {},
          );
        }
        case 'verify': {
          const held = await hold(entry, 'verify', outcome.bindings);
          return failed(
            'verify',
            `after its update, these bindings read differently: ${named(outcome.bindings)}; ${holdNote(held)}; their types: ${typesNote(outcome.types)}`,
            {
              bindings: outcome.bindings.slice(0, WALK_HOLD_BINDINGS_MAX),
              ...(outcome.bindings.length > WALK_HOLD_BINDINGS_MAX ? { more: outcome.bindings.length - WALK_HOLD_BINDINGS_MAX } : {}),
              ...(held ? { held: true as const } : {}),
            },
          );
        }
      }
    } catch {
      // A read for this one script (its stored manifest, its modules) failed. Its text is not echoed:
      // nothing here vouches that it carries no value.
      return failed('entry-unknown', 'its stored manifest or its modules could not be read');
    }
  };

  /**
   * One script, and whether a person's release of it took: only a script that was held and came out
   * current (its fresh record, with no hold, written) is `released`; one that failed again stays held.
   */
  const walkReleasing = async (script: InventoryScript): Promise<WireWalkScript> => {
    const result = await walkOne(script);
    const wasHeld = (await recordsOf(script.vertical)).get(script.deploymentRef)?.record.walkHold !== undefined;
    const current = result.action === 'updated' || result.action === 'unchanged';
    return wasHeld && release.has(script.deploymentRef) && current ? { ...result, released: true } : result;
  };

  const scripts = input.sink ?? [];
  const next = await wireInventoryPass(wireInventory(admin, actor, input.cursor), input.limit, walkReleasing, scripts);
  return { apply: input.apply, from: input.cursor ? cursorText(input.cursor.vertical, input.cursor.after) : null, next, scripts };
}

/** What one listing of the fleet may spend: directory calls, time and scripts. What costs is the calls, which follow scopes per app, not scripts. */
export interface WireFleetLimits {
  readonly calls: number;
  readonly ms: number;
  readonly scripts: number;
}
/**
 * What a directory call costs on the hosted host: the call itself, and the access-log row it records for the actor, which
 * is a second call that writes. A listing of N directory calls is up to 2N subrequests and N rows written.
 */
export const WIRE_FLEET_RPCS_PER_CALL = 2;

/**
 * A request may make 10,000 subrequests by default (Cloudflare's documentation, Workers limits), and the worker's
 * configuration sets no other. The readiness page spends its own beside the list: the log store's counts (two queries an
 * hour of the window), the faults, the page's scripts, a few hundred at most. So the calls are bound to 1500: up to 3000
 * subrequests and 1500 access rows written for one listing, kept a few minutes with the counts. The time (20 s) is
 * untested against real latency and may be the one that binds; both fail closed. The calls grow with the apps (about
 * three each), and with the scripts a scope runs that no other holds, not with the scopes.
 */
export const WIRE_FLEET_LIMITS: WireFleetLimits = { calls: 1500, ms: 20_000, scripts: 2000 };

/**
 * The names of every live script of this environment's directory, as the walk reaches them: the fleet a log line is told
 * apart from. The listing walks the whole directory, so it is bounded by what it spends: past a limit it throws
 * `WireFleetTooLarge`, and what is judged on the fleet reads as unread.
 */
export async function wireFleetScriptNames(
  admin: HostAdmin,
  actor: PlatformActorId,
  limits: WireFleetLimits = WIRE_FLEET_LIMITS,
  now: () => number = Date.now,
): Promise<ReadonlySet<string>> {
  const started = now();
  let calls = 0;
  const check = () => {
    if (calls > limits.calls) throw new WireFleetTooLarge('calls');
    if (now() - started > limits.ms) throw new WireFleetTooLarge('time');
  };
  // Every directory call the walk makes passes through here.
  const counting = new Proxy(admin, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        calls += 1;
        check();
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  const names = new Set<string>();
  for await (const script of wireInventory(counting, actor, null)) {
    names.add(script.deploymentRef);
    if (names.size > limits.scripts) throw new WireFleetTooLarge('scripts');
    check();
  }
  return names;
}
