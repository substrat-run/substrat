import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { checkRunExternalId, type ProjectRepositoryStatus } from '@substrat-run/contracts';
import {
  acceptUnavailable,
  deliveryRepo,
  deliveryStatus,
  deliveryTarget,
  platformActorsOf,
  type DeliveryLink,
} from '../src/github-build-deliveries.js';
import { PushLedger, pushLedgerKey, receivePushDelivery, type PushLedgerStorage } from '../src/github-push-build.js';

/**
 * The webhook's `push` and `check_run` wiring (#2955, #2957): what a delivery is judged against,
 * and what it comes to while no credential may start the build. The boundaries' own rules are
 * `github-push-build.test.ts`'s and `github-check-rerun.test.ts`'s.
 */
const SECRET = 'wh_secret_wiring';
const SHA = 'a'.repeat(40);
const sign = (body: string) => `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;

const pushBody = (sender = 'alice') => JSON.stringify({
  ref: 'refs/heads/main',
  before: 'b'.repeat(40),
  after: SHA,
  repository: { full_name: 'Acme-Inc/HR-Portal' },
  installation: { id: 987654 },
  sender: { login: sender },
  commits: [{ added: ['apps/hr/src/new.ts'], removed: [], modified: [] }],
  head_commit: { id: SHA },
});

const github: ProjectRepositoryStatus = { state: 'github', projectId: 'proj_1', owner: 'acme-inc', repo: 'hr-portal', branch: 'main', directory: 'apps/hr' };
const consented: DeliveryLink = {
  tenantId: 'tenant-a',
  slug: 'hr-portal',
  repo: 'Acme-Inc/HR-Portal',
  pushBuilds: { branch: 'main', by: 'principal-owner', at: '2026-12-12T09:00:00.000Z' },
};

function mapStorage(): PushLedgerStorage & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    async get<T>(k: string) { return map.get(k) as T | undefined; },
    async put(k, v) { map.set(k, structuredClone(v)); },
    async delete(k) { return map.delete(k); },
    async list<T>({ prefix }: { prefix: string }) { return new Map([...map].filter(([k]) => k.startsWith(prefix))) as Map<string, T>; },
  };
}

describe('the webhook routes push and check_run deliveries to the build boundaries', () => {
  it('reads the project only for a link its owner consented on, under the team slug', async () => {
    const reads: string[] = [];
    const readProject = async (vertical: string) => { reads.push(vertical); return github; };

    const unconsented = await deliveryTarget({ ...consented, pushBuilds: null }, readProject, async () => 'acme');
    expect(unconsented).toEqual({ link: { tenantId: 'tenant-a', slug: 'hr-portal', repo: 'Acme-Inc/HR-Portal' }, optIn: null, project: { state: 'none' } });
    expect(reads).toEqual([]);

    const target = await deliveryTarget(consented, readProject, async () => 'acme');
    expect(target.optIn).toEqual({ slug: 'hr-portal', branch: 'main' });
    expect(target.project).toEqual(github);
    expect(reads).toEqual(['acme/hr-portal']);

    await expect(deliveryTarget(consented, readProject, async () => null)).rejects.toThrow(/no slug/);
  });

  it('runs an opted-in push to the accept, which has no credential yet, and leaves its commit claimable', async () => {
    const storage = mapStorage();
    const deps = {
      enabled: true,
      secret: SECRET,
      platformActors: platformActorsOf('substrat-platform'),
      target: () => deliveryTarget(consented, async () => github, async () => 'acme'),
      ledger: new PushLedger(storage),
      accept: acceptUnavailable,
    };
    const body = pushBody();
    const outcome = await receivePushDelivery({ eventName: 'push', signature: sign(body), rawBody: body }, deps);
    expect(outcome).toMatchObject({ outcome: 'failed', stage: 'accept', detail: expect.stringMatching(/no credential that may start a build/) });
    expect(deliveryStatus(outcome)).toBe(502);
    expect(storage.map.has(pushLedgerKey('proj_1', SHA))).toBe(false);

    // The platform's own App pushing is skipped before the accept, by the bot login the slug names.
    const own = pushBody('substrat-platform[bot]');
    expect(await receivePushDelivery({ eventName: 'push', signature: sign(own), rawBody: own }, deps)).toEqual({ outcome: 'skipped', reason: 'platform-push' });
  });

  it('names the repository of a push and of a rerun request, and of nothing else', () => {
    expect(deliveryRepo('push', pushBody())).toBe('Acme-Inc/HR-Portal');
    const rerun = (action: string) => JSON.stringify({
      action,
      check_run: { external_id: checkRunExternalId('build-1', 'test'), head_sha: SHA, status: 'completed', conclusion: 'failure', app: { id: 1 } },
      repository: { full_name: 'Acme-Inc/HR-Portal' },
      installation: { id: 987654 },
    });
    expect(deliveryRepo('check_run', rerun('rerequested'))).toBe('Acme-Inc/HR-Portal');
    expect(deliveryRepo('check_run', rerun('created'))).toBeNull();
    expect(deliveryRepo('push', 'not json')).toBeNull();
  });

  it('answers a failed target or accept with a 5xx GitHub can redeliver, and anything handled with a 200', () => {
    expect(deliveryStatus({ outcome: 'failed', stage: 'target', detail: 'x' })).toBe(502);
    expect(deliveryStatus({ outcome: 'unauthenticated' })).toBe(401);
    expect(deliveryStatus({ outcome: 'skipped', reason: 'not-opted-in' })).toBe(200);
    expect(deliveryStatus({ outcome: 'duplicate', buildId: 'build-1' })).toBe(200);
  });
});
