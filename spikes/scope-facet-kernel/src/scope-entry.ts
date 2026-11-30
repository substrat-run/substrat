// The facet's code: the JavaScript kernel (adapter-cloudflare's ScopeDO) composed with demos/todo's
// modules, exactly as a vertical's worker defines its scope class today — then shipped INERT and
// loaded through the Worker Loader by the supervisor. The only addition is `probe()`, which reports
// facts about the isolate the class runs in. Nothing here is platform code a facet would carry.
import { defineScopeDO } from '../../../packages/adapter-cloudflare/dist/index.js';
import { MODULES, permissions } from '../../../demos/todo/src/provision.js';

// Module scope is evaluated once per isolate, so this tag names the isolate, not the object.
let isolateTag: string | undefined;
const moduleEvaluatedAt = Date.now();
let constructed = 0;

const Base = defineScopeDO(MODULES, {}, { permissions });

function memory(): unknown {
  try {
    // nodejs_compat's process; workerd may answer zeros. Reported as read.
    const p = (globalThis as { process?: { memoryUsage?: () => unknown } }).process;
    return p?.memoryUsage ? p.memoryUsage() : null;
  } catch (err) {
    return { error: String(err) };
  }
}

export class Scope extends Base {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, env as never);
    constructed += 1;
  }

  async probe(): Promise<unknown> {
    isolateTag ??= crypto.randomUUID();
    return {
      isolate: isolateTag,
      moduleEvaluatedAt,
      constructedInIsolate: constructed,
      envKeys: Object.keys((this as unknown as { env: object }).env ?? {}),
      memory: memory(),
      todoListRows: (() => { try { return (this.ctx.storage.sql.exec('SELECT count(*) AS n FROM todo_lists').one() as { n: number }).n; } catch (e) { return String(e); } })(),
      fetchThrows: await fetch('https://example.com/').then(() => false, (e: unknown) => String(e).slice(0, 120)),
    };
  }

  /** Burns CPU for `ms` without I/O: does the supervisor answer meanwhile? */
  async busy(ms: number): Promise<{ spun: number }> {
    const until = performance.now() + ms;
    let spun = 0;
    // performance.now() only advances on I/O in workerd, so count iterations against a cap instead.
    const cap = ms * 200_000;
    while (spun < cap && performance.now() <= until) spun += 1;
    return { spun };
  }
}
