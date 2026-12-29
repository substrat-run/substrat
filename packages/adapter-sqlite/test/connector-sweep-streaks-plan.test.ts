import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { connectorSweepAttemptsStatement, connectorSweepStreaksStatement, webCryptoSecretBox } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

/** `listConnectorSweepStreaks` reads the sweep record through an index, on this adapter's own schema. */
const SINCE = '2026-12-26T00:00:00.000Z';
/** The names the statements give the sweep table. */
const SWEEP_TABLE = ['o', 'ok', 'a', 'r', 'newest', 't'];

describe('the sweep-streak read', () => {
  it('reads the sweep record through an index', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sweep-streaks-plan-'));
    const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)) });
    try {
      const { directory } = host as unknown as { directory: { prepare(sql: string): { all(...p: string[]): { detail: string }[] } } };
      const steps = [
        connectorSweepStreaksStatement(['a', 'b'], SINCE, [{ id: 'i', unit: 'a', error: null, at: SINCE }]),
        connectorSweepAttemptsStatement(['a', 'b']),
      ].flatMap(({ sql, params }) => directory.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map((r) => r.detail));
      const ofTable = steps.filter((s) => SWEEP_TABLE.includes(/^(?:SCAN|SEARCH) (\w+)/.exec(s)?.[1] ?? ''));
      expect(new Set(ofTable.map((s) => s.split(' ')[1]))).toEqual(new Set(SWEEP_TABLE));
      for (const step of ofTable) {
        expect(step).toEqual(expect.stringMatching(/^SEARCH \w+ USING (COVERING )?INDEX (_substrat_sweep_runs_unit|sqlite_autoindex__substrat_sweep_runs_1) /));
      }
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
