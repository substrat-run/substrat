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
  updateLink,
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
  it('keeps the first vertical under `link`, where the code before this reads it, whatever is written to it, and puts a joining one beside it', async () => {
    const consent = { branch: 'main', by: 'p', at: 't' };
    const s = memory({ link: { ...A, previews: 'every-pr', pushBuilds: consent } });
    expect(await readLinks(s)).toEqual([expect.objectContaining({ slug: 'alpha', previews: 'every-pr' })]);
    // A re-run of its setup and a change of its consent both write in place: `link` is never moved or deleted.
    await writeLink<Link>(s, { ...A, previews: 'on-request' });
    expect(s.data.get('link')).toMatchObject({ slug: 'alpha', previews: 'on-request', pushBuilds: consent });
    await updateLink<Link>(s, 'team-a', 'alpha', (l) => ({ ...l, pushBuilds: null }));
    expect(s.data.get('link')).toMatchObject({ slug: 'alpha', pushBuilds: null });
    expect([...s.data.keys()]).toEqual(['link']);
    // A vertical that joins writes its own key and leaves the first untouched.
    await writeLink(s, B);
    expect([...s.data.keys()].sort()).toEqual(['link', 'link:beta']);
    expect(s.data.get('link')).toMatchObject({ slug: 'alpha', pushBuilds: null });
    expect((await readLinks(s)).map((l) => l.slug)).toEqual(['alpha', 'beta']);
    await updateLink<Link>(s, 'team-a', 'beta', (l) => ({ ...l, previews: 'every-pr' }));
    expect(s.data.get('link:beta')).toMatchObject({ previews: 'every-pr' });
  });

  it('a repo’s first link goes under `link`, and a consent change reaches only the named vertical’s own team', async () => {
    const s = memory();
    await writeLink(s, A);
    expect([...s.data.keys()]).toEqual(['link']);
    expect(await updateLink<Link>(s, 'team-z', 'alpha', (l) => l)).toBeNull();
    expect(await updateLink<Link>(s, 'team-a', 'nope', (l) => l)).toBeNull();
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

  it('keys a PR’s preview watch by vertical, and gives an old key to the link under the old key, or to the only link', () => {
    expect(parsePollKey(pollKey('beta', 12), [A, B], 'alpha')).toEqual({ slug: 'beta', prNumber: 12 });
    // The newcomer sorts first, but the old watch was the primary link's.
    const early = { ...A, slug: 'aaa' };
    expect(parsePollKey('poll:12', [early, A], 'alpha')).toEqual({ slug: 'alpha', prNumber: 12 });
    expect(parsePollKey('poll:12', [A], null)).toEqual({ slug: 'alpha', prNumber: 12 });
    // Several links and none under the old key: it belongs to no one.
    expect(parsePollKey('poll:12', [A, B], null)).toBeNull();
    expect(parsePollKey('poll:x', [A], 'alpha')).toBeNull();
    expect(parsePollKey('poll:gone:3', [A], 'alpha')).toBeNull();
  });
});
