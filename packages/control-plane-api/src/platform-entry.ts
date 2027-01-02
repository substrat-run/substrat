/**
 * The platform stamps every request a vertical serves (#1893).
 *
 * A vertical's tenant-facing logs are the one line `invocationLog` writes per request —
 * and for a year that line existed only when the vertical remembered to mount the
 * middleware first on its app. Boundary-lint R10 and a push warning made forgetting loud;
 * neither made it impossible, and a vertical that forgot served an empty Logs view that
 * read as "no traffic". So the platform no longer asks: at upload it puts its own entry
 * module in front of the bundle's, and that module wraps the vertical's default export
 * with vertical-host's `withInvocationLog`.
 *
 * Three facts about bundles decide the shape:
 *
 * - **A bundle that mounts the middleware too is fine.** A current middleware
 *   finds the platform's stamp on the request and steps aside, so the request is logged
 *   once, and the operation route still writes its record onto the one line.
 * - **An older one does not know to step aside**, so wrapping it would log every request
 *   twice. A bundle that writes the line itself (it carries the line's marker) but not the
 *   shared stamp registry is uploaded as it is: it already logs, and re-pushing on a
 *   current vertical-host is what moves it over.
 * - **The archive script is the bundle store** that promote and backout re-upload from, so
 *   a re-served bundle already holds a platform entry. It is replaced with the current
 *   one, never stacked: the manifest's `entry` is always the vertical's own module.
 *
 * The entry is also how the platform supplies a scope sweeper (#1902). A version that
 * declares schedules needs a `defineScopeSweeperDO` class exported from its main module, or
 * the schedules never fire on a hosted deploy (#1646) — a second rule every vertical had to
 * remember. Now one that brings none is given the platform's, re-exported from this entry;
 * `platformSweeperDecision` says when, from the push's declaration alone, and the version
 * keeps that answer for every later upload.
 */
import {
  PLATFORM_BROKER_BINDING,
  kernelScopeOf,
  type PlatformActorId,
  type Scope,
  type ScopeStatus,
  PLATFORM_BROKER_CLASS,
  PLATFORM_BROKER_FACET_KEY,
  PLATFORM_BROKER_TWO_FORMS_KEY,
  PLATFORM_BROKER_FACET_MODULE,
  PLATFORM_BROKER_SWEEP_HANDOFF_MARK,
  PLATFORM_LAKE_PRUNE_ASK_MARK,
  PLATFORM_LAKE_PRUNE_HANDOFF_MARK,
  PLATFORM_LAKE_PRUNE_JUDGED_MARK,
  PLATFORM_DELIVERY_BROKER_KEY,
  PLATFORM_FACET_EGRESS_ENTRYPOINT,
  PLATFORM_HOST_DATA_MODULE,
  PLATFORM_HOST_DATA_VERSION,
  PLATFORM_HOST_MODULE,
  PLATFORM_PASS_BOX_CLASS,
  PLATFORM_PASS_DOOR_ENTRYPOINT,
  PLATFORM_PASS_EGRESS_ENTRYPOINT,
  PLATFORM_PASSES_BINDING,
  PLATFORM_PASSES_MODULE,
  PLATFORM_SCOPE_FACET_KEY,
  PLATFORM_SELF_VISIT_MARK,
  PLATFORM_SCOPE_FACET_MODULE,
  PLATFORM_SCOPE_LOADER_BINDING,
  PLATFORM_ROUTES_DOOR_KEY,
  PLATFORM_ROUTES_FACET_MODULE,
  PLATFORM_PLUGIN_FACET_MODULE,
  PLATFORM_PLUGIN_FACTS_MODULE,
  PLATFORM_PLUGIN_SCOPE_CLASS,
  PLATFORM_PLUGIN_SCOPE_KEY,
  PLATFORM_PLUGIN_TEXT_MODULE,
  PLATFORM_PLUGINS_KEY,
  PLUGIN_SCOPE_BINDING,
  PLUGIN_INSIDE_MODULES,
  pluginFacts,
  pluginInsideProblems,
  SCOPE_DUE_HOST_KEY,
  SUPERVISED_SCOPE_CLASS,
  PLATFORM_SWEEPER_BINDING,
  PLATFORM_SWEEPER_CLASS,
  PLATFORM_SWEEPER_VAR,
  PLATFORM_SWEEP_HOST_KEY,
  platformHostBuildState,
  sweeperConflict,
  type DeployManifest,
  type PlatformHostBuild,
  type PlatformHostBuildState,
  type PluginRelease,
} from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import type { VerticalBundle } from './deploy.js';
import { runningVersionOf } from './platform-scope-stores.js';
import {
  PLATFORM_ENTRY_ALS_FALLBACK,
  PLATFORM_ENTRY_ALS_IMPORT,
  PLATFORM_ENTRY_MODULE,
  PLATFORM_ENTRY_PLACEHOLDER,
  PLATFORM_ENTRY_SOURCE,
  PLATFORM_FACET_EGRESS_MODULE,
  PLATFORM_FACET_EGRESS_SOURCE,
  PLATFORM_IDENTITY_BINDING,
  PLATFORM_IDENTITY_CLASS,
  PLATFORM_IDENTITY_SOURCE,
  PLATFORM_SWEEPER_MODULE,
  PLATFORM_SWEEPER_SOURCE,
  PLATFORM_BROKER_MODULE,
  PLATFORM_BROKER_SOURCE,
  PLATFORM_PASS_BOX_MODULE,
  PLATFORM_PASS_BOX_SOURCE,
  PLATFORM_ROUTES_COMPATIBILITY,
  PLATFORM_ROUTES_MODULE,
  PLATFORM_ROUTES_SOURCE,
} from './platform-entry.generated.js';

export {
  PLATFORM_BROKER_MODULE,
  PLATFORM_ENTRY_MODULE,
  PLATFORM_FACET_EGRESS_MODULE,
  PLATFORM_PASS_BOX_MODULE,
  PLATFORM_ROUTES_MODULE,
  PLATFORM_SWEEPER_MODULE,
};

/**
 * The identity store's module, in front of a bundle that binds the store. Known by name one release before
 * the first upload carried it: a release that does not know the name counts the module as the app's own.
 */
export const PLATFORM_IDENTITY_MODULE = 'substrat-platform-identity.js';

/** The modules the uploader adds to a bundle; an archive script read back carries them too. */
export const PLATFORM_MODULES: ReadonlySet<string> = new Set([
  PLATFORM_ENTRY_MODULE,
  PLATFORM_SWEEPER_MODULE,
  PLATFORM_BROKER_MODULE,
  PLATFORM_PASS_BOX_MODULE,
  PLATFORM_ROUTES_MODULE,
  PLATFORM_FACET_EGRESS_MODULE,
  PLATFORM_IDENTITY_MODULE,
  PLATFORM_PLUGIN_TEXT_MODULE,
]);

/** A module's name as a path from the script root, lower-cased: `./x.js`, `a/../X.js` and `x.js` are one name. */
const modulePathOf = (name: string): string => {
  const path: string[] = [];
  for (const part of name.replaceAll('\\', '/').split('/')) {
    if (part === '..') path.pop();
    else if (part !== '' && part !== '.') path.push(part);
  }
  return path.join('/').toLowerCase();
};

/** The first of these names that is reserved for a module the platform adds, however it is spelled. */
export const reservedModuleName = (names: Iterable<string>): string | undefined => {
  for (const name of names) if (PLATFORM_MODULES.has(modulePathOf(name))) return name;
  return undefined;
};

/**
 * A module of the app's own under a reserved name, in a bundle read back from its script. The uploader adds
 * its modules under the exact names and only where the platform's entry wraps the bundle, so a reserved name
 * spelled another way is the app's own, and so is any reserved name in a bundle the entry does not wrap.
 */
export const ownReservedModule = (bundle: Pick<VerticalBundle, 'entry' | 'modules'>): string | undefined => {
  const wrapped = platformEntrySkipReason(bundle) === undefined;
  return bundle.modules.find((m) => reservedModuleName([m.name]) !== undefined && !(wrapped && PLATFORM_MODULES.has(m.name)))?.name;
};

/** The line `invocationLog` writes, as it appears in any build: `substrat:"invocation"`. */
const WRITES_THE_LINE = /substrat['"]?\s*:\s*["']invocation["']/;
/** The registry a current middleware shares with the platform's copy. */
const SHARES_THE_STAMP = 'substrat.invocation-stamp';

const isScript = (m: VerticalBundle['modules'][number]) =>
  m.contentType.includes('javascript') || /\.(m?js|cjs)$/.test(m.name);

/**
 * The modules a release carries as text: the facets of a supervised release (#3466), a scope's, its
 * broker's and its routes' (25d A), the app's data a platform host release reads (RFC §6.4), and what a
 * plugin's release carries for its host's script (D-84), which its own never imports.
 */
const TEXT_MODULES: ReadonlySet<string> = new Set([
  PLATFORM_SCOPE_FACET_MODULE,
  PLATFORM_BROKER_FACET_MODULE,
  PLATFORM_ROUTES_FACET_MODULE,
  PLATFORM_HOST_DATA_MODULE,
  ...PLUGIN_INSIDE_MODULES,
]);

/**
 * The text of each of the vertical's OWN script modules — never ours, never an asset, and never a
 * supervised scope's or broker's facet (#3466) or a platform host's data, which the script holds as
 * text, by name too, since a copy read back from the archive with no type would otherwise pass for script.
 */
export function* ownScripts(bundle: Pick<VerticalBundle, 'modules'>): Generator<string> {
  const decoder = new TextDecoder();
  for (const m of bundle.modules) {
    if (!PLATFORM_MODULES.has(m.name) && !TEXT_MODULES.has(m.name) && isScript(m)) yield decoder.decode(m.content);
  }
}

/**
 * Why a bundle is uploaded without the platform's entry, or `undefined` when it gets one.
 * Exported for the upload's own tests and for anyone asking why a script is not wrapped.
 *
 * Asked again of every bundle read back from its script, where the answer must be the one its upload got:
 * `ownReservedModule` takes the platform's modules in a bundle this skips for the app's own. A change that
 * skips a bundle wrapped before it stops every stored version of that shape from being uploaded again.
 */
export function platformEntrySkipReason(bundle: Pick<VerticalBundle, 'entry' | 'modules'>): string | undefined {
  if (bundle.entry === PLATFORM_ENTRY_MODULE) {
    return 'the bundle names the platform entry as its own, so the app entry it wraps is unknown';
  }
  if (!bundle.modules.some((m) => m.name === bundle.entry)) return 'the bundle holds no module named by its entry';
  let writes = false;
  let shares = false;
  for (const text of ownScripts(bundle)) {
    writes ||= WRITES_THE_LINE.test(text);
    shares ||= text.includes(SHARES_THE_STAMP);
    if (writes && shares) break; // a current middleware: nothing further could change the answer
  }
  if (writes && !shares) return 'the bundle writes the invocation line with a kernel that predates the platform stamp';
  return undefined;
}

/**
 * Whether any of the vertical's own script modules carries the scope-host registry key (#1646).
 *
 * This does not contradict "the bundle's bytes are deliberately not consulted" below. That rule
 * is about IDENTITY: which class is a sweeper, which no export name or minified method says
 * reliably, so it comes from the push's declaration. This is about REGISTRATION: the supplied
 * sweeper runs the host `mountPlatformSurface` puts under `Symbol.for(PLATFORM_SWEEP_HOST_KEY)`,
 * and that key is a string literal every build keeps — the same kind of fact as
 * `SHARES_THE_STAMP` above. A bundler drops it with the registration itself, so a bundle on a
 * vertical-host that predates it, or one that never mounts `mountPlatformSurface`, has none.
 * Such a bundle's roster is never filled either, so its supplied sweeper would never arm and
 * never log: the schedules would go unrun with no error anywhere, which is #1646 itself.
 * The CLI refuses the same case from the installed package (`platformCanSupplySweeper`), but only
 * when it can find it, only without `--allow-unswept-schedules`, and only from a CLI that has the
 * check — so the push route is where it holds for every push.
 */
export function registersScopeHost(bundle: Pick<VerticalBundle, 'modules'>): boolean {
  for (const text of ownScripts(bundle)) if (text.includes(PLATFORM_SWEEP_HOST_KEY)) return true;
  return false;
}

/**
 * Whether the platform supplies a version's scope sweeper (#1902) — decided ONCE, by the push
 * route, from what the push DECLARED (`schedules`, `sweeperClasses`, `bindings`), and recorded
 * with the version (the stored manifest's `platformSweeper`). Every later upload of the version
 * — promote, re-serve, backout — reuses the record rather than calling this again, so a refusal
 * can only ever stop a push, never the promotion or rollback of a version that was accepted, and
 * a version pushed before the decision existed keeps exactly what it had.
 *
 * Why it is the sweeper's names (`SweeperDO` bound as `SWEEPER`) that the platform takes:
 * they are what the template and both hosted demos exported by hand, so a vertical that drops
 * its own keeps the same Durable Object namespace on its serving script — the same singleton,
 * its roster and its armed alarm — and the in-place migration delta is empty. Any other name
 * would be a class rename, which is a migration the uploader does not write.
 *
 * The wiring is judged by contracts' `sweeperConflict`, the rule `substrat push` checks too.
 * The bundle's bytes are deliberately not consulted for it: an export's name, or a method name
 * inside a minified build, says nothing reliable about which class is a sweeper. A push from a
 * CLI that predates `sweeperClasses` falls back to the convention — `SWEEPER` bound to
 * `SweeperDO` is the vertical's own, neither name bound means it has none — and refuses the
 * half-matches it cannot tell apart, rather than guessing either way: a wrong "it has one"
 * leaves the schedules unrun, and a wrong "it has none" runs them twice. Last, a bundle the
 * platform entry would not wrap (`platformEntrySkipReason`) cannot carry the sweeper the entry
 * re-exports, and recording "supplied" for it would be a lie every later upload repeats — and
 * neither can a bundle that registers no scope host for that sweeper to run
 * (`registersScopeHost`, #1646).
 */
export function platformSweeperDecision(
  /** The push's manifest, or the part of it the decision reads: only whether it declares schedules. */
  declared: { schedules?: readonly unknown[]; bindings: DeployManifest['bindings']; sweeperClasses?: string[] },
  bundle: Pick<VerticalBundle, 'entry' | 'modules'>,
): { supply: boolean } | { refuse: string } {
  if (!declared.schedules?.length) return { supply: false };
  const refuse = (why: string) => ({ refuse: `cannot run this version's declared schedules: ${why}` });
  // Bindings, not `doClasses`: a class stays in a config's migration history after its export
  // is deleted (migrations are append-only), and only a binding is a live use of a name.
  const wiring = {
    boundClassNames: declared.bindings.filter((b) => b.type === 'durable_object_namespace').map((b) => b.class_name),
    boundBindingNames: declared.bindings.map((b) => b.name),
  };
  const own = declared.sweeperClasses;
  if (own) {
    const conflict = sweeperConflict(own, wiring);
    if (conflict?.kind === 'own-unbound') {
      return refuse(
        `the worker entry exports its own sweeper (${own.join(', ')}), but no Durable Object binding names ` +
          `that class, so Cloudflare never instantiates it and its alarm never runs. Bind it as a store, ` +
          `or delete it and let the platform supply one`,
      );
    }
    if (conflict) {
      return refuse(
        `the platform supplies a sweeper as class '${PLATFORM_SWEEPER_CLASS}' bound to '${PLATFORM_SWEEPER_BINDING}', and ` +
          `this version already binds ${conflict.kind === 'binding-taken' ? `the name '${PLATFORM_SWEEPER_BINDING}'` : `the class '${PLATFORM_SWEEPER_CLASS}'`} ` +
          `to something that is not a defineScopeSweeperDO class. If it is a sweeper you have since deleted, drop ` +
          `its binding — the platform adds its own — and otherwise rename it`,
      );
    }
    if (own.length > 0) return { supply: false };
  } else {
    // A CLI from before `sweeperClasses`: the convention is all there is to read.
    const byName = declared.bindings.find((b) => b.name === PLATFORM_SWEEPER_BINDING);
    if (byName?.type === 'durable_object_namespace' && byName.class_name === PLATFORM_SWEEPER_CLASS) {
      return { supply: false };
    }
    const conflict = sweeperConflict([], wiring);
    if (conflict) {
      return refuse(
        `this push carries no sweeperClasses (its CLI predates them), and its config binds ` +
          `${conflict.kind === 'binding-taken' ? `the name '${PLATFORM_SWEEPER_BINDING}' to another class` : `the class '${PLATFORM_SWEEPER_CLASS}' under another name`}, ` +
          `so whether it brings its own sweeper cannot be told. Push again with a current @substrat-run/cli`,
      );
    }
  }
  const skip = platformEntrySkipReason(bundle);
  if (skip !== undefined) {
    return refuse(
      `the platform supplies a sweeper through its entry module, and this bundle cannot take one (${skip}). ` +
        `Update @substrat-run/kernel and @substrat-run/vertical-host, or export your own sweeper`,
    );
  }
  if (!registersScopeHost(bundle)) {
    return refuse(
      `the platform supplies a sweeper that runs the scope host your mountPlatformSurface registers, and this ` +
        `bundle registers none — its @substrat-run/vertical-host predates that registration, or the worker never ` +
        `mounts mountPlatformSurface. Update @substrat-run/vertical-host, or export your own defineScopeSweeperDO ` +
        `class bound as a store`,
    );
  }
  return { supply: true };
}

/**
 * K-69: whether a version's scopes can run all of their recurring work with no sweeper, decided once at push and
 * recorded with the version (`platformSelfVisit`): the mark their adapter-cloudflare writes, and the host they run
 * it with. Looked for in the scope's facet too: behind a supervisor, the class that visits itself is there.
 */
export function platformSelfVisitDecision(bundle: Pick<VerticalBundle, 'modules'>): boolean {
  if (!registersScopeHost(bundle)) return false;
  for (const text of ownScripts(bundle)) if (text.includes(PLATFORM_SELF_VISIT_MARK)) return true;
  const facet = bundle.modules.find((m) => m.name === PLATFORM_SCOPE_FACET_MODULE);
  return facet !== undefined && new TextDecoder().decode(facet.content).includes(PLATFORM_SELF_VISIT_MARK);
}

/**
 * K-69: whether a sweeper passes the scopes of a stored version: the platform's, or one the app brought. `retired`: the
 * setting retires this app's (`VERTICAL_SWEEP_NET=retired:`), which stands one down only in a build whose scopes can visit
 * themselves. An older build's passes on, and its silence is a fault.
 */
export function hasSweeper(stored: {
  platformSelfVisit?: boolean | undefined;
  platformSweeper?: boolean | undefined;
  sweeperClasses?: readonly string[] | undefined;
  bindings: readonly { readonly name: string }[];
}, retired = false): boolean {
  if (retired && stored.platformSelfVisit === true) return false;
  return stored.platformSweeper === true || (stored.sweeperClasses?.length ?? 0) > 0 || stored.bindings.some((b) => b.name === PLATFORM_SWEEPER_BINDING);
}

/**
 * Whether the platform supplies a version's delivery broker (K-74, A5, #3471) — decided once, by the
 * push route, and recorded with the version (`platformBroker`), as the sweeper's decision is. Never
 * a refusal: a version that cannot take the platform's broker simply gets none, and its scopes hand
 * off nothing, which is the drain-only world it was built for. It is supplied when:
 *
 * - the platform entry wraps the bundle (it re-exports the class);
 * - the bundle registers a broker for the class to forward to: its adapter-cloudflare's
 *   `defineScopeDO` registers one under `PLATFORM_DELIVERY_BROKER_KEY`, a string every build keeps.
 *   A bundle without it (an older kernel) has scopes that never hand off, so a broker would only be a
 *   class nobody calls;
 * - and the version binds neither the binding name nor the class name itself: a vertical that brings
 *   its own broker keeps it.
 */
export function platformBrokerDecision(
  declared: { bindings: DeployManifest['bindings'] },
  bundle: Pick<VerticalBundle, 'entry' | 'modules'>,
): { supply: boolean } {
  if (declared.bindings.some((b) => b.name === PLATFORM_BROKER_BINDING)) return { supply: false };
  if (declared.bindings.some((b) => b.type === 'durable_object_namespace' && b.class_name === PLATFORM_BROKER_CLASS)) return { supply: false };
  if (platformEntrySkipReason(bundle) !== undefined) return { supply: false };
  for (const text of ownScripts(bundle)) if (text.includes(PLATFORM_DELIVERY_BROKER_KEY)) return { supply: true };
  return { supply: false };
}

/**
 * K-74, G (#3473): whether a version's scopes hand a sweeper's report to their broker (#4281), decided
 * once at push and recorded with the version (`platformBrokerSweepHandOff`), as `platformBroker` is.
 * Only a version supplied the broker can, and only one whose scope object carries
 * {@link PLATFORM_BROKER_SWEEP_HANDOFF_MARK}: an older adapter-cloudflare writes a sweeper's report
 * with no wake and no handoff, so with the drain retired that report would reach nobody. Never a
 * refusal: such a version keeps the drain.
 */
export function platformBrokerSweepHandOffDecision(
  broker: { supply: boolean },
  bundle: Pick<VerticalBundle, 'modules'>,
): { supply: boolean } {
  if (!broker.supply) return { supply: false };
  for (const text of ownScripts(bundle)) if (text.includes(PLATFORM_BROKER_SWEEP_HANDOFF_MARK)) return { supply: true };
  return { supply: false };
}

/**
 * Whether an upload carries a kernel scope, read from EVERY module the app uploads (the platform's own wrapper excluded) and from
 * nothing the app declares about itself. See `kernelScopeOf` in contracts: `true`, `false`, or `unknown`, which refuses.
 */
export function platformKernelScopeDecision(bundle: Pick<VerticalBundle, 'modules'>): ReturnType<typeof kernelScopeOf> {
  return kernelScopeOf(bundle.modules, PLATFORM_MODULES);
}

/** What {@link kernelScopeRunning} reads of the host. */
export interface InstallsReader {
  listScopes(actor: PlatformActorId, filter?: { vertical?: string; status?: ScopeStatus[]; limit?: number }): Promise<readonly Pick<Scope, 'tenantId' | 'vertical' | 'verticalVersionId' | 'servingRef'>[]>;
  versionManifest(actor: PlatformActorId, verticalSlug: string, versionId: string): Promise<string | null>;
  getVersion(actor: PlatformActorId, versionId: string, verticalSlug?: string): Promise<{ deploymentRef: string | null; verticalSlug?: string } | undefined>;
}

/** The most installs one check lists; a list that reaches it was cut, and is refused, never passed (accepted: an app with that many installs is refused by design). */
export const INSTALLS_READ = 200;
/** The most distinct unrecorded versions one check reads a stored bundle of; more is in doubt, and refused. */
export const BUNDLES_READ = 10;
/** Every status a scope can still hold rows in: all but the reaped tombstone. */
export const SCOPE_STATUSES_WITH_ROWS: ScopeStatus[] = ['provisioning', 'active', 'suspended', 'archiving', 'archived'];

/** Whether a version's manifest records `platformKernelScope: false`, the platform's own mark of a version with none. */
async function recordedKernelFree(admin: InstallsReader, actor: PlatformActorId, slug: string, versionId: string): Promise<boolean> {
  const json = await admin.versionManifest(actor, slug, versionId);
  const manifest: unknown = json === null ? null : JSON.parse(json);
  return manifest !== null && typeof manifest === 'object' && Reflect.get(manifest, 'platformKernelScope') === false;
}

/**
 * Why `versionId` is not KNOWN to carry no kernel scope, or `undefined` when it is: recorded `platformKernelScope: false`, or a
 * stored bundle {@link kernelScopeOf} reads as having none (an app that never had a scope, pushed before the key existed, is not
 * locked out). A missing or unreadable bundle is in doubt.
 */
async function notKnownKernelFree(
  admin: InstallsReader,
  actor: PlatformActorId,
  slug: string,
  versionId: string,
  fetchModules: ((deploymentRef: string) => Promise<VerticalBundle['modules']>) | undefined,
): Promise<string | undefined> {
  if (await recordedKernelFree(admin, actor, slug, versionId)) return undefined;
  const ref = (await admin.getVersion(actor, versionId, slug))?.deploymentRef;
  if (!ref || !fetchModules) return `version ${versionId} has no stored bundle the platform can read`;
  let verdict: ReturnType<typeof kernelScopeOf>;
  try {
    verdict = kernelScopeOf(await fetchModules(ref), PLATFORM_MODULES);
  } catch {
    return `the stored bundle of version ${versionId} could not be read`;
  }
  return verdict.kernelScope === false ? undefined : `version ${versionId}, which installs run, carries a kernel scope or could not be told apart from one`;
}

/**
 * K-74: why a version with no kernel scope may not replace what installs of `slug` run, or `undefined` when it may. Such a version
 * leaves a kernel scope's undelivered rows, and the drain's work for them, with nowhere to go, and the plane cannot see those rows
 * from here. So it is refused while any install RUNS a version not KNOWN to have none ({@link notKnownKernelFree}). Every scope
 * counts, copies and previews included (a copy's records still need the old path), in every status but `reaped`. An install on no
 * version, more than {@link BUNDLES_READ} unrecorded versions, and a list cut at {@link INSTALLS_READ} are all in doubt: refused.
 */
export async function kernelScopeRunning(
  admin: MoveGateAdmin,
  actor: PlatformActorId,
  slug: string,
  fetchModules: ((deploymentRef: string) => Promise<VerticalBundle['modules']>) | undefined,
): Promise<string | undefined> {
  const installs = await admin.listScopes(actor, { vertical: slug, status: SCOPE_STATUSES_WITH_ROWS, limit: INSTALLS_READ });
  if (installs.length >= INSTALLS_READ) return `it has ${INSTALLS_READ} or more installs, more than the platform lists at once`;
  const running = await runningVersionsOf(admin, actor, installs.map((sc) => ({ ...sc, vertical: slug })));
  return versionsNotKnownKernelFree(admin, actor, slug, running, fetchModules);
}

/**
 * Why the versions the given scopes run are not ALL known to carry no kernel scope, or `undefined`: a scope on no version, more than
 * {@link BUNDLES_READ} unrecorded versions, a missing or unreadable bundle, or a version with the scope are in doubt.
 */
export async function versionsNotKnownKernelFree(
  admin: InstallsReader,
  actor: PlatformActorId,
  slug: string,
  versionIds: readonly (string | null)[],
  fetchModules: ((deploymentRef: string) => Promise<VerticalBundle['modules']>) | undefined,
): Promise<string | undefined> {
  if (versionIds.some((id) => !id)) return 'an install runs no recorded version';
  const unrecorded: string[] = [];
  for (const id of new Set(versionIds as string[])) {
    if (!(await recordedKernelFree(admin, actor, slug, id))) unrecorded.push(id);
  }
  if (unrecorded.length > BUNDLES_READ) return `installs run ${unrecorded.length} versions with no record of a kernel scope, more than the platform reads the bundles of`;
  for (const id of unrecorded) {
    const why = await notKnownKernelFree(admin, actor, slug, id, fetchModules);
    if (why) return why;
  }
  return undefined;
}

/** What {@link kernelFreeMoveRefusal} reads of the host. */
export type MoveGateAdmin = InstallsReader & Pick<HostAdmin, 'verticalServing' | 'listEnvironments'>;

/**
 * The version each scope RUNS, in order: the serving pointer's (or an earlier major's) for a scope on a serving script, the bound one
 * for a scope on none, and for a scope on a named environment's own script the environment's (or its earlier major's), read once
 * per tenant and app. A script none of those names is `null`, which a reader treats as in doubt. The pointer is read once.
 */
export async function runningVersionsOf(
  admin: Pick<MoveGateAdmin, 'verticalServing' | 'listEnvironments'>,
  actor: PlatformActorId,
  scopes: readonly Pick<Scope, 'tenantId' | 'vertical' | 'verticalVersionId' | 'servingRef'>[],
): Promise<(string | null)[]> {
  const pointers = new Map<string, ReturnType<HostAdmin['verticalServing']>>();
  const once = { verticalServing: (a: PlatformActorId, v: string) => pointers.get(v) ?? (pointers.set(v, admin.verticalServing(a, v)), pointers.get(v)!) } as Pick<HostAdmin, 'verticalServing'>;
  const envs = new Map<string, ReturnType<HostAdmin['listEnvironments']>>();
  const out: (string | null)[] = [];
  for (const sc of scopes) {
    let id = (await runningVersionOf(once, actor, sc)).versionId;
    if (id === null && sc.servingRef && sc.vertical && sc.tenantId) {
      const key = `${sc.tenantId}/${sc.vertical}`;
      if (!envs.has(key)) envs.set(key, admin.listEnvironments(actor, sc.tenantId, sc.vertical));
      for (const e of await envs.get(key)!) {
        id = e.serving?.ref === sc.servingRef ? e.serving.versionId : (e.earlierMajors?.find((m) => m.ref === sc.servingRef)?.versionId ?? id);
        if (id !== null) break;
      }
    }
    out.push(id);
  }
  return out;
}

/**
 * K-74, the one check, asked BEFORE anything moves wherever code comes to run under scopes: a promote, a serve in place, an
 * environment's serve, a move onto a serving script (adopt-serving, adopt-major, a move to another app) and a pin. A scope on a
 * serving script runs what that script serves, and a serve re-uploads it before any bind, so a check at the bind is too late.
 * (The adapter's own rebind at a promote runs only for a version with no archive script, which is never recorded kernel-free, and a
 * provisioning path binds a scope that holds no data yet.)
 *
 * Refused when the target version is recorded as carrying no kernel scope and any of `scopes` RUNS a version not known to have
 * none: what runs is the serving pointer's version, or an earlier major's, for a scope with a serving reference
 * (`runningVersionOf`), and the bound version otherwise. A target not so recorded, and a scope already running the target, are
 * never refused here. `target.slug` is the target's app; a scope's own version is read under the scope's app.
 */
export async function kernelFreeMoveRefusal(
  admin: MoveGateAdmin,
  actor: PlatformActorId,
  target: { slug: string; versionId: string },
  scopes: readonly Pick<Scope, 'tenantId' | 'vertical' | 'verticalVersionId' | 'servingRef'>[],
  fetchModules: ((deploymentRef: string) => Promise<VerticalBundle['modules']>) | undefined,
): Promise<string | undefined> {
  if (!(await recordedKernelFree(admin, actor, target.slug, target.versionId))) return undefined;
  const byApp = new Map<string, (string | null)[]>();
  const named = scopes.filter((sc) => sc.vertical);
  const runs = await runningVersionsOf(admin, actor, named);
  named.forEach((sc, i) => {
    if (runs[i] === target.versionId) return;
    byApp.set(sc.vertical!, [...(byApp.get(sc.vertical!) ?? []), runs[i]!]);
  });
  for (const [app, ids] of byApp) {
    const why = await versionsNotKnownKernelFree(admin, actor, app, ids, fetchModules);
    if (why) {
      return `this version carries no kernel scope, but installs of this app may run one (${why}): their undelivered messages would have nowhere to go. Nothing was uploaded and nothing moved. Keep the kernel scope in this version, or retire those installs first`;
    }
  }
  return undefined;
}

/**
 * K-69 (#3540): whether a version's scopes can take the outbox prune over from the pass, decided once at
 * push and recorded with the version (`platformLakePruneHandOff`), as the sweeper's report hand-off is.
 * Only a version supplied the broker can (a scope's lake is the broker's only then), and only one whose
 * scope object carries {@link PLATFORM_LAKE_PRUNE_HANDOFF_MARK}. Never a refusal: such a version's scopes
 * stay in the pass's visits.
 */
export function platformLakePruneHandOffDecision(
  broker: { supply: boolean },
  bundle: Pick<VerticalBundle, 'modules'>,
): { supply: boolean } {
  if (!broker.supply) return { supply: false };
  for (const text of ownScripts(bundle)) if (text.includes(PLATFORM_LAKE_PRUNE_HANDOFF_MARK)) return { supply: true };
  return { supply: false };
}

/**
 * K-74: whether a version's scopes ask for their own outbox prune ({@link PLATFORM_LAKE_PRUNE_ASK_MARK}), decided once at
 * push and recorded (`platformLakePruneAsk`). Only a version supplied the broker can. Never a refusal.
 */
export function platformLakePruneAskDecision(
  broker: { supply: boolean },
  bundle: Pick<VerticalBundle, 'modules'>,
): { supply: boolean } {
  if (!broker.supply) return { supply: false };
  for (const text of ownScripts(bundle)) if (text.includes(PLATFORM_LAKE_PRUNE_ASK_MARK)) return { supply: true };
  return { supply: false };
}

/**
 * K-69 (#3540): whether a version's scopes take the prune, by the hand-over or the ask, only after their own alarm has judged
 * it once ({@link PLATFORM_LAKE_PRUNE_JUDGED_MARK}), decided once at push and recorded (`platformLakePruneJudged`). Without it
 * neither of the two above is used: the pass keeps the version's scopes. Never a refusal.
 */
export function platformLakePruneJudgedDecision(
  broker: { supply: boolean },
  bundle: Pick<VerticalBundle, 'modules'>,
): { supply: boolean } {
  if (!broker.supply) return { supply: false };
  for (const text of ownScripts(bundle)) if (text.includes(PLATFORM_LAKE_PRUNE_JUDGED_MARK)) return { supply: true };
  return { supply: false };
}

/**
 * K-74, H (#3473): where the plane requires it (`brokerHandOffRequired`), the refusal of a version
 * whose scopes would still need the drain, or undefined. The drain can be retired only once no
 * version needs it; a push of one would otherwise put its scopes back on the drain, and the census
 * (`brokerRetirementVerdict`) would never stay ready. Read from the two decisions above, so a version
 * is refused exactly where it would have been recorded without the broker or without the hand-off.
 * An issuer (`provides: ['oidc-issuer']`) runs no kernel scope and is never refused here, and neither is
 * an upload with no kernel scope at all ({@link platformKernelScopeDecision}): it has nothing to deliver.
 * That exemption covers this gate only. An upload the platform cannot tell is refused, in doubt.
 * A version accepted before the setting is never refused at a later upload: only a push asks.
 */
export function brokerHandOffRefusal(
  required: boolean,
  declared: { provides?: readonly string[]; bindings?: DeployManifest['bindings'] },
  broker: { supply: boolean },
  handOff: { supply: boolean },
  kernel: ReturnType<typeof kernelScopeOf> = { kernelScope: true },
): string | undefined {
  if (!required || declared.provides?.includes('oidc-issuer')) return undefined;
  if (kernel.kernelScope === false) return undefined;
  if (kernel.kernelScope === 'unknown') {
    return (
      'this platform could not tell whether this version carries a kernel scope, so it cannot tell whether it needs the ' +
      `platform's delivery broker (${kernel.why}). A binary module (wasm, bytes) is the usual cause: ship it as text if you can, otherwise this version is refused by design, and staff decide`
    );
  }
  if (!broker.supply) {
    const own = declared.bindings?.some((b) => b.name === PLATFORM_BROKER_BINDING || (b.type === 'durable_object_namespace' && b.class_name === PLATFORM_BROKER_CLASS));
    if (own) {
      return (
        "this version cannot take the platform's delivery broker: its worker binds a broker of its own. This platform no " +
        'longer accepts a version whose messages need the old delivery path. Remove the broker binding of your own, and push again'
      );
    }
    return (
      "this version cannot take the platform's delivery broker: its @substrat-run/adapter-cloudflare predates the " +
      'broker. This platform no longer accepts a version whose messages need the old delivery path. ' +
      'Update @substrat-run/adapter-cloudflare to 0.255.0 or later, and push again'
    );
  }
  if (!handOff.supply) {
    return (
      "this version's scopes do not hand a sweeper's report to their broker: its @substrat-run/adapter-cloudflare " +
      'predates 0.255.0. This platform no longer accepts a version whose messages need the old delivery path. ' +
      'Update @substrat-run/adapter-cloudflare to 0.255.0 or later, and push again'
    );
  }
  return undefined;
}

/**
 * K-74, H (#3473): whether a version already pushed still needs the drain, read from what its push recorded: the
 * question {@link brokerHandOffRefusal} asks of a new one, and `brokerRetirementVerdict` of a running one. A version
 * recorded as carrying no kernel scope has nothing to deliver. One whose manifest is missing or does not parse needs it, in doubt.
 * The caller leaves an issuer's app out.
 */
export async function versionNeedsDrain(admin: Pick<InstallsReader, 'versionManifest'>, actor: PlatformActorId, slug: string, versionId: string): Promise<boolean> {
  const json = await admin.versionManifest(actor, slug, versionId);
  let manifest: unknown = null;
  try {
    manifest = JSON.parse(json ?? 'null');
  } catch {
    // In doubt, as a missing one.
  }
  if (manifest === null || typeof manifest !== 'object') return true;
  const recorded = (key: string): unknown => Reflect.get(manifest, key);
  return recorded('platformKernelScope') !== false && !(recorded('platformBroker') === true && recorded('platformBrokerSweepHandOff') === true);
}

/** The kernel's launcher key (`CONTAINER_PASSES_KEY`): a bundle whose scope host reads it carries it. */
const CONTAINER_PASSES_KEY = 'substrat.container-passes';
/** The host method the supplied door calls; a class method's name survives minification. */
const SERVES_THE_DOOR = 'serveContainerPass';

/**
 * Whether the platform supplies a version's pass box (D-85, #3752). Read from the bundle itself, so
 * every upload of the version (push, promote, re-serve, backout) gives the same answer without a
 * record: the bundle carries `substrat-passes.js` exactly when `substrat push` found a job placed in
 * a container. Such a bundle is refused, never uploaded with its jobs unrunnable, when the platform
 * cannot run them:
 *
 * - the platform entry would not wrap it (it re-exports the box);
 * - its scope host is not one the box can reach: the box finds it under `SCOPE_DUE_HOST_KEY`, which
 *   a current `mountPlatformSurface` registers;
 * - or its kernel predates container passes: its host neither reads the launcher the box publishes
 *   (`CONTAINER_PASSES_KEY`) nor serves the door (`serveContainerPass`).
 */
export function platformPassesDecision(
  bundle: Pick<VerticalBundle, 'entry' | 'modules'>,
): { supply: boolean } | { refuse: string } {
  if (!bundle.modules.some((m) => m.name === PLATFORM_PASSES_MODULE)) return { supply: false };
  const refuse = (why: string) => ({ refuse: `cannot run this version's container-placed jobs: ${why}` });
  const skip = platformEntrySkipReason(bundle);
  if (skip !== undefined) return refuse(`the platform runs them through its entry module, and this bundle cannot take one (${skip})`);
  let host = false;
  let launcher = false;
  let door = false;
  for (const text of ownScripts(bundle)) {
    host ||= text.includes(SCOPE_DUE_HOST_KEY);
    launcher ||= text.includes(CONTAINER_PASSES_KEY);
    door ||= text.includes(SERVES_THE_DOOR);
  }
  if (!host) return refuse('the bundle registers no scope host for the pass box: mount mountPlatformSurface from a current @substrat-run/vertical-host');
  if (!launcher || !door) return refuse('its kernel predates container passes: update @substrat-run/kernel and @substrat-run/adapter-cloudflare');
  return { supply: true };
}

/** The content type a Text module is uploaded with: inert text the script imports as a string. */
export const TEXT_MODULE = 'text/plain';
/**
 * #3466: the Worker Loader a supervised scope's facet is loaded through. `worker_loader` is not a
 * binding a vertical may declare; the platform writes this one, as it writes the sweeper's var.
 */
const scopeLoaderBinding = { type: 'worker_loader', name: PLATFORM_SCOPE_LOADER_BINDING } as unknown as VerticalBundle['bindings'][number];

/**
 * Whether the platform uploads a version's scope facet with its loader (#3466, Track B). Read from
 * the bundle itself, as the pass box's decision is, so every upload of the version (push, promote,
 * re-serve, backout) gives the same answer without a record: the bundle carries
 * {@link PLATFORM_SCOPE_FACET_MODULE} exactly when `substrat push` built a supervised entry. Whether
 * this plane ships facets at all is the push route's switch, not this; a version accepted at push is
 * never refused later. Refused, never uploaded with its scopes unservable, when:
 *
 * - the platform entry would not wrap the bundle (it hands the facet over);
 * - its adapter-cloudflare predates reading the facet the entry publishes: no own script carries
 *   {@link PLATFORM_SCOPE_FACET_KEY}, the `Symbol.for` key `scopeFacetCodeFrom` reads;
 * - or the version binds {@link PLATFORM_SCOPE_LOADER_BINDING} itself, which the platform binds.
 */
export function platformScopeFacetDecision(
  declared: { bindings: DeployManifest['bindings'] },
  bundle: Pick<VerticalBundle, 'entry' | 'modules'>,
): { supply: boolean } | { refuse: string } {
  if (!bundle.modules.some((m) => m.name === PLATFORM_SCOPE_FACET_MODULE)) return { supply: false };
  const refuse = (why: string) => ({ refuse: `cannot serve this version's supervised scopes: ${why}` });
  const skip = platformEntrySkipReason(bundle);
  if (skip !== undefined) return refuse(`the platform hands the scope facet over through its entry module, and this bundle cannot take one (${skip})`);
  if (declared.bindings.some((b) => b.name === PLATFORM_SCOPE_LOADER_BINDING)) {
    return refuse(`the version binds '${PLATFORM_SCOPE_LOADER_BINDING}', the Worker Loader the platform binds for its supervisor. Rename the binding`);
  }
  for (const text of ownScripts(bundle)) if (text.includes(PLATFORM_SCOPE_FACET_KEY)) return { supply: true };
  return refuse('its @substrat-run/adapter-cloudflare predates reading the facet the platform entry hands over: update it');
}

/**
 * Whether the platform uploads a version's supervised broker facet (#3466, scope-facets.md §8). Read
 * from the bundle, as the scope facet's decision is, so every upload of the version gives the same
 * answer: the bundle carries {@link PLATFORM_BROKER_FACET_MODULE} exactly when `substrat push` built an
 * entry declaring `substrat.entry.broker: "supervised"`. The broker's class is the platform's supplied
 * one (`supplyBroker`), which forwards to the supervisor that entry registers, so the relay, lake and
 * telemetry bindings that follow the broker decision carry over unchanged. Whether this plane ships
 * facets at all is the push route's switch, not this. Refused, never uploaded with every broker call
 * failing, when:
 *
 * - the version's scopes are not supervised (`facet`): the broker's supervisor loads through the scope
 *   facet's Worker Loader, and reaches the app's scopes through their supervisor;
 * - the platform supplies no broker (`broker`): nothing would forward to the supervisor;
 * - or its adapter-cloudflare predates reading the text the platform entry publishes: no own script
 *   carries {@link PLATFORM_BROKER_FACET_KEY}, the `Symbol.for` key `brokerFacetCodeFrom` reads.
 */
export function platformBrokerFacetDecision(
  bundle: Pick<VerticalBundle, 'modules'>,
  broker: { supply: boolean },
  facet: { supply: boolean },
  /** The release runs both scope classes (`doClasses` names {@link SUPERVISED_SCOPE_CLASS}): `scopes: "new-supervised"`. */
  twoClasses = false,
): { supply: boolean } | { refuse: string } {
  if (!bundle.modules.some((m) => m.name === PLATFORM_BROKER_FACET_MODULE)) return { supply: false };
  const refuse = (why: string) => ({ refuse: `cannot serve this version's supervised broker: ${why}` });
  if (!facet.supply) return refuse('its scopes are not served through the supervisor, whose loader the broker\'s facet is loaded through');
  if (!broker.supply) {
    return refuse(
      "the platform's broker forwards to the supervisor the entry registers, and this version takes no platform broker: " +
        'its worker binds a broker of its own, or its @substrat-run/adapter-cloudflare predates the broker',
    );
  }
  const texts = [...ownScripts(bundle)];
  if (!texts.some((text) => text.includes(PLATFORM_BROKER_FACET_KEY))) {
    return refuse('its @substrat-run/adapter-cloudflare predates reading the broker facet the platform entry hands over: update it');
  }
  // Both scope classes: the app's brokers that already hold rows must stay objects, which only an adapter
  // that marks it does (`registerSupervisedDeliveryBroker` with `keepObjectBrokers`).
  if (twoClasses && !texts.some((text) => text.includes(PLATFORM_BROKER_TWO_FORMS_KEY))) {
    return refuse(
      'it runs both scope classes, so the brokers that already hold rows must stay objects, and its entry or its ' +
        '@substrat-run/adapter-cloudflare does not keep them: update both and render the entry again',
    );
  }
  return { supply: true };
}

/**
 * #3466 (scope-facets.md §8): the upload of a version that ships no broker facet onto a script whose
 * current version recorded one (`platformBrokerFacet`). That script's brokers run behind the supervisor,
 * and the broker class as an object refuses every one of them (`assertBrokerNotSupervised`): moving a
 * broker out of its facet is not built. Exact by induction: a script takes such a version only from one
 * that already ships the facet, so the version it runs now says whether any supervisor served there.
 * Null where nothing runs on the script yet (a fresh script, a new major's), or the upload ships it.
 */
export function brokerFacetDropRefusal(
  current: { readonly versionId: string; readonly recorded: boolean } | null,
  next: { readonly versionId: string; readonly supply: boolean },
  ref: string,
): string | null {
  if (!current?.recorded || next.supply) return null;
  return (
    `cannot upload version ${next.versionId} to '${ref}': version ${current.versionId}, which it runs now, serves its delivery ` +
    `brokers through the supervisor, and version ${next.versionId} ships no broker facet. Its broker class as an object would ` +
    'refuse every broker the supervisor served, and moving a broker out of its facet is not built: pushing a version that ' +
    'serves its broker through the supervisor is a one-way step for the app. Serve a version that keeps substrat.entry.broker: "supervised"'
  );
}

/** sha256 of `bytes`, lowercase hex: how a platform host build is named (`PLATFORM_HOST_BUILDS`). */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** What {@link platformHostDecision} says of a release whose main module is the platform's host. */
export interface PlatformHostSupply {
  readonly supply: true;
  /** sha256 of the host module's bytes, as received. */
  readonly digest: string;
  /** What this deployment's `PLATFORM_HOST_BUILDS` says of it. Only `trusted` may ever carry a mark. */
  readonly state: PlatformHostBuildState | 'unknown';
}

/**
 * Whether a version's main module is the platform's own host (RFC §6.4, scope-facets.md §9), and which
 * build. Read from the bundle, as the facets' decisions are, so every upload of the version (push,
 * promote, re-serve, backout) gives the same answer without a record: the bundle carries
 * {@link PLATFORM_HOST_MODULE} exactly when `substrat push` built a release on
 * `substrat.entry.platformHost`. Whether this plane takes one at all is the push route's switch
 * (`platformHost`), not this. Refused, never uploaded, when:
 *
 * - the host is not the release's entry, or the release carries its data without the host;
 * - the release carries any script of its own beside the host: the host runs alone in the script's
 *   isolate, which is the whole of what it is for, so a release that adds code is not one;
 * - its data is missing, is not JSON, or is not the version of the data this plane reads;
 * - or its scopes or its routes do not run in their facets: the host serves only such an app.
 *
 * A build this deployment does not know, or has revoked, is uploaded all the same: it runs as any app's
 * entry does, and its `state` is what keeps a mark off it. The uploader marks the gate binding's props
 * `isolated` for a `trusted` build alone (D-91, `wfp.ts`); `builds` is the table it judges by, this
 * deployment's own unless a test passes another.
 */
export async function platformHostDecision(
  bundle: Pick<VerticalBundle, 'entry' | 'modules'>,
  builds?: readonly PlatformHostBuild[],
): Promise<{ supply: false } | PlatformHostSupply | { refuse: string }> {
  const host = bundle.modules.find((m) => m.name === PLATFORM_HOST_MODULE);
  const data = bundle.modules.find((m) => m.name === PLATFORM_HOST_DATA_MODULE);
  if (host === undefined && data === undefined) return { supply: false };
  const refuse = (why: string) => ({ refuse: `cannot serve this version on the platform's host: ${why}` });
  if (host === undefined) return refuse(`it carries the host's data (${PLATFORM_HOST_DATA_MODULE}) and no host (${PLATFORM_HOST_MODULE})`);
  if (bundle.entry !== PLATFORM_HOST_MODULE) return refuse(`its entry is '${bundle.entry}', and the host must be the release's entry`);
  const others = bundle.modules.filter((m) => m !== host && !PLATFORM_MODULES.has(m.name) && !TEXT_MODULES.has(m.name) && isScript(m));
  if (others.length > 0) {
    return refuse(`it carries script of its own beside the host (${others.map((m) => m.name).join(', ')}), and the host runs alone in the script`);
  }
  if (data === undefined) return refuse(`it carries no data for the host (${PLATFORM_HOST_DATA_MODULE})`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(data.content));
  } catch {
    return refuse(`its data (${PLATFORM_HOST_DATA_MODULE}) is not JSON`);
  }
  const v = (parsed as { v?: unknown } | null)?.v;
  if (typeof parsed !== 'object' || parsed === null || v !== PLATFORM_HOST_DATA_VERSION) {
    return refuse(`its data is version ${String(v)}, and this platform reads version ${PLATFORM_HOST_DATA_VERSION}`);
  }
  for (const [module, what] of [[PLATFORM_SCOPE_FACET_MODULE, 'scopes'], [PLATFORM_ROUTES_FACET_MODULE, 'routes']] as const) {
    if (!bundle.modules.some((m) => m.name === module)) return refuse(`its ${what} do not run in their facet, and the host serves only an app whose do`);
  }
  const digest = await sha256Hex(host.content);
  return { supply: true, digest, state: platformHostBuildState(digest, builds) };
}

/** The compatibility flags a release with a routes facet may not declare ({@link platformRoutesFacetDecision}). */
const ROUTES_FACET_REFUSED_FLAGS: readonly string[] = ['disable_ctx_exports', 'disallow_importable_env'];

/**
 * Whether the platform puts its routes module in front of a version's entry (25d A, scope-facets.md §9).
 * Read from the bundle, as the scope facet's decision is, so every upload of the version gives the same
 * answer: the bundle carries {@link PLATFORM_ROUTES_FACET_MODULE} exactly when the release packed its
 * routes as a routes facet. Whether this plane takes one at all is the push route's switch
 * (`routesFacets`), not this. Refused, never uploaded with its routes unservable, when:
 *
 * - the version's scopes are not supervised (`facet`): the routes facet is loaded through the scope
 *   facet's Worker Loader, and the switch applies only to an app on Track B;
 * - its compatibility flags take away what the platform's routes module runs on: `disable_ctx_exports`
 *   (the routes' handles are the module's loopback exports) or `disallow_importable_env` (the door
 *   hooks' loader reads the script's env from `cloudflare:workers`, where no request's is in reach);
 * - or its adapter-cloudflare predates registering the routes handles the platform's module forwards
 *   to: no own script carries {@link PLATFORM_ROUTES_DOOR_KEY}, the `Symbol.for` key
 *   `registerRoutesDoor` writes.
 */
export function platformRoutesFacetDecision(
  bundle: Pick<VerticalBundle, 'modules'> & { readonly compatibilityFlags?: readonly string[] },
  facet: { supply: boolean },
): { supply: boolean } | { refuse: string } {
  if (!bundle.modules.some((m) => m.name === PLATFORM_ROUTES_FACET_MODULE)) return { supply: false };
  const refuse = (why: string) => ({ refuse: `cannot serve this version's routes facet: ${why}` });
  if (!facet.supply) return refuse('its scopes are not served through the supervisor, whose loader the routes facet is loaded through');
  for (const flag of ROUTES_FACET_REFUSED_FLAGS) {
    if (bundle.compatibilityFlags?.includes(flag)) {
      return refuse(`it declares the compatibility flag '${flag}', and the platform's routes module needs what it turns off: remove it`);
    }
  }
  for (const text of ownScripts(bundle)) if (text.includes(PLATFORM_ROUTES_DOOR_KEY)) return { supply: true };
  return refuse('its @substrat-run/adapter-cloudflare predates registering the routes door the platform\'s routes module forwards to: update it');
}

/**
 * D-84: why a push that carries a plugin for inside its host app is refused, or null when it is taken or carries
 * none. The two modules are inert here whatever they say: no script of this release imports them. They are judged at
 * the push because that is where the release's people can still change them, and an admission vouches for the bytes.
 * The packaged module is not run, so this does not say that it works.
 */
export function pluginInsideRefusal(bundle: Pick<VerticalBundle, 'modules'>, release: PluginRelease): string | null {
  const [facet, facts] = [PLATFORM_PLUGIN_FACET_MODULE, PLATFORM_PLUGIN_FACTS_MODULE].map((name) => bundle.modules.find((m) => m.name === name));
  if (!facet && !facts) return null;
  const refuse = (problems: readonly string[]) => `this release carries a plugin for inside its host app (substrat.plugin), and it is refused: ${problems.join('; ')}`;
  if (!facet || !facts) return refuse([`it carries ${facet ? PLATFORM_PLUGIN_FACET_MODULE : PLATFORM_PLUGIN_FACTS_MODULE} without the other module`]);
  let read: unknown;
  try {
    read = JSON.parse(new TextDecoder().decode(facts.content));
  } catch {
    return refuse(['its facts are not JSON']);
  }
  const parsed = pluginFacts.safeParse(read);
  if (!parsed.success) return refuse(parsed.error.issues.map((i) => `its facts do not read at '${i.path.join('.')}': ${i.message}`));
  const problems = pluginInsideProblems(release, parsed.data, facet.content.byteLength);
  return problems.length > 0 ? refuse(problems) : null;
}

/**
 * The modules a script that SERVES a release is uploaded with: all but what it carries for a host's script. Never for
 * the version's own script, which is the archive every later upload reads back and takes the digest of.
 */
export const servedModules = (modules: VerticalBundle['modules']): VerticalBundle['modules'] =>
  modules.some((m) => PLUGIN_INSIDE_MODULES.includes(m.name)) ? modules.filter((m) => !PLUGIN_INSIDE_MODULES.includes(m.name)) : modules;

/**
 * The Durable Object classes an upload of a version actually DEPLOYS (#1902): the ones its
 * manifest declares, plus the platform's sweeper class when the version's recorded decision
 * supplies it, and the platform's broker class when its decision supplies that (A5). The one answer for every reader — `withPlatformEntry` builds the upload from
 * it, and the serving record (`verticalServing`) stores it and derives each in-place
 * migration delta from it — so the record can never name fewer classes than the script holds,
 * and a later upload never re-declares one that is already live.
 */
export function deployedDoClasses(
  doClasses: readonly string[],
  supplySweeper: boolean | undefined,
  supplyBroker?: boolean,
  supplyPasses?: boolean,
  supplyPluginScope?: boolean,
): string[] {
  return [
    ...new Set([
      ...doClasses,
      ...(supplySweeper ? [PLATFORM_SWEEPER_CLASS] : []),
      ...(supplyBroker ? [PLATFORM_BROKER_CLASS] : []),
      ...(supplyPasses ? [PLATFORM_PASS_BOX_CLASS] : []),
      ...(supplyPluginScope ? [PLATFORM_PLUGIN_SCOPE_CLASS] : []),
    ]),
  ];
}

/**
 * Track B: whether an upload keeps the scope supervisor's class on a script (`VerticalBundle.keepSupervisorClass`):
 * the script has run it, by its serving record's union of classes, and the version does not declare it.
 */
export function keepsSupervisorClass(scriptClasses: readonly string[] | undefined, declared: readonly string[]): boolean {
  return (scriptClasses?.includes(SUPERVISED_SCOPE_CLASS) ?? false) && !declared.includes(SUPERVISED_SCOPE_CLASS);
}

/**
 * Whether an upload keeps the sweeper's class on a script (`VerticalBundle.keepSweeperClass`): the script has run
 * it, and the version neither declares one of its own nor carries the platform's (`supplied`).
 */
export function keepsSweeperClass(scriptClasses: readonly string[] | undefined, declared: readonly string[], supplied: boolean | undefined): boolean {
  return supplied !== true && (scriptClasses?.includes(PLATFORM_SWEEPER_CLASS) ?? false) && !declared.includes(PLATFORM_SWEEPER_CLASS);
}

/** The classes the platform itself exports, from its entry, on a script that has run them. */
const PLATFORM_KEPT_CLASSES: readonly string[] = [PLATFORM_SWEEPER_CLASS, PLATFORM_BROKER_CLASS, PLATFORM_PASS_BOX_CLASS, SUPERVISED_SCOPE_CLASS, PLATFORM_PLUGIN_SCOPE_CLASS];

/**
 * Why `bundle` cannot be uploaded to a script that has run `scriptClasses`, or null: a class the platform keeps
 * there would be exported by nobody, since this bundle gets no platform entry (`platformEntrySkipReason`) and does
 * not declare the class. Cloudflare refuses that upload, so a promote asks before its channel moves.
 */
export function keptClassRefusal(
  bundle: Pick<VerticalBundle, 'entry' | 'modules'>,
  scriptClasses: readonly string[] | undefined,
  declared: readonly string[],
): string | null {
  const kept = PLATFORM_KEPT_CLASSES.filter((cls) => scriptClasses?.includes(cls) && !declared.includes(cls));
  const skip = kept.length > 0 ? platformEntrySkipReason(bundle) : undefined;
  return skip === undefined
    ? null
    : `the platform keeps ${kept.join(', ')} on the script this version would be served from, and cannot add ${kept.length === 1 ? 'it' : 'them'} to this version: ${skip}. ` +
      'Update @substrat-run/vertical-host, push the app again and release that version. Nothing was uploaded';
}

/**
 * The class such an upload exports. Nothing binds it, and no scope lives in it: a serve of a version without the
 * supervisor is refused while one does (`FACET_SCOPES_NEED_CLASS_REASON`). What still reaches an object of it, a
 * late alarm say, is refused in words and never served as an empty scope. Its storage is not touched.
 */
const KEPT_SUPERVISOR_SOURCE = `import { DurableObject as __SubstratKeptObject } from "cloudflare:workers";
export class ${SUPERVISED_SCOPE_CLASS} extends __SubstratKeptObject {
  constructor(ctx, env) {
    super(ctx, env);
    throw new Error("this version of the app does not serve scopes from facets: the platform keeps the class ${SUPERVISED_SCOPE_CLASS} so that the script can be updated, and it answers no call");
  }
}
`;

/**
 * The sweeper's class where the version has nothing to sweep. An alarm still standing ends here, and its list of
 * scopes stays: the reconcile after a later version with schedules is served starts it again (`noteScope`).
 */
const KEPT_SWEEPER_SOURCE = `import { DurableObject as __SubstratKeptSweeper } from "cloudflare:workers";
export class ${PLATFORM_SWEEPER_CLASS} extends __SubstratKeptSweeper {
  alarm() {}
}
`;

/** The date from which `ctx.exports`, which the pass box reaches its door through, is on without a flag. */
const CTX_EXPORTS_DEFAULT_FROM = '2025-11-17';

/** The flag that gives a script `node:async_hooks` and nothing else of node (#2245). */
export const ASYNC_LOCAL_STORAGE_FLAG = 'nodejs_als';

/**
 * The compatibility flags a wrapped script is uploaded with, and whether the platform entry
 * may import `AsyncLocalStorage` (#2245, RFC §6: the request runs in one, so its store calls
 * reach its line). The entry imports `node:async_hooks`, which workerd allows only under
 * `nodejs_als` or `nodejs_compat`:
 *
 * - either flag already there: the flags go up exactly as declared;
 * - neither: `nodejs_als` is appended, after the declared ones. It has no compatibility-date
 *   gate, and it adds `node:async_hooks` alone — no other node module, no globals;
 * - the script opts out with `no_nodejs_als`: the flags go up as declared and the entry drops
 *   its import, so the upload never fails over it. With `nodejs_compat` beside the opt-out,
 *   vertical-host still reaches `AsyncLocalStorage` through `process.getBuiltinModule` and the
 *   line names the calls; with no `nodejs_compat` either, the line names no store calls.
 *
 * Existing flags are never removed or reordered.
 */
export function platformEntryFlags(declared: readonly string[] | undefined): { flags: string[]; asyncLocalStorage: boolean } {
  const flags = [...(declared ?? [])];
  if (flags.includes(`no_${ASYNC_LOCAL_STORAGE_FLAG}`)) return { flags, asyncLocalStorage: false };
  if (flags.includes(ASYNC_LOCAL_STORAGE_FLAG) || flags.includes('nodejs_compat')) return { flags, asyncLocalStorage: true };
  return { flags: [...flags, ASYNC_LOCAL_STORAGE_FLAG], asyncLocalStorage: true };
}

/**
 * The name a bundle binds vertical-auth's identity store under, or undefined when it binds none of its own.
 * Read from the declared bindings, so every upload of a version gives the same answer. A class that only
 * shares the name is let through: the module's method finds none of the store's tables and says so.
 */
export function identityStoreBinding(bindings: VerticalBundle['bindings'] | undefined): string | undefined {
  return bindings?.find((b) => b.type === 'durable_object_namespace' && b['class_name'] === PLATFORM_IDENTITY_CLASS && b['script_name'] === undefined)?.name;
}

/**
 * The bundle as uploaded: the platform's entry module added (or refreshed) and named as
 * the script's main module, importing the vertical's own entry — and, when the version's
 * recorded decision says so (`supplySweeper`), the platform's sweeper beside it: its module,
 * the entry's re-export of its class, the class in `doClasses` (so the migration the uploader
 * derives declares it) and its binding, plus the var that hands its roster to
 * `mountPlatformSurface`. Never decides and never refuses: it does what the push decided. A
 * bundle the platform cannot or need not wrap comes back unchanged, apart from dropping stale
 * platform modules it can no longer reach.
 */
export function withPlatformEntry<
  B extends Pick<VerticalBundle, 'entry' | 'modules'> &
    Partial<
      Pick<
        VerticalBundle,
        | 'doClasses'
        | 'bindings'
        | 'supplySweeper'
        | 'supplyBroker'
        | 'supplyPasses'
        | 'keepSupervisorClass'
        | 'keepSweeperClass'
        | 'supplyScopeFacet'
        | 'supplyBrokerFacet'
        | 'supplyRoutesFacet'
        | 'pluginScope'
        | 'compatibilityFlags'
        | 'compatibilityDate'
      >
    >,
>(bundle: B): B {
  const supply = bundle.supplySweeper === true;
  const facet = bundle.supplyScopeFacet === true;
  const brokerFacet = bundle.supplyBrokerFacet === true;
  const broker = bundle.supplyBroker === true;
  const passes = bundle.supplyPasses === true;
  // 25d A: only beside a supervised scope's facet, whose loader binding it loads through.
  const routes = bundle.supplyRoutesFacet === true && facet;
  const pluginScope = bundle.pluginScope;
  const plugin = pluginScope?.plugin;
  if (platformEntrySkipReason(bundle) !== undefined) return bundle;
  const own = bundle.modules.filter((m) => !PLATFORM_MODULES.has(m.name));
  const encode = (text: string) => new TextEncoder().encode(text);
  const { flags, asyncLocalStorage } = platformEntryFlags(bundle.compatibilityFlags);
  // Module names are paths from the script root, where the platform entry sits too.
  // 25d A: with a routes facet, the platform's routes module stands between the entry and the app's.
  // The identity store's module stands in front of whichever of the two that is.
  const app = `./${routes ? PLATFORM_ROUTES_MODULE : bundle.entry}`;
  const identityBinding = identityStoreBinding(bundle.bindings);
  const identitySource =
    identityBinding === undefined
      ? undefined
      : PLATFORM_IDENTITY_SOURCE.split(PLATFORM_ENTRY_PLACEHOLDER).join(app).split(PLATFORM_IDENTITY_BINDING).join(JSON.stringify(identityBinding));
  let source = PLATFORM_ENTRY_SOURCE.split(PLATFORM_ENTRY_PLACEHOLDER).join(identitySource === undefined ? app : `./${PLATFORM_IDENTITY_MODULE}`);
  if (!asyncLocalStorage) source = source.split(PLATFORM_ENTRY_ALS_IMPORT).join(PLATFORM_ENTRY_ALS_FALLBACK);
  if (supply) source += `export { ${PLATFORM_SWEEPER_CLASS} } from "./${PLATFORM_SWEEPER_MODULE}";\n`;
  if (bundle.keepSupervisorClass === true) source += KEPT_SUPERVISOR_SOURCE;
  if (bundle.keepSweeperClass === true) source += KEPT_SWEEPER_SOURCE;
  if (broker) source += `export { ${PLATFORM_BROKER_CLASS} } from "./${PLATFORM_BROKER_MODULE}";\n`;
  // D-85: the jobs `substrat push` wrote, imported for the registry they fill, and the box beside them.
  // A serving script keeps the box's class after a backout to a version with no container jobs
  // (a live class is never left unexported), and then it gets an empty jobs module.
  const ownPasses = own.some((m) => m.name === PLATFORM_PASSES_MODULE);
  if (passes) {
    source += `import "./${PLATFORM_PASSES_MODULE}";\n`;
    source += `export { ${PLATFORM_PASS_BOX_CLASS}, ${PLATFORM_PASS_DOOR_ENTRYPOINT}, ${PLATFORM_PASS_EGRESS_ENTRYPOINT} } from "./${PLATFORM_PASS_BOX_MODULE}";\n`;
    if ((bundle.compatibilityDate ?? '') < CTX_EXPORTS_DEFAULT_FROM && !flags.includes('enable_ctx_exports')) flags.push('enable_ctx_exports');
  }
  // #3466: the supervised scope's facet, imported as text and published where `scopeFacetCodeFrom`
  // reads it. Fixed once set, before any handler runs: module evaluation completes first.
  if (facet) {
    source += `import __substratScopeFacet from "./${PLATFORM_SCOPE_FACET_MODULE}";\n`;
    source += `Object.defineProperty(globalThis, Symbol.for(${JSON.stringify(PLATFORM_SCOPE_FACET_KEY)}), { value: __substratScopeFacet });\n`;
    // §8 of the target architecture: the facet's exit to the egress gate, the platform's own code. The
    // supervisor reads it off `ctx.exports` and makes it the facet's `globalOutbound` only where
    // `SUBSTRAT_FACET_EGRESS=gate` and the gate is bound; otherwise the facet has no network, as before.
    // Named here, it stands over any export of that name the app's entry has.
    source += `export { ${PLATFORM_FACET_EGRESS_ENTRYPOINT} } from "./${PLATFORM_FACET_EGRESS_MODULE}";\n`;
  }
  // #3466 (scope-facets.md §8): a supervised broker's facet, published the same way, where
  // `brokerFacetCodeFrom` reads it. The supplied broker class forwards to the supervisor the entry registers.
  if (brokerFacet) {
    source += `import __substratBrokerFacet from "./${PLATFORM_BROKER_FACET_MODULE}";\n`;
    source += `Object.defineProperty(globalThis, Symbol.for(${JSON.stringify(PLATFORM_BROKER_FACET_KEY)}), { value: __substratBrokerFacet });\n`;
  }
  // D-84: the plugin's text and facts, published where `carriedPlugin` reads them, and the class its scopes run in,
  // made by the app's own kernel. The app's bundle is imported first, so the maker is registered by now.
  if (plugin) {
    source += `import __substratPluginText from "./${PLATFORM_PLUGIN_TEXT_MODULE}";\n`;
    source += `Object.defineProperty(globalThis, Symbol.for(${JSON.stringify(PLATFORM_PLUGINS_KEY)}), { value: Object.freeze({ ${JSON.stringify(plugin.name)}: Object.freeze({ ...JSON.parse(${JSON.stringify(JSON.stringify({ ...plugin.facts, digest: plugin.digest }))}), text: __substratPluginText }) }) });\n`;
  }
  if (pluginScope) {
    // A script keeps the class once it ran it, also under an app release from before plugins, which can only refuse.
    source += `const __substratPluginScope = globalThis[Symbol.for(${JSON.stringify(PLATFORM_PLUGIN_SCOPE_KEY)})];\n`;
    source += `export const ${PLATFORM_PLUGIN_SCOPE_CLASS} = __substratPluginScope ? __substratPluginScope({ app: ${JSON.stringify(pluginScope.app)} }) : class { constructor() { throw new Error("this release of the app predates plugins, so its plugin is shut"); } };\n`;
  }
  const kind = 'application/javascript+module';
  // 25d A: the app's routes run under the compatibility its release declares, and the module reaches
  // its handles through `ctx.exports`.
  const routesSource = routes
    ? PLATFORM_ROUTES_SOURCE.split(PLATFORM_ENTRY_PLACEHOLDER)
        .join(`./${bundle.entry}`)
        .split(PLATFORM_ROUTES_COMPATIBILITY)
        .join(JSON.stringify({ date: bundle.compatibilityDate ?? '', flags: bundle.compatibilityFlags ?? [] }))
    : undefined;
  // The facet's exit, and a routes facet's handles, are reached through `ctx.exports`.
  if (facet && (bundle.compatibilityDate ?? '') < CTX_EXPORTS_DEFAULT_FROM && !flags.includes('enable_ctx_exports')) flags.push('enable_ctx_exports');
  return {
    ...bundle,
    entry: PLATFORM_ENTRY_MODULE,
    compatibilityFlags: flags,
    modules: [
      { name: PLATFORM_ENTRY_MODULE, content: encode(source), contentType: kind },
      ...(supply ? [{ name: PLATFORM_SWEEPER_MODULE, content: encode(PLATFORM_SWEEPER_SOURCE), contentType: kind }] : []),
      ...(broker ? [{ name: PLATFORM_BROKER_MODULE, content: encode(PLATFORM_BROKER_SOURCE), contentType: kind }] : []),
      ...(passes ? [{ name: PLATFORM_PASS_BOX_MODULE, content: encode(PLATFORM_PASS_BOX_SOURCE), contentType: kind }] : []),
      ...(passes && !ownPasses ? [{ name: PLATFORM_PASSES_MODULE, content: encode('export {};\n'), contentType: kind }] : []),
      ...(routesSource !== undefined ? [{ name: PLATFORM_ROUTES_MODULE, content: encode(routesSource), contentType: kind }] : []),
      ...(identitySource !== undefined ? [{ name: PLATFORM_IDENTITY_MODULE, content: encode(identitySource), contentType: kind }] : []),
      ...(facet ? [{ name: PLATFORM_FACET_EGRESS_MODULE, content: encode(PLATFORM_FACET_EGRESS_SOURCE), contentType: kind }] : []),
      ...(plugin ? [{ name: PLATFORM_PLUGIN_TEXT_MODULE, content: plugin.text, contentType: TEXT_MODULE }] : []),
      // A facet, or a platform host's data, is the vertical's own module, kept in the archive script; it is
      // always a Text module, whatever type a copy read back from the archive came with.
      ...own.map((m) => (TEXT_MODULES.has(m.name) ? { ...m, contentType: TEXT_MODULE } : m)),
    ],
    ...(facet && !(supply || broker || passes || pluginScope)
      ? { bindings: [...(bundle.bindings ?? []), scopeLoaderBinding] }
      : {}),
    ...(supply || broker || passes || pluginScope
      ? {
          // Deduplicated: a vertical that dropped its own `SweeperDO` keeps the class in its
          // migration history, and the class must be declared once.
          doClasses: deployedDoClasses(bundle.doClasses ?? [], supply, broker, passes, pluginScope !== undefined),
          bindings: [
            ...(bundle.bindings ?? []),
            ...(supply
              ? [
                  { type: 'durable_object_namespace', name: PLATFORM_SWEEPER_BINDING, class_name: PLATFORM_SWEEPER_CLASS } as VerticalBundle['bindings'][number],
                  // `text` is not a declared binding's field — this one the platform writes, never the vertical.
                  { type: 'plain_text', name: PLATFORM_SWEEPER_VAR, text: PLATFORM_SWEEPER_BINDING } as VerticalBundle['bindings'][number],
                ]
              : []),
            // A5: the binding every scope in the script looks its (tenant, app) broker up by.
            ...(broker
              ? [{ type: 'durable_object_namespace', name: PLATFORM_BROKER_BINDING, class_name: PLATFORM_BROKER_CLASS } as VerticalBundle['bindings'][number]]
              : []),
            // D-85: the binding the launcher finds a run's box by.
            ...(passes
              ? [{ type: 'durable_object_namespace', name: PLATFORM_PASSES_BINDING, class_name: PLATFORM_PASS_BOX_CLASS } as VerticalBundle['bindings'][number]]
              : []),
            ...(pluginScope
              ? [{ type: 'durable_object_namespace', name: PLUGIN_SCOPE_BINDING, class_name: PLATFORM_PLUGIN_SCOPE_CLASS } as VerticalBundle['bindings'][number]]
              : []),
            ...(facet || plugin ? [scopeLoaderBinding] : []),
          ],
        }
      : {}),
  };
}
