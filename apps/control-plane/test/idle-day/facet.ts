/**
 * The idle day's app as a facet's code: the scope class in facet mode, bundled by `vitest.idle-day.config.ts` into
 * the one text module the supervisor loads. It counts its own storage with the suite's meter and runs on the
 * suite's clock: this isolate has neither, since the Worker Loader starts it apart from the suite's.
 */
import './facet-clock.js';
import { defineScopeFacet } from '@substrat-run/adapter-cloudflare';
import { setNow } from './facet-clock.js';
import { Meter } from './meter.js';
import { idleModule, report } from './module.js';

const FACET = 'facet';
/** One per isolate. An isolate holds one tenant's facets, and the suite runs one scope at a time. */
const meter = new Meter();
meter.counting = true;
let patched = false;
let calls: string[] = [];
report.call = (name) => void calls.push(name);

/** What the facet did since it last said so. */
export interface FacetCounts {
  statements: [string, { read: number; written: number }][];
  calls: string[];
}

const Base = defineScopeFacet([idleModule], {});

export class ScopeFacet extends Base {
  constructor(ctx: DurableObjectState, env: never) {
    if (!patched) meter.patchStorage(ctx.storage);
    patched = true;
    // Before the scope class's own constructor, whose rows are the facet's too.
    meter.own(ctx, FACET);
    super(ctx, env);
  }

  /** One call of the supervisor's, at the suite's time. The counts go out before the answer, whatever it is. */
  async idleDayCall(now: number, tell: (counts: FacetCounts) => Promise<void>, method: string, args: unknown[]): Promise<unknown> {
    setNow(now);
    try {
      return await (this as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method]!(...args);
    } finally {
      meter.settle();
      const statements = [...meter.statements].map(([key, rows]): FacetCounts['statements'][number] => [key.slice(FACET.length + 2), rows]);
      meter.statements.clear();
      await tell({ statements, calls: calls.splice(0) });
    }
  }
}
