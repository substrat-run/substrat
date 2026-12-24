/**
 * A repository's links to the apps it deploys (#2949): one per vertical, so a monorepo with two
 * apps keeps each one's preview comments, reaping and push consent. The store is the link object's
 * Durable Object storage, and this module is everything that decides what is in it, so the object
 * stays thin and the decisions are tested without workerd.
 *
 * The shape, which is additive and moved no stored value: a link stored before there was more than
 * one sits under `link`, and is read as it was. Every link written now sits under `link:<slug>`;
 * writing a vertical's link again moves its `link` copy there. A repo that never gains a second
 * vertical keeps working with no new setup.
 *
 * Every link of a repository belongs to one team: the repository has one Actions secret, which holds
 * that team's push credential, and a second team's setup would replace it under the first.
 */
import { linkKeepingConsent, type PushBuildConsent } from './push-build-consent.js';

/** Where one-click setup commits the deploy workflow when the repo has no other vertical's. */
export const DEPLOY_WORKFLOW_PATH = '.github/workflows/substrat-deploy.yml';

/** The slice of Durable Object storage the link store needs. */
export interface LinkStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
}

/** What the store needs to know of a link; the dashboard's `RepoLink` is one. */
export interface StoredLink {
  tenantId: string;
  slug: string;
  repo: string;
  pushBuilds?: PushBuildConsent | null;
  /** The workflow file this vertical's setup committed; absent on a link stored before it was kept, which used the shared path. */
  workflowPath?: string;
}

const LEGACY_KEY = 'link';
const KEY_PREFIX = 'link:';
const keyOf = (slug: string): string => `${KEY_PREFIX}${slug}`;

/** Every link the repository holds, by slug. */
export async function readLinks<L extends StoredLink>(storage: LinkStorage): Promise<L[]> {
  const byKey = await storage.list<L>({ prefix: KEY_PREFIX });
  const all = [...byKey.values()];
  const legacy = await storage.get<L>(LEGACY_KEY);
  if (legacy && !all.some((l) => l.slug === legacy.slug)) all.push(legacy);
  return all.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/** One vertical's link, or null. */
export async function readLink<L extends StoredLink>(storage: LinkStorage, slug: string): Promise<L | null> {
  const own = await storage.get<L>(keyOf(slug));
  if (own) return own;
  const legacy = await storage.get<L>(LEGACY_KEY);
  return legacy?.slug === slug ? legacy : null;
}

/**
 * Write a vertical's link. The owner's consent already stored for that vertical stays (read here,
 * at the write, never from the writer). Throws for a vertical of another team than the links the
 * repository already holds: the route refuses that first, and this is the same refusal where two
 * first setups can meet.
 */
export async function writeLink<L extends StoredLink>(storage: LinkStorage, link: Omit<L, 'pushBuilds'>): Promise<void> {
  const held = await readLinks<L>(storage);
  if (held.some((l) => l.tenantId !== link.tenantId)) {
    throw new Error('this repository is linked for another team; its deploy credential is shared');
  }
  const current = held.find((l) => l.slug === link.slug) ?? null;
  await storage.put(keyOf(link.slug), linkKeepingConsent(current, link as L));
  const legacy = await storage.get<L>(LEGACY_KEY);
  if (legacy?.slug === link.slug) await storage.delete(LEGACY_KEY);
}

/** Replace one vertical's stored link by what `change` makes of it; null, writing nothing, for none. */
export async function updateLink<L extends StoredLink>(storage: LinkStorage, tenantId: string, slug: string, change: (link: L) => L): Promise<L | null> {
  const link = await readLink<L>(storage, slug);
  if (!link || link.tenantId !== tenantId) return null;
  const next = change(link);
  await storage.put(keyOf(slug), next);
  const legacy = await storage.get<L>(LEGACY_KEY);
  if (legacy?.slug === slug) await storage.delete(LEGACY_KEY);
  return next;
}

/**
 * The link a request means: `slug` names it; without one, the team's only link on the repository.
 * `ambiguous` lists the slugs when the team holds several and none was named; null for none, and for
 * a link another team holds, so nothing here says which team that is.
 */
export function pickLink<L extends StoredLink>(links: readonly L[], tenantId: string, slug: string | undefined): { link: L } | { ambiguous: string[] } | null {
  const own = links.filter((l) => l.tenantId === tenantId);
  if (slug !== undefined) {
    const found = own.find((l) => l.slug === slug);
    return found ? { link: found } : null;
  }
  if (own.length === 0) return null;
  return own.length === 1 ? { link: own[0]! } : { ambiguous: own.map((l) => l.slug) };
}

/**
 * Where a vertical's deploy workflow lives. Its own link's path when it has one; the shared path for
 * a link stored before paths were kept and for the first vertical of a repo, so a single-vertical
 * repo never moves; a path named for the vertical for one joining a repo another vertical holds,
 * since a second setup must not write over the first's file.
 */
export function workflowPathFor(links: readonly StoredLink[], slug: string): string {
  const own = links.find((l) => l.slug === slug);
  if (own) return own.workflowPath ?? DEPLOY_WORKFLOW_PATH;
  return links.length === 0 ? DEPLOY_WORKFLOW_PATH : `.github/workflows/substrat-deploy-${slug}.yml`;
}

const OUTCOME_RANK = ['unauthenticated', 'failed', 'accepted', 'duplicate', 'skipped', 'ignored'];

/**
 * One answer for a delivery every link of the repository judged: a refusal first (the delivery is
 * not what it says), then a failure (so GitHub shows it failed and it can be redelivered), then a
 * build, then the quiet outcomes.
 */
export function combineDeliveryOutcomes<O extends { outcome: string }>(outcomes: readonly O[]): O {
  const rank = (o: O): number => {
    const i = OUTCOME_RANK.indexOf(o.outcome);
    return i === -1 ? OUTCOME_RANK.length : i;
  };
  return outcomes.reduce((best, o) => (rank(o) < rank(best) ? o : best));
}

/**
 * A PR's watch for one vertical: `poll:<slug>:<pr>`. A watch written before a repo could hold
 * more than one vertical is `poll:<pr>`, and belongs to the repo's first link.
 */
export const pollKey = (slug: string, prNumber: number): string => `poll:${slug}:${prNumber}`;
export function parsePollKey(key: string, links: readonly StoredLink[]): { slug: string; prNumber: number } | null {
  const [, a, b] = key.split(':');
  const slug = b === undefined ? links[0]?.slug : a;
  const prNumber = Number(b ?? a);
  return slug !== undefined && Number.isInteger(prNumber) ? { slug, prNumber } : null;
}
