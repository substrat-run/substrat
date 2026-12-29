/**
 * #3464 on the Durable Object: the lake's seal on a host with no wrapping key, a host holding another
 * one, and rows from before the lake was sealed. Three hosts over one control plane and one scope namespace,
 * as a control plane deployed without its key and then with it would be.
 */
import { env } from 'cloudflare:test';
import { beforeAll } from 'vitest';
import { lakeSealContractSuite } from '@substrat-run/contract-tests';
import { webCryptoSecretBox } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

lakeSealContractSuite('adapter-cloudflare', async () => {
  const over = (secretBox?: ReturnType<typeof webCryptoSecretBox>) =>
    new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, ...(secretBox ? { secretBox } : {}) });
  const host = over(webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)));
  const keyless = over();
  const otherKey = over(webCryptoSecretBox('rotated-key', new Uint8Array(32).fill(9)));
  return {
    host,
    keyless,
    otherKey,
    vertical: 'connector-vertical',
    cleanup: async () => {
      await Promise.all([host.close(), keyless.close(), otherKey.close()]);
    },
  };
});
