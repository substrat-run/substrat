// A platform address an archived app keeps, in the ControlPlaneDO.
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll } from 'vitest';
import { heldHostnamesContractSuite } from '@substrat-run/contract-tests';
import { warmControlPlane } from './do-warmup.js';
import { CloudflareScopeHost } from './test-host.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

heldHostnamesContractSuite('adapter-cloudflare', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  return {
    host,
    setArchivedAt: async (scope, at) => {
      await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_i, state) =>
        void state.storage.sql.exec('UPDATE scopes SET archived_at = ? WHERE scope_id = ?', at, scope));
    },
    cleanup: async () => host.close(),
  };
});
