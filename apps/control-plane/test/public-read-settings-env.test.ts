import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { observabilityOptionsFor, passPublicReadsUploadOptions, wfpUploaderOptionsFor } from '../src/worker.js';

type WorkerEnv = Parameters<typeof wfpUploaderOptionsFor>[0];

/**
 * D-86, row 32: production's wrangler config states neither EGRESS_ANALYTICS_DATASET nor
 * PASS_PUBLIC_READS_SERVICE, so each is switched on as a secret (a var of the same name would make
 * the deploy refuse it). That is inert only if unset reads exactly as the blank both used to be.
 */
describe('the D-86 control-plane settings: unset reads as blank (row 32)', () => {
  const base = { CF_API_TOKEN: 'token', CF_ACCOUNT_ID: 'account', DISPATCH_NAMESPACE: 'substrat-verticals' } as unknown as WorkerEnv;
  const read = (over: Record<string, string>) => {
    const config = { ...base, ...over } as WorkerEnv;
    return {
      upload: passPublicReadsUploadOptions(config),
      uploader: wfpUploaderOptionsFor(config)!.passPublicReads,
      egressDataset: observabilityOptionsFor(config)!.egressDataset,
    };
  };

  it('binds no pass box to the budget and reads no egress dataset, unset as blank', () => {
    const unset = read({});
    expect(unset).toEqual({ upload: {}, uploader: undefined, egressDataset: undefined });
    expect(read({ EGRESS_ANALYTICS_DATASET: '', PASS_PUBLIC_READS_SERVICE: '' })).toEqual(unset);
  });

  it('the reader counts the lines of this environment’s own namespaces, the apps’ first', () => {
    expect(observabilityOptionsFor(base)!.namespaces).toEqual(['substrat-verticals']);
    expect(observabilityOptionsFor({ ...base, OUTSIDE_CONNECTOR_NAMESPACE: 'further' } as WorkerEnv)!.namespaces).toEqual(['substrat-verticals', 'further']);
  });

  it('production config, this suite’s environment, states neither, so a secret can', () => {
    expect(env).not.toHaveProperty('EGRESS_ANALYTICS_DATASET');
    expect(env).not.toHaveProperty('PASS_PUBLIC_READS_SERVICE');
  });
});
