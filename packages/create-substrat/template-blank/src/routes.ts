import type { Context, Hono } from 'hono';
import { externalInput, externalJson, mountOperations, problemResponse, type ResolveStub } from '@substrat-run/vertical-host';
import { blankAppOperations } from './operations.js';

/**
 * The app's HTTP API — derived from the declared operations, adapter- and auth-agnostic. The
 * node harness mounts it with `mountApi`; the deployed worker is generated
 * (`src/worker.generated.ts`, from `substrat.entry` in package.json) and mounts the same
 * declared operations itself, with the one hand-written route below through `src/entry-routes.ts`.
 * A route added to only one entrypoint exists in dev and 404s in production, so the routes live
 * here, once.
 */
export type { ResolveStub };

export function mountApi(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app: Hono<any, any, any>,
  resolveStub: ResolveStub,
): { operation: string; method: string; path: string }[] {
  // One error vocabulary with the platform surface: a denial is 403, a missing thing 404, a broken
  // invariant 409, as RFC 9457 `application/problem+json`.
  app.onError((err, c: Context) => problemResponse(c, err));
  // The hand-written route is registered BEFORE the derived table, so the exception always wins.
  mountInvoke(app, resolveStub);
  return mountOperations(app, blankAppOperations, resolveStub);
}

/**
 * `POST /api/invoke { op, input }` — the one hand-written route, on both hosts. The kernel checks
 * a permission inside EVERY operation, so a generic route is exactly as safe as one route per
 * operation, and it keeps an operation reachable that has no URL of its own.
 */
export function mountInvoke(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app: Hono<any, any, any>,
  resolveStub: ResolveStub,
): void {
  app.post('/api/invoke', async (c) => {
    const { op, input } = await c.req.json<{ op: string; input?: unknown }>();
    // Through the platform's one door (#2073): a caller cannot ask for a page's row cursors.
    return externalJson(c, (await (await resolveStub(c)).invoke(op, externalInput(input))) ?? null);
  });
}
