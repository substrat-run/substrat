import { createHash } from 'node:crypto';
import { expect } from 'vitest';
import { STORE_SETTINGS_COLUMNS, STORE_SETTINGS_REFUSAL, STORE_SETTINGS_TABLE } from '@substrat-run/contracts';

/**
 * The two settings operations' contract (D-100), asked of a settings fixture driver behind a store
 * entry on workerd: the JavaScript fixture (contract-tests' settings-fixture-driver.ts) behind the
 * JavaScript entry, and its Python twin (store-entry-python's driver_settings_fixture) behind the
 * Python entry. Both take the namespace `fixture` and refuse a document whose top level does not hold
 * `"ok": true`. The answers are read as the entry sends them, before any platform caller parses them.
 */
export type PlatformCall = (name: string, operation: string, input?: unknown) => Promise<{ status: number; text: string }>;

/** The namespace both fixtures take. */
const NAMESPACE = 'fixture';

/** What a driver answers for a namespace it does not take; the counters answer it for every one. */
export const SETTINGS_UNKNOWN = { error: { ...STORE_SETTINGS_REFUSAL.unknown } };
const { conflict: CONFLICT, refused: REFUSAL } = STORE_SETTINGS_REFUSAL;
const OTHER_REVISION = 'f'.repeat(64);
const revisionOf = (document: string) => createHash('sha256').update(document, 'utf8').digest('hex');

/** The documents of one store, spaced so a driver that re-serializes them is seen to. */
const FIRST = '{ "ok": true, "n": 1, "name": "é😀" }';
const SECOND = '{ "ok": true, "n": 2 }';
const REFUSED = '{ "ok": false }';

/** Every judgement of a settings write, in D-100's order, on one fresh object `name`. */
export async function expectSettingsContract(platform: PlatformCall, name: string): Promise<void> {
  const answer = async (operation: string, input?: unknown) => {
    const { status, text } = await platform(name, operation, input);
    return { status, body: JSON.parse(text) as unknown };
  };
  const read = () => answer('substrat.read-settings', { namespace: NAMESPACE });
  const write = (document: string | null, ifRevision: string | null) => answer('substrat.write-settings', { namespace: NAMESPACE, document, ifRevision });
  const size = async () => ((await answer('substrat.size')).body as { result: { bytes: number } }).result.bytes;
  const conflict = (revision: string | null) => ({ status: CONFLICT.status, body: { error: { ...CONFLICT, body: { revision } } } });
  const [first, second] = [revisionOf(FIRST), revisionOf(SECOND)];

  expect(await answer('substrat.selfcheck')).toMatchObject({ status: 200, body: { result: { settings: [NAMESPACE] } } });
  // The namespace is judged first, before the document, the revision it names and the content.
  const unknown = { status: 404, body: SETTINGS_UNKNOWN };
  expect(await answer('substrat.read-settings', { namespace: 'other' })).toEqual(unknown);
  expect(await answer('substrat.write-settings', { namespace: 'other', document: REFUSED, ifRevision: OTHER_REVISION })).toEqual(unknown);

  expect(await read()).toEqual({ status: 200, body: { result: { document: null, revision: null } } });
  const unsized = await size();
  expect(await write(FIRST, null)).toEqual({ status: 200, body: { result: { revision: first, changed: true } } });
  expect((await size()) - unsized, 'substrat.size grows by at least the bytes written').toBeGreaterThanOrEqual(new TextEncoder().encode(FIRST).length);
  // Byte for byte, and its revision the digest of those bytes.
  expect(await read()).toMatchObject({ status: 200, body: { result: { document: FIRST, revision: first, status: expect.any(String) } } });
  // The stored bytes again: unchanged, whatever ifRevision names.
  for (const ifRevision of [null, first, OTHER_REVISION]) {
    expect(await write(FIRST, ifRevision)).toEqual({ status: 200, body: { result: { revision: first, changed: false } } });
  }
  expect(await write(SECOND, null)).toEqual(conflict(first));
  // A document the driver refuses is a conflict under a stale ifRevision, and refused only under the right one.
  expect(await write(REFUSED, OTHER_REVISION)).toEqual(conflict(first));
  expect(await write(REFUSED, first)).toMatchObject({ status: REFUSAL.status, body: { error: { ...REFUSAL, body: { message: expect.any(String) } } } });
  expect(await write(SECOND, first)).toEqual({ status: 200, body: { result: { revision: second, changed: true } } });

  // The documents travel in the dump, and a commit replaces them.
  type Table = { name: string; ddl: string; columns: string[]; rows: unknown[] };
  const fragments: Table[] = [];
  let cursor: string | null = null;
  do {
    const page = (await answer('substrat.export-page', { cursor, maxBytes: 1024 * 1024 })).body as { result: { tables: Table[]; next: string | null } };
    fragments.push(...page.result.tables.filter((one) => one.name === STORE_SETTINGS_TABLE));
    cursor = page.result.next;
  } while (cursor !== null);
  expect(fragments.length, `${STORE_SETTINGS_TABLE} is in the chain`).toBeGreaterThan(0);
  for (const one of fragments) expect(one.columns).toEqual([...STORE_SETTINGS_COLUMNS]);
  expect(fragments.flatMap((one) => one.rows)).toEqual([[NAMESPACE, SECOND]]);
  const staged = [{ ...fragments[0]!, rows: [[NAMESPACE, FIRST]] }];
  expect(await answer('substrat.stage-page', { stageId: 'settings-stage', seq: 0, tables: staged })).toEqual({ status: 200, body: { result: { staged: true } } });
  expect(await answer('substrat.commit-stage', { stageId: 'settings-stage' })).toMatchObject({ status: 200, body: { result: { tables: 1 } } });
  expect(await read()).toMatchObject({ body: { result: { document: FIRST, revision: first } } });

  // Removed, and removing nothing changes nothing.
  expect(await write(null, OTHER_REVISION)).toEqual(conflict(first));
  expect(await write(null, first)).toEqual({ status: 200, body: { result: { revision: null, changed: true } } });
  expect(await write(null, first)).toEqual({ status: 200, body: { result: { revision: null, changed: false } } });
  expect(await read()).toEqual({ status: 200, body: { result: { document: null, revision: null } } });

  // A wipe removes them.
  expect((await write(SECOND, null)).status).toBe(200);
  expect((await answer('substrat.wipe')).status).toBe(200);
  expect(await read()).toEqual({ status: 200, body: { result: { document: null, revision: null } } });
}

/** A fenced object refuses a settings write before the driver is reached, and answers a settings read (D-71, D-100). */
export async function expectFencedSettings(platform: PlatformCall, name: string): Promise<void> {
  expect((await platform(name, 'substrat.write-settings', { namespace: NAMESPACE, document: FIRST, ifRevision: null })).status).toBe(200);
  expect((await platform(name, 'substrat.fence')).status).toBe(200);
  const refused = await platform(name, 'substrat.write-settings', { namespace: NAMESPACE, document: SECOND, ifRevision: null });
  expect(refused.status).toBe(410);
  expect((JSON.parse(refused.text) as { error: { code: string } }).error.code).toBe('store_fenced');
  // The fence's wipe took the document; the read reaches the driver and says so.
  const read = await platform(name, 'substrat.read-settings', { namespace: NAMESPACE });
  expect({ status: read.status, body: JSON.parse(read.text) as unknown }).toEqual({ status: 200, body: { result: { document: null, revision: null } } });
}
