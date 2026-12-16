import { describe, expect, it } from 'vitest';
import { eventExport, moduleManifest, type EventExport, type ImportCursorMove } from '@substrat-run/contracts';
import {
  CrossVerticalRegistry,
  bindingReleases,
  createUlid,
  keysStillNeeded,
  stampReleased,
  exportReadPlan,
  moveImportCursor,
  ulid,
  planExportBatch,
  type ExportRow,
  type ImportHandler,
  type WithheldHandler,
} from '../src/index.js';
import { ulidCeiling } from '../src/ulid.js';

/** #1705's shared decisions, pure: registration refusals, the read plan, and the release. */

const manifest = (id: string, events: object) =>
  moduleManifest.parse({
    id,
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'thing:read', description: 'read' }],
    events,
    migrations: { journalDir: './m', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'm',
  });
const handler: ImportHandler = () => undefined;
const toldWithheld: WithheldHandler = () => undefined;

describe('CrossVerticalRegistry — wiring refused at registration (#1705)', () => {
  const importing = (id: string, v = 1) =>
    manifest(id, { emits: [], consumes: [{ from: 'acme/crm', type: 'crm.a', schemaVersion: v }] });

  it('keeps a declared import with its handler, and answers what the deployment imports', () => {
    const r = new CrossVerticalRegistry();
    r.register(importing('@test/a'), { 'acme/crm': { 'crm.a': handler } });
    expect(r.consumes()).toEqual([{ from: 'acme/crm', type: 'crm.a', schemaVersion: 1 }]);
    expect(r.handlersFor('acme/crm', 'crm.a').map((i) => i.moduleId)).toEqual(['@test/a']);
  });

  it('recognizes a possible bare import without treating it as an exact handler', () => {
    const r = new CrossVerticalRegistry();
    const m = manifest('@test/a', { emits: [], consumes: [{ from: 'shop', type: 'shop.paid', schemaVersion: 1 }] });
    r.register(m, { shop: { 'shop.paid': handler } });
    const row = { type: 'shop.paid' };
    for (const batch of [{ events: [row], withheld: [] }, { events: [], withheld: [row] }]) {
      expect(r.wants('acme/shop', batch)).toEqual({ peerHandled: false, useHandled: false, bareImport: true });
      expect(r.wants('shop', batch)).toEqual({ peerHandled: true, useHandled: false });
      expect(r.wants('acme/other', batch)).toEqual({ peerHandled: false, useHandled: false });
    }
  });

  it('refuses a handler for a (source, type) the manifest does not declare', () => {
    const r = new CrossVerticalRegistry();
    expect(() => r.register(importing('@test/a'), { 'acme/crm': { 'crm.a': handler, 'crm.b': handler } })).toThrow(
      /import handler for 'crm.b' from 'acme\/crm', which its manifest does not declare/,
    );
    // …and a declaration under a different source is not the same declaration.
    expect(() => r.register(importing('@test/b'), { 'acme/other': { 'crm.a': handler } })).toThrow(/does not declare/);
  });

  it('keeps a withheld handler for a source the module imports from, and refuses one for another (#4511)', () => {
    const r = new CrossVerticalRegistry();
    r.register(importing('@test/a'), { 'acme/crm': { 'crm.a': handler } }, { 'acme/crm': toldWithheld });
    r.register(importing('@test/b'), { 'acme/crm': { 'crm.a': handler } });
    expect(r.withheldFor('acme/crm', 'crm.a')).toEqual([{ moduleId: '@test/a', handler: toldWithheld }, { moduleId: '@test/b' }]);
    expect(() =>
      r.register(importing('@test/c'), { 'acme/crm': { 'crm.a': handler } }, { 'acme/other': toldWithheld }),
    ).toThrow(/withheld handler for 'acme\/other', from which its manifest imports nothing/);
    expect(r.handlersFor('acme/crm', 'crm.a').map((i) => i.moduleId)).toEqual(['@test/a', '@test/b']);
  });

  it('refuses a declared import with no handler — it would deliver into nothing', () => {
    const r = new CrossVerticalRegistry();
    expect(() => r.register(importing('@test/a'), undefined)).toThrow(/registers no handler for it/);
  });

  // D-89 (row 14 step 2): a use's handler sits under the contract, and runs for a stamped member only.
  it('keeps a use with its handler under the contract, refuses one without, and says what a batch reaches', () => {
    const using = manifest('@test/u', { emits: [], consumes: [], uses: [{ use: '@acme/items@1', event: 'item-added' }] });
    expect(() => new CrossVerticalRegistry().register(using, undefined)).toThrow(/takes 'item-added' through @acme\/items@1 but registers no handler/);
    const r = new CrossVerticalRegistry();
    r.register(using, { '@acme/items@1': { 'item-added': handler } });
    expect(r.useHandlersFor('@acme/items@1', 'item-added').map((u) => u.moduleId)).toEqual(['@test/u']);
    expect(r.consumes()).toEqual([]);
    const event = (offered?: { contract: string; event: string }) => ({ type: 'items.added', ...(offered ? { offered } : {}) });
    expect(r.wants('acme/items', { events: [event({ contract: '@acme/items@1', event: 'item-added' })], withheld: [] })).toEqual({
      peerHandled: false,
      useHandled: true,
    });
    expect(r.wants('acme/items', { events: [event(), event({ contract: '@acme/items@2', event: 'item-added' })], withheld: [] })).toEqual({
      peerHandled: false,
      useHandled: false,
    });
  });

  it.each([
    ['a contract not in its canonical spelling', [{ use: 'acme/items@1', event: 'item-added' }], /canonical @<owner>\/<name>@<major> spelling/],
    ['one member taken twice', [{ use: '@acme/items@1', event: 'item-added' }, { use: '@acme/items@1', event: 'item-added' }], /twice — one entry per contract and member/],
  ])('refuses an `events.uses` with %s', (_name, uses, message) => {
    expect(() => manifest('@test/u', { emits: [], consumes: [], uses })).toThrow(message);
  });

  it('refuses one edge asked for at two versions, and leaves nothing of the refused module', () => {
    const r = new CrossVerticalRegistry();
    r.register(importing('@test/a', 1), { 'acme/crm': { 'crm.a': handler } });
    expect(() => r.register(importing('@test/b', 2), { 'acme/crm': { 'crm.a': handler } })).toThrow(
      /schemaVersion 1 by @test\/a and 2 by @test\/b/,
    );
    expect(r.handlersFor('acme/crm', 'crm.a').map((i) => i.moduleId)).toEqual(['@test/a']);
  });

  it('refuses one type exported under two keys, and accepts the same export stated twice', () => {
    const exporting = (id: string, key: string) =>
      manifest(id, {
        emits: [{ type: 'm.made', schemaVersion: 1 }],
        consumes: [],
        exports: [{ type: 'm.made', schemaVersion: 1, readPermission: key }],
      });
    const r = new CrossVerticalRegistry();
    r.register(exporting('@test/a', 'thing:read'), undefined);
    r.register(exporting('@test/b', 'thing:read'), undefined);
    expect(() => r.register(exporting('@test/c', 'thing:admin'), undefined)).toThrow(/one export, one version, one key/);
    expect([...r.exports().values()]).toEqual([{ type: 'm.made', schemaVersion: 1, readPermission: 'thing:read' }]);
  });

  it('exportTypes follows every registration, and a refused one adds nothing (#1705 PR 2)', () => {
    const exporting = (id: string, type: string, key = 'thing:read') =>
      manifest(id, {
        emits: [{ type, schemaVersion: 1 }],
        consumes: [],
        exports: [{ type, schemaVersion: 1, readPermission: key }],
      });
    const r = new CrossVerticalRegistry();
    expect(r.exportTypes()).toEqual([]);
    r.register(exporting('@test/a', 'm.made'), undefined);
    r.register(exporting('@test/b', 'm.sold'), undefined);
    expect([...r.exportTypes()].sort()).toEqual(['m.made', 'm.sold']);
    expect(() => r.register(exporting('@test/c', 'm.made', 'thing:admin'), undefined)).toThrow();
    expect([...r.exportTypes()].sort()).toEqual(['m.made', 'm.sold']);
  });
});

describe('exportReadPlan — the producer answers from its own exports (#1705)', () => {
  const exports = new Map<string, EventExport>([
    ['m.made', { type: 'm.made', schemaVersion: 1, readPermission: 'thing:read' } as EventExport],
    ['m.kept', { type: 'm.kept', schemaVersion: 1, readPermission: 'thing:read' } as EventExport],
  ]);

  it('reads only what it exports, reports the rest, and needs each key once', () => {
    const plan = exportReadPlan(exports, [
      { type: 'm.made', schemaVersion: 1 },
      { type: 'm.secret', schemaVersion: 1 },
      { type: 'm.kept', schemaVersion: 1 },
    ] as never);
    expect(plan.types).toEqual(['m.kept', 'm.made']);
    expect(plan.keys).toEqual(['thing:read']);
    expect(plan.unexported).toEqual([{ type: 'm.secret', schemaVersion: 1 }]);
  });
});

describe('planExportBatch — what is released, what is withheld, where the watermark goes (#1705)', () => {
  const row = (n: number, over: Partial<ExportRow> = {}): ExportRow => ({
    id: `01J${String(n).padStart(23, '0')}`,
    type: 'm.made',
    schema_version: 1,
    occurred_at: '2026-09-22T00:00:00.000Z',
    tenant_id: '01JTENANT00000000000000000',
    scope_id: '01JSC0PE000000000000000000',
    actor: JSON.stringify('01JZPR1NC1PA1000000000000A'),
    entity_type: 'thing',
    entity_id: `t${n}`,
    pii_class: 'none',
    subject_id: null,
    authorization: null,
    impersonation: null,
    operation: 'm/make',
    payload: JSON.stringify({ n, name: `thing ${n}` }),
    caused_by: null,
    ...over,
  });
  const wanted = new Map([['m.made', 1]]);

  it('releases the domain fact and never the producer\'s authority record', () => {
    const out = planExportBatch({ rows: [row(1)], wanted, hopsBefore: () => 0, previousDue: null, after: null, limit: 10 });
    expect(out.events).toEqual([
      {
        id: row(1).id,
        type: 'm.made',
        schemaVersion: 1,
        occurredAt: '2026-09-22T00:00:00.000Z',
        entity: { entityType: 'thing', entityId: 't1' },
        payload: { n: 1, name: 'thing 1' },
        hops: 1,
      },
    ]);
    expect(JSON.stringify(out.events)).not.toContain('01JZPR1NC1PA1000000000000A'); // the actor stays home
  });

  it('withholds by classification first, and never carries the payload of a withheld row', () => {
    const out = planExportBatch({
      rows: [row(1, { pii_class: 'direct', subject_id: '01JSUBJECT0000000000000000', schema_version: 2 })],
      wanted,
      hopsBefore: () => 0, previousDue: null,
      after: null,
      limit: 10,
    });
    expect(out.events).toEqual([]);
    expect(out.withheld).toEqual([expect.objectContaining({ reason: 'pii' })]);
    expect(JSON.stringify(out.withheld)).not.toContain('thing 1');
  });

  it('withholds a version, a hop past the cap, and an undecodable row — each permanent', () => {
    const out = planExportBatch({
      rows: [row(1, { schema_version: 2 }), row(2, { caused_by: 'x' }), row(3, { payload: '{not json' }), row(4)],
      wanted,
      hopsBefore: (r) => (r.caused_by ? 8 : 0), previousDue: null,
      after: null,
      limit: 10,
    });
    expect(out.withheld.map((w) => w.reason)).toEqual(['version', 'cascade', 'undecodable']);
    expect(out.events.map((e) => e.entity.entityId)).toEqual(['t4']);
  });

  it('moves the watermark past what it walked, even when everything was withheld', () => {
    const out = planExportBatch({
      rows: [row(1, { pii_class: 'direct', subject_id: '01JSUBJECT0000000000000000' }), row(2, { pii_class: 'direct', subject_id: '01JSUBJECT0000000000000000' })],
      wanted,
      hopsBefore: () => 0, previousDue: null,
      after: null,
      limit: 2,
    });
    expect(out.next).toBe(row(2).id);
    expect(out.more).toBe(true);
  });

  it('with nothing walked, the watermark stays where it was', () => {
    const out = planExportBatch({ rows: [], wanted, hopsBefore: () => 0, previousDue: null, after: row(9).id as never, limit: 10 });
    expect(out).toMatchObject({ events: [], withheld: [], next: row(9).id, more: false });
  });
});

describe('moveImportCursor: where "skip to now" lands (#1705 PR 3)', () => {
  const T = Date.parse('2026-09-25T12:00:00.123Z');
  /** Just enough store for a skip: no watermark yet, and the write recorded. */
  const store = () => {
    const writes: (string | null)[][] = [];
    const sql = { all: () => [], run: (_q: string, ...params: (string | null)[]) => void writes.push(params) };
    return { sql, writes };
  };
  const skip = (through: string) =>
    ({ mode: 'skip', from: 'acme/crm', through, acknowledge: 'skip-events', reason: 'r' }) as ImportCursorMove;
  const source = { vertical: 'acme/crm', scopeId: '01J0000000000000000000PRD0' };
  const imports = [{ from: 'acme/crm' }];

  it("passes over every earlier millisecond, and never an event minted in the skip's own", () => {
    const { sql } = store();
    const moved = moveImportCursor(sql, { move: skip('now'), source, replayId: ulid(), now: T, imports });
    const sameMillisecond = createUlid()(T);
    const earlier = createUlid()(T - 1);
    expect(moved.cursor! < sameMillisecond).toBe(true);
    expect(moved.cursor! >= earlier).toBe(true);
  });

  it("refuses a watermark past now, or into the skip's own millisecond, as 'now' itself is bounded", () => {
    const { sql } = store();
    expect(() => moveImportCursor(sql, { move: skip(ulidCeiling(T + 1)), source, replayId: ulid(), now: T, imports })).toThrow(/at most now/);
    // Typing this millisecond's ceiling in is no way around the boundary 'now' keeps.
    expect(() => moveImportCursor(sql, { move: skip(ulidCeiling(T)), source, replayId: ulid(), now: T, imports })).toThrow(/at most now/);
    // The twin: the previous millisecond's ceiling, which is exactly where 'now' lands.
    expect(moveImportCursor(sql, { move: skip(ulidCeiling(T - 1)), source, replayId: ulid(), now: T, imports }).cursor).toBe(ulidCeiling(T - 1));
    expect(moveImportCursor(sql, { move: skip('now'), source, replayId: ulid(), now: T, imports }).cursor).toBe(ulidCeiling(T - 1));
  });
});

describe('release by a binding (D-89, row 14 step 2)', () => {
  const exportOf = (type: string, readPermission: string): [string, EventExport] => [type, eventExport.parse({ type, schemaVersion: 1, readPermission })];
  const exports = new Map<string, EventExport>([exportOf('crm.created', 'customer:read'), exportOf('crm.billed', 'invoice:read')]);
  const offered = [
    { type: 'crm.created', contract: '@acme/crm.customers@1', event: 'created' },
    { type: 'crm.gone', contract: '@acme/crm.customers@1', event: 'gone' },
  ];
  const offers = new Map([['@acme/crm.customers@1', { events: new Set(['crm.created', 'crm.gone']) }]]);

  it('releases an exported type named as a member of a bound contract, keeps every other key, and stamps what it released', () => {
    const released = bindingReleases(exports, offers, offered, ['@acme/crm.customers@1']);
    expect([...released]).toEqual([['crm.created', { contract: '@acme/crm.customers@1', event: 'created' }]]);
    expect(keysStillNeeded(exports, ['crm.billed', 'crm.created'], released)).toEqual(['invoice:read']);
    expect(stampReleased([{ type: 'crm.created' }, { type: 'crm.billed' }], released)).toEqual([
      { type: 'crm.created', offered: { contract: '@acme/crm.customers@1', event: 'created' } },
      { type: 'crm.billed' },
    ]);
  });

  it('releases nothing for a contract the consumer is not bound for', () => {
    const released = bindingReleases(exports, offers, offered, ['@acme/other@1']);
    expect(released.size).toBe(0);
    expect(keysStillNeeded(exports, ['crm.billed', 'crm.created'], released)).toEqual(['customer:read', 'invoice:read']);
  });

  it("releases nothing the scope's running offer does not list, though the consumer is bound and the directory names it", () => {
    const bound = ['@acme/crm.customers@1'];
    expect(bindingReleases(exports, new Map(), offered, bound).size).toBe(0);
    expect(bindingReleases(exports, new Map([['@acme/crm.customers@1', { events: new Set(['crm.gone']) }]]), offered, bound).size).toBe(0);
  });
});
