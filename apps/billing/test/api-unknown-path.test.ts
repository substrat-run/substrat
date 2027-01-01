import { describe, expect, it, vi } from 'vitest';
import { PROBLEM_CONTENT_TYPE } from '@substrat-run/contracts';

/**
 * A path no route owns is refused by billing's worker entry as a 404 problem document. The entry
 * is generated (`pnpm lint:entry`); this holds what it answers.
 */
vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: () => class {},
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  CloudflareScopeHost: class {},
}));

// Loaded by a name the typechecker does not follow: the entry is checked by tsconfig.worker.json.
const workerModule = '../src/worker.generated.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

describe('the billing worker, off its routes', () => {
  it.each([
    ['GET', '/api/no-such-route'],
    ['POST', '/api/no-such-route'],
  ])('answers %s %s with a 404 problem document', async (method, path) => {
    const res = await app.request(path, { method }, {});
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toBe(PROBLEM_CONTENT_TYPE);
    expect(await res.json()).toMatchObject({ status: 404, code: 'not_found', detail: `unknown route: ${path}` });
  });
});
