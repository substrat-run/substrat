/**
 * `src/script-drift-alert.ts`: the dispatch namespace's scripts held against the catalog the script fee is
 * counted from, once a day. The 21 December invoice is the case: 8,258 scripts, mostly archive and
 * failed-push scripts the catalog did not know of.
 */
import { describe, expect, it } from 'vitest';
import { platformActorId } from '@substrat-run/contracts';
import {
  SCRIPT_DRIFT_OPERATION,
  fileScriptDriftAlert,
  isScriptDrift,
  scriptDriftMessageOf,
  scriptDriftOf,
  scriptDriftThreshold,
} from '../src/script-drift-alert.js';

const ACTOR = platformActorId.parse('01JZ00000000000000000000SV');
const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

function admin() {
  const rows: { operation: string; message: string }[] = [];
  return {
    rows,
    admin: {
      listOpsFailures: async () => rows.map((r) => ({ ...r })) as never,
      recordOpsFailure: async (e: { operation: string; message: string }) => void rows.push({ operation: e.operation, message: e.message }),
    },
  };
}

describe('the threshold', () => {
  it('is 50 scripts on a small namespace and 5 % of Cloudflare\'s count on a large one', () => {
    expect(scriptDriftThreshold(300)).toBe(50);
    expect(scriptDriftThreshold(1_000)).toBe(50);
    expect(scriptDriftThreshold(8_258)).toBeCloseTo(412.9, 5);
    // 413 unknown of 8,258 is over 5 %, which a rounded-up threshold would have let pass.
    expect(isScriptDrift({ unknownToCatalog: 413, missingFromNamespace: 0, namespace: 8_258, catalog: 7_845, threshold: scriptDriftThreshold(8_258) })).toBe(true);
  });
});

describe('the daily reconciliation', () => {
  const known = names('known', 1_000);

  it('compares by name and counts each side that the other does not hold', () => {
    const d = scriptDriftOf([...known, ...names('stray', 7)], [...known, 'catalog-only']);
    expect(d).toMatchObject({ unknownToCatalog: 7, missingFromNamespace: 1, namespace: 1_007, catalog: 1_001 });
  });

  it('files one row, in counts and dollars with no script name, when the namespace holds far more than the catalog, and not again that day', async () => {
    const { rows, admin: a } = admin();
    const opts = { admin: a, actor: ACTOR, day: '2026-12-20', namespaceScripts: async () => [...known, ...names('secret-app', 600)], catalogScripts: async () => known };
    const outcome = await fileScriptDriftAlert(opts);
    expect(outcome).toMatchObject({ status: 'filed', drift: { unknownToCatalog: 600, threshold: 80 } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.operation).toBe(SCRIPT_DRIFT_OPERATION);
    expect(rows[0]!.message).toContain('2026-12-20: the dispatch namespace holds 600 scripts the catalog does not know of ($12.00 a month');
    expect(rows[0]!.message).not.toContain('secret-app');
    expect(await fileScriptDriftAlert(opts)).toEqual({ status: 'skipped', reason: 'already-filed' });
    expect(rows).toHaveLength(1);
  });

  it('says so when the catalog names scripts the namespace lacks, and stays quiet within the threshold', async () => {
    const lacking = scriptDriftOf(known, [...known, ...names('gone', 200)]);
    expect(scriptDriftMessageOf(lacking, '2026-12-20')).toContain('the catalog names 200 scripts the namespace does not hold');
    const quiet = admin();
    const outcome = await fileScriptDriftAlert({ admin: quiet.admin, actor: ACTOR, day: '2026-12-20', namespaceScripts: async () => [...known, ...names('x', 50)], catalogScripts: async () => known });
    expect(outcome).toEqual({ status: 'skipped', reason: 'within-threshold' });
    expect(quiet.rows).toEqual([]);
  });

  it('asks nothing and files nothing without a token or namespace', async () => {
    const { rows, admin: a } = admin();
    let read = 0;
    const outcome = await fileScriptDriftAlert({ admin: a, actor: ACTOR, day: '2026-12-20', namespaceScripts: null, catalogScripts: async () => (read += 1, known) });
    expect(outcome).toEqual({ status: 'skipped', reason: 'not-configured' });
    expect(read).toBe(0);
    expect(rows).toEqual([]);
  });
});
