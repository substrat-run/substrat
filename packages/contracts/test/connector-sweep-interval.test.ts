import { describe, expect, it } from 'vitest';
import { verticalConnectorDeclaration } from '../src/index.js';

const declare = (over: Record<string, unknown>) =>
  verticalConnectorDeclaration.safeParse({
    provider: 'acme.box', label: 'Box', description: '', fields: [{ key: 'token', label: 'Token', secret: true }],
    grants: [], events: [], sweeps: true, binds: false, dispatches: false, ...over,
  });

describe('how often a connector asks to be swept', () => {
  it.each([{ sweepEveryMinutes: 15 }, { sweepEveryMinutes: 1440 }, {}])('admits %j', (over) => {
    expect(declare(over).data).toMatchObject(over);
  });

  it.each([14, 1441, 60.5, '60', null, Number.POSITIVE_INFINITY])('refuses %j in one sentence', (sweepEveryMinutes) => {
    expect([...new Set(declare({ sweepEveryMinutes }).error?.issues.map((i) => i.message))]).toEqual([
      'sweepEveryMinutes is a whole number of minutes, from 15 to 1440 (a day)',
    ]);
  });

  it('refuses one on a connector that sweeps nothing', () => {
    expect(declare({ sweepEveryMinutes: 60, sweeps: false }).error?.issues.map((i) => i.message)).toEqual([
      'sweepEveryMinutes says how often sweep runs, and this connector defines no sweep',
    ]);
  });
});
