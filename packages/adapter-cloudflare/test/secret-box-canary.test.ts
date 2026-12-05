/**
 * #3464 on the Durable Object: the SecretBox canary through the ControlPlaneDO's own tables. Each
 * case's directory is its own ControlPlaneDO, reached by name: the host always asks its namespace for
 * `control-plane`, and this namespace answers each directory's name instead.
 */
import { env } from 'cloudflare:test';
import { secretBoxCanaryContractSuite } from '@substrat-run/contract-tests';
import { CloudflareScopeHost } from './test-host.js';

secretBoxCanaryContractSuite('adapter-cloudflare', async () => {
  let n = 0;
  const hosts: CloudflareScopeHost[] = [];
  return {
    directory: async () => {
      const name = `control-plane-canary-${++n}-${Date.now()}`;
      const controlPlane = {
        idFromName: (asked: string) => env.CONTROL_PLANE.idFromName(asked === 'control-plane' ? name : asked),
        get: (id: DurableObjectId) => env.CONTROL_PLANE.get(id),
      } as unknown as typeof env.CONTROL_PLANE;
      return {
        vertical: 'connector-vertical',
        host: (secretBox, secretBoxCanary) => {
          const h = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane, secretBox, secretBoxCanary });
          hosts.push(h);
          return h;
        },
      };
    },
    cleanup: async () => {
      await Promise.all(hosts.map((h) => h.close()));
    },
  };
});
