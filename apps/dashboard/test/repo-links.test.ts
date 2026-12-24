import { describe, expect, it } from 'vitest';
import {
  DEPLOY_WORKFLOW_PATH,
  combineDeliveryOutcomes,
  parsePollKey,
  pickLink,
  pollKey,
  readLinks,
  workflowPathFor,
  writeLink,
  type LinkStorage,
  type StoredLink,
} from '../src/repo-links.js';

/** The slice of Durable Object storage the link store needs, over a Map. */
function memory(seed: Record<string, unknown> = {}): LinkStorage & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>(Object.entries(seed));
  return {
    data,
    get: async <T>(k: string) => data.get(k) as T | undefined,
    put: async (k: string, v: unknown) => void data.set(k, v),
    delete: async (k: string) => data.delete(k),
    list: async <T>({ prefix }: { prefix: string }) => new Map([...data].filter(([k]) => k.startsWith(prefix)) as Array<[string, T]>),
  };
}

type Link = StoredLink & { previews?: string };
const A: Link = { tenantId: 'team-a', slug: 'alpha', repo: 'acme/mono' };
const B: Link = { tenantId: 'team-a', slug: 'beta', repo: 'acme/mono' };

describe('a repository carries one link per vertical (#2949)', () => {
  it('reads a link stored before there was more than one as the repo’s only link, and keeps it when a second vertical joins', async () => {
    const s = memory({ link: { ...A, previews: 'every-pr', pushBuilds: { branch: 'main', by: 'p', at: 't' } } });
    expect(await readLinks(s)).toEqual([expect.objectContaining({ slug: 'alpha', previews: 'every-pr' })]);
    await writeLink(s, B);
    expect((await readLinks(s)).map((l) => l.slug)).toEqual(['alpha', 'beta']);
    // The first vertical's stored link and its owner's consent are untouched.
    expect(s.data.get('link')).toMatchObject({ slug: 'alpha', pushBuilds: { branch: 'main' } });
  });

  it('writing a vertical’s link again replaces only that vertical’s, keeping its consent, and moves a stored-before one to its own key', async () => {
    const consent = { branch: 'main', by: 'p', at: 't' };
    const s = memory({ link: { ...A, pushBuilds: consent } });
    await writeLink<Link>(s, { ...A, previews: 'on-request' });
    expect(s.data.has('link')).toBe(false);
    expect(await readLinks(s)).toEqual([expect.objectContaining({ slug: 'alpha', previews: 'on-request', pushBuilds: consent })]);
  });

  it('refuses a vertical of another team: the repository has one shared credential', async () => {
    const s = memory({ link: A });
    await expect(writeLink(s, { ...B, tenantId: 'team-b' })).rejects.toThrow(/another team/);
    expect(await readLinks(s)).toHaveLength(1);
  });

  it('picks a link by name, or the only one; with several and no name it is ambiguous', () => {
    const both = [A, B, { ...A, slug: 'other', tenantId: 'team-z' }];
    expect(pickLink(both, 'team-a', 'beta')).toEqual({ link: B });
    expect(pickLink([A], 'team-a', undefined)).toEqual({ link: A });
    expect(pickLink(both, 'team-a', undefined)).toEqual({ ambiguous: ['alpha', 'beta'] });
    expect(pickLink(both, 'team-a', 'other')).toBeNull();
    expect(pickLink([A], 'team-b', undefined)).toBeNull();
  });

  it('keeps the shared workflow path for a repo with one vertical, and gives a joining vertical its own', () => {
    expect(workflowPathFor([], 'alpha')).toBe(DEPLOY_WORKFLOW_PATH);
    // A link stored before the path was kept deploys from the shared one, and keeps doing so.
    expect(workflowPathFor([A], 'alpha')).toBe(DEPLOY_WORKFLOW_PATH);
    expect(workflowPathFor([A], 'beta')).toBe('.github/workflows/substrat-deploy-beta.yml');
    expect(workflowPathFor([A, { ...B, workflowPath: '.github/workflows/substrat-deploy-beta.yml' }], 'beta')).toBe('.github/workflows/substrat-deploy-beta.yml');
  });

  it('answers one outcome for a delivery several links judged: a refusal or failure first, then the build, then the quiet ones', () => {
    const o = (outcome: string, extra: object = {}) => ({ outcome, ...extra });
    expect(combineDeliveryOutcomes([o('skipped'), o('accepted', { buildId: 'b' })])).toMatchObject({ outcome: 'accepted' });
    expect(combineDeliveryOutcomes([o('accepted'), o('failed')])).toMatchObject({ outcome: 'failed' });
    expect(combineDeliveryOutcomes([o('ignored'), o('skipped'), o('duplicate')])).toMatchObject({ outcome: 'duplicate' });
    expect(combineDeliveryOutcomes([o('failed'), o('unauthenticated')])).toMatchObject({ outcome: 'unauthenticated' });
  });

  it('keys a PR’s preview watch by vertical, and reads one written before as the first link’s', () => {
    expect(parsePollKey(pollKey('beta', 12), [A, B])).toEqual({ slug: 'beta', prNumber: 12 });
    expect(parsePollKey('poll:12', [A, B])).toEqual({ slug: 'alpha', prNumber: 12 });
    expect(parsePollKey('poll:x', [A])).toBeNull();
  });
});
