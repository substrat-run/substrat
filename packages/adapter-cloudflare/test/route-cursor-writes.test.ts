import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { RouteReadModelPublisher, type RouteKvWriter } from '../src/route-read-model-publisher.js';

/**
 * #5412: the drift repair's cursor is written only when its position moves. A pass that reads every
 * source to its end leaves each position where the last one did, and wrote it again all the same.
 */
describe("the route read model's cursor is written on change", () => {
  const stub = () => env.ROUTES_CONTROL_PLANE.get(env.ROUTES_CONTROL_PLANE.idFromName('control-plane'));
  const kv: RouteKvWriter = { get: async () => null, put: async () => undefined, delete: async () => undefined };

  it('writes no cursor row on a pass that leaves every position where it was', async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const sql = state.storage.sql;
      let cursorRows = 0;
      const counting = {
        exec: (query: string, ...bindings: unknown[]) => {
          const c = sql.exec(query, ...bindings);
          if (/INTO route_read_model_cursor/.test(query)) cursorRows += c.rowsWritten;
          return c;
        },
      } as unknown as SqlStorage;
      const publisher = new RouteReadModelPublisher(counting, kv);
      // A limit past every row, so each source is read to its end and its position goes back to the top.
      await publisher.reconcile(1_000_000);
      cursorRows = 0;
      await publisher.reconcile(1_000_000);
      expect(cursorRows).toBe(0);
      // A position that moves is still written.
      sql.exec(`UPDATE route_read_model_cursor SET after = 'zzz' WHERE source = 'v'`);
      await publisher.reconcile(1_000_000);
      expect(cursorRows).toBe(1);
    });
  });
});
