import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { manualClock, ulid, type ManualClock } from '@substrat-run/kernel';
import {
  platformActorId,
  RESERVED_STORE_OPERATIONS,
  STORE_SETTINGS_OPERATIONS,
  STORE_SETTINGS_COLUMNS,
  STORE_SETTINGS_MAX_NAMESPACES,
  STORE_SETTINGS_REFUSAL,
  STORE_SETTINGS_TABLE,
  StoreError,
  settingsRevision,
  mergeDumpPages,
  STORE_DRIVER_PLATFORM_REPOSITORY,
  STORE_CANARY_FIXTURE_MAX_ROWS,
  STORE_RELEASE_MAX_BYTES,
  STORE_RELEASE_MAX_FILES,
  STORE_RELEASE_MAX_MODULES,
  storeDriverReleaseDigest,
  type PlatformActorId,
  type ReservedStoreOperation,
  type StoreDriverRegistration,
} from '@substrat-run/contracts';
import {
  canaryStoreRelease,
  approveStoredDriverRelease,
  decodeStoreDriverRelease,
  createControlPlaneApi,
  createScopeStoreEnsurer,
  createStoreCanaryEnsurer,
  findStoreDriverDeployAttestation,
  storeDriverRegistrationDigest,
  STORE_RELEASE_VAR,
  storedReleaseLoader,
  DEV_ACTOR_HEADER,
  ROLLOUT_WALKS_PER_REQUEST,
  ROLLOUT_HOLD_TTL_MS,
  readStoreDriverApprovals,
  runStoreDriverRollout,
  runStoreDriverRevoke,
  UNSAFE_devPlatformActorAuth,
  type CanaryCall,
} from '../src/index.js';
import { STORE_REQUEST_BUDGET } from '../src/store-move.js';
import { loweredFactOf } from '../src/store-script.js';

const storedBytes = (objects: Map<string, Uint8Array>) => ({
  get: async (key: string) => objects.get(key),
  put: async (key: string, value: Uint8Array) => { objects.set(key, value); },
  head: async (key: string) => {
    const value = objects.get(key);
    return value ? { size: value.byteLength } : undefined;
  },
  open: async (key: string) => {
    const value = objects.get(key);
    return value ? { size: value.byteLength, body: new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(value); controller.close(); },
    }) } : undefined;
  },
});

/**
 * A store driver's release flow (D-63, #2300): the canary on the platform's own object, the rollout
 * across every vertical that declared the driver, where a failure returns to, and the routes that
 * admit a person and refuse the service token. The scripts are a fake fleet that records which
 * release each one runs; the directory is the real pure host.
 */

/**
 * A refusal as a plain `{ status, message }`, matched with `expect.stringMatching`. A bare RegExp as a
 * `toMatchObject` value asserts nothing: subset equality reads it as an object with no keys, so
 * `{ message: /x/ }` matches any message. A promise that resolves fails here.
 */
async function refusal(p: Promise<unknown>): Promise<{ status?: number; message: string }> {
  return p.then(
    () => {
      throw new Error('expected a refusal, and the call resolved');
    },
    (e: Error & { status?: number }) => ({ status: e.status, message: e.message }),
  );
}

const sha = (c: string) => c.repeat(64);
const COMMIT = 'c'.repeat(40);

/** The registry these tests hand the control plane: an id and a basis, nothing about a release (D-65). */
const GRAPH: StoreDriverRegistration = { driver: 'graph', isolationBasis: { kind: 'writtenInRepo' }, dumpPageMaxBytes: 900_000 };
/**
 * A person's attestation, under `registration`, that the deploy registering it has finished: the
 * audit row `store-driver rebuild --deploy-finished` writes, which every control plane's first
 * rollout of a driver waits for (approval RFC §5 step 5). A suite whose subject is not the gate
 * writes one in its setup.
 */
const attestDeploy = async (admin: SqliteScopeHost['admin'], actor: PlatformActorId, registration: StoreDriverRegistration = GRAPH) =>
  admin.recordStoreDriverRebuildRun(actor, {
    driver: registration.driver, outcome: 'done', walked: [], uploaded: [], deployFinished: true, registrationDigest: await storeDriverRegistrationDigest(registration),
  });

/** A person's review of a stored release, with the facts it fixes. The repository is the platform's. */
const reviewed = (schema: number) => ({
  reason: 'Reviewed the release bundle and migration',
  sourceReferences: [{ repository: STORE_DRIVER_PLATFORM_REPOSITORY, commit: COMMIT }],
  isolationReview: {
    separateScriptPerTenant: { met: false, evidence: 'One script per vertical today' },
    noOutboundAccess: { met: false, evidence: 'Network access is not isolated yet' },
    envelopeVerifiedOutsideDriver: { met: true, evidence: 'Verifier is outside the bundle' },
    envelopeChecked: { checked: true, evidence: 'Read the envelope path' },
    reservedOperationsChecked: { checked: true, evidence: 'Read every reserved operation' },
    noModuleStateChecked: { checked: true, evidence: 'Read the modules' },
  },
  schema,
  className: 'Store',
  operations: [],
});

/** A release's canary fixture (#2814): one table, one row, keys in the dump schema's order. */
const FIXTURE = { tables: [{ name: 'nodes', ddl: 'CREATE TABLE nodes (id INTEGER)', columns: ['id'], rows: [[1]] }] };
const FIXTURE_BYTES = new TextEncoder().encode(JSON.stringify(FIXTURE));
/** A canary ensurer that puts nothing anywhere and hands back the fixture. */
const canaryAt = (scriptName: string) => async () => ({ scriptName, fixture: FIXTURE_BYTES });

/**
 * An object store the canary can drive (D-69): tables kept per object name, served one table a
 * page, with a stage held aside until it commits, serving the `catalog`.
 */
function canaryStore(
  fail: Partial<Record<ReservedStoreOperation, (answer: unknown) => unknown>> = {},
  catalog: string[] = [],
  /** What a commit keeps of its stage's pages: all of them, unless a broken driver says otherwise. */
  keep: (pages: unknown[][]) => unknown[][] = (pages) => pages,
) {
  type Table = { name: string; rows: unknown[] };
  const calls: { scriptName: string; objectName: string; operation: ReservedStoreOperation; input?: unknown }[] = [];
  const tables = new Map<string, Table[]>();
  const stages = new Map<string, { stageId: string; pages: Table[][] }>();
  const call: CanaryCall = async (target, operation, input) => {
    calls.push({ ...target, operation, input });
    const held = tables.get(target.objectName) ?? [{ ...FIXTURE.tables[0]!, rows: [] }];
    let answer: unknown;
    switch (operation) {
      case 'substrat.size':
        answer = { bytes: 0 };
        break;
      case 'substrat.export-page': {
        const at = Number((input as { cursor: string | null }).cursor ?? 0);
        answer = { tables: [held[at]], next: at + 1 < held.length ? String(at + 1) : null, revision: 'r' };
        break;
      }
      case 'substrat.stage-page': {
        const { stageId, seq, tables: page } = input as { stageId: string; seq: number; tables: Table[] };
        if (seq === 0 && stages.get(target.objectName)?.stageId !== stageId) stages.set(target.objectName, { stageId, pages: [] });
        const stage = stages.get(target.objectName)!;
        answer = { staged: seq === stage.pages.length };
        if (seq === stage.pages.length) stage.pages.push(page);
        break;
      }
      case 'substrat.commit-stage': {
        const stage = stages.get(target.objectName)!;
        const merged = mergeDumpPages(keep(stage.pages) as never) as Table[];
        tables.set(target.objectName, merged);
        stages.delete(target.objectName);
        answer = { tables: merged.length };
        break;
      }
      case 'substrat.discard-stage':
        answer = { discarded: stages.get(target.objectName)?.stageId === (input as { stageId: string }).stageId };
        stages.delete(target.objectName);
        break;
      case 'substrat.selfcheck':
        answer = { operations: catalog };
        break;
      case 'substrat.erase':
        answer = { erased: 0 };
        break;
      case 'substrat.wipe':
        tables.delete(target.objectName);
        answer = {};
        break;
    }
    const override = fail[operation];
    return override ? override(answer) : answer;
  };
  return { call, calls, tables };
}

const emptyPage = { tables: [{ name: 'nodes', rows: [] }], next: null, revision: 'r' };
const rowsPage = { tables: [{ ...FIXTURE.tables[0]!, rows: [[2]] }], next: null, revision: 'r' };

describe('the canary runs every reserved operation on a fresh platform object (D-63, D-69)', () => {
  const canary = (call: CanaryCall, over: Partial<Parameters<typeof canaryStoreRelease>[0]> = {}) =>
    canaryStoreRelease({ call, scriptName: 's', fixture: FIXTURE_BYTES, operations: ['read', 'increment'], ...over });

  it('calls every one, in order, at the canary script, on an object no tenant route names', async () => {
    const store = canaryStore({}, ['increment', 'read']);
    await canary(store.call, { scriptName: 'substrat-store-graph--canary' });
    expect(store.calls.map((c) => c.operation)).toEqual([
      'substrat.size',
      'substrat.export-page',
      'substrat.stage-page',
      'substrat.stage-page',
      'substrat.stage-page',
      'substrat.commit-stage',
      'substrat.export-page',
      'substrat.stage-page',
      'substrat.stage-page',
      'substrat.discard-stage',
      'substrat.selfcheck',
      'substrat.erase',
      'substrat.wipe',
      'substrat.export-page',
    ]);
    // Every reserved operation, the list D-63 names and D-69 amends, is called, but the two settings
    // operations: a release whose approval records no settings fact is sent neither (D-100).
    const settings: readonly string[] = STORE_SETTINGS_OPERATIONS;
    expect(new Set(store.calls.map((c) => c.operation))).toEqual(new Set(RESERVED_STORE_OPERATIONS.filter((operation) => !settings.includes(operation))));
    const [name] = new Set(store.calls.map((c) => c.objectName));
    expect(store.calls.every((c) => c.scriptName === 'substrat-store-graph--canary')).toBe(true);
    const [tenant, vertical, scope, binding] = name!.split('/');
    expect(vertical).toBe('-canary');
    expect(binding).toBe('CANARY');
    expect(tenant).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(scope).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    // Two fresh ids, unrelated: their random halves share no long prefix, as a monotonic mint's
    // second id in the same millisecond would (the first plus one).
    const common = [...tenant!.slice(10)].findIndex((ch, i) => ch !== scope![10 + i]);
    expect(common).toBeLessThan(12);
    // A fresh object every canary.
    const again = canaryStore({}, ['increment', 'read']);
    await canary(again.call, { scriptName: 'substrat-store-graph--canary' });
    expect(again.calls[0]!.objectName).not.toBe(name);
  });

  it('asks for the smallest page, loads the fixture as one stage of several pages, and discards a second stage by id', async () => {
    const store = canaryStore({}, ['increment', 'read']);
    await canary(store.call);
    const exports = store.calls.filter((c) => c.operation === 'substrat.export-page');
    expect(exports.map((c) => c.input)).toEqual([
      { cursor: null, maxBytes: 1 },
      { cursor: null, maxBytes: 1 },
      { cursor: null, maxBytes: 1 },
    ]);
    const stages = store.calls.filter((c) => c.operation === 'substrat.stage-page').map((c) => c.input as { stageId: string; seq: number; tables: unknown });
    // A one-row fixture still stages as three pages: its headings, its row, its headings again.
    // Then a second stage whose first page is sent again.
    const headings = [{ ...FIXTURE.tables[0]!, rows: [] }];
    expect(stages.map((s) => [s.seq, s.tables])).toEqual([
      [0, headings],
      [1, FIXTURE.tables],
      [2, headings],
      [0, FIXTURE.tables],
      [0, FIXTURE.tables],
    ]);
    expect(new Set(stages.slice(0, 3).map((s) => s.stageId)).size).toBe(1);
    expect(stages[3]!.stageId).toBe(stages[4]!.stageId);
    expect(stages[3]!.stageId).not.toBe(stages[0]!.stageId);
    expect(store.calls.find((c) => c.operation === 'substrat.commit-stage')!.input).toEqual({ stageId: stages[0]!.stageId });
    expect(store.calls.find((c) => c.operation === 'substrat.discard-stage')!.input).toEqual({ stageId: stages[3]!.stageId });
  });

  it('compares dumps as they merge, so a driver that cuts its pages differently is not refused', async () => {
    // Every table is served as an empty fragment of itself and then the table: another cut, the same dump.
    const cutDifferently = canaryStore(
      {
        'substrat.export-page': (answer) => {
          const page = answer as { tables: { name: string; rows: unknown[] }[]; next: string | null; revision: string };
          return { ...page, tables: page.tables.flatMap((table) => [{ ...table, rows: [] }, table]) };
        },
      },
      ['increment', 'read'],
    );
    await canary(cutDifferently.call);
  });

  it('refuses a chain whose next is a cursor it was already asked with', async () => {
    const repeating = canaryStore({ 'substrat.export-page': (answer) => ({ ...(answer as object), next: 'again' }) }, ['increment', 'read']);
    expect(await refusal(canary(repeating.call))).toMatchObject({ status: 502, message: expect.stringMatching(/already asked with/) });
    // The second page asked 'again' and answered it; the chain is not read on.
    expect(repeating.calls.filter((c) => c.operation === 'substrat.export-page')).toHaveLength(2);
  });

  it('refuses a commit that kept only the first page, or the last, or counted its fragments, with a one-row fixture', async () => {
    const cases: [ReturnType<typeof canaryStore>, RegExp][] = [
      [canaryStore({}, ['increment', 'read'], (pages) => pages.slice(0, 1)), /did not export the fixture it imported/],
      [canaryStore({}, ['increment', 'read'], (pages) => pages.slice(-1)), /did not export the fixture it imported/],
      [canaryStore({ 'substrat.commit-stage': (answer) => ({ tables: (answer as { tables: number }).tables * 3 }) }, ['increment', 'read']), /wrote 3 tables of the 1/],
    ];
    for (const [store, pattern] of cases) {
      expect(await refusal(canary(store.call)), String(pattern)).toMatchObject({ status: 502, message: expect.stringMatching(pattern) });
    }
  });

  it('reads a chain of several pages whole', async () => {
    const store = canaryStore({}, ['increment', 'read']);
    const first = store.call;
    // An object that starts out holding two empty tables: its first chain is two pages.
    const call: CanaryCall = async (target, operation, input) => {
      if (!store.calls.length) store.tables.set(target.objectName, [{ name: 'nodes', rows: [] }, { name: 'edges', rows: [] }]);
      return first(target, operation, input);
    };
    await canary(call);
    const cursors = store.calls.filter((c) => c.operation === 'substrat.export-page').map((c) => (c.input as { cursor: string | null }).cursor);
    expect(cursors).toEqual([null, '1', null, null]);
  });

  it('refuses at the first operation that fails or answers what it should not', async () => {
    const boom = () => {
      throw new Error('boom');
    };
    const cases: [Partial<Record<ReservedStoreOperation, (answer: unknown) => unknown>>, RegExp][] = [
      [{ 'substrat.size': boom }, /size failed/],
      [{ 'substrat.export-page': () => rowsPage }, /exported rows/],
      [{ 'substrat.export-page': boom }, /export-page failed/],
      [{ 'substrat.stage-page': () => ({ staged: false }) }, /loading the fixture .* failed .*stage it was only just given/],
      [{ 'substrat.commit-stage': () => ({ tables: 7 }) }, /wrote 7 tables of the 1/],
      [{ 'substrat.discard-stage': () => ({ discarded: false }) }, /did not discard a stage it held/],
      // The runtime does not build over the fixture's data.
      [{ 'substrat.selfcheck': boom }, /selfcheck failed/],
      // A store's refusal reaches the canary as the call's ControlPlaneError at the store's status;
      // it is still the release failing its canary (502), never a conflict or a validation error.
      [{ 'substrat.selfcheck': () => { throw new ControlPlaneError(409, '409 stage_refused by store'); } }, /selfcheck failed/],
      [{ 'substrat.selfcheck': () => { throw new ControlPlaneError(422, '422 validation_failed by store'); } }, /selfcheck failed/],
      [{ 'substrat.erase': () => ({ erased: 2 }) }, /erased rows/],
      [{ 'substrat.erase': boom }, /erase failed/],
      [{ 'substrat.wipe': boom }, /wipe failed/],
    ];
    for (const [fail, pattern] of cases) {
      const store = canaryStore(fail, ['increment', 'read']);
      expect(await refusal(canary(store.call)), String(pattern)).toMatchObject({ status: 502, message: expect.stringMatching(pattern) });
    }
    // A served catalog other than the approved one, either way round.
    for (const served of [['read'], ['increment', 'read', 'drop']]) {
      expect(await refusal(canary(canaryStore({}, served).call))).toMatchObject({
        status: 502,
        message: expect.stringMatching(/selfcheck serves .*, and the approval records \[increment, read\]/),
      });
    }
    // #3175: the foundation the code reports is the approved one, or neither states one.
    const reports = (foundation: number) => ({ 'substrat.selfcheck': (a: unknown) => ({ ...(a as object), foundation }) });
    for (const [fail, approved, pattern] of [
      [reports(3), null, /reports foundation 3, and the approval records none/],
      [{}, 3, /reports foundation none, and the approval records 3/],
      [reports(2), 3, /reports foundation 2, and the approval records 3/],
    ] as const) {
      expect(await refusal(canary(canaryStore(fail, ['increment', 'read']).call, { foundation: approved }))).toMatchObject({
        status: 502,
        message: expect.stringMatching(pattern),
      });
    }
    await canary(canaryStore(reports(3), ['increment', 'read']).call, { foundation: 3 });
    // A page sent again that is staged a second time: the resend must answer it already held.
    let stagings = 0;
    const twice = canaryStore({ 'substrat.stage-page': (a) => (++stagings === 5 ? { staged: true } : a) }, ['increment', 'read']);
    expect(await refusal(canary(twice.call))).toMatchObject({ message: expect.stringMatching(/staged a page it already held/) });
    // A commit the object does not keep, or keeps changed: the chain after it differs.
    let exports = 0;
    const forgetful = canaryStore({ 'substrat.export-page': (a) => (++exports === 2 ? rowsPage : a) }, ['increment', 'read']);
    expect(await refusal(canary(forgetful.call))).toMatchObject({ message: expect.stringMatching(/did not export the fixture it imported/) });
    // A wipe that leaves rows behind: the chain after it says so.
    let seen = 0;
    const sticky = canaryStore({ 'substrat.export-page': (x) => (++seen === 3 ? rowsPage : x) }, ['increment', 'read']);
    expect(await refusal(canary(sticky.call))).toMatchObject({ message: expect.stringMatching(/still holds rows after its wipe/) });
  });

  it('reads an absent objects list and an empty one as the same table', async () => {
    // The fixture omits `objects` (#2820); this driver writes `objects: []` on every page.
    const store = canaryStore(
      {
        'substrat.export-page': (a) => {
          const page = a as { tables: object[] };
          return { ...page, tables: page.tables.map((t) => ({ ...t, objects: [] })) };
        },
      },
      ['increment', 'read'],
    );
    await canary(store.call);
  });

  it('refuses a release with no fixture, or one that is not a dump holding rows, before calling anything', async () => {
    const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    const cases: [Uint8Array | undefined, RegExp][] = [
      [undefined, /ships no canary fixture/],
      [new Uint8Array([0xff]), /is not a store dump/],
      [encode({ tables: [{ name: 'nodes' }] }), /is not a store dump/],
      [encode({ tables: [{ ...FIXTURE.tables[0]!, rows: [] }] }), /holds no rows/],
      [encode({ tables: [{ ...FIXTURE.tables[0]!, rows: Array.from({ length: STORE_CANARY_FIXTURE_MAX_ROWS + 1 }, (_, i) => [i]) }] }), new RegExp(`holds more than ${STORE_CANARY_FIXTURE_MAX_ROWS} rows`)],
    ];
    for (const [fixture, pattern] of cases) {
      const store = canaryStore();
      expect(await refusal(canary(store.call, { fixture })), String(pattern)).toMatchObject({ status: 422, message: expect.stringMatching(pattern) });
      expect(store.calls).toEqual([]);
    }
  });

  it('loads a fixture of exactly STORE_CANARY_FIXTURE_MAX_ROWS rows, one request\'s store move (#2854)', async () => {
    // A row a page each way: the fixture at the cap is a store move of that many pages, the most
    // one request moves of any store (D-69). A graph repository is 241 rows after its first write.
    expect(STORE_CANARY_FIXTURE_MAX_ROWS).toBeGreaterThanOrEqual(241);
    expect(STORE_CANARY_FIXTURE_MAX_ROWS).toBeLessThanOrEqual(STORE_REQUEST_BUDGET.pages);
    const rows = Array.from({ length: STORE_CANARY_FIXTURE_MAX_ROWS }, (_, i) => [i]);
    const store = canaryStore({}, ['increment', 'read']);
    await canary(store.call, { fixture: new TextEncoder().encode(JSON.stringify({ tables: [{ ...FIXTURE.tables[0]!, rows }] })) });
    // Its headings, every row, its headings again; then the second stage's page sent twice.
    expect(store.calls.filter((c) => c.operation === 'substrat.stage-page')).toHaveLength(STORE_CANARY_FIXTURE_MAX_ROWS + 4);
  });

  it('refuses a chain that does not end, rather than read it for ever', async () => {
    let asked = 0;
    const endless = canaryStore({ 'substrat.export-page': () => ({ ...emptyPage, next: String(++asked) }) }, ['increment', 'read']);
    expect(await refusal(canary(endless.call))).toMatchObject({ status: 502, message: expect.stringMatching(/did not end in 1000 pages/) });
    expect(asked).toBe(1000);
  });
});

/** The reserved table a release with a settings fact carries in every chain (D-100), empty. */
const SETTINGS_HEADING = {
  name: STORE_SETTINGS_TABLE,
  ddl: `CREATE TABLE ${STORE_SETTINGS_TABLE} (namespace TEXT PRIMARY KEY, document TEXT NOT NULL)`,
  columns: [...STORE_SETTINGS_COLUMNS],
  rows: [] as unknown[][],
};
/** The release's own canary document for each namespace its approval records. */
const DOCUMENTS: Record<string, string> = { cap: '{ "ok": true, "rows": 10 }', index: '{ "ok": true, "start": "é" }' };
const encodeFixture = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const SETTINGS_FIXTURE_BYTES = encodeFixture({ ...FIXTURE, settings: DOCUMENTS });

/** What a driver answers for a namespace it does not take, as the platform's caller hands it on: the store's error as the cause. */
const settingsUnknown = () =>
  new ControlPlaneError(404, 'scope store answered 404 (settings_unknown)', undefined, { cause: new StoreError({ ...STORE_SETTINGS_REFUSAL.unknown }) });

/**
 * A driver that takes the namespaces `taken` (D-100) over `canaryStore`: every chain carries
 * `_substrat_settings`, a commit keeps the table with the stage's rows, a wipe empties it, and the two
 * settings operations read and write its rows. `fail` rewrites an answer, or throws, by operation.
 * `commit` breaks the commit: it leaves the documents as they were (`ignores-settings`), keeps them
 * when the stage holds none (`keeps-absent`), or drops them whatever the stage holds (`drops-settings`).
 */
function settingsCanaryStore(
  taken: readonly string[],
  fail: Partial<Record<ReservedStoreOperation, (answer: unknown, input: unknown) => unknown>> = {},
  commit?: 'ignores-settings' | 'keeps-absent' | 'drops-settings',
) {
  const inner = canaryStore({}, ['increment', 'read']);
  type Table = { name: string; rows: unknown[][] };
  const held = (objectName: string): Table[] => {
    const tables = (inner.tables.get(objectName) ?? [{ ...FIXTURE.tables[0]!, rows: [] }]) as Table[];
    if (!tables.some((t) => t.name === STORE_SETTINGS_TABLE)) tables.push({ ...SETTINGS_HEADING, rows: [] });
    inner.tables.set(objectName, tables);
    return tables;
  };
  const documents = (objectName: string) => held(objectName).find((t) => t.name === STORE_SETTINGS_TABLE)!.rows as [string, string][];
  const call: CanaryCall = async (target, operation, input) => {
    held(target.objectName);
    let answer: unknown;
    if (operation === 'substrat.read-settings' || operation === 'substrat.write-settings') {
      inner.calls.push({ ...target, operation, input });
      const { namespace, document } = input as { namespace: string; document?: string | null };
      if (!taken.includes(namespace)) answer = settingsUnknown();
      else if (operation === 'substrat.read-settings') {
        const stored = documents(target.objectName).find(([name]) => name === namespace)?.[1] ?? null;
        answer = { document: stored, revision: stored === null ? null : await settingsRevision(stored) };
      } else {
        const rows = documents(target.objectName);
        rows.splice(0, rows.length, ...rows.filter(([name]) => name !== namespace), [namespace, document!]);
        answer = { revision: await settingsRevision(document!), changed: true };
      }
    } else {
      const before = [...documents(target.objectName)];
      answer = await inner.call(target, operation, input);
      if (operation === 'substrat.selfcheck') answer = { ...(answer as object), settings: [...taken] };
      // A commit replaces the documents with the stage's, and the table stays in every chain.
      held(target.objectName);
      if (operation === 'substrat.commit-stage' && commit) {
        const rows = documents(target.objectName);
        if (commit === 'drops-settings') rows.length = 0;
        else if (commit === 'ignores-settings' || rows.length === 0) rows.splice(0, rows.length, ...before);
      }
    }
    const override = fail[operation];
    const given = override ? override(answer, input) : answer;
    if (given instanceof Error) throw given;
    return given;
  };
  return { call, calls: inner.calls, tables: inner.tables };
}

describe('the canary holds a release with a settings fact to both settings operations and the reserved table (D-100)', () => {
  const canary = (call: CanaryCall, over: Partial<Parameters<typeof canaryStoreRelease>[0]> = {}) =>
    canaryStoreRelease({ call, scriptName: 's', fixture: SETTINGS_FIXTURE_BYTES, operations: ['read', 'increment'], settings: ['index', 'cap'], ...over });
  const fails = async (store: { call: CanaryCall }, pattern: RegExp, over: Partial<Parameters<typeof canaryStoreRelease>[0]> = {}) =>
    expect(await refusal(canary(store.call, over)), String(pattern)).toMatchObject({ status: 502, message: expect.stringMatching(pattern) });

  it('calls every reserved operation, the two settings operations in their places, and ends with no document', async () => {
    const store = settingsCanaryStore(['cap', 'index']);
    await canary(store.call);
    const seen = store.calls.map((c) => {
      const { namespace, document } = (c.input ?? {}) as { namespace?: string; document?: string };
      return namespace ? `${c.operation} ${namespace}${document === undefined ? '' : ' written'}` : c.operation;
    });
    expect(seen).toEqual([
      'substrat.size',
      'substrat.export-page',
      'substrat.export-page',
      // The fresh object holds no document, and a namespace no release takes is refused.
      'substrat.read-settings cap',
      'substrat.read-settings index',
      'substrat.read-settings substrat-canary-none',
      // On the object holding only them: the release's own documents, written and read back, then its export.
      'substrat.write-settings cap written',
      'substrat.write-settings index written',
      'substrat.read-settings cap',
      'substrat.read-settings index',
      'substrat.export-page',
      'substrat.export-page',
      // A stage without them leaves none.
      'substrat.stage-page',
      'substrat.stage-page',
      'substrat.commit-stage',
      'substrat.read-settings cap',
      'substrat.read-settings index',
      // The export, staged and committed, brings them back.
      'substrat.stage-page',
      'substrat.stage-page',
      'substrat.stage-page',
      'substrat.commit-stage',
      'substrat.read-settings cap',
      'substrat.read-settings index',
      // The wipe removes them.
      'substrat.wipe',
      'substrat.read-settings cap',
      'substrat.read-settings index',
      'substrat.stage-page',
      'substrat.stage-page',
      'substrat.stage-page',
      'substrat.commit-stage',
      'substrat.export-page',
      'substrat.export-page',
      'substrat.stage-page',
      'substrat.stage-page',
      'substrat.discard-stage',
      'substrat.selfcheck',
      'substrat.erase',
      'substrat.wipe',
      'substrat.export-page',
      'substrat.export-page',
    ]);
    // Every reserved operation, the two settings operations included, for a release that records a settings fact.
    expect(new Set(store.calls.map((c) => c.operation))).toEqual(new Set(RESERVED_STORE_OPERATIONS));
    // The release's own documents, byte for byte, as first writes.
    expect(store.calls.filter((c) => c.operation === 'substrat.write-settings').map((c) => c.input)).toEqual([
      { namespace: 'cap', document: DOCUMENTS.cap, ifRevision: null },
      { namespace: 'index', document: DOCUMENTS.index, ifRevision: null },
    ]);
    // The first stage holds the table with no rows; the second, its export, the two documents and nothing else.
    const commits = store.calls.flatMap((c, i) => (c.operation === 'substrat.commit-stage' ? [i] : []));
    const stagedBefore = (from: number, to: number) => store.calls.slice(from, to)
      .filter((c) => c.operation === 'substrat.stage-page')
      .flatMap((c) => (c.input as { tables: { name: string; rows: unknown[] }[] }).tables);
    const without = stagedBefore(0, commits[0]!);
    expect(without.some((t) => t.name === STORE_SETTINGS_TABLE)).toBe(true);
    expect(without.flatMap((t) => t.rows)).toEqual([]);
    const reloaded = stagedBefore(commits[0]! + 1, commits[1]!);
    expect(reloaded.filter((t) => t.name === STORE_SETTINGS_TABLE).flatMap((t) => t.rows)).toEqual([['cap', DOCUMENTS.cap], ['index', DOCUMENTS.index]]);
    expect(reloaded.filter((t) => t.name !== STORE_SETTINGS_TABLE).flatMap((t) => t.rows)).toEqual([]);
  });

  it('refuses a commit that ignores the settings table, keeps documents its stage does not hold, or drops those it does', async () => {
    const afterEmpty = /answered a document for 'cap' after a commit of a stage that held no _substrat_settings rows/;
    await fails(settingsCanaryStore(['cap', 'index'], {}, 'ignores-settings'), afterEmpty);
    await fails(settingsCanaryStore(['cap', 'index'], {}, 'keeps-absent'), afterEmpty);
    await fails(settingsCanaryStore(['cap', 'index'], {}, 'drops-settings'), /did not answer the document written for 'cap' byte for byte after its own export was committed/);
  });

  it('with an empty settings fact, asks the unknown namespace and holds the table, and writes nothing', async () => {
    const store = settingsCanaryStore([]);
    await canary(store.call, { settings: [], fixture: FIXTURE_BYTES });
    const settings = store.calls.filter((c) => c.operation === 'substrat.read-settings' || c.operation === 'substrat.write-settings');
    expect(settings.map((c) => [c.operation, c.input])).toEqual([['substrat.read-settings', { namespace: 'substrat-canary-none' }]]);
  });

  it('asks for the unknown namespace under a label the approval does not record', async () => {
    const store = settingsCanaryStore(['substrat-canary-none']);
    await canary(store.call, {
      settings: ['substrat-canary-none'],
      fixture: encodeFixture({ ...FIXTURE, settings: { 'substrat-canary-none': '{ "ok": true }' } }),
    });
    expect(store.calls.filter((c) => c.operation === 'substrat.read-settings').map((c) => (c.input as { namespace: string }).namespace)).toContain('substrat-canary-none-1');
  });

  it('refuses a selfcheck that takes another set of namespaces, or names none', async () => {
    for (const [settings, pattern] of [
      [['index'], /takes settings \[index\], and the approval records \[cap, index\]/],
      [['cap', 'index', 'other'], /takes settings \[cap, index, other\], and the approval records \[cap, index\]/],
      [undefined, /takes settings none, and the approval records \[cap, index\]/],
    ] as const) {
      await fails(settingsCanaryStore(['cap', 'index'], { 'substrat.selfcheck': (a) => ({ ...(a as object), settings }) }), pattern);
    }
  });

  it('refuses a chain without the reserved table, with other columns, or with another reserved table, in any chain', async () => {
    const page = (rewrite: (tables: { name: string; columns?: string[] }[]) => unknown[]) => (a: unknown) => {
      const answer = a as { tables: { name: string; columns?: string[] }[] };
      return { ...answer, tables: rewrite(answer.tables) };
    };
    const cases: [ReturnType<typeof page>, RegExp][] = [
      [page((tables) => tables.filter((t) => t.name !== STORE_SETTINGS_TABLE)), /holds no _substrat_settings table/],
      [page((tables) => tables.map((t) => (t.name === STORE_SETTINGS_TABLE ? { ...t, columns: ['namespace', 'body'] } : t))), /columns \[namespace, body\], not \[namespace, document\]/],
      [page((tables) => [...tables, { name: '_substrat_other', ddl: 'x', columns: ['id'], rows: [] }]), /reserved table _substrat_other/],
    ];
    for (const [rewrite, pattern] of cases) {
      // On the first chain, and only on the last one: every chain is held.
      await fails(settingsCanaryStore(['cap', 'index'], { 'substrat.export-page': rewrite }), pattern);
      let pages = 0;
      await fails(settingsCanaryStore(['cap', 'index'], { 'substrat.export-page': (a) => (++pages >= 7 ? rewrite(a) : a) }), pattern);
    }
  });

  it('refuses a fresh object that holds a document, and a namespace no release takes answered or refused otherwise', async () => {
    const reads = (rewrite: (answer: unknown, input: unknown) => unknown) => ({ 'substrat.read-settings': rewrite });
    await fails(settingsCanaryStore(['cap', 'index'], reads((a, i) => ((i as { namespace: string }).namespace === 'cap' ? { document: '{}', revision: sha('d') } : a))), /answered a document for 'cap' on a fresh object/);
    await fails(settingsCanaryStore(['cap', 'index'], reads((a, i) => ((i as { namespace: string }).namespace === 'substrat-canary-none' ? { document: null, revision: null } : a))), /answered 'substrat-canary-none', a namespace no release takes, rather than settings_unknown/);
    await fails(settingsCanaryStore(['cap', 'index'], reads((a, i) => ((i as { namespace: string }).namespace === 'substrat-canary-none' ? new ControlPlaneError(503, 'unavailable') : a))), /read-settings failed \(unavailable\)/);
    // A 404 that is not the store's settings_unknown is a failure too.
    await fails(settingsCanaryStore(['cap', 'index'], reads((a, i) => ((i as { namespace: string }).namespace === 'substrat-canary-none' ? new ControlPlaneError(404, 'not found') : a))), /read-settings failed/);
  });

  it('refuses a write it does not store, a read-back of other bytes, documents its own export does not carry or its commit does not keep, and a wipe that keeps them', async () => {
    await fails(settingsCanaryStore(['cap', 'index'], { 'substrat.write-settings': (a) => ({ ...(a as object), changed: false }) }), /did not store the document written for 'cap'/);
    let reads = 0;
    const readAt = (n: number, rewrite: (a: unknown) => unknown) => ({ 'substrat.read-settings': (a: unknown) => (++reads === n ? rewrite(a) : a) });
    // Reads 1 to 3 are the fresh object's and the unknown namespace's; then cap's after its write (4), after
    // the stage without documents was committed (6), after its own export was committed (8), after the wipe (10).
    await fails(settingsCanaryStore(['cap', 'index'], readAt(4, () => ({ document: '{"ok":true,"rows":10}', revision: sha('e') }))), /did not answer the document written for 'cap' byte for byte after it was written/);
    reads = 0;
    await fails(settingsCanaryStore(['cap', 'index'], readAt(6, () => ({ document: DOCUMENTS.cap, revision: sha('f') }))), /answered a document for 'cap' after a commit of a stage that held no _substrat_settings rows/);
    reads = 0;
    await fails(settingsCanaryStore(['cap', 'index'], readAt(8, () => ({ document: null, revision: null }))), /did not answer the document written for 'cap' byte for byte after its own export was committed/);
    reads = 0;
    await fails(settingsCanaryStore(['cap', 'index'], readAt(10, () => ({ document: DOCUMENTS.cap, revision: sha('f') }))), /answered a document for 'cap' after its wipe/);
    // Pages 3 and 4 are the export of the object holding only the documents; 5 and 6 the fixture's round trip.
    const atPages = (from: number, to: number, rewrite: (t: { name: string; rows: unknown[] }) => object) => {
      let pages = 0;
      return (a: unknown) => {
        const page = a as { tables: { name: string; rows: unknown[] }[] };
        return ++pages >= from && pages <= to ? { ...page, tables: page.tables.map((t) => (t.name === STORE_SETTINGS_TABLE ? rewrite(t) : t)) } : page;
      };
    };
    await fails(settingsCanaryStore(['cap', 'index'], { 'substrat.export-page': atPages(3, 4, (t) => ({ ...t, rows: [] })) }), /exported _substrat_settings rows other than the documents written/);
    await fails(
      settingsCanaryStore(['cap', 'index'], { 'substrat.export-page': atPages(3, 4, (t) => ({ ...t, rows: [...t.rows, ['other', '{}']] })) }),
      /exported _substrat_settings rows other than the documents written/,
    );
    // Rows of another table on the object that holds only the documents.
    let pages = 0;
    const plantNode = (a: unknown) => {
      const page = a as { tables: { name: string; rows: unknown[] }[] };
      return ++pages >= 3 && pages <= 4 ? { ...page, tables: page.tables.map((t) => (t.name === 'nodes' ? { ...t, rows: [[9]] } : t)) } : page;
    };
    await fails(settingsCanaryStore(['cap', 'index'], { 'substrat.export-page': plantNode }), /exported rows other than settings documents from an object holding only those/);
    // A fixture round trip that brings settings rows the stage never held.
    await fails(settingsCanaryStore(['cap', 'index'], { 'substrat.export-page': atPages(5, 6, (t) => ({ ...t, rows: [['cap', '{}']] })) }), /exported _substrat_settings rows after a stage that held none/);
  });

  it('refuses a fixture that gives no document for a recorded namespace, one the platform would not send, or holds a reserved table, before calling anything', async () => {
    const cases: [Uint8Array, number, RegExp][] = [
      [encodeFixture({ ...FIXTURE, settings: { index: DOCUMENTS.index } }), 422, /gives no settings document for 'cap', a namespace the approval records/],
      [encodeFixture({ ...FIXTURE, settings: { ...DOCUMENTS, cap: '{"a":1,"a":2}' } }), 422, /gives namespace 'cap' a settings document the platform would not send: .*names no key twice/],
      [encodeFixture({ tables: [...FIXTURE.tables, { ...SETTINGS_HEADING, rows: [['cap', '{}']] }], settings: DOCUMENTS }), 422, /holds the reserved table _substrat_settings/],
      [encodeFixture({ ...FIXTURE, settings: { Cap: '{}' } }), 422, /is not a store dump/],
      [encodeFixture({ ...FIXTURE, settings: { ...DOCUMENTS, other: '{}' } }), 422, /gives a settings document for 'other', a namespace the approval does not record/],
    ];
    for (const [fixture, status, pattern] of cases) {
      const store = settingsCanaryStore(['cap', 'index']);
      expect(await refusal(canary(store.call, { fixture })), String(pattern)).toMatchObject({ status, message: expect.stringMatching(pattern) });
      expect(store.calls).toEqual([]);
    }
    // A fixture with documents for a release whose approval records none, or no settings fact at all.
    for (const settings of [[], null]) {
      const store = settingsCanaryStore([]);
      expect(await refusal(canary(store.call, { settings }))).toMatchObject({ status: 422, message: expect.stringMatching(/gives a settings document for 'cap', a namespace the approval does not record/) });
      expect(store.calls).toEqual([]);
    }
    // A release with no settings fact is not asked for documents, and its fixture may hold none.
    const store = canaryStore({}, ['increment', 'read']);
    await canary(store.call, { fixture: FIXTURE_BYTES, settings: null });
    expect(store.calls.some((c) => c.operation === 'substrat.read-settings' || c.operation === 'substrat.write-settings')).toBe(false);
  });
});

/** A fleet of store scripts: which release each vertical's script runs. */
function fleet() {
  const runs = new Map<string, string>();
  const events: string[] = [];
  /** Every vertical walked, as `<vertical>:<release>`, whether or not anything was uploaded. */
  const walks: string[] = [];
  const fail = new Set<string>();
  /** Uploads that land, then answer an error. */
  const landed = new Set<string>();
  /** Runs before an upload, by key: a test lets time pass or another holder in there. */
  const before = new Map<string, () => Promise<void>>();
  return {
    runs,
    events,
    walks,
    fail,
    landed,
    before,
    /** Uploads unless the script already runs `to`, as the real ensurer does, and says which. */
    ensure: async ({ vertical, to }: { vertical: string; to: string }) => {
      walks.push(`${vertical}:${to.slice(0, 1)}`);
      if (runs.get(vertical) === to) return false;
      const key = `${vertical}:${to.slice(0, 1)}`;
      await before.get(key)?.();
      events.push(key);
      if (landed.has(key)) {
        runs.set(vertical, to);
        throw new Error(`upload of ${vertical} answered 502 after it landed`);
      }
      if (fail.has(`${vertical}:${to.slice(0, 1)}`)) throw new Error(`upload of ${vertical} failed`);
      runs.set(vertical, to);
      return true;
    },
  };
}

describe('a rollout canaries, then moves every vertical that declared the driver, and returns on failure', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const registration = GRAPH;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-store-rollout-'));
    clock = manualClock();
    host = new SqliteScopeHost({ dir, clock: clock.read });
    // 1 and 2 at schema 0, 3 raising it to 1; 4 is stored and never approved.
    for (const [s, schema] of [['1', 0], ['2', 0], ['3', 1]] as const) {
      await host.admin.recordStoreDriverRelease(staff, { driver: 'graph', sha256: sha(s), sourceCommit: COMMIT });
      await host.admin.approveStoreDriverRelease(staff, { driver: 'graph', sha256: sha(s), ...reviewed(schema) });
    }
    await host.admin.recordStoreDriverRelease(staff, { driver: 'graph', sha256: sha('4'), sourceCommit: COMMIT });
    for (const slug of ['va', 'vb', 'vc']) await declare(slug);
    await attestDeploy(host.admin, staff, registration);
  });
  /** An emergency revoke: it skips the walk, so it can revoke a release that is current. */
  const revoke = (s: string) =>
    runStoreDriverRevoke({
      admin: host.admin, actor: staff, driver: 'graph', sha256: sha(s), reason: 'withdrawn', emergency: true,
      readScriptRelease: async () => ({ exists: false }), ensureCanary: async () => undefined,
    });
  const declare = async (slug: string) => {
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id,
      verticalSlug: slug,
      version: '1.0.0',
      manifestDigest: `m-${id}`,
      permissionDigest: 'p',
      migrationDigest: 'g',
      deploymentRef: null,
      manifestJson: JSON.stringify({ scopeStores: [{ binding: 'GRAPH', driver: 'graph' }] }),
    });
  };
  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (
    f: ReturnType<typeof fleet>,
    sha256: string,
    extra: { canaryFails?: boolean; perRequest?: number; perRequestWalks?: number; admin?: typeof host.admin } = {},
  ) =>
    runStoreDriverRollout({
      admin: extra.admin ?? host.admin,
      actor: staff,
      registration,
      sha256,
      action: 'rollout',
      ensure: f.ensure,
      ensureCanary: async (to) => {
        f.events.push(`canary:${to.slice(0, 1)}`);
        if (extra.canaryFails) throw new Error('canary upload refused');
        return { scriptName: 'substrat-store-graph--canary', fixture: FIXTURE_BYTES };
      },
      callCanary: canaryStore().call,
      ...(extra.perRequest ? { perRequest: extra.perRequest } : {}),
      ...(extra.perRequestWalks ? { perRequestWalks: extra.perRequestWalks } : {}),
    });
  let clock: ManualClock;
  const current = async () => (await host.admin.storeDriverState(staff, 'graph')).current?.sha256;
  const lastState = async () => (await host.admin.storeDriverState(staff, 'graph')).rollouts.at(-1)?.state;

  it('canaries first, then moves each vertical, and makes the release current', async () => {
    const f = fleet();
    const result = await run(f, sha('1'));
    expect(f.events).toEqual(['canary:1', 'va:1', 'vb:1', 'vc:1']);
    expect(result).toMatchObject({ complete: true, moved: ['va', 'vb', 'vc'], rollout: { state: 'good' } });
    expect(await current()).toBe(sha('1'));
    // The hold is released: a push may hold the driver again.
    expect(await host.admin.holdStoreDriver(staff, { driver: 'graph', holder: ulid(), mode: 'shared', ttlMs: 1000 })).toBe(true);
  });

  it('holds the canary to the settings fact the approval records (D-100)', async () => {
    await host.admin.recordStoreDriverRelease(staff, { driver: 'graph', sha256: sha('5'), sourceCommit: COMMIT });
    await host.admin.approveStoreDriverRelease(staff, { driver: 'graph', sha256: sha('5'), ...reviewed(0), operations: ['increment', 'read'], settings: ['index', 'cap'] });
    const rollout = (call: CanaryCall) => runStoreDriverRollout({
      admin: host.admin, actor: staff, registration, sha256: sha('5'), action: 'rollout', ensure: fleet().ensure,
      ensureCanary: async () => ({ scriptName: 'substrat-store-graph--canary', fixture: SETTINGS_FIXTURE_BYTES }),
      callCanary: call,
    });
    // A driver that takes no namespace fails the canary of a release whose approval records two.
    expect(await refusal(rollout(settingsCanaryStore([]).call))).toMatchObject({ status: 502, message: expect.stringMatching(/canary refused/) });
    expect(await current()).toBeUndefined();
    const store = settingsCanaryStore(['cap', 'index']);
    expect(await rollout(store.call)).toMatchObject({ complete: true, rollout: { state: 'good' } });
    expect(store.calls.filter((c) => c.operation === 'substrat.write-settings').map((c) => (c.input as { namespace: string }).namespace)).toEqual(['cap', 'index']);
    expect(await current()).toBe(sha('5'));
  });

  it('moves no vertical when the canary fails, and the current release stays', async () => {
    const f = fleet();
    await run(f, sha('1'));
    f.events.length = 0;
    await expect(run(f, sha('2'), { canaryFails: true })).rejects.toThrow(/canary upload refused/);
    expect(f.events).toEqual(['canary:2']);
    expect(await current()).toBe(sha('1'));
    expect(await lastState()).toBe('failed');
    // A canary whose answers are wrong stops it the same way.
    f.events.length = 0;
    expect(await refusal(
      runStoreDriverRollout({
        admin: host.admin,
        actor: staff,
        registration,
        sha256: sha('2'),
        action: 'rollout',
        ensure: f.ensure,
        ensureCanary: canaryAt('c'),
        callCanary: canaryStore({ 'substrat.erase': () => ({ erased: 1 }) }).call,
      }),
    )).toMatchObject({ status: 502, message: expect.stringMatching(/canary refused/) });
    expect(f.events).toEqual([]);
    expect(await current()).toBe(sha('1'));
  });

  it('returns every vertical it reached to the release it started from when one upload fails', async () => {
    const f = fleet();
    await run(f, sha('1'));
    f.events.length = 0;
    f.fail.add('vb:2');
    expect(await refusal(run(f, sha('2')))).toMatchObject({ message: expect.stringMatching(/stopped at vb.*va, vb returned to 1{64}/) });
    // va moved and returned. vb failed, and its return is asked too, in case the upload landed; the
    // fleet finds it still on 1 and uploads nothing. vc never moved.
    expect(f.events).toEqual(['canary:2', 'va:2', 'vb:2', 'va:1']);
    expect([...f.runs]).toEqual([['va', sha('1')], ['vb', sha('1')], ['vc', sha('1')]]);
    expect(await current()).toBe(sha('1'));
    expect(await lastState()).toBe('failed');
  });

  it('ends diverged, returning nothing, on a first rollout, across a schema raise, or when a return fails', async () => {
    const first = fleet();
    first.fail.add('vb:1');
    expect(await refusal(run(first, sha('1')))).toMatchObject({ message: expect.stringMatching(/no earlier release/) });
    expect(first.events).toEqual(['canary:1', 'va:1', 'vb:1']);
    expect(await current()).toBeUndefined();
    expect(await lastState()).toBe('diverged');

    // Converged by running it again.
    first.fail.clear();
    expect((await run(first, sha('1'))).complete).toBe(true);
    await run(first, sha('2'));

    // 2 → 3 raises the schema: objects that woke under 3 may have migrated, so nothing returns to 2.
    first.events.length = 0;
    first.fail.add('vc:3');
    expect(await refusal(run(first, sha('3')))).toMatchObject({ message: expect.stringMatching(/lower the stored schema/) });
    expect(first.events).toEqual(['canary:3', 'va:3', 'vb:3', 'vc:3']);
    expect(await current()).toBe(sha('2'));
    expect(await lastState()).toBe('diverged');

    // A return that fails leaves it diverged and says which.
    const back = fleet();
    await run(back, sha('1'));
    back.fail.add('vb:2');
    back.fail.add('va:1');
    expect(await refusal(run(back, sha('2')))).toMatchObject({ message: expect.stringMatching(/Could not return va/) });
    expect(await lastState()).toBe('diverged');
  });

  it('returns a vertical whose failed upload landed anyway', async () => {
    const f = fleet();
    await run(f, sha('1'));
    f.landed.add('vb:2');
    expect(await refusal(run(f, sha('2')))).toMatchObject({ message: expect.stringMatching(/va, vb returned to 1{64}/) });
    expect([...f.runs]).toEqual([['va', sha('1')], ['vb', sha('1')], ['vc', sha('1')]]);
  });

  it('stops at once, returning nothing, when its hold lapsed and another holder took the driver', async () => {
    const f = fleet();
    await run(f, sha('1'));
    f.events.length = 0;
    const other = ulid();
    // During vb's upload the lease runs out and another rollout takes the driver.
    f.before.set('vb:2', async () => {
      clock.advance(ROLLOUT_HOLD_TTL_MS + 1);
      expect(await host.admin.holdStoreDriver(staff, { driver: 'graph', holder: other, mode: 'exclusive', ttlMs: ROLLOUT_HOLD_TTL_MS })).toBe(true);
    });
    expect(await refusal(run(f, sha('2')))).toMatchObject({ status: 409, message: expect.stringMatching(/lapsed or its rollout was ended by another.*Nothing was returned/) });
    // vc was never moved, and va and vb were not moved back under the other holder.
    expect(f.events).toEqual(['canary:2', 'va:2', 'vb:2']);
    // The stopped rollout reads as diverged, though nothing could write that.
    expect(await lastState()).toBe('diverged');
    await host.admin.releaseStoreDriverHold(staff, { driver: 'graph', holder: other });
  });

  it('does not take the driver back after its lease lapsed, even once the other holder is gone', async () => {
    const f = fleet();
    await run(f, sha('1'));
    f.events.length = 0;
    const other = ulid();
    // The lease runs out; another holder takes the driver, finishes, and lets it go again.
    f.before.set('vb:2', async () => {
      clock.advance(ROLLOUT_HOLD_TTL_MS + 1);
      expect(await host.admin.holdStoreDriver(staff, { driver: 'graph', holder: other, mode: 'exclusive', ttlMs: ROLLOUT_HOLD_TTL_MS })).toBe(true);
      const row = await host.admin.beginStoreDriverRollout(staff, { driver: 'graph', sha256: sha('1'), action: 'rollout', holder: other });
      await host.admin.finishStoreDriverRollout(staff, { driver: 'graph', seq: row.seq, holder: other, state: 'good', detail: null });
      await host.admin.releaseStoreDriverHold(staff, { driver: 'graph', holder: other });
    });
    expect(await refusal(run(f, sha('2')))).toMatchObject({ status: 409, message: expect.stringMatching(/lapsed or its rollout was ended by another/) });
    // vc is not moved to 2 while the state says 1 is current.
    expect(f.events).toEqual(['canary:2', 'va:2', 'vb:2']);
    expect(await current()).toBe(sha('1'));
  });

  it('stops returning when the hold is lost during the return', async () => {
    const f = fleet();
    await run(f, sha('1'));
    f.events.length = 0;
    f.fail.add('vc:2');
    const other = ulid();
    f.before.set('va:1', async () => {
      clock.advance(ROLLOUT_HOLD_TTL_MS + 1);
      await host.admin.holdStoreDriver(staff, { driver: 'graph', holder: other, mode: 'exclusive', ttlMs: ROLLOUT_HOLD_TTL_MS });
    });
    expect(await refusal(run(f, sha('2')))).toMatchObject({ message: expect.stringMatching(/hold was lost while returning; vb, vc may run/) });
    // va went back; vb was not touched once the hold was gone.
    expect(f.events).toEqual(['canary:2', 'va:2', 'vb:2', 'vc:2', 'va:1']);
    await host.admin.releaseStoreDriverHold(staff, { driver: 'graph', holder: other });
  });

  it('refuses while another holder holds the driver, and begins nothing', async () => {
    const f = fleet();
    const push = ulid();
    expect(await host.admin.holdStoreDriver(staff, { driver: 'graph', holder: push, mode: 'shared', ttlMs: 60_000 })).toBe(true);
    expect(await refusal(run(f, sha('1')))).toMatchObject({ status: 409, message: expect.stringMatching(/being rolled out or an app declaring it is being pushed/) });
    expect(f.events).toEqual([]);
    expect((await host.admin.storeDriverState(staff, 'graph')).rollouts).toEqual([]);
  });

  it('moves a fleet bigger than one request over several posts, each continuing where the last stopped', async () => {
    for (const slug of ['vd', 've']) await declare(slug);
    const f = fleet();
    const first = await run(f, sha('1'), { perRequest: 2 });
    expect(first).toMatchObject({ complete: false, moved: ['va', 'vb'], rollout: { state: 'paused' } });
    expect(await current()).toBeUndefined();
    const second = await run(f, sha('1'), { perRequest: 2 });
    expect(second).toMatchObject({ complete: false, moved: ['vc', 'vd'] });
    const third = await run(f, sha('1'), { perRequest: 2 });
    expect(third).toMatchObject({ complete: true, moved: ['ve'], rollout: { state: 'good' } });
    expect(await current()).toBe(sha('1'));
    // Each script was uploaded once, after one canary per post.
    expect(f.events).toEqual(['canary:1', 'va:1', 'vb:1', 'canary:1', 'vc:1', 'vd:1', 'canary:1', 've:1']);
  });

  it('continues a rollback bigger than one request onto its target, never turning it around', async () => {
    for (const slug of ['vd', 've']) await declare(slug);
    const f = fleet();
    await run(f, sha('1'));
    await run(f, sha('2'));
    f.events.length = 0;
    // Each post asks the state where a rollback goes, as the route does.
    const rollback = async () => {
      const target = (await host.admin.storeDriverState(staff, 'graph')).rollbackTarget!;
      return runStoreDriverRollout({
        admin: host.admin, actor: staff, registration, sha256: target, action: 'rollback', ensure: f.ensure,
        ensureCanary: canaryAt('c'), callCanary: canaryStore().call, perRequest: 2,
      });
    };
    expect(await rollback()).toMatchObject({ complete: false, moved: ['va', 'vb'], rollout: { sha256: sha('1'), state: 'paused' } });
    expect((await host.admin.storeDriverState(staff, 'graph')).rollbackTarget).toBe(sha('1'));
    expect(await rollback()).toMatchObject({ complete: false, moved: ['vc', 'vd'], rollout: { sha256: sha('1') } });
    expect(await rollback()).toMatchObject({ complete: true, moved: ['ve'], rollout: { sha256: sha('1'), state: 'good' } });
    expect(await current()).toBe(sha('1'));
    expect(new Set(f.runs.values())).toEqual(new Set([sha('1')]));
    expect(f.events).toEqual(['va:1', 'vb:1', 'vc:1', 'vd:1', 've:1']);
  });

  it('refuses a rollout while a rollback is unfinished, and a failed rollback post does not turn it around', async () => {
    for (const slug of ['vd', 've']) await declare(slug);
    const f = fleet();
    await run(f, sha('1'));
    await run(f, sha('2'));
    f.events.length = 0;
    const rollback = async () =>
      runStoreDriverRollout({
        admin: host.admin, actor: staff, registration, sha256: (await host.admin.storeDriverState(staff, 'graph')).rollbackTarget!,
        action: 'rollback', ensure: f.ensure, ensureCanary: canaryAt('c'), callCanary: canaryStore().call, perRequest: 2,
      });
    expect((await rollback()).rollout.state).toBe('paused');
    // The reviewer's sequence: a rollout of 3 now. It is refused before its canary, and moves nothing.
    expect(await refusal(run(f, sha('3')))).toMatchObject({ message: expect.stringMatching(/rollback .* is part way through; post the rollback again/) });
    expect(f.events).toEqual(['va:1', 'vb:1']);
    // A rollback post that fails part way returns what it moved, and the rollback still goes to 1.
    f.fail.add('vd:1');
    expect(await refusal(rollback())).toMatchObject({ message: expect.stringMatching(/stopped at vd/) });
    expect((await host.admin.storeDriverState(staff, 'graph')).rollbackTarget).toBe(sha('1'));
    f.fail.clear();
    let last;
    for (let i = 0; i < 4 && !(last = await rollback()).complete; i++);
    expect(last).toMatchObject({ complete: true, rollout: { sha256: sha('1'), state: 'good' } });
    expect(new Set(f.runs.values())).toEqual(new Set([sha('1')]));
  });

  it('refuses a rollout after a rollback continuation lost its hold, and the rollback still finishes on its target', async () => {
    for (const slug of ['vd', 've']) await declare(slug);
    const f = fleet();
    await run(f, sha('1'));
    await run(f, sha('2'));
    const rollback = async () =>
      runStoreDriverRollout({
        admin: host.admin, actor: staff, registration, sha256: (await host.admin.storeDriverState(staff, 'graph')).rollbackTarget!,
        action: 'rollback', ensure: f.ensure, ensureCanary: canaryAt('c'), callCanary: canaryStore().call, perRequest: 2,
      });
    expect((await rollback()).rollout.state).toBe('paused');
    // The next post loses its lease while moving vc: another holder takes the driver and lets it go.
    f.before.set('vc:1', async () => {
      clock.advance(ROLLOUT_HOLD_TTL_MS + 1);
      const other = ulid();
      expect(await host.admin.holdStoreDriver(staff, { driver: 'graph', holder: other, mode: 'exclusive', ttlMs: ROLLOUT_HOLD_TTL_MS })).toBe(true);
      await host.admin.releaseStoreDriverHold(staff, { driver: 'graph', holder: other });
    });
    expect(await refusal(rollback())).toMatchObject({ status: 409 });
    f.before.clear();
    expect((await host.admin.storeDriverState(staff, 'graph')).rollouts.at(-1)?.state).toBe('diverged');
    // The reviewer's sequence: a rollout of 3 now is refused, before its canary.
    const before = f.events.length;
    expect(await refusal(run(f, sha('3')))).toMatchObject({ message: expect.stringMatching(/is part way through; post the rollback again/) });
    expect(f.events.slice(before)).toEqual([]);
    expect((await host.admin.storeDriverState(staff, 'graph')).rollbackTarget).toBe(sha('1'));
    let last;
    for (let i = 0; i < 4 && !(last = await rollback()).complete; i++);
    expect(last).toMatchObject({ complete: true, rollout: { sha256: sha('1'), state: 'good' } });
    expect(new Set(f.runs.values())).toEqual(new Set([sha('1')]));
  });

  it('rolls a paused rollout back onto the current release', async () => {
    const f = fleet();
    await run(f, sha('1'));
    expect((await run(f, sha('2'), { perRequest: 2 })).rollout.state).toBe('paused');
    // Undoing the part-way rollout converges on 1, the release the fleet was on.
    expect((await host.admin.storeDriverState(staff, 'graph')).rollbackTarget).toBe(sha('1'));
  });

  it('returns the verticals earlier posts moved too, when a later post fails', async () => {
    const f = fleet();
    await run(f, sha('1'));
    f.events.length = 0;
    expect((await run(f, sha('2'), { perRequest: 2 })).complete).toBe(false);
    f.fail.add('vc:2');
    expect(await refusal(run(f, sha('2'), { perRequest: 2 }))).toMatchObject({ message: expect.stringMatching(/va, vb, vc returned to 1{64}/) });
    expect([...f.runs]).toEqual([['va', sha('1')], ['vb', sha('1')], ['vc', sha('1')]]);
    expect(await lastState()).toBe('failed');
  });

  it('pages a rollout past the walk cap: each vertical walked once, one declared between posts walked, one removed not (#2312)', async () => {
    for (const slug of ['vd', 've']) await declare(slug);
    const f = fleet();
    await run(f, sha('1'));
    f.walks.length = 0;
    expect(await run(f, sha('2'), { perRequestWalks: 2 })).toMatchObject({ complete: false, remaining: 3, moved: ['va', 'vb'], rollout: { state: 'paused' } });
    expect(await current()).toBe(sha('1'));
    // Between posts a vertical sorting before every one walked is pushed, at the release then
    // current, and vd is deleted.
    await declare('v0');
    f.runs.set('v0', sha('1'));
    await host.admin.deleteVertical(staff, 'vd');
    expect(await run(f, sha('2'), { perRequestWalks: 2 })).toMatchObject({ complete: false, remaining: 1, moved: ['v0', 'vc'], rollout: { state: 'paused' } });
    // While the last post walks, a push cannot take the driver, so it cannot add a script the list missed.
    f.before.set('ve:2', async () => {
      expect(await host.admin.holdStoreDriver(staff, { driver: 'graph', holder: ulid(), mode: 'shared', ttlMs: 1000 })).toBe(false);
    });
    expect(await run(f, sha('2'), { perRequestWalks: 2 })).toMatchObject({ complete: true, remaining: 0, moved: ['ve'], rollout: { state: 'good' } });
    expect(f.walks).toEqual(['va:2', 'vb:2', 'v0:2', 'vc:2', 've:2']);
    expect(await current()).toBe(sha('2'));
    expect(f.runs.get('v0')).toBe(sha('2'));
  });

  it('pages a rollback past the walk cap onto its target, each vertical walked once (#2312)', async () => {
    for (const slug of ['vd', 've']) await declare(slug);
    const f = fleet();
    await run(f, sha('1'));
    await run(f, sha('2'));
    f.walks.length = 0;
    const rollback = async () =>
      runStoreDriverRollout({
        admin: host.admin, actor: staff, registration, sha256: (await host.admin.storeDriverState(staff, 'graph')).rollbackTarget!,
        action: 'rollback', ensure: f.ensure, ensureCanary: canaryAt('c'), callCanary: canaryStore().call, perRequestWalks: 2,
      });
    expect(await rollback()).toMatchObject({ complete: false, remaining: 3, rollout: { sha256: sha('1'), state: 'paused' } });
    expect(await rollback()).toMatchObject({ complete: false, remaining: 1, rollout: { sha256: sha('1'), state: 'paused' } });
    expect((await host.admin.storeDriverState(staff, 'graph')).rollbackTarget).toBe(sha('1'));
    expect(await rollback()).toMatchObject({ complete: true, remaining: 0, rollout: { sha256: sha('1'), state: 'good' } });
    expect(f.walks).toEqual(['va:1', 'vb:1', 'vc:1', 'vd:1', 've:1']);
    expect(new Set(f.runs.values())).toEqual(new Set([sha('1')]));
  });

  it('rolls back to the previous good release after a re-post of the current one paused past the walk cap (#2312)', async () => {
    const f = fleet();
    await run(f, sha('1'));
    await run(f, sha('2'));
    f.walks.length = 0;
    // Re-posting the current release over a fleet bigger than one request walks: nothing moves,
    // and the request pauses.
    expect(await run(f, sha('2'), { perRequestWalks: 2 })).toMatchObject({ complete: false, moved: [], rollout: { state: 'paused' } });
    // The emergency rollback still escapes 2, onto 1, and never converges onto 2 first.
    expect((await host.admin.storeDriverState(staff, 'graph')).rollbackTarget).toBe(sha('1'));
    const rollback = () =>
      runStoreDriverRollout({
        admin: host.admin, actor: staff, registration, sha256: sha('1'), action: 'rollback', ensure: f.ensure,
        ensureCanary: canaryAt('c'), callCanary: canaryStore().call, perRequestWalks: 2,
      });
    expect(await rollback()).toMatchObject({ complete: false, moved: ['va', 'vb'] });
    expect(await rollback()).toMatchObject({ complete: true, moved: ['vc'], rollout: { state: 'good' } });
    expect(await current()).toBe(sha('1'));
    expect(f.walks).toEqual(['va:2', 'vb:2', 'va:1', 'vb:1', 'vc:1']);
  });

  it('walks again, never skips, the verticals a post uploaded before it could record them (#2312)', async () => {
    const f = fleet();
    await run(f, sha('1'));
    f.walks.length = 0;
    // The invocation ends after va's and vb's uploads, before the paused end records them.
    let crash = true;
    const crashing: typeof host.admin = {
      ...host.admin,
      finishStoreDriverRollout: async (actor, input) => {
        if (crash && input.state === 'paused') {
          crash = false;
          throw new Error('the invocation ended');
        }
        return host.admin.finishStoreDriverRollout(actor, input);
      },
    };
    expect(await refusal(run(f, sha('2'), { perRequestWalks: 2, admin: crashing }))).toMatchObject({ message: expect.stringMatching(/the invocation ended/) });
    expect(await lastState()).toBe('diverged');
    expect(await run(f, sha('2'), { perRequestWalks: 2 })).toMatchObject({ complete: false, moved: [] });
    expect(await run(f, sha('2'), { perRequestWalks: 2 })).toMatchObject({ complete: true, moved: ['vc'] });
    expect(f.walks).toEqual(['va:2', 'vb:2', 'va:2', 'vb:2', 'vc:2']);
    expect(await current()).toBe(sha('2'));
  });

  it('continues no attempt another rollout or rollback came between, so nothing it moved back is skipped (#2312)', async () => {
    const f = fleet();
    await run(f, sha('1'));
    expect(await run(f, sha('2'), { perRequestWalks: 2 })).toMatchObject({ moved: ['va', 'vb'], rollout: { state: 'paused' } });
    // Undoing it part way moves va and vb back to 1.
    const back = await runStoreDriverRollout({
      admin: host.admin, actor: staff, registration, sha256: sha('1'), action: 'rollback', ensure: f.ensure,
      ensureCanary: canaryAt('c'), callCanary: canaryStore().call, perRequestWalks: 2,
    });
    expect(back).toMatchObject({ moved: ['va', 'vb'], rollout: { state: 'paused' } });
    // Rolling 2 out again starts afresh: va and vb are on 1, and are moved again.
    expect(await run(f, sha('2'), { perRequestWalks: 2 })).toMatchObject({ moved: ['va', 'vb'], remaining: 1 });
    expect(await run(f, sha('2'), { perRequestWalks: 2 })).toMatchObject({ complete: true, moved: ['vc'] });
    expect(new Set(f.runs.values())).toEqual(new Set([sha('2')]));
  });

  it('ends diverged, returning nothing, when a failure comes after more verticals than one request returns (#2312)', async () => {
    const f = fleet();
    await run(f, sha('1'));
    f.events.length = 0;
    expect((await run(f, sha('2'), { perRequestWalks: 2 })).rollout.state).toBe('paused');
    f.fail.add('vc:2');
    expect(await refusal(run(f, sha('2'), { perRequestWalks: 2 }))).toMatchObject({
      message: expect.stringMatching(/stopped at vc.*reached 3 apps, more than one request returns \(2\), so none was returned.*post a rollback/),
    });
    // Nothing was moved back.
    expect(f.events).toEqual(['canary:2', 'va:2', 'vb:2', 'canary:2', 'vc:2']);
    expect(await lastState()).toBe('diverged');
    // The rollback the refusal names converges every script on 1, paged.
    f.fail.clear();
    expect((await host.admin.storeDriverState(staff, 'graph')).rollbackTarget).toBe(sha('1'));
    const rollback = () =>
      runStoreDriverRollout({
        admin: host.admin, actor: staff, registration, sha256: sha('1'), action: 'rollback', ensure: f.ensure,
        ensureCanary: canaryAt('c'), callCanary: canaryStore().call, perRequestWalks: 2,
      });
    expect(await rollback()).toMatchObject({ complete: false });
    expect(await rollback()).toMatchObject({ complete: true, rollout: { state: 'good' } });
    expect(new Set(f.runs.values())).toEqual(new Set([sha('1')]));
  });

  it('lets one of two racing posts walk, refuses the other, and the ledger stays whole (#2312)', async () => {
    const f = fleet();
    await run(f, sha('1'));
    f.walks.length = 0;
    const [x, y] = await Promise.allSettled([run(f, sha('2'), { perRequestWalks: 2 }), run(f, sha('2'), { perRequestWalks: 2 })]);
    const won = [x, y].filter((r) => r.status === 'fulfilled');
    const lost = [x, y].filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0]!.reason).toMatchObject({ status: 409, message: expect.stringMatching(/is being rolled out/) });
    expect((await host.admin.storeDriverState(staff, 'graph')).rollouts.filter((r) => r.sha256 === sha('2'))).toHaveLength(1);
    expect(await run(f, sha('2'), { perRequestWalks: 2 })).toMatchObject({ complete: true, moved: ['vc'] });
    expect(f.walks).toEqual(['va:2', 'vb:2', 'vc:2']);
  });

  it('refuses a rollout while a version cannot say which stores it declares', async () => {
    const id = ulid();
    await host.admin.registerVertical(staff, { slug: 'broken', name: 'broken', source: 'cli' });
    await host.admin.publishVersion(staff, {
      id,
      verticalSlug: 'broken',
      version: '1.0.0',
      manifestDigest: `m-${id}`,
      permissionDigest: 'p',
      migrationDigest: 'g',
      deploymentRef: null,
      manifestJson: '{nope',
    });
    const f = fleet();
    expect(await refusal(run(f, sha('1')))).toMatchObject({ status: 409, message: expect.stringMatching(/broken has a version whose stores cannot be named/) });
    expect(f.events).toEqual([]);
  });

  it('judges the target under its hold: an unapproved release or a revoked one is refused (422), and nothing begins', async () => {
    const f = fleet();
    // Another holder first: the hold is taken before any approval is read.
    const other = ulid();
    await host.admin.holdStoreDriver(staff, { driver: 'graph', holder: other, mode: 'shared', ttlMs: 60_000 });
    expect(await refusal(run(f, sha('4')))).toMatchObject({ status: 409 });
    await host.admin.releaseStoreDriverHold(staff, { driver: 'graph', holder: other });
    expect(await refusal(run(f, sha('4')))).toMatchObject({ status: 422, message: expect.stringMatching(/no live approval/) });
    // A rollback to a previous good release that has since been revoked is refused the same way.
    await run(f, sha('1'));
    await run(f, sha('2'));
    await revoke('1');
    f.events.length = 0;
    const back = runStoreDriverRollout({
      admin: host.admin, actor: staff, registration, sha256: sha('1'), action: 'rollback', ensure: f.ensure,
      ensureCanary: canaryAt('c'), callCanary: canaryStore().call,
    });
    expect(await refusal(back)).toMatchObject({ status: 422, message: expect.stringMatching(/no live approval/) });
    expect(f.events).toEqual([]);
    expect((await host.admin.storeDriverState(staff, 'graph')).rollouts.map((r) => r.sha256)).toEqual([sha('1'), sha('2')]);
  });

  it('refuses (503) when the approvals cannot be read, and moves nothing', async () => {
    const f = fleet();
    const down: typeof host.admin = { ...host.admin, storeDriverApprovals: async () => { throw new Error('directory unavailable'); } };
    expect(await refusal(run(f, sha('1'), { admin: down }))).toMatchObject({ status: 503, message: expect.stringMatching(/could not be read/) });
    expect(f.events).toEqual([]);
    expect((await host.admin.storeDriverState(staff, 'graph')).rollouts).toEqual([]);
  });

  it('ends diverged instead of returning to a release whose approval was revoked', async () => {
    const f = fleet();
    await run(f, sha('1'));
    // 1 is current, and revoked in an emergency. Leaving it is still allowed, judged by its facts.
    await revoke('1');
    f.events.length = 0;
    f.fail.add('vb:2');
    expect(await refusal(run(f, sha('2')))).toMatchObject({ message: expect.stringMatching(/1{64} has no live approval to return to, so va, vb may run 2{64}/) });
    // Nothing was moved back onto the revoked release.
    expect(f.events).toEqual(['canary:2', 'va:2', 'vb:2']);
    expect(await lastState()).toBe('diverged');
  });
});

describe('the release routes: a person stores, approves and rolls out a release (D-63, D-65)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const person = platformActorId.parse(ulid());
  const service = platformActorId.parse(ulid());
  const text = (s: string) => new TextEncoder().encode(s);
  const bundle = (n: number) => ({
    sourceCommit: COMMIT,
    entry: 'driver_graph/store.py',
    modules: [{ name: 'driver_graph/store.py', content: text(`class Store:\n    v = ${n}\n`) }],
  });
  const wire = (b: ReturnType<typeof bundle>) => ({
    sourceCommit: b.sourceCommit,
    entry: b.entry,
    modules: b.modules.map((m) => ({ name: m.name, contentBase64: btoa(String.fromCharCode(...m.content)) })),
  });
  let shas: string[];
  const registration = GRAPH;
  const bytes = new Map<string, Uint8Array>();
  const moves: string[] = [];
  const scripts = new Map<string, string | undefined>();
  const unreadableScripts = new Set<string>();
  /** Moves that fail, as `<vertical>:<release n>`. */
  const failMoves = new Set<string>();
  /** The foundation each release's code reports in its selfcheck (#3175), by sha256; none when absent. */
  const foundations = new Map<string, number>();

  /** Off for the attestation gate's own tests, which start where no person has attested. */
  let attestInSetup = true;
  const appWith = (
    humanStaffActor?: (r: Request) => Promise<PlatformActorId | null>,
    drivers: StoreDriverRegistration[] = [registration],
  ) =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      storeDrivers: drivers,
      ...(humanStaffActor ? { humanStaffActor } : {}),
      // The fleet: each move loads the release through the API's own loader, so the stored bytes
      // are what is checked against the sha256 asked for.
      ensureScopeStores: async ({ vertical, to, loadRelease }) => {
        const release = await loadRelease({ driver: 'graph', vertical, ...(to ? { sha256: to } : {}) });
        if (!release || (await storeDriverReleaseDigest(release)) !== release.sha256) throw new Error('bytes are not the release');
        const move = `${vertical}:${shas.indexOf(release.sha256!) + 1}`;
        if (failMoves.has(move)) throw new Error(`upload of ${vertical} failed`);
        moves.push(move);
      },
      storeReleases: {
        bytes: storedBytes(bytes),
        ensureCanary: async ({ to }) => {
          scripts.set('substrat-store-graph--canary', to);
          return { scriptName: 'substrat-store-graph--canary', uploaded: true, fixture: FIXTURE_BYTES };
        },
        readScriptRelease: async (scriptName) => {
          if (unreadableScripts.has(scriptName)) throw new Error('settings unavailable');
          return scripts.has(scriptName) ? { exists: true, release: scripts.get(scriptName) } : { exists: false };
        },
        callCanary: canaryStore({
          'substrat.selfcheck': (a) => {
            const foundation = foundations.get(scripts.get('substrat-store-graph--canary') ?? '');
            return foundation === undefined ? a : { ...(a as object), foundation };
          },
        }).call,
      },
    });
  const asPerson = async (r: Request) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null);
  const call = (app: ReturnType<typeof createControlPlaneApi>, method: string, path: string, actor: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method,
      headers: { [DEV_ACTOR_HEADER]: actor, 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  /** Upload release n and have a person approve it: 1 is schema 0, 2 and 3 are schema 1. */
  const publish = async (app: ReturnType<typeof createControlPlaneApi>, n: number) => {
    expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(n)))).status).toBe(201);
    const approved = await call(app, 'POST', `/store-drivers/graph/releases/${shas[n - 1]}/approvals`, person, reviewed(n === 1 ? 0 : 1));
    expect(approved.status, await approved.clone().text()).toBe(201);
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-store-routes-'));
    host = new SqliteScopeHost({ dir });
    bytes.clear();
    moves.length = 0;
    scripts.clear();
    unreadableScripts.clear();
    failMoves.clear();
    foundations.clear();
    shas = [await storeDriverReleaseDigest(bundle(1)), await storeDriverReleaseDigest(bundle(2)), await storeDriverReleaseDigest(bundle(3))];
    await host.admin.registerVertical(person, { slug: 'va', name: 'va', source: 'cli' });
    const id = ulid();
    await host.admin.publishVersion(person, {
      id,
      verticalSlug: 'va',
      version: '1.0.0',
      manifestDigest: `m-${id}`,
      permissionDigest: 'p',
      migrationDigest: 'g',
      deploymentRef: null,
      manifestJson: JSON.stringify({ scopeStores: [{ binding: 'GRAPH', driver: 'graph' }] }),
    });
    if (attestInSetup) await attestDeploy(host.admin, person, registration);
  });
  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses every write by the service token, or with no human sign-in configured, and stores nothing', async () => {
    for (const app of [appWith(asPerson), appWith()]) {
      for (const [method, path, body] of [
        ['PUT', '/store-drivers/graph/releases', wire(bundle(1))],
        ['POST', '/store-drivers/graph/rollouts', { sha256: shas[0] }],
        ['POST', '/store-drivers/graph/rollback', undefined],
      ] as const) {
        const res = await call(app, method, path, service, body);
        expect(res.status, `${method} ${path}`).toBe(403);
        expect(await res.text()).toMatch(/published by a person/);
      }
    }
    // Nor does a person's sign-in that names someone else.
    const other = appWith(async () => person);
    expect((await call(other, 'PUT', '/store-drivers/graph/releases', service, wire(bundle(1)))).status).toBe(403);
    expect(bytes.size).toBe(0);
    expect(await host.admin.getStoreDriverRelease(person, 'graph', shas[0]!)).toBeUndefined();
    // Approval status is also person-only.
    expect((await call(appWith(asPerson), 'GET', '/store-drivers/graph', service)).status).toBe(403);
  });

  it('approves only stored bytes for a staff person, reports them, and preserves first facts on reapproval', async () => {
    const app = appWith(asPerson);
    const path = `/store-drivers/graph/releases/${shas[0]}/approvals`;
    const body = reviewed(0);
    expect((await call(app, 'POST', path, person, body)).status).toBe(404);
    expect((await call(app, 'POST', path, service, body)).status).toBe(403);
    expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(1)))).status).toBe(201);
    expect((await call(app, 'POST', path, person, { ...body, isolationReview: {} })).status).toBe(422);
    expect((await call(app, 'POST', path, person, body, { origin: 'https://another.example' })).status).toBe(403);
    const first = await call(app, 'POST', path, person, body);
    expect(first.status, await first.clone().text()).toBe(201);
    expect(await first.json()).toMatchObject({ approval: { driver: 'graph', sha256: shas[0], sourceCommit: COMMIT, ...body }, currentSchema: null });
    expect((await call(app, 'POST', path, person, body)).status).toBe(409);
    const status = await call(app, 'GET', '/store-drivers/graph', person);
    expect((await status.json()).approvals).toMatchObject([{ driver: 'graph', sha256: shas[0], revokedAt: null }]);
    expect((await call(app, 'GET', '/store-drivers/graph', service)).status).toBe(403);
    expect((await call(app, 'POST', `/store-drivers/graph/releases/${shas[0]}/revoke`, service, { reason: 'Stop' })).status).toBe(403);
    const revoked = await call(app, 'POST', `/store-drivers/graph/releases/${shas[0]}/revoke`, person, { reason: 'Stop future uploads', emergency: true });
    expect(revoked.status, await revoked.clone().text()).toBe(200);
    expect(await revoked.json()).toMatchObject({ approval: { revokedBy: person, revokedReason: 'Stop future uploads', revokedEmergency: true }, complete: true, remaining: 0 });
    expect((await call(app, 'POST', path, person, { ...body, schema: 1 })).status).toBe(409);
    const again = await call(app, 'POST', path, person, body);
    expect(again.status, await again.clone().text()).toBe(201);
    const listed = await call(app, 'GET', '/store-drivers/graph', person);
    expect(((await listed.json()).approvals as unknown[]).length).toBe(2);
  });

  it('records the settings fact a person approves as a set (D-100), and refuses a namespace named twice, one that is not a label, or too many', async () => {
    const app = appWith(asPerson);
    const path = `/store-drivers/graph/releases/${shas[0]}/approvals`;
    expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(1)))).status).toBe(201);
    const tooMany = Array.from({ length: STORE_SETTINGS_MAX_NAMESPACES + 1 }, (_, i) => `n${i}`);
    for (const settings of [['index', 'index'], ['Index'], 'index', tooMany]) {
      const refused = await call(app, 'POST', path, person, { ...reviewed(0), settings });
      expect(refused.status, JSON.stringify(settings)).toBe(422);
      expect(await refused.text()).toMatch(/settings/);
    }
    expect(await host.admin.storeDriverApprovals(person, 'graph')).toEqual([]);
    const approved = await call(app, 'POST', path, person, { ...reviewed(0), settings: ['index', 'cap'] });
    expect(approved.status, await approved.clone().text()).toBe(201);
    expect(((await approved.json()) as { approval: { settings: string[] } }).approval.settings).toEqual(['cap', 'index']);
    expect((await host.admin.storeDriverApprovals(person, 'graph')).map((a) => a.settings)).toEqual([['cap', 'index']]);
  });

  it('refuses approval when the stored release is missing or has a different digest', async () => {
    const app = appWith(asPerson);
    const release = shas[0]!;
    const path = `/store-drivers/graph/releases/${release}/approvals`;
    expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(1)))).status).toBe(201);
    const saved = bytes.get(`graph/${release}`)!;
    bytes.delete(`graph/${release}`);
    expect((await call(app, 'POST', path, person, reviewed(0))).status).toBe(404);
    bytes.set(`graph/${release}`, new TextEncoder().encode(JSON.stringify(wire(bundle(2)))));
    expect((await call(app, 'POST', path, person, reviewed(0))).status).toBe(409);
    expect(await host.admin.storeDriverApprovals(person, 'graph')).toEqual([]);
    bytes.set(`graph/${release}`, saved);
    expect((await call(app, 'POST', path, person, reviewed(0))).status).toBe(201);
  });

  it('bounds the stored release before opening it for approval', async () => {
    const driver = 'graph';
    const sha256 = shas[0]!;
    await host.admin.recordStoreDriverRelease(person, { driver, sha256, sourceCommit: COMMIT });
    const raw = new TextEncoder().encode(JSON.stringify(wire(bundle(1))));
    const key = `${driver}/${sha256}`;
    const limit = Math.ceil((STORE_RELEASE_MAX_BYTES * 4) / 3) + 1024 * 1024;
    let object = new Uint8Array(limit + 1);
    let openedSize = raw.byteLength;
    const open = vi.fn(async () => ({ size: openedSize, body: new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(object); controller.close(); },
    }) }));
    const get = vi.fn(async () => object);
    let headSize = object.byteLength;
    const storedBytes = {
      get, put: async () => undefined,
      head: async (name: string) => name === key ? { size: headSize } : undefined,
      open,
    };
    const approve = () => approveStoredDriverRelease({ admin: host.admin, actor: person, bytes: storedBytes,
      driver, sha256, approval: reviewed(0) });
    expect(await refusal(approve())).toMatchObject({ status: 409 });
    expect(open).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    object = raw;
    headSize = raw.byteLength + 1;
    expect(await refusal(approve())).toMatchObject({ status: 409 });
    headSize = raw.byteLength - 1;
    openedSize = headSize;
    expect(await refusal(approve())).toMatchObject({ status: 409 });
    expect(await host.admin.storeDriverApprovals(person, driver)).toEqual([]);
  });

  it('validates repository and commit shapes in approval references', async () => {
    const app = appWith(asPerson);
    const release = shas[0]!;
    const path = `/store-drivers/graph/releases/${release}/approvals`;
    expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(1)))).status).toBe(201);
    const body = reviewed(0);
    const missing = await call(app, 'POST', path, person, {});
    expect(missing.status).toBe(422);
    expect(await missing.text()).toMatch(/sourceReferences:/);
    const missingRevoke = await call(app, 'POST', `/store-drivers/graph/releases/${release}/revoke`, person, {});
    expect(missingRevoke.status).toBe(422);
    expect(await missingRevoke.text()).toMatch(/reason:/);
    const invalid = [
      { repository: 'x', commit: COMMIT },
      { repository: 'http://example.test/driver.git', commit: COMMIT },
      { repository: 'https://name@example.test/driver.git', commit: COMMIT },
      { repository: 'https://example.test/driver.git?view=1', commit: COMMIT },
      { repository: 'https://example.test/driver.git#readme', commit: COMMIT },
      { repository: 'https://example.test/', commit: COMMIT },
      { repository: 'https://example.test/driver\\branch', commit: COMMIT },
      { repository: 'https://example.test/driver git', commit: COMMIT },
      { repository: 'https://example.test/driver\u0085git', commit: COMMIT },
      { repository: 'https://example.test/driver\u202egit', commit: COMMIT },
      { repository: 'https://example.test/driver\u2066git', commit: COMMIT },
      { repository: 'https://example.test/driver\u2028git', commit: COMMIT },
      { repository: 'https://example.test/driver\ufeffgit', commit: COMMIT },
      { repository: `https://example.test/driver${'x'.repeat(1024)}`, commit: COMMIT },
      { repository: 'https://example.test/driver.git', commit: 'abc' },
      { repository: 'https://example.test/driver.git', commit: COMMIT.toUpperCase() },
      { repository: 'https://example.test/driver.git', commit: `${COMMIT.slice(0, -1)}\u0085` },
    ];
    for (const source of invalid) {
      const res = await call(app, 'POST', path, person, { ...body, sourceReferences: [source] });
      expect(res.status, JSON.stringify(source)).toBe(422);
      // Refused by the shape parse itself, not by the isolation basis, which would refuse these too.
      expect(await res.text(), JSON.stringify(source)).toMatch(/sourceReferences\.0\.(repository|commit): (invalid_value|invalid_format|out_of_range)/);
    }
    for (const field of ['reason', 'isolationReview'] as const) {
      const bad = field === 'reason'
        ? { ...body, reason: `Reviewed\u0085release` }
        : { ...body, isolationReview: { ...body.isolationReview, noModuleStateChecked: { checked: true, evidence: `Read\u202emodules` } } };
      expect((await call(app, 'POST', path, person, bad)).status).toBe(422);
    }
    expect((await call(app, 'POST', `/store-drivers/graph/releases/${release}/revoke`, person,
      { reason: 'Revoke\u2069release' })).status).toBe(422);
    expect(await host.admin.storeDriverApprovals(person, 'graph')).toEqual([]);
    // Valid shapes, in the repository a written-in-repo basis admits: a 64-hex commit, a `.git` form.
    const valid = { ...body, sourceReferences: [
      { repository: `${STORE_DRIVER_PLATFORM_REPOSITORY}.git`, commit: release },
      { repository: STORE_DRIVER_PLATFORM_REPOSITORY, commit: COMMIT },
    ] };
    const approved = await call(app, 'POST', path, person, valid);
    expect(approved.status).toBe(201);
    expect(await approved.json()).toMatchObject({ approval: { sourceReferences: valid.sourceReferences } });
  });

  it('rejects non-printing approval identifiers and never reflects unknown input keys in validation errors', async () => {
    const app = appWith(asPerson);
    const release = shas[0]!;
    const path = `/store-drivers/graph/releases/${release}/approvals`;
    const revokePath = `/store-drivers/graph/releases/${release}/revoke`;
    expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(1)))).status).toBe(201);
    const body = reviewed(0);
    for (const mark of ['\u0085', '\u202e', '\u200b', '\u2028']) {
      const cases = [
        { ...body, className: `Sto${mark}re` },
        { ...body, operations: [`re${mark}ad`] },
        { ...body, reason: `review${mark}ed` },
        { ...body, sourceReferences: [{ repository: `https://example.test/driver${mark}`, commit: COMMIT }] },
        { ...body, sourceReferences: [{ repository: 'https://example.test/driver', commit: `${COMMIT.slice(0, -1)}${mark}` }] },
        { ...body, isolationReview: { ...body.isolationReview, envelopeChecked: { checked: true, evidence: `rea${mark}d` } } },
      ];
      for (const candidate of cases) expect((await call(app, 'POST', path, person, candidate)).status).toBe(422);
      expect((await call(app, 'POST', revokePath, person, { reason: `revoke${mark}` })).status).toBe(422);
    }
    for (const className of ['9Store', 'Store.Name', 'Store Name']) {
      expect((await call(app, 'POST', path, person, { ...body, className })).status).toBe(422);
    }
    expect((await call(app, 'POST', path, person, { ...body, operations: ['read:name'] })).status).toBe(422);
    for (const unknown of ['token=abc', `token\u0085abc`]) {
      const approval = await call(app, 'POST', path, person, { ...body, [unknown]: 'value' });
      expect(approval.status).toBe(422);
      const approvalText = await approval.text();
      expect(approvalText).not.toContain(unknown);
      expect(approvalText).toContain('unrecognized_key');
      const revoke = await call(app, 'POST', revokePath, person, { reason: 'Reviewed', [unknown]: 'value' });
      expect(revoke.status).toBe(422);
      const revokeText = await revoke.text();
      expect(revokeText).not.toContain(unknown);
      expect(revokeText).toContain('unrecognized_key');
      const nested = await call(app, 'POST', path, person, {
        ...body,
        isolationReview: {
          ...body.isolationReview,
          envelopeChecked: { ...body.isolationReview.envelopeChecked, [unknown]: 'value' },
        },
      });
      expect(nested.status).toBe(422);
      const nestedText = await nested.text();
      expect(nestedText).not.toContain(unknown);
      expect(nestedText).toContain('isolationReview.envelopeChecked: unrecognized_key');
    }
    expect(await host.admin.storeDriverApprovals(person, 'graph')).toEqual([]);
  });

  it('refuses (422) an approval naming another repository under a written-in-repo basis, so it never holds the live slot', async () => {
    const app = appWith(asPerson);
    const path = `/store-drivers/graph/releases/${shas[0]}/approvals`;
    expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(1)))).status).toBe(201);
    const foreign = { ...reviewed(0), sourceReferences: [{ repository: 'https://github.com/other-org/graph', commit: COMMIT }] };
    const refused = await call(app, 'POST', path, person, foreign);
    expect(refused.status).toBe(422);
    const text = await refused.text();
    expect(text).toContain('sourceReferences: outside_isolation_basis');
    expect(text).not.toContain('other-org');
    expect(await host.admin.storeDriverApprovals(person, 'graph')).toEqual([]);
    // The corrected approval is not blocked by a row that could never run.
    expect((await call(app, 'POST', path, person, reviewed(0))).status).toBe(201);
  });

  it('refuses a normal revoke while a script runs the release or its settings are unreadable', async () => {
    const app = appWith(asPerson);
    const release = shas[0]!;
    expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(1)))).status).toBe(201);
    expect((await call(app, 'POST', `/store-drivers/graph/releases/${release}/approvals`, person, reviewed(0))).status).toBe(201);
    const revoke = (body: unknown = { reason: 'Review withdrawn' }) =>
      call(app, 'POST', `/store-drivers/graph/releases/${release}/revoke`, person, body);
    scripts.set('substrat-store-graph-va', release);
    const running = await revoke();
    expect(running.status).toBe(409);
    expect(await running.text()).toMatch(/still runs/);
    unreadableScripts.add('substrat-store-graph-va');
    expect((await revoke()).status).toBe(409);
    unreadableScripts.clear();
    scripts.set('substrat-store-graph-va', undefined);
    expect((await revoke()).status).toBe(409);
    scripts.set('substrat-store-graph-va', shas[1]);
    const done = await revoke();
    expect(done.status, await done.clone().text()).toBe(200);
    expect(await done.json()).toMatchObject({ complete: true, approval: { revokedEmergency: false } });
  });

  it('guards the current release and returns a failed canary to the current good release', async () => {
    const app = appWith(asPerson);
    expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(1)))).status).toBe(201);
    await publish(app, 2);
    expect((await call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[1] })).status).toBe(200);
    const approved = await call(app, 'POST', `/store-drivers/graph/releases/${shas[0]}/approvals`, person, reviewed(0));
    expect(approved.status).toBe(201);
    expect(await approved.json()).toMatchObject({ currentSchema: 1 });
    const current = await call(app, 'POST', `/store-drivers/graph/releases/${shas[1]}/revoke`, person, { reason: 'Stop' });
    expect(current.status).toBe(409);
    expect(await current.text()).toMatch(/is current/);
    scripts.set('substrat-store-graph--canary', shas[0]);
    const back = await call(app, 'POST', `/store-drivers/graph/releases/${shas[0]}/revoke`, person, { reason: 'Stop' });
    expect(back.status, await back.clone().text()).toBe(200);
    expect(scripts.get('substrat-store-graph--canary')).toBe(shas[1]);
    const emergency = await call(app, 'POST', `/store-drivers/graph/releases/${shas[1]}/revoke`, person, { reason: 'Incident', emergency: true });
    expect(emergency.status, await emergency.clone().text()).toBe(200);
    expect(await emergency.json()).toMatchObject({ approval: { revokedEmergency: true } });
  });

  it('refuses a canary move when the current release has no live approval', async () => {
    const app = appWith(asPerson);
    for (const n of [1, 2]) {
      expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(n)))).status).toBe(201);
      expect((await call(app, 'POST', `/store-drivers/graph/releases/${shas[n - 1]}/approvals`, person, reviewed(n - 1))).status).toBe(201);
    }
    expect((await call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[1] })).status).toBe(200);
    scripts.set('substrat-store-graph--canary', shas[0]);
    expect((await call(app, 'POST', `/store-drivers/graph/releases/${shas[1]}/revoke`, person, { reason: 'Withdraw', emergency: true })).status).toBe(200);
    const refused = await call(app, 'POST', `/store-drivers/graph/releases/${shas[0]}/revoke`, person, { reason: 'Withdraw' });
    expect(refused.status).toBe(409);
    expect(scripts.get('substrat-store-graph--canary')).toBe(shas[0]);
    expect(await host.admin.liveStoreDriverApproval(person, 'graph', shas[0]!)).toBeDefined();
  });

  it('pages the revoke walk and restarts when the person, reason or rollout sequence changes', async () => {
    const driver = 'graph';
    const sha256 = shas[0]!;
    await host.admin.recordStoreDriverRelease(person, { driver, sha256, sourceCommit: COMMIT });
    const approval = await host.admin.approveStoreDriverRelease(person, { driver, sha256, ...reviewed(0) });
    await host.admin.registerVertical(person, { slug: 'vb', name: 'vb', source: 'cli' });
    const id = ulid();
    await host.admin.publishVersion(person, {
      id, verticalSlug: 'vb', version: '1.0.0', manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: null, manifestJson: JSON.stringify({ scopeStores: [{ binding: 'GRAPH', driver }] }),
    });
    const reads: string[] = [];
    const walk = (actor: PlatformActorId, reason: string) => runStoreDriverRevoke({
      admin: host.admin, actor, driver, sha256, reason, emergency: false, perRequestWalks: 1,
      readScriptRelease: async (name) => { reads.push(name); return { exists: false }; },
      ensureCanary: async () => undefined,
    });
    expect(await walk(person, 'first')).toMatchObject({ complete: false, remaining: 1 });
    expect(await host.admin.storeDriverRevokeWalk(person, approval.approvalId)).toMatchObject({ cursor: 'va', reason: 'first', rolloutSeq: 0 });
    const another = platformActorId.parse(ulid());
    expect(await walk(another, 'second')).toMatchObject({ complete: false, remaining: 1 });
    expect(await host.admin.storeDriverRevokeWalk(person, approval.approvalId)).toMatchObject({ cursor: 'va', actor: another, reason: 'second' });
    await host.admin.recordStoreDriverRelease(person, { driver, sha256: shas[1]!, sourceCommit: COMMIT });
    const holder = ulid();
    expect(await host.admin.holdStoreDriver(person, { driver, holder, mode: 'exclusive', ttlMs: 60_000 })).toBe(true);
    const row = await host.admin.beginStoreDriverRollout(person, { driver, sha256: shas[1]!, action: 'rollout', holder });
    await host.admin.finishStoreDriverRollout(person, { driver, seq: row.seq, holder, state: 'failed', detail: null });
    await host.admin.releaseStoreDriverHold(person, { driver, holder });
    expect(await walk(another, 'second')).toMatchObject({ complete: false, remaining: 1 });
    expect(await host.admin.storeDriverRevokeWalk(person, approval.approvalId)).toMatchObject({ cursor: 'va', rolloutSeq: row.seq });
    expect(await walk(another, 'second')).toMatchObject({ complete: true, remaining: 0, approval: { revokedAt: expect.any(String) } });
    expect(await host.admin.storeDriverRevokeWalk(person, approval.approvalId)).toBeUndefined();
    expect(reads).toEqual([
      'substrat-store-graph-va', 'substrat-store-graph-va', 'substrat-store-graph-va',
      'substrat-store-graph-vb', 'substrat-store-graph--canary',
    ]);
  });

  it('writes no revoke or cursor progress after the exclusive hold is lost', async () => {
    const driver = 'graph';
    const sha256 = shas[0]!;
    await host.admin.recordStoreDriverRelease(person, { driver, sha256, sourceCommit: COMMIT });
    const approval = await host.admin.approveStoreDriverRelease(person, { driver, sha256, ...reviewed(0) });
    const readScriptRelease = vi.fn(async () => ({ exists: false }));
    const admin = {
      ...host.admin,
      holdStoreDriver: async (...args: Parameters<typeof host.admin.holdStoreDriver>) =>
        args[1].renew ? false : host.admin.holdStoreDriver(...args),
    };
    const stopped = await refusal(runStoreDriverRevoke({
      admin, actor: person, driver, sha256, reason: 'Withdraw', emergency: false,
      readScriptRelease, ensureCanary: async () => undefined,
    }));
    expect(stopped).toMatchObject({ status: 409, message: expect.stringMatching(/hold.*lapsed/) });
    expect(readScriptRelease).not.toHaveBeenCalled();
    expect(await host.admin.liveStoreDriverApproval(person, driver, sha256)).toEqual(approval);
    expect(await host.admin.storeDriverRevokeWalk(person, approval.approvalId)).toBeUndefined();
  });

  it(`pages a rollout past ${ROLLOUT_WALKS_PER_REQUEST} verticals, and a refused caller between posts moves nothing (#2312)`, async () => {
    const fleetSize = ROLLOUT_WALKS_PER_REQUEST + 1;
    for (let i = 1; i < fleetSize; i++) {
      const slug = `vb${String(i).padStart(3, '0')}`;
      await host.admin.registerVertical(person, { slug, name: slug, source: 'cli' });
      const id = ulid();
      await host.admin.publishVersion(person, {
        id, verticalSlug: slug, version: '1.0.0', manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
        manifestJson: JSON.stringify({ scopeStores: [{ binding: 'GRAPH', driver: 'graph' }] }),
      });
    }
    // A fleet that uploads only a script not on the release yet, as the real ensurer does.
    const at = new Map<string, string>();
    const walks: string[] = [];
    const app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      storeDrivers: [registration],
      humanStaffActor: asPerson,
      ensureScopeStores: async ({ vertical, to }) => {
        walks.push(vertical);
        if (at.get(vertical) === to) return { uploaded: 0 };
        at.set(vertical, to!);
        return { uploaded: 1 };
      },
      storeReleases: {
        bytes: storedBytes(bytes),
        ensureCanary: canaryAt('substrat-store-graph--canary'),
        callCanary: canaryStore().call,
      },
    });
    await publish(app, 1);
    const post = async (actor: string) => {
      const res = await call(app, 'POST', '/store-drivers/graph/rollouts', actor, { sha256: shas[0] });
      return { status: res.status, body: (await res.json()) as { complete: boolean; remaining: number; moved: string[] } };
    };
    // Every script moves, 100 uploads a post.
    const remaining: number[] = [];
    for (let i = 0; i < 4; i++) {
      const { status, body } = await post(person);
      expect(status).toBe(body.complete ? 200 : 202);
      remaining.push(body.remaining);
      // A service token between posts is refused, and changes nothing the next post continues from.
      expect((await post(service)).status).toBe(403);
    }
    expect(remaining).toEqual([201, 101, 1, 0]);
    expect(at.size).toBe(fleetSize);
    expect(walks).toHaveLength(fleetSize);
    expect(new Set(walks).size).toBe(fleetSize);
    // Posted again with every script already there, a post walks at most the cap and pauses.
    walks.length = 0;
    expect(await post(person)).toMatchObject({ status: 202, body: { complete: false, remaining: 1, moved: [] } });
    expect(walks).toHaveLength(ROLLOUT_WALKS_PER_REQUEST);
    expect(await post(person)).toMatchObject({ status: 200, body: { complete: true, remaining: 0 } });
    expect(new Set(walks).size).toBe(fleetSize);
  });

  it('stores a bundle by its sha256, refuses one too big, malformed or for an unregistered driver', async () => {
    const app = appWith(asPerson);
    const res = await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(1)));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ release: { sha256: shas[0], sourceCommit: COMMIT, uploadedBy: person } });
    expect([...bytes.keys()]).toEqual([`graph/${shas[0]}`]);
    // The same bundle again is the same release.
    expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(1)))).status).toBe(201);
    expect(bytes.size).toBe(1);

    expect((await call(app, 'PUT', '/store-drivers/nokind/releases', person, wire(bundle(1)))).status).toBe(403);
    const big = await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(1)), { 'content-length': String(3 * STORE_RELEASE_MAX_BYTES) });
    expect(big.status).toBe(413);
    const vendored = wire(bundle(1));
    vendored.modules.push({ name: 'six.py', contentBase64: btoa('x') });
    expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, vendored)).status).toBe(422);
    expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, { ...wire(bundle(1)), releaseId: 'x' })).status).toBe(422);
  });

  it('reports pinned and approved, and the status pins, from the live approvals (RFC §5 step 3)', async () => {
    const app = appWith(asPerson);
    const upload = async () => (await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(1)))).json();
    const pins = async () => (await (await call(app, 'GET', '/store-drivers/graph', person)).json()).pins;
    expect(await upload()).toMatchObject({ pinned: false, approved: false });
    expect(await pins()).toEqual([]);
    expect((await call(app, 'POST', `/store-drivers/graph/releases/${shas[0]}/approvals`, person, reviewed(0))).status).toBe(201);
    expect(await upload()).toMatchObject({ pinned: true, approved: true });
    expect(await pins()).toEqual([{ sha256: shas[0], sourceCommit: COMMIT, schema: 0, foundation: null }]);
    expect((await call(app, 'POST', `/store-drivers/graph/releases/${shas[0]}/revoke`, person, { reason: 'Withdraw', emergency: true })).status).toBe(200);
    expect(await upload()).toMatchObject({ pinned: false, approved: false });
    expect(await pins()).toEqual([]);
  });

  it('rolls out only a stored, approved release', async () => {
    const app = appWith(asPerson);
    expect((await call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[0] })).status).toBe(404);
    await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(1)));
    const unapproved = await call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[0] });
    expect(unapproved.status).toBe(422);
    expect(await unapproved.text()).toMatch(/no live approval/);
    expect(moves).toEqual([]);
  });

  describe('the first-rollout attestation gate, on every control plane (approval RFC §5 step 5)', () => {
    beforeAll(() => {
      attestInSetup = false;
    });
    afterAll(() => {
      attestInSetup = true;
    });

    it('refuses a first rollout until a person attested the registering deploy under this registration (RFC §5 step 5)', async () => {
      const app = appWith(asPerson);
      await publish(app, 1);
      const attest = (after: Record<string, unknown>) =>
        host.admin.recordStoreDriverRebuildRun(person, { driver: 'graph', outcome: 'done', walked: [], uploaded: [], ...after });
      const roll = (n: number) => call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[n - 1] });
      const digest = await storeDriverRegistrationDigest(registration);
      // None of these is this registration's attestation: a plain run, one from a control plane that
      // recorded no digest, one made under another isolation basis, and one for another driver.
      await attest({});
      await attest({ deployFinished: true });
      await attest({ deployFinished: true, registrationDigest: await storeDriverRegistrationDigest({ driver: 'graph', isolationBasis: { kind: 'decisionRecord', decisionRecord: 'D-67' } }) });
      await attest({ driver: 'other', deployFinished: true, registrationDigest: digest });
      const refused = await roll(1);
      expect(refused.status).toBe(409);
      expect(await refused.text()).toMatch(/store-driver rebuild --driver graph --deploy-finished/);
      expect(moves).toEqual([]);
      expect((await host.admin.storeDriverState(person, 'graph')).rollouts).toEqual([]);
      // The attestation itself opens it; a later rollout, with a release current, is not judged again.
      await attest({ deployFinished: true, registrationDigest: digest });
      expect((await roll(1)).status).toBe(200);
      expect(moves).toEqual(['va:1']);
      await publish(app, 2);
      // It reads the registration the current release was rolled out under, finds this one, and
      // reads no attestation: with attestations unreadable, it still moves.
      const spy = vi.spyOn(host.admin, 'storeDriverAttestation').mockRejectedValue(new Error('directory unavailable'));
      expect((await roll(2)).status).toBe(200);
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    /** The same driver registered on a decision record that lifts D-63's isolation sentence: another basis. */
    const LIFTED: StoreDriverRegistration = { ...GRAPH, isolationBasis: { kind: 'decisionRecord', decisionRecord: 'D-67' }, verticals: ['va'] };
    const attestUnder = (r: StoreDriverRegistration) => attestDeploy(host.admin, person, r);
    const rollTo = (app: ReturnType<typeof createControlPlaneApi>, n: number) => call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[n - 1] });

    it('re-arms after a deploy changes the isolation basis; a rollback does not stand in, and an earlier attestation does not count again', async () => {
      const onA = appWith(asPerson);
      const onB = appWith(asPerson, [LIFTED]);
      await publish(onA, 2);
      await publish(onA, 3);
      await attestUnder(registration);
      expect((await rollTo(onA, 2)).status).toBe(200);
      expect((await rollTo(onA, 3)).status).toBe(200);
      // Under the other basis: a rollback is not judged, and its good end does not open rollouts.
      expect((await call(onB, 'POST', '/store-drivers/graph/rollback', person)).status).toBe(200);
      const rearmed = await rollTo(onB, 3);
      expect(rearmed.status).toBe(409);
      expect(await rearmed.text()).toMatch(/changed which of its releases it admits.*--deploy-finished/);
      await attestUnder(LIFTED);
      expect((await rollTo(onB, 3)).status).toBe(200);
      // Back under the first basis: its attestation predates the rollout made under the other one.
      expect((await rollTo(onA, 2)).status).toBe(409);
      await attestUnder(registration);
      expect((await rollTo(onA, 2)).status).toBe(200);
      expect(moves).toEqual(['va:2', 'va:3', 'va:2', 'va:3', 'va:2']);
    });

    it('reports on the status read the verdict the gate acts on: first, attested, not judged, basis changed, not found', async () => {
      const onA = appWith(asPerson);
      const onB = appWith(asPerson, [LIFTED]);
      await publish(onA, 2);
      await publish(onA, 3);
      /** Read the status, then post the rollout: the status says beforehand whether the gate refuses. */
      const agree = async (app: ReturnType<typeof createControlPlaneApi>, n: number) => {
        const status = await call(app, 'GET', '/store-drivers/graph', person);
        expect(status.status).toBe(200);
        const verdict = ((await status.json()) as { deployAttestation: { enforced: boolean; judged: boolean; reason: string | null; attestation: { actor: string } | null } }).deployAttestation;
        const posted = await rollTo(app, n);
        expect(posted.status === 409, JSON.stringify(verdict)).toBe(verdict.judged && verdict.attestation === null);
        expect([200, 409]).toContain(posted.status);
        return verdict;
      };
      expect(await agree(onA, 2)).toEqual({ enforced: true, registrationDigest: await storeDriverRegistrationDigest(registration), judged: true, reason: 'first', attestation: null });
      await attestUnder(registration);
      expect(await agree(onA, 2)).toMatchObject({ judged: true, reason: 'first', attestation: { actor: person } });
      expect(await agree(onA, 3)).toMatchObject({ judged: false, reason: null, attestation: null });
      expect(await agree(onB, 2)).toMatchObject({ judged: true, reason: 'basisChanged', attestation: null });
      await attestUnder(LIFTED);
      expect(await agree(onB, 2)).toMatchObject({ judged: true, reason: 'basisChanged', attestation: { actor: person } });
      // A record that holds no row: the good rollout's, then the attestation's too.
      const rollouts = vi.spyOn(host.admin, 'storeDriverGoodRollout').mockResolvedValue(null);
      expect(await agree(onB, 3)).toMatchObject({ judged: true, reason: 'notFound', attestation: { actor: person } });
      const attestations = vi.spyOn(host.admin, 'storeDriverAttestation').mockResolvedValue(null);
      expect(await agree(onB, 2)).toMatchObject({ judged: true, reason: 'notFound', attestation: null });
      rollouts.mockRestore();
      attestations.mockRestore();
    });

    it('judges a rollout whose last good rollout is not among the rows it reads (fails closed)', async () => {
      const app = appWith(asPerson);
      await publish(app, 2);
      await attestUnder(registration);
      expect((await rollTo(app, 2)).status).toBe(200);
      await publish(app, 3);
      // Attestations hidden, the rollout row found: not judged.
      const attestations = vi.spyOn(host.admin, 'storeDriverAttestation').mockResolvedValue(null);
      expect((await rollTo(app, 3)).status).toBe(200);
      // The good rollout's record hidden too: judged, and with no attestation in sight, refused.
      const rollouts = vi.spyOn(host.admin, 'storeDriverGoodRollout').mockResolvedValue(null);
      expect((await rollTo(app, 2)).status).toBe(409);
      attestations.mockRestore();
      rollouts.mockRestore();
    });

    it('reads the newest attestation from its own record, however many runs followed it, and refuses (503) a record it cannot read', async () => {
      const find = (newerThan?: string) => findStoreDriverDeployAttestation({ admin: host.admin, actor: person, registration, ...(newerThan === undefined ? {} : { newerThan }) });
      const registrationDigest = await storeDriverRegistrationDigest(registration);
      await host.admin.recordStoreDriverRebuildRun(person, { driver: 'graph', outcome: 'done', walked: [], uploaded: [], deployFinished: true, registrationDigest });
      const [attested] = await host.admin.auditLog(person, { action: 'rebuildStoreDriver', order: 'desc', limit: 1 });
      for (let i = 0; i < 3; i++) await host.admin.recordStoreDriverRebuildRun(person, { driver: 'graph', outcome: 'done', walked: [], uploaded: [] });
      expect(await find()).toEqual({ actor: person, at: attested!.at, registrationDigest });
      // Only an attestation written after `newerThan` counts.
      expect(await find(attested!.id)).toBeUndefined();
      const broken = { ...host.admin, storeDriverAttestation: async () => { throw new Error('directory unavailable'); } } as typeof host.admin;
      await expect(findStoreDriverDeployAttestation({ admin: broken, actor: person, registration })).rejects.toMatchObject({ status: 503 });
      const { storeDriverAttestation: _absent, ...without } = host.admin;
      await expect(findStoreDriverDeployAttestation({ admin: without as typeof host.admin, actor: person, registration })).rejects.toMatchObject({ status: 501 });
    });

    it('keeps the gate where it was once the admin log no longer holds the attestation or the good rollout (K-70)', async () => {
      const app = appWith(asPerson);
      await publish(app, 2);
      await publish(app, 3);
      await attestUnder(registration);
      expect((await rollTo(app, 2)).status).toBe(200);
      const before = await (await call(app, 'GET', '/store-drivers/graph', person)).json();
      // The window prunes the rows the gate used to read; the records keep what it needs.
      const directory = new Database(join(dir, '_directory.sqlite'));
      const pruned = directory.prepare(`DELETE FROM _substrat_admin_log WHERE action IN ('rebuildStoreDriver', 'rollOutStoreDriver', 'rollBackStoreDriver')`).run();
      directory.close();
      expect(pruned.changes).toBeGreaterThan(0);
      expect(await host.admin.auditLog(person, { action: ['rebuildStoreDriver', 'rollOutStoreDriver'] })).toEqual([]);
      expect(await (await call(app, 'GET', '/store-drivers/graph', person)).json()).toEqual(before);
      expect((await rollTo(app, 3)).status).toBe(200);
      expect(moves).toEqual(['va:2', 'va:3']);
    });
  });

  it('never moves below the stored foundation, at an unchanged schema (#3175)', async () => {
    const app = appWith(asPerson);
    const approve = (n: number, foundation: number) =>
      call(app, 'POST', `/store-drivers/graph/releases/${shas[n - 1]}/approvals`, person, { ...reviewed(0), foundation });
    for (const n of [1, 2]) {
      foundations.set(shas[n - 1]!, n);
      expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(n)))).status).toBe(201);
      const approved = await approve(n, n);
      expect(approved.status).toBe(201);
      // The approver sees the release's foundation beside the current good one.
      expect(await approved.json()).toMatchObject({ approval: { foundation: n }, currentFoundation: n === 1 ? null : 1 });
      expect((await call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[n - 1] })).status).toBe(200);
    }
    expect(moves).toEqual(['va:1', 'va:2']);
    // 2 → 1 lowers the foundation (2 to 1), though both are schema 0: refused either way, nothing moves.
    const below = await call(app, 'POST', '/store-drivers/graph/rollback', person);
    expect(below.status).toBe(409);
    expect(await below.text()).toMatch(/foundation 1, below the current release's 2/);
    expect((await call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[0] })).status).toBe(409);
    expect(moves).toEqual(['va:1', 'va:2']);
    // A release whose code reports a foundation other than its approval's fails its canary.
    foundations.set(shas[2]!, 2);
    expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(3)))).status).toBe(201);
    expect((await approve(3, 3)).status).toBe(201);
    const canaried = await call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[2] });
    expect(canaried.status).toBe(502);
    expect(await canaried.text()).toMatch(/reports foundation 2, and the approval records 3/);
    expect(moves).toEqual(['va:1', 'va:2']);
  });

  it('rolls back to the immediately previous good release, and never below the stored schema', async () => {
    const app = appWith(asPerson);
    for (const n of [1, 2, 3]) {
      await publish(app, n);
      expect((await call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[n - 1] })).status).toBe(200);
    }
    expect(moves).toEqual(['va:1', 'va:2', 'va:3']);
    const back = await call(app, 'POST', '/store-drivers/graph/rollback', person);
    expect(back.status).toBe(200);
    expect(await back.json()).toMatchObject({ rollout: { action: 'rollback', sha256: shas[1], previousGoodSha256: shas[0] } });
    expect(moves.at(-1)).toBe('va:2');
    // 2 → 1 would lower the schema (1 to 0): refused, and nothing moves.
    const below = await call(app, 'POST', '/store-drivers/graph/rollback', person);
    expect(below.status).toBe(409);
    expect(await below.text()).toMatch(/schema 0, below the current release's 1/);
    // So is a rollout to it.
    expect((await call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[0] })).status).toBe(409);
    expect(moves.at(-1)).toBe('va:2');
    const view = await (await call(app, 'GET', '/store-drivers/graph', person)).json();
    expect(view.current).toMatchObject({ sha256: shas[1], previousGoodSha256: shas[0] });
    expect(view.rollouts.map((r: { action: string; state: string }) => `${r.action}:${r.state}`)).toEqual([
      'rollout:good',
      'rollout:good',
      'rollout:good',
      'rollback:good',
    ]);
  });

  it('rolls back after a diverged rollout onto the current release, never past it', async () => {
    const app = appWith(asPerson);
    // A second vertical, so a rollout can reach one and fail at the other.
    await host.admin.registerVertical(person, { slug: 'vb', name: 'vb', source: 'cli' });
    const id = ulid();
    await host.admin.publishVersion(person, {
      id, verticalSlug: 'vb', version: '1.0.0', manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: null, manifestJson: JSON.stringify({ scopeStores: [{ binding: 'GRAPH', driver: 'graph' }] }),
    });
    for (const n of [1, 2, 3]) await publish(app, n);
    expect((await call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[1] })).status).toBe(200);
    // 2 and 3 are both schema 1, so this is not the schema rule: vb's upload of 3 fails, and so
    // does va's return to 2. The rollout ends diverged, va on 3 and vb on 2.
    failMoves.add('vb:3');
    failMoves.add('va:2');
    expect((await call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[2] })).status).toBe(502);
    const view = async () => (await call(app, 'GET', '/store-drivers/graph', person)).json();
    expect((await view()).rollouts.at(-1).state).toBe('diverged');
    // Undoing it goes back onto 2, the release the fleet was healthy on, not to 2's previous one.
    expect((await view()).rollbackTarget).toBe(shas[1]);
    failMoves.clear();
    moves.length = 0;
    const back = await call(app, 'POST', '/store-drivers/graph/rollback', person);
    expect(back.status, await back.clone().text()).toBe(200);
    expect(await back.json()).toMatchObject({ rollout: { action: 'rollback', sha256: shas[1], state: 'good' } });
    expect(moves).toEqual(['va:2', 'vb:2']);
    // The diverged attempt changed nothing about where a rollback from 2 goes: 2 was the first.
    expect((await view())).toMatchObject({ current: { sha256: shas[1], previousGoodSha256: null }, rollbackTarget: null });
  });

  it('takes a write as JSON only, and never from another origin', async () => {
    const app = appWith(asPerson);
    const write = (headers: Record<string, string>) =>
      app.request('/store-drivers/graph/rollback', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: person, ...headers } });
    // A form or a beacon cannot set application/json without a preflight.
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      expect((await write({ 'content-type': type })).status, type).toBe(415);
    }
    expect((await write({})).status).toBe(415);
    const json = { 'content-type': 'application/json' };
    expect((await write({ ...json, origin: 'https://evil.example' })).status).toBe(403);
    expect((await write({ ...json, 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await write({ ...json, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    // The twins: the CLI sends neither header; the console is the same origin. Both reach the
    // route, which answers that there is nothing to roll back to.
    expect((await write(json)).status).toBe(409);
    expect((await write({ ...json, origin: 'http://localhost', 'sec-fetch-site': 'same-origin' })).status).toBe(409);
    // The upload is held to the same rule.
    const put = await app.request('/store-drivers/graph/releases', { method: 'PUT', headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'text/plain' }, body: JSON.stringify(wire(bundle(1))) });
    expect(put.status).toBe(415);
    expect(bytes.size).toBe(0);
  });

  it('refuses a body that streams past the cap, and a bundle whose modules decode past 10 MiB', async () => {
    const app = appWith(asPerson);
    const chunk = new Uint8Array(1024 * 1024).fill(0x20);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ < 20) controller.enqueue(chunk);
        else controller.close();
      },
    });
    const streamed = await app.request(
      new Request('http://localhost/store-drivers/graph/releases', {
        method: 'PUT',
        headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' },
        body: stream,
        duplex: 'half',
      } as RequestInit),
    );
    expect(streamed.status).toBe(413);
    // Under the request cap as base64, over the module cap once decoded.
    const big = { ...wire(bundle(1)), modules: [{ name: 'driver_graph/store.py', contentBase64: btoa(' '.repeat(STORE_RELEASE_MAX_BYTES + 3)) }] };
    const decoded = await call(app, 'PUT', '/store-drivers/graph/releases', person, big);
    expect(decoded.status).toBe(413);
    expect(await decoded.text()).toMatch(/at most 10485760 module bytes/);
    expect(bytes.size).toBe(0);
  });

  it('holds a paused rollback whose target was revoked until a person approves it again', async () => {
    const app = appWith(asPerson);
    for (const n of [1, 2, 3]) await publish(app, n);
    for (const n of [2, 3]) expect((await call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[n - 1] })).status).toBe(200);
    // A rollback to 2 that paused part way (written directly: one batch here is 100 verticals).
    const holder = ulid();
    expect(await host.admin.holdStoreDriver(person, { driver: 'graph', holder, mode: 'exclusive', ttlMs: 60_000 })).toBe(true);
    const row = await host.admin.beginStoreDriverRollout(person, { driver: 'graph', sha256: shas[1]!, action: 'rollback', holder });
    await host.admin.finishStoreDriverRollout(person, { driver: 'graph', seq: row.seq, holder, state: 'paused', detail: null });
    await host.admin.releaseStoreDriverHold(person, { driver: 'graph', holder });
    // 2 is revoked in an emergency (the walk would refuse: va may run it).
    expect((await call(app, 'POST', `/store-drivers/graph/releases/${shas[1]}/revoke`, person, { reason: 'Incident', emergency: true })).status).toBe(200);
    const back = await call(app, 'POST', '/store-drivers/graph/rollback', person);
    expect(back.status).toBe(422);
    expect(await back.text()).toMatch(/no live approval/);
    const forward = await call(app, 'POST', '/store-drivers/graph/rollouts', person, { sha256: shas[2] });
    expect(forward.status).toBe(409);
    expect(await forward.text()).toMatch(/is part way through; post the rollback again/);
    // The way out: a person approves 2 again, with the facts its first approval fixed.
    expect((await call(app, 'POST', `/store-drivers/graph/releases/${shas[1]}/approvals`, person, reviewed(1))).status).toBe(201);
    const reapproved = await call(app, 'POST', '/store-drivers/graph/rollback', person);
    expect(reapproved.status, await reapproved.clone().text()).toBe(200);
    expect(await reapproved.json()).toMatchObject({ rollout: { action: 'rollback', sha256: shas[1], state: 'good' } });
  });

  it('answers 501 when this control plane keeps no releases', async () => {
    const app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), storeDrivers: [registration], humanStaffActor: asPerson });
    expect((await call(app, 'PUT', '/store-drivers/graph/releases', person, wire(bundle(1)))).status).toBe(501);
  });
});

describe('the real ensurer holds every move to the schema a script runs (#2300)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const person = platformActorId.parse(ulid());
  const text = (s: string) => new TextEncoder().encode(s);
  const bundle = (n: number) => ({
    sourceCommit: COMMIT,
    entry: 'driver_graph/store.py',
    modules: [
      { name: 'driver_graph/store.py', content: text(`class Store:\n    v = ${n}\n`) },
      { name: 'driver_graph/substrat_canary.json', content: FIXTURE_BYTES },
    ],
  });
  const wire = (b: ReturnType<typeof bundle>) => ({
    sourceCommit: b.sourceCommit,
    entry: b.entry,
    modules: b.modules.map((m) => ({ name: m.name, contentBase64: btoa(String.fromCharCode(...m.content)) })),
  });
  /** Cloudflare as the ensurer reaches it: each script's bindings, and PUTs that may fail. */
  const scripts = new Map<string, { name: string; text?: string }[]>();
  const failPut = new Set<string>();
  const release = (script: string) => scripts.get(script)?.find((b) => b.name === STORE_RELEASE_VAR)?.text;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-store-schema-'));
    host = new SqliteScopeHost({ dir });
    await attestDeploy(host.admin, person);
    scripts.clear();
    failPut.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { method?: string; body?: FormData }) => {
        const script = decodeURIComponent(url.split('/scripts/')[1]!.split('/')[0]!);
        if (url.endsWith('/settings')) {
          const bindings = scripts.get(script);
          return bindings ? Response.json({ result: { bindings } }) : new Response('{}', { status: 404 });
        }
        if (failPut.has(script)) return new Response('{}', { status: 500 });
        scripts.set(script, JSON.parse(await (init!.body!.get('metadata') as File).text()).bindings);
        return new Response('{}', { status: 200 });
      }),
    );
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses a rollout target with no canary fixture before it puts the canary script (#2814)', async () => {
    const keys = { caller: (await generateScopeStoreKeyPair()).publicKey, platform: (await generateScopeStoreKeyPair()).publicKey };
    const ensurerFor = async (release: ReturnType<typeof bundle>) => {
      const sha256 = await storeDriverReleaseDigest(release);
      const approval = {
        approvalId: ulid(), driver: 'graph', sha256, sourceCommit: COMMIT, approvedBy: person, approvedAt: '2026-11-04T00:00:00.000Z',
        ...reviewed(0), revokedBy: null, revokedAt: null, revokedReason: null, revokedEmergency: null,
      };
      const ensure = createStoreCanaryEnsurer({
        accountId: 'a', namespace: 'n', apiToken: 't', callerPublicKeys: [keys.caller], platformPublicKeys: [keys.platform], drivers: [GRAPH],
        loadRelease: async () => ({ ...release, sha256 }),
        approvals: { registration: GRAPH, records: [approval] },
      });
      return () => ensure({ driver: 'graph', to: sha256 });
    };
    const bare = { ...bundle(1), modules: bundle(1).modules.filter((m) => !m.name.endsWith('substrat_canary.json')) };
    expect(await refusal((await ensurerFor(bare))())).toMatchObject({ status: 422, message: expect.stringMatching(/ships no canary fixture/) });
    expect(scripts.has('substrat-store-graph--canary')).toBe(false);
    // The same release with its fixture is put, and the fixture handed back.
    expect(await (await ensurerFor(bundle(1)))()).toMatchObject({ uploaded: true, fixture: FIXTURE_BYTES });
    expect(release('substrat-store-graph--canary')).toBe(await storeDriverReleaseDigest(bundle(1)));
  });

  it('refuses to move a script below the foundation it runs, at an unchanged schema (#3175)', async () => {
    const [s1, s2] = [await storeDriverReleaseDigest(bundle(1)), await storeDriverReleaseDigest(bundle(2))];
    const keys = { caller: (await generateScopeStoreKeyPair()).publicKey, platform: (await generateScopeStoreKeyPair()).publicKey };
    const approval = (sha256: string, foundation: number) => ({
      approvalId: ulid(), driver: 'graph', sha256, sourceCommit: COMMIT, approvedBy: person, approvedAt: '2026-11-27T00:00:00.000Z',
      ...reviewed(0), foundation, revokedBy: null, revokedAt: null, revokedReason: null, revokedEmergency: null,
    });
    const ensure = createScopeStoreEnsurer({
      accountId: 'a', namespace: 'n', apiToken: 't', callerPublicKeys: [keys.caller], platformPublicKeys: [keys.platform], drivers: [GRAPH],
      loadRelease: async ({ sha256 }) => (sha256 === s1 ? { ...bundle(1), sha256: s1 } : { ...bundle(2), sha256: s2 }),
      approvals: { registration: GRAPH, records: [approval(s1, 1), approval(s2, 2)] },
    });
    // va's script runs 2, whose objects may already hold foundation 2.
    scripts.set('substrat-store-graph-va', [{ name: STORE_RELEASE_VAR, text: s2 }]);
    expect(await refusal(ensure({ vertical: 'va', stores: [{ binding: 'GRAPH', driver: 'graph' }], to: s1 }))).toMatchObject({
      status: 409,
      message: expect.stringMatching(/runs foundation 2; release .* has foundation 1, and a script never moves to a lower one/),
    });
    expect(release('substrat-store-graph-va')).toBe(s2);
  });

  it('refuses to undo a diverged schema raise by re-posting the lower release', async () => {
    const [s1, s2] = [await storeDriverReleaseDigest(bundle(1)), await storeDriverReleaseDigest(bundle(2))];
    const registration = GRAPH;
    for (const slug of ['va', 'vb']) {
      await host.admin.registerVertical(person, { slug, name: slug, source: 'cli' });
      const id = ulid();
      await host.admin.publishVersion(person, {
        id, verticalSlug: slug, version: '1.0.0', manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: null, manifestJson: JSON.stringify({ scopeStores: [{ binding: 'GRAPH', driver: 'graph' }] }),
      });
    }
    const keys = { caller: (await generateScopeStoreKeyPair()).publicKey, platform: (await generateScopeStoreKeyPair()).publicKey };
    const ensurerOptions = { accountId: 'a', namespace: 'n', apiToken: 't', callerPublicKeys: [keys.caller], platformPublicKeys: [keys.platform], drivers: [registration] };
    const bytes = new Map<string, Uint8Array>();
    const app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      storeDrivers: [registration],
      humanStaffActor: async () => person,
      ensureScopeStores: ({ loadRelease, approvals, ...input }) => createScopeStoreEnsurer({ ...ensurerOptions, loadRelease, approvals })(input),
      storeReleases: {
        bytes: storedBytes(bytes),
        ensureCanary: ({ loadRelease, approvals, ...input }) => createStoreCanaryEnsurer({ ...ensurerOptions, loadRelease, approvals })(input),
        callCanary: canaryStore().call,
      },
    });
    const call = (method: string, path: string, body?: unknown) =>
      app.request(path, {
        method,
        headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    for (const [n, sha256] of [[1, s1], [2, s2]] as const) {
      expect((await call('PUT', '/store-drivers/graph/releases', wire(bundle(n)))).status).toBe(201);
      expect((await call('POST', `/store-drivers/graph/releases/${sha256}/approvals`, reviewed(n - 1))).status).toBe(201);
    }
    expect((await call('POST', '/store-drivers/graph/rollouts', { sha256: s1 })).status).toBe(200);
    // 1 → 2 raises the schema; vb's upload fails, va has moved and cannot go back: diverged.
    failPut.add('substrat-store-graph-vb');
    expect((await call('POST', '/store-drivers/graph/rollouts', { sha256: s2 })).status).toBe(502);
    expect(release('substrat-store-graph-va')).toBe(s2);
    failPut.clear();
    // A push of either vertical meanwhile rebuilds its script at the release it runs: va stays on
    // 2, vb on 1. The schema rule refuses moves, and a push makes none.
    const push = createScopeStoreEnsurer({
      ...ensurerOptions,
      loadRelease: storedReleaseLoader({ admin: host.admin, actor: person, bytes: storedBytes(bytes) }),
      approvals: await readStoreDriverApprovals(host.admin, person, registration),
    });
    for (const vertical of ['va', 'vb']) await push({ vertical, stores: [{ binding: 'GRAPH', driver: 'graph' }] });
    expect([release('substrat-store-graph-va'), release('substrat-store-graph-vb')]).toEqual([s2, s1]);
    // Re-posting the current release would move va from schema 1 back to 0: the ensurer refuses.
    const back = await call('POST', '/store-drivers/graph/rollouts', { sha256: s1 });
    expect(back.status).toBe(409);
    expect(await back.text()).toMatch(/runs schema 1; release .* has schema 0.*converge it forward: post that rollout again/);
    expect(release('substrat-store-graph-va')).toBe(s2);
    // A rollback, which now converges on the current release, meets the same rule.
    expect((await call('POST', '/store-drivers/graph/rollback')).status).toBe(409);
    expect(release('substrat-store-graph-va')).toBe(s2);
    // The way forward is forward: rolling out 2 again converges both.
    expect((await call('POST', '/store-drivers/graph/rollouts', { sha256: s2 })).status).toBe(200);
    expect([release('substrat-store-graph-va'), release('substrat-store-graph-vb')]).toEqual([s2, s2]);
  });
});

describe('a Python release may carry python_modules (#2390)', () => {
  const commit = 'b'.repeat(40);
  const b64 = (text: string) => btoa(text);
  const body = (modules: { name: string; contentBase64: string }[], entry = 'driver_graph/store.py') => ({
    sourceCommit: commit,
    entry,
    modules,
  });
  const py = (name: string) => ({ name, contentBase64: b64('class Store: pass\n') });

  it('accepts a vendored .py, a data file and a nested package', () => {
    const decoded = decodeStoreDriverRelease(
      body([
        py('driver_graph/store.py'),
        py('python_modules/six.py'),
        { name: 'python_modules/vendor_probe/payload.txt', contentBase64: b64('payload-ok') },
        py('python_modules/vendor_probe/nested/mod.py'),
      ]),
    );
    expect(decoded.modules.map((m) => m.name)).toEqual([
      'driver_graph/store.py',
      'python_modules/six.py',
      'python_modules/vendor_probe/payload.txt',
      'python_modules/vendor_probe/nested/mod.py',
    ]);
  });

  it.each([
    ['workers', 'python_modules/workers/__init__.py'],
    ['js', 'python_modules/js/ffi.py'],
    ['pyodide', 'python_modules/pyodide/ffi.py'],
    ['a driver_ prefix', 'python_modules/driver_other/x.py'],
    ['a substrat_ prefix', 'python_modules/substrat_store/x.py'],
    ['a climb', 'python_modules/../x.py'],
    ['a backslash', 'python_modules\\six.py'],
    ['an absolute path', '/python_modules/six.py'],
    ['a path file', 'python_modules/pkg/extra.pth'],
    ['pyvenv.cfg', 'python_modules/pyvenv.cfg'],
    ['a sync marker', 'python_modules/pkg/marker.synced'],
    // The CLI skips these two where pywrangler writes them; the upload refuses them all the same.
    ["the installer's sync marker", 'python_modules/.synced'],
    ['the runtime SDK', 'python_modules/_workers_sdk_patch_loader.py'],
  ])('refuses %s', (_label, name) => {
    expect(() => decodeStoreDriverRelease(body([py('driver_graph/store.py'), py(name)]))).toThrow(ControlPlaneError);
    try {
      decodeStoreDriverRelease(body([py('driver_graph/store.py'), py(name)]));
    } catch (e) {
      expect(e).toMatchObject({ status: 422, message: expect.stringMatching(/may not ship/) });
    }
  });

  it('refuses a duplicate and a release over the module cap; the byte cap stays 10 MiB', () => {
    expect(() => decodeStoreDriverRelease(body([py('driver_graph/store.py'), py('driver_graph/store.py')]))).toThrow(/twice/);
    const modules = [py('driver_graph/store.py')];
    for (let i = 0; i < STORE_RELEASE_MAX_MODULES; i++) modules.push(py(`python_modules/m${i}.py`));
    try {
      decodeStoreDriverRelease(body(modules));
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({ status: 422, message: expect.stringMatching(/not a store driver release/) });
    }
    expect(STORE_RELEASE_MAX_BYTES).toBe(10 * 1024 * 1024);
  });

  it('counts only code toward the module cap: data files beside the most code modules are admitted (D-68)', () => {
    const modules = [py('driver_graph/store.py')];
    for (let i = 1; i < STORE_RELEASE_MAX_MODULES; i++) modules.push(py(`python_modules/m${i}.py`));
    for (let i = 0; i < 700; i++) modules.push({ name: `python_modules/tzdata/zoneinfo/Zone${i}`, contentBase64: b64('TZif') });
    expect(decodeStoreDriverRelease(body(modules)).modules).toHaveLength(STORE_RELEASE_MAX_MODULES + 700);
    // Bytecode and a compiled extension are code: either one more is over the cap.
    for (const name of ['python_modules/hidden.pyc', 'python_modules/hidden.cpython-313-wasm32-emscripten.so']) {
      try {
        decodeStoreDriverRelease(body([...modules, py(name)]));
        expect.unreachable();
      } catch (e) {
        expect(e).toMatchObject({ status: 422, message: expect.stringMatching(/at most 1000 code modules/) });
      }
    }
    // Files of any kind are capped too, so an upload cannot carry an unbounded list of names.
    const crowded = [py('driver_graph/store.py')];
    for (let i = 1; i <= STORE_RELEASE_MAX_FILES; i++) crowded.push({ name: `python_modules/data/f${i}`, contentBase64: '' });
    try {
      decodeStoreDriverRelease(body(crowded));
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({ status: 422, message: expect.stringMatching(/not a store driver release/) });
    }
  });
});

describe('a move never lowers a fact a store may already hold (D-65, #3175)', () => {
  it('judges the schema first, then the foundation, and a foundation left out as below any stated one', () => {
    const at = (schema: number, foundation: number | null) => ({ schema, foundation });
    const cases: [target: ReturnType<typeof at>, running: ReturnType<typeof at>, lowered: ReturnType<typeof loweredFactOf>][] = [
      [at(1, 5), at(1, 5), null],
      [at(2, 6), at(1, 5), null],
      // A driver with no foundation, and an approval from before the field: nothing to lower.
      [at(1, null), at(1, null), null],
      [at(1, 3), at(1, null), null],
      [at(0, 9), at(1, 5), { fact: 'schema', from: 1, to: 0 }],
      [at(1, 4), at(1, 5), { fact: 'foundation', from: 5, to: 4 }],
      // Its objects already carry foundation 5; code that states none cannot be judged to read them.
      [at(1, null), at(1, 5), { fact: 'foundation', from: 5, to: null }],
    ];
    for (const [target, running, lowered] of cases) expect(loweredFactOf(target, running), JSON.stringify([target, running])).toEqual(lowered);
  });
});
