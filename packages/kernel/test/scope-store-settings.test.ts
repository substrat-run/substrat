import { describe, expect, it } from 'vitest';
import { errorCodeOf, settingsRevision, STORE_SETTINGS_COLUMNS, STORE_SETTINGS_TABLE, StoreError, type StoreRequest } from '@substrat-run/contracts';
import { callReservedStoreOperation } from '../src/scope-store.js';

/**
 * D-100: the platform's caller checks a settings document before anything is signed, and checks a
 * settings answer against the digest of the document it is about, so every host that reaches a store
 * through it refuses a driver that stores one document and reports another.
 */
const caught = (promise: Promise<unknown>) => promise.then(() => undefined, (error: unknown) => error);

/** A store that answers `answer` and records what it was sent. */
const store = (answer: unknown) => {
  const sent: StoreRequest[] = [];
  return {
    sent,
    send: async (request: StoreRequest) => {
      sent.push(request);
      return answer;
    },
  };
};

const DOCUMENT = '{ "start": "r1", "cap": 1000 }';

describe('callReservedStoreOperation and the settings operations (D-100)', () => {
  it('sends a read and a write, and passes what a driver answers back parsed', async () => {
    const revision = await settingsRevision(DOCUMENT);
    const read = store({ result: { document: DOCUMENT, revision, status: 'building' } });
    expect(await callReservedStoreOperation(read.send, 'substrat.read-settings', { namespace: 'index' })).toEqual({ document: DOCUMENT, revision, status: 'building' });
    expect(read.sent).toEqual([{ operation: 'substrat.read-settings', input: { namespace: 'index' } }]);
    const write = store({ result: { revision, changed: true } });
    expect(await callReservedStoreOperation(write.send, 'substrat.write-settings', { namespace: 'index', document: DOCUMENT, ifRevision: null })).toEqual({
      revision,
      changed: true,
    });
    const removed = store({ result: { revision: null, changed: false } });
    expect(await callReservedStoreOperation(removed.send, 'substrat.write-settings', { namespace: 'index', document: null, ifRevision: revision })).toEqual({
      revision: null,
      changed: false,
    });
  });

  it.each([
    ['a key named twice', '{"cap":1,"cap":2}'],
    ['a byte order mark', '﻿{}'],
    ['an array at the top', '[]'],
    ['text that is not JSON', '{cap:1}'],
    ['a document past 16 KiB', `{"a":"${'x'.repeat(16 * 1024)}"}`],
  ])('refuses %s before send is called, as validation_failed', async (_label, document) => {
    const target = store({ result: { revision: null, changed: false } });
    const refusal = await caught(callReservedStoreOperation(target.send, 'substrat.write-settings', { namespace: 'index', document, ifRevision: null }));
    expect(errorCodeOf(refusal)).toBe('validation_failed');
    expect(target.sent).toEqual([]);
  });

  it.each([
    ['substrat.read-settings', { namespace: 'Index' }],
    ['substrat.read-settings', undefined],
    ['substrat.write-settings', { namespace: 'index', document: '{}' }],
    ['substrat.write-settings', { namespace: 'index', document: {}, ifRevision: null }],
    ['substrat.write-settings', { namespace: 'index', document: '{}', ifRevision: 'not-a-digest' }],
  ] as const)('refuses %s with input %j before send is called', async (operation, input) => {
    const target = store({ result: {} });
    expect(errorCodeOf(await caught(callReservedStoreOperation(target.send, operation, input)))).toBe('validation_failed');
    expect(target.sent).toEqual([]);
  });

  it('refuses a stage page whose settings rows a write would be refused for, before send is called', async () => {
    const settings = (document: string) => ({ name: STORE_SETTINGS_TABLE, ddl: 'settings', columns: [...STORE_SETTINGS_COLUMNS], rows: [['index', document]] });
    const target = store({ result: { staged: true } });
    const refusal = await caught(callReservedStoreOperation(target.send, 'substrat.stage-page', { stageId: 's1', seq: 0, tables: [settings('[]')] }));
    expect(errorCodeOf(refusal)).toBe('validation_failed');
    expect((refusal as Error).message).toMatch(/substrat\.stage-page refused a page that holds a _substrat_settings row for the namespace 'index' whose document is refused/);
    expect(target.sent).toEqual([]);
    expect(await callReservedStoreOperation(target.send, 'substrat.stage-page', { stageId: 's1', seq: 0, tables: [settings(DOCUMENT)] })).toEqual({ staged: true });
  });

  it('a write answered with the revision of another document is a 502: the driver broke the contract', async () => {
    const other = await settingsRevision('{}');
    const error = await caught(
      callReservedStoreOperation(store({ result: { revision: other, changed: true } }).send, 'substrat.write-settings', {
        namespace: 'index',
        document: DOCUMENT,
        ifRevision: null,
      }),
    );
    expect(error).toBeInstanceOf(StoreError);
    expect(error).toMatchObject({ storeCode: 'substrat.bad_envelope', storeStatus: 502 });
  });

  it('a removal answered with a revision, or a write answered with none, is a 502', async () => {
    const revision = await settingsRevision(DOCUMENT);
    const removal = caught(
      callReservedStoreOperation(store({ result: { revision, changed: true } }).send, 'substrat.write-settings', { namespace: 'index', document: null, ifRevision: revision }),
    );
    expect(await removal).toMatchObject({ storeCode: 'substrat.bad_envelope', storeStatus: 502 });
    const write = caught(
      callReservedStoreOperation(store({ result: { revision: null, changed: true } }).send, 'substrat.write-settings', { namespace: 'index', document: DOCUMENT, ifRevision: null }),
    );
    expect(await write).toMatchObject({ storeCode: 'substrat.bad_envelope', storeStatus: 502 });
  });

  it('a read whose revision is not the digest of its document is a 502', async () => {
    const answer = { result: { document: DOCUMENT, revision: await settingsRevision('{}') } };
    expect(await caught(callReservedStoreOperation(store(answer).send, 'substrat.read-settings', { namespace: 'index' }))).toMatchObject({
      storeCode: 'substrat.bad_envelope',
      storeStatus: 502,
    });
    // Both null or both set: a document with no revision is no answer either.
    const half = { result: { document: DOCUMENT, revision: null } };
    expect(await caught(callReservedStoreOperation(store(half).send, 'substrat.read-settings', { namespace: 'index' }))).toMatchObject({ storeStatus: 502 });
  });

  it('settings_conflict arrives as the store\'s 409, carrying the revision stored now', async () => {
    const revision = await settingsRevision('{}');
    const error = await caught(
      callReservedStoreOperation(store({ error: { code: 'settings_conflict', status: 409, body: { revision } } }).send, 'substrat.write-settings', {
        namespace: 'index',
        document: DOCUMENT,
        ifRevision: null,
      }),
    );
    expect(error).toBeInstanceOf(StoreError);
    expect(error).toMatchObject({ code: 'conflict', storeCode: 'settings_conflict', storeStatus: 409, storeBody: { revision } });
    // Nothing stored now is a revision of null.
    const none = await caught(
      callReservedStoreOperation(store({ error: { code: 'settings_conflict', status: 409, body: { revision: null } } }).send, 'substrat.write-settings', {
        namespace: 'index',
        document: DOCUMENT,
        ifRevision: revision,
      }),
    );
    expect(none).toMatchObject({ storeCode: 'settings_conflict', storeStatus: 409, storeBody: { revision: null } });
  });

  it('a settings_conflict that names no revision stored now is a 502', async () => {
    for (const body of [undefined, {}, { revision: 'r1' }]) {
      const error = await caught(
        callReservedStoreOperation(store({ error: { code: 'settings_conflict', status: 409, ...(body ? { body } : {}) } }).send, 'substrat.write-settings', {
          namespace: 'index',
          document: DOCUMENT,
          ifRevision: null,
        }),
      );
      expect(error, JSON.stringify(body)).toMatchObject({ storeCode: 'substrat.bad_envelope', storeStatus: 502 });
    }
  });

  it('a settings_conflict naming the ifRevision sent, or the digest of the document sent, is a 502: neither is a conflict', async () => {
    const revision = await settingsRevision(DOCUMENT);
    const other = await settingsRevision('{}');
    const cases = [
      // The stored revision is the one the writer named, so the write was no conflict.
      { document: DOCUMENT, ifRevision: other, stored: other },
      // A first write onto nothing stored.
      { document: DOCUMENT, ifRevision: null, stored: null },
      // The stored document is byte for byte the one sent, which answers changed: false.
      { document: DOCUMENT, ifRevision: null, stored: revision },
      { document: DOCUMENT, ifRevision: other, stored: revision },
      // A removal of nothing stored, which answers changed: false.
      { document: null, ifRevision: other, stored: null },
    ];
    for (const { document, ifRevision, stored } of cases) {
      const error = await caught(
        callReservedStoreOperation(store({ error: { code: 'settings_conflict', status: 409, body: { revision: stored } } }).send, 'substrat.write-settings', {
          namespace: 'index',
          document,
          ifRevision,
        }),
      );
      expect(error, JSON.stringify({ document, ifRevision, stored })).toMatchObject({ storeCode: 'substrat.bad_envelope', storeStatus: 502 });
    }
    // A removal refused because another document is stored now is a conflict.
    const removal = await caught(
      callReservedStoreOperation(store({ error: { code: 'settings_conflict', status: 409, body: { revision } } }).send, 'substrat.write-settings', {
        namespace: 'index',
        document: null,
        ifRevision: other,
      }),
    );
    expect(removal).toMatchObject({ storeCode: 'settings_conflict', storeStatus: 409, storeBody: { revision } });
  });

  it('settings_unknown and settings_refused arrive at the store\'s status, with the refusal\'s sentence', async () => {
    const unknown = await caught(
      callReservedStoreOperation(store({ error: { code: 'settings_unknown', status: 404 } }).send, 'substrat.read-settings', { namespace: 'index' }),
    );
    expect(unknown).toMatchObject({ code: 'not_found', storeCode: 'settings_unknown', storeStatus: 404 });
    const message = 'a cap is a positive integer';
    const refused = await caught(
      callReservedStoreOperation(store({ error: { code: 'settings_refused', status: 422, body: { message } } }).send, 'substrat.write-settings', {
        namespace: 'index',
        document: DOCUMENT,
        ifRevision: null,
      }),
    );
    expect(refused).toMatchObject({ code: 'validation_failed', storeCode: 'settings_refused', storeStatus: 422, storeBody: { message } });
  });

  it('a platform code from the store, settings_conflict prefixed among them, is a 502', async () => {
    const error = await caught(
      callReservedStoreOperation(store({ error: { code: 'substrat.settings_conflict', status: 409, body: { revision: null } } }).send, 'substrat.write-settings', {
        namespace: 'index',
        document: DOCUMENT,
        ifRevision: null,
      }),
    );
    expect(error).toMatchObject({ storeCode: 'substrat.bad_envelope', storeStatus: 502 });
  });
});
