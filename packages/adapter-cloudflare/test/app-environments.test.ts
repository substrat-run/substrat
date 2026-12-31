// D-83 (#3530 step 3): an app's environments, and K-64's home scope (#3625), in the ControlPlaneDO.
import { env } from 'cloudflare:test';
import { beforeAll } from 'vitest';
import { appEnvironmentsContractSuite, egressPolicyContractSuite, homeScopeContractSuite } from '@substrat-run/contract-tests';
import { webCryptoSecretBox } from '@substrat-run/kernel';
import { warmControlPlane } from './do-warmup.js';
import { CloudflareScopeHost } from './test-host.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

const fixture = async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  return { host, cleanup: async () => host.close() };
};

appEnvironmentsContractSuite('adapter-cloudflare', fixture);
egressPolicyContractSuite('adapter-cloudflare', fixture);
// #3625 (K-64): the home scope, over the same directory.
homeScopeContractSuite('adapter-cloudflare', fixture);
