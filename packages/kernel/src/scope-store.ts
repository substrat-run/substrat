import {
  checkSettingsDocument,
  errorCodeOf,
  isPlatformStoreCode,
  mergeDumpPages,
  PLATFORM_STORE_CODE,
  RESERVED_STORE_OPERATIONS,
  STORE_OPERATION_NAME_MAX,
  STORE_SETTINGS_REFUSAL,
  STORE_PROOF_REFUSED,
  settingsRevision,
  StoreError,
  storeCommitStageInput,
  storeCommitStageResult,
  storeDiscardStageInput,
  storeDiscardStageResult,
  storeEraseInput,
  storeEraseResult,
  storeExportPageInput,
  storeExportPageResult,
  storeOperationName,
  storeReadSettingsInput,
  storeReadSettingsResult,
  storeRequest,
  storeResponse,
  storeSelfcheckResult,
  storeSettingsConflictBody,
  storeSettingsRowsRefusal,
  storeSizeResult,
  storeStagePageInput,
  storeStagePageResult,
  storeWipeResult,
  storeWriteSettingsInput,
  storeWriteSettingsResult,
  substratError,
  type CheckSubject,
  type PlatformActorId,
  type ReservedStoreOperation,
  type ReservedStoreResults,
  type ScopeDumpTable,
  type ScopeId,
  type StoreExportPageResult,
  type StoreOperationCatalog,
  type StoreProof,
  type StoreRequest,
  type StoreResponse,
  type StoreWriteSettingsInput,
  type TenantId,
} from '@substrat-run/contracts';
import { currentStoreCallSink, type StoreCallLine } from './invocation-line.js';
import type { HostAdmin } from './scope-host.js';
import { storeProofSecretOf } from './store-proof.js';
import { ulid } from './ulid.js';

/** Who a scope-store object belongs to. The host builds it. The runner keys on it. */
export interface ScopeStoreAddress {
  readonly tenantId: string;
  readonly vertical: string;
  readonly scopeId: string;
  readonly binding: string;
}

/**
 * What a driver ships for the pure adapter and for tests (#2213). One runner per
 * driver. `invoke` speaks the envelope. `start` runs on the first store call.
 * `stop` runs from `close`, including when `start` never ran, so it tolerates that.
 */
export interface ScopeStoreRunner {
  readonly driver: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  invoke(address: ScopeStoreAddress, request: StoreRequest): Promise<StoreResponse>;
}

/** The runners a host was given, by binding. A binding named twice is refused. */
export interface ScopeStoreHostOptions {
  /** When set, a scope running any other vertical is refused. */
  readonly vertical?: string;
  readonly runners?: readonly { readonly binding: string; readonly runner: ScopeStoreRunner }[];
  readonly drivers?: Readonly<Record<string, string>>;
  /**
   * `platform` fetches `store.substrat.internal`. The router signs and addresses
   * the object. `binding` is the direct namespace, for local development and
   * tests, and is not an isolation boundary. On the Cloudflare host the omitted
   * value is `platform` unless a non-empty `runners` list was given, control plane or
   * not; `'platform'` beside runners is refused. On the platform hop the host's local
   * size, export and erase reads refuse (`unavailable`) rather than answer "no stores".
   */
  readonly transport?: 'platform' | 'binding';
}

export function scopeStoreRunnersOf(
  options: ScopeStoreHostOptions | undefined,
): Map<string, ScopeStoreRunner> {
  const runners = new Map<string, ScopeStoreRunner>();
  for (const entry of options?.runners ?? []) {
    if (runners.has(entry.binding)) {
      throw new Error(`scope store binding '${entry.binding}' is configured twice`);
    }
    runners.set(entry.binding, entry.runner);
  }
  return runners;
}

/** Starts and stops one host's runners (#2213). */
export interface ScopeStoreLifecycle {
  start(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * The lifecycle both adapters run their runners through. `start` starts each distinct
 * runner once, and concurrent callers share the pass. A runner that started stays
 * started when a later one throws, so the retry starts only the rest.
 *
 * `stop` first waits for a pass in flight, which starts no further runner once a stop
 * has begun (it rejects instead), so no runner is started after the stops are asked.
 * It then asks every runner, started or not, since a runner tolerates a stop without a
 * start. One that throws does not leave the others running. One failure is rethrown as
 * it is, and several as an `AggregateError` carrying each.
 */
export function scopeStoreLifecycleOf(runners: ReadonlyMap<string, ScopeStoreRunner>): ScopeStoreLifecycle {
  const started = new Set<ScopeStoreRunner>();
  let pending: Promise<void> | null = null;
  let stopping = false;
  return {
    start() {
      if (pending) return pending;
      const pass = (async () => {
        for (const runner of new Set(runners.values())) {
          if (started.has(runner)) continue;
          if (stopping) throw new Error('scope-store runners are stopping; this start is abandoned');
          await runner.start();
          started.add(runner);
        }
      })();
      pending = pass;
      pass.catch(() => {
        if (pending === pass) pending = null;
      });
      return pass;
    },
    async stop() {
      stopping = true;
      try {
        await pending?.catch(() => undefined);
        const failures: unknown[] = [];
        for (const runner of new Set(runners.values())) {
          try {
            await runner.stop();
          } catch (err) {
            failures.push(err);
          }
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length > 1) throw new AggregateError(failures, `${failures.length} scope-store runners failed to stop`);
      } finally {
        started.clear();
        pending = null;
        stopping = false;
      }
    },
  };
}

/**
 * The capability a `getScopeStore` door returns (#2207).
 *
 * `invoke` takes an operation, its input and the proof an operation minted for that call
 * (`ctx.storeProof`, #2996, K-64). It does not take `InvokeOptions`: those belong to a scope
 * operation (idempotency, observers), and a store call is not one. A fourth argument is refused at
 * runtime as well as by this type. The catalog parameter narrows `operation` for a caller who knows
 * the driver.
 *
 * A call without a live proof for this binding, this operation and the principal the stub was
 * opened for is refused `forbidden` (reason `store_proof_refused`) before the store is reached. The
 * proof is spent by the call, whatever the store answers.
 */
export interface StoreStub<C extends StoreOperationCatalog = StoreOperationCatalog> {
  readonly tenantId: TenantId;
  readonly scopeId: ScopeId;
  readonly subjectKind?: CheckSubject['kind'];
  invoke(operation: C['operations'][number], input: unknown, proof: StoreProof | string): Promise<unknown>;
}

/** What one store call leaves on an invocation line (#2245). Never the input. */
export type StoreCallReport = StoreCallLine;

/**
 * Observers on a store stub (#2245). They carry no authority, the same way
 * {@link ScopeStubOptions} does not. With none passed, the call is recorded on the
 * request now running (RFC §6); `onStoreCall`, when passed, is heard instead.
 * A throw from either is swallowed: the call's result is the store's, not the log's.
 */
export interface ScopeStoreStubOptions {
  readonly onStoreCall?: (report: StoreCallReport) => void;
  /**
   * K-67: the person this stub's calls are made for, as the access token the issuer gave the app for
   * the person's session at that app. It is carried, not believed: on the platform transport the
   * router verifies it against the issuer the platform records for the app, signs the pseudonymous
   * person for the store and strips the token, or refuses the call. A host with no verifier in front
   * of its store (a direct binding, an in-process runner, the SQLite host) refuses a stub asked for
   * with one, since it would otherwise make the call as the app. Without it, calls are made as the app.
   */
  readonly onBehalf?: { readonly token: string };
}

/**
 * K-67: the refusal of a host that cannot verify a person's token, for a stub asked for with one.
 * Thrown before any proof is spent.
 */
export function storeOnBehalfUnverifiable(transport: string): Error {
  return substratError(
    'forbidden',
    `a store call made for a person needs the platform transport, where the router verifies the token; ${transport} has no verifier, and the call is not made as the app instead (K-67)`,
  );
}

/**
 * Refuse an operation name that is not a fixed label (RFC §6): no `@`, no
 * whitespace, no `:`, at most 64 characters. Checked before the call and before
 * any report, so a name built from input never reaches a line.
 */
function assertStoreOperationName(operation: unknown): asserts operation is string {
  if (!storeOperationName.safeParse(operation).success) {
    throw substratError(
      'validation_failed',
      `a store operation name is a fixed label: no @, no whitespace, no :, at most ${STORE_OPERATION_NAME_MAX} characters`,
    );
  }
}

/**
 * Time one store call and report it. The report names the binding, the
 * operation, the outcome and the duration. It is built here, from those four
 * facts, so a caller cannot put the input on it. A passed observer wins; with
 * none, the call goes to the request now running, and outside one it is not
 * logged.
 */
export async function observeStoreCall<T>(
  binding: string,
  operation: string,
  run: () => Promise<T>,
  onStoreCall?: (report: StoreCallReport) => void,
): Promise<T> {
  assertStoreOperationName(operation);
  // Resolved before the call: the record is the one of the request that made it.
  const sink = onStoreCall ?? currentStoreCallSink();
  const started = Date.now();
  try {
    const result = await run();
    noteStoreCall({ binding, operation, outcome: 'ok', durationMs: Date.now() - started }, sink);
    return result;
  } catch (err) {
    noteStoreCall({ binding, operation, outcome: 'error', durationMs: Date.now() - started }, sink);
    throw err;
  }
}

function noteStoreCall(report: StoreCallReport, sink?: (report: StoreCallReport) => void): void {
  try {
    sink?.(report);
  } catch {
    // Advisory. A broken observer must not replace the store's answer.
  }
}

/**
 * Read one answer to a store call. `from` says who answered: a `'store'` answer is the
 * store's own, so a code reserved to the platform in it is answered as a bad envelope
 * (#2815); a `'platform'` answer has already been read that way by the platform's hop.
 */
function storeResult(answer: unknown, from: 'store' | 'platform'): unknown {
  const parsed = storeResponse.safeParse(answer);
  if (!parsed.success) {
    throw new StoreError({ code: PLATFORM_STORE_CODE.badEnvelope, status: 502, body: parsed.error.issues });
  }
  if (!('error' in parsed.data)) return parsed.data.result;
  if (from === 'store' && isPlatformStoreCode(parsed.data.error.code)) {
    throw new StoreError({ code: PLATFORM_STORE_CODE.badEnvelope, status: 502 });
  }
  throw new StoreError(parsed.data.error);
}

type StoreSend = (request: StoreRequest) => Promise<unknown>;

/**
 * Send one envelope and read the answer (#2207). Reserved names are refused
 * here, before `send`, so the store never sees a `substrat.*` call from a
 * vertical. The platform's own caller does not come through this function.
 *
 * `send` reaches the store directly. `{ send, through: 'platform' }` is a `send` that
 * reaches it through the platform's hop, whose answer carries the platform's own codes
 * as well as the store's, already judged there (#2815).
 */
export async function callScopeStore(
  via: StoreSend | { readonly send: StoreSend; readonly through: 'platform' },
  operation: string,
  input?: unknown,
  ...extra: unknown[]
): Promise<unknown> {
  if (extra.length > 0) {
    throw substratError('forbidden', 'a scope store invoke takes an operation and an input, and nothing else');
  }
  assertStoreOperationName(operation);
  if (operation.startsWith('substrat.')) {
    throw substratError('forbidden', `store operation '${operation}' is reserved for the platform`);
  }
  const [send, from] = typeof via === 'function' ? [via, 'store' as const] : [via.send, 'platform' as const];
  return storeResult(await send(storeRequest.parse({ operation, input })), from);
}

/**
 * The `invoke` of a host's store stub (#2996, K-64): the proof is redeemed at the host's door, then
 * the call is sent. Every host builds its stub's `invoke` here, so the order holds on every transport:
 *
 * 1. a fourth argument, a name that is not a fixed label, or a reserved name is refused, before any
 *    proof is spent on it;
 * 2. a call with no proof is refused, and `redeem` spends the one it carries against the scope's
 *    record (the binding, the operation and the stub's principal must match, unexpired, unspent);
 * 3. only then does `send` go. `send` is handed the spent secret too, which the platform hop carries
 *    to the router, so the router can refuse a call that bypassed this door without one.
 */
export function proofCheckedStoreInvoke(door: {
  readonly binding: string;
  readonly redeem: (secret: string, operation: string) => Promise<void>;
  readonly send: (request: StoreRequest, proof: string) => Promise<unknown>;
  /** The send reaches the store through the platform's hop, whose answer the platform has judged (#2815). */
  readonly throughPlatform?: boolean;
  readonly onStoreCall?: (report: StoreCallReport) => void;
}): (operation: string, input: unknown, proof: unknown, ...extra: unknown[]) => Promise<unknown> {
  return (operation, input, proof, ...extra) =>
    observeStoreCall(
      door.binding,
      operation,
      async () => {
        if (extra.length > 0) {
          throw substratError('forbidden', 'a scope store invoke takes an operation, an input and a proof, and nothing else');
        }
        if (operation.startsWith('substrat.')) {
          throw substratError('forbidden', `store operation '${operation}' is reserved for the platform`);
        }
        const secret = storeProofSecretOf(proof);
        if (secret === undefined) {
          throw substratError(
            'forbidden',
            `store call refused: '${operation}' carries no proof. An operation mints one with ctx.storeProof('${door.binding}', '${operation}') (K-64).`,
            { reason: STORE_PROOF_REFUSED },
          );
        }
        await door.redeem(secret, operation);
        const send = (request: StoreRequest) => door.send(request, secret);
        return callScopeStore(door.throughPlatform ? { send, through: 'platform' } : send, operation, input);
      },
      door.onStoreCall,
    );
}

/**
 * What a host answers an unarchive, an un-delete, a restore or a copy of a scope whose stores a deletion
 * has fenced (D-71). The objects refuse for good, so the way out is a new scope, with new objects: the
 * backup the reap took restores into one of the tenant's other scopes, named as its source (D-69, #2854).
 */
export const storesFencedRefusal = (scopeId: string): string =>
  `scope ${scopeId} had its stores fenced by a reap, and a fenced store refuses for good. Finish the reap. ` +
  'Its data is in the backup the reap took, if it took one, and that backup restores into a new scope of the ' +
  `tenant: POST …/scopes/<new>/backups/<capturedAt>/restore with { "sourceScopeId": "${scopeId}" }.`;

const RESERVED_RESULT = {
  'substrat.export-page': storeExportPageResult,
  'substrat.stage-page': storeStagePageResult,
  'substrat.commit-stage': storeCommitStageResult,
  'substrat.discard-stage': storeDiscardStageResult,
  'substrat.size': storeSizeResult,
  'substrat.wipe': storeWipeResult,
  'substrat.erase': storeEraseResult,
  'substrat.selfcheck': storeSelfcheckResult,
  'substrat.read-settings': storeReadSettingsResult,
  'substrat.write-settings': storeWriteSettingsResult,
} as const satisfies { [O in ReservedStoreOperation]: { parse(value: unknown): ReservedStoreResults[O] } };

/** What a reserved operation answers, parsed (#2239). */
export type ReservedStoreResult<O extends ReservedStoreOperation> = ReservedStoreResults[O];

const reservedNames: readonly string[] = RESERVED_STORE_OPERATIONS;

const PAGED_INPUT = {
  'substrat.export-page': { schema: storeExportPageInput, takes: '{ cursor, maxBytes }' },
  'substrat.commit-stage': { schema: storeCommitStageInput, takes: '{ stageId }' },
  'substrat.discard-stage': { schema: storeDiscardStageInput, takes: '{ stageId }' },
} as const;

function reservedInput(operation: ReservedStoreOperation, input: unknown): unknown {
  if (operation === 'substrat.stage-page') {
    const parsed = storeStagePageInput.safeParse(input);
    if (!parsed.success) throw substratError('validation_failed', 'substrat.stage-page takes { stageId, seq, tables }');
    // D-100: a stage carries the store's settings documents with its data, held to a write's rules.
    const refusal = storeSettingsRowsRefusal(parsed.data.tables);
    if (refusal) throw substratError('validation_failed', `substrat.stage-page refused a page that ${refusal}`);
    return parsed.data;
  }
  const paged = PAGED_INPUT[operation as keyof typeof PAGED_INPUT];
  if (paged) {
    const parsed = paged.schema.safeParse(input);
    if (!parsed.success) throw substratError('validation_failed', `${operation} takes ${paged.takes}`);
    return parsed.data;
  }
  if (operation === 'substrat.erase') {
    const parsed = storeEraseInput.safeParse(input);
    if (!parsed.success) throw substratError('validation_failed', 'substrat.erase takes { subjectId }');
    return parsed.data;
  }
  if (operation === 'substrat.read-settings') {
    const parsed = storeReadSettingsInput.safeParse(input);
    if (!parsed.success) throw substratError('validation_failed', 'substrat.read-settings takes { namespace }, a label [a-z][a-z0-9-]{0,31}');
    return parsed.data;
  }
  if (operation === 'substrat.write-settings') {
    const parsed = storeWriteSettingsInput.safeParse(input);
    if (!parsed.success) {
      throw substratError('validation_failed', 'substrat.write-settings takes { namespace, document, ifRevision }, a document a string or null, a revision 64 lowercase hex or null');
    }
    // D-100: a document is held to the platform's own rules before anything is signed.
    const checked = parsed.data.document === null ? { ok: true as const } : checkSettingsDocument(parsed.data.document);
    if (!checked.ok) throw substratError('validation_failed', checked.reason);
    return parsed.data;
  }
  if (input !== undefined) {
    throw substratError('validation_failed', `store operation '${operation}' takes no input`);
  }
  return undefined;
}

/**
 * The store's answer, or its error thrown. A `settings_conflict` names the revision stored now
 * (D-100), which is what the writer reads next. That revision is neither the `ifRevision` sent nor
 * the digest of the document sent, since either would make the write no conflict, so a conflict that
 * names no revision, or one of those two, is a driver that broke the contract.
 */
async function reservedAnswer(operation: ReservedStoreOperation, sent: unknown, answer: unknown): Promise<unknown> {
  try {
    return storeResult(answer, 'store');
  } catch (error) {
    if (operation === 'substrat.write-settings' && error instanceof StoreError && error.storeCode === STORE_SETTINGS_REFUSAL.conflict.code) {
      const body = storeSettingsConflictBody.safeParse(error.storeBody);
      if (!body.success) throw driverFault('substrat.write-settings answered settings_conflict without the revision stored now');
      const { document, ifRevision } = sent as StoreWriteSettingsInput;
      const stored = body.data.revision;
      if (stored === ifRevision || stored === (document === null ? null : await settingsRevision(document))) {
        throw driverFault('substrat.write-settings answered settings_conflict naming the revision it was sent or the digest of the document it was sent');
      }
    }
    throw error;
  }
}

/**
 * A settings answer names the revision of the document it is about (D-100). The platform computes it
 * from the document, the one it sent or the one it read, and refuses an answer naming another, so a
 * driver cannot store one document and report another.
 */
async function assertSettingsRevision(operation: ReservedStoreOperation, sent: unknown, result: unknown): Promise<void> {
  if (operation === 'substrat.read-settings') {
    const { document, revision } = result as ReservedStoreResults['substrat.read-settings'];
    if (document !== null && revision !== (await settingsRevision(document))) {
      throw driverFault('substrat.read-settings answered a revision that is not the digest of the document it answered');
    }
  } else if (operation === 'substrat.write-settings') {
    const { document } = sent as StoreWriteSettingsInput;
    const expected = document === null ? null : await settingsRevision(document);
    if ((result as ReservedStoreResults['substrat.write-settings']).revision !== expected) {
      throw driverFault('substrat.write-settings answered a revision that is not the digest of the document it was sent');
    }
  }
}

/**
 * The platform's caller (#2207). A name that is not reserved is refused before
 * `send`, the mirror of {@link callScopeStore}. The result is parsed against the
 * operation's schema, so a store that answers the wrong shape fails here, and the
 * caller gets that parsed type back rather than parsing again. A settings document is
 * checked before it is sent, a written one and every one a stage page carries, and a
 * settings answer against the digest of its document (D-100), so every host that reaches a
 * store through this caller holds both.
 */
export async function callReservedStoreOperation<O extends ReservedStoreOperation>(
  send: (request: StoreRequest) => Promise<unknown>,
  operation: O,
  input?: unknown,
): Promise<ReservedStoreResult<O>> {
  if (!reservedNames.includes(operation)) {
    throw substratError('forbidden', `store operation '${operation}' is not reserved for the platform`);
  }
  const sent = reservedInput(operation, input);
  const request = storeRequest.parse({ operation, input: sent });
  const result = RESERVED_RESULT[operation].safeParse(await reservedAnswer(operation, sent, await send(request)));
  if (!result.success) {
    throw new StoreError({ code: PLATFORM_STORE_CODE.badEnvelope, status: 502, body: result.error.issues });
  }
  await assertSettingsRevision(operation, sent, result.data);
  return result.data as ReservedStoreResult<O>;
}

/** One reserved call on one store object, however the host reaches it. */
export type ReservedStoreCall = <O extends ReservedStoreOperation>(
  operation: O,
  input?: unknown,
) => Promise<ReservedStoreResult<O>>;

/** A driver that broke the contract: a 502 `badEnvelope`, as an answer of the wrong shape is. */
const driverFault = (message: string): StoreError => new StoreError({ code: PLATFORM_STORE_CODE.badEnvelope, status: 502 }, message);

/** How many times a store's dump is read from the start when writes keep landing along a chain. */
const STORE_READ_ATTEMPTS = 3;

/** The most pages one chain of a store's dump may have: a longer one is a driver that does not end. */
const STORE_READ_MAX_PAGES = 100_000;

/**
 * A store's whole dump, read page by page (D-69). The pages are one read only while their `revision`
 * stays the same, so a change along the chain starts it again. A store written to on every attempt
 * refuses as a conflict rather than answer with a dump of no one moment: under steady writes a
 * multi-page read can fail this way. A page whose `next` is a cursor the chain was already asked
 * with, or a chain of more than 100 000 pages, is a driver that does not move or does not end. Such a
 * fault is the driver's, and reaches the caller as a 502 `badEnvelope`, not a 500 with no detail.
 */
export async function readStoreDump(call: ReservedStoreCall, maxBytes: number): Promise<ScopeDumpTable[]> {
  for (let attempt = 0; attempt < STORE_READ_ATTEMPTS; attempt += 1) {
    const pages: ScopeDumpTable[][] = [];
    const asked = new Set<string>();
    let cursor: string | null = null;
    let revision: string | null = null;
    let moved = false;
    do {
      const page: StoreExportPageResult = await call('substrat.export-page', { cursor, maxBytes });
      if (revision !== null && page.revision !== revision) {
        moved = true;
        break;
      }
      revision = page.revision;
      pages.push(page.tables);
      if (cursor !== null) asked.add(cursor);
      if (page.next !== null && asked.has(page.next)) {
        throw driverFault('substrat.export-page answered a cursor the chain was already asked with, so the chain does not end');
      }
      if (page.next !== null && pages.length >= STORE_READ_MAX_PAGES) {
        throw driverFault(`substrat.export-page did not end in ${STORE_READ_MAX_PAGES} pages`);
      }
      cursor = page.next;
    } while (cursor !== null);
    if (!moved) return mergeDumpPages(pages);
  }
  throw substratError('conflict', `the store was written to throughout ${STORE_READ_ATTEMPTS} reads of its dump`);
}

declare const TextEncoder: new () => { encode(input: string): Uint8Array };

const encoder = new TextEncoder();
const bytesOf = (value: unknown): number => encoder.encode(JSON.stringify(value)).length;
// The brackets around a page's tables. A table heading and a row each count their comma, so a page never serializes past maxBytes.
const PAGE_FRAME_BYTES = 2;

/**
 * `tables` cut into pages of at most `maxBytes` when serialized, except that a page always holds at
 * least one table heading and one row, so one heading or one row larger than it rides alone (D-69).
 * Every table appears, empty or not, so its schema travels, and no tables at all
 * is still one page, since an empty stage replaces the object as any other does.
 */
export function storeDumpPages(tables: readonly ScopeDumpTable[], maxBytes: number): ScopeDumpTable[][] {
  const pages: ScopeDumpTable[][] = [];
  let page: ScopeDumpTable[] = [];
  let used = PAGE_FRAME_BYTES;
  const close = () => {
    pages.push(page);
    page = [];
    used = PAGE_FRAME_BYTES;
  };
  for (const table of tables) {
    const heading = bytesOf({ ...table, rows: [] }) + 1;
    if (page.length > 0 && used + heading > maxBytes) close();
    let fragment: ScopeDumpTable = { ...table, rows: [] };
    page.push(fragment);
    used += heading;
    for (const row of table.rows) {
      const size = bytesOf(row) + 1;
      if ((page.length > 1 || fragment.rows.length > 0) && used + size > maxBytes) {
        close();
        fragment = { ...table, rows: [] };
        page.push(fragment);
        used = PAGE_FRAME_BYTES + heading;
      }
      fragment.rows.push(row);
      used += size;
    }
  }
  close();
  return pages;
}

/**
 * Replaces a store with `tables`, page by page (D-69): cut by `storeDumpPages`, then written by
 * {@link writeStoreDumpPages}.
 */
export async function writeStoreDump(
  call: ReservedStoreCall,
  tables: readonly ScopeDumpTable[],
  maxBytes: number,
): Promise<{ tables: number }> {
  return writeStoreDumpPages(call, storeDumpPages(tables, maxBytes));
}

/**
 * Replaces a store with `pages`, staged in order under one fresh id and then committed. Nothing
 * changes until the commit, and a stage that fails is discarded where the store can still answer.
 * A failed discard does not hide the failure that led to it; the driver drops an abandoned stage
 * itself. Each page goes once under a fresh id, so `staged: false` is an error, and so is a commit
 * that answers any other number of tables than the distinct tables sent.
 */
export async function writeStoreDumpPages(call: ReservedStoreCall, pages: readonly (readonly ScopeDumpTable[])[]): Promise<{ tables: number }> {
  const stageId = ulid();
  const distinct = new Set(pages.flatMap((page) => page.map((table) => table.name))).size;
  try {
    for (const [seq, page] of pages.entries()) {
      const { staged } = await call('substrat.stage-page', { stageId, seq, tables: page });
      if (!staged) throw driverFault(`substrat.stage-page held page ${seq} of a stage it was only just given`);
    }
    const committed = await call('substrat.commit-stage', { stageId });
    if (committed.tables !== distinct) {
      throw driverFault(
        `substrat.commit-stage wrote ${committed.tables} tables of the ${distinct} it was sent; the commit ran, so the store may already have been replaced`,
      );
    }
    return committed;
  } catch (error) {
    await call('substrat.discard-stage', { stageId }).catch(() => undefined);
    throw error;
  }
}

/**
 * What a restore's erasure replay did (#2207). Present only when there is something to report:
 * `storeErasuresReplayed > 0` or `storeErasureIncomplete`. Absent means no erasure had to be
 * replayed and none is missing (no store for the target scope on this host, or no tombstone
 * that applies).
 *
 * `storeErasureIncomplete` means some tombstone that applies to the restored data was not
 * re-erased here. Either a store call failed, which the same restore again converges, or
 * `storeErasureSourceUnknown`: the dump's source scope is not a scope of this tenant on this
 * host (another host's backup, another tenant's, a deleted snapshot), so its marks cannot
 * be read and running the restore again does not change that.
 */
export interface StoreErasureReplay {
  storeErasuresReplayed: number;
  storeErasureIncomplete: boolean;
  storeErasureSourceUnknown?: true;
}

/**
 * `substrat.erase` again for every subject tombstoned in the target or in the dump's source
 * (#2207). The target's marks always apply: the data now lives there. The source's apply
 * when this host knows the source; a reaped scope keeps its directory row and its marks, so
 * it is known. An unknown source never refuses the restore: it is reported. Each subject is
 * erased once, and `erase` returns how many bindings it called.
 */
export async function replayStoreErasures(input: {
  admin: Pick<HostAdmin, 'listShreddedSubjects'>;
  actor: PlatformActorId;
  tenantId: TenantId;
  target: ScopeId;
  source: ScopeId;
  erase: (subjectId: string) => Promise<number>;
}): Promise<StoreErasureReplay | undefined> {
  const { admin, actor, tenantId } = input;
  const subjects = new Set<string>();
  const collect = async (scope: ScopeId): Promise<void> => {
    let cursor: string | undefined;
    for (;;) {
      const page = await admin.listShreddedSubjects(actor, tenantId, scope, cursor);
      for (const subject of page.subjects) subjects.add(subject);
      if (!page.nextCursor) return;
      cursor = page.nextCursor;
    }
  };
  await collect(input.target);
  let sourceUnknown = false;
  if (input.source !== input.target) {
    try {
      await collect(input.source);
    } catch (e) {
      if (errorCodeOf(e) !== 'not_found') throw e;
      sourceUnknown = true;
    }
  }
  let replayed = 0;
  let failed = false;
  for (const subject of subjects) {
    try {
      replayed += await input.erase(subject);
    } catch {
      failed = true;
    }
  }
  if (replayed === 0 && !failed && !sourceUnknown) return undefined;
  return {
    storeErasuresReplayed: replayed,
    storeErasureIncomplete: failed || sourceUnknown,
    ...(sourceUnknown ? { storeErasureSourceUnknown: true as const } : {}),
  };
}
