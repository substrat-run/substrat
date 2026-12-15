import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { dashboardTeams, dashboardUrlFor, readDashboard, teamRoute } from '../src/dashboard.js';

const TEAM = '01HZZZZZZZZZZZZZZZZZZZZZZZ';

describe('substrat dashboard', () => {
  it('pairs a control plane with its dashboard, and nothing else', () => {
    expect(dashboardUrlFor('https://console.substrat.net/api')).toBe('https://app.substrat.net');
    expect(dashboardUrlFor('https://console-test.substrat.net/api')).toBe('https://app-test.substrat.net');
    for (const cp of ['http://localhost:8788/api', 'https://console.substrat.net.evil.example/api', 'not a url']) {
      expect(dashboardUrlFor(cp), cp).toBeUndefined();
    }
  });

  it("names a team route, and refuses a path that would leave the team's routes", () => {
    expect(teamRoute(TEAM, 'apps')).toBe(`/api/teams/${TEAM}/apps`);
    expect(teamRoute(TEAM, '/apps/S1/members?limit=5')).toBe(`/api/teams/${TEAM}/apps/S1/members?limit=5`);
    // Joined onto the dashboard's origin, a leading `//` names a path, not a host.
    expect(teamRoute(TEAM, '//apps')).toBe(`/api/teams/${TEAM}/apps`);
    for (const p of ['', '  ', '../me', 'apps/../../me', 'apps/%2E%2e/%2e./me', 'apps\\..\\..\\me', 'https://elsewhere.example/x']) {
      expect(() => teamRoute(TEAM, p), p).toThrow(/not a dashboard path/);
    }
  });

  it('reads with the browser login alone, and says what a refusal means', async () => {
    const sent: Array<{ url: string; init: RequestInit | undefined }> = [];
    const answer = (status: number, body: string, type = 'application/json') =>
      (async (url: string | URL | Request, init?: RequestInit) => {
        sent.push({ url: String(url), init });
        return new Response(body, { status, headers: { 'content-type': type } });
      }) as typeof fetch;

    const ok = await readDashboard({
      dashboardUrl: 'https://app.substrat.net/',
      bearerToken: 'tok',
      teamId: TEAM,
      path: 'apps',
      fetch: answer(200, '{"entries":[]}'),
    });
    expect(ok).toEqual({ entries: [] });
    expect(sent[0]!.url).toBe(`https://app.substrat.net/api/teams/${TEAM}/apps`);
    expect(sent[0]!.init).toEqual({ method: 'GET', headers: { authorization: 'Bearer tok', accept: 'application/json' } });
    // The transport's own credential headers are not added to a dashboard read.
    expect(Object.keys(sent[0]!.init!.headers as Record<string, string>).sort()).toEqual(['accept', 'authorization']);

    const problem = JSON.stringify({ type: 'about:blank', title: 'Unauthorized', status: 401, detail: 'not signed in', code: 'unauthenticated' });
    await expect(
      readDashboard({ dashboardUrl: 'https://app.substrat.net', bearerToken: 'old', teamId: TEAM, path: 'apps', fetch: answer(401, problem, 'application/problem+json') }),
    ).rejects.toThrow(/dashboard read failed \(401 unauthenticated\): not signed in[\s\S]*substrat login/);
    await expect(
      readDashboard({ dashboardUrl: 'https://app.substrat.net', bearerToken: 'tok', teamId: TEAM, path: 'apps', fetch: answer(200, '<!doctype html>', 'text/html') }),
    ).rejects.toThrow(/got HTML, not JSON/);
  });
  it("prints each workspace's dashboard address from the team's own slug, and nothing for a team it cannot read (#4599)", async () => {
    const OTHER = '01HYYYYYYYYYYYYYYYYYYYYYYY';
    const fetch = (async (url: string | URL | Request) =>
      String(url).includes(TEAM)
        ? new Response(JSON.stringify({ id: TEAM, name: 'Acme', slug: 'acme-zzzzzz' }), { status: 200 })
        : new Response('{"detail":"no such team"}', { status: 404 })) as typeof globalThis.fetch;
    const teams = await dashboardTeams({ dashboardUrl: 'https://app.substrat.net/', bearerToken: 'tok', teamIds: [TEAM, OTHER], fetch });
    expect([...teams]).toEqual([[TEAM, 'https://app.substrat.net/acme-zzzzzz'], [OTHER, null]]);
  });
});

it('keeps other dashboard addresses when a response stalls after headers', async () => {
  const other = '01HYYYYYYYYYYYYYYYYYYYYYYY';
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  try {
    const fetch: typeof globalThis.fetch = async (url, init) => {
      if (String(url).includes(TEAM)) return Response.json({ slug: 'acme' });
      return new Response(new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(new Error('expired')));
          queueMicrotask(() => deadline.abort());
        },
      }));
    };
    const teams = await dashboardTeams({ dashboardUrl: 'https://app.test', bearerToken: 'tok', teamIds: [TEAM, other], fetch });
    expect(timeout).toHaveBeenCalledWith(3000);
    expect([...teams]).toEqual([[TEAM, 'https://app.test/acme'], [other, null]]);
  } finally {
    timeout.mockRestore();
  }
});

it('dashboard deployments --all-workspaces makes one account GET even with a default workspace', () => {
  const home = mkdtempSync(join(tmpdir(), 'dashboard-login-'));
  const cli = new URL('../dist/cli.js', import.meta.url).href;
  try {
    mkdirSync(join(home, '.substrat'));
    writeFileSync(join(home, '.substrat', 'config.json'), JSON.stringify({
      controlPlaneUrl: 'https://console.substrat.net/api', bearerToken: 'session', defaultTenant: 'acme',
    }));
    const result = spawnSync(process.execPath, ['--input-type=module'], {
      encoding: 'utf8',
      env: {
        ...process.env, HOME: home, USERPROFILE: home, SUBSTRAT_TENANT: 'acme', SUBSTRAT_CP_URL: '',
        SUBSTRAT_DASHBOARD_URL: 'https://dashboard.example', SUBSTRAT_SERVICE_TOKEN: '',
      },
      input: `
        process.argv = [process.execPath, ${JSON.stringify(cli)}, 'dashboard', 'deployments', '--all-workspaces'];
        globalThis.fetch = async (url, init) => {
          console.error(JSON.stringify([String(url), init.method, init.headers]));
          return Response.json([{ name: 'Acme', deployments: [] }]);
        };
        await import(${JSON.stringify(cli)});
      `,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stderr)).toEqual([
      'https://dashboard.example/api/workspaces/deployments', 'GET', { authorization: 'Bearer session', accept: 'application/json' },
    ]);
    expect(JSON.parse(result.stdout)).toEqual([{ name: 'Acme', deployments: [] }]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
