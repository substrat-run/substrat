import { readFileSync } from 'node:fs';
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

describe('the control plane hands its environment to every build service it makes', () => {
  it('passes env at each call, so no request leaves without its switches', () => {
    const worker = readFileSync(new URL('../../../apps/control-plane/src/worker.ts', import.meta.url), 'utf8');
    const calls = worker.match(/sourceBuildService\([^)]*\)/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(4);
    expect(calls.filter((call) => call !== 'sourceBuildService(env.SOURCE_BUILDER, env.SERVICE_TOKEN, env)')).toEqual([]);
  });

  it('sets the header on the request in the one place every request is made', () => {
    const source = readFileSync(new URL('../src/source-builds.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/\.\.\.\(switches \? \{ \[PLATFORM_SWITCHES_HEADER\]: platformSwitchesHeaderValue\(switches\) \} : \{\}\),/);
  });
});
