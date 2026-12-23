import { env } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import worker from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * #4140, #4319 — a scope whose store holds no record of its tenant refuses the drain's read with
 * 404 "unknown scope for tenant", on every pass. Driven through the worker's real `scheduled`
 * handler: a deployment answers that refusal for two scopes, an install and an expiring snapshot
 * fork. The install is a fault the row has to NAME; the fork is a standing condition the expiry
 * reap ends, counted apart and filed once.
 */
describe('a scope its deployment refuses as unknown (#4140, #4319)', () => {
  const staff = platformActorId.parse(ulid());
  const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const t = tenantId.parse(ulid());
  const vertical = `refused-${ulid().toLowerCase()}`;
  const ref = `${vertical}-serving`;
  let install: ScopeId;
  let fork: ScopeId;
  const asked = new Map<string, number>();

  /** The wire answer of a CP-less host, as vertical-host renders it. */
  const refusing = {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(new Request(input, init).url);
      const s = url.searchParams.get('scopeId');
      if (url.pathname !== '/internal/platform-requests' || (s !== install && s !== fork)) {
        return Response.json({ error: 'vertical not available in tests' }, { status: 501 });
      }
      asked.set(s, (asked.get(s) ?? 0) + 1);
      return new Response(
        JSON.stringify({ type: 'https://substrat.net/errors/not_found', title: 'Not found', status: 404, detail: `unknown scope for tenant: (${t}, ${s})`, code: 'not_found' }),
        { status: 404, headers: { 'content-type': 'application/problem+json' } },
      );
    },
  };
  // 00:17 UTC: the one hour in which an expiring fork is looked up in the ledger.
  const pass = () => worker.scheduled({} as ScheduledController, { ...env, PLATFORM_SECRET: 'test-platform-secret-32-bytes-xxxxx', DISPATCH: { get: () => refusing } } as never);
  const row = async () =>
    (await host().admin.listSweepRuns(staff, { kind: 'platform-request', unit: 'fleet', limit: 1 }))[0]!;
  const filed = (s: ScopeId) => host().admin.listOpsFailures(staff, { scopeId: s, operation: 'sweep.platform-request' });

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${new Date().toISOString().slice(0, 10)}T00:17:00.000Z`));
    await warmControlPlane(env.CONTROL_PLANE);
    const h = host();
    await h.admin.createTenant(staff, { id: t, slug: `refused-${t.toLowerCase()}`, name: 'Refused' });
    const provision = async (extra: Record<string, unknown> = {}): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await h.provisionScope(staff, { tenantId: t, scopeId: s, vertical, ...extra });
      await h.admin.activateScope(staff, t, s);
      return s;
    };
    // A serving deployment, which is how the drain resolves a client for these scopes.
    const versionId = ulid();
    await h.admin.registerVertical(staff, { slug: vertical, name: 'Refused', source: 'cli' });
    await h.admin.publishVersion(staff, {
      id: versionId, verticalSlug: vertical, version: '1.0.0', manifestJson: '{}', deploymentRef: ref,
      manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
    });
    await h.admin.setVerticalServing(staff, vertical, { versionId, ref, doClasses: [], migrationTag: 'v1' });
    install = await provision();
    fork = await provision({
      kind: 'archive',
      forkedFrom: install,
      forkedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    });
    await pass();
    await pass();
  }, 30_000);
  afterAll(() => {
    vi.useRealTimers();
  });

  it('names the install on the row, and not the snapshot fork', async () => {
    const run = await row();
    expect(run.outcome).toBe('failed');
    expect(run.error).toContain(install);
    expect(run.error).toContain('unknown scope for tenant');
    expect(run.error).not.toContain(fork);
  });

  it('keeps asking both on every pass — nothing is skipped', () => {
    expect(asked.get(install)).toBe(2);
    expect(asked.get(fork)).toBe(2);
  });

  it('files the fork once, on staff’s ledger, and the install not at all', async () => {
    const rows = await filed(fork);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tenantId: null, scopeId: fork, stage: 'not-held' });
    expect(await filed(install)).toEqual([]);
  });

  it('leaves both scopes in the directory', async () => {
    for (const s of [install, fork]) {
      expect((await host().admin.getScopeRecord(staff, t, s))?.status).toBe('active');
    }
  });
});
