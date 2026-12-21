import { describe, expect, it } from 'vitest';
import type { GithubConfig } from '@substrat-run/control-plane-api';
import type { GithubCheckRunReport } from '@substrat-run/contracts';
import { writeGithubCheckRuns } from '../src/github-check-runs.js';

/**
 * A platform build's check runs written to GitHub (#2957), against a fake GitHub: the token asked
 * for, the upsert by external id, and output kept off a public repository. The builder's mapping
 * and outbox are driven in apps/builder's suite.
 */
async function fakeGithub(answer: (method: string, path: string, body: unknown) => Response | undefined) {
  const keys = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const der = new Uint8Array((await crypto.subtle.exportKey('pkcs8', keys.privateKey)) as ArrayBuffer);
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`;
  const seen: { method: string; path: string; body: unknown; auth: string | undefined }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const path = url.replace('https://api.github.com', '');
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const method = init?.method ?? 'GET';
    seen.push({ method, path, body, auth: (init?.headers as Record<string, string>).authorization });
    return answer(method, path, body) ?? new Response('not found', { status: 404 });
  }) as typeof fetch;
  const cfg: GithubConfig = { appId: '1', appSlug: 'substrat', privateKeyPem: pem, fetchImpl };
  return { cfg, seen };
}

const sha = 'c'.repeat(40);
const LOG = 'FAIL src/garden.test.ts — expected 3, got 4';
const build: GithubCheckRunReport = {
  stage: 'build', externalId: 'B1:build', status: 'completed', conclusion: 'failure',
  startedAt: '2026-12-02T10:00:00.000Z', completedAt: '2026-12-02T10:05:00.000Z',
  title: 'Failed', summary: 'Platform build B1 did not release this commit.', logTail: LOG,
};
const test: GithubCheckRunReport = { ...build, stage: 'test', externalId: 'B1:test', summary: "The project's `test` script failed." };
const input = (runs: GithubCheckRunReport[]) => ({ tenantId: 'tenant-a', installationId: '42', owner: 'acme', repo: 'garden', headSha: sha, runs });

/** A GitHub holding the given runs on the commit, for a repository of the given visibility. */
function github(isPrivate: boolean, existing: Array<{ id: number; name: string; external_id: string }> = []) {
  let next = 100;
  return (method: string, path: string): Response | undefined => {
    if (path.endsWith('/access_tokens')) return Response.json({ token: 'checks-token' });
    if (method === 'GET' && path === '/repos/acme/garden') return Response.json({ private: isPrivate });
    if (method === 'GET' && path.startsWith(`/repos/acme/garden/commits/${sha}/check-runs?`)) {
      const name = new URL(`https://x${path}`).searchParams.get('check_name');
      return Response.json({ check_runs: existing.filter((r) => r.name === name) });
    }
    if (method === 'POST' && path === '/repos/acme/garden/check-runs') return Response.json({ id: next++ }, { status: 201 });
    const patched = /^\/repos\/acme\/garden\/check-runs\/(\d+)$/.exec(path);
    if (method === 'PATCH' && patched) return Response.json({ id: Number(patched[1]) });
    return undefined;
  };
}

describe('a build’s check runs on GitHub', () => {
  it('creates a run per stage with a checks-write token for that repository alone', async () => {
    const { cfg, seen } = await fakeGithub(github(true));
    expect(await writeGithubCheckRuns(cfg, input([build, test]))).toEqual({
      outcome: 'reported',
      runs: [{ stage: 'build', id: 100, action: 'created' }, { stage: 'test', id: 101, action: 'created' }],
    });
    expect(seen[0]).toMatchObject({ method: 'POST', path: '/app/installations/42/access_tokens', body: { repositories: ['garden'], permissions: { metadata: 'read', checks: 'write' } } });
    const created = seen.filter((s) => s.method === 'POST' && s.path === '/repos/acme/garden/check-runs');
    expect(created.map((s) => s.auth)).toEqual(['token checks-token', 'token checks-token']);
    expect(created[0]!.body).toEqual({
      name: 'substrat/build', head_sha: sha, external_id: 'B1:build', status: 'completed', conclusion: 'failure',
      started_at: '2026-12-02T10:00:00.000Z', completed_at: '2026-12-02T10:05:00.000Z',
      // A private repository's readers may read what the build printed.
      output: { title: 'Failed', summary: 'Platform build B1 did not release this commit.', text: LOG },
    });
  });

  it('on a public repository, what the build printed is left out of the check', async () => {
    const { cfg, seen } = await fakeGithub(github(false));
    await writeGithubCheckRuns(cfg, input([build]), 'https://dash.test');
    const created = seen.find((s) => s.method === 'POST' && s.path === '/repos/acme/garden/check-runs')!;
    // The link opens the build's page, which asks for a sign-in and a seat in the team.
    expect((created.body as { details_url?: string }).details_url).toBe('https://dash.test/build?team=tenant-a&id=B1');
    expect(created.body).toMatchObject({ output: { title: 'Failed', summary: 'Platform build B1 did not release this commit.' } });
    expect(JSON.stringify(created.body)).not.toContain(LOG);
  });

  it('a repeated report updates the run its external id names, and adds none', async () => {
    const { cfg, seen } = await fakeGithub(github(true, [
      { id: 7, name: 'substrat/build', external_id: 'B0:build' },
      { id: 8, name: 'substrat/build', external_id: 'B1:build' },
    ]));
    expect(await writeGithubCheckRuns(cfg, input([build, test]))).toEqual({
      outcome: 'reported',
      runs: [{ stage: 'build', id: 8, action: 'updated' }, { stage: 'test', id: 100, action: 'created' }],
    });
    const patch = seen.find((s) => s.method === 'PATCH')!;
    expect(patch.path).toBe('/repos/acme/garden/check-runs/8');
    expect(patch.body).not.toHaveProperty('head_sha');
    expect(seen.filter((s) => s.method === 'POST' && s.path.endsWith('/check-runs'))).toHaveLength(1);
  });

  it('an installation approved before the App asked for checks is needs-permission, not a failure', async () => {
    const refusedToken = await fakeGithub((_m, path) => (path.endsWith('/access_tokens') ? new Response('{}', { status: 422 }) : undefined));
    expect(await writeGithubCheckRuns(refusedToken.cfg, input([build]))).toEqual({
      outcome: 'needs-permission', detail: expect.stringContaining('cannot write checks to acme/garden'),
    });
    // A write refused with 403 says the same, and stops there.
    const refusedWrite = await fakeGithub((m, path) => (m === 'POST' && path.endsWith('/check-runs') ? new Response('{}', { status: 403 }) : github(true)(m, path)));
    expect(await writeGithubCheckRuns(refusedWrite.cfg, input([build, test]))).toMatchObject({ outcome: 'needs-permission' });
    expect(refusedWrite.seen.filter((s) => s.method === 'POST' && s.path.endsWith('/check-runs'))).toHaveLength(1);
  });

  it('a token GitHub failed to mint, or rate-limited, is a 502 the builder tries again, never needs-permission', async () => {
    for (const answer of [
      new Response('{}', { status: 502 }),
      new Response('{"message":"You have exceeded a secondary rate limit"}', { status: 403 }),
      new Response('{}', { status: 403, headers: { 'retry-after': '60' } }),
    ]) {
      const { cfg } = await fakeGithub((_m, path) => (path.endsWith('/access_tokens') ? answer : undefined));
      await expect(writeGithubCheckRuns(cfg, input([build]))).rejects.toMatchObject({ status: 502 });
    }
    // A key that does not sign never reaches GitHub, and is not a refusal either.
    const { cfg } = await fakeGithub(() => undefined);
    await expect(writeGithubCheckRuns({ ...cfg, privateKeyPem: 'not a key' }, input([build]))).rejects.toMatchObject({ status: 502 });
  });

  it('a write refused by GitHub’s secondary rate limit is a 502, not needs-permission', async () => {
    const { cfg } = await fakeGithub((m, path) => (m === 'POST' && path.endsWith('/check-runs')
      ? new Response('{"message":"You have exceeded a secondary rate limit"}', { status: 403 })
      : github(true)(m, path)));
    await expect(writeGithubCheckRuns(cfg, input([build]))).rejects.toMatchObject({ status: 502 });
  });

  it('any other GitHub failure is a 502 the builder tries again', async () => {
    const { cfg } = await fakeGithub((m, path) => (m === 'POST' && path.endsWith('/check-runs') ? new Response('{}', { status: 500 }) : github(true)(m, path)));
    await expect(writeGithubCheckRuns(cfg, input([build]))).rejects.toMatchObject({ status: 502 });
  });
});
