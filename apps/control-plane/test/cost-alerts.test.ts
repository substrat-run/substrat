/**
 * #3316 (`src/cost-alerts.ts`): a closed day whose cost jumped is filed once as a `cost.jump` ops-failure
 * row, which the staff failure digest mails. The day of the 19 December scan is the case: a Durable
 * Object class at many times the day before, over its ceiling.
 */
import { describe, expect, it } from 'vitest';
import { platformActorId, type CostAnomalies } from '@substrat-run/contracts';
import { COST_JUMP_OPERATION, costJumpMessageOf, fileCostJumpAlert } from '../src/cost-alerts.js';

const ACTOR = platformActorId.parse('01JZ00000000000000000000SV');
const scan: Pick<CostAnomalies, 'jumps' | 'truncated'> = {
  truncated: false,
  jumps: [
    { day: '2026-12-19', subject: 'class', name: 'TenantDirectoryDO', costUsd: '58.80', previousUsd: '0.04', ratio: 1470, flags: ['ratio', 'absolute'] },
    { day: '2026-12-19', subject: 'total', name: null, costUsd: '70.00', previousUsd: '20.00', ratio: 3.5, flags: ['ratio', 'absolute'] },
    { day: '2026-12-18', subject: 'script', name: 'substrat-router', costUsd: '5.00', previousUsd: '1.00', ratio: 5, flags: ['ratio'] },
  ],
};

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

describe('the daily cost-jump alert', () => {
  it('names the day\'s jumps, the day in total among them, and nothing from another day', () => {
    const text = costJumpMessageOf(scan, '2026-12-19')!;
    expect(text).toContain('2026-12-19: class TenantDirectoryDO: $58.80, 1470× the day before, over its ceiling');
    expect(text).toContain('the day in total: $70.00, 3.5× the day before, over its ceiling');
    expect(text).not.toContain('substrat-router');
    expect(costJumpMessageOf(scan, '2026-12-17')).toBeNull();
  });

  it('files one row for a day with a jump, and not a second time however often the rollup reads on', async () => {
    const { rows, admin: a } = admin();
    const opts = { admin: a, actor: ACTOR, day: '2026-12-19', read: async () => scan };
    expect(await fileCostJumpAlert(opts)).toMatchObject({ status: 'filed' });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.operation).toBe(COST_JUMP_OPERATION);
    expect(await fileCostJumpAlert(opts)).toEqual({ status: 'skipped', reason: 'already-filed' });
    expect(rows).toHaveLength(1);
  });

  it('files nothing for a quiet day or a plane with no rollup, and reads nothing once a day is filed', async () => {
    const quiet = admin();
    expect(await fileCostJumpAlert({ admin: quiet.admin, actor: ACTOR, day: '2026-12-17', read: async () => scan })).toEqual({ status: 'skipped', reason: 'no-jump' });
    expect(await fileCostJumpAlert({ admin: quiet.admin, actor: ACTOR, day: '2026-12-19', read: async () => null })).toEqual({ status: 'skipped', reason: 'no-rollup' });
    expect(quiet.rows).toEqual([]);
    const filed = admin();
    filed.rows.push({ operation: COST_JUMP_OPERATION, message: '2026-12-19: something' });
    let reads = 0;
    await fileCostJumpAlert({ admin: filed.admin, actor: ACTOR, day: '2026-12-19', read: async () => (reads += 1, scan) });
    expect(reads).toBe(0);
  });
});
