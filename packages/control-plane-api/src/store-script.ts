import {
  classifyPythonStoreModule,
  SCOPE_STORE_CANARY,
  STORE_CANARY_FIXTURE_FILE,
  STORE_CANARY_FIXTURE_MAX_ROWS,
  STORE_DRIVERS,
  scopeStoreCanaryScriptName,
  scopeStoreLoadedCanaryScriptName,
  storeDriverBasisAdmits,
  storeDriverReleaseDigest,
  storeCanaryFixture,
  type ScopeStoreNeed,
  type StoreCanaryFixture,
  type StoreDriverRegistration,
} from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { StoreDriverApprovalRecord } from '@substrat-run/kernel';
import { scopeStoreUploadPlan } from './deploy.js';
import { STORE_ISOLATION_BINDING, STORE_ISOLATION_LOADED, STORE_OBJECT_CLASS, STORE_RESERVED_BINDING_PREFIX } from './store-entry.generated.js';
import { withPythonStoreEntry, withSupervisedStoreEntry, type PythonStoreDriverRelease, type PythonStoreScript } from './store-entry.js';

/**
 * The binding that records which release a store script runs: the release bundle's
 * sha256 (D-63). In the entry's reserved prefix, so the driver's env never carries it.
 */
export const STORE_RELEASE_VAR = `${STORE_RESERVED_BINDING_PREFIX}_RELEASE`;

/**
 * The binding that records what else the script was built from: a digest over every module the
 * upload sent and its configuration. A changed entry, verifier, key list or flag changes it.
 */
export const STORE_BUILD_VAR = `${STORE_RESERVED_BINDING_PREFIX}_BUILD`;

/** The script's own release setting, shared by uploads and the D-65 revoke guard. */
export async function readStoreScriptSettings(
  opts: Pick<ScopeStoreEnsurerOptions, 'accountId' | 'namespace' | 'apiToken'>,
  scriptName: string,
): Promise<{ exists: boolean; release?: string; build?: string; isolation?: string }> {
  const url = `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}` +
    `/workers/dispatch/namespaces/${opts.namespace}/scripts/${encodeURIComponent(scriptName)}`;
  const res = await fetch(`${url}/settings`, { headers: { authorization: `Bearer ${opts.apiToken}` } });
  if (res.status === 404) return { exists: false };
  if (!res.ok) throw new ControlPlaneError(502, `store script settings failed (${res.status})`);
  const body = (await res.json()) as { result?: { bindings?: { name?: string; text?: string }[] } };
  const text = (name: string) => body.result?.bindings?.find((b) => b.name === name)?.text;
  const isolation = text(STORE_ISOLATION_BINDING);
  return { exists: true, release: text(STORE_RELEASE_VAR), build: text(STORE_BUILD_VAR), ...(isolation ? { isolation } : {}) };
}

/**
 * A driver's approvals as one request read them, after taking its hold on the driver (D-65): every
 * row, revoked ones included, beside the compiled registration that judges them. Read once per
 * push, serve, rebuild pass or rollout request, never cached across requests.
 */
export interface StoreDriverApprovals {
  readonly registration: StoreDriverRegistration;
  readonly records: readonly StoreDriverApprovalRecord[];
}

/**
 * The approval a move TO a release runs under: not revoked, and admitted by the registration's
 * isolation basis. A rollout, a rollback, the return after a failed rollout and every upload of a
 * script need one.
 */
export function liveApprovalOf(approvals: StoreDriverApprovals, sha256: string): StoreDriverApprovalRecord | undefined {
  return approvals.records.find((a) =>
    a.sha256 === sha256 && a.revokedAt === null && storeDriverBasisAdmits(approvals.registration.isolationBasis, a.sourceReferences));
}

/**
 * A release's canary fixture (#2814), parsed: a store dump (`{ tables }`) that holds rows, at most
 * `STORE_CANARY_FIXTURE_MAX_ROWS` of them. A release that
 * ships none, or one that is not that, is refused (422): by the canary ensurer before it uploads
 * anything, and by the canary before it calls anything.
 */
export function canaryFixtureOf(bytes: Uint8Array | undefined): StoreCanaryFixture {
  const where = `driver_<package>/${STORE_CANARY_FIXTURE_FILE}`;
  if (!bytes) throw new ControlPlaneError(422, `canary refused: the release ships no canary fixture (${where})`);
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    json = undefined;
  }
  const parsed = storeCanaryFixture.safeParse(json);
  if (!parsed.success) throw new ControlPlaneError(422, `canary refused: ${where} is not a store dump ({ tables })`);
  const rows = parsed.data.tables.reduce((n, t) => n + t.rows.length, 0);
  if (rows === 0) throw new ControlPlaneError(422, `canary refused: ${where} holds no rows`);
  if (rows > STORE_CANARY_FIXTURE_MAX_ROWS) {
    throw new ControlPlaneError(422, `canary refused: ${where} holds more than ${STORE_CANARY_FIXTURE_MAX_ROWS} rows`);
  }
  return parsed.data;
}

/** The bytes of a release's canary fixture, if it ships one. */
const fixtureBytesOf = (release: PythonStoreDriverRelease): Uint8Array | undefined =>
  release.modules.find((module) => classifyPythonStoreModule(module.name).kind === 'canaryFixture')?.content;

/**
 * The facts of a release a script is LEAVING: any of its approval rows, revoked or not. Its facts
 * are fixed at its first approval, so every row agrees, and a revoked release can still be left.
 */
export function approvalFactsOf(approvals: StoreDriverApprovals, sha256: string): StoreDriverApprovalRecord | undefined {
  return approvals.records.find((a) => a.sha256 === sha256);
}

/**
 * Which approved fact a move from the release `running` to `target` would lower, or null when
 * neither is lowered (D-65, #3175). A store's objects may already hold what `running` wrote: its
 * migrations (`schema`) and the level-0 foundation a driver rewrites in place when it wakes one
 * (`foundation`). Neither can be undone by running earlier code. A target that states no foundation
 * lowers a running release that states one, since its objects already carry it.
 */
export function loweredFactOf(
  target: Pick<StoreDriverApprovalRecord, 'schema' | 'foundation'>,
  running: Pick<StoreDriverApprovalRecord, 'schema' | 'foundation'>,
): { fact: 'schema' | 'foundation'; from: number; to: number | null } | null {
  if (target.schema < running.schema) return { fact: 'schema', from: running.schema, to: target.schema };
  if (running.foundation !== null && (target.foundation === null || target.foundation < running.foundation)) {
    return { fact: 'foundation', from: running.foundation, to: target.foundation };
  }
  return null;
}

/** One release of a driver's code, as the publish flow stores it (#2297). */
export interface StoreDriverReleaseArtifact extends PythonStoreDriverRelease {
  /** The commit the bundle was built from. A reviewer reads it; the upload checks the sha256. */
  readonly sourceCommit: string;
  /**
   * The sha256 the loader read these bytes as (its storage key). When present, the bytes must
   * hash to it, so a store that answers other bytes under a key is refused, not uploaded.
   */
  readonly sha256?: string;
}

export interface ScopeStoreEnsurerOptions {
  accountId: string;
  namespace: string;
  apiToken: string;
  /** The `caller` audience's public keys, raw Ed25519, base64url. A list, so a key can rotate. */
  callerPublicKeys: readonly string[];
  /** The `platform` audience's public keys, in the same form. Never one of the caller's. */
  platformPublicKeys: readonly string[];
  drivers?: readonly StoreDriverRegistration[];
  /**
   * A release's bytes. With `sha256`, that release: the one the script runs, or the one a
   * rollout moves it to. Without it, the driver's current good release (#2300). Undefined when
   * there is none.
   */
  loadRelease: (input: {
    readonly driver: string;
    readonly vertical: string;
    readonly sha256?: string;
  }) => Promise<StoreDriverReleaseArtifact | undefined>;
  /** The driver's approvals, read by the caller under its hold (`readStoreDriverApprovals`). */
  approvals: StoreDriverApprovals;
  /**
   * D-70's switch (#4596), the control plane's `STORE_LOADED_ISOLATES`, off by default. On, a vertical's
   * store script that does not exist yet is uploaded with the supervised entry, which runs the driver in
   * a loaded isolate of its own: its objects are all new, so none holds data in its own storage. A
   * script that exists keeps the entry it has. A script that records `SUBSTRAT_STORE_ISOLATION=loaded`
   * is rebuilt supervised whatever this says, since its objects' data lives in their driver facets and
   * the other entry could not reach it. On, a driver's release is also canaried under the supervised
   * entry, in `scopeStoreLoadedCanaryScriptName(driver)`, beside today's canary (part 3). Off, that
   * script is never written, and a rollout and a rebuild never read it. A revoke reads it whatever
   * the switch says, and refuses while one left behind still runs the release it revokes.
   */
  loadedIsolates?: boolean;
}

/**
 * What the platform builds every store script from, as one digest (#2309): the entry, its
 * verifier, the compatibility date and flags, and both key lists. It is the build digest of one
 * fixed probe release, so it changes exactly when the platform's half of every script's build
 * changes (a key added, dropped or revoked, an entry or verifier fix) and never when a driver's
 * release does. The fleet rebuild converges every script on it.
 */
export async function storePlatformFingerprint(
  keys: Pick<ScopeStoreEnsurerOptions, 'callerPublicKeys' | 'platformPublicKeys'>,
): Promise<string> {
  const probe = 'driver_substrat_probe/probe.py';
  const built = withPythonStoreEntry(
    { entry: probe, modules: [{ name: probe, content: new Uint8Array() }] },
    { className: 'Probe', script: 'substrat-store-probe', callerPublicKeys: keys.callerPublicKeys, platformPublicKeys: keys.platformPublicKeys },
  );
  // D-70: the supervised entry is the platform's half of a supervised script, so a fix to it moves the fingerprint too.
  const supervised = withSupervisedStoreEntry(
    { language: 'py', entry: probe, modules: [{ name: probe, content: new Uint8Array() }] },
    { className: 'Probe', script: 'substrat-store-probe', callerPublicKeys: keys.callerPublicKeys, platformPublicKeys: keys.platformPublicKeys },
  );
  return buildDigest({
    ...built,
    modules: [...built.modules, ...supervised.modules],
    bindings: [...built.bindings, ...supervised.bindings],
  });
}

/** Everything the upload sends, as one digest, so a script built from anything else differs. */
async function buildDigest(script: PythonStoreScript): Promise<string> {
  const { modules, ...config } = script;
  const named = modules.map((module) => ({ name: `module/${module.name}/${module.contentType}`, content: module.content }));
  return storeDriverReleaseDigest({
    entry: named[0]!.name,
    modules: [...named, { name: 'config', content: new TextEncoder().encode(JSON.stringify(config)) }],
  });
}

/**
 * Put every (driver, vertical) store script a vertical's stores need in place, before the
 * vertical's own upload (#2210, D-63). A push or a serve never moves a script to another
 * release: only a rollout or a rollback does (#2300), and it says so with `to`.
 *
 * - No `to`, no script yet: it is uploaded at the driver's current good release.
 * - No `to`, a script: it is rebuilt at the release it already runs, and uploaded again only when
 *   what it was built from changed (the platform's entry, the verifier, a key list, a flag), so a
 *   fix or a key rotation reaches it without a release moving.
 * - `to`: the script is moved to that release, or left alone when it already runs it, built the
 *   same way. Re-running a rollout therefore converges and uploads nothing twice.
 *
 * Every upload hashes the module bytes it is about to send and refuses (422) bytes whose sha256
 * has no live approval (D-65), or that are not the release asked for. That holds for a rebuild
 * where the script stands too, so a script running a revoked release is not uploaded again until a
 * rollout moves it. A driver with no release to run is refused (409). A script is never moved to a
 * release whose approved `schema` or `foundation` is lower than that of the release it runs (409,
 * {@link loweredFactOf}), judged from that release's approval facts, revoked or not: its objects may
 * have migrated, or had their foundation rewritten in place. The class the entry loads
 * is the approval's. The runtime's own failures are 502. Answers how many scripts were uploaded.
 */
export function createScopeStoreEnsurer(opts: ScopeStoreEnsurerOptions) {
  const ensure = scriptEnsurer(opts);
  return async (input: {
    vertical: string;
    stores: readonly ScopeStoreNeed[];
    to?: string;
    /** The fleet rebuild (#2309): a script that does not exist is left alone, never uploaded. */
    existingOnly?: boolean;
  }): Promise<{ uploaded: number }> => {
    const plan = scopeStoreUploadPlan({ vertical: input.vertical, stores: input.stores, drivers: opts.drivers });
    let uploaded = 0;
    for (const script of plan.scripts) {
      if ((await ensure(script, input.to, { existingOnly: input.existingOnly, mayLoad: true })).uploaded) uploaded++;
    }
    return { uploaded };
  };
}

/**
 * Put a driver's release in the platform's canary script (D-63, #2300), where it is canaried
 * before any vertical's script moves: `scopeStoreCanaryScriptName(driver)`, built and checked as a
 * vertical's script is, except that it may move to a lower `schema`: every canary object is fresh
 * and wiped, so none holds migrated data. With `existingOnly` instead of `to`, the fleet rebuild
 * (#2309): the canary script is rebuilt at the release it runs, and left alone when there is none.
 * Answers the script's name, whether it was uploaded, and the release's canary fixture (#2814):
 * the bytes of its `driver_<package>/substrat_canary.json`, from the release the ensurer just
 * hashed and judged, or undefined when it ships none or no release was loaded.
 */
export function createStoreCanaryEnsurer(opts: ScopeStoreEnsurerOptions) {
  return async (input: StoreCanaryTarget): Promise<StoreCanaryEnsured> => {
    const driver = (opts.drivers ?? STORE_DRIVERS).find((k) => k.driver === input.driver);
    if (!driver) throw new ControlPlaneError(403, `scope store driver '${input.driver}' is not registered`);
    const scriptName = scopeStoreCanaryScriptName(driver.driver);
    const to = 'to' in input ? input.to : undefined;
    // A rollout's target must carry a usable fixture, judged before the script is put, so a release
    // that cannot be canaried never reaches the canary script. The rebuild keeps what runs there.
    const rule = { anySchema: true, existingOnly: 'existingOnly' in input, fixture: to !== undefined };
    const ensured = await scriptEnsurer(opts)({ driver: driver.driver, vertical: SCOPE_STORE_CANARY, scriptName }, to, rule);
    const fixture = ensured.release && fixtureBytesOf(ensured.release);
    // D-70, part 3: with the switch on, the same release in a canary script under the supervised entry,
    // moved and rebuilt with today's, so a release is canaried under both entries before any app moves.
    // Its objects are fresh on every run and hold the release's fixture only. Off, it is not touched.
    let loaded: { scriptName: string; uploaded: boolean } | undefined;
    if (opts.loadedIsolates === true) {
      const loadedName = scopeStoreLoadedCanaryScriptName(driver.driver);
      const put = await scriptEnsurer(opts)({ driver: driver.driver, vertical: SCOPE_STORE_CANARY, scriptName: loadedName }, to, { ...rule, supervise: true });
      if (put.release) loaded = { scriptName: loadedName, uploaded: put.uploaded };
    }
    return {
      scriptName,
      uploaded: ensured.uploaded || loaded?.uploaded === true,
      ...(fixture ? { fixture } : {}),
      ...(loaded ? { supervisedScriptName: loaded.scriptName } : {}),
    };
  };
}

/**
 * The canary script, whether anything was uploaded, the release's canary fixture, and, with the
 * loaded-isolate switch on, the supervised canary script the release is also canaried in (D-70).
 */
export interface StoreCanaryEnsured {
  scriptName: string;
  uploaded: boolean;
  fixture?: Uint8Array;
  supervisedScriptName?: string;
}

/** Where the canary script goes: to a release (a rollout), or rebuilt where it is (the fleet rebuild). */
export type StoreCanaryTarget = { driver: string; to: string } | { driver: string; existingOnly: true };

interface EnsuredScript {
  readonly driver: string;
  readonly vertical: string;
  readonly scriptName: string;
}

function scriptEnsurer(opts: ScopeStoreEnsurerOptions) {
  const scriptUrl = (name: string) =>
    `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}` +
    `/workers/dispatch/namespaces/${opts.namespace}/scripts/${encodeURIComponent(name)}`;

  /** Whether the script was uploaded, and the release it was judged at: hashed, approved, and built. */
  return async (
    script: EnsuredScript,
    to: string | undefined,
    rule: { anySchema?: boolean; existingOnly?: boolean; fixture?: boolean; mayLoad?: boolean; supervise?: boolean } = {},
  ): Promise<{ uploaded: boolean; release?: PythonStoreDriverRelease }> => {
    if (opts.approvals.registration.driver !== script.driver) {
      throw new ControlPlaneError(500, `store script '${script.scriptName}' was handed the approvals of driver '${opts.approvals.registration.driver}'`);
    }
    const current = await readStoreScriptSettings(opts, script.scriptName);
    if (rule.existingOnly && !current.exists) return { uploaded: false };
    if (current.exists && !current.release) {
      // Not an upload of this code. Which release it runs cannot be told, so it is not guessed.
      throw new ControlPlaneError(409, `store script '${script.scriptName}' records no release`);
    }
    const wanted = to ?? current.release;
    const release = await opts.loadRelease({
      driver: script.driver,
      vertical: script.vertical,
      ...(wanted ? { sha256: wanted } : {}),
    });
    if (!release) {
      throw new ControlPlaneError(
        409,
        wanted
          ? `driver '${script.driver}' release ${wanted} is not stored`
          : `driver '${script.driver}' has no release rolled out to '${script.vertical}'`,
      );
    }
    // The bytes about to be sent, copied once and hashed now: never a hash taken when they
    // arrived (D-63). The copy is what is built from and sent, so the hashed bytes are the
    // sent bytes whatever the loader keeps or shares.
    const loaded: PythonStoreDriverRelease = {
      entry: release.entry,
      modules: release.modules.map((module) => ({ name: module.name, content: new Uint8Array(module.content) })),
    };
    const sha256 = await storeDriverReleaseDigest(loaded).catch((e: unknown) => {
      throw new ControlPlaneError(422, e instanceof Error ? e.message : String(e));
    });
    const asked = wanted ?? release.sha256;
    if (asked && sha256 !== asked) {
      throw new ControlPlaneError(422, `driver '${script.driver}' release ${asked} loaded as other bytes (${sha256})`);
    }
    const approval = liveApprovalOf(opts.approvals, sha256);
    if (!approval) {
      throw new ControlPlaneError(422, `driver '${script.driver}' release ${sha256} has no live approval; roll '${script.scriptName}' out to an approved release`);
    }
    if (rule.fixture) canaryFixtureOf(fixtureBytesOf(loaded));
    if (current.release && current.release !== sha256 && !rule.anySchema) {
      const running = approvalFactsOf(opts.approvals, current.release);
      if (!running) {
        throw new ControlPlaneError(409, `store script '${script.scriptName}' runs ${current.release}, which was never approved, so its schema cannot be judged`);
      }
      const lowered = loweredFactOf(approval, running);
      if (lowered) {
        throw new ControlPlaneError(
          409,
          `store script '${script.scriptName}' runs ${lowered.fact} ${lowered.from}; release ${sha256} has ${lowered.fact} ${lowered.to ?? 'none'}, and a script never moves to a lower one. ` +
            `To undo a ${lowered.fact}-raising rollout that stopped part way, converge it forward: post that rollout again`,
        );
      }
    }
    // D-70: supervised once, supervised for good; new only while the switch is on. The supervised canary always.
    const supervised =
      rule.supervise === true || current.isolation === STORE_ISOLATION_LOADED || (rule.mayLoad === true && opts.loadedIsolates === true && !current.exists);
    let built: PythonStoreScript;
    try {
      const entryOptions = {
        className: approval.className,
        script: script.scriptName,
        callerPublicKeys: opts.callerPublicKeys,
        platformPublicKeys: opts.platformPublicKeys,
      };
      built = supervised ? withSupervisedStoreEntry({ language: 'py', ...loaded }, entryOptions) : withPythonStoreEntry(loaded, entryOptions);
    } catch (e) {
      throw new ControlPlaneError(422, e instanceof Error ? e.message : String(e));
    }
    const build = await buildDigest(built);
    if (current.exists && current.release === sha256 && current.build === build) return { uploaded: false, release: loaded };
    await put(scriptUrl(script.scriptName), script.scriptName, built, { sha256, build, first: !current.exists });
    return { uploaded: true, release: loaded };
  };
  async function put(
    url: string,
    scriptName: string,
    built: PythonStoreScript,
    upload: { sha256: string; build: string; first: boolean },
  ): Promise<void> {
    const metadata = {
      main_module: built.mainModule,
      compatibility_date: built.compatibilityDate,
      compatibility_flags: built.compatibilityFlags,
      bindings: [
        ...built.bindings,
        { type: 'plain_text', name: STORE_RELEASE_VAR, text: upload.sha256 },
        { type: 'plain_text', name: STORE_BUILD_VAR, text: upload.build },
      ],
      // The first upload declares the object class. Two pushes that both find no script both
      // send this tag; the second is refused by the runtime (502), and a retry finds the script.
      ...(upload.first ? { migrations: { new_tag: 'v1', new_sqlite_classes: [STORE_OBJECT_CLASS] } } : {}),
    };
    const form = new FormData();
    form.set('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }), 'metadata.json');
    for (const module of built.modules) {
      // Sent as built, not copied again: every module is the ensurer's own copy or the entry's
      // own encoding, so its buffer is an ArrayBuffer, and these are the bytes that were hashed.
      form.set(module.name, new Blob([module.content as Uint8Array<ArrayBuffer>], { type: module.contentType }), module.name);
    }
    const res = await fetch(url, { method: 'PUT', headers: { authorization: `Bearer ${opts.apiToken}` }, body: form });
    if (!res.ok) throw new ControlPlaneError(502, `store script upload failed (${res.status}) for '${scriptName}'`);
  }
}
