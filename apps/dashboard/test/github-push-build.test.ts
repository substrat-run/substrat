import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { BUILD_ID_REUSE_MS, sourceBuildRequest, type ProjectRepositoryStatus, type SourceBuildRequest } from '@substrat-run/contracts';
import {
  PUSH_CLAIM_STALE_MS,
  PUSH_LEDGER_RETAIN_MS,
  PUSH_PAYLOAD_COMMITS_MAX,
  PushLedger,
  parsePushWebhook,
  pushLedgerKey,
  receivePushDelivery,
  type PushBuildDeps,
  type PushBuildTarget,
  type PushLedgerStorage,
} from '../src/github-push-build.js';

/**
 * #2955's acceptance boundary against a fake GitHub: deliveries are signed as the App's webhook
 * signs them, the link, opt-in and project are a fake target, and the build queue is a fake
 * `accept` that records what reached it.
 */
const SECRET = 'wh_secret_push';
const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const ZERO = '0'.repeat(40);
const BOT = 'substrat-platform[bot]';

const sign = (body: string, secret = SECRET) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

function pushBody(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    ref: 'refs/heads/main',
    before: OTHER_SHA,
    after: SHA,
    created: false,
    deleted: false,
    forced: false,
    repository: { full_name: 'Acme-Inc/HR-Portal', fork: false },
    installation: { id: 987654 },
    sender: { login: 'alice', type: 'User' },
    pusher: { name: 'alice' },
    commits: [{ id: SHA, added: ['apps/hr/src/new.ts'], removed: [], modified: ['README.md'] }],
    head_commit: { id: SHA },
    ...over,
  });
}

const github: ProjectRepositoryStatus = { state: 'github', projectId: 'proj_1', owner: 'acme-inc', repo: 'hr-portal', branch: 'main', directory: '.' };

function target(over: Partial<PushBuildTarget> = {}): PushBuildTarget {
  return {
    link: { tenantId: 'tenant-a', slug: 'hr-portal', repo: 'acme-inc/hr-portal' },
    optIn: { slug: 'hr-portal', branch: 'main' },
    project: github,
    ...over,
  };
}

function mapStorage(): PushLedgerStorage & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  // Every call yields to the event loop, so concurrent claims interleave as storage allows.
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return {
    map,
    async get<T>(k: string) { await tick(); return map.get(k) as T | undefined; },
    async put(k, v) { await tick(); map.set(k, structuredClone(v)); },
    async delete(k) { await tick(); return map.delete(k); },
    async list<T>({ prefix }: { prefix: string }) {
      await tick();
      return new Map([...map].filter(([k]) => k.startsWith(prefix))) as Map<string, T>;
    },
  };
}

function harness(over: Partial<PushBuildDeps> & { t?: PushBuildTarget | null } = {}) {
  const accepted: { tenantId: string; slug: string; request: SourceBuildRequest }[] = [];
  const storage = mapStorage();
  let clock = 1_000_000;
  const deps: PushBuildDeps = {
    enabled: true,
    secret: SECRET,
    platformActors: [BOT],
    target: async () => (over.t === undefined ? target() : over.t),
    ledger: new PushLedger(storage),
    accept: async (tenantId, slug, request) => {
      accepted.push({ tenantId, slug, request });
      return { buildId: `build-${accepted.length}` };
    },
    now: () => clock,
    ...over,
  };
  const deliver = (body: string, eventName = 'push', signature: string | null = sign(body)) =>
    receivePushDelivery({ eventName, signature, rawBody: body }, deps);
  return { deps, deliver, accepted, storage, advance: (ms: number) => { clock += ms; } };
}

describe('a push to a connected repository', () => {
  it('accepts one pinned revision build of the pushed commit, for the linked tenant and vertical', async () => {
    const h = harness();
    expect(await h.deliver(pushBody())).toEqual({ outcome: 'accepted', buildId: 'build-1', revision: SHA, version: `0.0.0-git-${SHA}` });
    expect(h.accepted).toHaveLength(1);
    const [{ tenantId, slug, request }] = h.accepted as [(typeof h.accepted)[number]];
    expect({ tenantId, slug }).toEqual({ tenantId: 'tenant-a', slug: 'hr-portal' });
    // What reached the queue is a request the accepted-build route parses, pinned to the commit.
    expect(sourceBuildRequest.parse(request)).toEqual(request);
    expect(request).toMatchObject({
      revision: SHA,
      tenant: 'tenant-a',
      allowFork: false,
      origin: { source: 'git', gitRepo: 'Acme-Inc/HR-Portal', gitCommit: SHA, gitRef: 'main' },
    });
    expect(request.snapshot).toBeUndefined();
  });

  it('refuses a delivery whose signature is not the webhook secret over the raw body', async () => {
    const h = harness();
    const body = pushBody();
    for (const sig of [null, sign(body, 'other-secret'), sign(body + ' '), 'sha1=abc']) {
      expect(await h.deliver(body, 'push', sig)).toEqual({ outcome: 'unauthenticated' });
    }
    expect(h.accepted).toEqual([]);
  });

  it('is off by default: a valid, opted-in push is acknowledged and builds nothing', async () => {
    const h = harness({ enabled: false });
    expect(await h.deliver(pushBody())).toEqual({ outcome: 'ignored', reason: 'off' });
    expect(h.accepted).toEqual([]);
  });

  it('ignores other events, malformed pushes and repositories no link names', async () => {
    const h = harness();
    expect(await h.deliver(pushBody(), 'pull_request')).toEqual({ outcome: 'ignored', reason: 'not-a-push' });
    expect(await h.deliver('{not json')).toEqual({ outcome: 'ignored', reason: 'not-a-push' });
    expect(await h.deliver(pushBody({ after: 'deadbeef' }))).toEqual({ outcome: 'ignored', reason: 'not-a-push' });
    // A head commit that is not the pushed tip is not a payload to trust.
    expect(await h.deliver(pushBody({ head_commit: { id: OTHER_SHA } }))).toEqual({ outcome: 'ignored', reason: 'not-a-push' });
    expect(await harness({ t: null }).deliver(pushBody())).toEqual({ outcome: 'ignored', reason: 'unlinked' });
    expect(h.accepted).toEqual([]);
  });

  it.each([
    ['a tag', pushBody({ ref: 'refs/tags/v1.0.0' }), target(), 'not-a-branch'],
    ['a deleted branch', pushBody({ deleted: true, after: ZERO, head_commit: null, commits: [] }), target(), 'branch-deleted'],
    ['a vertical with no opt-in', pushBody(), target({ optIn: null }), 'not-opted-in'],
    ['an opt-in for another vertical', pushBody(), target({ optIn: { slug: 'payroll', branch: 'main' } }), 'not-opted-in'],
    ['another repository than the link (a fork)', pushBody({ repository: { full_name: 'mallory/hr-portal', fork: true } }), target(), 'other-repository'],
    ['a project in another repository', pushBody(), target({ project: { ...github, repo: 'other' } }), 'other-repository'],
    ['a hosted (artifacts) project', pushBody(), target({ project: { state: 'artifacts', projectId: 'p', branch: 'main' } }), 'not-a-github-project'],
    ['a vertical with no project', pushBody(), target({ project: { state: 'none' } }), 'not-a-github-project'],
    ['another branch than the project', pushBody({ ref: 'refs/heads/feature/x' }), target(), 'other-branch'],
    ['a project moved off the opted-in branch', pushBody({ ref: 'refs/heads/release' }), target({ project: { ...github, branch: 'release' } }), 'other-branch'],
    ['the platform App pushing', pushBody({ sender: { login: 'Substrat-Platform[bot]', type: 'Bot' } }), target(), 'platform-push'],
    ['a monorepo push outside the package', pushBody({ commits: [{ id: SHA, added: ['apps/other/x.ts'], removed: [], modified: [] }] }),
      target({ project: { ...github, directory: 'apps/hr' } }), 'outside-directory'],
  ] as const)('skips %s', async (_, body, t, reason) => {
    const h = harness({ t });
    expect(await h.deliver(body)).toEqual({ outcome: 'skipped', reason });
    expect(h.accepted).toEqual([]);
  });

  it('builds a monorepo push touching the package, the root lockfile, or one whose file list GitHub cut short', async () => {
    const t = target({ project: { ...github, directory: 'apps/hr' } });
    const one = (files: string[]) => [{ id: SHA, added: [], removed: [], modified: files }];
    for (const commits of [one(['apps/hr/src/a.ts']), one(['pnpm-lock.yaml']), Array.from({ length: PUSH_PAYLOAD_COMMITS_MAX }, () => one(['docs/x.md'])[0])]) {
      expect((await harness({ t }).deliver(pushBody({ commits }))).outcome).toBe('accepted');
    }
  });

  // Both move the tip and introduce no commit, so GitHub lists none: unknown coverage, not no change.
  it.each([
    ['a force push rolling the branch back', { forced: true, before: OTHER_SHA }],
    ['the branch created at an existing commit', { created: true, before: ZERO }],
  ])('builds a monorepo push listing no commits: %s, at exactly the pushed tip', async (_, over) => {
    const h = harness({ t: target({ project: { ...github, directory: 'apps/hr' } }) });
    expect(await h.deliver(pushBody({ ...over, after: SHA, commits: [], head_commit: { id: SHA } })))
      .toMatchObject({ outcome: 'accepted', revision: SHA });
    expect(h.accepted.map((a) => a.request.revision)).toEqual([SHA]);
  });

  it('builds a push by somebody else, a bot of the tenant\'s own among them', async () => {
    const h = harness();
    expect((await h.deliver(pushBody({ sender: { login: 'github-actions[bot]', type: 'Bot' } }))).outcome).toBe('accepted');
  });
});

describe('repeated deliveries', () => {
  it('builds one commit once, however often it is delivered, and the next commit again', async () => {
    const h = harness();
    expect((await h.deliver(pushBody())).outcome).toBe('accepted');
    expect(await h.deliver(pushBody())).toEqual({ outcome: 'duplicate', buildId: 'build-1' });
    expect((await h.deliver(pushBody({ after: OTHER_SHA, before: SHA, head_commit: { id: OTHER_SHA } }))).outcome).toBe('accepted');
    expect(h.accepted.map((a) => a.request.revision)).toEqual([SHA, OTHER_SHA]);
  });

  it('builds once when deliveries of one commit arrive together', async () => {
    const h = harness();
    const outcomes = await Promise.all([1, 2, 3, 4].map(() => h.deliver(pushBody())));
    expect(outcomes.filter((o) => o.outcome === 'accepted')).toHaveLength(1);
    expect(outcomes.filter((o) => o.outcome === 'duplicate')).toHaveLength(3);
    expect(h.accepted).toHaveLength(1);
  });

  it('releases the claim when the queue refuses, so a redelivery builds', async () => {
    let refuse = true;
    const h = harness({
      accept: async () => {
        if (refuse) throw new Error('builder busy');
        return { buildId: 'build-late' };
      },
    });
    expect(await h.deliver(pushBody())).toEqual({ outcome: 'failed', stage: 'accept', detail: 'builder busy' });
    refuse = false;
    expect(await h.deliver(pushBody())).toMatchObject({ outcome: 'accepted', buildId: 'build-late' });
  });

  it('fails a delivery whose link or project cannot be read, claiming nothing', async () => {
    const h = harness({ target: async () => { throw new Error('control plane unreachable'); } });
    expect(await h.deliver(pushBody())).toEqual({ outcome: 'failed', stage: 'target', detail: 'control plane unreachable' });
    expect(h.storage.map.size).toBe(0);
  });
});

describe('a build whose answer was lost', () => {
  /** A builder that accepts an id once, as the real one does, and loses the answers it is told to. */
  const builder = () => {
    const builds: string[] = [];
    let lose = 0;
    const accept: PushBuildDeps['accept'] = async (_tenant, _slug, _request, buildId) => {
      if (!builds.includes(buildId)) builds.push(buildId);
      if (lose-- > 0) throw new Error('the answer was lost');
      return { buildId };
    };
    return { builds, accept, loseNext: (n: number) => { lose = n; } };
  };

  it('is the build a redelivery asks for again, several at once among them', async () => {
    const b = builder();
    const h = harness({ accept: b.accept });
    b.loseNext(2);
    for (const _ of [1, 2]) expect(await h.deliver(pushBody())).toMatchObject({ outcome: 'failed', stage: 'accept' });
    const outcomes = await Promise.all([1, 2, 3].map(() => h.deliver(pushBody())));
    expect(outcomes.filter((o) => o.outcome === 'accepted')).toEqual([expect.objectContaining({ buildId: b.builds[0] })]);
    expect(b.builds).toHaveLength(1);
    // Another commit is another build.
    await h.deliver(pushBody({ after: OTHER_SHA, before: SHA, head_commit: { id: OTHER_SHA } }));
    expect(new Set(b.builds).size).toBe(2);
  });

  it('is the build a stale claim\'s taker asks for, and the holder it was taken from gets no id', async () => {
    const ledger = new PushLedger(mapStorage());
    const key = pushLedgerKey('proj_1', SHA);
    const claim = async (at: number) => ((await ledger.claim(key, at)) as { claimed: string }).claimed;
    const first = await claim(0);
    const id = await ledger.buildIdFor(key, first, 'tenant-a/hr-portal', 0);
    const second = await claim(PUSH_CLAIM_STALE_MS + 1);
    expect(await ledger.buildIdFor(key, second, 'tenant-a/hr-portal', PUSH_CLAIM_STALE_MS + 1)).toBe(id);
    await expect(ledger.buildIdFor(key, first, 'tenant-a/hr-portal', PUSH_CLAIM_STALE_MS + 1)).rejects.toThrow('took the build over');
  });

  it('is not asked for by another app\'s build, nor once its id may no longer be sent', async () => {
    const storage = mapStorage();
    const ledger = new PushLedger(storage);
    const key = pushLedgerKey('proj_1', SHA);
    const idAt = async (app: string, at: number) => {
      const { claimed } = (await ledger.claim(key, at)) as { claimed: string };
      const id = await ledger.buildIdFor(key, claimed, app, at);
      await ledger.release(key, claimed);
      return id;
    };
    const id = await idAt('tenant-a/hr-portal', 0);
    // Counted from when the id was made, so asking again does not keep it alive.
    expect(await idAt('tenant-a/hr-portal', BUILD_ID_REUSE_MS)).toBe(id);
    const late = await idAt('tenant-a/hr-portal', BUILD_ID_REUSE_MS + 1);
    const other = await idAt('tenant-a/payroll', BUILD_ID_REUSE_MS + 2);
    expect(new Set([id, late, other]).size).toBe(3);
    // A later settlement sweeps ids left behind.
    const next = pushLedgerKey('proj_2', SHA);
    const { claimed } = (await ledger.claim(next, 3 * BUILD_ID_REUSE_MS)) as { claimed: string };
    await ledger.settle(next, claimed, 'build-next', 3 * BUILD_ID_REUSE_MS);
    expect([...storage.map.keys()]).toEqual([next]);
  });
});

describe('the ledger', () => {
  // Tokens a test can name: the n-th claim holds `t<n>`.
  const counted = (storage = mapStorage()) => {
    let n = 0;
    return { storage, ledger: new PushLedger(storage, { token: () => `t${++n}` }) };
  };

  it('holds a claim until it goes stale, then lets it be claimed again', async () => {
    const { ledger } = counted();
    const key = pushLedgerKey('proj_1', SHA);
    expect(await ledger.claim(key, 0)).toEqual({ claimed: 't1' });
    expect(await ledger.claim(key, PUSH_CLAIM_STALE_MS)).toEqual({ held: { state: 'claimed', at: 0, token: 't1' } });
    expect(await ledger.claim(key, PUSH_CLAIM_STALE_MS + 1)).toEqual({ claimed: 't2' });
  });

  it('lets a holder whose stale claim was taken over neither release nor settle the newer one', async () => {
    const { storage, ledger } = counted();
    const key = pushLedgerKey('proj_1', SHA);
    await ledger.claim(key, 0);
    await ledger.claim(key, PUSH_CLAIM_STALE_MS + 1);
    // The first holder's accept rejects late: the newer claim stays.
    expect(await ledger.release(key, 't1')).toBe(false);
    expect(storage.map.get(key)).toEqual({ state: 'claimed', at: PUSH_CLAIM_STALE_MS + 1, token: 't2' });
    expect(await ledger.settle(key, 't2', 'build-new', PUSH_CLAIM_STALE_MS + 2)).toBe(true);
    // ... or succeeds late: the newer build's record stays, and the key is no longer anybody's claim.
    expect(await ledger.settle(key, 't1', 'build-old', PUSH_CLAIM_STALE_MS + 3)).toBe(false);
    expect(await ledger.release(key, 't2')).toBe(false);
    expect(storage.map.get(key)).toEqual({ state: 'accepted', at: PUSH_CLAIM_STALE_MS + 2, buildId: 'build-new' });
  });

  it('never lets a retention sweep delete a claim taken after the entry it saw expired', async () => {
    const { storage, ledger } = counted();
    const old = pushLedgerKey('proj_1', SHA);
    await ledger.claim(old, 0);
    await ledger.settle(old, 't1', 'build-old', 0);
    const later = PUSH_LEDGER_RETAIN_MS + 1;
    const [a, b] = [pushLedgerKey('proj_2', SHA), pushLedgerKey('proj_3', SHA)];
    await ledger.claim(a, later);
    await ledger.claim(b, later);
    // Two settlements would both see `old` expired; a redelivery claims it between them.
    const [, again] = await Promise.all([
      ledger.settle(a, 't2', 'build-a', later),
      ledger.claim(old, later),
      ledger.settle(b, 't3', 'build-b', later),
    ]);
    expect(again).toEqual({ claimed: 't4' });
    expect(storage.map.get(old)).toEqual({ state: 'claimed', at: later, token: 't4' });
  });

  it('keys on project and commit, and forgets settled builds past retention', async () => {
    const { storage, ledger } = counted();
    const old = pushLedgerKey('proj_1', SHA);
    expect(await ledger.claim(old, 0)).toEqual({ claimed: 't1' });
    await ledger.settle(old, 't1', 'build-old', 0);
    // Same commit, another project: its own key.
    expect(await ledger.claim(pushLedgerKey('proj_2', SHA), 0)).toEqual({ claimed: 't2' });
    const fresh = pushLedgerKey('proj_1', OTHER_SHA);
    expect(await ledger.claim(fresh, PUSH_LEDGER_RETAIN_MS + 1)).toEqual({ claimed: 't3' });
    await ledger.settle(fresh, 't3', 'build-new', PUSH_LEDGER_RETAIN_MS + 1);
    expect(storage.map.has(old)).toBe(false);
    expect(storage.map.get(fresh)).toEqual({ state: 'accepted', at: PUSH_LEDGER_RETAIN_MS + 1, buildId: 'build-new' });
  });
});

describe('push parsing', () => {
  it('reads the branch, the tip, the sender and the changed files', () => {
    expect(parsePushWebhook('push', pushBody())).toEqual({
      repo: 'Acme-Inc/HR-Portal',
      branch: 'main',
      after: SHA,
      deleted: false,
      installationId: '987654',
      sender: 'alice',
      files: ['apps/hr/src/new.ts', 'README.md'],
    });
  });
});
