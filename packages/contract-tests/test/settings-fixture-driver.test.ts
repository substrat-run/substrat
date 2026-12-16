import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STORE_SETTINGS_COLUMNS, STORE_SETTINGS_TABLE, STORE_STAGE_MAX_AGE_MS, type StoreResponse } from '@substrat-run/contracts';
import { answerSettingsFixture, type SettingsFixtureStorage } from '../src/settings-fixture-driver.js';

/**
 * The settings fixture writes out contracts' constants, so a store script bundles nothing but it, and
 * its Python twin writes them out too. These hold both equal to contracts, and the twin's table to the
 * fixture's; the runner suite and the workerd tests hold the rest of their contract (D-100).
 */
const storage = (): SettingsFixtureStorage => {
  const map = new Map<string, unknown>();
  return {
    get: (key) => structuredClone(map.get(key)),
    put: (key, value) => void map.set(key, structuredClone(value)),
    delete: (key) => map.delete(key),
    list: ({ prefix }) => [...map].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)),
  };
};
const result = (answer: StoreResponse) => ('result' in answer ? answer.result : answer);

describe('the settings fixture keeps contracts\' names and ages (D-100, D-69)', () => {
  it(`exports ${STORE_SETTINGS_TABLE} with contracts' columns`, async () => {
    const page = result(await answerSettingsFixture(storage(), { operation: 'substrat.export-page', input: { cursor: '1', maxBytes: 1 } }, 0)) as {
      tables: { name: string; columns: string[] }[];
    };
    expect(page.tables).toMatchObject([{ name: STORE_SETTINGS_TABLE, columns: [...STORE_SETTINGS_COLUMNS] }]);
  });

  it('drops a stage left untouched for longer than STORE_STAGE_MAX_AGE_MS, and keeps one that is not', async () => {
    for (const [idle, kept] of [
      [STORE_STAGE_MAX_AGE_MS, true],
      [STORE_STAGE_MAX_AGE_MS + 1, false],
    ] as const) {
      const kv = storage();
      await answerSettingsFixture(kv, { operation: 'substrat.stage-page', input: { stageId: 's1', seq: 0, tables: [] } }, 0);
      const discarded = await answerSettingsFixture(kv, { operation: 'substrat.discard-stage', input: { stageId: 's1' } }, idle);
      expect(result(discarded), String(idle)).toEqual({ discarded: kept });
    }
  });
});

/** A top-level `NAME = value` of the Python fixture, as its source spells it. */
const PYTHON_FIXTURE = readFileSync(new URL('../../store-entry-python/src/driver_settings_fixture/store.py', import.meta.url), 'utf8');
const pythonConstant = (name: string): string => {
  const line = new RegExp(`^${name} = (.+)$`, 'm').exec(PYTHON_FIXTURE);
  if (!line) throw new Error(`the Python fixture defines no ${name}`);
  return line[1]!.trim();
};
/** A Python sum of products of integer literals, such as `6 * 3_600_000 + 1`. */
const pythonArithmetic = (text: string): number => {
  expect(text, 'integer literals, * and + only').toMatch(/^[\d_]+(\s*[*+]\s*[\d_]+)*$/);
  return text.split('+').reduce((sum, term) => sum + term.split('*').reduce((product, factor) => product * Number(factor.trim().replaceAll('_', '')), 1), 0);
};

describe('the Python settings fixture keeps contracts\' names and ages, and the fixture\'s table (D-100, D-69)', () => {
  it('names the table, its columns, its DDL and the stage age as contracts and the JavaScript fixture do', async () => {
    expect(JSON.parse(pythonConstant('TABLE'))).toBe(STORE_SETTINGS_TABLE);
    expect(JSON.parse(pythonConstant('COLUMNS'))).toEqual([...STORE_SETTINGS_COLUMNS]);
    const page = result(await answerSettingsFixture(storage(), { operation: 'substrat.export-page', input: { cursor: '1', maxBytes: 1 } }, 0)) as {
      tables: { ddl: string }[];
    };
    expect(JSON.parse(pythonConstant('DDL'))).toBe(page.tables[0]!.ddl);
    expect(pythonArithmetic(pythonConstant('STAGE_MAX_AGE_MS'))).toBe(STORE_STAGE_MAX_AGE_MS);
  });
});
