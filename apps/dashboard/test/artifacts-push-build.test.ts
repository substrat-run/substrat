import { describe, it, expect } from 'vitest';
import { sourceBuildRequest, type ProjectRepositoryStatus, type SourceBuildRequest } from '@substrat-run/contracts';
import {
  artifactsDeliveryAck,
  receiveArtifactsPush,
  type ArtifactsPushDeps,
  type ArtifactsPushTarget,
} from '../src/artifacts-push-build.js';
import { PUSH_CLAIM_STALE_MS, PushLedger, pushLedgerKey, type PushLedgerStorage } from '../src/github-push-build.js';

/**
 * #2955's Artifacts half against a fake queue: each message is a `cf.artifacts.repo.pushed` event
 * as Cloudflare's event subscription delivers it, the project and consent are a fake `target` read
 * from our records, and the build queue is a fake `accept` that records what reached it.
 */
const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const ZERO = '0'.repeat(40);
const ACCOUNT = 'acct-platform';
const NAMESPACE = 'default';
const REPO = 'project-01jabcdefghjkmnpqrstvwxyz0';

function message(over: { source?: Record<string, unknown>; payload?: Record<string, unknown>; metadata?: Record<string, unknown>; type?: string } = {}): unknown {
  return {
    type: over.type ?? 'cf.artifacts.repo.pushed',
    source: { type: 'artifacts.repo', namespace: NAMESPACE, repoName: REPO, ...over.source },
    payload: {
      ref: 'refs/heads/main',
      before: OTHER_SHA,
      after: SHA,
      commits: [{ id: SHA, message: 'edit', parents: [OTHER_SHA] }],
      totalCommitsCount: 1,
      commitsTruncated: false,
      ...over.payload,
    },
    metadata: { accountId: ACCOUNT, eventSubscriptionId: 'sub-1', eventSchemaVersion: 1, eventTimestamp: '2026-12-24T10:00:00Z', ...over.metadata },
  };
}

const hosted: ProjectRepositoryStatus = { state: 'artifacts', projectId: 'proj_1', branch: 'main' };

function target(over: Partial<ArtifactsPushTarget> = {}): ArtifactsPushTarget {
  return { tenantId: 'tenant-a', slug: 'hr-portal', repository: REPO, project: hosted, optIn: { slug: 'hr-portal', branch: 'main' }, ...over };
}

function mapStorage(): PushLedgerStorage {
  const map = new Map<string, unknown>();
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return {
    async get<T>(k: string) { await tick(); return map.get(k) as T | undefined; },
    async put(k, v) { await tick(); map.set(k, structuredClone(v)); },
    async delete(k) { await tick(); return map.delete(k); },
    async list<T>({ prefix }: { prefix: string }) { await tick(); return new Map([...map].filter(([k]) => k.startsWith(prefix))) as Map<string, T>; },
  };
}

function harness(over: Partial<ArtifactsPushDeps> & { t?: ArtifactsPushTarget | null; platform?: string[] } = {}) {
  const accepted: { tenantId: string; slug: string; request: SourceBuildRequest; buildId: string }[] = [];
  const asked: string[] = [];
  const ledger = new PushLedger(mapStorage());
  const deps: ArtifactsPushDeps = {
    enabled: true,
    accountId: ACCOUNT,
    namespace: NAMESPACE,
    async target(repoName) {
      asked.push(repoName);
      return over.t === undefined ? target() : over.t;
    },
    async platformPushed(_projectId, revision) { return (over.platform ?? []).includes(revision); },
    ledger,
    async accept(tenantId, slug, request, buildId) {
      accepted.push({ tenantId, slug, request, buildId });
      return { buildId };
    },
    ...over,
  };
  return { deps, accepted, asked, ledger };
}

describe('a push to a hosted repository, accepted as a platform build (#2955, Artifacts half)', () => {
  it('builds nothing and reads nothing while the switch is off', async () => {
    const h = harness({ enabled: false });
    expect(await receiveArtifactsPush(message(), h.deps)).toEqual({ outcome: 'ignored', reason: 'off' });
    expect(h.asked).toEqual([]);
    expect(h.accepted).toEqual([]);
  });

  it.each([
    ['another event', message({ type: 'cf.artifacts.repo.cloned' })],
    ['a malformed commit', message({ payload: { after: 'not-a-sha' } })],
    ['a body that is not an event', 'push'],
  ])('ignores %s', async (_name, body) => {
    const h = harness();
    expect(await receiveArtifactsPush(body, h.deps)).toEqual({ outcome: 'ignored', reason: 'not-a-push' });
    expect(h.asked).toEqual([]);
  });

  it.each([
    ['another account', message({ metadata: { accountId: 'acct-other' } })],
    ['another namespace', message({ source: { namespace: 'elsewhere' } })],
  ])('does not look up a repository of %s', async (_name, body) => {
    const h = harness();
    expect(await receiveArtifactsPush(body, h.deps)).toEqual({ outcome: 'ignored', reason: 'foreign' });
    expect(h.asked).toEqual([]);
  });

  it('ignores a repository our records hold no consented project for', async () => {
    const h = harness({ t: null });
    expect(await receiveArtifactsPush(message(), h.deps)).toEqual({ outcome: 'ignored', reason: 'unlinked' });
    expect(h.asked).toEqual([REPO]);
  });

  it.each<[string, unknown, Partial<ArtifactsPushTarget>, string]>([
    ['a tag', message({ payload: { ref: 'refs/tags/v1' } }), {}, 'not-a-branch'],
    ['a deleted branch', message({ payload: { after: ZERO } }), {}, 'branch-deleted'],
    ['no consent', message(), { optIn: null }, 'not-opted-in'],
    ['consent given for another app', message(), { optIn: { slug: 'payroll', branch: 'main' } }, 'not-opted-in'],
    ['a project that now builds from GitHub', message(), { project: { state: 'github', projectId: 'proj_1', owner: 'acme', repo: 'hr', branch: 'main', directory: '.' } }, 'not-a-hosted-project'],
    ['an app with no project', message(), { project: { state: 'none' } }, 'not-a-hosted-project'],
    ['a project whose record names another repository', message(), { repository: 'project-01jzzzzzzzzzzzzzzzzzzzzzzz' }, 'other-repository'],
    ['a chat branch', message({ payload: { ref: 'refs/heads/chat/01jx' } }), {}, 'other-branch'],
    ['consent for a branch the project no longer builds', message(), { optIn: { slug: 'hr-portal', branch: 'release' } }, 'other-branch'],
  ])('skips %s', async (_name, body, t, reason) => {
    const h = harness({ t: target(t) });
    expect(await receiveArtifactsPush(body, h.deps)).toEqual({ outcome: 'skipped', reason });
    expect(h.accepted).toEqual([]);
  });

  it("skips a commit the platform pushed itself (a studio turn, an editor save, a CLI snapshot)", async () => {
    const h = harness({ platform: [SHA] });
    expect(await receiveArtifactsPush(message(), h.deps)).toEqual({ outcome: 'skipped', reason: 'platform-push' });
    expect(h.accepted).toEqual([]);
  });

  it('accepts the pushed commit as a pinned revision build of the project our records name, once', async () => {
    const h = harness();
    const first = await receiveArtifactsPush(message(), h.deps);
    expect(first).toMatchObject({ outcome: 'accepted', revision: SHA, version: `0.0.0-git-${SHA}` });
    expect(h.accepted).toHaveLength(1);
    const [a] = h.accepted;
    expect(a!.tenantId).toBe('tenant-a');
    expect(a!.slug).toBe('hr-portal');
    expect(a!.request).toEqual(sourceBuildRequest.parse({
      version: `0.0.0-git-${SHA}`,
      revision: SHA,
      tenant: 'tenant-a',
      origin: { source: 'git', gitCommit: SHA, gitRef: 'main' },
    }));
    // The same event delivered again starts nothing more.
    expect(await receiveArtifactsPush(message(), h.deps)).toEqual({ outcome: 'duplicate', buildId: a!.buildId });
    expect(h.accepted).toHaveLength(1);
  });

  it('accepts one build when the same push is delivered twice at once', async () => {
    const h = harness();
    const outcomes = await Promise.all([receiveArtifactsPush(message(), h.deps), receiveArtifactsPush(message(), h.deps)]);
    // The second finds the first's claim unsettled and is retried, not acknowledged.
    expect(outcomes.map((o) => o.outcome).sort()).toEqual(['accepted', 'in-flight']);
    expect(h.accepted).toHaveLength(1);
  });

  it('releases the claim of an accept that failed, so a retry asks for the same build', async () => {
    let fail = true;
    const tried: string[] = [];
    const h = harness({
      async accept(_t, _s, _r, buildId) {
        tried.push(buildId);
        if (fail) throw new Error('the control plane refused the build (503)');
        return { buildId };
      },
    });
    const first = await receiveArtifactsPush(message(), h.deps);
    expect(first).toEqual({ outcome: 'failed', stage: 'accept', detail: 'the control plane refused the build (503)' });
    expect(artifactsDeliveryAck(first)).toBe('retry');
    fail = false;
    const second = await receiveArtifactsPush(message(), h.deps);
    expect(second).toMatchObject({ outcome: 'accepted' });
    expect(artifactsDeliveryAck(second)).toBe('ack');
    expect(tried).toHaveLength(2);
    expect(tried[1]).toBe(tried[0]);
    expect(await h.ledger.claim(pushLedgerKey('proj_1', SHA), Date.now())).toMatchObject({ held: { state: 'accepted', buildId: tried[0] } });
  });

  it('retries a message whose commit another delivery holds unsettled, and takes the claim over once it is stale', async () => {
    let clock = 1_000_000;
    const h = harness({ now: () => clock });
    // A delivery that claimed the commit and stopped before its accept settled.
    await h.ledger.claim(pushLedgerKey('proj_1', SHA), clock);
    const held = await receiveArtifactsPush(message(), h.deps);
    expect(held).toEqual({ outcome: 'in-flight' });
    expect(artifactsDeliveryAck(held)).toBe('retry');
    expect(h.accepted).toEqual([]);
    clock += PUSH_CLAIM_STALE_MS + 1;
    expect(await receiveArtifactsPush(message(), h.deps)).toMatchObject({ outcome: 'accepted' });
    expect(h.accepted).toHaveLength(1);
  });

  it('still asks for a retry when releasing a failed accept\'s claim fails', async () => {
    const h = harness({ async accept() { throw new Error('the control plane refused the build (503)'); } });
    h.ledger.release = async () => { throw new Error('storage reset'); };
    const outcome = await receiveArtifactsPush(message(), h.deps);
    expect(outcome).toEqual({ outcome: 'failed', stage: 'accept', detail: 'the control plane refused the build (503)' });
    expect(artifactsDeliveryAck(outcome)).toBe('retry');
  });

  it.each([
    ['reading our records', { async target(): Promise<ArtifactsPushTarget | null> { throw new Error('builder unavailable'); } }],
    ['asking whether the platform pushed it', { async platformPushed(): Promise<boolean> { throw new Error('builder unavailable'); } }],
  ])('retries a message when %s fails, and builds nothing', async (_name, over) => {
    const h = harness(over);
    const outcome = await receiveArtifactsPush(message(), h.deps);
    expect(outcome).toEqual({ outcome: 'failed', stage: 'target', detail: 'builder unavailable' });
    expect(artifactsDeliveryAck(outcome)).toBe('retry');
    expect(h.accepted).toEqual([]);
  });
});
