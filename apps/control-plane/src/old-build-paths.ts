/**
 * Which apps, at which version, still hold back which old path (target architecture, "No app runs a
 * version built before what replaces its paths"; K-74, K-69, D-90, K-58, D-89). A deployed version
 * keeps the packages it was built with until its app is pushed again, so the platform keeps each old
 * path below for as long as one running version needs it. This is the one staff read that names them
 * together, one row per running version, from what the platform already stores:
 *
 * - `drain`: the pass as the drain of the scope's intents and events (K-74). The census's own verdict
 *   (`brokerRetirementVerdict`, from the stored manifest's `platformBroker` and
 *   `platformBrokerSweepHandOff`), so this read and the census cannot disagree about a version.
 * - `unwoken`: the pass draining intents of a scope that does not wake itself (K-69). Ended by a build on
 *   0.215.0; seen only from the build's reported packages.
 * - `reconcile`: the batched pass reconciling an install after a promote (K-69). A build on 0.214.0 asks
 *   for its reconcile on its next wake, and one on 0.229.0 asks again after an ask that gave up; seen only
 *   from the build's reported packages.
 * - `sweeper`: a scope sweeper as the runner of the version's schedules (K-69). Work due by event runs
 *   from the scope's own alarm in a build on 0.222.0, purges among it, a fixed cadence in a build on
 *   0.261.0. Read from the declared `schedules` and the build's packages; a version with no schedules
 *   needs none.
 * - `self-visit`: a scope that needs its app's sweeper at all (K-69). Ended by a build whose scopes hand their
 *   own alarm its work; the push records it from the bundle (`platformSelfVisit`).
 * - `peer-write`: a synchronous call into this app that may write (D-90). A call may be held to the
 *   target's queries only when the target was built on 0.261.0, which marks them; read for each app a
 *   running version calls. Whether a caller's calls write is traffic, never a version's record: that
 *   side is `GET /observability/peer-calls`.
 * - `shared-credential`, `envelope-v1`: what the running script's capability record says (K-58, K-66):
 *   an up-call on the shared credential, and an entry that verifies only version 1. The record is the
 *   one an upload wrote; `POST /wire-auth/readiness` is what judges whether it is current.
 * - `old-spelling`: a dependency between two apps written in a spelling D-89 replaces (`oldSpellingsOf`).
 *
 * Each path on a row is `holds` (with why and where the platform read it) or `unknown`. A path the
 * version has nothing to do with is left off the row. Unknown is never read as clear: a build that
 * reported no packages, a manifest that cannot be read, a script with no record.
 *
 * Read-only: the directory's list of active scopes (never a scope's own storage), and once per distinct
 * running version its record and stored manifest, once per (app, serving reference, bound version) the
 * census verdict, once per distinct script its capability record. It writes nothing and changes nothing
 * about how an app is served. A preview, a fork or a named environment is not counted, as in the census.
 *
 * The package versions are what the build reported (`versionOrigin.packages`), a hint and not proof. The
 * three that carry these paths, kernel, adapter-cloudflare and vertical-host, are released together with
 * one version, so whichever the build reported stands for all three.
 */
import type { BrokerRetirementVerdict } from '@substrat-run/adapter-cloudflare';
import { isPrimaryScope, runningVersionOf, type ServingPointer } from '@substrat-run/kernel';
import {
  appDependenciesOf,
  oldSpellingsOf,
  storedDeployManifest,
  type BuildPackages,
  type DeploymentWireAuth,
  type Scope,
  type StoredDeployManifest,
  type VerticalVersion,
} from '@substrat-run/contracts';

export type OldPath = 'drain' | 'unwoken' | 'reconcile' | 'sweeper' | 'self-visit' | 'peer-write' | 'shared-credential' | 'envelope-v1' | 'old-spelling';

export const OLD_PATHS: readonly OldPath[] = ['drain', 'unwoken', 'reconcile', 'sweeper', 'self-visit', 'peer-write', 'shared-credential', 'envelope-v1', 'old-spelling'];

/** Where the platform read a path's state. */
export type OldPathSource = 'manifest' | 'packages' | 'capability-record';

export interface OldPathMark {
  path: OldPath;
  /** One fixed sentence: what in this version keeps the path, or why it cannot be told. */
  why: string;
  from: OldPathSource;
}

export interface OldBuildRow {
  app: string;
  /** The version the scopes run; null when they are bound to none the directory can place. */
  versionId: string | null;
  version: string | null;
  pushedAt: string | null;
  /** The script the scopes run on: the app's serving script, or the version's own. */
  script: string | null;
  /** The release of kernel, adapter-cloudflare and vertical-host the build reported; null when none. */
  build: string | null;
  scopes: number;
  tenants: number;
  holds: OldPathMark[];
  unknown: OldPathMark[];
}

export interface OldPathSummary {
  /** Apps with a running version that holds the path, by slug. */
  apps: string[];
  /** Running versions that hold it, and those for which it cannot be told. */
  versions: number;
  unknownVersions: number;
  /** Active production scopes on a version that holds it. */
  scopes: number;
}

export interface OldBuildPaths {
  /** True when no running version holds or may hold any path: every old path could go. */
  clear: boolean;
  byPath: Record<OldPath, OldPathSummary>;
  /** One row per (app, script, running version), the oldest push first. */
  versions: OldBuildRow[];
  /** What this read cannot see, in fixed sentences. */
  notRecorded: readonly string[];
  /** Reads made: distinct versions, census verdicts and capability records. */
  reads: { versions: number; verdicts: number; records: number };
}

export interface OldBuildReaders {
  versionOf(app: string, versionId: string): Promise<VerticalVersion | null | undefined>;
  manifestOf(app: string, versionId: string): Promise<string | null>;
  /** The census's verdict for a scope (`brokerRetirementVerdict`). */
  verdictOf(scope: Scope): Promise<BrokerRetirementVerdict>;
  /** The capability record of one script, or null; absent on a control plane that keeps none. */
  recordOf?(script: string): Promise<DeploymentWireAuth | null>;
}

/** The release each path's new half first shipped in. */
export const OLD_PATH_ENDS = {
  unwoken: '0.215.0',
  reconcileAsk: '0.214.0',
  reconcileReask: '0.229.0',
  eventDue: '0.222.0',
  cadenceDue: '0.261.0',
  peerQueries: '0.261.0',
} as const;

export const OLD_BUILD_NOT_RECORDED: readonly string[] = [
  'Whether a caller app writes through its synchronous calls into another app: traffic only, read by GET /observability/peer-calls.',
  'Whether a running script was uploaded with SUBSTRAT_PURGE_DUE=event (bound on every upload and serve since release 0.259.0), which work due by event and purges need to run from the scope’s own alarm: no record keeps an upload’s bindings.',
  'Whether a running script was uploaded with SUBSTRAT_CADENCE_DUE=alarm (bound on every upload and serve since release 0.270.0): no record keeps an upload’s bindings.',
  'Whether a capability record is current: POST /wire-auth/readiness judges it against the fleet walk.',
  'The packages a build reported are a hint, and absent for a push from an older client or a raw API push.',
];

const BUILD_PACKAGES = ['@substrat-run/adapter-cloudflare', '@substrat-run/vertical-host', '@substrat-run/kernel'] as const;

/** The release the build reported for the fixed group, or null. */
export function buildReleaseOf(packages: BuildPackages | null | undefined): string | null {
  for (const name of BUILD_PACKAGES) {
    const found = packages?.find((p) => p.name === name);
    if (found) return found.version;
  }
  return null;
}

/** Whether `version` is at least `floor`, comparing major, minor and patch; a pre-release counts as below its release. */
export function atLeast(version: string, floor: string): boolean {
  const parse = (v: string) => {
    const [core, pre] = v.split('+')[0]!.split('-', 2) as [string, string | undefined];
    return { n: core.split('.').map((x) => Number(x)), pre: pre !== undefined };
  };
  const a = parse(version);
  const b = parse(floor);
  for (let i = 0; i < 3; i++) {
    const x = a.n[i] ?? 0;
    const y = b.n[i] ?? 0;
    if (x !== y) return x > y;
  }
  return !a.pre || b.pre;
}

type Manifest = StoredDeployManifest;

function parsedManifest(json: string | null): Manifest | null {
  if (!json) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  const parsed = storedDeployManifest.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** The marks the version's own record and manifest give, apart from those that need the whole fleet. */
function versionMarks(verdict: BrokerRetirementVerdict, build: string | null, manifest: Manifest | null, manifestRead: boolean): { holds: OldPathMark[]; unknown: OldPathMark[] } {
  const holds: OldPathMark[] = [];
  const unknown: OldPathMark[] = [];

  if (verdict === 'withoutBroker') holds.push({ path: 'drain', why: 'the version does not carry the platform’s broker', from: 'manifest' });
  else if (verdict === 'withoutSweepHandOff') holds.push({ path: 'drain', why: 'the version was not recorded as handing its sweeper’s reports to the broker', from: 'manifest' });
  else if (verdict === 'unreadable') unknown.push({ path: 'drain', why: 'the app, its serving script or the running version’s manifest cannot be read', from: 'manifest' });

  // An issuer is exempt from the drain's verdict alone: whether its scopes wake themselves is its build's.
  if (build === null) unknown.push({ path: 'unwoken', why: 'the build reported no packages', from: 'packages' });
  else if (!atLeast(build, OLD_PATH_ENDS.unwoken)) holds.push({ path: 'unwoken', why: `built on ${build}, before its scopes wake themselves (${OLD_PATH_ENDS.unwoken})`, from: 'packages' });

  if (build === null) unknown.push({ path: 'reconcile', why: 'the build reported no packages', from: 'packages' });
  else if (!atLeast(build, OLD_PATH_ENDS.reconcileAsk)) holds.push({ path: 'reconcile', why: `built on ${build}, before its scopes ask for their reconcile after a promote (${OLD_PATH_ENDS.reconcileAsk})`, from: 'packages' });
  else if (!atLeast(build, OLD_PATH_ENDS.reconcileReask)) holds.push({ path: 'reconcile', why: `built on ${build}, before its scopes ask again after an ask that gave up (${OLD_PATH_ENDS.reconcileReask})`, from: 'packages' });

  if (!manifestRead) {
    unknown.push({ path: 'sweeper', why: 'the running version’s manifest cannot be read', from: 'manifest' });
    unknown.push({ path: 'self-visit', why: 'the running version’s manifest cannot be read', from: 'manifest' });
    unknown.push({ path: 'old-spelling', why: 'the running version’s manifest cannot be read', from: 'manifest' });
    return { holds, unknown };
  }
  // A purge schedule is due by its trashed rows: work due by event, from the scope's alarm with the rest.
  const schedules = manifest?.schedules ?? [];
  if (schedules.length > 0) {
    const cadence = schedules.some((s) => !s.purge && s.due !== 'event');
    const floor = cadence ? OLD_PATH_ENDS.cadenceDue : OLD_PATH_ENDS.eventDue;
    if (build === null) unknown.push({ path: 'sweeper', why: 'it declares schedules, and the build reported no packages', from: 'packages' });
    else if (!atLeast(build, floor)) {
      holds.push({
        path: 'sweeper',
        why: `built on ${build}: its ${cadence ? 'fixed-cadence' : 'event-due'} schedules run from the scope’s own alarm only in a build on ${floor}`,
        from: 'packages',
      });
    }
  }
  // An app with no kernel scope has nothing to run.
  if (manifest?.platformSelfVisit !== true && manifest?.platformKernelScope !== false) {
    holds.push({ path: 'self-visit', why: 'the version was not recorded as running its scopes’ recurring work without a sweeper', from: 'manifest' });
  }
  const spellings = manifest ? oldSpellingsOf(manifest) : [];
  if (spellings.length > 0) holds.push({ path: 'old-spelling', why: `it writes ${spellings.map((s) => s.spelling).join(', ')} (D-89)`, from: 'manifest' });
  return { holds, unknown };
}

/** `record` undefined: not read, because this control plane keeps no records (`kept` false) or no script is known. */
function recordMarks(record: DeploymentWireAuth | null | undefined, kept: boolean, script: string | null): { holds: OldPathMark[]; unknown: OldPathMark[] } {
  const holds: OldPathMark[] = [];
  const unknown: OldPathMark[] = [];
  const neither = (why: string) => {
    unknown.push({ path: 'shared-credential', why, from: 'capability-record' });
    unknown.push({ path: 'envelope-v1', why, from: 'capability-record' });
  };
  if (!kept) {
    neither('this control plane keeps no capability records');
    return { holds, unknown };
  }
  if (script === null) {
    neither('no running script is known for it');
    return { holds, unknown };
  }
  if (!record) {
    unknown.push({ path: 'shared-credential', why: 'the running script has no capability record', from: 'capability-record' });
    unknown.push({ path: 'envelope-v1', why: 'the running script has no capability record', from: 'capability-record' });
    return { holds, unknown };
  }
  const { upCalls, envelope } = record.record;
  if (upCalls === undefined) unknown.push({ path: 'shared-credential', why: 'its capability record does not say which up-calls it makes', from: 'capability-record' });
  else if (upCalls.length > 0) holds.push({ path: 'shared-credential', why: `its record names up-calls on the shared credential: ${upCalls.join(', ')}`, from: 'capability-record' });
  if (envelope === 1) holds.push({ path: 'envelope-v1', why: 'its entry verifies envelope version 1 only', from: 'capability-record' });
  else if (envelope === null) unknown.push({ path: 'envelope-v1', why: 'its capability record names no envelope version', from: 'capability-record' });
  return { holds, unknown };
}

/** The read over `scopes`, the apps' serving pointers and the readers; see the module comment. */
export async function oldBuildPaths(
  scopes: readonly Scope[],
  serving: ReadonlyMap<string, ServingPointer>,
  readers: OldBuildReaders,
): Promise<OldBuildPaths> {
  type Group = { app: string; versionId: string | null; servingRef: string | null; scopes: Scope[]; tenants: Set<string> };
  const groups = new Map<string, Group>();
  for (const scope of scopes) {
    if (scope.status !== 'active' || scope.vertical === null || !isPrimaryScope(scope)) continue;
    const versionId = runningVersionOf(
      { verticalVersionId: scope.verticalVersionId as never, servingRef: (scope.servingRef ?? null) as never },
      serving.get(scope.vertical) ?? null,
    ) as string | null;
    const key = [scope.vertical, scope.servingRef ?? '', versionId ?? ''].join('\u0000');
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { app: scope.vertical, versionId, servingRef: scope.servingRef ?? null, scopes: [], tenants: new Set() }));
    g.scopes.push(scope);
    g.tenants.add(scope.tenantId);
  }

  const versions = new Map<string, { record: VerticalVersion | null; manifest: Manifest | null; read: boolean }>();
  const versionRead = async (app: string, id: string) => {
    const key = `${app}\u0000${id}`;
    let v = versions.get(key);
    if (!v) {
      const [record, json] = await Promise.all([readers.versionOf(app, id).catch(() => null), readers.manifestOf(app, id).catch(() => null)]);
      const manifest = parsedManifest(json);
      versions.set(key, (v = { record: record ?? null, manifest, read: manifest !== null }));
    }
    return v;
  };
  const verdicts = new Map<string, BrokerRetirementVerdict>();
  const records = new Map<string, DeploymentWireAuth | null>();

  const rows: OldBuildRow[] = [];
  /** Running versions with their tenants, for the callee half of `peer-write`. */
  const callees: { row: OldBuildRow; tenants: ReadonlySet<string> }[] = [];
  /** `<tenant>\u0000<name>` for every app a running version in that tenant calls by name. */
  const called = new Set<string>();
  /** A running version whose calls cannot be read: then no callee can be called clear. */
  let callsUnread = false;
  for (const g of groups.values()) {
    // The census's key: the verdict reads the app, the serving reference and the bound version.
    const first = g.scopes[0]!;
    const verdictKey = [g.app, first.servingRef ?? '', first.verticalVersionId ?? ''].join('\u0000');
    let verdict = verdicts.get(verdictKey);
    if (verdict === undefined) {
      verdict = await readers.verdictOf(first).catch((): BrokerRetirementVerdict => 'unreadable');
      verdicts.set(verdictKey, verdict);
    }
    const v = g.versionId ? await versionRead(g.app, g.versionId) : { record: null, manifest: null, read: false };
    const build = buildReleaseOf(v.record?.origin?.packages);
    const script = g.servingRef ?? v.record?.deploymentRef ?? null;
    let record: DeploymentWireAuth | null | undefined;
    if (readers.recordOf && script) {
      if (!records.has(script)) records.set(script, await readers.recordOf(script).catch(() => null));
      record = records.get(script);
    }
    const own = versionMarks(verdict, build, v.manifest, v.read);
    const wire = recordMarks(record, readers.recordOf !== undefined, script);
    const row: OldBuildRow = {
      app: g.app,
      versionId: g.versionId,
      version: v.record?.version ?? null,
      pushedAt: v.record?.createdAt ?? null,
      script,
      build,
      scopes: g.scopes.length,
      tenants: g.tenants.size,
      holds: [...own.holds, ...wire.holds],
      unknown: [...own.unknown, ...wire.unknown],
    };
    rows.push(row);
    callees.push({ row, tenants: g.tenants });
    if (!v.manifest) callsUnread = true;
    else for (const app of appDependenciesOf(v.manifest).calls ?? []) for (const t of g.tenants) called.add(`${t}\u0000${app}`);
  }

  // D-90: an app another running version calls holds the synchronous write while one of its running
  // versions was built before its queries were marked. A call names the app as the caller declared it:
  // its registered slug, or the bare slug of an app pinned to the tenant, `<tenant slug>/<slug>`
  // (`peerVerticalSpellings`), so a pinned app is matched by its bare slug within the same tenant.
  // Matching that bare slug without the tenant's slug can only add a hold, never hide one.
  for (const { row, tenants } of callees) {
    if (row.build !== null && atLeast(row.build, OLD_PATH_ENDS.peerQueries)) continue;
    const bare = row.app.includes('/') ? row.app.slice(row.app.indexOf('/') + 1) : null;
    const isCalled = [...tenants].some((t) => called.has(`${t}\u0000${row.app}`) || (bare !== null && called.has(`${t}\u0000${bare}`)));
    if (isCalled && row.build === null) row.unknown.push({ path: 'peer-write', why: 'another app calls it, and the build reported no packages', from: 'packages' });
    else if (isCalled) {
      row.holds.push({ path: 'peer-write', why: `another app calls it, and built on ${row.build} it marks no operation a query (${OLD_PATH_ENDS.peerQueries})`, from: 'packages' });
    } else if (callsUnread) {
      row.unknown.push({ path: 'peer-write', why: 'a running version’s manifest cannot be read, so whether another app calls this one is not known', from: 'manifest' });
    }
  }

  rows.sort((a, b) => (a.pushedAt ?? '').localeCompare(b.pushedAt ?? '') || a.app.localeCompare(b.app) || (a.versionId ?? '').localeCompare(b.versionId ?? ''));
  const byPath = Object.fromEntries(
    OLD_PATHS.map((path) => {
      const holding = rows.filter((r) => r.holds.some((m) => m.path === path));
      return [
        path,
        {
          apps: [...new Set(holding.map((r) => r.app))].sort(),
          versions: holding.length,
          unknownVersions: rows.filter((r) => r.unknown.some((m) => m.path === path)).length,
          scopes: holding.reduce((n, r) => n + r.scopes, 0),
        } satisfies OldPathSummary,
      ];
    }),
  ) as Record<OldPath, OldPathSummary>;
  const clear = rows.every((r) => r.holds.length === 0 && r.unknown.length === 0);
  return { clear, byPath, versions: rows, notRecorded: OLD_BUILD_NOT_RECORDED, reads: { versions: versions.size, verdicts: verdicts.size, records: records.size } };
}
