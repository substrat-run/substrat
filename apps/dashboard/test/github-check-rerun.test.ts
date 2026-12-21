import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { checkRunExternalId, sourceBuildRequest, type SourceBuildRequest } from '@substrat-run/contracts';
import { receiveCheckRerunDelivery, type CheckRerunDeps } from '../src/github-check-rerun.js';
import {
  PUSH_CLAIM_STALE_MS,
  PushLedger,
  pushLedgerKey,
  receivePushDelivery,
  type PushBuildTarget,
  type PushLedgerEntry,
  type PushLedgerStorage,
} from '../src/github-push-build.js';

/**
 * #2957's rerun boundary against a fake GitHub: deliveries are signed as the App's webhook signs
 * them, and the ledger is the one the push boundary writes, so a rerun repeats a build a push
 * actually started.
 */
const SECRET = 'wh_secret_rerun';
const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const APP_ID = '424242';

const sign = (body: string, secret = SECRET) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

const pushBody = () => JSON.stringify({
  ref: 'refs/heads/main',
  before: OTHER_SHA,
  after: SHA,
  repository: { full_name: 'Acme-Inc/HR-Portal' },
  installation: { id: 987654 },
  sender: { login: 'alice' },
  commits: [{ id: SHA, added: [], removed: [], modified: ['src/a.ts'] }],
  head_commit: { id: SHA },
});

function rerunBody(over: { check_run?: Record<string, unknown>; [k: string]: unknown } = {}): string {
  const { check_run, ...rest } = over;
  return JSON.stringify({
    action: 'rerequested',
    check_run: {
      id: 1,
      name: 'substrat/test',
      external_id: checkRunExternalId('build-1', 'test'),
      head_sha: SHA,
      status: 'completed',
      conclusion: 'failure',
      app: { id: Number(APP_ID), slug: 'substrat-platform' },
      check_suite: { head_branch: 'main', head_sha: SHA },
      ...check_run,
    },
    repository: { full_name: 'Acme-Inc/HR-Portal' },
    installation: { id: 987654 },
    sender: { login: 'alice' },
    ...rest,
  });
}

function target(over: Partial<PushBuildTarget> = {}): PushBuildTarget {
  return {
    link: { tenantId: 'tenant-a', slug: 'hr-portal', repo: 'acme-inc/hr-portal' },
    optIn: { slug: 'hr-portal', branch: 'main' },
    project: { state: 'github', projectId: 'proj_1', owner: 'acme-inc', repo: 'hr-portal', branch: 'main', directory: '.' },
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

/** One repository: a push boundary and a rerun boundary over one ledger and one build queue. */
function harness(over: Partial<CheckRerunDeps> & { t?: PushBuildTarget | null } = {}) {
  const accepted: SourceBuildRequest[] = [];
  const storage = mapStorage();
  const ledger = new PushLedger(storage);
  let failAccept = false;
  const accept: CheckRerunDeps['accept'] = async (_tenantId, _slug, request) => {
    if (failAccept) throw new Error('builder unavailable');
    accepted.push(request);
    return { buildId: `build-${accepted.length}` };
  };
  const t = over.t === undefined ? target() : over.t;
  const deps: CheckRerunDeps = { enabled: true, secret: SECRET, appId: APP_ID, target: async () => t, ledger, accept, now: () => 1_000_000, ...over };
  const push = (by = accept) => receivePushDelivery(
    { eventName: 'push', signature: sign(pushBody()), rawBody: pushBody() },
    { enabled: true, secret: SECRET, platformActors: [], target: async () => target(), ledger, accept: by, now: () => 1_000_000 },
  );
  const rerun = (body = rerunBody(), eventName = 'check_run', signature: string | null = sign(body)) =>
    receiveCheckRerunDelivery({ eventName, signature, rawBody: body }, deps);
  return { push, rerun, accepted, storage, failNextAccepts: (on: boolean) => { failAccept = on; } };
}

const entry = (h: ReturnType<typeof harness>) => h.storage.map.get(pushLedgerKey('proj_1', SHA)) as PushLedgerEntry | undefined;

describe('a rerun asked for on a platform check run', () => {
  it('accepts the same pinned revision build a push of the commit asks for, and the ledger then names it', async () => {
    const h = harness();
    expect(await h.push()).toMatchObject({ outcome: 'accepted', buildId: 'build-1' });
    expect(await h.rerun()).toEqual({ outcome: 'accepted', buildId: 'build-2', rerunOf: 'build-1', revision: SHA, version: `0.0.0-git-${SHA}` });
    const [pushed, rerun] = h.accepted as [SourceBuildRequest, SourceBuildRequest];
    expect(sourceBuildRequest.parse(rerun)).toEqual(rerun);
    expect(rerun).toEqual(pushed);
    expect(entry(h)).toEqual({ state: 'accepted', at: 1_000_000, buildId: 'build-2' });
    // The new build's own failed check can be rerun in turn.
    expect(await h.rerun(rerunBody({ check_run: { external_id: checkRunExternalId('build-2', 'build') } }))).toMatchObject({ outcome: 'accepted', buildId: 'build-3', rerunOf: 'build-2' });
  });

  it('starts one build per repeated build: a redelivery, a second press and an older run all answer the build that superseded it', async () => {
    const h = harness();
    await h.push();
    const [first, second] = await Promise.all([h.rerun(), h.rerun(rerunBody({ check_run: { external_id: checkRunExternalId('build-1', 'build') } }))]);
    expect([first, second].filter((o) => o.outcome === 'accepted')).toHaveLength(1);
    expect(await h.rerun()).toEqual({ outcome: 'duplicate', buildId: 'build-2' });
    expect(h.accepted).toHaveLength(2);
  });

  it('refuses a delivery whose signature is not the webhook secret over the raw body', async () => {
    const h = harness();
    await h.push();
    const body = rerunBody();
    for (const sig of [null, sign(body, 'other-secret'), sign(body + ' ')]) {
      expect(await h.rerun(body, 'check_run', sig)).toEqual({ outcome: 'unauthenticated' });
    }
    expect(h.accepted).toHaveLength(1);
  });

  it('is off by default: a valid rerun of a push build is acknowledged and starts nothing', async () => {
    const h = harness({ enabled: false });
    await h.push();
    expect(await h.rerun()).toEqual({ outcome: 'ignored', reason: 'off' });
    expect(h.accepted).toHaveLength(1);
  });

  it('ignores other events, other actions, malformed payloads and repositories no link names', async () => {
    const h = harness();
    expect(await h.rerun(rerunBody(), 'check_suite')).toEqual({ outcome: 'ignored', reason: 'not-a-rerun' });
    for (const body of [rerunBody({ action: 'requested_action' }), rerunBody({ check_run: { head_sha: 'deadbeef' } }), '{not json']) {
      expect(await h.rerun(body)).toEqual({ outcome: 'ignored', reason: 'not-a-rerun' });
    }
    expect(await harness({ t: null }).rerun()).toEqual({ outcome: 'ignored', reason: 'unlinked' });
  });

  it.each([
    ['another App created the run', { check_run: { app: { id: 7 } } }, 'other-app'],
    ['no external id', { check_run: { external_id: null } }, 'not-a-platform-check'],
    ['an external id the builder does not write', { check_run: { external_id: 'build-1:lint' } }, 'not-a-platform-check'],
    ['the run passed', { check_run: { conclusion: 'success' } }, 'not-failed'],
    ['the run has not completed', { check_run: { status: 'in_progress', conclusion: null } }, 'not-failed'],
    ['the suite is on another branch', { check_run: { check_suite: { head_branch: 'feature' } } }, 'other-branch'],
  ])('skips a rerun when %s', async (_why, over, reason) => {
    const h = harness();
    await h.push();
    expect(await h.rerun(rerunBody(over))).toEqual({ outcome: 'skipped', reason });
    expect(h.accepted).toHaveLength(1);
  });

  it.each([
    ['the vertical no longer consents', { optIn: null }, 'not-opted-in'],
    ['the consent names another branch', { optIn: { slug: 'hr-portal', branch: 'release' } }, 'other-branch'],
    ['the link names another repository', { link: { tenantId: 'tenant-a', slug: 'hr-portal', repo: 'acme-inc/other' } }, 'other-repository'],
    ['the project is an Artifacts one, not on GitHub', { project: { state: 'artifacts', projectId: 'proj_1', branch: 'main' } }, 'not-a-github-project'],
  ] as const)('skips a rerun when %s', async (_why, over, reason) => {
    const h = harness({ t: target(over as Partial<PushBuildTarget>) });
    await h.push();
    expect(await h.rerun()).toEqual({ outcome: 'skipped', reason });
    expect(h.accepted).toHaveLength(1);
  });

  it('repeats only a build a push started: a commit the ledger holds no build for is skipped, one being claimed is a duplicate', async () => {
    const h = harness();
    // A client's accepted build is reported as check runs too; no push of it is in the ledger.
    expect(await h.rerun()).toEqual({ outcome: 'skipped', reason: 'not-a-push-build' });
    h.storage.map.set(pushLedgerKey('proj_1', SHA), { state: 'claimed', at: 1_000_000, token: 't', replaced: { state: 'accepted', at: 1, buildId: 'build-1' } } satisfies PushLedgerEntry);
    expect(await h.rerun()).toEqual({ outcome: 'duplicate', buildId: null });
    expect(h.accepted).toEqual([]);
  });

  it('takes over a rerun claim a reset left once it is stale, and a failed accept then restores the build it replaced', async () => {
    const h = harness();
    const replaced = { state: 'accepted', at: 1, buildId: 'build-0' } as const;
    const press = rerunBody({ check_run: { external_id: checkRunExternalId('build-0', 'test') } });
    h.storage.map.set(pushLedgerKey('proj_1', SHA), { state: 'claimed', at: 1_000_000 - PUSH_CLAIM_STALE_MS - 1, token: 'lost', replaced } satisfies PushLedgerEntry);
    h.failNextAccepts(true);
    expect(await h.rerun(press)).toMatchObject({ outcome: 'failed', stage: 'accept' });
    expect(entry(h)).toEqual(replaced);
    h.failNextAccepts(false);
    expect(await h.rerun(press)).toMatchObject({ outcome: 'accepted', buildId: 'build-1', rerunOf: 'build-0' });
  });

  it('a suite GitHub names no branch for is judged by the ledger alone', async () => {
    const h = harness();
    await h.push();
    expect(await h.rerun(rerunBody({ check_run: { check_suite: { head_branch: null } } }))).toMatchObject({ outcome: 'accepted', rerunOf: 'build-1' });
  });

  it('puts the repeated build back when the accept fails, so a redelivery can start it', async () => {
    const h = harness();
    await h.push();
    h.failNextAccepts(true);
    expect(await h.rerun()).toEqual({ outcome: 'failed', stage: 'accept', detail: 'builder unavailable' });
    expect(entry(h)).toEqual({ state: 'accepted', at: 1_000_000, buildId: 'build-1' });
    h.failNextAccepts(false);
    expect(await h.rerun()).toMatchObject({ outcome: 'accepted', buildId: 'build-2', rerunOf: 'build-1' });
  });

  it('asks again for the build whose answer was lost, and the next rerun for a new one', async () => {
    const builds: string[] = [];
    let lose = false;
    const accept: CheckRerunDeps['accept'] = async (_tenant, _slug, _request, buildId) => {
      if (!builds.includes(buildId)) builds.push(buildId);
      if (lose) throw new Error('the answer was lost');
      return { buildId };
    };
    const h = harness({ accept });
    await h.push(accept);
    const press = (buildId: string) => h.rerun(rerunBody({ check_run: { external_id: checkRunExternalId(buildId, 'test') } }));
    const pushed = builds[0]!;
    lose = true;
    expect(await press(pushed)).toMatchObject({ outcome: 'failed', stage: 'accept' });
    lose = false;
    expect(await press(pushed)).toMatchObject({ outcome: 'accepted', buildId: builds[1], rerunOf: pushed });
    expect(builds).toHaveLength(2);
    expect(await press(builds[1]!)).toMatchObject({ outcome: 'accepted', rerunOf: builds[1] });
    expect(new Set(builds).size).toBe(3);
  });
});
