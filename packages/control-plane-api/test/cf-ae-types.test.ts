import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCfObservabilityReader, createRouterRequestDayReader } from '../src/cf-observability.js';

/**
 * Analytics Engine refuses an `if()` whose branches differ in type, and one such expression costs
 * the whole query. A stub that answers rows whatever it is asked cannot see that, so this one
 * types every `if()` in the SQL first, as the service does: a `doubleN` or a decimal literal makes
 * an expression a double, and `_sample_interval` and whole numbers are integers.
 */

/** Each `if(...)` in `sql`, nested ones included, as its three arguments. */
function ifCalls(sql: string): string[][] {
  return [...sql.matchAll(/\bif\(/g)].map((m) => {
    const args = [''];
    let depth = 0;
    for (let i = m.index + m[0].length; i < sql.length; i++) {
      const ch = sql[i]!;
      if (ch === ')' && depth === 0) break;
      if (ch === ',' && depth === 0) {
        args.push('');
        continue;
      }
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      args[args.length - 1] += ch;
    }
    return args.map((a) => a.trim());
  });
}

const typeOf = (expression: string) => (/\bdouble\d+\b|\d\.\d/.test(expression) ? 'Double' : 'Integer');

function analyticsEngine() {
  const sqls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: { body: string }) => {
      sqls.push(init.body);
      for (const [condition, yes, no] of ifCalls(init.body)) {
        if (typeOf(yes!) !== typeOf(no!)) {
          return new Response(
            `Input was invalid: the 2nd and 3rd arguments to IF() function must have the same type but instead had ${typeOf(yes!)} and ${typeOf(no!)}: if(${condition}, ${yes}, ${no})`,
            { status: 422 },
          );
        }
      }
      return Response.json({ data: [] });
    }),
  );
  return sqls;
}

const reader = createCfObservabilityReader({
  accountId: 'acct',
  apiToken: 't',
  routerDataset: 'router',
  connectorCallsDataset: 'calls',
  egressDataset: 'egress',
});

describe('every Analytics Engine query gives if() two branches of one type', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each<[string, () => Promise<unknown>]>([
    ['tenantMetrics', () => reader.tenantMetrics!({ tenantId: '01TENANT', hours: 1 })],
    ['tenantMetricsSeries', () => reader.tenantMetricsSeries!({ tenantId: '01TENANT', scopeIds: ['01SCOPE'], hours: 1 })],
    ['publicReads', () => reader.publicReads!({ tenantId: '01TENANT', hours: 1 })],
    ['connectorCallsSeries', () => reader.connectorCallsSeries!({ hours: 1 })],
    ['the request rollup', () => createRouterRequestDayReader({ accountId: 'acct', apiToken: 't', routerDataset: 'router' })('2026-10-21')],
  ])('%s', async (_name, read) => {
    const sqls = analyticsEngine();
    await expect(read()).resolves.toEqual([]);
    // The query has an if() for the stub to judge, so a pass is not an empty one.
    expect(ifCalls(sqls[0]!).length).toBeGreaterThan(0);
  });
});
