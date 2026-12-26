import { describe, expect, it } from 'vitest';
import { PLATFORM_SWITCHES_HEADER } from '@substrat-run/contracts';
import { sourceBuildService } from '../src/index.js';

/** The header the build service was sent with a build request, for a control plane set as `env`. */
async function sentWith(env: Record<string, string> | undefined): Promise<string | null> {
  let sent: string | null = 'untouched';
  const service = {
    fetch: async (request: Request) => {
      sent = request.headers.get(PLATFORM_SWITCHES_HEADER);
      return new Response(JSON.stringify({ cli: '1', contracts: '1' }), { headers: { 'content-type': 'application/json' } });
    },
  };
  await sourceBuildService(service, 'token', env).toolchain!();
  return sent;
}

describe("the control plane says which of the platform's switches are on with each build request", () => {
  it('names the switches that are on, in order, and ignores a value other than on', async () => {
    expect(await sentWith({ PLATFORM_HOST: 'on', SCOPE_FACETS: 'on', ROUTES_FACETS: 'on' })).toBe('SCOPE_FACETS,ROUTES_FACETS,PLATFORM_HOST');
    expect(await sentWith({ SCOPE_FACETS: 'on', ROUTES_FACETS: 'true' })).toBe('SCOPE_FACETS');
  });

  it('sends an empty list with every switch off, so a build service with one on can say so', async () => {
    expect(await sentWith({})).toBe('');
  });

  it('sends nothing when it is not told its environment', async () => {
    expect(await sentWith(undefined)).toBeNull();
  });
});
