import { env } from 'cloudflare:test';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import worker from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

// Its own file: the once-a-day rule reads the day's row, and storage is shared within a file.
beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
});
afterEach(() => void vi.restoreAllMocks());

it('a first mail that fails leaves the row to the pass\'s own digest, which mails it once', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const sent: { text?: string }[] = [];
  let calls = 0;
  const EMAIL = {
    send: async (m: { text?: string }) => {
      if (calls++ === 0) throw new Error('mail down');
      sent.push(m);
      return { delivered: [], messageId: `m${sent.length}` };
    },
  };
  const unclosedSince = new Date(Date.now() - 20 * 60_000).toISOString();
  const PLATFORM_DRAIN_KICK = {
    idFromName: () => ({}),
    get: () => ({ claimScheduledPass: async () => ({ claim: 'claimed', unclosedSince }), releaseScheduledPass: async () => {} }),
  };
  await worker.scheduled({ scheduledTime: Date.now() } as ScheduledController, { ...env, PLATFORM_DRAIN_KICK, EMAIL, STAFF_ALERT_EMAIL: 'ops@example.test' } as never);
  expect(sent).toHaveLength(1);
  expect(String(sent[0]!.text)).toContain('did not report finishing');
});
