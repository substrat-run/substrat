import { expect, it, vi } from 'vitest';
import worker, { type Env } from '../src/worker.js';
import { TEST_ROUTER_KEY } from './wire-key.js';

/**
 * A router with no `ROUTER_KICKS` binding sends no drain kick, and says so once per isolate. Its own
 * file, so the isolate (this module) has not said it already for an earlier case.
 */

const T = '01JZ0000000000000000000001';
const S = '01JZ0000000000000000000002';

const directory = {
  idFromName: () => 'id',
  get: () => ({
    readRoute: async (hostname: string) =>
      hostname === 'acme.example.com' ? { tenant_id: T, scope_id: S, vertical_slug: 'fsm', surface: 'app', region: null, status: 'active' } : undefined,
  }),
} as unknown as DurableObjectNamespace;

it('a router with no kick binding says so once per isolate, however many responses flag a drain', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const env = {
      WIRE_ROUTER_KEY: TEST_ROUTER_KEY,
      CONTROL_PLANE: directory,
      VERTICAL_FSM: { fetch: async () => new Response('accepted', { status: 202, headers: { 'x-substrat-platform-request': '1' } }) },
    } as unknown as Env;
    for (let i = 0; i < 3; i++) {
      const tasks: Promise<unknown>[] = [];
      const ctx = { waitUntil: (p: Promise<unknown>) => tasks.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext;
      expect((await worker.fetch(new Request('https://acme.example.com/api/sites'), env, ctx)).status).toBe(202);
      await Promise.all(tasks);
    }
    const lines = warn.mock.calls.map(([l]) => String(l)).filter((l) => l.includes('router-kick-unwired'));
    expect(lines.map((l) => JSON.parse(l))).toEqual([{ substrat: 'router-kick-unwired', scopeId: S }]);
  } finally {
    warn.mockRestore();
  }
});
