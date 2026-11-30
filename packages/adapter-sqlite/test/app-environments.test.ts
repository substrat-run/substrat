// D-83 (#3530 step 3): an app's environments, on the one-database host.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UNSAFE_allowAllChecker } from '@substrat-run/kernel';
import { appEnvironmentsContractSuite } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

appEnvironmentsContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-app-environments-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
