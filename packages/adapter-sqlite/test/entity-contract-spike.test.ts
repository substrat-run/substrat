// SPIKE (target §3, entity contracts): not for merge.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UNSAFE_allowAllChecker } from '@substrat-run/kernel';
import { entityContractSpikeSuite } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

entityContractSpikeSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-ec-spike-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
