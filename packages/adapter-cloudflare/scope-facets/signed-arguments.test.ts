/**
 * Every argument the supervisor holds to a control plane's signed call, changed once.
 *
 * `signed-platform.test.ts` follows one door at a time; this file is the table behind it. For every
 * method `PLATFORM_SIGNED_SCOPE_CALLS` holds, a row names the signed call, the arguments that call asks
 * for, and one change per compared field. The suite then holds four things:
 *   - the arguments as signed are admitted (so a refusal below is the changed field's, not another's);
 *   - each changed field, an extra argument and an option key nobody listed are refused, finally;
 *   - the same proof is refused on a route that does not reach the method;
 *   - every held method has a row, and every field of a row's signed call (its body and its query,
 *     but for the tenant and scope the envelope itself holds) has a change, so a new method or a new
 *     field without one fails here instead of passing every other test.
 * A refusal spends no nonce, so one proof carries all of a row's changes and the admission last.
 * And each held route's host method, given no proof, is refused for now: a door that falls back to
 * the plain name would pass every other test.
 */
import { describe, expect, it } from 'vitest';
import { recordedOffFromWire, type SwitchCarryWire } from '@substrat-run/kernel';
import { PLATFORM_HELD_SCOPE_METHODS, PLATFORM_SIGNED_SCOPE_CALLS } from '../src/supervisor-identity.js';
import { e, FINALLY, FOR_NOW, freshScope, host, post, signed, type Call } from './signed-support.js';

type Args = unknown[];

interface Row {
  readonly method: string;
  /** The door call as the control plane signs it, for scope `s` of tenant `t`. */
  readonly call: (t: string, s: string) => Call;
  /** The arguments that call asks for. */
  readonly args: (t: string, s: string) => Args;
  /** One change per compared field of the signed call, each answering the arguments with that field changed. */
  readonly vary: Readonly<Record<string, (args: Args, t: string, s: string) => Args>>;
  /** Arguments the scope judges itself and the supervisor leaves free: the role repair's own roles. */
  readonly free?: readonly number[];
}

const get = (target: (s: string) => string) => (_t: string, s: string): Call => ({ method: 'GET', target: target(s) });
const posted = (target: string, body: (t: string, s: string) => Record<string, unknown>) => (t: string, s: string): Call => post(target, body(t, s));
const at = (args: Args, index: number, value: unknown): Args => args.map((a, i) => (i === index ? value : a));
const within = (args: Args, index: number, key: string, value: unknown): Args =>
  at(args, index, { ...(args[index] as object), ...(value === undefined ? {} : { [key]: value }), ...(value === undefined ? { [key]: undefined } : {}) });
const without = (args: Args, index: number, key: string): Args => {
  const { [key]: _gone, ...rest } = args[index] as Record<string, unknown>;
  return at(args, index, rest);
};

const TABLE = { name: 'notes', ddl: 'CREATE TABLE notes (id TEXT)', columns: ['id'], rows: [] };
const OTHER_TABLE = { ...TABLE, name: 'other' };
const SAMPLE = { fraction: 0.5 };
const MARKER = { loadStamp: 'l1', revision: 'r1' };

/** The restore's signed options (`loadLocal`'s), and the arguments the door builds from them. */
const load = (t: string) => ({
  sourceScopeId: 'source-1',
  exact: true,
  loadStamp: 'l1',
  markCopy: true,
  expect: MARKER,
  fence: 'fence-1',
  carriesAttachmentText: true,
  switchedOff: ['module-a'],
  tenantHeld: ['module-a'],
  tenantId: t,
});
const loadOptions = (t: string, body: ReturnType<typeof load>) => ({
  sourceScopeId: body.sourceScopeId,
  exact: body.exact,
  loadStamp: body.loadStamp,
  markCopy: true,
  provisionedFor: t,
  expect: body.expect,
  fence: body.fence,
  carriesAttachmentText: true,
  switchOff: { ...recordedOffFromWire(body as SwitchCarryWire), at: '2026-01-01T00:00:00.000Z' },
});
/** The changes that hold for a load's options at `index` (and for the tenant of the role repair, when judged). */
const varyLoad = (index: number, judged: boolean): Row['vary'] => ({
  sourceScopeId: (a) => within(a, index, 'sourceScopeId', 'source-2'),
  exact: (a) => within(a, index, 'exact', false),
  loadStamp: (a) => within(a, index, 'loadStamp', 'l2'),
  markCopy: (a) => within(a, index, 'markCopy', false),
  expect: (a) => within(a, index, 'expect', { ...MARKER, revision: 'r2' }),
  fence: (a) => within(a, index, 'fence', 'fence-2'),
  carriesAttachmentText: (a) => without(a, index, 'carriesAttachmentText'),
  switchedOff: (a) => within(a, index, 'switchOff', { ...(a[index] as { switchOff: object }).switchOff, moduleIds: ['module-b'] }),
  tenantHeld: (a) => within(a, index, 'switchOff', { ...(a[index] as { switchOff: object }).switchOff, tenantHeld: ['module-b'] }),
  tenantId: (a, t) => (judged ? at(within(a, index, 'provisionedFor', 'other-tenant'), index + 1, { tenantId: 'other-tenant' }) : within(a, index, 'provisionedFor', `${t}x`)),
});

const stageBody = (_t: string, s: string) => ({ scopeId: s, stageId: 'stage-1', seq: 0, tables: [TABLE] });
const stageRow = (method: string, route: string): Row => ({
  method,
  call: posted(route, stageBody),
  args: () => ['stage-1', 0, [TABLE]],
  vary: {
    stageId: (a) => at(a, 0, 'stage-2'),
    seq: (a) => at(a, 1, 1),
    tables: (a) => at(a, 2, [OTHER_TABLE]),
  },
});
const stagedRestore = (method: string, judged: boolean): Row => ({
  method,
  call: posted('/internal/restore-staged', (t, s) => ({ scopeId: s, stageId: 'stage-1', ...load(t) })),
  args: (t, s) => ['stage-1', s, loadOptions(t, load(t)), ...(judged ? [{ tenantId: t }] : [])],
  vary: { stageId: (a) => at(a, 0, 'stage-2'), ...varyLoad(2, judged) },
  ...(judged ? { free: [3] } : {}),
});
const wholeRestore = (method: string, judged: boolean): Row => ({
  method,
  call: posted('/internal/restore', (t, s) => ({ scopeId: s, tables: [], ...load(t) })),
  args: (t, s) => [null, s, loadOptions(t, load(t)), ...(judged ? [{ tenantId: t }] : [])],
  vary: {
    // The dump travels once, in the body: a call carrying one of its own is refused.
    tables: (a) => at(a, 0, []),
    ...varyLoad(2, judged),
  },
  ...(judged ? { free: [3] } : {}),
});

const ROWS: readonly Row[] = [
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
  wholeRestore('importDumpChecked', false),
  wholeRestore('importDumpJudged', true),
];

/** Where a call that does not reach a row's method is signed instead: any route but the ones that do. */
const elsewhere = (row: Row): string => {
  const reaching = Object.entries(PLATFORM_SIGNED_SCOPE_CALLS).filter(([, methods]) => methods.includes(row.method)).map(([route]) => route);
  return ['/internal/rewind', '/internal/redact-subject'].find((r) => !reaching.includes(r))!;
};

/** The facts a signed call binds beyond the envelope's own tenant and scope: its body's keys and its query's. */
const fieldsOf = (call: Call): string[] => {
  const url = new URL(call.target, 'https://door.invalid');
  const keys = [...(call.body ? Object.keys(JSON.parse(call.body) as object) : []), ...url.searchParams.keys()];
  return keys.filter((k) => k !== 'scopeId');
};

const supervisorOf = (s: string) =>
  e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(s)) as unknown as {
    serveSigned(method: string, args: unknown[], routedUnder: number | null, proof: unknown): Promise<unknown>;
  };

describe("every argument of the control plane's signed calls, changed once", () => {
  it('has a row for every held method, and a change for every field of every row', () => {
    expect([...PLATFORM_HELD_SCOPE_METHODS].filter((m) => !ROWS.some((r) => r.method === m)).sort()).toEqual([]);
    const probe = { t: 'tenant', s: 'scope' };
    for (const row of ROWS) {
      const unchanged = fieldsOf(row.call(probe.t, probe.s)).filter((f) => f !== 'tenantId' || !('tenantId' in row.vary)).filter((f) => !(f in row.vary));
      expect(unchanged.filter((f) => f !== 'tenantId'), `${row.method} has no change for`).toEqual([]);
    }
  });

  for (const row of ROWS) {
    it(`${row.method}: each changed field is refused, and the arguments as signed are admitted`, async () => {
      const { t, s } = await freshScope();
      const supervisor = supervisorOf(s);
      const proof = await signed(t, s, row.call(t, s));
      const asked = row.args(t, s);
      const refused = async (label: string, args: Args) => {
        await expect(() => supervisor.serveSigned(row.method, args, null, proof), `${row.method}: ${label}`).rejects.toThrow(FINALLY);
      };
      for (const [field, change] of Object.entries(row.vary)) await refused(field, change(asked, t, s));
      await refused('an extra argument', [...asked, 'extra']);
      for (const [i, a] of asked.entries()) {
        if (!row.free?.includes(i) && a !== null && typeof a === 'object' && !Array.isArray(a)) await refused(`an unlisted key in argument ${i}`, at(asked, i, { ...(a as object), unlisted: 1 }));
      }
      // The same proof, on a route that does not reach the method, is refused.
      const other = await signed(t, s, post(elsewhere(row), {}));
      await expect(() => supervisor.serveSigned(row.method, asked, null, other), `${row.method}: another route`).rejects.toThrow(FINALLY);
      // As signed, the arguments are admitted: whatever the method then does, it is not this refusal.
      const admitted = await supervisor.serveSigned(row.method, asked, null, proof).then(
        () => null,
        (error: unknown) => String((error as Error).message),
      );
      expect(admitted ?? '', `${row.method} as signed`).not.toMatch(FINALLY);
      expect(admitted ?? '', `${row.method} as signed`).not.toMatch(FOR_NOW);
    });
  }

  it('refuses each held route\'s host method with no proof, so no door falls back to a plain name', async () => {
    const { t, s } = await freshScope();
    const none = host.withPlatformProof(null);
    const doors: Record<string, () => Promise<unknown>> = {
      '/internal/export-page': () => none.exportScopePageLocal(s, null),
      '/internal/export-changes': () => none.exportScopeChangesLocal(s, 'c1', 1),
      '/internal/stage': () => none.stageScopePageLocal(s, 'stage-1', 0, []),
      '/internal/stage-changes': () => none.stageScopeChangesLocal(s, 'stage-1', 1, []),
      '/internal/restore-staged': () => none.restoreStagedScopeLocal(s, 'stage-1', { tenantId: t }),
      '/internal/load-marker': () => none.loadMarkerLocal(s),
    };
    for (const [route, call] of Object.entries(doors)) await expect(call(), route).rejects.toThrow(FOR_NOW);
    // A door added to the table without a line here is not tested as held.
    const older = new Set(['/internal/export', '/internal/restore', '/internal/rewind', '/internal/redact-subject', '/internal/delete-scope', '/internal/attachment-text']);
    expect(Object.keys(PLATFORM_SIGNED_SCOPE_CALLS).filter((r) => !(r in doors) && !older.has(r)).sort()).toEqual([]);
  });
});
