import { describe, expect, it, vi } from 'vitest';
import { PROBLEM_CONTENT_TYPE, REQUEST_ID_HEADER } from '@substrat-run/contracts';

/**
 * A method and path under `/api` that no route owns is refused by the worker itself, as a 404
 * problem document.
 */
vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: () => class {},
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  ControlPlaneDO: class {},
  CloudflareScopeHost: class {},
}));

const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

describe('the dashboard worker, off its routes', () => {
  it.each([
    ['GET', '/api/no-such-route'],
    ['POST', '/api/no-such-route'],
  ])('answers %s %s with a 404 problem document', async (method, path) => {
    const res = await app.request(path, { method }, {});
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toBe(PROBLEM_CONTENT_TYPE);
    expect(await res.json()).toMatchObject({
      status: 404,
      code: 'not_found',
      detail: `no such route: ${method} ${path}`,
      requestId: res.headers.get(REQUEST_ID_HEADER),
    });
  });
});
