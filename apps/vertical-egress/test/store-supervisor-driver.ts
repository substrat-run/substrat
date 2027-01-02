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
 *
 * The alarm operations use `ctx.storage.setAlarm` as a driver does today, which a facet cannot hold
 * (part 2): `arm` wants a wake 300 ms out, `arm-far` one an hour out, `arm-and-fail` one 300 ms out from a
 * call that then fails, `arm-failing` one whose first run throws, `substrat.selfcheck` the same as `arm` from a platform call (admitted on a fenced object), `disarm` deletes it,
 * `arm-and-disarm` wants a wake 300 ms out and deletes it in the same call,
 * `alarm-at` reads it back, and `alarms` (and `substrat.erase`, as the platform asks) counts the runs of
 * `alarm()` that completed.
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
  /** The release this code is: 1 here, 2 in `store-supervisor-driver-v2.ts` (part 3, a rollout). */
  version(): number {
    return 1;
  }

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
        case 'version':
          return this.version();
        case 'mark':
          MARK ??= crypto.randomUUID();
          return MARK;
        case 'arm':
          await this.ctx.storage.setAlarm(Date.now() + 300);
          return await this.ctx.storage.getAlarm();
        case 'arm-far':
          await this.ctx.storage.setAlarm(Date.now() + 3_600_000);
          return await this.ctx.storage.getAlarm();
        case 'arm-and-fail':
          // The wanted time commits, and the call fails before the supervisor reads it back: the state a
          // crash between the driver's commit and the supervisor's follow leaves.
          await this.ctx.storage.setAlarm(Date.now() + 300);
          throw new Error('the call fails after the alarm was set');
        case 'arm-failing':
          kv.put('fail', true);
          await this.ctx.storage.setAlarm(Date.now() + 300);
          return null;
        case 'substrat.selfcheck':
          // As `arm`, from the platform's reserved `selfcheck`, which a fenced object still admits: the one way to make an alarm due once the object is fenced.
          await this.ctx.storage.setAlarm(Date.now() + 300);
          return null;
        case 'arm-and-disarm':
          // In one call, so no slow call between the two can let it run first.
          await this.ctx.storage.setAlarm(Date.now() + 300);
          await this.ctx.storage.deleteAlarm();
          return null;
        case 'disarm':
          await this.ctx.storage.deleteAlarm();
          return null;
        case 'alarm-at':
          return await this.ctx.storage.getAlarm();
        case 'alarms':
          return (kv.get('alarms') as number | undefined) ?? 0;
        case 'substrat.erase':
          // A platform envelope sends only `substrat.*` operations, and a fenced object admits only those: the count, for the fence test.
          return { alarms: (kv.get('alarms') as number | undefined) ?? 0 };
        case 'substrat.wipe':
          kv.delete('n');
          return null;
        default:
          return { unknown: body.operation };
      }
    })();
    return Response.json({ result });
  }

  override async alarm(): Promise<void> {
    const kv = this.ctx.storage.kv;
    if (kv.get('fail') !== undefined) {
      kv.delete('fail');
      throw new Error('the first run of this alarm fails');
    }
    kv.put('alarms', ((kv.get('alarms') as number | undefined) ?? 0) + 1);
  }
}
