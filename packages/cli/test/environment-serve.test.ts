import { afterEach, describe, expect, it } from 'vitest';
import { createPreview, serveEnvironment } from '../src/preview.js';

/**
 * `substrat environment serve` (#3638, D-83): a serve the environment's checkpoints refuse prints the
 * diffs against the version THAT environment serves, never prod's, with the review token they were
 * read with. The plane is a fetch stub answering the routes the CLI reads.
 */
const REFUSAL =
  "serving v2 in the environment 'staging' changes migrations (ccc333 → ddd444) against the version it serves (v0): " +
  'acknowledge it in this environment to serve';
const REVIEW = { base: 'v0', digest: 'a'.repeat(64) };

const orig = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = orig;
});

function plane(o: { refuse: boolean; bodies: unknown[]; owned?: boolean }): string[] {
  const seen: string[] = [];
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    seen.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);
    if (url.pathname.endsWith('/environments/staging/serve')) {
      o.bodies.push(JSON.parse(String(init?.body)));
      return o.refuse
        ? Response.json({ error: REFUSAL, reason: 'environment_checkpoint', environment: 'staging', base: 'v0' }, { status: 409 })
        : Response.json({ scopeId: 's1', url: 'https://staging.example', versionId: 'v2', notes: [] });
    }
    if (url.pathname.endsWith('/previews')) {
      o.bodies.push(JSON.parse(String(init?.body)));
      return o.refuse
        ? Response.json({ error: REFUSAL, reason: 'environment_checkpoint', environment: 'staging', base: 'v0' }, { status: 409 })
        : Response.json({ scopeId: 's1', hostname: 'staging.example', url: 'https://staging.example', versionId: 'v2', reused: true });
    }
    if (url.pathname.endsWith('/environments')) {
      return Response.json([
        { name: 'prod', production: true, versionId: null },
        // Before its first own-script serve when `owned` is false: what it serves is its preview's version.
        { name: 'staging', production: false, versionId: 'v0', serving: o.owned === false ? null : { ref: 'r', versionId: 'v0', doClasses: [], migrationTag: 'v1' } },
      ]);
    }
    if (url.pathname.endsWith('/registry')) return Response.json({ registry: { permissions: [], roles: [], entityGrants: [] } });
    if (url.pathname.endsWith('/migrations')) {
      return Response.json({
        migrations: { baseline: 'version', added: [{ moduleId: 'desk', version: '0002-x', sql: 'SELECT 1;' }], changed: [], total: 1, truncated: false },
        review: REVIEW,
      });
    }
    return new Response('unexpected', { status: 599 });
  }) as typeof fetch;
  return seen;
}

const run = (acknowledge?: Parameters<typeof serveEnvironment>[0]['acknowledge']) =>
  serveEnvironment({ controlPlaneUrl: 'http://cp/api', header: {}, slug: 'desk', name: 'staging', versionId: 'v2', ...(acknowledge ? { acknowledge } : {}) });

describe('substrat environment serve — the checkpoints are judged against what the environment serves (#3638)', () => {
  it('a refusal prints the diffs against the environment\'s own version and the token to answer them, reading no channel', async () => {
    const bodies: unknown[] = [];
    const seen = plane({ refuse: true, bodies });
    const text = (await run().then(() => null, (e: Error) => e))!.message;
    expect(text).toContain("the environment 'staging' serves v0; serving v2.");
    expect(text).toMatch(/migration changes:\n {2}\+ desk 0002-x/);
    expect(text).toContain(`--review v0:${REVIEW.digest}`);
    expect(seen).toContain('GET /api/verticals/desk/versions/v2/migrations?base=v0');
    expect(seen.some((s) => s.endsWith('/channels'))).toBe(false);
    expect(bodies).toEqual([{ versionId: 'v2' }]);
  });

  it('sends the acknowledgement with the serve, and reads nothing else when it lands', async () => {
    const bodies: unknown[] = [];
    const seen = plane({ refuse: false, bodies });
    await run({ migrationChange: true, review: REVIEW });
    expect(bodies).toEqual([{ versionId: 'v2', acknowledge: { migrationChange: true, review: REVIEW } }]);
    expect(seen).toEqual(['POST /api/verticals/desk/environments/staging/serve']);
  });
});

describe('substrat preview create --tag <environment> — a push carried onto it is judged too (#3638)', () => {
  const create = (acknowledge?: Parameters<typeof createPreview>[0]['acknowledge']) =>
    createPreview({ controlPlaneUrl: 'http://cp/api', header: {}, slug: 'desk', tag: 'staging', versionId: 'v2', ...(acknowledge ? { acknowledge } : {}) });

  it('a refusal prints the diffs against its preview\'s version, and answers by binding the pushed version, not pushing again', async () => {
    const bodies: unknown[] = [];
    const seen = plane({ refuse: true, bodies, owned: false });
    const text = (await create().then(() => null, (e: Error) => e))!.message;
    expect(text).toContain("the environment 'staging' serves v0; serving v2.");
    expect(text).toContain(`--review v0:${REVIEW.digest}`);
    expect(text).toContain('substrat preview create --tag staging --version-id v2');
    expect(seen).toContain('GET /api/verticals/desk/versions/v2/migrations?base=v0');
    expect(bodies).toEqual([expect.not.objectContaining({ acknowledge: expect.anything() })]);
  });

  it('sends the acknowledgement with the push', async () => {
    const bodies: unknown[] = [];
    plane({ refuse: false, bodies, owned: false });
    await create({ migrationChange: true, review: REVIEW });
    expect(bodies).toEqual([expect.objectContaining({ tag: 'staging', versionId: 'v2', acknowledge: { migrationChange: true, review: REVIEW } })]);
  });
});
