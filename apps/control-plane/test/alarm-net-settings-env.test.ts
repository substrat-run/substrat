import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { wfpUploaderOptionsFor } from '../src/worker.js';

type WorkerEnv = Parameters<typeof wfpUploaderOptionsFor>[0];

/**
 * K-69: `VERTICAL_EXECUTOR_FIRST_DUE` and `VERTICAL_SWEEP_NET` reach the uploader as its per-app options,
 * and unset, blank or refused they reach it as nothing at all, so the upload is what it was before them.
 */
describe('the K-69 alarm and net settings', () => {
  const base = { CF_API_TOKEN: 'token', CF_ACCOUNT_ID: 'account', DISPATCH_NAMESPACE: 'substrat-verticals' } as unknown as WorkerEnv;
  const read = (over: Record<string, string>) => {
    const { executorFirstDueApps, sweepNet } = wfpUploaderOptionsFor({ ...base, ...over } as WorkerEnv)!;
    return { executorFirstDueApps, sweepNet };
  };

  it('unset, blank or refused, hand the uploader nothing; set, the apps and the mode they name', () => {
    const nothing = { executorFirstDueApps: undefined, sweepNet: undefined };
    expect(read({})).toEqual(nothing);
    expect(read({ VERTICAL_EXECUTOR_FIRST_DUE: '', VERTICAL_SWEEP_NET: ' ' })).toEqual(nothing);
    expect(read({ VERTICAL_EXECUTOR_FIRST_DUE: 'alarm', VERTICAL_SWEEP_NET: 'on' })).toEqual(nothing);
    expect(read({ VERTICAL_EXECUTOR_FIRST_DUE: 'acme/todo', VERTICAL_SWEEP_NET: 'compare:all' })).toEqual({
      executorFirstDueApps: new Set(['acme/todo']),
      sweepNet: { mode: 'compare', apps: 'all' },
    });
  });

  it('no wrangler config of this suite sets either', () => {
    expect(env).not.toHaveProperty('VERTICAL_EXECUTOR_FIRST_DUE');
    expect(env).not.toHaveProperty('VERTICAL_SWEEP_NET');
  });
});
