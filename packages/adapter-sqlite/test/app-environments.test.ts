// D-83 (#3530 step 3): an app's environments, and K-64's home scope (#3625), on the one-database host.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'better-sqlite3';
import { UNSAFE_allowAllChecker, webCryptoSecretBox } from '@substrat-run/kernel';
import { appEnvironmentsContractSuite, egressPolicyContractSuite, homeScopeContractSuite } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

const fixture = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-app-environments-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  return {
    host,
    plantEgressPolicies: async (tenant: string, column: string) => {
      (host as unknown as { directory: Database }).directory.prepare('UPDATE tenants SET egress_policies = ? WHERE tenant_id = ?').run(column, tenant);
    },
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
};

appEnvironmentsContractSuite('adapter-sqlite', fixture);
egressPolicyContractSuite('adapter-sqlite', fixture);
// #3625 (K-64): the home scope, over the same directory.
homeScopeContractSuite('adapter-sqlite', fixture);
