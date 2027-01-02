import superjson from 'superjson';
import { inject, vi } from 'vitest';
import { connectorTestFetch, scopeHostContractSuite } from '@substrat-run/contract-tests';
import { UNSAFE_allowAllChecker, webCryptoSecretBox } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../test/test-host.js';

vi.mock('cloudflare:workers', () => ({ env: {}, DurableObject: class {}, RpcTarget: class {}, WorkerEntrypoint: class {} }));

function namespace(binding) {
  const { url, token } = inject('celld');
  return {
    idFromName: (name) => name,
    get: (name) => new Proxy({}, {
      get: (_, method) => async (...args) => {
        const response = await fetch(url, {
          method: 'POST',
          headers: { authorization: token },
          body: JSON.stringify({ binding, name, method, args: superjson.stringify(args) }),
        });
        if (!response.ok) throw new Error(`${binding}.${method}: ${await response.text()}`);
        const reply = superjson.parse(await response.text());
        if (reply.error !== undefined) throw new Error(reply.error);
        return reply.result;
      },
    }),
  };
}

scopeHostContractSuite(process.env.CONTRACT_RUNTIME === 'workerd' ? 'workerd' : 'celld', async () => {
  const host = new CloudflareScopeHost({
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    fetch: connectorTestFetch,
    scope: namespace('SCOPE'),
    controlPlane: namespace('CONTROL_PLANE'),
    checker: UNSAFE_allowAllChecker,
  });
  return { host, cleanup: async () => host.close() };
}, { supportsRuntimeRegistration: false });
