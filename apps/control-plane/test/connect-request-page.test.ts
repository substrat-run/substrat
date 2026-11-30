import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { connectRequestResponse } from '../src/connect-request-page.js';
import worker from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * The consent-request page (#3374) answers a person in a browser. What it must never do is send them
 * somewhere the redeem did not vouch for, or be cached or leak its URL as a referrer.
 */
describe('the consent-request page', () => {
  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
  });

  it('sends a started round on with a one-time, referrer-free redirect', () => {
    const res = connectRequestResponse({ started: true, location: 'https://app.substrat.net/api/integrations/fortnox/connect?token=t' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://app.substrat.net/api/integrations/fortnox/connect?token=t');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('renders its own page, redirecting nowhere, for a refusal with no vouched-for return', async () => {
    const res = connectRequestResponse({ started: false, refusal: 'connect_unknown', status: 404, location: null });
    expect(res.status).toBe(404);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await res.text()).toContain('press Connect again');
  });

  it('is mounted on the worker, ahead of the console, and knows no request it cannot find', async () => {
    const res = await worker.fetch(new Request(`https://cp.test/connect-request/${ulid()}/${ulid()}/${ulid()}`), env as never);
    expect(res.status).toBe(404);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
  });
});
