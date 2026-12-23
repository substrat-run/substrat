// K-70: the directory's outbox to the lake, in the ControlPlaneDO, where the hosted directory lives:
// its triggers, its AUTOINCREMENT and its column read are workerd's SQLite, not node's.
import { env } from 'cloudflare:test';
import { beforeAll } from 'vitest';
import { directoryLakeContractSuite } from '@substrat-run/contract-tests';
import { webCryptoSecretBox } from '@substrat-run/kernel';
import { warmControlPlane } from './do-warmup.js';
import { CloudflareScopeHost } from './test-host.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

directoryLakeContractSuite('adapter-cloudflare', async () => {
  // A box with a key, so the admin archive's seals are the real ones.
  const box = webCryptoSecretBox('test-wrap', crypto.getRandomValues(new Uint8Array(32)));
  // `breakBox` makes every unwrap fail, as a box without the directory's key does.
  let broken = false;
  const secretBox = {
    seal: (plaintext: string) => box.seal(plaintext),
    open: (sealed: Parameters<typeof box.open>[0]) => (broken ? Promise.reject(new Error('this box does not hold that key')) : box.open(sealed)),
  };
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox });
  return { host, breakBox: (b: boolean) => { broken = b; }, cleanup: async () => host.close() };
});
