import { WorkerEntrypoint } from 'cloudflare:workers';
import { handleConnectorScriptCall, handleConnectorScriptDescribe, type Env as RouterEnv } from '../../router/src/worker.js';

/**
 * The router's `ConnectorCalls` entrypoint for the connector-script suite
 * (`test/connector-script.test.ts`), with the dispatch namespace stood in for by one service binding.
 *
 * `callScript` is the production function, `handleConnectorScriptCall`, and `describeScript` is
 * `handleConnectorScriptDescribe` (B16) over the same stand-in: it parses the target and
 * the call, refuses what does not cohere, builds the outbound policy and dispatches. The pool's
 * local runtime hosts no dispatch namespace, so `get` here reports the script name and the policy
 * it was handed to the suite's harness (`HARNESS`), answers `Worker not found` while the harness
 * says the script is not deployed, and otherwise fetches the script the suite bound (`SCRIPT`).
 *
 * `call`, the vertical-defined half, answers 501 exactly as the stub this replaced did: no other
 * suite in this package reaches it.
 */
interface StandInEnv {
  SCRIPT: Fetcher;
  HARNESS: Fetcher;
}

/** The dispatch namespace, stood in by the suite's one script and its harness. */
function standIn({ SCRIPT, HARNESS }: StandInEnv) {
  return {
    get: (name: string, _args: unknown, options?: { outbound?: Record<string, unknown> }) => ({
      fetch: async (req: Request) => {
        const deployed = await HARNESS.fetch('https://harness/dispatch', {
          method: 'POST',
          body: JSON.stringify({ name, outbound: options?.outbound ?? null }),
        });
        if ((await deployed.text()) !== 'deployed') throw new Error('Worker not found.');
        return SCRIPT.fetch(req);
      },
    }),
  };
}

export class ConnectorCalls extends WorkerEntrypoint<StandInEnv> {
  call(): { status: number; body: unknown } {
    return { status: 501, body: { error: 'connector calls not available in tests' } };
  }

  callScript(target: unknown, request: unknown) {
    return handleConnectorScriptCall({ DISPATCH: standIn(this.env) } as unknown as RouterEnv, target, request);
  }

  describeScript(target: unknown) {
    return handleConnectorScriptDescribe({ DISPATCH: standIn(this.env) } as unknown as RouterEnv, target);
  }
}

export default { fetch: () => new Response('the router stand-in serves RPC only', { status: 404 }) };
