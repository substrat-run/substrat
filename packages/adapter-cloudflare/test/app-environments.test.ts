// D-83 (#3530 step 3): an app's environments, in the ControlPlaneDO.
import { env } from 'cloudflare:test';
import { beforeAll } from 'vitest';
import { appEnvironmentsContractSuite } from '@substrat-run/contract-tests';
import { warmControlPlane } from './do-warmup.js';
import { CloudflareScopeHost } from './test-host.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

appEnvironmentsContractSuite('adapter-cloudflare', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  return { host, cleanup: async () => host.close() };
});
