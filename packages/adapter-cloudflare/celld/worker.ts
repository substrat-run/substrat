import superjson from 'superjson';
import { ScopeDO as Scope, ControlPlaneDO as ControlPlane } from '../test/worker.js';

// Keep optional arguments and payloads intact across both JSON hops (HTTP and celld RPC).
async function invoke(target: object, method: string, args: string) {
  const methods = target as Record<string, (...args: unknown[]) => unknown>;
  const result = await methods[method]!(...superjson.parse<unknown[]>(args));
  return superjson.stringify({ result });
}

export class ScopeDO extends Scope {
  contractCall(method: string, args: string) { return invoke(this, method, args); }
}

export class ControlPlaneDO extends ControlPlane {
  contractCall(method: string, args: string) { return invoke(this, method, args); }
}

interface Env {
  SCOPE: DurableObjectNamespace<ScopeDO>;
  CONTROL_PLANE: DurableObjectNamespace<ControlPlaneDO>;
  TOKEN: string;
}

export default {
  async fetch(request: Request, env: Env) {
    (globalThis as { __endLoad?: () => void }).__endLoad?.(); // set by the workerd bundle's banner (setup.mjs)
    if (request.method !== 'POST' || request.headers.get('authorization') !== env.TOKEN) {
      return new Response(superjson.stringify({ error: 'Forbidden' }));
    }
    const { binding, name, method, args } = await request.json<{
      binding: 'SCOPE' | 'CONTROL_PLANE'; name: string; method: string; args: string;
    }>();
    try {
      return new Response(await env[binding].getByName(name).contractCall(method, args));
    } catch (error) {
      return new Response(superjson.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
  },
};
