import { describe, expect, it } from 'vitest';
import { STORE_SETTINGS_COLUMNS, STORE_SETTINGS_TABLE } from '@substrat-run/contracts';
import { restoreSettingsWarnings, settingsDroppedSentence, type BackupStoreDump, type LiveStoreSettings } from '../src/restore-settings-warning.js';

/**
 * What an import of a backup does to a store's settings, said before it runs (D-100): each warning
 * the decision names, and none when the backup and the live store agree byte for byte.
 */

const ON = '{"on":true}';
const OFF = '{"on":false}';

/** A backup's store: its settings table (or none) beside another table the restore carries. */
const backupStore = (binding: string, documents: Record<string, string> | null, columns: readonly string[] = STORE_SETTINGS_COLUMNS): BackupStoreDump => ({
  binding,
  tables: [
    { name: 'notes', columns: ['id'], rows: [['n1']] },
    ...(documents === null
      ? []
      : [{
          name: STORE_SETTINGS_TABLE,
          columns,
          rows: Object.entries(documents).map(([namespace, document]) => (columns[0] === 'namespace' ? [namespace, document] : [document, namespace])),
        }]),
  ],
});

const live = (binding: string, namespaces: Record<string, string | null>): LiveStoreSettings => ({
  binding,
  namespaces: Object.entries(namespaces).map(([namespace, document]) => ({ namespace, document })),
});

describe('what a restore does to a store’s settings, said before it runs (D-100)', () => {
  it('says nothing when the backup and the live store agree byte for byte', () => {
    expect(restoreSettingsWarnings([live('GRAPH', { index: ON, cap: OFF })], [backupStore('GRAPH', { index: ON, cap: OFF })])).toEqual([]);
  });

  it('says nothing when nothing is set on either side, whether or not the backup has the table', () => {
    expect(restoreSettingsWarnings([live('GRAPH', { index: null })], [backupStore('GRAPH', null)])).toEqual([]);
    expect(restoreSettingsWarnings([live('GRAPH', { index: null })], [backupStore('GRAPH', {})])).toEqual([]);
    expect(restoreSettingsWarnings([live('GRAPH', { index: null })], [])).toEqual([]);
  });

  it('warns when the backup holds no settings table and a namespace is set live', () => {
    const warnings = restoreSettingsWarnings([live('GRAPH', { index: ON, cap: null })], [backupStore('GRAPH', null)]);
    expect(warnings).toEqual([
      {
        binding: 'GRAPH',
        namespace: null,
        reason: 'no-settings-table',
        message: 'The backup holds no settings for the store GRAPH. After the restore, its settings (index) are back at the driver’s default, and stay so until someone sets them again.',
      },
    ]);
  });

  it('says nothing of a store the backup carries no dump of: the restore leaves it and its settings as they are', () => {
    expect(restoreSettingsWarnings([live('GRAPH', { index: ON })], [backupStore('OTHER', { index: ON })])).toEqual([]);
    // The dashboard's own export ships no stores at all.
    expect(restoreSettingsWarnings([live('GRAPH', { index: ON })], [])).toEqual([]);
  });

  it('warns for a namespace that is set live and has no row in the backup’s table', () => {
    const warnings = restoreSettingsWarnings([live('GRAPH', { index: ON, cap: OFF })], [backupStore('GRAPH', { cap: OFF })]);
    expect(warnings).toEqual([
      {
        binding: 'GRAPH',
        namespace: 'index',
        reason: 'namespace-missing',
        message: 'The backup holds no index settings for the store GRAPH, which are set now. After the restore they are back at the driver’s default.',
      },
    ]);
  });

  it('does not warn for a namespace that is set neither live nor in the backup', () => {
    expect(restoreSettingsWarnings([live('GRAPH', { index: ON, cap: null })], [backupStore('GRAPH', { index: ON })])).toEqual([]);
  });

  it('warns when the backup holds another document than the live one', () => {
    const warnings = restoreSettingsWarnings([live('GRAPH', { index: ON })], [backupStore('GRAPH', { index: OFF })]);
    expect(warnings).toEqual([
      {
        binding: 'GRAPH',
        namespace: 'index',
        reason: 'document-differs',
        message: 'The backup holds other index settings for the store GRAPH than the ones set now. The restore replaces them with the backup’s.',
      },
    ]);
  });

  it('holds the documents to the byte: the same JSON in other whitespace is another document', () => {
    expect(restoreSettingsWarnings([live('GRAPH', { index: '{"on":true}' })], [backupStore('GRAPH', { index: '{ "on": true }' })]).map((w) => w.reason)).toEqual(['document-differs']);
  });

  it('warns when the backup sets a namespace that is not set live, since the restore switches it on', () => {
    const warnings = restoreSettingsWarnings([live('GRAPH', { index: null })], [backupStore('GRAPH', { index: ON })]);
    expect(warnings).toEqual([
      {
        binding: 'GRAPH',
        namespace: 'index',
        reason: 'document-differs',
        message: 'The backup sets index for the store GRAPH, which is not set now. The restore sets it.',
      },
    ]);
  });

  it('reads the backup’s rows by column name, whatever order the dump gives them in', () => {
    expect(restoreSettingsWarnings([live('GRAPH', { index: ON })], [backupStore('GRAPH', { index: ON }, ['document', 'namespace'])])).toEqual([]);
  });

  it('warns that the backup’s settings are left out when the release the store runs takes none', () => {
    const warnings = restoreSettingsWarnings([live('GRAPH', {})], [backupStore('GRAPH', { index: ON })]);
    expect(warnings).toEqual([
      {
        binding: 'GRAPH',
        namespace: null,
        reason: 'release-takes-none',
        message: 'The store GRAPH takes no settings, so the settings in the backup are not applied.',
      },
    ]);
  });

  it('says nothing about a release that takes none when the backup holds no settings to leave out', () => {
    expect(restoreSettingsWarnings([live('GRAPH', {})], [backupStore('GRAPH', null)])).toEqual([]);
    expect(restoreSettingsWarnings([live('GRAPH', {})], [backupStore('GRAPH', {})])).toEqual([]);
  });

  it('judges each store on its own, in the order the live stores came', () => {
    const warnings = restoreSettingsWarnings(
      [live('DOCS', { index: ON }), live('GRAPH', { index: ON }), live('LOG', {})],
      [backupStore('GRAPH', { index: ON }), backupStore('DOCS', { index: OFF }), backupStore('LOG', { index: ON })],
    );
    expect(warnings.map((w) => [w.binding, w.reason])).toEqual([['DOCS', 'document-differs'], ['LOG', 'release-takes-none']]);
  });
});

describe('what a finished restore says of the settings it left out', () => {
  it('says nothing when none were left out', () => {
    expect(settingsDroppedSentence(undefined, [])).toBeNull();
    expect(settingsDroppedSentence([], [backupStore('GRAPH', { index: ON })])).toBeNull();
  });

  it('names the store, or the stores, whose backup held settings', () => {
    const backup = [backupStore('DOCS', { index: ON }), backupStore('GRAPH', { index: ON })];
    expect(settingsDroppedSentence(['GRAPH'], backup)).toBe('The settings in the backup were not applied for the store GRAPH, because it takes no settings.');
    expect(settingsDroppedSentence(['DOCS', 'GRAPH'], backup)).toBe('The settings in the backup were not applied for the stores DOCS, GRAPH, because they take no settings.');
  });

  it('names no store whose backup held no settings, though the plane lists it', () => {
    expect(settingsDroppedSentence(['GRAPH'], [backupStore('GRAPH', null)])).toBeNull();
    expect(settingsDroppedSentence(['GRAPH'], [backupStore('GRAPH', {})])).toBeNull();
    expect(settingsDroppedSentence(['GRAPH'], [])).toBeNull();
    expect(settingsDroppedSentence(['DOCS', 'GRAPH'], [backupStore('GRAPH', { index: ON }), backupStore('DOCS', null)])).toBe(
      'The settings in the backup were not applied for the store GRAPH, because it takes no settings.',
    );
  });
});
