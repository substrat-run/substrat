/**
 * #3464 on the pure host: the lake's seal on a host with no wrapping key, a host holding another one,
 * and rows from before the lake was sealed. Three hosts over one directory, as a self-host restarted without
 * its key and then with it would be.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contractTestBareOps, lakeSealContractSuite } from '@substrat-run/contract-tests';
import { webCryptoSecretBox } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

lakeSealContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-lake-seal-'));
  const over = (secretBox?: ReturnType<typeof webCryptoSecretBox>) => {
    const h = new SqliteScopeHost({ dir, ...(secretBox ? { secretBox } : {}) });
    for (const [name, handler] of Object.entries(contractTestBareOps)) h.defineOperation(name, handler);
    return h;
  };
  const host = over(webCryptoSecretBox('k', new Uint8Array(32).fill(6)));
  const keyless = over();
  const otherKey = over(webCryptoSecretBox('rotated-k', new Uint8Array(32).fill(8)));
  return {
    host,
    keyless,
    otherKey,
    vertical: 'lake-seal-vertical',
    cleanup: async () => {
      await Promise.all([host.close(), keyless.close(), otherKey.close()]);
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
