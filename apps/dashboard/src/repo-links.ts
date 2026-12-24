/**
 * A repository's links to the apps it deploys (#2949): one per vertical, so a monorepo with two
 * apps keeps each one's preview comments, reaping and push consent. The store is the link object's
 * Durable Object storage, and this module is everything that decides what is in it, so the object
 * stays thin and the decisions are tested without workerd.
 *
 * The shape, which is additive and moves no stored value: the repo's FIRST vertical stays under
 * `link`, where the code before this one reads it, and is never moved or deleted; a vertical that
 * joins a repo writes `link:<slug>`. So a repo with one app, which is every repo today, reads and
 * writes the one copy whichever version of the code runs, and a rollback loses nothing but a
 * joined app's link, which that code cannot serve anyway.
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

/** Where the repo's first vertical lives, and where the code before per-vertical links reads it. */
const PRIMARY_KEY = 'link';
const KEY_PREFIX = 'link:';
const keyOf = (slug: string): string => `${KEY_PREFIX}${slug}`;

/** The slug of the link under the primary key: what a PR watch written before per-vertical keys belongs to. */
export async function primarySlug(storage: LinkStorage): Promise<string | null> {
  return (await storage.get<StoredLink>(PRIMARY_KEY))?.slug ?? null;
}

/** Every link the repository holds, by slug. */
export async function readLinks<L extends StoredLink>(storage: LinkStorage): Promise<L[]> {
  const all = [...(await storage.list<L>({ prefix: KEY_PREFIX })).values()];
  const primary = await storage.get<L>(PRIMARY_KEY);
  if (primary && !all.some((l) => l.slug === primary.slug)) all.push(primary);
  return all.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/** The key one vertical's link is stored under: the primary if it holds that slug, else its own. */
async function keyHolding(storage: LinkStorage, slug: string): Promise<string | null> {
  if ((await primarySlug(storage)) === slug) return PRIMARY_KEY;
  return (await storage.get(keyOf(slug))) ? keyOf(slug) : null;
}

/** One vertical's link, or null. */
export async function readLink<L extends StoredLink>(storage: LinkStorage, slug: string): Promise<L | null> {
  const key = await keyHolding(storage, slug);
  return key ? ((await storage.get<L>(key)) ?? null) : null;
}

/**
 * Write a vertical's link, where it already lives; a vertical new to the repo takes the primary key
 * when the repo has no link at all, and its own otherwise. The owner's consent already stored for
 * that vertical stays (read here, at the write, never from the writer). Throws for a vertical of
 * another team than the links the repository already holds: the route refuses that first, and this
 * is the same refusal where two first setups can meet.
 */
export async function writeLink<L extends StoredLink>(storage: LinkStorage, link: Omit<L, 'pushBuilds'>): Promise<void> {
  const held = await readLinks<L>(storage);
  if (held.some((l) => l.tenantId !== link.tenantId)) {
    throw new Error('this repository is linked for another team; its deploy credential is shared');
  }
  const current = held.find((l) => l.slug === link.slug) ?? null;
  const key = (await keyHolding(storage, link.slug)) ?? (held.length === 0 ? PRIMARY_KEY : keyOf(link.slug));
  await storage.put(key, linkKeepingConsent(current, link as L));
}

/** Replace one vertical's stored link, in place, by what `change` makes of it; null, writing nothing, for none. */
export async function updateLink<L extends StoredLink>(storage: LinkStorage, tenantId: string, slug: string, change: (link: L) => L): Promise<L | null> {
  const key = await keyHolding(storage, slug);
  const link = key ? await storage.get<L>(key) : undefined;
  if (!key || !link || link.tenantId !== tenantId) return null;
  const next = change(link);
  await storage.put(key, next);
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

/** A setup's hold on a workflow file between choosing it and writing its link. */
export interface PathClaim {
  tenantId: string;
  path: string;
  until: number;
}

/** How long a claim holds a file. A setup commits within seconds; this only covers a slow one. */
export const PATH_CLAIM_MS = 120_000;

/**
 * The workflow file a setup should commit, chosen in the link object, which runs one call at a
 * time (#2949). Two setups of one team started together each read the repo's links before either
 * wrote its own, so each saw no link and picked the shared file; the second then met the first's
 * file and was refused, or lost the race at GitHub. A claim held in the object's memory, not its
 * storage, closes that window: a second asker sees the first's claim as if it were a link. It is
 * a hold between two steps of one setup, so it lapses, and an object restarted in between loses
 * it, which only brings the old, rare collision back, as the guard at GitHub still refuses it.
 * Throws for another team's link or live claim, as {@link writeLink} does.
 */
export async function claimWorkflowPath(
  storage: LinkStorage,
  claims: Map<string, PathClaim>,
  tenantId: string,
  slug: string,
  now: number,
  ttl: number = PATH_CLAIM_MS,
): Promise<string> {
  const held = await readLinks<StoredLink>(storage);
  for (const [who, claim] of claims) if (claim.until <= now) claims.delete(who);
  const others = [...claims.entries()].filter(([who]) => who !== slug);
  if (held.some((l) => l.tenantId !== tenantId) || others.some(([, c]) => c.tenantId !== tenantId)) {
    throw new Error('this repository is linked for another team; its deploy credential is shared');
  }
  if (held.some((l) => l.slug === slug)) return workflowPathFor(held, slug);
  const own = claims.get(slug);
  if (own) {
    own.until = now + ttl;
    return own.path;
  }
  const pending: StoredLink[] = others.map(([who, c]) => ({ tenantId: c.tenantId, slug: who, repo: '', workflowPath: c.path }));
  const path = workflowPathFor([...held, ...pending], slug);
  claims.set(slug, { tenantId, path, until: now + ttl });
  return path;
}

/**
 * The app a link's preview comments name in their marker, or undefined for the repo-wide marker.
 * Which marker the generated workflow writes follows from which file it is: the shared file's
 * keeps the repo-wide one (a comment already on a PR is still found), any other app's own file
 * names its app. Read from the same stored path the setup committed, so the platform and the
 * workflow agree with nothing new stored.
 */
export function commentAppOf(link: StoredLink): string | undefined {
  return (link.workflowPath ?? DEPLOY_WORKFLOW_PATH) === DEPLOY_WORKFLOW_PATH ? undefined : link.slug;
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
 * more than one vertical is `poll:<pr>`, and belongs to the link under the primary key, or to the
 * repo's only link; with several links and no primary it belongs to none and is dropped.
 */
export const pollKey = (slug: string, prNumber: number): string => `poll:${slug}:${prNumber}`;
export function parsePollKey(key: string, links: readonly StoredLink[], primary: string | null): { slug: string; prNumber: number } | null {
  const [, a, b] = key.split(':');
  const slug = b === undefined ? (primary ?? (links.length === 1 ? links[0]!.slug : undefined)) : a;
  const prNumber = Number(b ?? a);
  return slug !== undefined && links.some((l) => l.slug === slug) && Number.isInteger(prNumber) ? { slug, prNumber } : null;
}
