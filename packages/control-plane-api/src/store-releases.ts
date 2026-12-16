/**
 * A store driver's releases: stored, canaried, rolled out and rolled back (D-63, #2300).
 *
 * The bytes live outside the directory, content-addressed under `<driver>/<sha256>`, where the
 * sha256 is `storeDriverReleaseDigest` of the bundle, computed here when it arrives and again by
 * the ensurer before every upload of it, restore and rollback included. The directory holds who
 * uploaded which release from which commit, every rollout, and the current good release
 * (`store-driver-releases.ts` in the kernel).
 *
 * A rollout is one request across a fleet. It holds the driver exclusively for its whole length,
 * renewing the hold before every upload, so no push or serve rebuilds a script between the
 * rollout's read and its upload, and two rollouts never interleave. It canaries the release on the
 * platform's own object first, and no vertical's script moves unless every reserved operation
 * answered there. Then it moves each vertical that ever declared the driver, at most
 * {@link ROLLOUT_VERTICALS_PER_REQUEST} uploads and {@link ROLLOUT_WALKS_PER_REQUEST} verticals
 * walked per request. A bigger fleet ends the request `paused`, and posting the same rollout (or
 * rollback) again continues it from the attempt's walk ledger (#2312), so a fleet of any size
 * converges, a rollback included. A request that stops on a failure ends `failed` or `diverged`.
 */
import {
  STORE_CANARY_FIXTURE_FILE,
  STORE_RELEASE_MAX_BYTES,
  STORE_SETTINGS_COLUMNS,
  STORE_SETTINGS_REFUSAL,
  STORE_SETTINGS_TABLE,
  StoreError,
  scopeStoreCanaryObjectName,
  scopeStoreCanaryScriptName,
  scopeStoreScriptName,
  storeDriverReleaseDigest,
  storeDriverReleaseUpload,
  settingsRevision,
  type PlatformActorId,
  type ReservedStoreOperation,
  type ScopeDumpTable,
  type ScopeStoreNeed,
  type StoreCanaryFixture,
  type StoreDriverRegistration,
} from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import {
  createUlid,
  readStoreDump,
  runtimeSha256,
  storeDumpPages,
  ulid,
  writeStoreDumpPages,
  type ReservedStoreCall,
  type HostAdmin,
  type StoreDriverApprovalRecord,
  type StoreDriverRolloutAction,
  type StoreDriverRolloutRecord,
  type StoreDriverRolloutTarget,
} from '@substrat-run/kernel';
import { assertPythonDriverModules } from './store-entry.js';
import {
  approvalFactsOf,
  loweredFactOf,
  canaryFixtureOf,
  liveApprovalOf,
  type ScopeStoreEnsurerOptions,
  type StoreDriverApprovals,
  type StoreDriverReleaseArtifact,
} from './store-script.js';

/** Where a release's bytes are kept: an object store keyed by driver and sha256. */
export interface StoreReleaseBytes {
  get(key: string): Promise<Uint8Array | undefined>;
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** Object metadata is read before opening approval bytes. */
  head(key: string): Promise<{ size: number } | undefined>;
  open(key: string): Promise<{ size: number; body: ReadableStream<Uint8Array> } | undefined>;
}

/** The JSON/base64 envelope around at most STORE_RELEASE_MAX_BYTES of module bytes. */
export const STORE_RELEASE_STORED_MAX_BYTES = Math.ceil((STORE_RELEASE_MAX_BYTES * 4) / 3) + 1024 * 1024;

/** The key a release's bytes are stored under. */
export const storeReleaseKey = (driver: string, sha256: string): string => `${driver}/${sha256}`;

/** How long a rollout's exclusive hold lives between renewals. */
export const ROLLOUT_HOLD_TTL_MS = 10 * 60_000;
/**
 * How long a push's or a serve's shared hold lives. It is renewed before each driver's upload; one
 * driver's upload (a settings read and at most one upload per script) must fit inside it, or a
 * rollout could take the driver before that upload lands. The same lease as a rollout's.
 */
export const PUSH_HOLD_TTL_MS = 10 * 60_000;
/**
 * The verticals one rollout request moves. Each costs a settings read and at most one upload,
 * plus a hold renewal, so a request stays well inside a Worker invocation's subrequest budget.
 * A fleet bigger than this is moved over several requests (the rollout answers `complete: false`).
 */
export const ROLLOUT_VERTICALS_PER_REQUEST = 100;
/**
 * The verticals one rollout request walks. Every one costs a settings read and a hold renewal even
 * when it is already at the release, so a request that reaches this many ends `paused` and the
 * next continues from the walk ledger (#2312). It also bounds what a failure returns: an attempt
 * that reached more ends `diverged` without returning any, and a rollback, paged the same way,
 * converges them.
 */
export const ROLLOUT_WALKS_PER_REQUEST = 300;

/**
 * A driver's approvals for one request, read after it takes its hold on the driver (D-65, Q13). A
 * failed read refuses (503): it never counts as approved, and nothing is cached.
 */
export async function readStoreDriverApprovals(
  admin: HostAdmin,
  actor: PlatformActorId,
  registration: StoreDriverRegistration,
): Promise<StoreDriverApprovals> {
  let records: readonly StoreDriverApprovalRecord[];
  try {
    records = await admin.storeDriverApprovals(actor, registration.driver);
  } catch {
    throw new ControlPlaneError(503, `the approvals of scope store driver '${registration.driver}' could not be read; try again shortly`);
  }
  return { registration, records };
}

/**
 * The settings fact of what a driver's scripts run now (D-100): the namespaces every release they
 * may run takes, or null when any of them records no settings fact, or none is known. Those releases
 * are the current good one and the target of every rollout or rollback since it that is still
 * rolling, paused or diverged: while one is, a script may run either, and which one is the script's
 * to say. Null is the safe answer for the reserved table (D-100, "Four technical details"): a restore
 * into a store whose release might know nothing of it drops it from the stage rather than send it a
 * table it may refuse. Facts are fixed at a release's first approval, so any of its rows, revoked or
 * not, answers them.
 *
 * It reads the driver's whole rollout history and every approval of it, not only the rows it needs:
 * the host has no narrower read of either, and both grow with a driver's releases, which people
 * approve and roll out one at a time, never with tenants, scopes or data. A failed read refuses (503);
 * anything else a read throws is a fault and is thrown as it is.
 */
export async function runningStoreSettingsOf(admin: HostAdmin, actor: PlatformActorId, driver: string): Promise<readonly string[] | null> {
  let state: Awaited<ReturnType<HostAdmin['storeDriverState']>>;
  let records: readonly StoreDriverApprovalRecord[];
  try {
    [state, records] = await Promise.all([admin.storeDriverState(actor, driver), admin.storeDriverApprovals(actor, driver)]);
  } catch (e) {
    if (!(e instanceof ControlPlaneError || e instanceof StoreError)) throw e;
    throw new ControlPlaneError(503, `the releases of scope store driver '${driver}' could not be read; try again shortly`, undefined, { cause: e });
  }
  const since = state.current?.seq ?? 0;
  const unfinished = state.rollouts.filter((r) => r.seq > since && (r.state === 'rolling' || r.state === 'paused' || r.state === 'diverged'));
  const running = new Set([...(state.current ? [state.current.sha256] : []), ...unfinished.map((r) => r.sha256)]);
  let taken: readonly string[] | null = null;
  for (const sha256 of running) {
    const settings = records.find((a) => a.sha256 === sha256)?.settings ?? null;
    if (settings === null) return null;
    taken = taken === null ? settings : taken.filter((namespace) => settings.includes(namespace));
  }
  return taken;
}

/**
 * What a control plane's registration of a driver admits, as one digest (D-65, approval RFC §5
 * step 5): the driver and its isolation basis, the two facts that decide which releases a version
 * admits. Its page size, the verticals it serves and its erasure state are left out: a deploy that
 * changes only those does not change which releases may run.
 */
export async function storeDriverRegistrationDigest(registration: Pick<StoreDriverRegistration, 'driver' | 'isolationBasis'>): Promise<string> {
  const basis = registration.isolationBasis;
  const canonical = JSON.stringify([registration.driver, basis.kind, basis.kind === 'decisionRecord' ? basis.decisionRecord : null]);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A person's attestation that no control-plane deploy was rolling out, made under one registration. */
export interface StoreDriverDeployAttestation {
  readonly actor: string;
  readonly at: string;
  readonly registrationDigest: string;
}

/** How many audit rows of one kind the gate reads, newest first, before it stops looking. */
export const STORE_DEPLOY_ATTESTATION_SCAN = 500;
const ATTESTATION_PAGE = 100;

type AdminRow = Awaited<ReturnType<HostAdmin['auditLog']>>[number];

/**
 * The first row, newest first, that `match` accepts, reading at most `max` rows of `action`, and
 * stopping early once `stop` says the rest are too old. A log that cannot be read refuses (503).
 */
export async function newestAdminRow<T>(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  action: AdminRow['action'] | AdminRow['action'][];
  max: number;
  unreadable: string;
  match: (entry: AdminRow) => T | undefined;
  stop?: (entry: AdminRow) => boolean;
}): Promise<T | undefined> {
  let read = 0;
  let cursor: string | undefined;
  while (read < input.max) {
    const limit = Math.min(ATTESTATION_PAGE, input.max - read);
    let page: AdminRow[];
    try {
      page = await input.admin.auditLog(input.actor, { action: input.action, order: 'desc', limit, ...(cursor ? { cursor } : {}) });
    } catch {
      throw new ControlPlaneError(503, input.unreadable);
    }
    for (const entry of page) {
      if (input.stop?.(entry)) return undefined;
      const found = input.match(entry);
      if (found !== undefined) return found;
    }
    read += page.length;
    if (page.length < limit) break;
    cursor = page.at(-1)!.id;
  }
  return undefined;
}

/**
 * The newest attestation, under this registration, that the deploy registering the driver has
 * finished (approval RFC §5 step 5). It is the audit row of a person's
 * `store-driver rebuild --deploy-finished`: that route is served only by a control plane that
 * registers the driver, and only to a person's staff sign-in, so "no control-plane deploy is rolling
 * out" said there means the registering deploy has finished. A row counts only when it names this
 * registration's digest, so an attestation made under another isolation basis, or by a control
 * plane that recorded none, does not. With `newerThan`, an audit row id, only a row written after it
 * counts. The read is bounded ({@link STORE_DEPLOY_ATTESTATION_SCAN} rows, newest first), so a fresh
 * attestation is always found; a log that cannot be read refuses (503), never counts as attested.
 */
export async function findStoreDriverDeployAttestation(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  registration: StoreDriverRegistration;
  newerThan?: string;
  /** For a test: fewer rows than {@link STORE_DEPLOY_ATTESTATION_SCAN}. */
  scan?: number;
}): Promise<StoreDriverDeployAttestation | undefined> {
  const { registration, newerThan } = input;
  const registrationDigest = await storeDriverRegistrationDigest(registration);
  return newestAdminRow({
    admin: input.admin,
    actor: input.actor,
    action: 'rebuildStoreDriver',
    max: input.scan ?? STORE_DEPLOY_ATTESTATION_SCAN,
    unreadable: `the attestations for scope store driver '${registration.driver}' could not be read; try again shortly`,
    // Audit ids are ULIDs one writer mints in order, so a row at or before `newerThan` is not newer.
    ...(newerThan === undefined ? {} : { stop: (entry: AdminRow) => entry.id <= newerThan }),
    match: (entry) => {
      const after = entry.after as { driver?: unknown; deployFinished?: unknown; registrationDigest?: unknown } | null;
      return after?.driver === registration.driver && after.deployFinished === true && after.registrationDigest === registrationDigest
        ? { actor: entry.actor, at: entry.at, registrationDigest }
        : undefined;
    },
  });
}

/**
 * The audit row on which rollout `seq` of `driver` ended good, and the registration digest it was
 * moved under (null for a row from a control plane that recorded none). Undefined when it is not
 * among the newest {@link STORE_DEPLOY_ATTESTATION_SCAN} rollout rows.
 */
async function goodRolloutRow(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  driver: string;
  seq: number;
  scan?: number;
}): Promise<{ id: string; registrationDigest: string | null } | undefined> {
  return newestAdminRow({
    admin: input.admin,
    actor: input.actor,
    action: ['rollOutStoreDriver', 'rollBackStoreDriver'],
    max: input.scan ?? STORE_DEPLOY_ATTESTATION_SCAN,
    unreadable: `the rollouts of scope store driver '${input.driver}' could not be read; try again shortly`,
    match: (entry) => {
      const after = entry.after as { driver?: unknown; seq?: unknown; state?: unknown; registrationDigest?: unknown } | null;
      if (after?.driver !== input.driver || after.seq !== input.seq || after.state !== 'good') return undefined;
      return { id: entry.id, registrationDigest: typeof after.registrationDigest === 'string' ? after.registrationDigest : null };
    },
  });
}

/**
 * Where the first-rollout attestation gate stands for a driver's next rollout (approval RFC §5
 * step 5): the one judgement both the gate and the staff status read make, so the two cannot
 * disagree. `judged` is false when the newest rollout that ended good was moved under this
 * registration. Otherwise `reason` says why it is judged:
 * - `first`: no rollout of the driver has ended good;
 * - `basisChanged`: the newest that did was moved under another registration digest, or none;
 * - `notFound`: it is not among the newest rollout audit rows read, so it is judged (fail closed).
 *
 * A rollback never makes a rollout unjudged: only a good rollout's digest is compared, so a rollback
 * served after a deploy changed the basis does not stand in for the attestation. A judged rollout
 * needs an attestation under this registration, written after that good rollout when it was found,
 * so an attestation from an earlier time under the same basis does not count again. `attestation`
 * is the one that counts, or null; it is read only when the rollout is judged. Reads that fail
 * refuse (503).
 */
export interface StoreDriverDeployVerdict {
  readonly registrationDigest: string;
  readonly judged: boolean;
  readonly reason: 'first' | 'basisChanged' | 'notFound' | null;
  readonly attestation: StoreDriverDeployAttestation | null;
}

export async function storeDriverDeployVerdict(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  registration: StoreDriverRegistration;
  rollouts: readonly StoreDriverRolloutRecord[];
  /** For a test: fewer audit rows read than {@link STORE_DEPLOY_ATTESTATION_SCAN}. */
  scan?: number;
}): Promise<StoreDriverDeployVerdict> {
  const { registration } = input;
  const driver = registration.driver;
  const registrationDigest = await storeDriverRegistrationDigest(registration);
  const scan = input.scan === undefined ? {} : { scan: input.scan };
  const lastGood = [...input.rollouts].reverse().find((r) => r.action === 'rollout' && r.state === 'good');
  let newerThan: string | undefined;
  let reason: NonNullable<StoreDriverDeployVerdict['reason']> = 'first';
  if (lastGood) {
    const row = await goodRolloutRow({ admin: input.admin, actor: input.actor, driver, seq: lastGood.seq, ...scan });
    if (row?.registrationDigest === registrationDigest) return { registrationDigest, judged: false, reason: null, attestation: null };
    // Not found within the bound: judged, with no lower bound on the attestation.
    newerThan = row?.id;
    reason = row ? 'basisChanged' : 'notFound';
  }
  const attestation = await findStoreDriverDeployAttestation({ admin: input.admin, actor: input.actor, registration, ...(newerThan === undefined ? {} : { newerThan }), ...scan });
  return { registrationDigest, judged: true, reason, attestation: attestation ?? null };
}

/** The gate itself: a judged rollout with no attestation that counts is refused (409). */
async function assertStoreDriverDeployAttested(input: Parameters<typeof storeDriverDeployVerdict>[0]): Promise<void> {
  const verdict = await storeDriverDeployVerdict(input);
  if (!verdict.judged || verdict.attestation) return;
  const driver = input.registration.driver;
  const why = verdict.reason === 'first'
    ? `the first rollout of '${driver}'`
    : `a rollout of '${driver}' after a control-plane deploy changed which of its releases it admits`;
  throw new ControlPlaneError(
    409,
    `${why} waits for a person to attest that the control-plane deploy registering it has finished: ` +
      `once no deploy is rolling out, run \`substrat store-driver rebuild --driver ${driver} --deploy-finished\`, then post the rollout again`,
  );
}

export interface StoreDriverRevokeResult {
  approval: StoreDriverApprovalRecord;
  complete: boolean;
  remaining: number;
}

/** Walk the scripts' own settings under the driver's exclusive hold before a normal revoke. */
export async function runStoreDriverRevoke(input: {
  admin: HostAdmin; actor: PlatformActorId; driver: string; sha256: string;
  reason: string; emergency: boolean;
  readScriptRelease: (scriptName: string) => Promise<{ exists: boolean; release?: string }>;
  ensureCanary: (sha256: string) => Promise<unknown>;
  perRequestWalks?: number;
}): Promise<StoreDriverRevokeResult> {
  const { admin, actor, driver, sha256 } = input;
  const holder = ulid();
  if (!(await admin.holdStoreDriver(actor, { driver, holder, mode: 'exclusive', ttlMs: ROLLOUT_HOLD_TTL_MS }))) {
    throw new ControlPlaneError(409, `driver '${driver}' is held by a rollout or push; try the revoke again shortly`);
  }
  try {
    const approval = await admin.liveStoreDriverApproval(actor, driver, sha256);
    if (!approval) throw new ControlPlaneError(409, `release ${sha256} of '${driver}' has no live approval to revoke`);
    const state = await admin.storeDriverState(actor, driver);
    if (!input.emergency && state.current?.sha256 === sha256) {
      throw new ControlPlaneError(409, `release ${sha256} is current for '${driver}'; an emergency revoke with a reason is required`);
    }
    if (input.emergency) {
      return {
        approval: await admin.revokeStoreDriverRelease(actor, { approvalId: approval.approvalId, driver, sha256, holder, reason: input.reason, emergency: true }),
        complete: true, remaining: 0,
      };
    }
    const declarations = await admin.storeDriverDeclarations(actor, driver);
    if (declarations.unreadable.length > 0) {
      throw new ControlPlaneError(409, `driver '${driver}' cannot be revoked: ${declarations.unreadable.join(', ')} cannot name its store scripts; roll it out first`);
    }
    const rolloutSeq = state.rollouts.at(-1)?.seq ?? 0;
    const prior = await admin.storeDriverRevokeWalk(actor, approval.approvalId);
    const cursor = prior?.actor === actor && prior.reason === input.reason && prior.rolloutSeq === rolloutSeq ? prior.cursor : null;
    const verticals = declarations.verticals.map((v) => v.vertical).sort();
    const pending = verticals.filter((v) => cursor === null || v > cursor);
    const limit = input.perRequestWalks ?? ROLLOUT_WALKS_PER_REQUEST;
    if (!(Number.isInteger(limit) && limit > 0 && limit <= ROLLOUT_WALKS_PER_REQUEST)) {
      throw new ControlPlaneError(422, 'a revoke page needs a positive bounded walk limit');
    }
    const page = pending.slice(0, limit);
    const renew = async () => {
      const held = await admin.holdStoreDriver(actor, { driver, holder, mode: 'exclusive', ttlMs: ROLLOUT_HOLD_TTL_MS, renew: true });
      if (!held) throw new ControlPlaneError(409, `the hold on driver '${driver}' lapsed; post the revoke again`);
    };
    for (const vertical of page) {
      await renew();
      const script = scopeStoreScriptName(vertical, driver);
      let running: { exists: boolean; release?: string };
      try {
        running = await input.readScriptRelease(script);
      } catch {
        throw new ControlPlaneError(409, `store script '${script}' settings are unreadable; roll it out before revoking ${sha256}`);
      }
      if (running.exists && !running.release) {
        throw new ControlPlaneError(409, `store script '${script}' records no release; roll it out before revoking ${sha256}`);
      }
      if (running.release === sha256) {
        throw new ControlPlaneError(409, `store script '${script}' still runs ${sha256}; roll it out before revoking`);
      }
    }
    const remaining = pending.length - page.length;
    if (remaining > 0) {
      await admin.recordStoreDriverRevokeWalk(actor, { approvalId: approval.approvalId, driver, holder, cursor: page.at(-1)!, reason: input.reason, rolloutSeq });
      return { approval, complete: false, remaining };
    }
    await renew();
    const canary = scopeStoreCanaryScriptName(driver);
    let runningCanary: { exists: boolean; release?: string };
    try {
      runningCanary = await input.readScriptRelease(canary);
    } catch {
      throw new ControlPlaneError(409, `store canary '${canary}' settings are unreadable; roll it out before revoking ${sha256}`);
    }
    if (runningCanary.exists && !runningCanary.release) {
      throw new ControlPlaneError(409, `store canary '${canary}' records no release; roll it out before revoking ${sha256}`);
    }
    if (runningCanary.release === sha256 && state.current) {
      if (!(await admin.liveStoreDriverApproval(actor, driver, state.current.sha256))) {
        throw new ControlPlaneError(409, `current release ${state.current.sha256} of '${driver}' has no live approval for a canary move`);
      }
      await renew();
      await input.ensureCanary(state.current.sha256);
    }
    return {
      approval: await admin.revokeStoreDriverRelease(actor, { approvalId: approval.approvalId, driver, sha256, holder, reason: input.reason, emergency: false }),
      complete: true, remaining: 0,
    };
  } finally {
    await admin.releaseStoreDriverHold(actor, { driver, holder }).catch(() => undefined);
  }
}

type LoadRelease = ScopeStoreEnsurerOptions['loadRelease'];

const decodeBase64 = (text: string): Uint8Array => {
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    throw new ControlPlaneError(422, 'a release module is not base64');
  }
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
};

/**
 * A release bundle as uploaded or as stored, decoded and judged: the upload body's shape, the
 * decoded size cap, and the Python driver's module rule. Refusals are 422 (413 for the size).
 */
export function decodeStoreDriverRelease(raw: unknown): Omit<StoreDriverReleaseArtifact, 'sha256'> {
  const parsed = storeDriverReleaseUpload.safeParse(raw);
  if (!parsed.success) {
    throw new ControlPlaneError(422, `not a store driver release: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  }
  let total = 0;
  const modules = parsed.data.modules.map((module) => {
    const content = decodeBase64(module.contentBase64);
    total += content.byteLength;
    if (total > STORE_RELEASE_MAX_BYTES) {
      throw new ControlPlaneError(413, `a store driver release carries at most ${STORE_RELEASE_MAX_BYTES} module bytes`);
    }
    return { name: module.name, content };
  });
  const release = { sourceCommit: parsed.data.sourceCommit, entry: parsed.data.entry, modules };
  try {
    assertPythonDriverModules(release);
  } catch (e) {
    throw new ControlPlaneError(422, e instanceof Error ? e.message : String(e));
  }
  return release;
}

/** The stored form: the upload body again, so one decoder reads both. */
function encodeStoreDriverRelease(release: Omit<StoreDriverReleaseArtifact, 'sha256'>): Uint8Array {
  const base64 = (bytes: Uint8Array) => {
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  };
  return new TextEncoder().encode(
    JSON.stringify({
      sourceCommit: release.sourceCommit,
      entry: release.entry,
      modules: release.modules.map((m) => ({ name: m.name, contentBase64: base64(m.content) })),
    }),
  );
}

/**
 * Store a release's bytes and record them (D-63: bytes may be published before the pin lands).
 * The bytes go first, so a recorded release always has bytes; a retry of the same bundle writes
 * the same key and records nothing new.
 */
export async function storeDriverRelease(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  bytes: StoreReleaseBytes;
  driver: string;
  body: unknown;
}) {
  const release = decodeStoreDriverRelease(input.body);
  const sha256 = await storeDriverReleaseDigest(release).catch((e: unknown) => {
    throw new ControlPlaneError(422, e instanceof Error ? e.message : String(e));
  });
  const held = await input.admin.getStoreDriverRelease(input.actor, input.driver, sha256);
  if (held && held.sourceCommit !== release.sourceCommit) {
    throw new ControlPlaneError(409, `release ${sha256} of '${input.driver}' is stored as built from ${held.sourceCommit}`);
  }
  if (!held) await input.bytes.put(storeReleaseKey(input.driver, sha256), encodeStoreDriverRelease(release));
  return input.admin.recordStoreDriverRelease(input.actor, { driver: input.driver, sha256, sourceCommit: release.sourceCommit });
}

/**
 * The ensurer's loader over the stored bytes: a named release, or the driver's current good one.
 * Each answer carries the sha256 it was read as, which the ensurer holds the bytes to.
 */
export function storedReleaseLoader(input: { admin: HostAdmin; actor: PlatformActorId; bytes: StoreReleaseBytes }): LoadRelease {
  return async ({ driver, sha256 }) => {
    const wanted = sha256 ?? (await input.admin.storeDriverState(input.actor, driver)).current?.sha256;
    if (!wanted) return undefined;
    const raw = await input.bytes.get(storeReleaseKey(driver, wanted));
    if (!raw) return undefined;
    return { ...decodeStoredReleaseBytes(raw, driver, wanted), sha256: wanted };
  };
}

function decodeStoredReleaseBytes(raw: Uint8Array, driver: string, sha256: string) {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw new ControlPlaneError(422, `driver '${driver}' release ${sha256} is stored as something other than a release`);
  }
  return decodeStoreDriverRelease(json);
}

/** Verify the named stored bundle before an approval can be recorded. */
export async function approveStoredDriverRelease(input: {
  admin: HostAdmin; actor: PlatformActorId; bytes: StoreReleaseBytes;
  driver: string; sha256: string;
  approval: Omit<Parameters<HostAdmin['approveStoreDriverRelease']>[1], 'driver' | 'sha256'>;
}) {
  const { admin, actor, bytes, driver, sha256 } = input;
  const stored = await admin.getStoreDriverRelease(actor, driver, sha256);
  if (!stored) throw new ControlPlaneError(404, `release ${sha256} of '${driver}' is not stored`);
  const key = storeReleaseKey(driver, sha256);
  const head = await bytes.head(key);
  if (!head) throw new ControlPlaneError(404, `release ${sha256} of '${driver}' has no stored bytes`);
  if (!Number.isSafeInteger(head.size) || head.size < 0 || head.size > STORE_RELEASE_STORED_MAX_BYTES) {
    throw new ControlPlaneError(409, `release ${sha256} of '${driver}' has unverifiable stored bytes`);
  }
  const opened = await bytes.open(key);
  if (!opened) throw new ControlPlaneError(404, `release ${sha256} of '${driver}' has no stored bytes`);
  if (opened.size !== head.size) {
    await opened.body.cancel();
    throw new ControlPlaneError(409, `release ${sha256} of '${driver}' has unverifiable stored bytes`);
  }
  const reader = opened.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > head.size || size > STORE_RELEASE_STORED_MAX_BYTES) {
        throw new ControlPlaneError(409, `release ${sha256} of '${driver}' has unverifiable stored bytes`);
      }
      chunks.push(value);
    }
  } catch (e) {
    await reader.cancel().catch(() => undefined);
    throw e;
  } finally {
    reader.releaseLock();
  }
  if (size !== head.size) throw new ControlPlaneError(409, `release ${sha256} of '${driver}' has unverifiable stored bytes`);
  const raw = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    raw.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let release: ReturnType<typeof decodeStoredReleaseBytes>;
  try {
    release = decodeStoredReleaseBytes(raw, driver, sha256);
  } catch (e) {
    if (e instanceof ControlPlaneError && e.status === 422) {
      throw new ControlPlaneError(409, `release ${sha256} of '${driver}' has unverifiable stored bytes`);
    }
    throw e;
  }
  const digest = await storeDriverReleaseDigest(release, runtimeSha256()).catch(() => undefined);
  if (digest !== sha256 || release.sourceCommit !== stored.sourceCommit) {
    throw new ControlPlaneError(409, `release ${sha256} of '${driver}' differs from its stored digest or source commit`);
  }
  return admin.approveStoreDriverRelease(actor, { driver, sha256, ...input.approval });
}

/** The most pages one canary read takes: the object holds at most a small fixture, a row a page. */
const CANARY_MAX_PAGES = 1000;

/** One reserved call at the canary script, on the canary's object. */
export type CanaryCall = (target: { scriptName: string; objectName: string }, operation: ReservedStoreOperation, input?: unknown) => Promise<unknown>;

/**
 * A canary object's name. Each id comes from a mint of its own, so its 80 random bits are fresh
 * from `crypto.getRandomValues`: the shared mint would make the second id the first plus one
 * within a millisecond, and either id would then give the other away.
 */
export const canaryObjectName = (binding: string): string => scopeStoreCanaryObjectName(createUlid()(), createUlid()(), binding);

/**
 * A dump as one string to compare: `objects` is optional (#2820), and an absent list and an
 * empty one are the same table, so a driver that writes one and a fixture that omits it agree.
 */
const dumpText = (tables: readonly object[]) =>
  JSON.stringify(tables.map((t) => ({ ...t, objects: (t as { objects?: unknown[] }).objects ?? [] })));

/**
 * Every reserved operation, on a fresh object of the platform's own (D-63): its tenant and scope
 * ids are new ulids, from the runtime's CSPRNG, never in the directory, and its vertical segment
 * is no vertical's. Each answer is parsed by the call and asserted here; the first that is wrong
 * fails the canary. The object starts empty, takes the release's own fixture (#2814) and must
 * export it back unchanged, then builds its runtime over that data (`substrat.selfcheck`) and
 * must serve exactly the catalog the release's approval records, and report exactly the foundation
 * it records (#3175), or none when it records none. The object is wiped at the end.
 *
 * The dump moves in pages (D-69) through the kernel's own `readStoreDump` and `writeStoreDumpPages`,
 * the reader and the writer a backup and a restore use, at the smallest page the contract allows.
 * The fixture is staged a row a page, between a first and a last page that carry only its table
 * headings, so the stage is several pages whatever the fixture's size: a commit that keeps only its
 * first or its last page loses the rows, and one that counts fragments miscounts. A dump is compared
 * as its pages merge, so a driver that cuts its pages differently is not refused.
 *
 * A release whose approval records a settings fact (D-100) is held to the two settings operations
 * and the reserved table too; one that records none is sent neither, and nothing here changes for it.
 * - Every chain holds `_substrat_settings`, with exactly its two columns, and no other `_substrat_*`
 *   table, since a driver names no table of its own so. The fixture's round trip compares the other
 *   tables, and the settings table apart: the fixture gives no settings rows, so it holds none.
 * - On the fresh object every recorded namespace reads no document, and a namespace no release takes
 *   is refused `settings_unknown`, the one refusal the canary passes on.
 * - `substrat.selfcheck` names exactly the recorded namespaces.
 * - Before the fixture is loaded, while the object holds nothing else, the fixture's own document
 *   for each namespace is written and read back byte for byte, and the object's export is taken: it
 *   carries exactly those documents. A committed stage without settings rows leaves every namespace
 *   with no document; that export, staged and committed, brings each back byte for byte; the wipe
 *   removes them. So a commit that ignores the settings table, or keeps documents its stage does not
 *   hold, is refused, and the cycle costs a few calls a namespace, not another pass over the fixture.
 */
export async function canaryStoreRelease(input: {
  call: CanaryCall;
  scriptName: string;
  /** The bytes of the release's `driver_<package>/substrat_canary.json`, if it ships one. */
  fixture: Uint8Array | undefined;
  /** The catalog the release's approval records. */
  operations: readonly string[];
  /** The foundation version the release's approval records (#3175); null for a driver with none. */
  foundation?: number | null;
  /** The settings namespaces the release's approval records (D-100); null when it records no settings fact. */
  settings?: readonly string[] | null;
  binding?: string;
}): Promise<void> {
  const fixture = canaryFixtureOf(input.fixture);
  const settings = input.settings === undefined || input.settings === null ? null : [...input.settings].sort();
  const documents = settingsDocumentsOf(fixture, settings);
  const target = { scriptName: input.scriptName, objectName: canaryObjectName(input.binding ?? 'CANARY') };
  // The canary's own page cap passes through; anything a call throws, a store's refusal at its own
  // status included, is the release failing its canary (502), never the status the store answered.
  let capped: ControlPlaneError | undefined;
  const refused = (what: string, e: unknown) =>
    e === capped ? e : new ControlPlaneError(502, `canary refused: ${what} failed (${e instanceof Error ? e.message : String(e)})`);
  const step = async (operation: ReservedStoreOperation, check: (answer: unknown) => string | null, body?: unknown) => {
    let answer: unknown;
    try {
      answer = await input.call(target, operation, body);
    } catch (e) {
      throw refused(operation, e);
    }
    const wrong = check(answer);
    if (wrong) throw new ControlPlaneError(502, `canary refused: ${operation} ${wrong}`);
    return answer;
  };
  const ok = () => null;
  // The kernel's reader, bounded tighter than a store's chain: the canary's object holds a fixture.
  let pagesRead = 0;
  const call = ((operation: ReservedStoreOperation, body?: unknown) => {
    if (operation === 'substrat.export-page' && ++pagesRead > CANARY_MAX_PAGES) {
      throw (capped = new ControlPlaneError(502, `canary refused: substrat.export-page did not end in ${CANARY_MAX_PAGES} pages`));
    }
    return input.call(target, operation, body);
  }) as ReservedStoreCall;
  /** Every chain of a release with a settings fact holds the reserved table, as D-69 asks of every table, and no other reserved one. */
  const reservedTables = (tables: readonly ScopeDumpTable[]): string | null => {
    if (!settings) return null;
    const other = tables.find((t) => t.name.startsWith(RESERVED_TABLE_PREFIX) && t.name !== STORE_SETTINGS_TABLE);
    if (other) return `holds the reserved table ${other.name}, and a driver names no table of its own ${RESERVED_TABLE_PREFIX}*`;
    const table = tables.find((t) => t.name === STORE_SETTINGS_TABLE);
    if (!table) return `holds no ${STORE_SETTINGS_TABLE} table, and the approval records settings`;
    if (JSON.stringify(table.columns) !== JSON.stringify(STORE_SETTINGS_COLUMNS)) {
      return `holds ${STORE_SETTINGS_TABLE} with the columns [${table.columns.join(', ')}], not [${STORE_SETTINGS_COLUMNS.join(', ')}]`;
    }
    return null;
  };
  const read = async (check: (tables: readonly ScopeDumpTable[]) => string | null): Promise<ScopeDumpTable[]> => {
    pagesRead = 0;
    let tables: ScopeDumpTable[];
    try {
      tables = await readStoreDump(call, 1);
    } catch (e) {
      throw refused('substrat.export-page', e);
    }
    const wrong = reservedTables(tables) ?? check(tables);
    if (wrong) throw new ControlPlaneError(502, `canary refused: substrat.export-page ${wrong}`);
    return tables;
  };
  const holdsNone = (message: string) => (tables: readonly ScopeDumpTable[]) => (tables.some((t) => t.rows.length > 0) ? message : null);
  /** Each recorded namespace reads `document` (null for none), and the read names its revision. */
  const readSettings = async (expected: (namespace: string) => string | null, when: string) => {
    for (const namespace of settings ?? []) {
      const document = expected(namespace);
      const revision = document === null ? null : await settingsRevision(document);
      await step('substrat.read-settings', (a) => {
        const answer = a as { document: string | null; revision: string | null };
        if (answer.document === document && answer.revision === revision) return null;
        return document === null
          ? `answered a document for '${namespace}' ${when}`
          : `did not answer the document written for '${namespace}' byte for byte ${when}`;
      }, { namespace });
    }
  };
  /**
   * The documents on an object that holds nothing else: written and read back, carried by its
   * export, gone after a commit of a stage without them, back after a commit of that export, and
   * gone after the wipe.
   */
  const settingsCycle = async (documents: ReadonlyMap<string, string>) => {
    const written = (namespace: string) => documents.get(namespace)!;
    for (const [namespace, document] of documents) {
      const revision = await settingsRevision(document);
      await step('substrat.write-settings', (a) => {
        const answer = a as { revision: string | null; changed: boolean };
        return answer.changed && answer.revision === revision ? null : `did not store the document written for '${namespace}' on a fresh object`;
      }, { namespace, document, ifRevision: null });
    }
    await readSettings(written, 'after it was written');
    const expected = JSON.stringify([...documents].map((row) => JSON.stringify(row)).sort());
    const own = await read((tables) => {
      if (tables.some((t) => t.name !== STORE_SETTINGS_TABLE && t.rows.length > 0)) return 'exported rows other than settings documents from an object holding only those';
      const rows = tables.find((t) => t.name === STORE_SETTINGS_TABLE)!.rows;
      return JSON.stringify(rows.map((row) => JSON.stringify(row)).sort()) === expected
        ? null
        : `exported ${STORE_SETTINGS_TABLE} rows other than the documents written`;
    });
    const without = own.map((t) => (t.name === STORE_SETTINGS_TABLE ? { ...t, rows: [] } : t));
    try {
      await writeStoreDumpPages(call, storeDumpPages(without, 1));
    } catch (e) {
      throw refused(`loading a stage without ${STORE_SETTINGS_TABLE} rows (substrat.stage-page, substrat.commit-stage)`, e);
    }
    await readSettings(() => null, `after a commit of a stage that held no ${STORE_SETTINGS_TABLE} rows`);
    try {
      await writeStoreDumpPages(call, storeDumpPages(own, 1));
    } catch (e) {
      throw refused('loading its own export (substrat.stage-page, substrat.commit-stage)', e);
    }
    await readSettings(written, 'after its own export was committed');
    await step('substrat.wipe', ok);
    await readSettings(() => null, 'after its wipe');
  };
  await step('substrat.size', ok);
  await read(holdsNone('exported rows from an object holding none'));
  if (settings) {
    await readSettings(() => null, 'on a fresh object');
    // D-100: the step helper turns every throw into a 502, so this one call passes on its refusal.
    const unknown = unknownNamespace(settings);
    let answered = false;
    try {
      await input.call(target, 'substrat.read-settings', { namespace: unknown });
      answered = true;
    } catch (e) {
      if (!isSettingsUnknown(e)) throw refused('substrat.read-settings', e);
    }
    if (answered) throw new ControlPlaneError(502, `canary refused: substrat.read-settings answered '${unknown}', a namespace no release takes, rather than ${STORE_SETTINGS_REFUSAL.unknown.code}`);
    if (documents && documents.size > 0) await settingsCycle(documents);
  }
  const headings = fixture.tables.map((table) => ({ ...table, rows: [] }));
  const pages = storeDumpPages(fixture.tables, 1);
  try {
    await writeStoreDumpPages(call, [headings, ...pages, headings]);
  } catch (e) {
    throw refused('loading the fixture (substrat.stage-page, substrat.commit-stage)', e);
  }
  await read((tables) => {
    const others = settings ? tables.filter((t) => t.name !== STORE_SETTINGS_TABLE) : tables;
    if (dumpText(others) !== dumpText(fixture.tables)) return 'did not export the fixture it imported';
    return settings && tables.some((t) => t.name === STORE_SETTINGS_TABLE && t.rows.length > 0)
      ? `exported ${STORE_SETTINGS_TABLE} rows after a stage that held none`
      : null;
  });
  // A page sent again is held once, and a stage that is discarded is dropped, never committed.
  const dropped = ulid();
  const staged = (expected: boolean, otherwise: string) => (a: unknown) => ((a as { staged: boolean }).staged === expected ? null : otherwise);
  await step('substrat.stage-page', staged(true, 'did not stage a first page'), { stageId: dropped, seq: 0, tables: pages[0] });
  await step('substrat.stage-page', staged(false, 'staged a page it already held'), { stageId: dropped, seq: 0, tables: pages[0] });
  await step('substrat.discard-stage', (a) => ((a as { discarded: boolean }).discarded ? null : 'did not discard a stage it held'), { stageId: dropped });
  const approved = [...input.operations].sort();
  const foundation = input.foundation ?? null;
  await step('substrat.selfcheck', (a) => {
    const answer = a as { operations: string[]; foundation?: number; settings?: string[] };
    const served = [...answer.operations].sort();
    if (JSON.stringify(served) !== JSON.stringify(approved)) {
      return `serves [${served.join(', ')}], and the approval records [${approved.join(', ')}]`;
    }
    // #3175: the foundation the code brings is the one the approver read, or both say there is none.
    const reported = answer.foundation ?? null;
    if (reported !== foundation) return `reports foundation ${reported ?? 'none'}, and the approval records ${foundation ?? 'none'}`;
    // D-100: the namespaces the code takes are the ones the approver read, as a set. A release with no
    // settings fact is not asked: the field is the code's, and it is sent neither operation.
    if (!settings) return null;
    const taken = answer.settings ? [...answer.settings].sort() : null;
    if (JSON.stringify(taken) === JSON.stringify(settings)) return null;
    return `takes settings ${taken ? `[${taken.join(', ')}]` : 'none'}, and the approval records [${settings.join(', ')}]`;
  });
  await step('substrat.erase', (a) => ((a as { erased: number }).erased === 0 ? null : 'erased rows of a subject the object never held'), { subjectId: ulid() });
  await step('substrat.wipe', ok);
  await read(holdsNone('still holds rows after its wipe'));
}

/** The prefix of the tables only the platform names in a store's dump (D-100). */
const RESERVED_TABLE_PREFIX = '_substrat_';

/** A namespace the approval does not record: the canary's own label, made unlike every recorded one. */
const unknownNamespace = (settings: readonly string[]): string => {
  let label = 'substrat-canary-none';
  for (let n = 1; settings.includes(label); n++) label = `substrat-canary-none-${n}`;
  return label;
};

/** Whether a call threw a store's `settings_unknown`: the store's own error, or the plane's with it as the cause. */
const isSettingsUnknown = (e: unknown): boolean => {
  const store = e instanceof StoreError ? e : e instanceof Error && e.cause instanceof StoreError ? e.cause : undefined;
  return store?.storeCode === STORE_SETTINGS_REFUSAL.unknown.code && store.storeStatus === STORE_SETTINGS_REFUSAL.unknown.status;
};

/**
 * The fixture's document for each namespace the approval records (D-100), refused (422) before
 * anything is called when one is missing, or when the fixture gives one for a namespace the approval
 * does not record: a release with no settings fact gives none. A settings fixture names no reserved
 * table: its documents are its `settings`, and the table is the driver's to fill from them.
 */
function settingsDocumentsOf(fixture: StoreCanaryFixture, settings: readonly string[] | null): Map<string, string> | null {
  const where = `driver_<package>/${STORE_CANARY_FIXTURE_FILE}`;
  const unrecorded = Object.keys(fixture.settings ?? {}).find((namespace) => !settings?.includes(namespace));
  if (unrecorded !== undefined) {
    throw new ControlPlaneError(422, `canary refused: ${where} gives a settings document for '${unrecorded}', a namespace the approval does not record`);
  }
  if (!settings) return null;
  const reserved = fixture.tables.find((t) => t.name.startsWith(RESERVED_TABLE_PREFIX));
  if (reserved) {
    throw new ControlPlaneError(422, `canary refused: ${where} holds the reserved table ${reserved.name}; a release's settings documents are its fixture's settings`);
  }
  const documents = new Map<string, string>();
  for (const namespace of settings) {
    const document = fixture.settings && Object.hasOwn(fixture.settings, namespace) ? fixture.settings[namespace] : undefined;
    if (document === undefined) {
      throw new ControlPlaneError(422, `canary refused: ${where} gives no settings document for '${namespace}', a namespace the approval records`);
    }
    documents.set(namespace, document);
  }
  return documents;
}

export interface StoreDriverRolloutDeps {
  admin: HostAdmin;
  actor: PlatformActorId;
  registration: StoreDriverRegistration;
  sha256: string;
  action: StoreDriverRolloutAction;
  /**
   * Move one vertical's scripts of the driver to `to` (the push's ensurer, with `to`), judged
   * against the approvals this request read under its hold. Answers whether anything was
   * uploaded: false for a script already there, built the same way.
   */
  ensure: (input: { vertical: string; stores: readonly ScopeStoreNeed[]; to: string; approvals: StoreDriverApprovals }) => Promise<boolean>;
  /** Put `to` in the driver's canary script; answers its name and the release's canary fixture. */
  ensureCanary: (to: string, approvals: StoreDriverApprovals) => Promise<{ scriptName: string; fixture?: Uint8Array }>;
  callCanary: CanaryCall;
  /** For a test: a smaller batch than {@link ROLLOUT_VERTICALS_PER_REQUEST}. */
  perRequest?: number;
  /** For a test: fewer verticals walked per request than {@link ROLLOUT_WALKS_PER_REQUEST}. */
  perRequestWalks?: number;
  /** For a test: fewer audit rows read than {@link STORE_DEPLOY_ATTESTATION_SCAN}. */
  attestationScan?: number;
}

export interface StoreDriverRolloutResult {
  rollout: StoreDriverRolloutRecord;
  /** The verticals whose scripts this request uploaded. */
  moved: string[];
  /** False when verticals remain: post the same rollout again. */
  complete: boolean;
  /** The verticals not walked yet; 0 once complete. */
  remaining: number;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The hold lapsed, or another holder ended the rollout: nothing more may be moved under it. */
class HoldLost extends ControlPlaneError {
  constructor(driver: string) {
    super(409, `the hold on driver '${driver}' lapsed or its rollout was ended by another; post the rollout again to converge it`);
  }
}

/**
 * Move every script of a driver to a stored, approved release (D-63, D-65): hold, then the
 * approvals read and judged under it, then the canary, then each vertical. The target needs a live
 * approval (422), and its `schema` and `foundation` are never below the current release's, which is judged
 * from its approval facts even when it has been revoked (409). Both are judged under the exclusive
 * hold, so a revoke written before it is seen and none can be written during it. A failure after a vertical moved returns every vertical the attempt reached to the
 * release the rollout started from, rehashing those bytes as it uploads them, and ends `failed`.
 * It ends `diverged` instead, naming what is where, when there is nothing to return to (a driver's
 * first rollout), when returning would lower the stored schema or foundation, when the attempt reached more
 * verticals than one request returns, or when a return fails: the next rollout or rollback
 * converges every script. The hold is renewed before every upload, the returns included, and a
 * hold that cannot be renewed stops everything at once: another holder may be moving the same
 * scripts, so nothing is returned either. The hold is released however it ends.
 *
 * A fleet bigger than one request is paged (#2312). Each request walks at most
 * {@link ROLLOUT_WALKS_PER_REQUEST} verticals and uploads at most `perRequest` scripts; one that runs out
 * ends `paused`, and its end records what it walked in the attempt's ledger. Posting the same
 * rollout (or rollback) again continues the attempt and walks only declarations the ledger does
 * not hold, in (vertical, binding) order: a vertical declared between two requests, wherever it
 * sorts, is walked by the next one, and one walked is never walked again. A request ends `good`
 * only when the pending list it read under its exclusive hold was the whole of it and it walked
 * every vertical on it: no push can create a script while the hold is held, so nothing declared
 * can be left on another release.
 */
export async function runStoreDriverRollout(deps: StoreDriverRolloutDeps): Promise<StoreDriverRolloutResult> {
  const { admin, actor, registration, sha256 } = deps;
  const driver = registration.driver;
  const holder = ulid();
  if (!(await admin.holdStoreDriver(actor, { driver, holder, mode: 'exclusive', ttlMs: ROLLOUT_HOLD_TTL_MS }))) {
    throw new ControlPlaneError(409, `driver '${driver}' is being rolled out or an app declaring it is being pushed; try again shortly`);
  }
  try {
    // Written on every rollout's and rollback's audit rows, so the attestation gate can tell which
    // registration the current release was moved under. Taken after the hold, so nothing comes
    // between a request and its claim on the driver.
    const registrationDigest = await storeDriverRegistrationDigest(registration);
    if (!(await admin.getStoreDriverRelease(actor, driver, sha256))) {
      throw new ControlPlaneError(404, `release ${sha256} of '${driver}' is not stored`);
    }
    const approvals = await readStoreDriverApprovals(admin, actor, registration);
    const approved = liveApprovalOf(approvals, sha256);
    if (!approved) {
      throw new ControlPlaneError(422, `release ${sha256} of '${driver}' has no live approval; a person approves it first`);
    }
    const { current, rollouts } = await admin.storeDriverState(actor, driver);
    // The first-rollout attestation gate (approval RFC §5 step 5), on every control plane: a driver's
    // first rollout, and one after a deploy changed its registration, waits for a person's attestation
    // (`storeDriverDeployVerdict`). Judged under the hold, so a rollout another request made good
    // before it is seen. A rollback is not judged, by the owner's decision of 2026-12-06: it is the way
    // back, revoking the approval is what stops a release, and its audit rows record the digest.
    if (deps.action === 'rollout') {
      await assertStoreDriverDeployAttested({
        admin,
        actor,
        registration,
        rollouts,
        ...(deps.attestationScan === undefined ? {} : { scan: deps.attestationScan }),
      });
    }
    if (current && current.sha256 !== sha256) {
      const leaving = approvalFactsOf(approvals, current.sha256);
      if (!leaving) throw new ControlPlaneError(409, `the current release ${current.sha256} of '${driver}' was never approved, so its schema cannot be judged`);
      const lowered = loweredFactOf(approved, leaving);
      if (lowered) {
        throw new ControlPlaneError(
          409,
          `release ${sha256} has ${lowered.fact} ${lowered.to ?? 'none'}, below the current release's ${lowered.from}: ` +
            (lowered.fact === 'schema' ? 'objects may already have migrated' : 'objects may already hold its foundation'),
        );
      }
    }
    const walkMax = deps.perRequestWalks ?? ROLLOUT_WALKS_PER_REQUEST;
    const page = await admin.storeDriverRolloutPending(actor, { driver, sha256, action: deps.action, limit: walkMax });
    if (page.unreadable.length > 0) {
      throw new ControlPlaneError(
        409,
        `driver '${driver}' cannot be rolled out: ${page.unreadable.join(', ')} ha${page.unreadable.length === 1 ? 's a version' : 've versions'} whose stores cannot be named`,
      );
    }
    const row = await admin.beginStoreDriverRollout(actor, { driver, sha256, action: deps.action, holder, registrationDigest });
    const end = (state: 'good' | 'failed' | 'diverged', detail: string | null) =>
      admin.finishStoreDriverRollout(actor, { driver, seq: row.seq, holder, state, detail, registrationDigest });
    const renew = async () => {
      const held = await admin.holdStoreDriver(actor, { driver, holder, mode: 'exclusive', ttlMs: ROLLOUT_HOLD_TTL_MS, renew: true, rolloutSeq: row.seq });
      if (!held) throw new HoldLost(driver);
    };

    try {
      const { scriptName, fixture } = await deps.ensureCanary(sha256, approvals);
      await canaryStoreRelease({
        call: deps.callCanary, scriptName, fixture, operations: approved.operations, foundation: approved.foundation, settings: approved.settings,
      });
    } catch (e) {
      // No vertical's script moved in this request; the current release stays. A row the end
      // cannot write (the hold lapsed) reads as diverged, which is what it then is.
      await end('failed', message(e)).catch(() => undefined);
      throw e;
    }

    const budget = deps.perRequest ?? ROLLOUT_VERTICALS_PER_REQUEST;
    const moved: string[] = [];
    // Every vertical this request reached. A request that pauses failed at none of them, so its
    // paused end records exactly the verticals whose ensure answered.
    const reached: StoreDriverRolloutTarget[] = [];
    for (const target of page.verticals) {
      if (moved.length >= budget) break;
      try {
        await renew();
        reached.push(target);
        const stores = target.stores.map((s) => ({ binding: s.binding, driver }));
        if (await deps.ensure({ vertical: target.vertical, stores, to: sha256, approvals })) moved.push(target.vertical);
      } catch (e) {
        const detail = e instanceof HoldLost
          ? { state: 'diverged' as const, text: `Nothing was returned: ${reachedText(page.walked, reached)} may run ${sha256}.` }
          : await restore(deps, approvals, row, page.walked, reached, renew);
        await end(detail.state, `${target.vertical}: ${message(e)}. ${detail.text}`).catch(() => undefined);
        throw new ControlPlaneError(e instanceof ControlPlaneError ? e.status : 502, `${deps.action} of '${driver}' to ${sha256} stopped at ${target.vertical} (${message(e)}). ${detail.text}`);
      }
    }
    const remaining = page.pending - reached.length;
    if (remaining > 0) {
      const rollout = await admin.finishStoreDriverRollout(actor, {
        driver,
        seq: row.seq,
        holder,
        state: 'paused',
        detail: `this request walked ${reached.length} and moved ${moved.length}; ${remaining} app(s) not walked yet: post the same ${deps.action} again`,
        walked: reached,
        registrationDigest,
      });
      return { rollout, moved, complete: false, remaining };
    }
    return { rollout: await end('good', null), moved, complete: true, remaining: 0 };
  } finally {
    await admin.releaseStoreDriverHold(actor, { driver, holder }).catch(() => undefined);
  }
}

/** The verticals an attempt reached, for a refusal: earlier requests' count, then this one's names. */
const reachedText = (before: number, reached: readonly StoreDriverRolloutTarget[]) => {
  const names = reached.map((t) => t.vertical).join(', ');
  if (before === 0) return names || 'no app';
  return `${before} app(s) earlier requests of this attempt walked${names ? ` and ${names}` : ''}`;
};

/**
 * Return every vertical a failed attempt reached to the release it started from, where that is
 * allowed, renewing the hold before each upload: the ones its earlier requests walked (the
 * ledger), then the ones this request reached. A hold that cannot be renewed stops the return.
 * More than one request returns ({@link ROLLOUT_WALKS_PER_REQUEST}) returns nothing and ends diverged.
 */
async function restore(
  deps: StoreDriverRolloutDeps,
  approvals: StoreDriverApprovals,
  row: StoreDriverRolloutRecord,
  before: number,
  reached: readonly StoreDriverRolloutTarget[],
  renew: () => Promise<void>,
): Promise<{ state: 'failed' | 'diverged'; text: string }> {
  const from = row.fromSha256;
  const all = reachedText(before, reached);
  if (before + reached.length === 0) return { state: 'failed', text: 'No app moved.' };
  if (from === null) {
    return { state: 'diverged', text: `There is no earlier release to return to; ${all} may run ${deps.sha256}.` };
  }
  // Returning is a move TO `from`, so it needs a live approval; the release left is judged from
  // its approval facts.
  const returnTo = liveApprovalOf(approvals, from);
  if (!returnTo) {
    return { state: 'diverged', text: `${from} has no live approval to return to, so ${all} may run ${deps.sha256}.` };
  }
  const leaving = approvalFactsOf(approvals, deps.sha256);
  const lowered = leaving ? loweredFactOf(returnTo, leaving) : { fact: 'schema' as const, from: undefined, to: returnTo.schema };
  if (lowered) {
    return {
      state: 'diverged',
      text: `Returning to ${from} would lower the stored ${lowered.fact} (${lowered.from} to ${lowered.to ?? 'none'}), so ${all} may run ${deps.sha256}.`,
    };
  }
  const max = deps.perRequestWalks ?? ROLLOUT_WALKS_PER_REQUEST;
  if (before + reached.length > max) {
    return {
      state: 'diverged',
      text: `The attempt reached ${before + reached.length} apps, more than one request returns (${max}), so none was returned and they may run ${deps.sha256}: post a rollback, which converges every script on ${from} over as many requests as it takes.`,
    };
  }
  const earlier = before === 0 ? [] : (await deps.admin.storeDriverRolloutWalked(deps.actor, { driver: row.driver, seq: row.seq, limit: max })).verticals;
  const back = [...earlier, ...reached];
  const stuck: string[] = [];
  for (const [i, target] of back.entries()) {
    try {
      await renew();
    } catch {
      return { state: 'diverged', text: `The hold was lost while returning; ${back.slice(i).map((t) => t.vertical).join(', ')} may run ${deps.sha256}.` };
    }
    try {
      await deps.ensure({ vertical: target.vertical, stores: target.stores.map((s) => ({ binding: s.binding, driver: deps.registration.driver })), to: from, approvals });
    } catch (e) {
      stuck.push(`${target.vertical} (${message(e)})`);
    }
  }
  return stuck.length === 0
    ? { state: 'failed', text: `${back.map((t) => t.vertical).join(', ')} returned to ${from}.` }
    : { state: 'diverged', text: `Could not return ${stuck.join(', ')} to ${from}.` };
}
