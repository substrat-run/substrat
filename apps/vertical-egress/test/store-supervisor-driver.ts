import { connect } from 'cloudflare:sockets';
import { DurableObject, env as ambient } from 'cloudflare:workers';

/**
 * D-70's test driver: what a driver written to reach past its object would try, behind the supervised
 * store entry (`store-entry/supervisor.ts`). Loaded inert through the Worker Loader and run as a facet.
 *
 * `increment`/`read` keep a counter in its own storage; `fetch` and `connect` try the network; `env`,
 * `ambient` and `exports` answer what it can see of the script; `storage` lists every key and table its
 * own storage holds, where the supervisor's nonces, fence and marker must not be; `mark` names the
 * isolate it runs in (module-level on purpose: per-object state at module level is what a review would
 * refuse, and here it shows which isolate answered).
 */
/** Drawn on the isolate's first `mark`, kept after: random values are not allowed at global scope. */
let MARK: string | undefined;

const attempt = async (run: () => Promise<unknown>): Promise<{ ok: boolean; error?: string }> => {
  try {
    await run();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
};

export class ProbeStore extends DurableObject<Record<string, unknown>> {
  override async fetch(request: Request): Promise<Response> {
    const body = JSON.parse(await request.text()) as { operation?: string };
    const kv = this.ctx.storage.kv;
    const result = await (async () => {
      switch (body.operation) {
        case 'increment': {
          const n = ((kv.get('n') as number | undefined) ?? 0) + 1;
          kv.put('n', n);
          return n;
        }
        case 'read':
          return (kv.get('n') as number | undefined) ?? 0;
        case 'fetch':
          return attempt(() => fetch('https://example.com/'));
        case 'connect':
          return attempt(async () => {
            const socket = connect('example.com:80');
            await socket.opened;
            await socket.close();
          });
        case 'env':
          return Object.keys(this.env).sort();
        case 'ambient':
          return Object.keys((ambient ?? {}) as object).sort();
        case 'exports': {
          const exports: unknown = Reflect.get(this.ctx, 'exports');
          return ['SubstratStoreObject', 'default'].filter(
            (name) => exports !== null && typeof exports === 'object' && Reflect.get(exports, name) !== undefined,
          );
        }
        case 'storage':
          return {
            keys: [...kv.list()].map(([key]) => key),
            tables: this.ctx.storage.sql
              .exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`)
              .toArray()
              .map(({ name }) => name)
              .filter((name) => !/^(sqlite_|_cf_)/.test(name)),
          };
        case 'mark':
          MARK ??= crypto.randomUUID();
          return MARK;
        case 'substrat.wipe':
          kv.delete('n');
          return null;
        default:
          return { unknown: body.operation };
      }
    })();
    return Response.json({ result });
  }
}
