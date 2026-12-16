// The fixture outside connector (#2614, outside-connectors.md §5): a release's whole entry, one
// self-contained module, speaking the connector worker protocol, major 1 (contracts'
// `outsideConnectorCallRequest`). It imports nothing and reaches no network: every role answers from
// the call alone, so what a test sees is the protocol, not a provider.
const PROTOCOL_HEADER = 'x-substrat-connector-protocol';
const PATHS = {
  probe: '/internal/connector-probe',
  bind: '/internal/connector-call',
  sweep: '/internal/connector-call',
  dispatch: '/internal/connector-call',
};

const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (result, state = []) => answer({ ok: true, result, state, uses: [] });
const failed = (error, facts) => answer({ ok: false, refused: true, error, uses: [], ...facts });

export default {
  async fetch(request) {
    if (request.method !== 'POST' || request.headers.get(PROTOCOL_HEADER) !== '1') return answer({ error: 'not a call of protocol 1' }, 400);
    const call = await request.json();
    const path = new URL(request.url).pathname;
    if (PATHS[call.role] !== path) return answer({ error: `no ${call.role} at ${path}` }, 404);
    switch (call.role) {
      case 'probe':
        return ok({ ok: true, refused: false, accountRef: call.connection.externalAccountRef, accountLabel: 'Fixture account', error: null });
      case 'bind': {
        const folder = call.options.folder;
        if (typeof folder !== 'string' || !folder.startsWith('/')) return failed('a folder is an absolute path', { status: 422, origin: 'provider' });
        return ok({ options: { folder: folder.toLowerCase() } });
      }
      case 'sweep': {
        // A release has no door into a scope: what it read is answered as landings, which the platform
        // invokes through the binding's operation. A `/stray` folder answers one through another, and a
        // `/grow` folder answers a state key of 300 KiB beside its cursor.
        const cursor = Number(call.state.find((entry) => entry.key === 'cursor')?.value ?? 0);
        const folder = call.binding.options.folder;
        const operation = folder === '/stray' ? 'docs/elsewhere' : call.binding.operation;
        return answer({
          ok: true,
          result: { landed: 0, more: false },
          state: [{ key: 'cursor', value: cursor + 1 }, ...(folder === '/grow' ? [{ key: 'grown', value: 'x'.repeat(300 * 1024) }] : [])],
          land: [{ operation, input: { folder, item: cursor + 1 } }],
          uses: [],
        });
      }
      case 'dispatch':
        return ok({ handled: call.event.type });
      default:
        return failed(`no role ${call.role}`);
    }
  },
};
