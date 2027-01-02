/**
 * The rows `signed-arguments.test.ts` holds the supervisor to: for each held method, the signed door call,
 * the arguments that call asks for, and one change per compared field (see that file).
 */
import { entityObjectRef, jsonTables } from '@substrat-run/contracts';
import { recordedOffFromWire, type SwitchCarryWire } from '@substrat-run/kernel';
import { CELLS, post, type Call } from './signed-support.js';

export type Args = unknown[];

export interface Row {
  readonly method: string;
  /** The door call as the control plane signs it, for scope `s` of tenant `t`. */
  readonly call: (t: string, s: string) => Call;
  /** The arguments that call asks for. */
  readonly args: (t: string, s: string) => Args;
  /** One change per compared field of the signed call, each answering the arguments with that field changed. */
  readonly vary: Readonly<Record<string, (args: Args, t: string, s: string) => Args | { readonly call: Call; readonly args?: Args }>>;
  /**
   * What the supervisor leaves free, by path into the arguments (`3.tenantId`), each with its reason: the suite
   * changes every other leaf of the baseline arguments once, so a compared field nobody names here is held or the
   * row fails. A path ending in `+` leaves a key nobody listed under it free (the app's own role repair).
   */
  readonly free?: Readonly<Record<string, string>>;
}

/**
 * The arguments the door derives from what is signed rather than copies (`stamp=1` becomes `stamp: true`, the
 * tenant becomes `provisionedFor`, the wire's switch-off arrays become the carried switch-off), by path. A free
 * entry's value is checked against the signed text, which finds a copied value and cannot find a derived one, so
 * a free entry over one of these is refused by name.
 */
export const DERIVED_ARGUMENTS: readonly RegExp[] = [/^1\.stamp$/, /^2\.(markCopy|provisionedFor)$/, /^2\.switchOff\.(?!at$)/];

export const get = (target: (s: string) => string) => (_t: string, s: string): Call => ({ method: 'GET', target: target(s) });
export const posted = (target: string, body: (t: string, s: string) => Record<string, unknown>) => (t: string, s: string): Call => post(target, body(t, s));
export const at = (args: Args, index: number, value: unknown): Args => args.map((a, i) => (i === index ? value : a));
export const within = (args: Args, index: number, key: string, value: unknown): Args =>
  at(args, index, { ...(args[index] as object), ...(value === undefined ? {} : { [key]: value }), ...(value === undefined ? { [key]: undefined } : {}) });
export const without = (args: Args, index: number, key: string): Args => {
  const { [key]: _gone, ...rest } = args[index] as Record<string, unknown>;
  return at(args, index, rest);
};

const TABLE = { name: 'notes', ddl: 'CREATE TABLE notes (id TEXT)', columns: ['id'], rows: [] };
const OTHER_TABLE = { ...TABLE, name: 'other' };
const WHEN = '2026-01-01T00:00:00.000Z';
const KEPT_MARK = { carriedTo: 'script-b', keptAt: WHEN, revision: 'r0', leftAgain: { to: 'script-b', at: WHEN } };
const SAMPLE = { fraction: 0.5 };
const MARKER = { loadStamp: 'l1', revision: 'r1' };

const REF = { entityType: 'note', entityId: 'n1' };
/** A time the host stamps itself, near now: the supervisor holds it to its own clock, so a row asks with one. */
const stamp = () => new Date().toISOString();
const q = (path: string, params: Record<string, string> = {}) => (s: string) => `${path}?${new URLSearchParams({ scopeId: s, ...params }).toString()}`;
/** A row for a GET read whose arguments are what its query parses to; `change` maps a query key to its other value. */
const readRow = (method: string, path: string, params: Record<string, string>, args: (t: string, s: string) => Args, change: Record<string, string>): Row => ({
  method,
  call: get(q(path, params)),
  args,
  vary: Object.fromEntries(
    Object.entries(change).map(([key, other]) => [
      key,
      (_a: Args, _t: string, s: string) => ({ call: { method: 'GET' as const, target: q(path, { ...params, [key]: other })(s) }, args: _a }),
    ]),
  ),
});
const bare = (method: string, path: string): Row => ({ method, call: get(q(path)), args: () => [], vary: {} });
const LIFECYCLE = { scope: 'active', tenant: 'active', at: WHEN, revision: { epoch: 1, scope: 1, tenant: 1 } };

/**
 * The subjects a restore owes, as the body carries them: a list the whole restore names, a stage (staged
 * first by the platform, as a long list is) the staged restore names, so each route holds each field.
 */
type Owed = { readonly owedErasures: readonly string[] } | { readonly owedStage: string };
const OWED_LIST: Owed = { owedErasures: ['subject-1', 'subject-2'] };
const OWED_STAGE: Owed = { owedStage: 'owed-stage-1' };

/** The restore's signed options (`loadLocal`'s), and the arguments the door builds from them. */
const load = (t: string, owed: Owed) => ({
  sourceScopeId: 'source-1',
  exact: true,
  loadStamp: 'l1',
  awaits: 'm1',
  markCopy: true,
  expect: MARKER,
  fence: 'fence-1',
  carriesAttachmentText: true,
  acceptSchemaLoss: { reason: 'r1' },
  switchedOff: ['module-a'],
  tenantHeld: ['module-a'],
  tenantId: t,
  ...owed,
});
const loadOptions = (t: string, body: ReturnType<typeof load>) => ({
  sourceScopeId: body.sourceScopeId,
  exact: body.exact,
  loadStamp: body.loadStamp,
  awaits: body.awaits,
  markCopy: true,
  provisionedFor: t,
  expect: body.expect,
  fence: body.fence,
  carriesAttachmentText: true,
  acceptSchemaLoss: body.acceptSchemaLoss,
  switchOff: { ...recordedOffFromWire(body as SwitchCarryWire), at: new Date().toISOString() },
  ...('owedStage' in body ? { owedStage: body.owedStage } : { owedErasures: body.owedErasures }),
});
/** The changes that hold for a load's options at `index` (and for the tenant of the role repair, when judged). */
const varyLoad = (index: number, judged: boolean): Row['vary'] => ({
  sourceScopeId: (a) => within(a, index, 'sourceScopeId', 'source-2'),
  exact: (a) => within(a, index, 'exact', false),
  loadStamp: (a) => within(a, index, 'loadStamp', 'l2'),
  awaits: (a) => within(a, index, 'awaits', 'm2'),
  markCopy: (a) => within(a, index, 'markCopy', false),
  expect: (a) => within(a, index, 'expect', { ...MARKER, revision: 'r2' }),
  fence: (a) => within(a, index, 'fence', 'fence-2'),
  carriesAttachmentText: (a) => without(a, index, 'carriesAttachmentText'),
  acceptSchemaLoss: (a) => within(a, index, 'acceptSchemaLoss', { reason: 'r2' }),
  switchedOff: (a) => within(a, index, 'switchOff', { ...(a[index] as { switchOff: object }).switchOff, moduleIds: ['module-b'] }),
  tenantHeld: (a) => within(a, index, 'switchOff', { ...(a[index] as { switchOff: object }).switchOff, tenantHeld: ['module-b'] }),
  tenantId: (a, t) => within(a, index, 'provisionedFor', `${t}x`),
});
/** The changes that hold for the owed erasures a load carries: another value, left out though signed, the other one added. */
const varyOwed = (index: number, owed: Owed): Row['vary'] =>
  'owedStage' in owed
    ? {
        owedStage: (a) => within(a, index, 'owedStage', 'owed-stage-2'),
        'owedStage left out': (a) => without(a, index, 'owedStage'),
        'owedErasures added': (a) => within(a, index, 'owedErasures', ['subject-1']),
      }
    : {
        owedErasures: (a) => within(a, index, 'owedErasures', ['subject-1', 'subject-3']),
        'owedErasures left out': (a) => without(a, index, 'owedErasures'),
        'owedStage added': (a) => within(a, index, 'owedStage', 'owed-stage-1'),
      };

/** What a load's arguments leave to the scope: the time the host took the carried switch-off at, and the app's own role repair. */
const loadFree = (judged: boolean): Record<string, string> => ({
  ...(judged ? { '3+': "the role repair is the app's own roles, which the scope judges" } : {}),
});

const withCell = (row: number, v: unknown) => ({ ...CELLS, rows: CELLS.rows.map((r, i) => (i === row ? [r[0], v] : r)) });
const stageBody = (_t: string, s: string) => ({ scopeId: s, stageId: 'stage-1', seq: 0, tables: jsonTables([TABLE, CELLS]) });
const stageRow = (method: string, route: string): Row => ({
  method,
  call: posted(route, stageBody),
  args: () => ['stage-1', 0, [TABLE, CELLS]],
  vary: {
    stageId: (a) => at(a, 0, 'stage-2'),
    seq: (a) => at(a, 1, 1),
    tables: (a) => at(a, 2, [OTHER_TABLE, CELLS]),
    // What a comparison of the cells as plain JSON would take for the signed ones.
    'other bytes, as a buffer': (a) => at(a, 2, [TABLE, withCell(0, new Uint8Array([9]).buffer)]),
    'null for an infinite number': (a) => at(a, 2, [TABLE, withCell(1, null)]),
  },
});
const stagedRestore = (method: string, judged: boolean): Row => ({
  method,
  call: posted('/internal/restore-staged', (t, s) => ({ scopeId: s, stageId: 'stage-1', ...load(t, OWED_STAGE) })),
  args: (t, s) => ['stage-1', s, loadOptions(t, load(t, OWED_STAGE)), ...(judged ? [{ tenantId: t }] : [])],
  vary: { stageId: (a) => at(a, 0, 'stage-2'), ...varyLoad(2, judged), ...varyOwed(2, OWED_STAGE) },
  free: loadFree(judged),
});
const wholeRestore = (method: string, judged: boolean): Row => ({
  method,
  call: posted('/internal/restore', (t, s) => ({ scopeId: s, tables: jsonTables([CELLS]), ...load(t, OWED_LIST) })),
  args: (t, s) => [null, s, loadOptions(t, load(t, OWED_LIST)), ...(judged ? [{ tenantId: t }] : [])],
  vary: {
    // The dump travels once, in the body: a call carrying one of its own is refused.
    tables: (a) => at(a, 0, []),
    ...varyLoad(2, judged),
    ...varyOwed(2, OWED_LIST),
  },
  free: loadFree(judged),
});

const CURSOR = { move: { mode: 'skip', from: 'todo', through: 'now', acknowledge: 'skip-events', reason: 'test' }, source: { vertical: 'todo', scopeId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' }, replayId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' };

const E1 = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const E2 = '01ARZ3NDEKTSV4RRFFQ69G5FAW';

const FLOW = { entityType: 'note', lifecycle: { field: 'status', initial: 'open', states: { open: {} } }, since: WHEN, until: '2026-01-02T00:00:00.000Z', stuckLimit: 5 };
const SERIES = { moves: [{ entityType: 'note', operation: 'notes/touch' }], since: WHEN, until: '2026-01-02T00:00:00.000Z', bucketMinutes: 60 };
const bodyRow = (method: string, path: string, body: Record<string, unknown>, change: Record<string, unknown>): Row => ({
  method,
  call: posted(path, (_t, s) => ({ scopeId: s, ...body })),
  args: () => [body],
  vary: Object.fromEntries(Object.entries(change).map(([key, other]) => [key, (a: Args) => within(a, 0, key, other)])),
});

const READ_ROWS: readonly Row[] = [
  readRow('eventEffectsIfHeldPlatform', '/internal/effects', { eventId: E1, maxNodes: '5' }, () => [{ eventId: E1, maxNodes: 5 }], { eventId: E2, maxNodes: '6' }),
  readRow('deadLettersIfHeldPlatform', '/internal/dead-letters', { limit: '5', cursor: 'c1' }, () => [{ limit: 5, cursor: 'c1' }], { limit: '6', cursor: 'c2' }),
  {
    ...readRow('undrainedEventsReadIfHeldPlatform', '/internal/undrained-events', { limit: '50', offset: '0' }, () => [50, 0], { limit: '51', offset: '1' }),
  },
  readRow('invocationEventsIfHeldPlatform', '/internal/invocation', { invocationId: 'call-1', limit: '5' }, () => [{ invocationId: 'call-1', limit: 5 }], { invocationId: 'call-2', limit: '6' }),
  readRow('eventCauseIfHeldPlatform', '/internal/cause', { eventId: E1, maxDepth: '3' }, () => [{ eventId: E1, maxDepth: 3 }], { eventId: E2, maxDepth: '4' }),
  readRow(
    'facetEventsIfHeldPlatform',
    '/internal/facets',
    { groupBy: 'type', type: 'note.touched', since: WHEN, until: '2026-01-02T00:00:00.000Z', limit: '5' },
    () => [{ groupBy: { kind: 'type' }, type: 'note.touched', since: WHEN, until: '2026-01-02T00:00:00.000Z', limit: 5 }],
    { groupBy: 'actor', type: 'note.other', since: '2026-01-01T00:00:01.000Z', until: '2026-01-02T00:00:01.000Z', limit: '6' },
  ),
  readRow(
    'entityHistoryIfHeldPlatform',
    '/internal/history',
    { entityType: 'note', entityId: 'n1', limit: '5', cursor: 'c1' },
    () => [{ entityType: 'note', entityId: 'n1', limit: 5, cursor: 'c1' }],
    { entityType: 'task', entityId: 'n2', limit: '6', cursor: 'c2' },
  ),
  bodyRow('lifecycleFlowIfHeldPlatform', '/internal/lifecycle-flow', FLOW, {
    entityType: 'task',
    lifecycle: { ...FLOW.lifecycle, field: 'state' },
    since: '2026-01-01T00:00:01.000Z',
    until: '2026-01-02T00:00:01.000Z',
    stuckLimit: 6,
  }),
  bodyRow('operationSeriesIfHeldPlatform', '/internal/operation-series', SERIES, {
    moves: [{ entityType: 'note', operation: 'notes/other' }],
    since: '2026-01-01T00:00:01.000Z',
    until: '2026-01-02T00:00:01.000Z',
    bucketMinutes: 30,
  }),
];

const READ_BARE_ROWS: readonly Row[] = [
  bare('migrationBookmarksIfHeldPlatform', '/internal/bookmarks'),
  bare('introspectTablesIfHeldPlatform', '/internal/tables'),
  bare('appliedMigrationsIfHeldPlatform', '/internal/migrations'),
  bare('databaseSizeIfHeldPlatform', '/internal/database-size'),
  {
    method: 'introspectTableIfHeldPlatform',
    call: get(q('/internal/tables/notes', { held: '1', limit: '10', offset: '5' })),
    args: () => ['notes', 10, 5],
    vary: {
      held: (a, _t, s) => ({ call: { method: 'GET', target: q('/internal/tables/notes', { limit: '10', offset: '5' })(s) }, args: a }),
      limit: (a) => at(a, 1, 11),
      offset: (a) => at(a, 2, 6),
    },
  },
  {
    method: 'introspectQueryIfHeldPlatform',
    call: posted('/internal/query', (_t, s) => ({ scopeId: s, sql: 'SELECT 1' })),
    args: () => ['SELECT 1'],
    vary: { sql: (a) => at(a, 0, 'SELECT 2') },
  },
];

const BOOKKEEPING_ROWS: readonly Row[] = [
  {
    method: 'readSubjectPlatform',
    call: posted('/internal/read-subject', (_t, s) => ({ scopeId: s, subjectId: 'sub-1', cursor: 'c1', limit: 5 })),
    args: () => ['sub-1', { cursor: 'c1', limit: 5 }],
    vary: { subjectId: (a) => at(a, 0, 'sub-2'), cursor: (a) => within(a, 1, 'cursor', 'c2'), limit: (a) => within(a, 1, 'limit', 6) },
  },
  { method: 'markCopyPlatform', call: posted('/internal/mark-copy', (_t, s) => ({ scopeId: s, lineage: { kind: 'preview', forkedFrom: null } })), args: () => [], vary: { lineage: () => ['unasked'] } },
  {
    method: 'clearCopyMarkPlatform',
    call: posted('/internal/clear-copy-mark', (_t, s) => ({ scopeId: s, lineage: { kind: 'primary', forkedFrom: null }, expect: { loadStamp: 'l1', revision: 'r1' } })),
    args: () => [{ loadStamp: 'l1', revision: 'r1' }],
    vary: { lineage: () => [{ loadStamp: 'l1', revision: 'r1' }, 'unasked'], expect: (a) => within(a, 0, 'revision', 'r2') },
  },
  {
    method: 'markEventsDrainedPlatform',
    call: posted('/internal/mark-drained', (_t, s) => ({ scopeId: s, eventIds: [E1], drainedAt: WHEN })),
    args: () => [[E1], WHEN],
    vary: { eventIds: (a) => at(a, 0, [E2]), drainedAt: (a) => at(a, 1, '2026-01-02T00:00:00.000Z') },
  },
  {
    method: 'acknowledgeOutboxPruneReport',
    call: posted('/internal/prune-report-ack', (_t, s) => ({ scopeId: s, upTo: 7 })),
    args: () => [7],
    vary: { upTo: (a) => at(a, 0, 8) },
  },
  {
    method: 'redrainEventsPlatform',
    call: posted('/internal/redrain-events', (_t, s) => ({ scopeId: s, drainedBefore: WHEN })),
    args: () => [WHEN],
    vary: { drainedBefore: (a) => at(a, 0, '2026-01-02T00:00:00.000Z') },
  },
  {
    method: 'retryPlatformRequestPlatform',
    call: posted('/internal/platform-requests/retry', (t, s) => ({ tenantId: t, scopeId: s, id: E1 })),
    args: () => [E1],
    vary: { id: (a) => at(a, 0, E2) },
  },
  {
    method: 'retryExecutorDeliveryPlatform',
    call: posted('/internal/executor-deliveries/retry', (t, s) => ({ tenantId: t, scopeId: s, eventId: E1, executorId: 'x1' })),
    args: () => [E1, 'executor:x1'],
    vary: { eventId: (a) => at(a, 0, E2), executorId: (a) => at(a, 1, 'executor:x2') },
  },
  {
    method: 'settlePlatformRequestPlatform',
    call: posted('/internal/platform-requests/settle', (t, s) => ({ tenantId: t, scopeId: s, id: E1, status: 'failed', result: { a: 1 }, lastError: 'boom', failure: 'refused' })),
    args: () => [E1, 'failed', JSON.stringify({ a: 1 }), 'boom', JSON.stringify('refused')],
    vary: {
      id: (a) => at(a, 0, E2),
      status: (a) => at(a, 1, 'done'),
      result: (a) => at(a, 2, JSON.stringify({ a: 2 })),
      lastError: (a) => at(a, 3, 'other'),
      failure: (a) => at(a, 4, JSON.stringify('other')),
    },
  },
  {
    method: 'settlePlatformRequestWithEventPlatform',
    call: posted('/internal/platform-requests/settle', (t, s) => ({ tenantId: t, scopeId: s, id: E1, status: 'done', result: { a: 1 }, lastError: 'boom', failure: 'refused', event: { type: 'x', entity: REF } })),
    args: (t, s) => [t, s, E1, { status: 'done', result: { a: 1 }, lastError: 'boom', failure: 'refused', event: { type: 'x', entity: REF } }],
    vary: {
      id: (a) => at(a, 2, E2),
      status: (a) => within(a, 3, 'status', 'failed'),
      result: (a) => within(a, 3, 'result', { a: 2 }),
      lastError: (a) => within(a, 3, 'lastError', 'other'),
      failure: (a) => within(a, 3, 'failure', 'other'),
      event: (a) => within(a, 3, 'event', { type: 'y', entity: REF }),
      tenantId: (a) => at(a, 0, 'other-tenant'),
    },
  },
  ...['/internal/connector-grant', '/internal/connector-entity-grant'].map(
    (route): Row => {
      const onEntity = route.endsWith('entity-grant');
      return {
        method: 'writeConnectionKeyPlatform',
        call: posted(route, (t, s) => ({ connectionId: 'conn-1', scopeId: s, permission: 'facets:read', expiresAt: '2099-01-01T00:00:00.000Z', tenantId: t, ...(onEntity ? { entity: REF } : {}) })),
        args: (_t, s) => ['connection:conn-1', 'granted:facets:read', onEntity ? entityObjectRef(REF, 'connectorGrantLocal') : `scope:${s}`, '2099-01-01T00:00:00.000Z'],
        vary: {
          connectionId: (a) => at(a, 0, 'connection:conn-2'),
          permission: (a) => at(a, 1, 'granted:facets:write'),
          expiresAt: (a) => at(a, 3, null),
          ...(onEntity
            ? { entity: (a: Args) => at(a, 2, entityObjectRef({ ...REF, entityId: 'n2' }, 'connectorGrantLocal')) }
            : {}),
          // The scope's grant is not one on an entity, and an entity's is not the scope's.
          target: (a) => at(a, 2, onEntity ? 'scope:elsewhere' : entityObjectRef(REF, 'connectorGrantLocal')),
        },
      };
    },
  ),
  {
    method: 'revokeConnectionKeyPlatform',
    call: posted('/internal/connector-revoke', (t, s) => ({ connectionId: 'conn-1', scopeId: s, permission: 'facets:read', tenantId: t })),
    args: () => ['connection:conn-1', 'granted:facets:read', stamp()],
    vary: { connectionId: (a) => at(a, 0, 'connection:conn-2'), permission: (a) => at(a, 1, 'granted:facets:write') },
  },
  {
    method: 'importCursorMovePlatform',
    call: posted('/internal/import-cursor', (t, s) => ({ tenantId: t, scopeId: s, at: CURSOR })),
    args: () => [{ ...CURSOR, now: Date.now() }],
    vary: { at: (a) => within(a, 0, 'replayId', E2) },
    free: { '0.now': "a time the host stamps itself: held to within minutes of the supervisor's clock, not to a signed fact" },
  },
];

export const ROWS: readonly Row[] = [
  { method: 'exportDump', call: get((s) => `/internal/export?scopeId=${s}`), args: () => [], vary: {} },
  { method: 'exportDumpStamped', call: get((s) => `/internal/export?scopeId=${s}`), args: () => [], vary: {} },
  { method: 'destroyStorage', call: posted('/internal/delete-scope', (t, s) => ({ scopeId: s, tenantId: t })), args: () => [], vary: {} },
  {
    method: 'redactSubject',
    call: posted('/internal/redact-subject', (_t, s) => ({ scopeId: s, subjectId: 'person-a' })),
    args: () => ['person-a'],
    vary: { subjectId: (a) => at(a, 0, 'person-b') },
  },
  {
    method: 'stageOwedErasures',
    call: posted('/internal/owe-erasures', (t, s) => ({ scopeId: s, tenantId: t, stageId: '01JG0000000000000000000000', subjects: ['person-a', 'person-b'] })),
    args: () => ['01JG0000000000000000000000', ['person-a', 'person-b']],
    vary: { stageId: (a) => at(a, 0, '01JG0000000000000000000001'), subjects: (a) => at(a, 1, ['person-a']) },
  },
  {
    method: 'rewindToBookmark',
    call: posted('/internal/rewind', (t, s) => ({ scopeId: s, tenantId: t, bookmark: 'bm-1', force: true })),
    args: () => ['bm-1', { force: true }],
    vary: { bookmark: (a) => at(a, 0, 'bm-2'), force: (a) => at(a, 1, {}) },
  },
  {
    method: 'exportAttachmentTextPlatform',
    call: get((s) => `/internal/attachment-text?scopeId=${s}&after=a1&maxBytes=100`),
    args: () => ['a1', { maxBytes: 100 }],
    vary: { after: (a) => at(a, 0, 'a2'), maxBytes: (a) => at(a, 1, { maxBytes: 5 }) },
  },
  {
    method: 'takeAttachmentTextPlatform',
    call: posted('/internal/attachment-text', (_t, s) => ({ scopeId: s, rows: [], first: true, last: true, expect: MARKER })),
    args: () => [[], { first: true, last: true, expect: MARKER }],
    vary: {
      rows: (a) => at(a, 0, [{ attachmentId: 'x' }]),
      first: (a) => within(a, 1, 'first', false),
      last: (a) => within(a, 1, 'last', false),
      expect: (a) => without(a, 1, 'expect'),
    },
  },
  {
    method: 'exportDumpPagePlatform',
    call: get((s) => `/internal/export-page?scopeId=${s}&cursor=c1&stamp=1&capture=cp1&sample=${encodeURIComponent(JSON.stringify(SAMPLE))}`),
    args: () => ['c1', { stamp: true, capture: 'cp1', sample: SAMPLE }],
    vary: {
      cursor: (a) => at(a, 0, 'c2'),
      stamp: (a) => within(a, 1, 'stamp', false),
      capture: (a) => within(a, 1, 'capture', 'cp2'),
      sample: (a) => within(a, 1, 'sample', { fraction: 0.1 }),
    },
  },
  {
    method: 'exportDumpChangesPlatform',
    call: posted('/internal/export-changes', (_t, s) => ({ scopeId: s, copyId: 'cp1', seq: 1, sample: SAMPLE })),
    args: () => ['cp1', 1, { sample: SAMPLE }],
    vary: {
      copyId: (a) => at(a, 0, 'cp2'),
      seq: (a) => at(a, 1, 2),
      sample: (a) => at(a, 2, { sample: { fraction: 0.1 } }),
    },
  },
  stageRow('stageDumpPagePlatform', '/internal/stage'),
  stageRow('stageDumpChangesPlatform', '/internal/stage-changes'),
  stagedRestore('commitStagedDumpCheckedPlatform', false),
  stagedRestore('commitStagedDumpJudgedPlatform', true),
  { method: 'loadMarkerPlatform', call: get((s) => `/internal/load-marker?scopeId=${s}`), args: () => [], vary: {} },
  {
    method: 'moveSealPlatform',
    call: posted('/internal/move-seal', (_t, s) => ({ scopeId: s, act: 'seal', moveId: 'm1', ms: 1000, expect: { loadStamp: 'l1', revision: 'r1' } })),
    args: () => [{ act: 'seal', moveId: 'm1', ms: 1000, expect: { loadStamp: 'l1', revision: 'r1' } }],
    vary: {
      act: (a) => within(a, 0, 'act', 'release'),
      moveId: (a) => within(a, 0, 'moveId', 'm2'),
      ms: (a) => within(a, 0, 'ms', 2000),
      expect: (a) => within(a, 0, 'expect', { loadStamp: 'l1', revision: 'r2' }),
    },
  },
  {
    method: 'wipeCarriedPlatform',
    call: posted('/internal/wipe-carried', (_t, s) => ({ scopeId: s, expectLoadStamp: 'l1', expectRevision: 'r1', expectAwaits: 'm1', notAfter: WHEN, protectIfChanged: true, carriedTo: 'script-b', at: WHEN, markCopy: true })),
    args: (_t, s) => [s, 'l1', { to: 'script-b', at: WHEN }, { expectRevision: 'r1', expectAwaits: 'm1', notAfter: WHEN, protectIfChanged: true, markCopy: true }],
    vary: {
      expectLoadStamp: (a) => at(a, 1, 'l2'),
      expectRevision: (a) => within(a, 3, 'expectRevision', 'r2'),
      expectAwaits: (a) => within(a, 3, 'expectAwaits', 'm2'),
      notAfter: (a) => within(a, 3, 'notAfter', '2026-01-02T00:00:00.000Z'),
      protectIfChanged: (a) => within(a, 3, 'protectIfChanged', false),
      carriedTo: (a) => at(a, 2, { to: 'script-c', at: WHEN }),
      at: (a) => at(a, 2, { to: 'script-b', at: '2026-01-02T00:00:00.000Z' }),
      markCopy: (a) => within(a, 3, 'markCopy', false),
    },
  },
  { method: 'keptCopyPlatform', call: get((s) => `/internal/kept-copy?scopeId=${s}`), args: () => [], vary: {} },
  {
    method: 'releaseKeptCopyPlatform',
    call: posted('/internal/kept-copy/release', (_t, s) => ({ scopeId: s, revision: 'r1', loadStamp: 'l1', markCopy: true, mark: KEPT_MARK })),
    args: () => ['r1', true, 'l1', KEPT_MARK],
    vary: {
      revision: (a) => at(a, 0, 'r2'),
      loadStamp: (a) => at(a, 2, 'l2'),
      markCopy: (a) => at(a, 1, false),
      mark: (a) => at(a, 3, { ...KEPT_MARK, leftAgain: { to: 'script-b', at: '2026-01-02T00:00:00.000Z' } }),
    },
  },
  {
    method: 'discardKeptCopy',
    call: posted('/internal/kept-copy/discard', (_t, s) => ({ scopeId: s, revision: 'r1', carriedTo: 'script-b', at: WHEN, loadStamp: 'l1', markCopy: true })),
    args: (_t, s) => [s, 'r1', { to: 'script-b', at: WHEN }, true, 'l1'],
    vary: {
      revision: (a) => at(a, 1, 'r2'),
      carriedTo: (a) => at(a, 2, { to: 'script-c', at: WHEN }),
      at: (a) => at(a, 2, { to: 'script-b', at: '2026-01-02T00:00:00.000Z' }),
      loadStamp: (a) => at(a, 4, 'l2'),
      markCopy: (a) => at(a, 3, false),
    },
  },
  {
    method: 'discardStagedDumpPlatform',
    call: posted('/internal/stage/discard', (_t, s) => ({ scopeId: s, stageId: 'stage-1' })),
    args: () => ['stage-1'],
    vary: { stageId: (a) => at(a, 0, 'stage-2') },
  },
  {
    method: 'endDumpCapturePlatform',
    call: posted('/internal/capture/end', (_t, s) => ({ scopeId: s, copyId: 'copy-1' })),
    args: () => ['copy-1'],
    vary: { copyId: (a) => at(a, 0, 'copy-2') },
  },
  {
    method: 'setLifecycle',
    call: posted('/internal/lifecycle', (t, s) => ({ scopeId: s, tenantId: t, lifecycle: LIFECYCLE })),
    args: (t) => [LIFECYCLE, t],
    vary: { lifecycle: (a) => at(a, 0, { ...LIFECYCLE, scope: 'suspended' }) },
  },
  {
    method: 'revokeEntityGrantPlatform',
    call: posted('/internal/entity-grants/revoke', (t, s) => ({ tenantId: t, scopeId: s, principalId: 'p1', permission: 'facets:read', entity: REF, actor: 'staff-1' })),
    args: (t) => ['principal:p1', 'granted:facets:read', entityObjectRef(REF, 'revokeEntityGrant'), stamp(), { tenantId: t, door: 'revokeEntityGrant', actor: 'staff-1' }],
    vary: {
      principalId: (a) => at(a, 0, 'principal:p2'),
      permission: (a) => at(a, 1, 'granted:facets:write'),
      entity: (a) => at(a, 2, entityObjectRef({ ...REF, entityId: 'n2' }, 'revokeEntityGrant')),
      actor: (a) => within(a, 4, 'actor', 'staff-2'),
      tenantId: (a) => within(a, 4, 'tenantId', 'other-tenant'),
      onBehalfOf: (a) => within(a, 4, 'onBehalfOf', { kind: 'person', principal: 'p9' }),
      causedBy: (a) => within(a, 4, 'causedBy', 'event-1'),
    },
  },
  {
    method: 'revokeCapabilityPlatform',
    call: posted('/internal/capabilities/revoke', (_t, s) => ({ scopeId: s, capabilityId: 'cap-1', actor: 'staff-1' })),
    args: () => ['cap-1', 'staff-1'],
    vary: { capabilityId: (a) => at(a, 0, 'cap-2'), actor: (a) => at(a, 1, 'staff-2') },
  },
  {
    method: 'changeScopeRoleBoundedPlatform',
    call: posted('/internal/members/role', (t, s) => ({ tenantId: t, scopeId: s, caller: 'c1', principal: 'p1', from: 'admin', to: 'member' })),
    args: (t, s) => [t, s, 'c1', 'p1', 'admin', 'member', { door: 'changeScopeRoleBounded', actor: 'c1' }],
    vary: {
      onBehalfOf: (a) => within(a, 6, 'onBehalfOf', { kind: 'person', principal: 'p9' }),
      causedBy: (a) => within(a, 6, 'causedBy', 'event-1'),
      caller: (a) => at(a, 2, 'c2'),
      principal: (a) => at(a, 3, 'p2'),
      from: (a) => at(a, 4, 'owner'),
      to: (a) => at(a, 5, 'owner'),
      tenantId: (a) => at(a, 0, 'other-tenant'),
    },
  },
  {
    method: 'revokeScopeRolesBoundedPlatform',
    call: posted('/internal/members/remove', (t, s) => ({ tenantId: t, scopeId: s, caller: 'c1', principal: 'p1' })),
    args: (t, s) => [t, s, 'c1', 'p1', { door: 'revokeScopeRolesBounded', actor: 'c1' }],
    vary: {
      caller: (a) => at(a, 2, 'c2'),
      principal: (a) => at(a, 3, 'p2'),
      tenantId: (a) => at(a, 0, 'other-tenant'),
      onBehalfOf: (a) => within(a, 4, 'onBehalfOf', { kind: 'person', principal: 'p9' }),
      causedBy: (a) => within(a, 4, 'causedBy', 'event-1'),
    },
  },
  {
    method: 'revokeScopeRolePlatform',
    call: posted('/internal/role-seats/take-back', (t, s) => ({ tenantId: t, scopeId: s, principal: 'p1', roleKey: 'admin' })),
    args: (_t, s) => ['principal:p1', 'role:admin', `scope:${s}`, stamp(), { door: 'revokeScopeRole', actor: 'unattributed' }],
    vary: {
      principal: (a) => at(a, 0, 'principal:p2'),
      roleKey: (a) => at(a, 1, 'role:member'),
      onBehalfOf: (a) => within(a, 4, 'onBehalfOf', { kind: 'person', principal: 'p9' }),
      causedBy: (a) => within(a, 4, 'causedBy', 'event-1'),
    },
  },
  {
    method: 'switchSystemSchedulesPlatform',
    call: posted('/internal/system-switch', (t, s) => ({ tenantId: t, scopeId: s, moduleId: 'm1', to: 'off', tenantHeld: true, fence: 'f1' })),
    args: (_t, s) => ['m1', s, 'off', stamp(), true, 'f1'],
    vary: { moduleId: (a) => at(a, 0, 'm2'), to: (a) => at(a, 2, 'on'), tenantHeld: (a) => at(a, 4, false), fence: (a) => at(a, 5, 'f2') },
  },
  bare('systemGrantsStatusPlatform', '/internal/system-grants'),
  bare('peerGrantsStatusPlatform', '/internal/peer-grants'),
  ...READ_ROWS,
  ...READ_BARE_ROWS,
  ...BOOKKEEPING_ROWS,
  wholeRestore('importDumpChecked', false),
  wholeRestore('importDumpJudged', true),
];

