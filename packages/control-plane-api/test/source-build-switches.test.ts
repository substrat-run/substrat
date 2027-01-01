import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PLATFORM_SWITCHES_HEADER } from '@substrat-run/contracts';
import { facetApps, sourceBuildService } from '../src/index.js';
import { facetsRunBy, type FacetsRunAdmin } from '../src/scope-facets-setting.js';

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

  it('says SCOPE_FACETS is on only for a build of an app it names', async () => {
    const sent: (string | null)[] = [];
    const service = { fetch: async (request: Request) => (sent.push(request.headers.get(PLATFORM_SWITCHES_HEADER)), new Response('{}', { status: 500 })) };
    const builds = sourceBuildService(service, 'token', { SCOPE_FACETS: 'acme/todo, desk', ROUTES_FACETS: 'on' });
    const scalars = { version: '1.0.0', tenant: 'acme' } as never;
    const body = () => new Response('{}').body!;
    const push = { actor: 'a' } as never;
    for (const slug of ['acme/todo', 'other/todo']) {
      await expect(builds.build('t', slug, {} as never)).rejects.toThrow();
      await expect(builds.buildStream!('t', slug, scalars, body())).rejects.toThrow();
      await expect(builds.accept!('t', slug, {} as never, push)).rejects.toThrow();
      await expect(builds.acceptStream!('t', slug, scalars, body(), push)).rejects.toThrow();
    }
    await expect(builds.toolchain!()).rejects.toThrow();
    expect(sent).toEqual([...Array(4).fill('SCOPE_FACETS,ROUTES_FACETS'), ...Array(5).fill('ROUTES_FACETS')]);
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
    expect(source).toMatch(/\.\.\.\(switches \? \{ \[PLATFORM_SWITCHES_HEADER\]: platformSwitchesHeaderValue\(switchesFor\(switches, app\)\) \} : \{\}\),/);
  });
});

describe('SCOPE_FACETS and BROKER_FACETS name every app, exact apps, or none', () => {
  it.each([
    ['on', 'all'], ['all', 'all'], ['acme/todo, desk', ['acme/todo', 'desk']],
    [undefined, 'none'], ['', 'none'], ['off', 'none'],
    // Read as off while `on` was the only value, so not read as on now.
    ['on\n', 'refused'], [' on', 'refused'], ['true', 'refused'], ['ON', 'refused'],
    ['acme/todo,on', 'refused'], ['acme/todo,off', 'refused'], ['acme/todo,', 'refused'], ['acme/*', 'refused'], [true, 'refused'],
  ])('%j', (value, want) => {
    const read = facetApps(value);
    expect(read.state === 'selected' ? (read.apps === 'all' ? 'all' : [...read.apps]) : read.state).toEqual(want);
  });
});

describe('what an app runs is read without asking every team that installed it', () => {
  it("reads the owner's environments and those of a team on a script that is not the app's own, and counts what they serve", async () => {
    const asked: string[] = [];
    const installs = [
      ...Array.from({ length: 20 }, (_, i) => ({ tenantId: `team-${i}`, servingRef: 'app' })),
      { tenantId: 'on-major', servingRef: 'app-m1' },
      { tenantId: 'pinned', servingRef: null, verticalVersionId: 'plain' },
    ];
    const admin = {
      verticalServing: async () => ({ ref: 'app', versionId: 'plain' }),
      listScopes: async () => installs,
      listEnvironments: async (_: unknown, tenantId: string) => {
        asked.push(tenantId);
        return tenantId === 'staging-team' ? [{ serving: { ref: 'app-staging', versionId: 'facets' } }] : [];
      },
      versionManifest: async (_: unknown, _slug: string, id: string) => JSON.stringify({
        version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01', digests: { manifest: 'm', permission: 'p', migration: 'g' },
        platformScopeFacet: id === 'facets', platformBrokerFacet: id === 'facets',
      }),
    } as unknown as FacetsRunAdmin;
    const runs = () => facetsRunBy(admin, 'staff' as never, 'acme/desk', { ownerTenant: 'owner' as never, earlierMajors: [{ ref: 'app-m1', versionId: 'plain' }] }, undefined);
    expect(await runs()).toEqual({ scope: false, broker: false });
    expect(asked).toEqual(['owner']);

    installs.push({ tenantId: 'staging-team', servingRef: 'app-staging' });
    asked.length = 0;
    expect(await runs()).toEqual({ scope: true, broker: true });
    expect(asked).toEqual(['owner', 'staging-team']);
  });
});
