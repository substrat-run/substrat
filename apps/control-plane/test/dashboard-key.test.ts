import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEV_ACTOR_HEADER } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';
import worker from '../src/worker.js';

/** K-74: staff ask, over the binding to the dashboard, whether it holds its own directory's key. */
const ACTOR = ulid();
const read = (dashboard: unknown, headers: Record<string, string> = { [DEV_ACTOR_HEADER]: ACTOR }) =>
  worker.fetch(new Request('https://cp.test/api/secret-box/canary/dashboard', { headers }), { ...env, BILLING_NOTICES: dashboard } as never);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /api/secret-box/canary/dashboard', () => {
  it('is for staff alone, and asks as the person signed in', async () => {
    const asked: string[] = [];
    const dashboard = { holdsDirectoryKey: async (actor: string) => (asked.push(actor), 'yes') };
    expect((await read(dashboard, {})).status).toBe(401);
    expect((await read(dashboard, { 'x-service-token': 'test-service-token' })).status).toBe(403);
    expect(asked).toEqual([]);
    expect((await read(dashboard)).status).toBe(200);
    expect(asked).toEqual([ACTOR]);
  });

  it.each([
    ['yes', { holdsDirectoryKey: async () => 'yes' }, 'yes'],
    ['no', { holdsDirectoryKey: async () => 'no' }, 'no'],
    ['a dashboard that cannot say', { holdsDirectoryKey: async () => 'cannot-say' }, 'cannot-say'],
    ['a word it does not know', { holdsDirectoryKey: async () => 'the key is k1' }, 'cannot-say'],
    ['a call that fails', { holdsDirectoryKey: async () => Promise.reject(new Error('the key is k1')) }, 'cannot-say'],
    ['a dashboard from before the method', {}, 'cannot-say'],
    ['no dashboard', undefined, 'cannot-say'],
  ])('answers one word and nothing more: %s', async (_name, dashboard, word) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await (await read(dashboard)).json()).toEqual({ holdsDirectoryKey: word });
    expect(JSON.stringify(logged.mock.calls)).not.toContain('k1');
  });
});
