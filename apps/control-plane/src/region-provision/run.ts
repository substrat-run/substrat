import { diskName, doubtsInWords, NO_TIME_SERVER, REGION_BUCKET_PREFIX, factsOf, interfacesInWords, networkRefusals, leftInWords, monthlyOf, nodeFirewall, plan, privateAddressOf, resourceName, stepsOf, stillCosting, type EarlierRun, type NodeStartKind, type PlannedStep, type ProvisionForm } from './plan.js';
import { CREATE_TIMEOUT_MS, LABELLED_KINDS, ProviderError, reachName, RUN_LABEL, type BucketHolds, type ChildKind, type Reach, type CloudProvider, type LabelledKind, type PriceList, type Resource, type ResourceKind, type ResourceSpec } from './provider.js';

/**
 * A region's provisioning run (#4646), one step at a time, over the provider interface. The record holds
 * no token and no secret, only names, ids, states and our own words for what went wrong: never a
 * provider's or a vault's text.
 *
 * What this code guarantees, and what it asks of whatever stores the record:
 *
 * - **Never a second resource.** A step looks for its resource first: a labelled kind by the run's label
 *   and its name, any other by its name inside what the run made to hold it. Before every create the
 *   step is handed to `persist` as `creating`, and the create is called only once that resolved. A step
 *   found `creating` (the process ended mid-create) or `uncertain` (the create failed: it may still have
 *   happened) creates again only after its name has been absent from enough lists over enough time. The
 *   storer's half: `persist` resolves only once the record is durably written.
 * - **Every write is conditional.** Each record carries a revision (`rev`); each record the run hands
 *   `persist` is one past the record it read, and `advance` writes its own result through `persist` too.
 *   The storer's half: `persist` writes only when the stored record's `rev` is the one before and the
 *   stored record is not stopped, and otherwise throws `RecordChanged`, on which nothing is created and
 *   `advance` throws it on. So a stop stored while a step is in flight (`stopRun` raises `rev`) is never
 *   written over, and the run makes nothing after it. The storer also runs one `advance` per run at a
 *   time; should two overlap, the second's `persist` is refused before its create.
 * - **No server before its bundle, no region before its nodes.** The bundle step comes before every server,
 *   and a server step refuses while it is not done; the register step refuses until every `ready-N` is done.
 *   The node-start steps are not built: a run without them (`RunDeps.nodeStart`) refuses at its check step.
 * - **One live run per region.** The check step refuses while `otherLiveRuns` names any. The storer's
 *   half: it counts a run as live from the moment it is stored, and lets one live at a time.
 * - **A stopped run makes nothing more.** `advance` does not move a record that is `stopped`, and `undo`
 *   removes only from one. The storer's half: it stores the stop before it calls `undo`.
 * - **Registering is written down before it happens.** The register step is stored `registering` through
 *   `persist` before the fleet registry is written, and stays `registering` if the write throws, so a
 *   stop stored first refuses it and a record never forgets that the region may be registered. `undo`
 *   then asks the registry itself (`registered`) and settles on its answer: while the registry holds the
 *   region as this run registered it, undo refuses (the region is removed instead); when it does not, a
 *   `registering` step goes back to `waiting`; when it cannot be read, undo refuses rather than guess.
 */
export type StepStatus = 'waiting' | 'creating' | 'uncertain' | 'registering' | 'done' | 'refused';

export interface StepRecord {
  readonly key: string;
  readonly status: StepStatus;
  readonly attempts: number;
  readonly id?: string;
  /** A step's outcome beyond an id: storage's endpoint, a server's disks made with it (ids, space-separated), the token's fate for the last step. */
  readonly outcome?: string;
  /** When the last create began (or the registry write, for `registering`): an unsure step settles from here. */
  readonly since?: string;
  readonly absentLists?: number;
  /** Creates of this step begun and not seen to succeed: at `UNCERTAIN_CAP` the step refuses and a person looks. */
  readonly failedCreates?: number;
  /** Our own words, never a provider's or a vault's. */
  readonly error?: string;
  /** A `creating` or `uncertain` step whose resource an undo found and dealt with: nothing of it is unseen. */
  readonly accounted?: boolean;
  /**
   * The id an undo saw for a `creating` or `uncertain` step with no recorded id, when exactly one resource
   * matched it: from then on the step is judged by a direct read of that id, as a recorded one is. Absence
   * from a list is never proof it is gone. Several matches store none, and the step stays unknown.
   */
  readonly seenId?: string;
}

export interface RunRecord {
  /** The record's revision: every write is one past the record it was made from. */
  readonly rev: number;
  readonly runId: string;
  readonly form: ProvisionForm;
  /** Earlier runs of the same region: what they still cost counts against the ceiling. */
  readonly earlierRuns: readonly EarlierRun[];
  readonly steps: readonly StepRecord[];
  /** Why the run was stopped. A stopped record does not move again. */
  readonly stopped?: string;
  /**
   * The provider account the run's first step read its token belonging to. Every later step, undo and kept pass
   * compares it first: a token of another account stops before anything is made, accounted or revoked. Absent
   * on a run stored before it was read.
   */
  readonly account?: string;
}

/**
 * What a step, an undo or a kept pass found of its token's account: the run's own (`same`), or another or an
 * unknown one (a colleague's sub-user of a shared account, a run stored before it read one) whose token reads
 * at least one item the record says the run made (`items-seen`).
 */
export type AccountCheck = 'same' | 'items-seen' | 'nothing-made';

/** The same refusal as a run's step stores it: there the token is the run's own, so it says what to do next for the run. */
export const RUN_TOKEN_SEES_NONE =
  "The run's token no longer sees any of the run's items. It may belong to another account now. Nothing more was made. Use a token for the account that owns them, then undo this run.";
export const ACCOUNT_SEES_NONE = 'this token sees none of the run\'s items, it may belong to another account: nothing was listed, counted, removed or revoked; use a token that sees them. If every item of the run is already gone, nothing is left to undo here: revoke the run\'s token at the provider';

/**
 * The token's account against the run's. The same account goes on. Another, or one that cannot be read, or a
 * run that holds none, goes on only when the token reads at least one item the record holds an id of (`extra`:
 * ids a kept pass holds beside the steps); when it reads none, it is refused before anything is done.
 */
async function accountChecked(
  record: RunRecord, provider: CloudProvider, refuse: (words: string) => Error, extra: readonly { kind: 'server' | 'network' | 'storage'; id: string }[] = [],
): Promise<AccountCheck> {
  const now = await provider.account().catch(() => undefined);
  if (now !== undefined && record.account !== undefined && now === record.account) return 'same';
  const planned = stepsOf(record.form);
  const recorded = record.steps.flatMap((s) => {
    const kind = planned.find((p) => p.key === s.key)?.kind;
    return s.id && (kind === 'server' || kind === 'network' || kind === 'storage') ? [{ kind, id: s.id }] : [];
  });
  for (const item of [...recorded, ...extra]) {
    if (await provider.readById(item.kind, item.id).catch(() => undefined)) return 'items-seen';
  }
  // A run that kept no account and never began a create made nothing to protect: its undo goes on, so its token
  // can be revoked. A create begun (`creating`, `uncertain`) may have made something with no id recorded, so not then.
  if (record.account === undefined && recorded.length === 0 && extra.length === 0 && !record.steps.some((s) => s.status === 'creating' || s.status === 'uncertain')) return 'nothing-made';
  throw refuse(ACCOUNT_SEES_NONE);
}

/** Where an access key's secret goes the moment it is made. */
export interface KeyVault {
  put(name: string, keyId: string, secret: string): Promise<void>;
  /** The id of the key whose secret is held under `name`, if any. */
  held(name: string): Promise<string | undefined>;
}

export interface RegisterInput {
  readonly regionId: string;
  readonly zone: string;
  readonly baseDomain: string;
  readonly runId: string;
  /** Object storage's endpoint, as its step found it. */
  readonly endpoint: string;
  readonly bucket: string;
  /** The region the bucket's requests are signed for: the storage's own, read from it, never the zone. */
  readonly bucketRegion: string;
  /** The servers, by the names the run gave them: the region's node ids. */
  readonly nodes: readonly string[];
  readonly servers: readonly string[];
}

export interface RunDeps {
  /** The guarded provider (`guardedProvider`): the run never sees the token. */
  readonly provider: CloudProvider;
  readonly vault: KeyVault;
  /**
   * Store the record, and resolve only once it is durably written, ONLY IF the stored record's `rev` is
   * `record.rev - 1` and it is not stopped; otherwise throw `RecordChanged` and write nothing. Called with
   * the step `creating` before every create (the create waits for it), and with `advance`'s result.
   */
  persist(record: RunRecord): Promise<void>;
  /** The region's other runs that are not finished, stopped or cancelled. */
  otherLiveRuns(): Promise<readonly string[]>;
  /**
   * Record the region in the fleet registry; repeating it changes nothing. Answers a reason to refuse
   * when the registry holds something else under the region's id, domain or bucket.
   */
  register(input: RegisterInput): Promise<string | void>;
  now(): Date;
  log(line: Record<string, unknown>): void;
  readonly settle?: Settle;
  /**
   * The steps that start the nodes and confirm them (`bundle`, `secrets`, each `ready-N`). Not built yet:
   * a run without them refuses at its check step, before anything is made, so nobody pays for servers that
   * cannot serve.
   */
  readonly nodeStart?: NodeStart;
}

/**
 * What a node-start step answers: not yet (in words; the step is tried again), refused, or done naming what it
 * is done for: the bundle step the bundle's sha256 the form names, the secrets step the run's node count, a
 * `ready-N` step the node id of `server-N`. Only that exact done is done; every other answer refuses the step.
 * Those values are names the run derives, not provider ids: a matching done proves the seam read this run's
 * record, not that a node is up. That is the seam's own to answer for, and its implementation says how.
 */
export type NodeStepAnswer =
  | { readonly done: true; readonly sha256: string; readonly outcome?: string }
  | { readonly done: true; readonly nodes: number; readonly outcome?: string }
  | { readonly done: true; readonly node: string; readonly outcome?: string }
  | { readonly waiting: string }
  | { readonly refused: string };

/** What a run fills into one server's boot data: public values only, never a secret. */
export interface NodeBootParams {
  readonly regionId: string;
  /** The server's name as the run gives it (`resourceName(runId, 'server-N')`), which the region lists the node by. */
  readonly nodeId: string;
  /** The node bundle the run asks for: its version and the sha256 of its object. */
  readonly bundle: { readonly version: string; readonly sha256: string };
  /** The bucket's https endpoint, its region, and its name; the bundle and workerd are read under `<prefix>/v1/deploy/`. */
  readonly bucketEndpoint: string;
  readonly bucketRegion: string;
  readonly bucket: string;
  readonly fleetPrefix: string;
  /** The region's deploy public key: raw Ed25519, base64url, as the plan form takes it. */
  readonly deployPublicKey: string;
  /** The private network's IPv4 range: the same value the provider's network and firewall are made with. */
  readonly privateCidr: string;
  /** The provider's time servers, as IPv4 addresses. */
  readonly ntpServers: readonly string[];
}

export interface NodeStart {
  step(kind: NodeStartKind, record: RunRecord, key: string): Promise<NodeStepAnswer>;
  /** A server's boot data (its `user_data`), filled from public values only. The run hands it to the server's create as it is. */
  bootData(params: NodeBootParams): string;
}

/** The check step's refusal while the node-start steps are not built. */
export const NODES_NOT_BUILT =
  "starting and confirming the nodes is not built yet: no run makes a region until it is, so nothing was made. Undo this run: it removes nothing and revokes the run's token.";

export interface Settle {
  readonly ms: number;
  readonly lists: number;
}

/** How long a create that may have happened must stay absent before the step creates again. */
export const UNCERTAIN_SETTLE: Settle = { ms: 120_000, lists: 3 };

if (!(UNCERTAIN_SETTLE.ms > CREATE_TIMEOUT_MS)) throw new Error('a create must time out before its step settles');

/**
 * Attempts of the revoke step, once the region is registered. When all fail, the run still ends `done`,
 * its step saying the token was NOT revoked: the region is registered and serves, so stopping the run to
 * undo it would be wrong. Staff revoke the token by hand at the provider; the stored copy is wiped at the end.
 */
export const REVOKE_ATTEMPTS = 3;

/** Creates of one step begun and not seen to succeed before the step refuses and a person looks. */
export const UNCERTAIN_CAP = 3;

/** A failure in our own words: the only text besides a provider's code that reaches a record or a log. */
class StepFailure extends Error {}

/** The storer refused a write: the stored record moved on (a stop, another step) since this one was read. */
export class RecordChanged extends Error {
  override name = 'RecordChanged';
}

export function startRun(runId: string, form: ProvisionForm, earlierRuns: readonly EarlierRun[] = []): RunRecord {
  return { rev: 0, runId, form, earlierRuns, steps: stepsOf(form).map((s) => ({ key: s.key, status: 'waiting', attempts: 0 })) };
}

/** The record, stopped. Its `rev` moves on, so a write made from the record before the stop is refused. */
export const stopRun = (record: RunRecord, reason: string): RunRecord => (record.stopped ? record : { ...record, rev: record.rev + 1, stopped: reason });

/** The run's state: `stopped` once stopped, `done` when every step is, `refused` when a step refused, else `running`. */
export function runState(record: RunRecord): 'running' | 'done' | 'refused' | 'stopped' {
  if (record.stopped) return 'stopped';
  if (record.steps.some((s) => s.status === 'refused')) return 'refused';
  return record.steps.every((s) => s.status === 'done') ? 'done' : 'running';
}

/**
 * Attempt the first step that is not done, once, and store the result through `persist`. A refused or
 * stopped run does not move. Throws `RecordChanged` when the storer refused a write: the caller reads the
 * stored record again rather than going on from this one.
 */
export async function advance(record: RunRecord, deps: RunDeps): Promise<RunRecord> {
  if (record.stopped) return record;
  const step = record.steps.find((s) => s.status !== 'done');
  if (!step || step.status === 'refused') return record;
  // The token's account first: kept at the first read, then compared before every step. Another account, an
  // unreadable one, or a run stored before it was kept goes on only while the token reads one of the run's items.
  let account: string | undefined;
  let accountError: unknown;
  try {
    account = await deps.provider.account();
  } catch (error) {
    accountError = error;
  }
  const holdsItems = record.steps.some((s) => s.id);
  if (account === undefined && !holdsItems) {
    const out: RunRecord = { ...withStep(record, { ...step, error: `${wordsOf(accountError, 'account')}: the provider account the token belongs to could not be read` }), rev: record.rev + 1 };
    await deps.persist(out);
    return out;
  }
  if (!(account !== undefined && account === record.account) && (record.account !== undefined || holdsItems)) {
    try {
      await accountChecked(record, deps.provider, () => new StepFailure(RUN_TOKEN_SEES_NONE));
    } catch (error) {
      if (!(error instanceof StepFailure)) throw error;
      const out: RunRecord = { ...withStep(record, refused({ ...step, attempts: step.attempts + 1 }, error.message)), rev: record.rev + 1 };
      await deps.persist(out);
      return out;
    }
  }
  const mine: RunRecord = record.account === undefined && account !== undefined ? { ...record, account } : record;
  const revs = { rev: record.rev };
  const next = await attemptAt(mine, step.key, deps, revs);
  const out: RunRecord = { ...withStep(mine, next), rev: revs.rev + 1 };
  await deps.persist(out);
  return out;
}

const withStep = (record: RunRecord, step: StepRecord): RunRecord => ({
  ...record,
  steps: record.steps.map((s) => (s.key === step.key ? step : s)),
});

const wordsOf = (error: unknown, kind: string): string =>
  error instanceof ProviderError ? error.message : error instanceof StepFailure ? error.message : `the ${kind} step failed`;

/**
 * Attempt one step, done or not: a done step attempted again finds what it made and makes nothing. Stores
 * only the `creating` step before a create; the step it answers is the caller's to store.
 */
export function attempt(record: RunRecord, key: string, deps: RunDeps): Promise<StepRecord> {
  return attemptAt(record, key, deps, { rev: record.rev });
}

async function attemptAt(record: RunRecord, key: string, deps: RunDeps, revs: { rev: number }): Promise<StepRecord> {
  if (record.stopped) throw new Error(`run ${record.runId} is stopped`);
  const planned = stepsOf(record.form).find((s) => s.key === key);
  const current = record.steps.find((s) => s.key === key);
  if (!planned || !current) throw new Error(`no step ${key}`);
  const tried: StepRecord = { ...current, attempts: current.attempts + 1 };
  const box: { persisted?: StepRecord; revs: { rev: number } } = { revs };
  let next: StepRecord;
  try {
    next = await stepOnce({ record, planned, current: tried, deps, box });
  } catch (error) {
    if (error instanceof RecordChanged) throw error;
    const base = box.persisted ?? tried;
    const unsure = base.status === 'creating' || base.status === 'uncertain';
    // A registry write that may have happened stays `registering`: only the registry's answer settles it.
    next = { ...base, status: unsure ? 'uncertain' : base.status === 'registering' ? 'registering' : 'waiting', error: wordsOf(error, planned.kind) };
  }
  deps.log({ operation: 'regionProvision', runId: record.runId, step: key, status: next.status, attempts: next.attempts, ...(next.error ? { error: next.error } : {}) });
  return next;
}

interface StepContext {
  readonly record: RunRecord;
  readonly planned: PlannedStep;
  readonly current: StepRecord;
  readonly deps: RunDeps;
  readonly box: { persisted?: StepRecord; readonly revs: { rev: number } };
}

async function stepOnce(c: StepContext): Promise<StepRecord> {
  const { record, planned, current, deps } = c;
  const { provider } = deps;
  switch (planned.kind) {
    case 'check': {
      if (!deps.nodeStart) return refused(current, NODES_NOT_BUILT);
      const live = await deps.otherLiveRuns();
      const prices = await provider.prices(record.form.zone);
      const earlier = await stillCosting(provider, prices, record.earlierRuns);
      if ('unpriced' in earlier) return refused(current, `earlier runs hold items the price list does not price: ${earlier.unpriced.join(', ')}`);
      const priced = plan(record.form, prices, earlier.monthly, live, factsOf(provider));
      if ('runs' in priced) return refused(current, `run ${priced.runs.join(', ')} of this region is live: one run at a time`);
      if ('items' in priced) return refused(current, `the price list does not price ${priced.items.join(', ')}`);
      if ('doubts' in priced) return refused(current, doubtsInWords(priced.doubts, priced.currency));
      if ('reasons' in priced) return refused(current, priced.reasons.join('; '));
      if (!priced.ok) return refused(current, `${priced.totalMonthly} ${priced.currency} a month, earlier runs included, is above the ceiling of ${priced.ceilingMonthly}`);
      // Each server's boot data carries the private range its firewall admits: a provider stating none refuses here, before anything is made.
      if (provider.privateCidr === undefined) return refused(current, NO_PRIVATE_RANGE);
      // And the time servers its first boot keeps the clock from: a node refuses to start without one.
      if ((provider.udpReplySources?.ntp.length ?? 0) === 0) return refused(current, NO_TIME_SERVER);
      return done(current);
    }
    case 'firewall': {
      // The server already runs (a create starts it), so its rules go on first, for every server, and are read
      // back: they only narrow (the private range in, then an inbound drop on every interface and family), so
      // setting them never widens anything. Only then is what the server came up with judged: its interfaces,
      // its noted disk and that disk's encryption. A refusal leaves the rules on.
      // Every server is made before the first firewall step, so each step sets them all: a refusal here then
      // leaves no server of the run without its rules.
      const serverId = idOf(record, planned.parentKey!);
      const rules = nodeFirewall(factsOf(provider));
      const recorded = record.steps.filter((s) => s.key.startsWith('server-') && s.id).map((s) => ({ key: s.key, id: s.id! }));
      // A server the labelled list shows under a name the run gave, recorded or not, gets the rules too: a
      // create whose answer was lost may have made one no step records. One under another name is not the
      // run's: it is left alone and named.
      const { mine, strangers } = await serversListed(record, deps);
      const unrecorded = mine.filter((r) => !recorded.some((x) => x.id === r.id)).map((r) => ({ key: `${r.name} (${r.id})`, id: r.id }));
      const servers = [...recorded, ...unrecorded];
      for (const server of servers) {
        let readBack: boolean;
        try {
          await provider.setFirewall(server.id, rules);
          readBack = await provider.firewallReads(server.id, rules);
        } catch (error) {
          throw new StepFailure(`${wordsOf(error, 'firewall')}: ${server.key} runs without its firewall until the next attempt sets it, or an undo removes it`);
        }
        // Done on a read showing the rules, not on the set's answer: a read showing others is a failed attempt,
        // and the next one sets them again (a set replaces the whole list).
        if (!readBack) throw new StepFailure(`a read of ${server.key}'s firewall shows other rules than were set: ${server.key} runs without its firewall until the next attempt sets it, or an undo removes it`);
      }
      const odd = interfacesInWords(await provider.interfacesOf(serverId), idOf(record, 'network'), privateAddressOf(provider.privateCidr ?? '', serverNumber(planned.parentKey!)));
      if (odd) return refused(current, `${odd}; its firewall is set and read back`);
      const noted = record.steps.find((s) => s.key === planned.parentKey)?.outcome?.split(' ').filter(Boolean) ?? [];
      if (noted.length === 0) return refused(current, "the server's create named no disk, so whether its disk is encrypted at rest cannot be read: its firewall is set and read back, and a person looks");
      for (const diskId of noted) {
        const disk = await provider.diskOf(diskId);
        if (disk?.encrypted === true) continue;
        const reads = !disk ? 'is not there' : disk.encrypted === false ? 'reads not encrypted' : 'does not say whether it is encrypted';
        return refused(current, `the server's disk ${diskId} ${reads}: the run asked for it encrypted at rest, so it stops here; its firewall is set and read back, and a person looks`);
      }
      return done(current, undefined, strangers.length > 0 ? `left alone: ${strangers.map((r) => `server ${r.name} (${r.id})`).join(', ')}, which carries the run's label under a name the run did not give` : undefined);
    }
    case 'bundle':
    case 'secrets':
    case 'ready':
      return nodeStep(c, planned.kind);
    case 'register': {
      // Only a region every node of which is confirmed ready is registered: a node that is not serves nothing.
      const unready = stepsOf(record.form).filter((p) => p.kind === 'ready' && record.steps.find((s) => s.key === p.key)?.status !== 'done');
      if (unready.length > 0) return refused(current, `the nodes are not all ready (${unready.map((p) => p.key).join(', ')}): wait for them, or undo this run`);
      // The network facts again, as the plan read them: a range outside the private ones, or over the
      // provider's own, is not registered whatever the plan said when it ran.
      const network = networkRefusals(factsOf(provider));
      if (network.length > 0) return refused(current, network.join('; '));
      await removeUnheldKeys(record, deps);
      const serverSteps = record.steps.filter((s) => s.key.startsWith('server-'));
      // A server the labelled list shows under a name the run gave, with no step recording it, is billed and
      // not in the region: refused, named with its cost, so a person undoes the run (which removes it).
      const { mine } = await serversListed(record, deps);
      const unrecorded = mine.filter((r) => !serverSteps.some((s) => s.id === r.id));
      if (unrecorded.length > 0) {
        const prices = await provider.prices(record.form.zone).catch(() => undefined);
        return refused(current, `the run's server list shows a server with a name the run gave that no step records: ${leftInWords(unrecorded, prices, record.form).words} Undo the run, which removes it, or remove it at the provider`);
      }
      const storageStep = record.steps.find((s) => s.key === 'storage');
      const endpoint = storageStep?.outcome;
      if (!endpoint || !storageStep?.id) return refused(current, 'the object storage answered no endpoint');
      // The region a deploy signs for is the storage's own, read now as the nodes' boot data reads it: a zone is
      // where servers run. It is part of the sealed record's context, so a wrong one cannot be put right later.
      const storage = await provider.readById('storage', storageStep.id);
      if (!storage) return refused(current, 'a read of the run\'s object storage finds it gone: the region is not registered');
      if (!storage.region) return refused(current, 'a read of the run\'s object storage names no region: a deploy could not sign its requests to the bucket, so the region is not registered');
      const bucketRegion = storage.region;
      const { regionId, zone, baseDomain } = record.form;
      // Written down before the registry is: a stop stored first refuses it, and nothing is registered.
      const registering: StepRecord = { key: current.key, status: 'registering', attempts: current.attempts, since: deps.now().toISOString() };
      await deps.persist({ ...withStep(record, registering), rev: c.box.revs.rev + 1 });
      c.box.revs.rev += 1;
      c.box.persisted = registering;
      const refusal = await deps.register({
        regionId, zone, baseDomain, runId: record.runId, endpoint,
        bucket: resourceName(record.runId, 'bucket'), bucketRegion,
        nodes: serverSteps.map((s) => resourceName(record.runId, s.key)),
        servers: serverSteps.map((s) => s.id!),
      });
      return refusal ? refused(current, refusal) : done(current);
    }
    case 'revoke':
      try {
        return done(current, undefined, await provider.revokeToken());
      } catch (error) {
        if (current.attempts < REVOKE_ATTEMPTS) throw error;
        return { ...done(current, undefined, 'not-revoked'), error: `${wordsOf(error, 'revoke')}: the token was not revoked, so revoke it by hand at the provider` };
      }
    case 'access-key':
      return ensureKey(c);
    default:
      return ensure(c, planned.kind);
  }
}

/** The servers the run's label lists: those under a server name the run's plan gives, and any others. */
async function serversListed(record: RunRecord, deps: RunDeps): Promise<{ mine: Resource[]; strangers: Resource[] }> {
  const names = new Set(stepsOf(record.form).filter((p) => p.kind === 'server').map((p) => resourceName(record.runId, p.key)));
  const listed = await deps.provider.labelled('server', record.runId);
  return { mine: listed.filter((r) => names.has(r.name)), strangers: listed.filter((r) => !names.has(r.name)) };
}

const done = (s: StepRecord, id?: string, outcome?: string): StepRecord => ({
  key: s.key, status: 'done', attempts: s.attempts, ...(id ? { id } : {}), ...(outcome ? { outcome } : {}),
});
/**
 * A refusal keeps what the step knew about its creates: a capped step is still one an undo must wait out and look
 * for. With `id`, the provider has given the thing it made: kept, so an undo reads it by that id or names it.
 */
const refused = (s: StepRecord, error: string, id?: string): StepRecord => ({
  key: s.key, status: 'refused', attempts: s.attempts,
  ...(id ? { id } : {}),
  ...(s.failedCreates ? { failedCreates: s.failedCreates } : {}),
  ...(s.since ? { since: s.since } : {}),
  ...(s.absentLists !== undefined ? { absentLists: s.absentLists } : {}),
  error,
});

/** The provider id of an earlier step's resource. */
function idOf(record: RunRecord, key: string): string {
  const id = record.steps.find((s) => s.key === key)?.id;
  if (!id) throw new Error(`step ${key} has made nothing yet`);
  return id;
}

/** A server step's number: `server-2` is 2. */
const serverNumber = (key: string): number => Number(/^server-(\d+)$/.exec(key)?.[1] ?? NaN);

const isLabelled = (kind: ResourceKind): kind is LabelledKind => (LABELLED_KINDS as readonly string[]).includes(kind);

function specOf(record: RunRecord, planned: PlannedStep, kind: ResourceSpec['kind']): ResourceSpec {
  return {
    kind,
    name: kind === 'access-key' ? '' : resourceName(record.runId, planned.key),
    ...(isLabelled(kind) ? { labels: { [RUN_LABEL]: record.runId } } : {}),
    ...(planned.parentKey ? { parent: idOf(record, planned.parentKey) } : {}),
    // A user is made for the run's bucket alone: the client refuses a user with no bucket named.
    config: kind === 'user' ? { ...planned.config, bucket: resourceName(record.runId, 'bucket'), prefix: REGION_BUCKET_PREFIX } : planned.config,
  };
}

/** What this run made under this step: a labelled kind by label and name, a child by name inside its parent. */
async function findMine(record: RunRecord, spec: ResourceSpec, deps: RunDeps): Promise<Resource | undefined> {
  const kind = spec.kind;
  const listed = isLabelled(kind)
    ? await deps.provider.labelled(kind, record.runId)
    : await deps.provider.children(kind as Exclude<typeof kind, LabelledKind | 'access-key'>, spec.parent!);
  return listed.find((r) => r.name === spec.name && (!isLabelled(kind) || r.labels[RUN_LABEL] === record.runId));
}

/** Absent from enough lists over enough time since the create began: only then may it be made again. */
function settled(step: StepRecord, now: Date, settle: Settle): boolean {
  const began = sinceOf(step);
  return began !== undefined && (step.absentLists ?? 0) >= settle.lists && now.getTime() - began >= settle.ms;
}

/**
 * When the step's create (or registry write) began, or undefined when its record does not say: a record
 * written before `since` was kept, or a damaged one. Such a step is never proven settled.
 */
function sinceOf(step: StepRecord): number | undefined {
  const began = Date.parse(step.since ?? '');
  return Number.isFinite(began) ? began : undefined;
}

const unsure = (s: StepRecord): boolean => s.status === 'creating' || s.status === 'uncertain';

/**
 * Whether an undo must still count a step as one that may have made something no list shows. The rule
 * is the other way round: a step is settled ONLY when its record proves it, and open in every other state.
 * Proof is one of: it never began a create (no create counted, not creating or uncertain); it is done
 * (what it made is known); an undo found what it made and dealt with it (`accounted`); or it was looked
 * up and stayed absent through the settle time (uncertain, settled). A step refused at the cap, or in a
 * state added later, is open.
 */
export function stepOpen(s: StepRecord, now: Date, settle: Settle = UNCERTAIN_SETTLE): boolean {
  if (s.accounted || s.status === 'done') return false;
  if (!s.failedCreates && !unsure(s)) return false;
  if (s.status === 'uncertain' && settled(s, now, settle)) return false;
  return true;
}
/** One more list without it. A step whose record does not say when its create began starts the settle time now. */
const waitAbsent = (s: StepRecord, now: Date): StepRecord => ({
  ...s, status: 'uncertain', absentLists: (s.absentLists ?? 0) + 1, ...(sinceOf(s) === undefined ? { since: now.toISOString() } : {}),
});
const capRefusal = (s: StepRecord): StepRecord | undefined =>
  (s.failedCreates ?? 0) >= UNCERTAIN_CAP
    ? refused(s, `${s.failedCreates} creates of ${s.key} began and were not seen to succeed: a person looks before anything more is made`)
    : undefined;

/** A step that may have created something waits until its name has settled; a capped one refuses. */
function holdBack(current: StepRecord, deps: RunDeps, removed = 0): StepRecord | undefined {
  if (!unsure(current)) return undefined;
  const capped = capRefusal(current);
  if (capped) return capped;
  if (removed > 0) return undefined; // what showed up was removed: nothing of ours is left unseen
  const waited = waitAbsent(current, deps.now());
  return settled(waited, deps.now(), deps.settle ?? UNCERTAIN_SETTLE) ? undefined : waited;
}

/** Store the step `creating`, then create. Whatever happens next, the stored record says a create may have happened. */
async function create(c: StepContext, spec: ResourceSpec): Promise<{ made: Resource & { readonly secret?: string } } | { step: StepRecord }> {
  const { record, current, deps, box } = c;
  // Every create of a run comes through here: with the node-start steps not built, none is begun, whatever step
  // the record stands at (a record whose check step was done by code without the check's refusal included).
  if (!deps.nodeStart) return { step: refused(current, NODES_NOT_BUILT) };
  const creating: StepRecord = {
    key: current.key, status: 'creating', attempts: current.attempts, since: deps.now().toISOString(), absentLists: 0,
    failedCreates: (current.failedCreates ?? 0) + 1,
  };
  await deps.persist({ ...withStep(record, creating), rev: box.revs.rev + 1 });
  box.revs.rev += 1;
  box.persisted = creating;
  try {
    return { made: await deps.provider.create(spec) };
  } catch (error) {
    const next: StepRecord = { ...creating, status: 'uncertain', error: wordsOf(error, spec.kind) };
    return { step: capRefusal(next) ?? next };
  }
}

const NO_PRIVATE_RANGE = 'the provider states no private network range: a node\'s firewall would not know which addresses are its cluster. This provider cannot make a region until it states one; undo this run.';

/**
 * A server's boot data, from the node-start seam: filled from the form, the storage step's endpoint and the
 * provider's own private range, so the client's network and the node's firewall read one value. Words when a
 * value is missing: a run stored before the form named a bundle, or a provider that states no private range.
 */
async function bootDataOf(record: RunRecord, planned: PlannedStep, deps: RunDeps): Promise<{ userData: string } | { words: string }> {
  const { form } = record;
  if (!deps.nodeStart) return { words: NODES_NOT_BUILT };
  const { nodeStart } = deps;
  if (!form.nodeBundle) return { words: 'the form names no node bundle (its version and sha256): the server would have nothing to boot. Undo this run and plan it again, naming a bundle.' };
  const privateCidr = deps.provider.privateCidr;
  if (!privateCidr) return { words: NO_PRIVATE_RANGE };
  const storageStep = record.steps.find((s) => s.key === 'storage');
  const bucketEndpoint = storageStep?.outcome;
  if (!bucketEndpoint || !storageStep?.id) return { words: 'the object storage has no address yet: the node would have nowhere to fetch its bundle from' };
  // The bucket's region is the storage's own, read now: a zone is where servers run, not what S3 signs for.
  const storage = await deps.provider.readById('storage', storageStep.id);
  if (!storage) return { words: 'a read of the run\'s object storage finds it gone: the node would have nowhere to fetch its bundle from' };
  if (!storage.region) return { words: 'a read of the run\'s object storage names no region: the node could not sign its requests to the bucket' };
  const bucketRegion = storage.region;
  try {
    return {
      userData: nodeStart.bootData({
        regionId: form.regionId,
        nodeId: resourceName(record.runId, planned.key),
        bundle: form.nodeBundle,
        bucketEndpoint,
        bucketRegion,
        bucket: resourceName(record.runId, 'bucket'),
        fleetPrefix: REGION_BUCKET_PREFIX,
        deployPublicKey: form.deployPublicKey,
        privateCidr,
        ntpServers: deps.provider.udpReplySources?.ntp ?? [],
      }),
    };
  } catch (error) {
    return { words: `the server's boot data could not be filled: ${(error as Error).message}` };
  }
}

/** A node-start step, through the seam; a run without one never gets past its check step. */
async function nodeStep(c: StepContext, kind: NodeStartKind): Promise<StepRecord> {
  const { record, planned, current, deps } = c;
  if (!deps.nodeStart) return refused(current, NODES_NOT_BUILT);
  const answer: unknown = await deps.nodeStart.step(kind, record, planned.key);
  const [field, wanted] = kind === 'bundle' ? ['sha256', record.form.nodeBundle?.sha256]
    : kind === 'secrets' ? ['nodes', record.form.nodes]
    : ['node', resourceName(record.runId, planned.key.replace(/^ready-/, 'server-'))];
  const a = (typeof answer === 'object' && answer !== null ? answer : {}) as Record<string, unknown>;
  const keys = Object.keys(a);
  const words = (k: string) => keys.length === 1 && keys[0] === k && typeof a[k] === 'string' && a[k] !== '';
  if (words('waiting')) throw new StepFailure(a.waiting as string);
  if (words('refused')) return refused(current, a.refused as string);
  const exact = a.done === true && wanted !== undefined && a[field] === wanted
    && keys.every((k) => k === 'done' || k === field || k === 'outcome') && (a.outcome === undefined || typeof a.outcome === 'string');
  if (!exact) return refused(current, `the ${planned.key} step did not answer done for ${field} ${String(wanted ?? '(none)')}: it is not taken as done, so nothing after it is made; undo this run`);
  return done(current, undefined, a.outcome as string | undefined);
}

async function ensure(c: StepContext, kind: ResourceSpec['kind']): Promise<StepRecord> {
  const { record, planned, current, deps } = c;
  // A server boots from the node bundle, so none is made before the bundle step is done.
  if (kind === 'server' && record.steps.find((s) => s.key === 'bundle')?.status !== 'done') {
    return refused(current, `the node bundle is not in the bucket: ${planned.key} would boot from nothing, so it is not made; undo this run`);
  }
  const boot = kind === 'server' ? await bootDataOf(record, planned, deps) : undefined;
  if (boot && 'words' in boot) return refused(current, boot.words);
  // Each server at its own address in the private range, the same on every attempt: worked out, never stored.
  const address = kind === 'server' ? privateAddressOf(deps.provider.privateCidr ?? '', serverNumber(planned.key)) : undefined;
  if (kind === 'server' && !address) return refused(current, `the private network range ${deps.provider.privateCidr ?? '(none)'} holds no address for ${planned.key}: undo this run and plan it again with a wider range`);
  const base = specOf(record, planned, kind);
  const spec = boot ? { ...base, config: { ...base.config, privateAddress: address! }, userData: boot.userData } : base;
  const found = await findMine(record, spec, deps);
  if (found && kind === 'user') return reaching(c, found.id, planned);
  if (found && kind === 'storage' && !isHttps(found.endpoint)) return refused(current, notHttps, found.id);
  if (found) return done(current, found.id, kind === 'server' ? await disksFound(record, found, deps) : found.endpoint);
  // A look-alike under the step's name is not read as absent: the run neither takes it nor makes a second beside it.
  const alike = isLabelled(kind) ? (await deps.provider.lookAlikes(kind as LabelledKind, record.runId)).filter((r) => r.name === spec.name) : [];
  if (alike.length > 0) return refused(current, unlabelledWords(kind, spec.name, alike));
  const held = holdBack(current, deps);
  if (held) return held;
  const made = await create(c, spec);
  if ('step' in made) return made.step;
  if (kind === 'user') return reaching(c, made.made.id, planned);
  if (kind === 'storage' && !isHttps(made.made.endpoint)) return refused(current, notHttps, made.made.id);
  return done(current, made.made.id, kind === 'server' ? (made.made.disks ?? []).join(' ') : made.made.endpoint);
}

/**
 * A user step is done when a read shows the user reaching the run's bucket and nothing else, never on a
 * create's answer: a user made whose policy call failed is found by name on the next attempt and converged.
 */
async function reaching(c: StepContext, userId: string, planned: PlannedStep): Promise<StepRecord> {
  const { record, current, deps } = c;
  const access = planned.config.access === 'deploy' ? 'deploy' : 'nodes';
  const wanted: Reach = { bucket: resourceName(record.runId, 'bucket'), prefix: REGION_BUCKET_PREFIX, access };
  const bucket = reachName(wanted); // read back as one string: bucket, prefix and access
  const exactly = (reach: readonly string[]) => reach.length === 1 && reach[0] === bucket;
  const before = await deps.provider.reachOf(userId);
  if (exactly(before)) return done(current, userId);
  // Reaching something else already is never accepted, nor widened: a person looks.
  if (before.length > 0) return refused(current, `the user already reaches ${before.join(', ')}, not only the run's reach ${bucket}: it is kept as it is, and a person looks`, userId);
  try {
    await deps.provider.grantReach(userId, wanted);
  } catch (error) {
    if (error instanceof ProviderError && error.code === 'policy-differs') {
      return refused(current, `a policy under the user's name says something other than the run's reach ${bucket} alone: it is kept as it is, and a person looks`, userId);
    }
    throw error;
  }
  const after = await deps.provider.reachOf(userId);
  if (!exactly(after)) return refused(current, `the user reaches ${after.length > 0 ? after.join(', ') : 'nothing'} after its policy was attached, not the run's reach ${bucket} alone`, userId);
  return done(current, userId);
}

/** A look-alike in words: what it is, why the run will not touch it, and that a person decides. */
const unlabelledWords = (kind: string, name: string, items: readonly Resource[]) =>
  `unlabelled: a ${kind} named ${name} (${items.map((r) => r.id).join(', ')}) exists without the run's label. The run does not take it for its own, does not make a second beside it and never removes it; a person decides what it is`;

const isHttps = (endpoint: string | undefined): boolean => typeof endpoint === 'string' && /^https:\/\/[^/\s]+/.test(endpoint);
const notHttps = 'the object storage answered no https address for the bucket: an address without TLS is refused'

/**
 * A server found by label and name rather than by its create's answer: the disks noted with it are those
 * attached that carry the run's label and the disk name the run gives. One without them is not noted, so
 * an undo keeps it and says so.
 */
async function disksFound(record: RunRecord, server: Resource, deps: RunDeps): Promise<string> {
  const attached = await deps.provider.children('disk', server.id);
  return attached.filter((d) => d.labels[RUN_LABEL] === record.runId && d.name === diskName(server.name)).map((d) => d.id).join(' ');
}

/**
 * An access key has no name and no label: it is found by its id under its user, and counts only while
 * its secret is held. A key under the user that is not the held one (its secret shown once and lost) is
 * removed, and a new one made. Never a key nobody holds.
 */
async function ensureKey(c: StepContext): Promise<StepRecord> {
  const { record, planned, current, deps } = c;
  const spec = specOf(record, planned, 'access-key');
  const name = resourceName(record.runId, planned.key);
  const held = await deps.vault.held(name);
  const keys = await deps.provider.children('access-key', spec.parent!);
  let removed = 0;
  for (const key of keys) {
    if (key.id === held) continue;
    await deps.provider.remove('access-key', key.id);
    removed++;
  }
  if (held && keys.some((k) => k.id === held)) return done(current, held);
  const holding = holdBack(current, deps, removed);
  if (holding) return holding;
  const made = await create(c, spec);
  if ('step' in made) return made.step;
  try {
    if (!made.made.secret) throw new StepFailure('the provider answered the key without its secret');
    await deps.vault.put(name, made.made.id, made.made.secret);
  } catch (error) {
    // A run stopped meanwhile: the vault kept the key's id and not its secret, and undo removes the key.
    if (error instanceof RecordChanged) throw error;
    // Its secret is gone: remove the key now. Should that fail too, the next attempt finds it unheld.
    await deps.provider.remove('access-key', made.made.id).catch(() => undefined);
    throw error instanceof StepFailure ? error : new StepFailure('the vault did not keep the key secret');
  }
  return done(current, made.made.id);
}

/** Before the region is registered: every access key under the run's users is one whose secret is held. */
async function removeUnheldKeys(record: RunRecord, deps: RunDeps): Promise<void> {
  for (const planned of stepsOf(record.form).filter((s) => s.kind === 'access-key')) {
    const held = await deps.vault.held(resourceName(record.runId, planned.key));
    for (const key of await deps.provider.children('access-key', idOf(record, planned.parentKey!))) {
      if (key.id !== held) await deps.provider.remove('access-key', key.id);
    }
  }
}

export class UndoRefused extends Error {
  override name = 'UndoRefused';
}

/** The longest a token handed to a run or an undo may live: one that is not revoked is valid until then. */
export const TOKEN_LIFETIME_MAX_MS = 24 * 3600_000;

/** Something undo found and left, because it is not this run's or holds something that is not: a person looks. */
export interface LeftAlone {
  readonly kind: ResourceKind;
  readonly id: string;
  readonly name: string;
  readonly reason: string;
}

/** Something an undo kept on purpose, with why: by the person's choice, or because it holds data. */
export interface KeptItem {
  readonly kind: 'storage' | 'bucket';
  readonly id: string;
  readonly name: string;
  readonly parent?: string;
  readonly reason: string;
  /** Set when it is kept because it holds data: how many objects (or `unknown`). */
  readonly holdsData?: { readonly objects: number | 'unknown' };
  /** What it costs a month, in `currency`, when it is billed and priced (a bucket is billed through its storage). */
  readonly monthly?: string;
  readonly currency?: string;
}

export interface UndoOutcome {
  /** Whether the token's account was the run's, or the run was stored before it read one. */
  readonly account: AccountCheck;
  readonly removed: readonly Resource[];
  readonly kept: readonly Resource[];
  /** The same things as `kept`, each with why it was kept: what a person reads, and what a later pass removes by id. */
  readonly keptItems: readonly KeptItem[];
  readonly left: readonly LeftAlone[];
  /**
   * The run's servers whose interfaces read other than the run asked for, read before their removal, in words.
   * Whatever such an interface connects to is not the run's, so this undo does not remove it.
   */
  readonly interfaces: readonly { readonly id: string; readonly name: string; readonly words: string }[];
  /** The backups kept, this undo's and earlier ones still read there (or not read), by id: a later undo reads them again. */
  readonly keptBackups: readonly KeptBackup[];
  /** Each removal or list that failed, in our words. Undo went on past it. */
  readonly failed: readonly { readonly kind: ResourceKind; readonly id: string; readonly error: string }[];
  /** What still carries the run's label and a name it gave, after the removals. */
  readonly remaining: readonly Resource[];
  /** What is left that is billed (kept, left alone with the run's servers or storage, remaining), named, with its cost a month or that it is not known. */
  readonly leftInWords: string;
  /** That cost a month, in `currency`, when every item was priced. */
  readonly leftMonthly?: string;
  readonly currency?: string;
  /** Steps whose create was not seen to succeed and whose resource this undo found and dealt with. */
  readonly accounted: readonly string[];
  /** Steps whose resource no undo has found yet: something of them may exist that no list shows. */
  readonly unaccounted: readonly string[];
  readonly token: 'revoked' | 'expires' | 'not-revoked';
  /** When a token not revoked stops working on its own. */
  readonly tokenExpiresAt?: string;
  /** The record with the steps found marked `accounted`: the storer keeps it, so a later undo knows. */
  readonly record: RunRecord;
}

export interface UndoDeps {
  readonly provider: CloudProvider;
  /** Whether the region has apps placed on it. */
  serves(regionId: string): Promise<boolean>;
  /**
   * Whether the fleet registry holds the region as this run registered it (its bucket is the run's). Throws
   * when the registry cannot be read: undo then refuses, never guessing.
   */
  registered(regionId: string, runId: string): Promise<boolean>;
  log(line: Record<string, unknown>): void;
  now(): Date;
  readonly settle?: Settle;
}

export interface UndoOptions {
  readonly deleteBucket?: boolean;
  /** The person accepts that a step not yet accounted for may have left something no list shows. */
  readonly acceptUnaccounted?: boolean;
  /** With `acceptUnaccounted`: revoke the token even so. What may remain is in the outcome. */
  readonly revokeAnyway?: boolean;
  /** When the token handed to this undo expires, as the person states it. */
  readonly tokenExpiresAt: string;
  /** The backups earlier undos kept, by id: each is read again, and named while it is there. */
  readonly earlierBackups?: readonly KeptBackup[];
}

/** A backup an undo kept when it removed its disk: the run did not make it, and only a person removes it. */
export interface KeptBackup {
  readonly id: string;
  /** The disk it is a backup of, by the name the run gave it. */
  readonly of: string;
}

/**
 * The open steps a read shows now, by the run's label and the name it gave (a child under the run's
 * storage), each with the ids it showed. A list may only ADD something to remove or give a missing id: a
 * step it does not show is not gone, whatever the list says. Only a direct read settles that (`undo`).
 */
async function listedSteps(open: readonly StepRecord[], planned: readonly PlannedStep[], runId: string, deps: UndoDeps): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  if (open.length === 0) return found;
  const nameOf = (key: string) => resourceName(runId, key);
  const read = async <T>(call: () => Promise<readonly T[]>): Promise<readonly T[] | undefined> => call().catch(() => undefined);
  const labelled = new Map<LabelledKind, readonly Resource[] | undefined>();
  const mine = async (kind: LabelledKind) => {
    if (!labelled.has(kind)) labelled.set(kind, (await read(() => deps.provider.labelled(kind, runId)))?.filter((r) => r.labels[RUN_LABEL] === runId));
    return labelled.get(kind) ?? [];
  };
  const storages = (await mine('storage')).filter((r) => r.name === nameOf('storage'));
  const inStorage = async (kind: 'user' | 'bucket'): Promise<readonly Resource[]> => {
    const all: Resource[] = [];
    for (const storage of storages) all.push(...((await read(() => deps.provider.children(kind, storage.id))) ?? []));
    return all;
  };
  const users = await inStorage('user');
  // Buckets are read only when a bucket step is open.
  const buckets = open.some((s) => planned.find((x) => x.key === s.key)?.kind === 'bucket') ? await inStorage('bucket') : [];
  const shown = (key: string, items: readonly Resource[]) => void (items.length > 0 && found.set(key, items.map((r) => r.id)));
  for (const s of open) {
    const p = planned.find((x) => x.key === s.key);
    if (!p) continue;
    const name = nameOf(p.key);
    if (p.kind === 'server' || p.kind === 'network' || p.kind === 'storage') shown(s.key, (await mine(p.kind)).filter((r) => r.name === name));
    else if (p.kind === 'user') shown(s.key, users.filter((u) => u.name === name));
    else if (p.kind === 'bucket') shown(s.key, buckets.filter((b) => b.name === name));
    // A key is under its user: shown while the user it belongs to is.
    else if (p.kind === 'access-key') shown(s.key, users.filter((u) => u.name === nameOf(p.parentKey!)));
  }
  return found;
}

/** What `clearStorage` works with: the undo's own records and helpers, or the later pass's. */
/** The key of the user an undo makes, for the moment of listing the run's bucket, and removes. */
const INSPECT_USER = 'user-inspect';

interface StorageWork {
  readonly provider: CloudProvider;
  readonly runId: string;
  readonly regionId: string;
  readonly operation: string;
  log(line: Record<string, unknown>): void;
  readonly userNames: ReadonlySet<string>;
  readonly bucketName: string;
  /** The name of the user an undo makes to list the bucket (`user-inspect`): one of the run's user names, so a later undo removes one left behind. */
  readonly inspectUserName: string;
  readonly deleteBucket: boolean;
  readonly removed: Resource[];
  readonly leftBilled: Resource[];
  readonly failed: { kind: ResourceKind; id: string; error: string }[];
  readonly keptItems: readonly KeptItem[];
  tryTo(kind: ResourceKind, id: string, call: () => Promise<void>): Promise<boolean>;
  leave(r: Resource, reason: string): void;
  keepItem(r: Resource, reason: string, holdsData?: KeptItem['holdsData']): void;
  children(kind: ChildKind, parent: string): Promise<readonly Resource[] | undefined>;
}

/**
 * What each of the run's buckets holds, read with S3's own listing once every user of the run (and every key it
 * gave) is gone: a user of the run's own (`user-inspect`) is made with the inspect policy, which lists the bucket's
 * key names, unfinished uploads and versioning state and touches no object, given one key, and removed with it right
 * after the reads, its removal read back. A later undo removes one left behind, as it does every user the run names. The key's secret
 * lives in this call only. Words instead of answers when the bucket cannot be read so: it is then not removed.
 */
async function bucketsListed(storage: Resource, buckets: readonly Resource[], c: StorageWork): Promise<Map<string, BucketHolds> | string> {
  if (!storage.endpoint || !storage.region) return 'the storage\'s read names no endpoint and region to list it at';
  const spec: ResourceSpec = {
    kind: 'user', name: c.inspectUserName, parent: storage.id,
    config: { access: 'inspect', bucket: c.bucketName, prefix: REGION_BUCKET_PREFIX },
  };
  let user: Resource | undefined;
  let why: string | undefined;
  const out = new Map<string, BucketHolds>();
  try {
    user = await c.provider.create(spec);
    const key = await c.provider.create({ kind: 'access-key', name: '', parent: user.id, config: {} });
    if (!key.secret) throw new ProviderError('answer-unknown');
    for (const b of buckets) out.set(b.id, await c.provider.bucketHolds(storage, b.name, { id: key.id, secret: key.secret }));
  } catch (error) {
    // A failure keeps the token, as a count that fails does: a later undo lists again.
    const words = wordsOf(error, 'bucket');
    why = `its listing could not be read (${words})`;
    c.failed.push({ kind: 'bucket', id: buckets[0]!.id, error: words });
    c.log({ operation: c.operation, runId: c.runId, regionId: c.regionId, kind: 'bucket', id: buckets[0]!.id, error: words });
  }
  // The listing user goes whatever happened: found by its name when its create's answer was lost.
  if (!user) await c.tryTo('user', `${storage.id}/${c.inspectUserName}`, async () => void (user = await c.provider.userOf(storage.id, c.inspectUserName)));
  if (user) {
    const listing = user;
    if (await c.tryTo('user', listing.id, () => c.provider.remove('user', listing.id))) {
      let after: Resource | undefined;
      if (!(await c.tryTo('user', listing.id, async () => void (after = await c.provider.userOf(storage.id, c.inspectUserName))))) why ??= 'the user that listed it could not be read back after its removal';
      else if (after) {
        c.failed.push({ kind: 'user', id: listing.id, error: 'the user made to list the bucket was removed, but a read of it still shows it' });
        why ??= 'the user that listed it still stands';
      }
    } else why ??= 'the user that listed it could not be removed';
  }
  return why ?? out;
}

/**
 * The run's object storage, emptied as far as it may be, never by force: the run's users (with their keys) go
 * first, so nothing of the run's can still write; then, with `deleteBucket`, the run's bucket is counted and
 * listed (`bucketsListed`: any object, any unfinished upload, versioning never turned on), and removed only on a
 * count of none and a listing of nothing, and the storage only once it holds nothing. What holds data is kept, named
 * with why; a user or bucket that is not the run's is left. The undo and the later pass over what it kept share it.
 */
async function clearStorage(storage: Resource, c: StorageWork): Promise<void> {
  const users = await c.children('user', storage.id);
  const buckets = await c.children('bucket', storage.id);
  if (!users || !buckets) return;
  // The run's users (with their keys) go first, so nothing of the run's can still write when a bucket is counted.
  let usersGone = true;
  for (const user of users) {
    if (!c.userNames.has(user.name)) {
      c.leave(user, 'a user in the run\'s storage that the run did not name');
      continue;
    }
    if (await c.tryTo('user', user.id, () => c.provider.remove('user', user.id))) c.removed.push(user);
    else usersGone = false;
  }
  // A user (and its keys) is gone on a direct read of it after its delete (below), not on the delete's answer.
  const foreignBuckets = buckets.filter((b) => b.name !== c.bucketName);
  for (const b of foreignBuckets) c.leave(b, 'a bucket in the run\'s storage that the run did not name');
  const ourBuckets = buckets.filter((b) => b.name === c.bucketName);
  if (!c.deleteBucket) {
    c.keepItem(storage, 'kept, as the undo was asked to keep the bucket');
    for (const b of ourBuckets) c.keepItem(b, 'kept, as the undo was asked to keep the bucket');
    return;
  }
  const foreignUsers = users.filter((u) => !c.userNames.has(u.name));
  if (!usersGone) {
    // A user of the run still stands, so its keys may still write: no bucket is counted or removed. The failure keeps the token.
    for (const b of ourBuckets) c.leave(b, 'a user of the run could not be removed, so the bucket was not counted or removed');
    c.leave(storage, 'a user of the run could not be removed, so the storage was not removed');
    c.leftBilled.push(storage);
    return;
  }
  // Never forced: a bucket goes only on a count of none, and the provider's own refusal of a bucket that holds
  // something (written between the count and the removal) is the last word. One that holds data is kept, named.
  let ourHeld = false;
  const bucketsRemoved: Resource[] = [];
  const listings = ourBuckets.length > 0 ? await bucketsListed(storage, ourBuckets, c) : new Map<string, BucketHolds>();
  for (const b of ourBuckets) {
    let objects: number | undefined;
    if (!(await c.tryTo('bucket', b.id, async () => void (objects = await c.provider.objectCount(b.id))))) {
      ourHeld = true;
      c.leave(b, 'its object count could not be read, so it was not removed');
      continue;
    }
    if (objects! > 0) {
      ourHeld = true;
      const known = Number.isFinite(objects!);
      c.keepItem(b, known ? `kept: it holds ${objects} object${objects === 1 ? '' : 's'}` : 'kept: the provider does not say how many objects it holds', { objects: known ? objects! : 'unknown' });
      continue;
    }
    // A count of none is not enough: old versions, delete markers and unfinished uploads are in no count.
    const holds = typeof listings === 'string' ? undefined : listings.get(b.id);
    if (!holds) {
      ourHeld = true;
      c.leave(b, `${typeof listings === 'string' ? listings : 'its listing could not be read'}, so it was not removed`);
      continue;
    }
    const held = holds.versioning !== 'off'
      ? `kept: versioning on it reads ${holds.versioning}, so old versions or delete markers may be in it that a listing does not show`
      : holds.uploads ? 'kept: an upload to it is unfinished, and its parts stay stored until the upload is aborted'
      : holds.objects ? 'kept: its listing shows an object its count did not'
      : undefined;
    if (held) {
      ourHeld = true;
      c.keepItem(b, held, { objects: 'unknown' });
      continue;
    }
    try {
      await c.provider.remove('bucket', b.id);
      c.removed.push(b);
      bucketsRemoved.push(b);
    } catch (error) {
      ourHeld = true;
      if (error instanceof ProviderError && error.code === 'not-empty') c.keepItem(b, 'kept: something was written to it after it was counted, and the provider refused to remove it', { objects: 'unknown' });
      else {
        const words = wordsOf(error, 'bucket');
        c.failed.push({ kind: 'bucket', id: b.id, error: words });
        c.log({ operation: c.operation, runId: c.runId, regionId: c.regionId, kind: 'bucket', id: b.id, error: words });
      }
    }
  }
  // Gone on a read of the storage's buckets, not on the delete's answer: one still shown is a failure.
  if (bucketsRemoved.length > 0) {
    const after = await c.children('bucket', storage.id);
    for (const b of bucketsRemoved) if (after?.some((a) => a.name === b.name)) c.failed.push({ kind: 'bucket', id: b.id, error: 'its delete answered, but a read of the storage\'s buckets still shows it' });
  }
  if (foreignUsers.length > 0 || foreignBuckets.length > 0) {
    c.leave(storage, 'it holds a user or a bucket that is not the run\'s, so it is kept');
    c.leftBilled.push(storage);
    return;
  }
  if (ourHeld) {
    const holding = c.keptItems.find((k) => k.kind === 'bucket' && k.parent === storage.id && k.holdsData);
    if (holding) c.keepItem(storage, `kept: its bucket ${holding.name} holds data`, holding.holdsData);
    else {
      c.leave(storage, 'its bucket could not be removed, so it is kept');
      c.leftBilled.push(storage);
    }
    return;
  }
  // Read again just before: a user or bucket made since the lists above is not left to the provider's refusal.
  const usersNow = await c.children('user', storage.id);
  const bucketsNow = await c.children('bucket', storage.id);
  const standing = [...(usersNow ?? []), ...(bucketsNow ?? [])].filter((r) => !c.removed.some((x) => x.id === r.id || (x.kind === r.kind && x.name === r.name)));
  if (!usersNow || !bucketsNow || standing.length > 0) {
    c.leave(storage, !usersNow || !bucketsNow
      ? 'its users and buckets could not be read again just before its removal, so it is kept'
      : `it holds ${standing.map((r) => `${r.kind} ${r.name}`).join(', ')}, made since the undo first read it, so it is kept`);
    c.leftBilled.push(storage);
    return;
  }
  try {
    await c.provider.remove('storage', storage.id);
    c.removed.push(storage);
  } catch (error) {
    if (error instanceof ProviderError && error.code === 'not-empty') c.keepItem(storage, 'kept: the provider refused to remove it because it holds something', { objects: 'unknown' });
    else {
      const words = wordsOf(error, 'storage');
      c.failed.push({ kind: 'storage', id: storage.id, error: words });
      c.log({ operation: c.operation, runId: c.runId, regionId: c.regionId, kind: 'storage', id: storage.id, error: words });
    }
  }
}

/**
 * Remove what a stopped run made. Only what is the run's is touched: a labelled kind carrying the run's
 * label AND a name the run gave (or whose id the record holds), a user the run named, the bucket the run
 * named. Anything else found on the way is left and reported: when in doubt, leave it, say it.
 *
 * - Servers are stopped and removed without their disks; a server with a disk attached that is not the
 *   run's is not removed. The run's disks are then removed by their label, attached or long detached.
 * - In the run's object storage, the users the run named are removed (with their keys). With
 *   `deleteBucket`, the storage goes too, unless it holds a user or a bucket that is not the run's: then
 *   only the run's bucket goes, and the storage is kept and reported.
 *
 * The region is the record's own: refused while it serves apps. A step whose create was not seen to
 * succeed is looked for again on every undo, and counts as accounted once found and dealt with. While one
 * is not, undo waits until its name has settled, then needs the person to accept it. The token is revoked
 * once nothing failed, nothing remains and nothing is unaccounted for, or when the person asks for it
 * anyway (`revokeAnyway`); otherwise it stays valid until `tokenExpiresAt`, which the outcome says.
 */
export async function undo(record: RunRecord, deps: UndoDeps, options: UndoOptions): Promise<UndoOutcome> {
  return (await undoOrCheck(record, deps, options, false))!;
}

/**
 * Every check an undo makes before it changes anything, and nothing else: what a region's removal asks before
 * it takes the registry's rows out, so a refusal never comes after them. The registry itself is not asked (the
 * removal is about to empty it) and the run need not be stopped yet (the removal stops it next).
 */
export async function undoChecks(record: RunRecord, deps: UndoDeps, options: UndoOptions): Promise<void> {
  await undoOrCheck(record, deps, options, true);
}

async function undoOrCheck(record: RunRecord, deps: UndoDeps, options: UndoOptions, checkOnly: boolean): Promise<UndoOutcome | undefined> {
  const { runId } = record;
  const regionId = record.form.regionId;
  if (!record.stopped && !checkOnly) throw new UndoRefused(`run ${runId} is not stopped: stop it first, so it makes nothing more`);
  const now = deps.now().getTime();
  const expires = Date.parse(options.tokenExpiresAt);
  if (!(expires > now) || expires - now > TOKEN_LIFETIME_MAX_MS) {
    throw new UndoRefused('state when the token expires: a token that has expired, or lives longer than a day, is refused');
  }
  const account = await accountChecked(record, deps.provider, (words) => new UndoRefused(words));
  if (await deps.serves(regionId)) throw new UndoRefused(`region ${regionId} serves apps: take its placements away before removing it`);
  const { ms } = deps.settle ?? UNCERTAIN_SETTLE;
  const planned = stepsOf(record.form);
  const nameOf = (key: string) => resourceName(runId, key);

  // The registry, not the record, says whether the region is registered: a record can be a write behind it,
  // and a register step can write the rows and then refuse (its read-back failing), ending `refused`. So the
  // registry is read whatever the step says, and an unreadable registry stops the undo.
  const register = record.steps.find((s) => s.key === 'register');
  let registerSettled: StepRecord | undefined;
  if (register) {
    // A record that does not say when the write began has no wait to sit out: the registry's answer decides.
    const began = sinceOf(register);
    if (register.status === 'registering' && began !== undefined) {
      const until = began + ms;
      if (now < until) throw new UndoRefused(`the register step may still be writing the fleet registry until ${new Date(until).toISOString()}: undo after that`);
    }
  }
  if (register && !checkOnly) {
    let held: boolean;
    try {
      held = await deps.registered(regionId, runId);
    } catch {
      throw new UndoRefused(`the fleet registry could not be read, so whether run ${runId} registered region ${regionId} is not known: undo again later`);
    }
    if (held) {
      throw new UndoRefused(`the fleet registry holds region ${regionId} as run ${runId} registered it: undo would leave it pointing at removed machines, so remove the region instead`);
    }
    if (register.status === 'registering') {
      registerSettled = { key: register.key, status: 'waiting', attempts: register.attempts, error: 'the fleet registry does not hold the region: it was not registered' };
    }
  }

  // Look before judging: a step whose resource is listed now is dealt with by this undo, so it neither waits nor needs accepting.
  const open = record.steps.filter((s) => stepOpen(s, deps.now(), deps.settle ?? UNCERTAIN_SETTLE));
  const listedNow = await listedSteps(open, planned, runId, deps);
  const kindOf = (key: string) => planned.find((x) => x.key === key)?.kind;
  const byIdKinds = new Set(['server', 'network', 'storage']);
  /** The id a direct read asks for: recorded, seen by an earlier undo, or the one resource a list shows now. */
  const idOf = (s: StepRecord): string | undefined => {
    if (s.id) return s.id;
    if (!byIdKinds.has(kindOf(s.key) ?? '')) return undefined;
    const now = listedNow.get(s.key);
    return s.seenId ?? (now?.length === 1 ? now[0] : undefined);
  };
  const storageStep = record.steps.find((s) => kindOf(s.key) === 'storage');
  const storageId = storageStep ? idOf(storageStep) : undefined;
  /**
   * Whether something direct can be asked of a step: its own id (server, network, storage), or for what lives
   * in the storage, its name under the storage's id (a user; a key through its user; a bucket through its
   * storage, since there is no read of one bucket).
   */
  const askable = (s: StepRecord): boolean => (byIdKinds.has(kindOf(s.key) ?? '') ? idOf(s) !== undefined : storageId !== undefined);
  const judged = open.filter((s) => !listedNow.has(s.key));
  const undated: string[] = [];
  for (const s of judged) {
    const began = sinceOf(s);
    if (began === undefined) {
      undated.push(s.key);
      continue;
    }
    const until = began + ms;
    if (now < until) throw new UndoRefused(`step ${s.key} may still show what it made until ${new Date(until).toISOString()}: undo after that`);
  }
  // Unknown: nothing direct to ask, or no settle time to go by. Only the person can accept those.
  const unknown = judged.filter((s) => !askable(s) || undated.includes(s.key));
  if (unknown.length > 0 && !options.acceptUnaccounted) {
    const why = undated.length > 0 ? ` (the record of ${undated.join(', ')} does not say when its create began, so there is no settle time to wait out: look at the provider first)` : '';
    throw new UndoRefused(`steps ${unknown.map((s) => s.key).join(', ')} may have made something no list shows${why}: confirm the undo without them`);
  }
  if (checkOnly) return undefined;

  const servers = planned.filter((p) => p.kind === 'server').map((p) => nameOf(p.key));
  const names: Record<LabelledKind, Set<string>> = {
    server: new Set(servers),
    disk: new Set(servers.map(diskName)),
    network: new Set(planned.filter((p) => p.kind === 'network').map((p) => nameOf(p.key))),
    storage: new Set(planned.filter((p) => p.kind === 'storage').map((p) => nameOf(p.key))),
  };
  const userNames = new Set(planned.filter((p) => p.kind === 'user').map((p) => nameOf(p.key)));
  const bucketName = nameOf('bucket');
  const recordIds = new Set(record.steps.map((s) => s.id).filter((id): id is string => !!id));
  const seenIds = new Set(record.steps.map((s) => s.seenId).filter((id): id is string => !!id));
  const ours = (kind: LabelledKind, r: Resource) => (r.labels[RUN_LABEL] === runId && names[kind].has(r.name)) || recordIds.has(r.id);

  const removed: Resource[] = [];
  const kept: Resource[] = [];
  /** What is left that may be billed, beside `kept` and `remaining`: counted in the words of what is left. */
  const leftBilled: Resource[] = [];
  const left: LeftAlone[] = [];
  const failed: { kind: ResourceKind; id: string; error: string }[] = [];
  const tryTo = async (kind: ResourceKind, id: string, call: () => Promise<void>): Promise<boolean> => {
    try {
      await call();
      return true;
    } catch (error) {
      const words = wordsOf(error, kind);
      failed.push({ kind, id, error: words });
      deps.log({ operation: 'regionUndo', runId, regionId, kind, id, error: words });
      return false;
    }
  };
  const leave = (r: Resource, reason: string) => {
    if (left.some((l) => l.id === r.id)) return;
    left.push({ kind: r.kind, id: r.id, name: r.name, reason });
    deps.log({ operation: 'regionUndo', runId, regionId, kind: r.kind, id: r.id, left: reason });
  };
  /** Kinds a list of failed at some point in this undo: a failed list is not an empty one, so none of them is accounted. */
  const listFailed = new Set<LabelledKind>();
  const listed = async (kind: LabelledKind): Promise<Resource[]> => {
    let out: readonly Resource[] = [];
    const read = await tryTo(kind, '(list)', async () => {
      out = await deps.provider.labelled(kind, runId);
    });
    let alike: readonly Resource[] = [];
    const readAlike = await tryTo(kind, '(look-alikes)', async () => {
      alike = await deps.provider.lookAlikes(kind, runId);
    });
    if (!read || !readAlike) listFailed.add(kind);
    const mine: Resource[] = [];
    for (const r of out) {
      if (ours(kind, r)) mine.push(r);
      else if (r.labels[RUN_LABEL] === runId) leave(r, 'it carries the run\'s label but not a name the run gave');
    }
    // Named as the run names its own, without its label, and no id the run recorded or saw (those are read by id
    // below): named, never removed.
    for (const r of alike) if (!recordIds.has(r.id) && !seenIds.has(r.id)) leave(r, 'unlabelled: it is named as the run names its own but does not carry the run\'s label, so the run never removes it; a person decides what it is');
    return mine;
  };
  const children = async (kind: ChildKind, parent: string): Promise<readonly Resource[] | undefined> => {
    let out: readonly Resource[] | undefined;
    await tryTo(kind, `${parent}/(list)`, async () => {
      out = await deps.provider.children(kind, parent);
    });
    return out;
  };

  // A server step's disks, as noted from its create's answer: removed with the server whatever a list's labels say.
  const serverSteps = record.steps.filter((s) => planned.some((p) => p.key === s.key && p.kind === 'server') && s.id);
  const notedOf = (serverId: string) => new Set(serverSteps.find((s) => s.id === serverId)?.outcome?.split(' ').filter(Boolean) ?? []);
  // Made by this run beyond doubt: its recorded id, the run's label and the name the run gave that step.
  const madeByRun = (r: Resource) => serverSteps.some((s) => s.id === r.id && nameOf(s.key) === r.name) && r.labels[RUN_LABEL] === runId;
  const serversMine = new Set<string>();
  const serversListed = new Set<string>();
  const interfaces: { id: string; name: string; words: string }[] = [];
  const keptBackups: KeptBackup[] = [];
  const networkId = record.steps.find((x) => x.key === 'network')?.id ?? '';
  for (const server of await listed('server')) {
    serversMine.add(server.id);
    serversListed.add(server.id);
    const attached = await children('disk', server.id);
    if (!attached) continue;
    const noted = notedOf(server.id);
    const foreign = attached.filter((d) => !noted.has(d.id) && !ours('disk', d));
    if (foreign.length > 0 && !madeByRun(server)) {
      leftBilled.push(server, ...attached);
      for (const d of foreign) leave(d, `attached to the run's server ${server.name}, and not the run's`);
      leave(server, 'a disk that is not the run\'s is attached: a person detaches it, then undoes again');
      continue;
    }
    // A disk the run did not make never keeps a paid server it did make: the disk is kept and named, the server goes.
    for (const d of foreign) {
      leave(d, `attached to the run's server ${server.name} but not made with it: kept, and billed until a person removes it`);
      leftBilled.push(d);
    }
    // Read before it goes, so an interface the run did not ask for is named: the server is removed either way.
    try {
      const odd = interfacesInWords(await deps.provider.interfacesOf(server.id), networkId);
      if (odd) interfaces.push({ id: server.id, name: server.name, words: `${odd.split(': the run asks')[0]}: what it connects to is not the run's and is not removed` });
    } catch (error) {
      interfaces.push({ id: server.id, name: server.name, words: `its interfaces could not be read before its removal (${wordsOf(error, 'server')})` });
    }
    const gone = await tryTo('server', server.id, async () => {
      await deps.provider.stopServer(server.id);
      await deps.provider.remove('server', server.id);
    });
    if (gone) removed.push(server);
  }
  const serversGone = new Set(removed.filter((r) => r.kind === 'server').map((r) => r.id));
  const recordedServers = new Set(serverSteps.map((s) => s.id!));
  /**
   * Delete a disk only on a read made right before: a plain disk (never a template, backup or cdrom), still
   * under the name the run gave it, and attached to no server, or to the run's own that is gone. Anything
   * else, or a disk that cannot be read, is kept and named with what it costs. One already gone is done.
   */
  const removeDisk = async (id: string, name: string): Promise<void> => {
    if (removed.some((r) => r.id === id) || left.some((l) => l.id === id)) return;
    let disk: Resource | undefined;
    try {
      disk = await deps.provider.diskOf(id);
    } catch (error) {
      const unread: Resource = { kind: 'disk', id, name, labels: {} };
      // A failure too: the undo is not clean, so the token stays for the undo that can read it.
      failed.push({ kind: 'disk', id, error: wordsOf(error, 'disk') });
      leave(unread, `it could not be read (${wordsOf(error, 'disk')}), so it is kept until an undo can read it`);
      leftBilled.push(unread);
      return;
    }
    if (!disk) return;
    const keep = (why: string): void => {
      leave(disk, why);
      leftBilled.push(disk);
    };
    if (disk.usage !== 'disk') return keep('it is not a plain disk (a template, a backup or a cdrom), so it is kept');
    if (disk.name !== name) return keep(`it is named ${disk.name || 'nothing'} now, not ${name} as the run named it, so it is kept`);
    // An attachment to a server removed above is one a provider still shows for a moment: the disk is detached.
    const attachedTo = disk.parent && !serversGone.has(disk.parent) ? disk.parent : undefined;
    if (attachedTo && (serversMine.has(attachedTo) || recordedServers.has(attachedTo))) {
      // Still on the run's own server: that server goes first, by a later undo. Named, never deleted from under it.
      if (!serversMine.has(attachedTo)) keep('it is still attached to the run\'s server, which no list showed, so it is kept until that server is gone');
      return;
    }
    if (attachedTo) return keep('attached to a server that is not the run\'s');
    if (!(await tryTo('disk', id, () => deps.provider.remove('disk', id)))) return;
    removed.push(disk);
    // Its backups are never deleted with it: each is named, and a read that did not list them says so.
    const backups = disk.backups === undefined
      ? [{ id: `${id}:backups`, name: `any backups of ${name}` }]
      : disk.backups.map((b) => ({ id: b, name: `${b} of ${name}` }));
    for (const b of disk.backups ?? []) keptBackups.push({ id: b, of: name });
    for (const b of backups) {
      const backup: Resource = { kind: 'disk', id: b.id, name: b.name, labels: {}, usage: 'backup' };
      leave(backup, 'a backup is kept when its disk is removed: the run did not make it, and a person may need it');
      leftBilled.push(backup);
    }
  };
  // The noted disks of every server of the run that is gone (now or by an earlier undo), by id: a disk no
  // label shows as the run's is still removed, once a read shows it is the disk the run made.
  // A failed server list is not an empty one: no server is known gone, so no disk, noted or listed, is
  // touched, and the failure already leaves the undo unfinished.
  for (const s of listFailed.has('server') ? [] : serverSteps) {
    if (serversListed.has(s.id!) && !serversGone.has(s.id!)) continue;
    for (const id of notedOf(s.id!)) await removeDisk(id, diskName(nameOf(s.key)));
  }
  if (!listFailed.has('server')) for (const disk of await listed('disk')) await removeDisk(disk.id, disk.name);
  // The network goes only once a read of it shows no server attached but the run's own, removed above: a
  // server that is not the run's is named and the network kept, whatever the provider would do with it.
  for (const network of await listed('network')) {
    let on: readonly string[] | undefined;
    if (!(await tryTo('network', network.id, async () => void (on = await deps.provider.serversOn(network.id))))) {
      leave(network, 'which servers are attached to it could not be read, so it is kept until an undo can read it');
      continue;
    }
    if (on === undefined) continue;
    const attached: readonly string[] = on;
    const foreign = attached.filter((id) => !serversMine.has(id) && !serversGone.has(id));
    if (foreign.length > 0) {
      const names = await Promise.all(foreign.map(async (id) => (await deps.provider.readById('server', id).catch(() => undefined))?.name || id));
      leave(network, `server ${names.join(', ')} is attached to it and is not the run's: a person detaches it, then undoes again`);
      continue;
    }
    if (attached.some((id) => !serversGone.has(id))) continue; // the run's own server, left above: a later undo
    if (await tryTo('network', network.id, () => deps.provider.remove('network', network.id))) removed.push(network);
  }
  const keptItems: KeptItem[] = [];
  const keepItem = (r: Resource, reason: string, holdsData?: KeptItem['holdsData']): void => {
    if (!kept.some((k) => k.id === r.id)) kept.push(r);
    if (keptItems.some((k) => k.id === r.id)) return;
    keptItems.push({ kind: r.kind as KeptItem['kind'], id: r.id, name: r.name, ...(r.parent ? { parent: r.parent } : {}), reason, ...(holdsData ? { holdsData } : {}) });
    deps.log({ operation: 'regionUndo', runId, regionId, kind: r.kind, id: r.id, kept: reason });
  };
  const work: StorageWork = {
    provider: deps.provider, runId, regionId, operation: 'regionUndo', log: deps.log, userNames: new Set([...userNames, nameOf(INSPECT_USER)]), bucketName, inspectUserName: nameOf(INSPECT_USER),
    deleteBucket: options.deleteBucket === true, removed, leftBilled, failed, keptItems, tryTo, leave, keepItem, children,
  };
  for (const storage of await listed('storage')) await clearStorage(storage, work);

  // The backups earlier undos kept, read again by id: gone (404) is dropped, still there is named again, and
  // a read that fails keeps it named. None holds the token back: the run did not make them.
  for (const b of options.earlierBackups ?? []) {
    if (keptBackups.some((k) => k.id === b.id)) continue;
    let read: Resource | undefined;
    try {
      read = await deps.provider.diskOf(b.id);
    } catch (error) {
      const unread: Resource = { kind: 'disk', id: b.id, name: `${b.id} of ${b.of}`, labels: {}, usage: 'backup' };
      leave(unread, `a backup an earlier undo kept, which could not be read again (${wordsOf(error, 'disk')}): it may still cost money`);
      leftBilled.push(unread);
      keptBackups.push(b);
      continue;
    }
    if (!read) continue;
    const backup: Resource = { ...read, name: `${b.id} of ${b.of}`, usage: 'backup' };
    leave(backup, 'a backup an earlier undo kept: it is still there, and a person removes it');
    leftBilled.push(backup);
    keptBackups.push(b);
  }

  const remaining = [
    ...(await listed('server')),
    ...(await listed('disk')),
    ...(await listed('network')),
    ...(options.deleteBucket ? (await listed('storage')).filter((s) => !left.some((l) => l.id === s.id) && !kept.some((k) => k.id === s.id)) : []),
  ];
  // The one rule: gone is a 404 on a direct read of the thing, or of the recorded parent that holds it. A list
  // only adds what to remove; what it does not show is read directly here. There: named and remaining (or
  // kept, for a storage kept by choice); a read that fails: a failure. Either way the token stays.
  type Said = 'gone' | 'there' | 'failed';
  const asked = new Map<string, Said>();
  const ask = async (key: string, kind: ResourceKind, id: string, read: () => Promise<Resource | undefined>, there: (r: Resource) => void): Promise<Said> => {
    const before = asked.get(key);
    if (before) return before;
    let said: Said;
    try {
      const found = await read();
      if (found) (there(found), (said = 'there'));
      else said = 'gone';
    } catch (error) {
      failed.push({ kind, id, error: `${wordsOf(error, kind)}: a direct read of it did not answer` });
      said = 'failed';
    }
    asked.set(key, said);
    return said;
  };
  const stillThere = (r: Resource, words: string): void => {
    if (remaining.some((x) => x.id === r.id) || kept.some((x) => x.id === r.id) || left.some((x) => x.id === r.id)) return;
    leave(r, words);
    remaining.push(r);
  };
  const wordsFor = (r: Resource): string => (removed.some((x) => x.id === r.id)
    ? 'its delete answered, but a direct read of it still shows it'
    : r.kind === 'user'
      ? 'the run\'s user is still in its storage (a read by its name under the storage\'s id shows it): remove it at the provider, or put the storage\'s label back and undo again'
      : `no list shows it with the run's label, but a read by its id shows the ${r.kind} the run made: remove it at the provider, or put the run's label back and undo again`);
  const storageKey = storageId === undefined ? undefined : `storage:${storageId}`;
  if (storageId !== undefined) {
    await ask(storageKey!, 'storage', storageId, () => deps.provider.readById('storage', storageId), (r) => {
      if (!options.deleteBucket) {
        if (!kept.some((k) => k.id === r.id)) kept.push(r);
      } else stillThere(r, wordsFor(r));
    });
  }
  const storageGoneNow = storageKey !== undefined && asked.get(storageKey) === 'gone';
  for (const s of record.steps) {
    const kind = kindOf(s.key);
    if (kind === 'server' || kind === 'network') {
      const id = idOf(s);
      if (id) await ask(`${kind}:${id}`, kind, id, () => deps.provider.readById(kind, id), (r) => stillThere(r, wordsFor(r)));
    } else if (kind === 'user' && storageId !== undefined && !storageGoneNow) {
      const name = nameOf(s.key);
      await ask(`user:${storageId}:${name}`, 'user', name, () => deps.provider.userOf(storageId, name), (r) => stillThere(r, wordsFor(r)));
    }
  }
  // What this undo removed beyond the steps (a copy a list showed, a disk): read again by its id too.
  for (const r of [...removed]) {
    if (r.kind === 'server' || r.kind === 'network' || r.kind === 'storage') {
      const kind = r.kind;
      await ask(`${kind}:${r.id}`, kind, r.id, () => deps.provider.readById(kind, r.id), (x) => stillThere(x, wordsFor(x)));
    } else if (r.kind === 'disk') {
      await ask(`disk:${r.id}`, 'disk', r.id, () => deps.provider.diskOf(r.id), (x) => stillThere(x, wordsFor(x)));
    } else if (r.kind === 'user' && r.parent && !(r.parent === storageId && storageGoneNow)) {
      const parent = r.parent;
      await ask(`user:${parent}:${r.name}`, 'user', r.id, () => deps.provider.userOf(parent, r.name), (x) => stillThere(x, wordsFor(x)));
    }
  }
  const storageKept = storageId !== undefined && asked.get(storageKey!) === 'there' && kept.some((k) => k.id === storageId);
  const accountedNow = open.filter((s) => {
    const kind = kindOf(s.key);
    switch (kind) {
      case 'server': case 'network': {
        const id = idOf(s);
        return id !== undefined && asked.get(`${kind}:${id}`) === 'gone';
      }
      // A storage read there and kept is shown, so nothing of it is unseen. A bucket has no read of its own: its
      // storage's 404 settles it, and so does a list showing it in the storage kept by choice (kept, like the
      // storage). Users and keys are asked under the recorded storage's id, never under another storage's.
      case 'storage': return storageGoneNow || storageKept;
      case 'bucket': return storageGoneNow || (storageKept && kept.some((k) => k.kind === 'bucket' && k.parent === storageId && k.name === bucketName));
      case 'user': return storageGoneNow || asked.get(`user:${storageId}:${nameOf(s.key)}`) === 'gone';
      case 'access-key': return storageGoneNow || asked.get(`user:${storageId}:${nameOf(planned.find((x) => x.key === s.key)!.parentKey!)}`) === 'gone';
      default: return false;
    }
  }).map((s) => s.key);
  const next: RunRecord = {
    ...record,
    steps: record.steps.map((s) => {
      if (s.key === registerSettled?.key) return registerSettled;
      if (accountedNow.includes(s.key)) return { ...s, accounted: true };
      const now = listedNow.get(s.key);
      return !s.id && !s.seenId && byIdKinds.has(kindOf(s.key) ?? '') && now?.length === 1 ? { ...s, seenId: now[0] } : s;
    }),
  };
  // A bucket removed on its own, its storage staying, has no read to prove it gone: named, and left to the
  // person's acceptance like a step nothing direct can be asked of.
  // The same for a bucket no list shows any more: absence from a list is no proof, so with deleteBucket and the
  // storage standing (or not read), the run's bucket is named and left to the person's acceptance.
  const bucketStep = record.steps.find((s) => kindOf(s.key) === 'bucket');
  const bucketKept = kept.some((k) => k.kind === 'bucket' && k.parent === storageId && k.name === bucketName);
  const bucketUnproved = options.deleteBucket === true && storageId !== undefined && !storageGoneNow && !bucketKept && bucketStep !== undefined && bucketStep.id !== undefined;
  if (bucketUnproved) {
    leave({ kind: 'bucket', id: `${bucketStep.id}:unproved`, name: bucketName, labels: {} }, 'there is no read of one bucket, and its storage stands, so whether it is gone is not known: it is in the storage kept above');
  }
  const unaccounted = [...open.map((s) => s.key).filter((k) => !accountedNow.includes(k)), ...(bucketUnproved && !open.some((s) => kindOf(s.key) === 'bucket') ? ['bucket'] : [])];

  // Priced before the token may be revoked: the words of what is left need the price list.
  const leftOver = [...kept, ...leftBilled, ...remaining].filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i);
  let prices: PriceList | undefined;
  if (leftOver.length > 0) prices = await deps.provider.prices(record.form.zone).catch(() => undefined);
  // Only a step whose create is open counts as unknown: a bucket left unproved was made and removed, and is named above.
  const said = withUnknownCreates(leftInWords(leftOver, prices, record.form, new Map(keptItems.map((k) => [k.id, k.reason]))), record, open.map((s) => s.key).filter((k) => !accountedNow.includes(k)));
  const keptPriced = keptItems.map((k): KeptItem => {
    const r = kept.find((x) => x.id === k.id);
    const monthly = r ? monthlyOf(r, prices, record.form) : undefined;
    return monthly === undefined ? k : { ...k, monthly, currency: prices!.currency };
  });
  const fate: { token: UndoOutcome['token'] } = { token: 'not-revoked' };
  const clean = failed.length === 0 && remaining.length === 0;
  if (clean && (unaccounted.length === 0 || options.revokeAnyway)) {
    await tryTo('server', '(token)', async () => {
      fate.token = await deps.provider.revokeToken();
    });
  }
  const { token } = fate;
  deps.log({
    operation: 'regionUndo', runId, regionId, removed: removed.length, kept: kept.length, left: left.length, interfaces: interfaces.length, failed: failed.length,
    remaining: remaining.length, accounted: accountedNow, unaccounted, token,
  });
  return {
    removed, kept, keptItems: keptPriced, left, interfaces, keptBackups, failed, remaining, accounted: accountedNow, unaccounted, token, account,
    leftInWords: said.words, ...(said.monthly === undefined ? {} : { leftMonthly: said.monthly, currency: said.currency! }),
    ...(token === 'revoked' ? {} : { tokenExpiresAt: new Date(expires).toISOString() }),
    record: next,
  };
}

/**
 * What is left, in words, with each create that was sent and whose result is not known (a step still open): never
 * "nothing billed", and no sum that could read low. Each is named with what to look for at the provider; the label
 * only for a kind that carries one.
 */
function withUnknownCreates(found: { words: string; monthly?: string; currency?: string }, record: RunRecord, keys: readonly string[]): { words: string; monthly?: string; currency?: string } {
  if (keys.length === 0) return found;
  const planned = stepsOf(record.form);
  const look = keys.map((key) => {
    const p = planned.find((x) => x.key === key);
    const kind = p?.kind;
    if (kind === 'access-key' && p?.parentKey) return `an access key of the user ${resourceName(record.runId, p.parentKey)}`;
    const named = `a ${kind ?? key} named ${resourceName(record.runId, key)}`;
    return kind !== undefined && (LABELLED_KINDS as readonly string[]).includes(kind) ? `${named}, with the label ${RUN_LABEL}=${record.runId} or by that name alone` : named;
  });
  return { words: `${found.words === 'Nothing billed is left.' ? '' : `${found.words} `}A create was sent and what it made is not known, so more may be billed than is said: look at the provider for ${look.join('; ')}.` };
}

/** What a later pass over an undo's kept things did. */
export interface KeptPassOutcome {
  /** Whether the token's account was the run's, or the run was stored before it read one. */
  readonly account: AccountCheck;
  readonly removed: readonly Resource[];
  /** What is still kept, each with why (and the storage's cost a month): what the next pass reads. */
  readonly keptItems: readonly KeptItem[];
  readonly left: readonly LeftAlone[];
  readonly failed: readonly { readonly kind: ResourceKind; readonly id: string; readonly error: string }[];
  readonly leftInWords: string;
  readonly leftMonthly?: string;
  readonly currency?: string;
  readonly token: 'revoked' | 'expires' | 'not-revoked';
  readonly tokenExpiresAt?: string;
}

/**
 * A later pass over what an undo kept (the run's bucket and its storage), with a fresh token: only those, by
 * the ids the undo recorded, and only while the storage still carries the run's label and name. The run's
 * users go first, the bucket only on a count of none, the storage only once it holds nothing, never by
 * force; what still holds data is kept again, named with why. The run stays undone; the token is revoked
 * unless something failed.
 */
export async function removeKept(
  record: RunRecord, items: readonly KeptItem[], deps: Omit<UndoDeps, 'registered' | 'settle'>, options: { readonly tokenExpiresAt: string },
): Promise<KeptPassOutcome> {
  const { runId } = record;
  const regionId = record.form.regionId;
  const now = deps.now().getTime();
  const expires = Date.parse(options.tokenExpiresAt);
  if (!(expires > now) || expires - now > TOKEN_LIFETIME_MAX_MS) {
    throw new UndoRefused('state when the token expires: a token that has expired, or lives longer than a day, is refused');
  }
  const kept = items.find((k) => k.kind === 'storage');
  if (!kept) throw new UndoRefused(`run ${runId}'s undo kept nothing a later pass removes`);
  const account = await accountChecked(record, deps.provider, (words) => new UndoRefused(words), items.flatMap((k) => (k.kind === 'storage' ? [{ kind: 'storage' as const, id: k.id }] : [])));
  if (await deps.serves(regionId)) throw new UndoRefused(`region ${regionId} serves apps: take its placements away before removing what was kept`);

  const removed: Resource[] = [];
  const leftBilled: Resource[] = [];
  const left: LeftAlone[] = [];
  const failed: { kind: ResourceKind; id: string; error: string }[] = [];
  const keptItems: KeptItem[] = [];
  const keptNow: Resource[] = [];
  const log = (line: Record<string, unknown>) => deps.log({ operation: 'regionKeptPass', runId, regionId, ...line });
  const tryTo = async (kind: ResourceKind, id: string, call: () => Promise<void>): Promise<boolean> => {
    try {
      await call();
      return true;
    } catch (error) {
      const words = wordsOf(error, kind);
      failed.push({ kind, id, error: words });
      log({ kind, id, error: words });
      return false;
    }
  };
  const leave = (r: Resource, reason: string) => {
    if (left.some((l) => l.id === r.id)) return;
    left.push({ kind: r.kind, id: r.id, name: r.name, reason });
    log({ kind: r.kind, id: r.id, left: reason });
  };
  const keepItem = (r: Resource, reason: string, holdsData?: KeptItem['holdsData']): void => {
    if (!keptNow.some((k) => k.id === r.id)) keptNow.push(r);
    if (keptItems.some((k) => k.id === r.id)) return;
    keptItems.push({ kind: r.kind as KeptItem['kind'], id: r.id, name: r.name, ...(r.parent ? { parent: r.parent } : {}), reason, ...(holdsData ? { holdsData } : {}) });
    log({ kind: r.kind, id: r.id, kept: reason });
  };
  const children = async (kind: ChildKind, parent: string): Promise<readonly Resource[] | undefined> => {
    let out: readonly Resource[] | undefined;
    await tryTo(kind, `${parent}/(list)`, async () => {
      out = await deps.provider.children(kind, parent);
    });
    return out;
  };

  // The storage the undo kept, read by its id: gone is done; there, it must still be the run's by label AND name.
  let storage: Resource | undefined;
  const read = await tryTo('storage', kept.id, async () => {
    storage = await deps.provider.readById('storage', kept.id);
  });
  if (read && storage) {
    const name = resourceName(runId, 'storage');
    if (storage.labels[RUN_LABEL] !== runId || storage.name !== name) {
      leave(storage, `it no longer carries the run's label and the name ${name}, so it is left as it is`);
      leftBilled.push(storage);
    } else {
      const planned = stepsOf(record.form);
      await clearStorage(storage, {
        provider: deps.provider, runId, regionId, operation: 'regionKeptPass', log: deps.log,
        userNames: new Set([...planned.filter((p) => p.kind === 'user').map((p) => resourceName(runId, p.key)), resourceName(runId, INSPECT_USER)]),
        bucketName: resourceName(runId, 'bucket'), inspectUserName: resourceName(runId, INSPECT_USER), deleteBucket: true,
        removed, leftBilled, failed, keptItems, tryTo, leave, keepItem, children,
      });
      // Gone on a direct read of the storage after its delete, never on the delete's answer.
      if (removed.some((r) => r.id === storage!.id)) {
        let after: Resource | undefined;
        if (await tryTo('storage', storage.id, async () => void (after = await deps.provider.readById('storage', storage!.id))) && after) {
          failed.push({ kind: 'storage', id: storage.id, error: 'its delete answered, but a direct read of it still shows it' });
        }
      }
    }
  }

  const leftOver = [...keptNow, ...leftBilled].filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i);
  const prices = leftOver.length > 0 ? await deps.provider.prices(record.form.zone).catch(() => undefined) : undefined;
  // The undo's warning stands until its step is accounted: a pass over kept things never says less than the undo did.
  const unknown = record.steps.filter((st) => stepOpen(st, deps.now(), UNCERTAIN_SETTLE)).map((st) => st.key);
  const said = withUnknownCreates(leftInWords(leftOver, prices, record.form, new Map(keptItems.map((k) => [k.id, k.reason]))), record, unknown);
  const keptPriced = keptItems.map((k): KeptItem => {
    const r = keptNow.find((x) => x.id === k.id);
    const monthly = r ? monthlyOf(r, prices, record.form) : undefined;
    return monthly === undefined ? k : { ...k, monthly, currency: prices!.currency };
  });
  const fate: { token: KeptPassOutcome['token'] } = { token: 'not-revoked' };
  if (failed.length === 0) await tryTo('server', '(token)', async () => void (fate.token = await deps.provider.revokeToken()));
  const { token } = fate;
  log({ removed: removed.length, kept: keptItems.length, left: left.length, failed: failed.length, token });
  return {
    removed, keptItems: keptPriced, left, failed, token, account,
    leftInWords: said.words, ...(said.monthly === undefined ? {} : { leftMonthly: said.monthly, currency: said.currency! }),
    ...(token === 'revoked' ? {} : { tokenExpiresAt: new Date(expires).toISOString() }),
  };
}
