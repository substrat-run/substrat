// K-70: the directory's outbox to the lake, on the one-database host.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UNSAFE_allowAllChecker, webCryptoSecretBox } from '@substrat-run/kernel';
import { directoryLakeContractSuite } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

directoryLakeContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-directory-lake-'));
  // A box with a key, so the admin archive's seals are the real ones.
  const box = webCryptoSecretBox('test-wrap', crypto.getRandomValues(new Uint8Array(32)));
  // `breakBox` makes every unwrap fail, as a box without the directory's key does.
  let broken = false;
  const secretBox = {
    seal: (plaintext: string) => box.seal(plaintext),
    open: (sealed: Parameters<typeof box.open>[0]) => (broken ? Promise.reject(new Error('this box does not hold that key')) : box.open(sealed)),
  };
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker, secretBox });
  return {
    host,
    breakBox: (b: boolean) => { broken = b; },
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
