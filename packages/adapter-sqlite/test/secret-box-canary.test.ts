/**
 * #3464 on the pure host: the SecretBox canary through the directory's own tables. Each case's
 * directory is a fresh one; every host over it is a host of the same process, as a restart is.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contractTestBareOps, secretBoxCanaryContractSuite } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

secretBoxCanaryContractSuite('adapter-sqlite', async () => {
  const dirs: string[] = [];
  const hosts: SqliteScopeHost[] = [];
  return {
    directory: async () => {
      const dir = mkdtempSync(join(tmpdir(), 'substrat-canary-'));
      dirs.push(dir);
      return {
        vertical: 'canary-vertical',
        host: (secretBox, secretBoxCanary) => {
          const h = new SqliteScopeHost({ dir, secretBox, secretBoxCanary });
          for (const [name, handler] of Object.entries(contractTestBareOps)) h.defineOperation(name, handler);
          hosts.push(h);
          return h;
        },
      };
    },
    cleanup: async () => {
      await Promise.all(hosts.map((h) => h.close()));
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    },
  };
});
